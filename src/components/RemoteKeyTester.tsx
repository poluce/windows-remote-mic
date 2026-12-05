import { useEffect, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Xiaomi2ProRemote } from "./Xiaomi2ProRemote";
import "./RemoteKeyTester.css";

export type KeyCalibration = {
  button: string;
  code: string;
  key: string;
  vkey?: number;
};

export const REMOTE_KEYS: Array<{
  id: string;
  name: string;
  defaultCode: string;
  aliases?: string[];
  defaultVKey?: number;
}> = [
  { id: "power", name: "电源", defaultCode: "Escape", aliases: ["Power", "Sleep", "SystemSleep", "Escape", "BrowserStop"], defaultVKey: 27 },
  { id: "mic", name: "麦克风", defaultCode: "F5", aliases: ["F5", "VoiceCommand", "Microphone"], defaultVKey: 116 },
  { id: "up", name: "上", defaultCode: "ArrowUp", aliases: ["ArrowUp", "Up"], defaultVKey: 38 },
  { id: "down", name: "下", defaultCode: "ArrowDown", aliases: ["ArrowDown", "Down"], defaultVKey: 40 },
  { id: "left", name: "左", defaultCode: "ArrowLeft", aliases: ["ArrowLeft", "Left"], defaultVKey: 37 },
  { id: "right", name: "右", defaultCode: "ArrowRight", aliases: ["ArrowRight", "Right"], defaultVKey: 39 },
  { id: "ok", name: "确定", defaultCode: "Enter", aliases: ["Enter", "NumpadEnter", "Select"], defaultVKey: 13 },
  { id: "back", name: "返回", defaultCode: "BrowserBack", aliases: ["BrowserBack", "Back", "Escape", "Backspace", "GoBack"], defaultVKey: 166 },
  { id: "home", name: "主页", defaultCode: "Home", aliases: ["Home", "BrowserHome", "LaunchApplication2", "LaunchApp2"], defaultVKey: 36 },
  { id: "menu", name: "菜单", defaultCode: "ContextMenu", aliases: ["ContextMenu", "Apps", "Menu", "F10"], defaultVKey: 93 },
  { id: "tv", name: "TV", defaultCode: "LaunchApp1", aliases: ["LaunchApp1", "LaunchMail", "LaunchApplication1", "TV", "Guide"], defaultVKey: 180 },
  { id: "volume_up", name: "音量 +", defaultCode: "AudioVolumeUp", aliases: ["AudioVolumeUp", "VolumeUp", "VK_175", "Volume_Up", "AudioVolumeIncrement", "VolumeIncrement"], defaultVKey: 175 },
  { id: "volume_down", name: "音量 −", defaultCode: "AudioVolumeDown", aliases: ["AudioVolumeDown", "VolumeDown", "VK_174", "Volume_Down", "AudioVolumeDecrement", "VolumeDecrement"], defaultVKey: 174 },
];

type TriggerRecord = {
  single: boolean;
  double: boolean;
  long: boolean;
};

const VK_DOM: Record<number, { code: string; key: string }> = {
  13: { code: "Enter", key: "Enter" },
  27: { code: "Escape", key: "Escape" },
  36: { code: "Home", key: "Home" },
  37: { code: "ArrowLeft", key: "ArrowLeft" },
  38: { code: "ArrowUp", key: "ArrowUp" },
  39: { code: "ArrowRight", key: "ArrowRight" },
  40: { code: "ArrowDown", key: "ArrowDown" },
  93: { code: "ContextMenu", key: "ContextMenu" },
  116: { code: "F5", key: "F5" },
  166: { code: "BrowserBack", key: "BrowserBack" },
  172: { code: "BrowserHome", key: "BrowserHome" },
  173: { code: "AudioVolumeMute", key: "AudioVolumeMute" },
  174: { code: "AudioVolumeDown", key: "AudioVolumeDown" },
  175: { code: "AudioVolumeUp", key: "AudioVolumeUp" },
  180: { code: "LaunchApp1", key: "LaunchApp1" },
  182: { code: "LaunchApp1", key: "LaunchApp1" },
  255: { code: "Power", key: "Unidentified" },
};

const INTERCEPT_CODES = new Set([
  // 基础控制
  "Escape",
  "Enter",
  "F5",
  "Space",
  "Tab",
  "Backspace",
  "ContextMenu",
  // 方向导航
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  // 浏览器控制（重点防后退）
  "BrowserBack",
  "BrowserForward",
  "BrowserHome",
  "BrowserRefresh",
  "BrowserSearch",
  "BrowserFavorites",
  "BrowserStop",
  // 多媒体与音量
  "AudioVolumeUp",
  "AudioVolumeDown",
  "AudioVolumeMute",
  "MediaTrackNext",
  "MediaTrackPrevious",
  "MediaStop",
  "MediaPlayPause",
  // 应用快捷键
  "LaunchApp1",
  "LaunchApp2",
  "LaunchMail",
  "LaunchMediaPlayer",
]);

const TYPING_CODES = new Set([
  "Space",
  "Tab",
  "Backspace",
  "Delete",
  "ShiftLeft",
  "ShiftRight",
  "ControlLeft",
  "ControlRight",
  "AltLeft",
  "AltRight",
  "MetaLeft",
  "MetaRight",
  "CapsLock",
  "NumLock",
  "ScrollLock",
  "Process",
]);

const COLLECTABLE_CODES = new Set<string>([
  "Power",
  "Sleep",
]);
const COLLECTABLE_VKEYS = new Set<number>([255]);
for (const k of REMOTE_KEYS) {
  COLLECTABLE_CODES.add(k.defaultCode);
  if (k.defaultVKey) COLLECTABLE_VKEYS.add(k.defaultVKey);
  for (const a of k.aliases || []) {
    if (a !== "Backspace") COLLECTABLE_CODES.add(a);
  }
}
for (const [vk, mapped] of Object.entries(VK_DOM)) {
  COLLECTABLE_VKEYS.add(Number(vk));
  COLLECTABLE_CODES.add(mapped.code);
  COLLECTABLE_CODES.add(mapped.key);
}
COLLECTABLE_CODES.delete("Backspace");

function isPcTypingKey(e: KeyboardEvent): boolean {
  if (e.isComposing || e.keyCode === 229) return true;
  const code = e.code || "";
  const key = e.key || "";
  const vk = e.keyCode || 0;
  if (TYPING_CODES.has(code) || TYPING_CODES.has(key)) return true;
  if (code.startsWith("Key") || code.startsWith("Digit")) return true;
  if (code.startsWith("Numpad") && code !== "NumpadEnter") return true;
  if (key.length === 1) return true;
  if ((vk >= 65 && vk <= 90) || (vk >= 48 && vk <= 57) || vk === 8 || vk === 9 || vk === 32) return true;
  if (code.startsWith("VK_") && ((vk >= 65 && vk <= 90) || (vk >= 48 && vk <= 57) || vk === 8 || vk === 32)) {
    return true;
  }
  return false;
}

function isCollectableRemoteKey(e: KeyboardEvent): boolean {
  if (isPcTypingKey(e)) return false;
  const code = e.code || "";
  const key = e.key || "";
  const vk = e.keyCode || 0;
  if (vk && COLLECTABLE_VKEYS.has(vk)) return true;
  if (code && COLLECTABLE_CODES.has(code)) return true;
  if (key && COLLECTABLE_CODES.has(key)) return true;
  return false;
}

export function RemoteKeyTester({
  embedded = false,
  autoStart = false,
  resetSignal = 0,
  onCurrentKey,
}: {
  /** 嵌在映射页时不画自己的遥控器和外层卡片。 */
  embedded?: boolean;
  /** 挂上就监听，离开由卸载恢复按键调度。 */
  autoStart?: boolean;
  /** 外部「重置」按钮递增这个数，清空点亮记录。 */
  resetSignal?: number;
  onCurrentKey?: (key: string | null) => void;
} = {}) {
  const [active, setActive] = useState(autoStart);
  const [calibrations, setCalibrations] = useState<Record<string, KeyCalibration>>({});
  const [lastRawKey, setLastRawKey] = useState<string>("");

  const [currentKey, setCurrentKey] = useState<string | null>(null);
  const [matrix, setMatrix] = useState<Record<string, TriggerRecord>>(() => {
    const init: Record<string, TriggerRecord> = {};
    for (const k of REMOTE_KEYS) {
      init[k.id] = { single: false, double: false, long: false };
    }
    return init;
  });

  const pressTimes = useRef<Record<string, number>>({});
  const lastSingleRelease = useRef<Record<string, number>>({});
  const singleTimers = useRef<Record<string, number>>({});
  const calibrationsRef = useRef(calibrations);
  const lastIngestRef = useRef({ vkey: -1, pressed: false, at: 0 });
  const onCurrentKeyRef = useRef(onCurrentKey);
  onCurrentKeyRef.current = onCurrentKey;
  calibrationsRef.current = calibrations;

  function markKey(id: string | null) {
    setCurrentKey(id);
    onCurrentKeyRef.current?.(id);
  }

  function resetMatrix() {
    const resetMat: Record<string, TriggerRecord> = {};
    for (const k of REMOTE_KEYS) {
      resetMat[k.id] = { single: false, double: false, long: false };
    }
    setMatrix(resetMat);
    markKey(null);
  }

  const resetMatrixRef = useRef(resetMatrix);
  resetMatrixRef.current = resetMatrix;
  const seenReset = useRef(resetSignal);
  useEffect(() => {
    if (resetSignal === seenReset.current) return;
    seenReset.current = resetSignal;
    resetMatrixRef.current();
  }, [resetSignal]);

  // 加载已保存的校准表
  useEffect(() => {
    if (!isTauri()) return;
    invoke<Record<string, KeyCalibration>>("get_key_calibrations")
      .then((c) => {
        if (c && Object.keys(c).length > 0) {
          setCalibrations(c);
        }
      })
      .catch(() => {});
  }, []);

  // 映射按键事件 -> ButtonId
  function resolveButton(e: { code?: string; key?: string; keyCode?: number }): string | null {
    const code = e.code || "";
    const key = e.key || "";
    const vkey = e.keyCode || 0;

    // 1. 优先查用户校准表 (按 code > key > vkey 逐层匹配)
    for (const [btnId, cal] of Object.entries(calibrationsRef.current)) {
      if (code && cal.code && cal.code === code && cal.code !== "Unidentified") return btnId;
      if (key && cal.key && cal.key === key && cal.key !== "Unidentified") return btnId;
      if (vkey && cal.vkey && cal.vkey === vkey && cal.vkey !== 0) return btnId;
    }

    // 2. 回退查默认表和别名表
    for (const k of REMOTE_KEYS) {
      if (code && k.defaultCode === code) return k.id;
      if (key && k.defaultCode === key) return k.id;
      if (vkey && k.defaultVKey === vkey) return k.id;
      if (k.aliases) {
        if (code && k.aliases.includes(code)) return k.id;
        if (key && k.aliases.includes(key)) return k.id;
      }
    }
    return null;
  }

  // 监听键盘事件
  useEffect(() => {
    if (!active) return;

    function shouldIntercept(e: KeyboardEvent) {
      return (
        INTERCEPT_CODES.has(e.code) ||
        INTERCEPT_CODES.has(e.key) ||
        e.keyCode === 166 ||
        e.keyCode === 175 ||
        e.keyCode === 174 ||
        e.keyCode === 173 ||
        e.keyCode === 172 ||
        e.keyCode === 36 ||
        e.keyCode === 27 ||
        e.keyCode === 8 ||
        e.keyCode === 255
      );
    }

    function alreadyIngested(vkey: number, pressed: boolean) {
      const now = performance.now();
      const last = lastIngestRef.current;
      if (last.vkey === vkey && last.pressed === pressed && now - last.at < 80) {
        return true;
      }
      lastIngestRef.current = { vkey, pressed, at: now };
      return false;
    }

    function handleKeyDown(e: KeyboardEvent) {
      if (shouldIntercept(e)) {
        e.preventDefault();
        e.stopPropagation();
      }
      if (e.repeat) return;
      if (!isCollectableRemoteKey(e)) return;
      if (alreadyIngested(e.keyCode || 0, true)) return;

      const now = performance.now();

      const logStr = `[tester] keydown received: code='${e.code || ""}', key='${e.key || ""}', keyCode=${e.keyCode}`;
      setLastRawKey(`code: ${e.code || "空"}, key: ${e.key || "空"}, vkey: ${e.keyCode}`);
      if (isTauri()) {
        invoke("log_message", { message: logStr }).catch(() => {});
      }

      const btnId = resolveButton(e);
      if (btnId) {
        markKey(btnId);
        if (!pressTimes.current[btnId]) {
          pressTimes.current[btnId] = now;
        }
      }
    }

    function handleKeyUp(e: KeyboardEvent) {
      if (shouldIntercept(e)) {
        e.preventDefault();
        e.stopPropagation();
      }

      if (!isCollectableRemoteKey(e)) return;
      if (alreadyIngested(e.keyCode || 0, false)) return;

      const now = performance.now();
      const btnId = resolveButton(e);
      if (!btnId) return;

      const pressedAt = pressTimes.current[btnId] || now;
      delete pressTimes.current[btnId];
      const heldMs = now - pressedAt;

      // 判定 LongPress
      if (heldMs >= 550) {
        setMatrix((prev) => ({
          ...prev,
          [btnId]: { ...prev[btnId], long: true },
        }));
        return;
      }

      // 判定 DoubleClick
      const lastRelease = lastSingleRelease.current[btnId] || 0;
      if (now - lastRelease <= 250) {
        clearTimeout(singleTimers.current[btnId]);
        delete lastSingleRelease.current[btnId];
        setMatrix((prev) => ({
          ...prev,
          [btnId]: { ...prev[btnId], double: true },
        }));
        return;
      }

      // 判定 SingleClick（默认双击窗口 250ms；实际以设置页配置为准）
      lastSingleRelease.current[btnId] = now;
      singleTimers.current[btnId] = window.setTimeout(() => {
        delete lastSingleRelease.current[btnId];
        setMatrix((prev) => ({
          ...prev,
          [btnId]: { ...prev[btnId], single: true },
        }));
      }, 250);
    }

    function handleMouseBack(e: MouseEvent | PointerEvent) {
      // 拦截鼠标第 4 / 5 侧键（Windows Consumer Back / Forward 常用通道）
      if (e.button === 3 || e.button === 4 || e.button === 5 || e.which === 4 || e.which === 5) {
        e.preventDefault();
        e.stopPropagation();
        if (isTauri()) {
          invoke("log_message", { message: `[tester] mouse back button received: button=${e.button}, which=${e.which}` }).catch(() => {});
        }
        const fakeKey = {
          code: "BrowserBack",
          key: "BrowserBack",
          keyCode: 166,
          repeat: false,
          preventDefault: () => {},
          stopPropagation: () => {},
        } as unknown as KeyboardEvent;
        handleKeyDown(fakeKey);
        setTimeout(() => handleKeyUp(fakeKey), 100);
      }
    }

    let unlistenFn: (() => void) | null = null;
    let listenCancelled = false;
    if (isTauri()) {
      listen<{ vkey: number; pressed: boolean }>("raw-remote-key", (event) => {
        const { vkey, pressed } = event.payload;
        const mapped = VK_DOM[vkey];
        const fakeKey = {
          code: mapped?.code || `VK_${vkey}`,
          key: mapped?.key || `VK_${vkey}`,
          keyCode: vkey,
          repeat: false,
          preventDefault: () => {},
          stopPropagation: () => {},
        } as unknown as KeyboardEvent;
        if (pressed) {
          handleKeyDown(fakeKey);
        } else {
          handleKeyUp(fakeKey);
        }
      }).then((fn) => {
        if (listenCancelled) {
          fn();
          return;
        }
        unlistenFn = fn;
      });
    }

    function trapBack() {
      window.history.pushState({ remoteMic: true }, "", window.location.href);
    }
    trapBack();
    window.addEventListener("popstate", trapBack);

    window.addEventListener("keydown", handleKeyDown, { capture: true });
    window.addEventListener("keyup", handleKeyUp, { capture: true });
    window.addEventListener("auxclick", handleMouseBack, { capture: true });
    window.addEventListener("mouseup", handleMouseBack, { capture: true });
    window.addEventListener("pointerdown", handleMouseBack, { capture: true });
    return () => {
      listenCancelled = true;
      if (unlistenFn) unlistenFn();
      window.removeEventListener("popstate", trapBack);
      window.removeEventListener("keydown", handleKeyDown, { capture: true });
      window.removeEventListener("keyup", handleKeyUp, { capture: true });
      window.removeEventListener("auxclick", handleMouseBack, { capture: true });
      window.removeEventListener("mouseup", handleMouseBack, { capture: true });
      window.removeEventListener("pointerdown", handleMouseBack, { capture: true });
    };
  }, [active]);

  // 测试进行时暂停按键调度，避免测试按键触发真实动作。
  // 源头去重：仅当 active 状态真正发生变化时才调用后端 IPC，避免普通挂载和重复渲染发送冗余信号。
  const lastActiveRef = useRef<boolean | null>(null);
  useEffect(() => {
    if (!isTauri()) return;
    if (lastActiveRef.current !== active) {
      // 仅当 active 发生变化，且非初次默认 false 挂载时才调用后端
      if (lastActiveRef.current !== null || active) {
        invoke("set_dispatch_enabled", { enabled: !active }).catch(() => {});
      }
      lastActiveRef.current = active;
    }

    return () => {
      // 仅当组件卸载时且调度器当前被暂停（active === true）时，才恢复调度器
      if (lastActiveRef.current === true) {
        invoke("set_dispatch_enabled", { enabled: true }).catch(() => {});
        lastActiveRef.current = false;
      }
    };
  }, [active]);

  const info = (
    <div className="tester-info-pane">
      <div className="live-actions-bar tester-bar">
        {embedded ? (
          <>
            <strong>实体按键测试台</strong>
            <span className={`pill ${active ? "ok" : ""}`}>
              {active ? "实时监听中" : "未开始"}
            </span>
          </>
        ) : (
          <button
            className={`btn${active ? " on" : " primary"}`}
            onClick={() => {
              if (!active) {
                resetMatrix();
                setActive(true);
              } else {
                setActive(false);
              }
            }}
          >
            {active ? "停止测试" : "开始测试"}
          </button>
        )}
        {active && lastRawKey && (
          <span className="hint tester-raw">{lastRawKey}</span>
        )}
      </div>
      <div className="key-matrix-grid">
        {REMOTE_KEYS.map((k) => {
          const rec = matrix[k.id] || { single: false, double: false, long: false };
          const allPass = rec.single && rec.double && rec.long;
          const hit = currentKey === k.id;
          return (
            <div
              key={k.id}
              className={`matrix-card${allPass ? " all-passed" : ""}${hit ? " hit" : ""}`}
            >
              <div className="matrix-row-left">
                <span className="matrix-name">{k.name}</span>
              </div>
              <div className="matrix-triggers">
                <span className={`trig-pill ${rec.single ? "passed" : ""}`}>单击</span>
                <span className={`trig-pill ${rec.double ? "passed" : ""}`}>双击</span>
                <span className={`trig-pill ${rec.long ? "passed" : ""}`}>长按</span>
              </div>
            </div>
          );
        })}
      </div>
      <p className="hint tester-note">
        只采集遥控器按键，电脑键盘打字会被忽略。按遥控器，看单击 / 双击 / 长按是否点亮。测试期间映射动作会暂停。
      </p>
    </div>
  );

  if (embedded) return info;

  return (
    <section className="card remote-tester-card">
      <div className="tester-body">
        <div className="tester-remote-pane">
          <Xiaomi2ProRemote selected={currentKey || undefined} />
        </div>
        {info}
      </div>
    </section>
  );
}