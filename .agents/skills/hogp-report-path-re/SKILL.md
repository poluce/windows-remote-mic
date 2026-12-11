---
name: hogp-report-path-re
description: 逆向 Windows HOGP 驱动（microsoft.bluetooth.profiles.hidovergatt.dll）定位遥控器 HID 报告的真实转发/写入点；Windows 更新导致「返回/音量键旁路失效」「吃掉模式失效」时按本 skill 逐步重定位并补进偏移表。含 2026-12-08 KB 更新后的完整实战步骤（运行时 backtrace 一击定位法）。
---

# HOGP 报告路径逆向与拦截点重定位

## 适用场景

- Remote Mic 的 Frida 旁路（`crates/core-hid/src/rc003_hid_tap.js`）注入失效：按键吃不到、系统仍响应、或 WUDFHost 崩溃。
- Windows 更新 / 驱动更新后，`microsoft.bluetooth.profiles.hidovergatt.dll` 的代码偏移变化，旧的 hook 地址（如 `0x20080`）不再指向报告拷贝点。
- 需要重新找到「报告从 GATT 通知到内核 HID 驱动」这条链路上的真实写入点。

## 背景：已探明的报告数据流（务必先理解）

遥控器按键的真实路径（2026-09 实测，Windows 11 26100）：

```
遥控器按键
  → BLE GATT 通知到达 WUDFHost.exe 中的 HOGP 驱动
  → 驱动把报告转成 8 字节队列项（4×u16 usages），放入环形队列
  → 处理函数取出队列项                 （2026-09: 0x20720  / 2026-11: 0x28c30）
  → 拷贝函数分配 WDF 请求缓冲区          （2026-09: 0x1febc  / 2026-11: 0x283d8）
  → 函数内 memcpy 拷进请求缓冲区         （2026-09: 0x20080  / 2026-11: 0x2859c）← 真正的写入点
  → WUDFx02000.dll+0xcd90 完成 WDF 请求（information=报告长度）
  → 内核 HID 驱动读取该缓冲区 → Raw Input / 系统响应
  → 处理完后驱动再发 READ_CHARACTERISTIC_IOCTL(0x80018483) 作为「补读」
```

括号里是各版本 RVA，**不要在代码里写死**——脚本运行期自适应定位。

关键结论（都是踩坑换来的）：

1. **`READ_CHARACTERISTIC_IOCTL = 0x80018483` 不是报告来源**。它是报告处理完之后才发出的「补读/续读」，输出缓冲区实测返回全零（GATT 通知已把特征值消费掉）。**清零这个 IOCTL 的输出缓冲区永远无效**——旧 eat 模式失败的根本原因。
2. **报告走 GATT 通知 → 队列项**，系统真正消费的是队列项经 memcpy 拷入的 WDF 请求缓冲区。
3. 队列项格式是 **8 字节 = 4×u16 usages**（如 `00 00 52 00 00 00 00 00` 表示上键 0x0052 在第 2 槽），与 IOCTL 输出的 9 字节格式（`01 00 00` + 3×u16）不同。
4. 驱动用**编码指针**保存 WDF 对象：真实指针 = `~encoded & ~7`，对象头 `+0x10` 处有类型魔数（0x1003 / 0x1008）。

## 当前版本的关键偏移（运行时会再核对，不要只改这里）

脚本 `rc003_hid_tap.js` 注入时自己定位拷贝点：优先匹配
`mov r8,[rsi+8]; sub r8,[rsi]; … mov rdx,[rsi]; call memcpy`，
匹配不到再使用下表，且该地址必须仍是 `call memcpy`。多处匹配或都对不上时不挂钩、不拦截。
下表只是已知版本的回退，驱动更新后要补一行，不能把旧行删掉。

`microsoft.bluetooth.profiles.hidovergatt.dll`（base 运行时获取）：

| 偏移 | 含义 |
| --- | --- |
| `+0x28c30` | 报告处理函数（环形队列出队 → 转发 → 补读） |
| `+0x283d8` | 报告拷贝/分配函数（调 `[A+0x548]` 分配缓冲区） |
| `+0x2859c` | **memcpy 调用点 = 真实写入点**（dst=转发缓冲区, src=队列项） |
| `+0x284f3` | 间接调用点：`[A+0x548]` 分配请求缓冲区 |
| `+0x28fb2` | 间接调用点：`[A+0x580]` 错误路径 |
| `+0x2905c` | 间接调用点：`[A+0x520]` 完成请求（触发补读 IOCTL） |
| `+0x32010` | 间接调用跳板：`jmp 0x2ea20` → `jmp rax`。只钩 call 点，不要钩这个跳板 |
| `+0x2e9e0` | memcpy 导入 thunk：`jmp [rip]`。不要钩 |
| `+0x32dc0` | 全局 A：函数表/接口指针（槽位见下） |
| `+0x32dc8` | 全局 B：WDF 对象（COM 接口在对象 +0x1c0 处） |

2026-11-11 这版 DLL（282624 字节）里，上一版的 `0x20080` 已是 `nop`（字节 `0f1f440000`），
`0x246d0` 不再是 memcpy。返回键实测补读落在 `+0x29061`（`call 0x32010` 的下一条）。

函数表槽位（A 指向 WUDFx02000.dll 的接口表）：

| 槽位 | 目标 | 作用 |
| --- | --- | --- |
| `+0x2d8` | WUDFx02000.dll+0x8ff0 | 创建请求对象（输入模板对象，输出编码指针） |
| `+0x520` | WUDFx02000.dll+0xcd90 | 完成请求（status, information=报告长度） |
| `+0x548` | WUDFx02000.dll+0x1aab0 | 为请求分配缓冲区（size, &buf, &handle） |
| `+0x580` | WUDFx02000.dll+0x78de0 | 错误路径处理 |

## 2026-12-08 实战复盘：KB 更新后拷贝点失效的完整定位链

这次是最典型的一次「软件没改、系统更新、返回键突然收不到」。**照这个顺序走一遍即可**，
前面几步都是为了把搜索范围从「整个驱动」缩到一个 `call` 指令。

### 症状判别：先分清「钩子全死」还是「只死了拷贝点」

- 日志里 `[hid-tap] hook 统计: calls=…, captured=…, success=…` 还在涨 → **IOCTL 钩子活着**，
  WUDFHost 注入正常，不是钩子系统整体失效。
- 但 `HOGP 载荷 usage` / `已吃掉按键` / `特殊按键` 一条都不出现 → 说明 `0x20080` 那个
  **拷贝点钩子再也没被调用**。
- 结论：不是「钩子失效」，是**钩在了一条已经不再是 memcpy 的指令上**。

### 第 1 步：静态核对旧偏移是否还成立（1 分钟，先排除猜错）

直接读 DLL 字节，确认旧地址已经不是 `call memcpy`：

```powershell
python -c "import pathlib; d=pathlib.Path(r'<DriverStore>\Microsoft.Bluetooth.Profiles.HidOverGatt.dll').read_bytes(); print(hex(0x20080), d[0x20080:0x20086].hex())"
```

- 期望：`e8 xx xx xx xx`（call）。实测拿到 `0f1f440000`（5 字节 nop 填充）→ 偏移作废，继续往下走。
- 顺带核对 memcpy 导入 thunk 是否也变了（旧 `0x246d0` 实测已变成普通函数收尾）。

### 第 2 步：找到这版真正的 memcpy thunk

解 PE 导入表，找 `api-ms-win-crt-private-l1-1-0.dll!memcpy`，再在 `.text` 里找
`64 ff 25 <disp32>` 且槽位指向该 IAT 项的 thunk。本次得到 `+0x2e9e0`（旧的是 `0x246d0`）。

```python
# 关键：从 IAT 槽位反查 thunk，不要靠常量扫描
if bytes[i] == 0xff and bytes[i+1] == 0x25:
    slot = image_base + i + 6 + disp32
    if *slot == real_memcpy_address: 命中
```

### 第 3 步：别急着静态认人（关键教训）

把所有 `call <memcpy>` / `call <memmove>` 列出来、按「长度参数」过滤，本次有 **13 个候选**，
其中 `0x2859c` 就在列表里，但光看静态**无法判断哪个是报告拷贝**（都是 8 字节搬运）。
上一步的 skill 老版本就是因为靠猜 + 靠 pdata 函数大小去筛，浪费了很久。

### 第 4 步：用运行时 backtrace 一击定位（本次的关键手法）

不要静态猜，让**真实按键**告诉你地址。在 IOCTL 钩子里加一段一次性探针：

```js
function findDriverFrame(context) {
  const driver = Process.findModuleByName("microsoft.bluetooth.profiles.hidovergatt.dll");
  if (!driver) return null;
  const frames = Thread.backtrace(context, Backtracer.ACCURATE);
  for (const addr of frames) {
    if (addr.compare(driver.base) >= 0 && addr.compare(driver.base.add(driver.size)) < 0) {
      return driver.name + "+0x" + addr.sub(driver.base).toString(16);
    }
  }
  return null;
}
```

挂在 `onLeave`（`STATUS_SUCCESS`、输出长度 9）里，**每个不同帧只报一次**，避免刷屏：

```js
if (status === STATUS_SUCCESS && this.outputLength === 9) {
  const frame = findDriverFrame(this.context);   // 注意是 this.context，不是 returnAddress
  if (frame && !seen[frame]) { seen[frame] = true; emit({ kind: "report_path", src: frame, hex: rawHex }); }
}
```

- 重新注入后**按一次返回键**，日志立刻给出：
  `报告处理: func=ioctl_ret src=microsoft.bluetooth.profiles.hidovergatt.dll+0x29061 len=9 hex=010000f10000000000`
- `hex` 里的 `f1` 就是返回键 `0xF1`，确认这条帧就是报告消费链。
- 这比静态反汇编快一个数量级：**先拿到真实帧，再反汇编，不要反过来**。

### 第 5 步：从返回帧反向锁定处理函数与拷贝点

1. 返回帧 `+0x29061` 的前一条就是 `call 0x32010`（间接调用跳板，`+0x2905c`）→ 这是
   **完成请求**调用（`[A+0x520]`）。
2. 用 `.pdata` 的 `RUNTIME_FUNCTION` 表（`begin/end/unwind` 三元组，每项 12 字节）
   查出 `0x29061` 属于函数 `+0x28c30`~`+0x291bd` → 这就是报告处理函数。
3. 在处理函数里找「分配 → 拷贝 → 完成」三段式：
   - `+0x284f3`：`call 0x32010`，`rax = [A+0x548]`（分配请求缓冲区）
   - `+0x28ed5`：`call 0x283d8`（把队列项交给拷贝函数）
   - `+0x2905c`：`call 0x32010`，`rax = [A+0x520]`（完成请求）
4. 反汇编 `+0x283d8` 这个函数，在尾部找到真正的拷贝：
   ```
   00028587  mov  r8, [rsi+8]     ; len = end - begin
   0002858b  sub  r8, [rsi]
   0002858e  mov  rcx, [rsp+0xc8]
   00028596  add  rcx, rdi
   00028599  mov  rdx, [rsi]       ; src = 队列项数据
   0002859c  call 0x2e9e0         ; ← memcpy：真实写入点
   ```
   → **新拷贝点 = `+0x2859c`**。

### 第 6 步：把它变成特征，而不是又一个硬编码

实测字节 `4c8b4608 4c2b06 … 488b16 e8`（`mov r8,[rsi+8]; sub r8,[rsi]; … mov rdx,[rsi]; call rel32`）
在本版 DLL 里**唯一命中**。于是脚本改成运行期自适应定位（见下节），
`0x20080` / `0x2859c` 降级为「已知版本回退表」。

### 第 7 步：换脚本生效的两个必做动作（每次都踩）

- `rc003-hid-tap.js` 是 `include_str!` 编进二进制的 → **必须 `cargo build` 重新编译应用**，
  直接改 `C:\ProgramData\RemoteMic\hid-tap\rc003-hid-tap.js` 不会被下次注入覆盖（会被覆盖回旧内容）。
- 已在跑脚本的 WUDFHost 不会被自动换脚本 → 要从 `injected-pid.txt` 取 PID，
  **提权 `taskkill /F /PID <pid>`**（普通权限会被 Access denied），再重启应用让它重新注入。
- 验证注入成功：日志出现
  `Frida 脚本已连接并上报 ready（… 拷贝点=0x2859c，定位=signature）`。
- 再验证一次：`hook 统计` 在涨、按返回键出现 `HOGP 载荷 usage: 0x00F1`、`已吃掉按键`、`特殊按键 usage=0xF1`。

## 运行期自适应定位（已落地，别再改回硬编码）

`crates/core-hid/src/rc003_hid_tap.js` 的 `locateCopySite()`：

1. **签名扫描（主路径）**：在驱动映像里找 `4c 8b 46 08 4c 2b 06`，
   向后 40 字节内找 `48 8b 16 e8`，校验 `call` 目标确实是 memcpy（IAT thunk 比对）。
2. **已知版本回退**：签名没命中时，逐个核对 `KNOWN_COPY_SITES` 里的地址是否仍是 `call memcpy`。
   目前两份：`pre-2026-11`（`0x20080`）、`2026-11-11`（`0x2859c`）。
3. **对不上就停手**：多处命中、或全都不命中 → **不挂钩、不清零**，
   发 `copy_error` 上报为旁路状态。宁可返回/音量暂时不接管，**也不能把用户按键吃掉又没人消费**。

这条规则是在修好本次故障后专门加的产品约束：软件必须能在「用户没更新系统」和
「用户已更新系统」两种机器上都安全。

## 新增一个偏移分支的步骤（下次系统更新照着做）

1. 按上面前 5 步拿到新拷贝点 RVA，确认它确实是 `call memcpy` 且 `src = [rsi]`。
2. 在 `KNOWN_COPY_SITES` **追加一条**，不要删旧的（老系统用户还在用）。
   下面是形状，地址必须换成第 5 步对出来的新 RVA，不要把现有的 `0x2859c` 再抄一遍：
   ```js
   {
     id: "YYYY-MM-DD",
     memcpy: 0xNEW_CALL,       // call memcpy 的指令地址
     reportEntry: 0xNEW_ENTRY, // 含这段 memcpy 的函数入口，仅追踪模式用
     vcalls: [0xALLOC, 0xERROR, 0xCOMPLETE],
   },
   ```
3. 同步更新本 skill 的偏移表和 `AGENTS.md` §5.1。旧行保留，新行追加。
4. 若新版本连签名都对不上（拷贝指令被重写），优先**放宽签名**（换更稳定的邻近指令），
   而不是再堆一个硬偏移。
5. 验证三件事：注入日志里的 `拷贝点`/`定位`、按返回键能吃到 `0x00F1`、
   把 eat 关掉后 `[raw_input]` 能回来（证明没把系统原生通道搞坏）。


## 首次定位（2026-09-01）的通用方法论（仍然有效）

> 这套方法是**从零建立**数据流时用的；偏移失效后的重定位直接走上面「2026-12-08 实战复盘」更快。
> 下面第 1/2 步与实战复盘的第 4/5 步是同一件事，读一处即可。

### 第 1 步：从 IOCTL 钩子拿驱动侧返回地址

- 钩 `NtDeviceIoControlFile`，只捕获 `READ_CHARACTERISTIC_IOCTL` 且 `STATUS_SUCCESS`、输出长度 9 的情况。
- 用 `Thread.backtrace(context, Backtracer.ACCURATE)` 找**第一个落在驱动模块内的返回地址**（`findDriverFrame`）。
- 注意：直接看 `this.returnAddress` 只会看到 kernel32 的 `DeviceIoControl` 包装，必须走 backtrace。

### 第 2 步：静态反汇编驱动 DLL

- DLL 位置：`C:\Windows\System32\DriverStore\FileRepository\hidbthle.inf_*\Microsoft.Bluetooth.Profiles.HidOverGatt.dll`。
- 拷到 WSL 用 `objdump -d -M intel` 反汇编（PE 格式直接支持）。
- 从返回地址向前找函数头（`int3` 填充之后），向后读完整函数。
- 识别特征：环形队列出队（`[rdi+0x28/0x30/0x38/0x40]` 的 mask/索引运算）、WPP 追踪调用（`[rsp+0x20]=level, [rsp+0x30]=line`）、`call 0x28010` 间接调用、`call 0x246d0` memcpy。

### 第 3 步：识别「分配 → 拷贝 → 完成」三段式

报告处理函数里必然出现：

1. 一次间接调用创建/格式化请求（输出一个编码指针到栈局部变量）；
2. 一个 `memcpy(dst, src, len)`，src 是队列项缓冲区，len 是 8（或 8+1）；
3. 一次间接调用完成请求（最后一个参数是报告长度）。

**memcpy 的 src 就是拦截点**：在 memcpy 执行前清零 src，转发缓冲区自然得到全零，系统看不到按键。

### 第 4 步：运行时验证（只钩 call 指令/函数入口，绝不钩 jmp thunk）

在 Frida 脚本里对**具体 call 指令地址**和**函数入口**挂 `Interceptor.attach`：

```js
// 函数入口：读队列项报告
Interceptor.attach(driver.base.add(0x1febc), {
  onEnter(args) {
    const begin = args[3].readPointer();
    const end = args[3].add(8).readPointer();
    const len = end.sub(begin).toUInt32();
    // 上报 hex(begin, len)
  },
});
// memcpy 调用点：记录 + 吃掉
Interceptor.attach(driver.base.add(0x20080), {
  onEnter(args) {
    const dst = args[0], src = args[1], len = args[2].toUInt32();
    // 先记录原始 hex，再清零 src（eat 模式）
    for (let i = 0; i < len; i++) src.add(i).writeU8(0);
  },
});
// 间接调用点：rax 是目标函数
Interceptor.attach(driver.base.add(0x20b4c), {
  onEnter(args) {
    const target = this.context.rax; // 解析到模块+偏移
  },
});
```

### 第 5 步：dump 全局函数表识别框架方法

读 `A=[base+0x32dc0]`，遍历 `A+0x000..A+0x600` 每个非空指针，用 `Process.findModuleByAddress` 解析到 `模块+偏移`。再对照 WUDFx02000.dll 的 pdata/反汇编确认方法语义（编码指针解码、魔数检查、完成请求等）。

### 第 6 步：二进制验证（有/没有，不要用多/少）

- 开启 eat 后按「上」：日志必须**没有** `[raw_input] 遥控器键盘事件`，且出现「吃掉报告」。
- 关闭 eat 再按：`[raw_input]` 必须出现。
- 同时确认旁路连接不断开、WUDFHost 不崩（查事件日志 Application 里 WUDFHost 的 1000/1001）。

## 遇到的问题与规避点（血泪清单）

| 问题 | 现象 | 规避 |
| --- | --- | --- |
| 清零 IOCTL 输出缓冲无效 | 系统仍响应按键 | 先搞清数据流再选拦截点；补读 IOCTL 的输出不是系统消费的数据 |
| 钩 ucrtbase 的 memcpy 抓不到驱动调用 | 无 memcpy 日志 | API-set 转发器隔在中间，返回地址不在驱动模块；改钩驱动自己的 thunk 或 call 指令 |
| **钩 jmp thunk（0x28010/0x246d0）导致 WUDFHost fastfail** | 注入后 3~5 秒 WUDFHost 崩溃（0xc0000409，frida-gadget.dll+0x1006a2d），应用反复弹 UAC | **绝不 `Interceptor.attach` jmp 指令**；只钩函数入口和 call 指令 |
| jmp thunk 上挂 onLeave | 同上崩溃 | 同上；onLeave 会压返回地址，被调函数抛 C++ 异常时栈展开直接炸 |
| call 指令上挂 onLeave | onLeave 不触发/不可靠 | 需要「拷贝后清零」时改为 **onEnter 里清零 src**，让 memcpy 自然拷零 |
| JS 发中文消息写坏 socket | Rust 端报 `stream did not contain valid UTF-8`，旁路反复断开重连 | `charCodeAt & 0xff` 会截断中文；emit 必须做真正的 UTF-8 编码 |
| 反汇编只看到 kernel32 包装 | 找不到驱动代码 | 用 `Thread.backtrace` 找驱动模块帧，不要用 `this.returnAddress` |
| 扫描 IOCTL 常量 0x80018483 无结果 | 常量不是立即数 | 别指望字节扫描；从 backtrace 定位调用点 |
| 杀掉 WUDFHost 后宿主不重生 | 旁路一直「未找到 HostPid」 | 遥控器断电重开 + 应用重连 |
| 应用重启后跳过注入（旧脚本还在跑） | 改了脚本不生效 | 读 `%PROGRAMDATA%\RemoteMic\hid-tap\injected-pid.txt`，手动 taskkill 该 PID（需 UAC）再重连 |
| 宿主崩溃循环导致反复弹 UAC | 用户被弹窗轰炸 | 先修脚本再注入；`INJECT_ATTEMPTED_PID` 只挡同一 PID，宿主一换又会弹 |
| WDF 对象指针看不懂 | 参数像内核地址（0xffff…） | 是编码指针：`~ptr & ~7` 解码，`+0x10` 有魔数 0x1003/0x1008 |
| 队列项格式与 IOCTL 输出不同 | 8 字节 vs 9 字节 | 队列项 = 4×u16 usages（首槽常为 0）；IOCTL 输出 = `01 00 00` + 3×u16 |

## 驱动更新后重新定位的 Playbook

> 先看上面的「2026-12-08 实战复盘」，那是最短路径。这里是完整清单，包含函数表等重活。

1. **确认失效**：开 trace 按「上」，看日志里 `报告处理`/`memcpy 追踪` 是否还出现、`[raw_input]` 是否又回来了。
2. **重新拿返回地址**：IOCTL 钩子 + backtrace 找新驱动里的调用帧（`findDriverFrame` 逻辑不变）。
3. **重新反汇编**：从 DriverStore 拷新 DLL，objdump 找新函数。老特征仍然有效：
   - 环形队列（`[rdi+0x28/0x30/0x38/0x40]`）；
   - WPP 追踪（`[rsp+0x20]=level`、`[rsp+0x30]=line`）；
   - `call <间接调用 thunk>` 三段式（创建请求 → memcpy → 完成请求）；
   - memcpy 的 src 是队列项、len=8。
4. **重新 dump 函数表**：读新 `A/B` 全局（偏移可能变，先找 `lea r8,[rip+…]` 引用 `B` 的初始化代码），解析 WUDFx 槽位。
5. **只钩 call 指令/函数入口验证**，确认新 memcpy 调用点后，把 eat 清零逻辑搬过去。
6. **把新偏移加进 `KNOWN_COPY_SITES`，并确认签名仍能单独命中**；签名优先，硬偏移只当回退。
7. **二进制验证**：eat 开 → 无 `[raw_input]`；eat 关 → 有 `[raw_input]`；连接不断、宿主不崩。


## 已知缺口与闭环方案

- **eat 开启后，应用自己的 Raw Input 也收不到信号**：清零发生在驱动转发之前，系统与应用共用的 Raw Input 通道一起被切断，映射动作不会触发。
- **闭环方案（已实现并真机验证，2026-09-01）**：在拷贝点（当前版本的 memcpy call）的 onEnter 里，**先**把清零前的队列项原始报告转成 9 字节 IOCTL 格式（`01 00 00` + 队列项字节 2..8 的 3 个 usage），以 `gatt_read` 消息发给应用调度器，**再**清零 src。这样系统看不到按键，应用照常注入映射动作。
- 转换函数（实测对应关系：上键队列项 `00 00 52 00 00 00 00 00` ↔ IOCTL `01 00 00 52 00 00 00 00 00`）：

```js
function queueToIoctlHex(src, len) {
  if (len !== 8) return "";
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
```

- 验证标准：eat 开 → 系统无 `[raw_input]`，但应用日志出现 `HOGP 载荷 usage: 0x0052` 且映射动作执行；eat 关 → 系统有 `[raw_input]`。

## 最终落定（2026-09-01，已全部真机验证）

- **默认开启 + 设置页开关**：`config.json` 的 `hid_tap_eat`（默认 `true`）；后端写入 `%PROGRAMDATA%\RemoteMic\hid-tap\eat-mode.txt`，Frida 脚本每秒轮询热更新，切换不弹 UAC、不重新注入。
- **应用侧闭环**：全部 13 键经旁路进 `KeyDispatcher` 映射表；麦克风默认 Press→Voice、Release→Voice（**长按门控**：达到长按阈值才发 Press，长按结束才发 Release，快速点按不触发）；普通键单击/双击/长按；长按只触发一次；长按阈值/双击窗口可设置并热更新。
- **看门狗**：自动释放兜底 2000ms（松开报告丢失时），带日志；150ms 会把长按截断成单击，勿回退；**麦克风 `0x3E` 禁用自动释放**（长按由真实 HID release / ATVV AudioStopped 结束，否则 2s 超时会提前触发 Release 导致第二次 Win+H 取消语音输入）。
- 拦截关闭时旁路跳过 `0x3E`（麦克风由 Raw Input 投递），避免双路。
- **菜单键闭环（快捷菜单）**：默认映射 `ToggleQuickMenu`；打开快捷菜单时调度器进入 `InputMode::QuickMenu`，方向/确定/菜单/返回等键以 `quick-menu-key` 事件直转菜单窗口，不触发普通映射；关闭后恢复普通模式。

## 附录：可复用代码模板（本次验证可用的完整骨架）

以下代码来自 `crates/core-hid/src/rc003_hid_tap.js`，驱动更新后只需改偏移常量。

```js
// ---- 基础工具 ----
function hex(pointer, length) {
  if (pointer.isNull() || length <= 0) return "";
  const bytes = new Uint8Array(pointer.readByteArray(length));
  let result = "";
  for (let i = 0; i < bytes.length; i++) {
    result += bytes[i].toString(16).padStart(2, "0");
  }
  return result;
}

function resolveModule(addr) {
  if (addr.isNull()) return "null";
  try {
    const m = Process.findModuleByAddress(addr);
    if (m) return m.name + "+0x" + addr.sub(m.base).toString(16);
  } catch (_e) {}
  return addr.toString();
}

function readPointer(addr) {
  try { return addr.readPointer(); } catch (_e) { return ptr(0); }
}

// emit 必须用真正的 UTF-8 编码（charCodeAt & 0xff 会截断中文，
// 写坏 socket，Rust 端报 stream did not contain valid UTF-8）
function utf8Bytes(text) {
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
        out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 0x3f),
                 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
      } else {
        out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
      }
    } else {
      out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
    }
  }
  return out;
}

// ---- 驱动帧定位 ----
function findDriverFrame(context) {
  const driver = Process.findModuleByName(
    "microsoft.bluetooth.profiles.hidovergatt.dll");
  if (!driver) return null;
  try {
    const bt = Thread.backtrace(context, Backtracer.ACCURATE);
    for (const addr of bt) {
      if (addr.compare(driver.base) >= 0 &&
          addr.compare(driver.base.add(driver.size)) < 0) {
        return addr;
      }
    }
  } catch (_e) {}
  return null;
}

// ---- 全局对象与函数表 ----
function readGlobalAB() {
  const driver = Process.findModuleByName(
    "microsoft.bluetooth.profiles.hidovergatt.dll");
  if (!driver) return { a: ptr(0), b: ptr(0) };
  return {
    a: readPointer(driver.base.add(0x32dc0)), // 函数表/接口指针
    b: readPointer(driver.base.add(0x32dc8)), // WDF 对象
  };
}

function dumpGlobalTable() {
  const { a, b } = readGlobalAB();
  const table = [];
  if (!a.isNull()) {
    for (let off = 0; off < 0x600; off += 8) {
      const p = readPointer(a.add(off));
      if (!p.isNull()) {
        table.push("+0x" + off.toString(16) + ": " + p + " -> " + resolveModule(p));
      }
    }
  }
  // 上报 table，对照 WUDFx02000.dll 反汇编识别每个槽位的方法语义
}

// ---- 报告路径钩子（核心，只钩函数入口和 call 指令）----
function installReportPathHooks() {
  const driver = Process.findModuleByName(
    "microsoft.bluetooth.profiles.hidovergatt.dll");
  if (!driver) return;

  // 1) 报告处理函数入口：r9 指向队列项 {begin,end}，报告在 [begin,end)
  Interceptor.attach(driver.base.add(0x1febc), {
    onEnter(args) {
      const begin = args[3];
      if (begin.isNull()) return;
      try {
        const end = begin.readPointer();
        const endPtr = args[3].add(8).readPointer();
        const len = endPtr.sub(end).toUInt32();
        if (len >= 1 && len <= 64) {
          emit({ kind: "report_path", src: end.toString(),
                 len: len, hex: hex(end, Math.min(len, 16)) });
        }
      } catch (_e) {}
    },
  });

  // 2) memcpy 调用点 = 真实写入点：dst=转发缓冲区, src=队列项
  Interceptor.attach(driver.base.add(0x20080), {
    onEnter(args) {
      const dst = args[0], src = args[1], len = args[2].toUInt32();
      if (len < 1 || len > 64 || src.isNull() || dst.isNull()) return;
      // 先记录原始报告
      emit({ kind: "memcpy_trace", dst: dst.toString(), src: src.toString(),
             len: len, hex: hex(src, Math.min(len, 16)) });
      if (!eatEnabled) return;
      // 闭环：先把原始报告转 9 字节格式发给应用调度，再清零 src
      const ioctlHex = queueToIoctlHex(src, len);
      if (ioctlHex) emit({ kind: "gatt_read", raw: ioctlHex, eaten: true });
      try {
        for (let i = 0; i < len; i++) src.add(i).writeU8(0);
        emit({ kind: "eaten_report", message: "eaten len=" + len });
      } catch (_e) {}
    },
  });

  // 3) 三个框架间接调用点：rax 是目标函数（仅追踪用）
  for (const off of [0x2097f, 0x20aa2, 0x20b4c]) {
    Interceptor.attach(driver.base.add(off), {
      onEnter(args) {
        const target = this.context.rax;
        emit({ kind: "vcall_trace", target: target.toString(),
               target_resolved: resolveModule(target),
               args: ["rcx=" + args[0], "rdx=" + args[1],
                      "r8=" + args[2], "r9=" + args[3]] });
      },
    });
  }
}
```

**使用提醒**：附录里的偏移（`0x1febc`/`0x20080`/…）是 **2026-09 版**的 RVA，只作代码结构参考；
当前脚本已改为运行期定位（`locateCopySite`），新版本按上面「新增一个偏移分支的步骤」补表即可，
代码结构不用改。

## 操作环境速查

- 日志：`%LOCALAPPDATA%\RemoteMic\RC003\remote-mic.log`（WSL 路径 `/mnt/c/Users/<用户>/AppData/Local/RemoteMic/RC003/remote-mic.log`）。
  - 注意日志 2 MiB 轮转，查「昨天那次按键」要连 `remote-mic.<时间戳>.log` 一起查。
  - `HOGP 载荷 usage` / `特殊按键` 是 DEBUG 级，排查前先开 DEBUG。
- 环境变量：`REMOTE_MIC_HID_TAP_EAT=1`、`REMOTE_MIC_HID_TAP_TRACE=1`（tauri dev 启动时设置）。
- 注入状态文件：`%PROGRAMDATA%\RemoteMic\hid-tap\injected-pid.txt`。
- 杀 WUDFHost 需 UAC：`Start-Process taskkill -ArgumentList '/PID','<pid>','/F' -Verb RunAs -Wait`。
- 崩溃取证：事件查看器 Application 日志，WUDFHost 1000/1001，异常 0xc0000409 + frida-gadget.dll 偏移 = fastfail。
- **改脚本生效链**（每次都要走完，少一步就是「改了没反应」）：
  1. 改 `crates/core-hid/src/rc003_hid_tap.js`（`include_str!` 编进二进制，**不能直接改 ProgramData 里那份**）；
  2. `cargo build -p remote-mic` 重新编译；
  3. 从 `injected-pid.txt` 取 PID，提权 `taskkill /F`；
  4. 重启应用（`npm run tauri dev`），等日志出现 `已注入 pid=` + `ready（… 拷贝点=…，定位=…）`；
  5. 按一次返回键验证 `HOGP 载荷 usage: 0x00F1`。
- 静态分析工具：Windows 上 `python` + `capstone`（`pip install capstone`，本次用 5.0.7）即可反汇编 PE，
  不需要 WSL/objdump；PE 解析（节表、导入表、`.pdata`、重定位）用 `struct` 手写十几行就够，
  模板见上面「第 5 步」和脚本里的 `findMemcpyThunks`。
- 读 `.pdata` 找函数边界：`RUNTIME_FUNCTION` 三元组 `(begin, end, unwind)`，每项 12 字节，
  用 `begin <= rva < end` 判定某地址属于哪个函数——比手动找 `int3` 填充可靠。

