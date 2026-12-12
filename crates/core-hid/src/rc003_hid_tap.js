// HOGP 报告探针。默认只读；开启「吃掉」模式后，在驱动真正的报告转发点
// （memcpy 源缓冲区，即队列项）把 usage 清零，系统 HOGP 层看不到任何遥控器按键；
// 同时把清零前的原始报告转成 9 字节 IOCTL 格式上报给应用，由应用注入映射动作。
//
// 拷贝点不写死。注入时按指令特征扫描，扫不到再核对已知版本是否仍是 call memcpy。
// 对不上就不挂钩、不拦截，避免软件更新把未升级的系统钩坏。
//
// 关键约束（与已验证可用的 remote-bridge-hub 实现一致）：
// - 只 hook 目标 IOCTL `READ_CHARACTERISTIC_IOCTL`(0x80018483)；
// - 只在返回 STATUS_SUCCESS 且输出长度恰为 9 字节时读取输出缓冲区。
// 不读取其它 IOCTL 的 args[8]：那可能是 MDL / 内核指针 / 已释放缓冲，
// 读它既无意义又有风险。
// - 不钩 jmp thunk（Frida 对 jmp 的拦截在 WUDFHost 里会 fastfail），
//   只钩函数入口与 call 指令。

const READ_CHARACTERISTIC_IOCTL = 0x80018483;
const EXPECTED_OUTPUT_LENGTH = 9;
const STATUS_SUCCESS = 0;
const STATUS_PENDING = 0x103;
const HEARTBEAT_MS = 5000;
const RECONNECT_MS = 1000;
const EAT_POLL_MS = 1000;

let host = "127.0.0.1";
let port = 17331;
// 是否开启「吃掉」模式：初始值由 Gadget config 的 parameters.eat 传入，
// 运行中每秒轮询 eat-mode.txt 热更新（设置页切换无需重新注入）。
let eatEnabled = false;
let eatModePath = "C:\\ProgramData\\RemoteMic\\hid-tap\\eat-mode.txt";
// 是否开启 IOCTL/模块追踪：由 Gadget config 的 parameters.trace 传入。
let traceEnabled = false;
// 保持 SocketConnection 引用，防止 QuickJS GC 提前关闭 socket。
let connection = null;
let output = null;
let connecting = false;
let reconnectTimer = null;
let hookInstalled = false;

// 串行写链：每次 writeAll 都排在上一次之后，避免并发写把 socket 写坏。
let writeChain = Promise.resolve();

// hook 统计，随心跳上报，用于确认 hook 是否持续被调用。
let stats = { calls: 0, captured: 0, success: 0, pending: 0, other_status: 0 };

function asciiBytes(text) {
  // 真正的 UTF-8 编码：之前按 charCodeAt & 0xff 截断，中文会变成非法
  // UTF-8 字节流，把旁路 socket 写坏（Rust 端报 stream did not contain
  // valid UTF-8 并断开重连）。
  const out = [];
  for (let i = 0; i < text.length; i++) {
    let c = text.charCodeAt(i);
    if (c < 0x80) {
      out.push(c);
    } else if (c < 0x800) {
      out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
    } else if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length) {
      const d = text.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) {
        c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00);
        i++;
        out.push(
          0xf0 | (c >> 18),
          0x80 | ((c >> 12) & 0x3f),
          0x80 | ((c >> 6) & 0x3f),
          0x80 | (c & 0x3f)
        );
      } else {
        out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
      }
    } else {
      out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
    }
  }
  return out;
}

function hex(pointer, length) {
  if (pointer.isNull() || length <= 0) {
    return "";
  }
  const bytes = new Uint8Array(pointer.readByteArray(length));
  let result = "";
  for (let i = 0; i < bytes.length; i++) {
    result += bytes[i].toString(16).padStart(2, "0");
  }
  return result;
}

// 把地址解析成「模块名+偏移」，解析失败就返回原始地址字符串。
function resolveModule(addr) {
  if (addr.isNull()) {
    return "null";
  }
  try {
    const m = Process.findModuleByAddress(addr);
    if (m) {
      return m.name + "+0x" + addr.sub(m.base).toString(16);
    }
  } catch (_e) {}
  return addr.toString();
}

// 已核实的拷贝点。只在该地址仍是「call memcpy」时才采用，避免软件更新后
// 把没升级系统的用户钩到错误指令上。
const KNOWN_COPY_SITES = [
  {
    id: "pre-2026-11",
    memcpy: 0x20080,
    reportEntry: 0x1febc,
    vcalls: [0x2097f, 0x20aa2, 0x20b4c],
  },
  {
    id: "2026-11-11",
    memcpy: 0x2859c,
    reportEntry: 0x283d8,
    vcalls: [0x284f3, 0x28fb2, 0x2905c],
  },
];

let locatedCopy = null;

function readU8(addr) {
  try {
    return addr.readU8();
  } catch (_e) {
    return -1;
  }
}

function callTarget(addr) {
  if (readU8(addr) !== 0xe8) {
    return null;
  }
  try {
    return addr.add(5).add(addr.add(1).readS32());
  } catch (_e) {
    return null;
  }
}

function inDriver(driver, addr) {
  return (
    addr.compare(driver.base) >= 0 &&
    addr.compare(driver.base.add(driver.size)) < 0
  );
}

function findMemcpyAddress() {
  for (const name of ["ucrtbase.dll", "msvcrt.dll"]) {
    const mod = Process.findModuleByName(name);
    if (!mod) {
      continue;
    }
    const exp = mod.findExportByName("memcpy");
    if (exp) {
      return exp;
    }
  }
  return null;
}

function findMemcpyThunks(driver) {
  const memcpy = findMemcpyAddress();
  const thunks = [];
  if (!memcpy) {
    return thunks;
  }
  let bytes;
  try {
    bytes = new Uint8Array(driver.base.readByteArray(driver.size));
  } catch (_e) {
    return thunks;
  }
  for (let i = 0; i + 6 < bytes.length; i++) {
    if (bytes[i] !== 0xff || bytes[i + 1] !== 0x25) {
      continue;
    }
    const disp =
      (bytes[i + 2] |
        (bytes[i + 3] << 8) |
        (bytes[i + 4] << 16) |
        (bytes[i + 5] << 24)) |
      0;
    try {
      const slot = driver.base.add(i + 6).add(disp);
      if (slot.readPointer().equals(memcpy)) {
        thunks.push(driver.base.add(i));
      }
    } catch (_e) {}
  }
  return thunks;
}

function targetIsMemcpy(driver, target, thunks) {
  if (!target) {
    return false;
  }
  if (thunks.length) {
    return thunks.some((thunk) => thunk.equals(target));
  }
  return inDriver(driver, target) && readU8(target) === 0xff && readU8(target.add(1)) === 0x25;
}

// 队列项跨度拷进 WDF 缓冲的特征：mov r8,[rsi+8]; sub r8,[rsi]; … mov rdx,[rsi]; call memcpy。
// 位移变了也能对上，所以系统小更新不必改软件。
function scanCopySites(driver, thunks) {
  const found = [];
  let bytes;
  try {
    bytes = new Uint8Array(driver.base.readByteArray(driver.size));
  } catch (_e) {
    return found;
  }
  const pat = [0x4c, 0x8b, 0x46, 0x08, 0x4c, 0x2b, 0x06];
  for (let i = 0; i + 16 < bytes.length; i++) {
    let matched = true;
    for (let k = 0; k < pat.length; k++) {
      if (bytes[i + k] !== pat[k]) {
        matched = false;
        break;
      }
    }
    if (!matched) {
      continue;
    }
    const end = Math.min(bytes.length - 4, i + 40);
    for (let j = i + pat.length; j < end; j++) {
      if (
        bytes[j] === 0x48 &&
        bytes[j + 1] === 0x8b &&
        bytes[j + 2] === 0x16 &&
        bytes[j + 3] === 0xe8
      ) {
        const call = driver.base.add(j + 3);
        if (targetIsMemcpy(driver, callTarget(call), thunks)) {
          found.push(call);
        }
        break;
      }
    }
  }
  return found;
}

function locateCopySite(driver) {
  const thunks = findMemcpyThunks(driver);
  const unique = [];
  for (const addr of scanCopySites(driver, thunks)) {
    if (!unique.some((item) => item.equals(addr))) {
      unique.push(addr);
    }
  }
  if (unique.length === 1) {
    const rva = unique[0].sub(driver.base).toUInt32();
    return {
      addr: unique[0],
      rva: rva,
      profile: KNOWN_COPY_SITES.find((item) => item.memcpy === rva) || null,
      how: "signature",
    };
  }
  if (unique.length > 1) {
    return { error: "报告拷贝点有多处匹配，已停止拦截，按键交给系统" };
  }
  const known = [];
  for (const profile of KNOWN_COPY_SITES) {
    const addr = driver.base.add(profile.memcpy);
    if (targetIsMemcpy(driver, callTarget(addr), thunks)) {
      known.push({ addr: addr, rva: profile.memcpy, profile: profile, how: "known" });
    }
  }
  if (known.length === 1) {
    return known[0];
  }
  if (known.length > 1) {
    return { error: "多个已知拷贝点同时有效，已停止拦截，按键交给系统" };
  }
  return { error: "这版系统的报告拷贝点未识别，已停止拦截，按键交给系统" };
}

// 报告转发路径钩子。不钩 jmp thunk（Frida 对 jmp 的拦截在 WUDFHost 里
// 会 fastfail），只钩定位到的 memcpy call 指令。
function installReportPathHooks() {
  const driver = Process.findModuleByName(
    "microsoft.bluetooth.profiles.hidovergatt.dll"
  );
  if (!driver) {
    locatedCopy = { error: "未加载 HidOverGatt 驱动，已停止拦截" };
    return;
  }
  locatedCopy = locateCopySite(driver);
  if (!locatedCopy.addr) {
    return;
  }
  function rangeOf(addr) {
    try {
      const range = Process.findRangeByAddress(addr);
      if (range) {
        return (
          range.base.toString() +
          " size=0x" +
          range.size.toString(16) +
          " prot=" +
          range.protection +
          (range.file ? " file=" + range.file.path : " anon")
        );
      }
    } catch (_e) {}
    return "";
  }
  // 报告处理函数入口：记录队列项里的报告字节（仅追踪模式，且只挂已核实的版本）。
  if (traceEnabled && locatedCopy.profile) {
    try {
      Interceptor.attach(driver.base.add(locatedCopy.profile.reportEntry), {
        onEnter(args) {
          const begin = args[3];
          if (begin.isNull()) {
            return;
          }
          let end = ptr(0);
          let len = 0;
          try {
            end = begin.readPointer();
            const endPtr = args[3].add(8).readPointer();
            len = endPtr.sub(end).toUInt32();
          } catch (_e) {
            return;
          }
          if (len < 1 || len > 64) {
            return;
          }
          emit({
            kind: "report_path",
            func: "0x" + locatedCopy.profile.reportEntry.toString(16),
            dst: "",
            src: end.toString(),
            len: len,
            hex: hex(end, Math.min(len, 16)),
            dst_range: "",
          });
        },
      });
    } catch (_e) {}
  }
  // 报告拷贝点：memcpy(dst, src, len)。dst 就是交给 WDF 请求、最终被内核
  // HID 驱动读取的转发缓冲区——真正的「写入点」。
  try {
    Interceptor.attach(locatedCopy.addr, {
      onEnter(args) {
        const dst = args[0];
        const src = args[1];
        const len = args[2].toUInt32();
        if (len < 1 || len > 64 || src.isNull() || dst.isNull()) {
          return;
        }
        if (traceEnabled) {
          emit({
            kind: "memcpy_trace",
            func: "0x" + locatedCopy.rva.toString(16),
            dst: dst.toString(),
            src: src.toString(),
            len: len,
            hex: hex(src, Math.min(len, 16)),
            dst_range: rangeOf(dst),
          });
        }
        // 只有「吃掉开关打开」且「应用侧 hub 连接仍存活」时才吃掉。
        // 应用退出/崩溃后 socket 会断开（output 置 null），即使 eat-mode.txt
        // 还留着 "1"（崩溃路径来不及写 0），脚本也会停止清零并放行原始报告
        // （检测延迟最迟约一个心跳周期）；否则注入在 WUDFHost 里的钩子会继续
        // 把遥控器报告清零，而已经没有人消费这些报告、系统原生动作也被吃掉，
        // 用户会觉得遥控器坏了。
        if (!eatEnabled || output === null) {
          return;
        }
        // 先把清零前的原始报告转成 9 字节格式上报应用（应用据此注入
        // 映射动作），再清零源缓冲区，让系统 HOGP 层看不到按键。
        const ioctlHex = queueToIoctlHex(src, len);
        if (ioctlHex) {
          emit({ kind: "gatt_read", raw: ioctlHex, eaten: true });
        }
        try {
          for (let i = 0; i < len; i++) {
            src.add(i).writeU8(0);
          }
          emit({
            kind: "eaten_report",
            message: "已清零报告源缓冲区 len=" + len,
          });
        } catch (_e) {}
      },
    });
  } catch (_e) {}
  // 三个框架间接调用点：rax 是目标函数（仅追踪模式）。
  if (traceEnabled && locatedCopy.profile) {
    const vcallSites = locatedCopy.profile.vcalls;
    for (const off of vcallSites) {
      try {
        Interceptor.attach(driver.base.add(off), {
          onEnter(args) {
            const target = this.context.rax;
            emit({
              kind: "vcall_trace",
              target: target.toString(),
              target_resolved: resolveModule(target),
              ret: this.returnAddress.toString(),
              args: [
                "rcx=" + args[0].toString(),
                "rdx=" + args[1].toString(),
                "r8=" + args[2].toString(),
                "r9=" + args[3].toString(),
              ],
            });
          },
        });
      } catch (_e) {}
    }
  }
}

// 队列项（8 字节 = 2 字节头 + 3 个 16 位小端 usage）转成 9 字节 IOCTL
// 报告格式（01 00 00 + 3 个 usage），供应用侧 hogp_ioctl_payload 解析。
// 实测：上键队列项 00 00 52 00 00 00 00 00 ↔ IOCTL 01 00 00 52 00 00 00 00 00。
function queueToIoctlHex(src, len) {
  if (len !== 8) {
    return "";
  }
  try {
    const bytes = new Uint8Array(src.readByteArray(8));
    let out = "010000";
    for (let i = 2; i < 8; i++) {
      out += bytes[i].toString(16).padStart(2, "0");
    }
    return out;
  } catch (_e) {
    return "";
  }
}

// 轮询设置页写入的 eat-mode.txt（内容为 "1"/"0"），运行中热切换吃掉模式。
function pollEatModeFile() {
  try {
    if (typeof File === "undefined") {
      return;
    }
    const file = new File(eatModePath, "r");
    const text = file.readText();
    file.close();
    const trimmed = text.trim();
    if (trimmed !== "1" && trimmed !== "0") {
      return;
    }
    const enabled = trimmed === "1";
    if (enabled !== eatEnabled) {
      eatEnabled = enabled;
      emit({ kind: "eat_mode_changed", eat_enabled: enabled });
    }
  } catch (_e) {}
}

function scheduleReconnect() {
  if (reconnectTimer !== null) {
    return;
  }
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectToHub();
  }, RECONNECT_MS);
}

function markDisconnected(current) {
  if (output !== current) {
    return;
  }
  output = null;
  connection = null;
  scheduleReconnect();
}

function emit(payload) {
  const current = output;
  if (current === null) {
    scheduleReconnect();
    return;
  }
  const line = JSON.stringify(payload) + "\n";
  writeChain = writeChain
    .then(() => current.writeAll(asciiBytes(line)))
    .catch(() => markDisconnected(current));
}

async function connectToHub() {
  if (output !== null || connecting) {
    return;
  }
  connecting = true;
  try {
    const conn = await Socket.connect({
      family: "ipv4",
      host: host,
      port: port,
    });
    connection = conn;
    output = conn.output;
    emit({
      kind: "ready",
      pid: Process.id,
      hook_installed: hookInstalled,
      eat_enabled: eatEnabled && !!(locatedCopy && locatedCopy.addr),
      trace_enabled: traceEnabled,
      copy_rva: locatedCopy && locatedCopy.addr ? "0x" + locatedCopy.rva.toString(16) : "",
      copy_how: locatedCopy && locatedCopy.how ? locatedCopy.how : "",
      copy_error: locatedCopy && locatedCopy.error ? locatedCopy.error : "",
    });
  } catch (_error) {
    output = null;
    connection = null;
    scheduleReconnect();
  } finally {
    connecting = false;
  }
}

function installHook() {
  if (hookInstalled) {
    return;
  }
  const ntdll = Process.findModuleByName("ntdll.dll");
  const target = ntdll ? ntdll.findExportByName("NtDeviceIoControlFile") : null;
  if (target === null) {
    emit({ kind: "error", message: "NtDeviceIoControlFile export not found" });
    return;
  }
  Interceptor.attach(target, {
    onEnter(args) {
      stats.calls++;
      // 只对目标 IOCTL 记录输出缓冲区，避免触碰其它 IOCTL 的 args[8]。
      this.capture = args[5].toUInt32() === READ_CHARACTERISTIC_IOCTL;
      if (this.capture) {
        this.output = args[8];
        this.outputLength = args[9].toUInt32();
      }
    },
    onLeave(retval) {
      if (!this.capture) {
        return;
      }
      stats.captured++;
      const status = retval.toUInt32();
      if (status === STATUS_SUCCESS) {
        stats.success++;
        if (this.outputLength === EXPECTED_OUTPUT_LENGTH && !this.output.isNull()) {
          try {
            const rawHex = hex(this.output, this.outputLength);
            if (rawHex) {
              // 吃掉模式下，应用调度信号改由 0x2859c 转发点上报（那里
              // 才能拿到清零前的真实报告）；这里只上报原始读特征数据，
              // 避免同一按键被上报两次。
              if (!eatEnabled) {
                emit({ kind: "gatt_read", raw: rawHex, eaten: false });
              }
            }
          } catch (error) {
            emit({ kind: "error", message: String(error) });
          }
        }
      } else if (status === STATUS_PENDING) {
        // 只计数不读取：异步完成的缓冲区在 onLeave 时尚未填充，
        // 延迟读取可能读到已释放/复用的内存，反而更危险。
        stats.pending++;
      } else {
        stats.other_status++;
      }
    },
  });
  hookInstalled = true;
}

setInterval(() => {
  if (output === null) {
    scheduleReconnect();
  } else {
    emit({ kind: "heartbeat", pid: Process.id, stats: stats });
  }
}, HEARTBEAT_MS);

setInterval(() => {
  pollEatModeFile();
}, EAT_POLL_MS);

rpc.exports = {
  async init(_stage, parameters) {
    if (parameters && parameters.host) {
      host = parameters.host;
    }
    if (parameters && parameters.port) {
      port = parameters.port;
    }
    if (parameters && parameters.eat_file) {
      eatModePath = parameters.eat_file;
    }
    if (parameters && parameters.eat !== undefined) {
      eatEnabled = parameters.eat === true || parameters.eat === "true";
    }
    if (parameters && parameters.trace !== undefined) {
      traceEnabled = parameters.trace === true || parameters.trace === "true";
    }
    // 拷贝点钩子必须在连接前装好：eat 可运行时热切换，
    // 不能在初始化时因 eat=false 而漏装。
    installReportPathHooks();
    installHook();
    await connectToHub();
  },
};

try {
  // 只装 hook，不在这里连接：连接由 rpc.exports.init 在读取 config 参数
  // （host/port/eat）之后发起，避免 ready 消息带上默认的 eatEnabled=false。
  installHook();
} catch (_error) {}
