import { invoke, isTauri } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";

import { Xiaomi2ProRemote } from "../components/Xiaomi2ProRemote";
import { IconMic } from "../components/icons";
import {
  bridgeStateLabel,
  useEffectiveConnected,
  useRuntimeStatus,
} from "../store/runtimeStatus";
import type { MappingEntry } from "./mapping/types";
import { useConnectionActions } from "./connection/useConnectionActions";
import { useVbCableDriver } from "./connection/useVbCableDriver";

import "./ConnectionPage.css";

type ForegroundStatus = {
  profile: string | null;
};

export function ConnectionPage({
  modelName = "小米蓝牙遥控器 2 Pro",
  modelShortName = "小米 2 Pro",
  modelProtocol = "ATVV 16kHz + HID 旁路",
  onOpenMapping,
  onOpenCatalog,
}: {
  modelName?: string;
  modelShortName?: string;
  modelProtocol?: string;
  onOpenMapping?: () => void;
  onOpenCatalog?: () => void;
}) {
  const runtime = useRuntimeStatus();
  const {
    bridgeState,
    bridgeAttempt,
    bridgeFailures,
    bridgeNextRetrySecs,
    bridgeLastError,
    batteryLevel,
  } = runtime;
  const connected = useEffectiveConnected();
  const {
    scanning,
    connecting,
    disconnecting,
    feedback,
    scan,
    connect,
    retryBridge,
    disconnect,
  } = useConnectionActions();
  const { driverStatus } = useVbCableDriver();
  const [voiceMsg, setVoiceMsg] = useState("");
  const [mappings, setMappings] = useState<MappingEntry[]>([]);
  const [profileName, setProfileName] = useState("全局");

  useEffect(() => {
    if (!isTauri()) return;
    invoke<MappingEntry[]>("get_mappings")
      .then(setMappings)
      .catch(() => setMappings([]));
    invoke<ForegroundStatus>("app_profile_status")
      .then((status) => setProfileName(status.profile?.trim() || "全局"))
      .catch(() => setProfileName("全局"));
  }, []);

  async function triggerVoiceTyping() {
    if (!isTauri()) {
      setVoiceMsg("浏览器预览：请在桌面应用内操作");
      return;
    }
    try {
      setVoiceMsg(await invoke<string>("trigger_voice_typing"));
    } catch (err) {
      setVoiceMsg(`唤出失败：${err}`);
    }
  }

  const bridgeActive =
    bridgeState === "starting" ||
    bridgeState === "running" ||
    bridgeState === "retrying" ||
    bridgeState === "waiting";
  const silentSessionHint = bridgeLastError.includes("语音固件可能挂起");
  const showBridgeHint =
    (bridgeState === "retrying" ||
      bridgeState === "failed" ||
      bridgeState === "starting" ||
      bridgeState === "waiting") &&
    !silentSessionHint;
  const bridgeLabel =
    bridgeState === "waiting"
      ? "等待遥控器上线"
      : bridgeStateLabel(bridgeState, bridgeAttempt);
  const voiceLive = connected && bridgeState === "running";
  const battery = connected && batteryLevel !== null ? batteryLevel : null;
  const ring = 2 * Math.PI * 24;
  const ringOffset = ring * (1 - (battery ?? 0) / 100);
  const bound = mappings.filter((entry) => entry.enabled);
  const cableReady = driverStatus === "ready";

  return (
    <div className="page overview-stage">
      <section className="overview-rail">
        <div className="overview-rail-head">
          <div className="overview-rail-title">
            <h1>我的遥控器</h1>
            <span className="overview-count">1 台已适配</span>
          </div>
          <button
            type="button"
            className="btn small"
            onClick={scan}
            disabled={!isTauri() || scanning || connected}
          >
            {scanning ? "扫描中…" : "扫描设备"}
          </button>
        </div>

        <div className="overview-rail-row">
          <article className="overview-device active">
            <div className="overview-mini" aria-hidden="true">
              <Xiaomi2ProRemote />
            </div>
            <div className="overview-device-body">
              <div>
                <div className="overview-device-status">
                  <span className={connected ? "on" : "off"}>
                    <i />
                    {connected ? "在线" : "离线"}
                  </span>
                  <strong>{battery !== null ? `${battery}%` : "—"}</strong>
                </div>
                <div className="overview-device-name">{modelName}</div>
                <div className="overview-device-meta">
                  <span>13 键</span>
                  {voiceLive ? (
                    <span className="overview-mic-badge">主语音源</span>
                  ) : (
                    <span>含语音麦</span>
                  )}
                </div>
              </div>
              <div className="overview-device-actions">
                {connected || bridgeActive ? (
                  <button
                    type="button"
                    className="btn small"
                    onClick={disconnect}
                    disabled={!isTauri() || disconnecting}
                  >
                    {disconnecting ? "停止中…" : connected ? "断开" : "停止等待"}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn small primary"
                    onClick={() => connect()}
                    disabled={!isTauri() || connecting}
                  >
                    {connecting ? "连接中…" : "连接"}
                  </button>
                )}
                <button type="button" className="btn small overview-map-btn" onClick={onOpenMapping}>
                  映射
                </button>
              </div>
            </div>
          </article>

          <button type="button" className="overview-add" onClick={onOpenCatalog}>
            <span className="overview-add-plus">+</span>
            <span>
              <strong>适配新遥控器</strong>
              <em>从机型库选择外形与协议</em>
            </span>
          </button>
        </div>
        {feedback && <p className="hint overview-feedback">{feedback}</p>}
      </section>

      <div className="overview-bento">
        <section className="card overview-voice">
          <div className="overview-voice-top">
            <div>
              <div className="overview-kicker">
                <span>语音直通链路</span>
                {voiceLive && <span className="overview-mic-badge">{modelShortName} 接管中</span>}
              </div>
              <h2>{modelProtocol} · CABLE Input</h2>
            </div>
            <button type="button" className="btn small overview-map-btn" onClick={triggerVoiceTyping}>
              <IconMic size={14} />
              唤出语音条
            </button>
          </div>

          <div className="overview-wave">
            <div className={`overview-bars${voiceLive ? " live" : ""}`} aria-hidden="true">
              {Array.from({ length: 10 }, (_, index) => (
                <span key={index} style={{ animationDelay: `${(index % 5) * 0.12}s` }} />
              ))}
            </div>
            <div>
              <div className="overview-wave-title">
                {connected ? bridgeLabel : "等待设备连接"}
              </div>
              <div className="overview-wave-sub">按住遥控器语音键即说即上屏</div>
            </div>
            <span className={`pill ${cableReady ? "ok" : "warn"}`}>
              {cableReady ? "VB-CABLE 已就绪" : "VB-CABLE 未就绪"}
            </span>
          </div>
          {voiceMsg && <p className="hint">{voiceMsg}</p>}
          {silentSessionHint && (
            <div className="callout err">
              <span className="callout-title">遥控器语音服务可能已挂起</span>
              <span className="callout-body">
                蓝牙链路正常，但连续多次会话都收不到遥控器的语音数据。请取下电池约 10 秒后装回，再点「断开」后重新连接。
              </span>
            </div>
          )}
          {showBridgeHint && (
            <div className={`callout ${bridgeState === "failed" ? "err" : ""}`}>
              <span className="callout-title">
                {bridgeState === "failed"
                  ? "语音桥连接失败"
                  : bridgeState === "waiting"
                    ? "等待遥控器上线"
                    : bridgeState === "starting"
                      ? "正在建立语音链路…"
                      : "语音桥正在重试"}
              </span>
              <span className="callout-body">
                {bridgeLastError || "语音会话中断，正在有限次重试"}
                {bridgeFailures > 0 && ` · 连续失败 ${bridgeFailures} 次`}
                {bridgeState === "retrying" &&
                  bridgeNextRetrySecs > 0 &&
                  ` · 约 ${bridgeNextRetrySecs} 秒后重试`}
              </span>
              {bridgeState === "failed" && (
                <div className="actions">
                  <button type="button" className="btn small" onClick={retryBridge} disabled={!isTauri() || connecting}>
                    {connecting ? "重试中…" : "重试连接"}
                  </button>
                </div>
              )}
            </div>
          )}
          {bridgeState === "stopped" && !connected && (
            <div className="callout">
              <span className="callout-title">语音桥已停止</span>
              <span className="callout-body">
                遥控器按键接管已暂停。点「连接」可恢复；要彻底断开请到 Windows 蓝牙设置删除设备。
              </span>
            </div>
          )}
        </section>

        <section className="card overview-telemetry">
          <div className="overview-telemetry-top">
            <div className="overview-ring" aria-hidden="true">
              <svg viewBox="0 0 60 60">
                <circle cx="30" cy="30" r="24" className="track" />
                <circle
                  cx="30"
                  cy="30"
                  r="24"
                  className="value"
                  strokeDasharray={ring}
                  strokeDashoffset={ringOffset}
                />
              </svg>
              <span>{battery !== null ? `${battery}%` : "—"}</span>
            </div>
            <div>
              <div className="overview-kicker">当前选中设备</div>
              <div className="overview-device-name">{modelName}</div>
              <div className="overview-device-meta">{modelProtocol}</div>
            </div>
          </div>
          <button type="button" className="overview-jump" onClick={onOpenMapping}>
            <span>
              <strong>进入按键映射与测试</strong>
              <em>
                {profileName}配置 · 已绑定 {bound.length} 项
              </em>
            </span>
            <span aria-hidden="true">→</span>
          </button>
        </section>
      </div>
    </div>
  );
}
