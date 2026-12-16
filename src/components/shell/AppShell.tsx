import { useEffect, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";

import {
  IconActivity,
  IconBluetooth,
  IconCompass,
  IconSliders,
} from "../icons";
import { ConnectionPage } from "../../pages/ConnectionPage";
import { DiagnosticsPage } from "../../pages/DiagnosticsPage";
import { LogPage } from "../../pages/LogPage";
import { MappingPage } from "../../pages/MappingPage";
import { OnboardingPage } from "../../pages/OnboardingPage";
import { SettingsPage } from "../../pages/SettingsPage";
import {
  useEffectiveConnected,
  useRuntimeStatus,
} from "../../store/runtimeStatus";
import { setThemePref, useResolvedTheme } from "../../store/theme";
import { useUpdateStatus } from "../../store/updateStatus";

import "./AppShell.css";

export type StageId = "overview" | "mapping";
type DrawerId = "settings" | "console" | "guide";
type ConsoleTab = "diagnostics" | "logs";

type DeviceModelInfo = {
  id: string;
  name: string;
  short_name: string;
  protocol: string;
  has_voice: boolean;
  connectable: boolean;
  active: boolean;
};

const FALLBACK_MODEL: DeviceModelInfo = {
  id: "xiaomi_rc003",
  name: "小米蓝牙遥控器 2 Pro",
  short_name: "小米 2 Pro",
  protocol: "ATVV 16kHz + HID 旁路",
  has_voice: true,
  connectable: true,
  active: true,
};

/**
 * 无侧栏外壳：顶栏切换「总览 / 按键映射」，设置、诊断、引导收进右侧抽屉。
 *
 * 运行时仍只有一台连接。机型目录只列出已经能连接的型号，目前是小米 RC003。
 */
export function AppShell() {
  const [stage, setStage] = useState<StageId>("overview");
  const [drawer, setDrawer] = useState<DrawerId | null>(null);
  const [consoleTab, setConsoleTab] = useState<ConsoleTab>("diagnostics");
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [models, setModels] = useState<DeviceModelInfo[]>([FALLBACK_MODEL]);
  const scrollRef = useRef<HTMLElement | null>(null);
  const switcherRef = useRef<HTMLDivElement | null>(null);

  const connected = useEffectiveConnected();
  const { batteryLevel } = useRuntimeStatus();
  const resolvedTheme = useResolvedTheme();
  const { phase: updatePhase } = useUpdateStatus();
  const active = models.find((model) => model.active) ?? models[0] ?? FALLBACK_MODEL;

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
  }, [stage]);

  useEffect(() => {
    if (!isTauri()) return;
    invoke<DeviceModelInfo[]>("get_device_models")
      .then((list) => {
        if (list.length > 0) setModels(list);
      })
      .catch(() => {
        // 浏览器预览或命令尚未就绪时，用内置的 RC003 描述。
      });
  }, []);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      setSwitcherOpen(false);
      setCatalogOpen(false);
      setDrawer(null);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    function onPointerDown(event: MouseEvent) {
      if (!switcherRef.current?.contains(event.target as Node)) {
        setSwitcherOpen(false);
      }
    }
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, []);

  function toggleDrawer(next: DrawerId) {
    setSwitcherOpen(false);
    setDrawer((current) => (current === next ? null : next));
  }

  function toggleTheme() {
    setThemePref(resolvedTheme === "dark" ? "light" : "dark");
  }

  return (
    <div className={`app-shell stage-${stage}`}>
      <header className="topbar">
        <div className="device-switcher" ref={switcherRef}>
          <button
            type="button"
            className="device-switcher-btn"
            aria-expanded={switcherOpen}
            onClick={() => setSwitcherOpen((open) => !open)}
          >
            <span className="device-switcher-mark" aria-hidden="true">
              <IconBluetooth size={15} />
            </span>
            <span className="device-switcher-text">
              <span className="device-switcher-name">{active.name}</span>
              <span className="device-switcher-meta">
                <span className={`status-dot ${connected ? "ready" : "preview"}`} />
                <span>
                  {connected
                    ? batteryLevel !== null
                      ? `${batteryLevel}%`
                      : "已连接"
                    : "未连接"}
                </span>
                <span className="device-switcher-sep">·</span>
                <span>同时只连一台</span>
              </span>
            </span>
            <span className="device-switcher-caret" aria-hidden="true">
              ▾
            </span>
          </button>
          {switcherOpen && (
            <div className="device-popover" role="menu">
              <div className="device-popover-item active">
                <span className={`status-dot ${connected ? "ready" : "preview"}`} />
                <span>
                  <span className="device-popover-name">{active.short_name}</span>
                  <span className="device-popover-sub">
                    {active.has_voice ? "语音 + 按键" : "纯按键"}
                    {connected && batteryLevel !== null ? ` · ${batteryLevel}%` : ""}
                  </span>
                </span>
              </div>
              <p className="device-popover-note">
                映射按机型共用。换一台遥控器会先断开当前连接。目前只能连接小米 2 Pro。
              </p>
              <button
                type="button"
                className="btn small"
                onClick={() => {
                  setSwitcherOpen(false);
                  setCatalogOpen(true);
                }}
              >
                查看可连接机型
              </button>
            </div>
          )}
        </div>

        <nav className="stage-dock" aria-label="主工作区">
          <button
            type="button"
            className={stage === "overview" ? "active" : ""}
            onClick={() => setStage("overview")}
          >
            总览
          </button>
          <button
            type="button"
            className={stage === "mapping" ? "active" : ""}
            onClick={() => setStage("mapping")}
          >
            按键映射
          </button>
        </nav>

        <div className="topbar-tools">
          <button
            type="button"
            className="topbar-text-btn"
            onClick={() => setCatalogOpen(true)}
          >
            机型
          </button>
          <button
            type="button"
            className={`topbar-icon-btn${drawer === "guide" ? " on" : ""}`}
            title="首次配置引导"
            aria-label="首次配置引导"
            aria-pressed={drawer === "guide"}
            onClick={() => toggleDrawer("guide")}
          >
            <IconCompass size={18} />
          </button>
          <button
            type="button"
            className={`topbar-icon-btn${drawer === "console" ? " on" : ""}`}
            title="诊断与日志"
            aria-label="诊断与日志"
            aria-pressed={drawer === "console"}
            onClick={() => toggleDrawer("console")}
          >
            <IconActivity size={18} />
          </button>
          <button
            type="button"
            className={`topbar-icon-btn${drawer === "settings" ? " on" : ""}`}
            title="通用设置"
            aria-label="通用设置"
            aria-pressed={drawer === "settings"}
            onClick={() => toggleDrawer("settings")}
          >
            <IconSliders size={18} />
            {updatePhase === "available" && (
              <span className="topbar-badge" aria-label="有新版本可用" />
            )}
          </button>
          <button
            type="button"
            className="topbar-icon-btn"
            title={resolvedTheme === "dark" ? "切换到浅色" : "切换到深色"}
            aria-label="切换浅色或深色外观"
            onClick={toggleTheme}
          >
            {resolvedTheme === "dark" ? "浅" : "深"}
          </button>
        </div>
      </header>

      <main className="main" ref={scrollRef}>
        <div className={`content${stage === "mapping" ? " content-fill" : ""}`}>
          {stage === "overview" && (
            <ConnectionPage
              modelName={active.name}
              modelShortName={active.short_name}
              modelProtocol={active.protocol}
              onOpenMapping={() => setStage("mapping")}
              onOpenCatalog={() => setCatalogOpen(true)}
            />
          )}
          {stage === "mapping" && <MappingPage modelShortName={active.short_name} />}
        </div>
      </main>

      {drawer && (
        <>
          <button
            type="button"
            className="drawer-backdrop"
            aria-label="关闭抽屉"
            onClick={() => setDrawer(null)}
          />
          <aside className="drawer-sheet" aria-label={drawerTitle(drawer)}>
            <div className="drawer-head">
              {drawer === "console" ? (
                <div className="drawer-tabs" role="tablist">
                  <button
                    type="button"
                    className={consoleTab === "diagnostics" ? "active" : ""}
                    onClick={() => setConsoleTab("diagnostics")}
                  >
                    系统自检
                  </button>
                  <button
                    type="button"
                    className={consoleTab === "logs" ? "active" : ""}
                    onClick={() => setConsoleTab("logs")}
                  >
                    实时日志
                  </button>
                </div>
              ) : (
                <h2>{drawerTitle(drawer)}</h2>
              )}
              <button
                type="button"
                className="topbar-icon-btn"
                aria-label="关闭"
                onClick={() => setDrawer(null)}
              >
                ×
              </button>
            </div>
            <div className="drawer-body">
              {drawer === "settings" && <SettingsPage />}
              {drawer === "guide" && <OnboardingPage />}
              {drawer === "console" && consoleTab === "diagnostics" && <DiagnosticsPage />}
              {drawer === "console" && consoleTab === "logs" && <LogPage />}
            </div>
          </aside>
        </>
      )}

      <div
        className={`dialog-mask${catalogOpen ? " open" : ""}`}
        onClick={() => setCatalogOpen(false)}
      >
        <div
          className="dialog model-catalog"
          role="dialog"
          aria-labelledby="model-catalog-title"
          onClick={(event) => event.stopPropagation()}
        >
          <h3 id="model-catalog-title">可连接的遥控器机型</h3>
          <p className="dialog-sub">
            每种机型有自己的键位和协议。映射按机型共用，同一时间只连接一台。还没接入的型号不会出现在这里。
          </p>
          <ul className="model-catalog-list">
            {models.map((model) => (
              <li key={model.id} className={model.active ? "active" : ""}>
                <div>
                  <div className="model-catalog-name">{model.name}</div>
                  <div className="model-catalog-meta">
                    {model.protocol}
                    {model.has_voice ? " · 含麦克风" : " · 纯按键"}
                  </div>
                </div>
                <span className="pill ok">{model.active ? "当前机型" : "可连接"}</span>
              </li>
            ))}
          </ul>
          <p className="hint">
            {connected && batteryLevel !== null
              ? `当前电量 ${batteryLevel}%。`
              : "尚未读到电量。"}
            连接和断开在总览页操作；换机型前会先断开现在这台。
          </p>
          <div className="actions">
            <button type="button" className="btn" onClick={() => setCatalogOpen(false)}>
              关闭
            </button>
            <button
              type="button"
              className="btn primary"
              onClick={() => {
                setCatalogOpen(false);
                setStage("overview");
              }}
            >
              去总览连接
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function drawerTitle(drawer: DrawerId): string {
  switch (drawer) {
    case "settings":
      return "通用设置";
    case "guide":
      return "首次配置引导";
    case "console":
      return "诊断与日志";
  }
}
