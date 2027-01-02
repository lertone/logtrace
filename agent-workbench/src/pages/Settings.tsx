import "../styles-settings.css";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  BookOpen,
  CheckCircle2,
  Cloud,
  Download,
  FolderOpen,
  HardDrive,
  Info,
  Lock,
  MonitorUp,
  Moon,
  Pipette,
  QrCode,
  RefreshCw,
  Save,
  ShieldCheck,
  ShieldX,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Sun,
  Trash2,
  Unlock,
} from "lucide-react";
import type {
  AclStatus,
  AgentAdapter,
  AppInfo,
  AppUpdate,
  AssistantStatus,
  CompanionDevice,
  CompanionStatus,
  Config,
  GatewayHijackStatus,
  PairingInfo,
  RelayStatus,
  RemoteRelayStatus,
  GatewayStatus,
  GithubConfigView,
  Snapshot,
  SyncRepoInfo,
} from "../lib/types";
import { api, errText } from "../lib/api";
import { useDialog } from "../components/Dialog";
import { ContractModal } from "../components/ContractModal";
import { shortPath, copyText } from "../lib/format";
import {
  COLOR_FAMILIES,
  FONT_OPTIONS,
  fontStackFor,
  readAppearance,
  saveAppearance,
  swatchColors,
  type Appearance,
} from "../lib/theme";
import { useAssistant } from "../lib/assistant-store";

function fmtSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

type PairMode = "lan" | "public";

const pairCardStyle = {
  padding: "12px 13px",
  borderRadius: 12,
  background: "var(--surface-2, rgba(255,255,255,0.04))",
  border: "1px solid var(--border)",
  display: "flex",
  flexDirection: "column" as const,
};

function HelpTip({ text }: { text: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; width: number } | null>(
    null,
  );

  useEffect(() => {
    if (!pos) return;
    // Close on outside press/scroll without a full-screen backdrop: a backdrop
    // swallows wheel events and makes the settings page impossible to scroll.
    const onDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && ref.current?.contains(target)) return;
      setPos(null);
    };
    const close = () => setPos(null);
    document.addEventListener("pointerdown", onDown, true);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
    };
  }, [pos]);

  const toggle = () => {
    if (pos) {
      setPos(null);
      return;
    }
    const rect = ref.current?.getBoundingClientRect();
    if (!rect) return;
    const width = Math.min(300, window.innerWidth - 24);
    const left = Math.min(
      Math.max(12, rect.left + rect.width / 2 - width / 2),
      window.innerWidth - width - 12,
    );
    // Flip above the trigger when there is no room below, so the card never
    // forces a fixed full-page layer.
    const below = rect.bottom + 8;
    const top = below + 120 > window.innerHeight ? Math.max(12, rect.top - 128) : below;
    setPos({ left, top, width });
  };

  return (
    <>
      <span
        ref={ref}
        className={`help-tip${pos ? " open" : ""}`}
        role="button"
        tabIndex={0}
        aria-label={text}
        aria-expanded={Boolean(pos)}
        title="点击查看说明"
        onClick={(event) => {
          event.stopPropagation();
          toggle();
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            toggle();
          }
        }}
      >
        ?
      </span>
      {pos &&
        createPortal(
          <div
            className="help-tip-card"
            style={{ left: pos.left, top: pos.top, width: pos.width }}
            onClick={(event) => event.stopPropagation()}
          >
            {text}
          </div>,
          document.body,
        )}
    </>
  );
}

const MODEL_PRESETS = [
  { name: "OpenAI", base: "https://api.openai.com/v1", model: "gpt-4o-mini" },
  { name: "DeepSeek", base: "https://api.deepseek.com/v1", model: "deepseek-chat" },
  { name: "Kimi", base: "https://api.moonshot.cn/v1", model: "moonshot-v1-8k" },
  {
    name: "通义千问",
    base: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    model: "qwen-plus",
  },
  { name: "智谱 GLM", base: "https://open.bigmodel.cn/api/paas/v4", model: "glm-4-flash" },
  { name: "OpenRouter", base: "https://openrouter.ai/api/v1", model: "openai/gpt-4o-mini" },
  {
    name: "硅基流动",
    base: "https://api.siliconflow.cn/v1",
    model: "Qwen/Qwen2.5-7B-Instruct",
  },
  { name: "xAI Grok", base: "https://api.x.ai/v1", model: "grok-2-latest" },
  {
    name: "Gemini",
    base: "https://generativelanguage.googleapis.com/v1beta/openai",
    model: "gemini-2.0-flash",
  },
  {
    name: "火山方舟",
    base: "https://ark.cn-beijing.volces.com/api/v3",
    model: "doubao-1-5-pro-32k-250115",
  },
  { name: "腾讯混元", base: "https://api.hunyuan.cloud.tencent.com/v1", model: "hunyuan-turbo" },
  {
    name: "百度千帆",
    base: "https://qianfan.baidubce.com/v2",
    model: "ernie-4.0-8k-latest",
  },
  { name: "MiniMax", base: "https://api.minimax.chat/v1", model: "MiniMax-Text-01" },
  {
    name: "Groq",
    base: "https://api.groq.com/openai/v1",
    model: "llama-3.3-70b-versatile",
  },
  { name: "Mistral", base: "https://api.mistral.ai/v1", model: "mistral-large-latest" },
  { name: "Ollama", base: "http://127.0.0.1:11434/v1", model: "qwen2.5:7b" },
  { name: "LM Studio", base: "http://127.0.0.1:1234/v1", model: "local-model" },
];

type SettingsGroupId =
  | "approval"
  | "assistant"
  | "gateway"
  | "companion"
  | "adapters"
  | "contract"
  | "github"
  | "security"
  | "data"
  | "general"
  | "about";

type BadgeTone = "ok" | "warn" | "danger" | "muted" | "accent";

interface SettingsBadge {
  text: string;
  tone: BadgeTone;
}

interface SettingsEntry {
  id: SettingsGroupId;
  title: string;
  summary: string;
  icon: ReactNode;
  badges: SettingsBadge[];
}

function SettingsBadges({ badges }: { badges: SettingsBadge[] }) {
  return (
    <span className="settings-badges">
      {badges.map((badge) => (
        <span key={badge.text} className={`chip ${badge.tone}`}>
          {badge.text}
        </span>
      ))}
    </span>
  );
}

export function Settings({
  snapshot,
  refresh,
  notify,
}: {
  snapshot: Snapshot;
  refresh: () => Promise<void>;
  notify: (kind: "ok" | "error" | "info", message: string) => void;
}) {
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [appearance, setAppearance] = useState<Appearance>(readAppearance);
  const [draft, setDraft] = useState<Config>(snapshot.config);
  const [saving, setSaving] = useState(false);
  const [gh, setGh] = useState<GithubConfigView | null>(null);
  const [token, setToken] = useState("");
  const [syncRepo, setSyncRepo] = useState("");
  const [syncRepoInfo, setSyncRepoInfo] = useState<SyncRepoInfo | null>(null);
  const [ghBusy, setGhBusy] = useState("");
  const [cleanupBusy, setCleanupBusy] = useState(false);
  const [acl, setAcl] = useState<AclStatus | null>(null);
  const [aclBusy, setAclBusy] = useState(false);
  const [assistant, setAssistant] = useState<AssistantStatus | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [keyBusy, setKeyBusy] = useState(false);
  const [gateway, setGateway] = useState<GatewayStatus | null>(null);
  const [gatewayBusy, setGatewayBusy] = useState(false);
  const [hijack, setHijack] = useState<GatewayHijackStatus | null>(
    snapshot.gatewayHijack,
  );
  const [hijackBusy, setHijackBusy] = useState(false);
  const [companion, setCompanion] = useState<CompanionStatus | null>(null);
  const [companionBusy, setCompanionBusy] = useState(false);
  const [devices, setDevices] = useState<CompanionDevice[]>([]);
  const [pairing, setPairing] = useState<PairingInfo | null>(null);
  const [pairingMode, setPairingMode] = useState<PairMode>("lan");
  const [pairingBusy, setPairingBusy] = useState(false);
  const [relay, setRelay] = useState<RelayStatus | null>(null);
  const [remoteRelay, setRemoteRelay] = useState<RemoteRelayStatus | null>(null);
  const [relayBusy, setRelayBusy] = useState(false);
  const [officialRelay, setOfficialRelay] = useState(false);
  const [officialBusy, setOfficialBusy] = useState(false);
  const [pairAdvancedOpen, setPairAdvancedOpen] = useState(false);
  const [autostart, setAutostart] = useState(false);
  const [autostartBusy, setAutostartBusy] = useState(false);
  const [hooksBusy, setHooksBusy] = useState(false);
  const [installingAll, setInstallingAll] = useState(false);
  const [contractFor, setContractFor] = useState<string | null>(null);
  const [appUpdate, setAppUpdate] = useState<AppUpdate | null>(null);
  const [opsBusy, setOpsBusy] = useState("");
  const [adapters, setAdapters] = useState<AgentAdapter[]>([]);
  const [adapterForm, setAdapterForm] = useState({
    agentId: "",
    name: "",
    vendor: "",
    command: "",
    args: "",
  });
  const [adapterBusy, setAdapterBusy] = useState(false);
  const [adaptersLoaded, setAdaptersLoaded] = useState(false);
  const [active, setActive] = useState<SettingsGroupId>("approval");
  const rootRef = useRef<HTMLDivElement>(null);
  const dialog = useDialog();
  const { refreshStatus: refreshAssistantStatus } = useAssistant();

  const loadAdapters = async () => {
    try {
      setAdapters(await api.agentAdapters());
      setAdaptersLoaded(true);
    } catch (e) {
      setAdaptersLoaded(true);
      notify("error", errText(e));
    }
  };

  const loadInfo = async () => {
    try {
      setInfo(await api.appInfo());
    } catch (e) {
      notify("error", errText(e));
    }
  };

  const loadGithub = async () => {
    try {
      const cfg = await api.githubConfig();
      setGh(cfg);
      setSyncRepo(cfg.syncRepo);
      if (cfg.syncRepo.trim().split("/").length === 2) {
        // 账本仓库混用项目仓库会污染代码历史，加载时先做一次只读体检。
        api
          .githubInspectSyncRepo(cfg.syncRepo)
          .then(setSyncRepoInfo)
          .catch(() => setSyncRepoInfo(null));
      }
    } catch (e) {
      notify("error", errText(e));
    }
  };


  const companionLoaded = useRef(false);
  const loadCompanionStatus = () => {
    if (companionLoaded.current) return;
    companionLoaded.current = true;
    api.companionStatus().then(setCompanion).catch(() => {});
    api.companionDevices().then(setDevices).catch(() => {});
    api.relayStatus().then(setRelay).catch(() => {});
    api.remoteRelayStatus().then(setRemoteRelay).catch(() => {});
    api.officialRelayAvailable().then(setOfficialRelay).catch(() => {});
  };

  useEffect(() => {
    void loadInfo();
    window.setTimeout(() => void loadGithub(), 80);
    window.setTimeout(() => api.aclStatus().then(setAcl).catch(() => {}), 160);
    window.setTimeout(() => api.assistantStatus().then(setAssistant).catch(() => {}), 240);
    window.setTimeout(() => api.gatewayStatus().then(setGateway).catch(() => {}), 320);
    window.setTimeout(() => api.autostartStatus().then(setAutostart).catch(() => {}), 400);
    // 适配器列表很轻，和导航徽标一起在打开设置时就加载，避免徽标一直显示「加载中…」。
    window.setTimeout(() => void loadAdapters(), 480);
    // 伴侣/中转状态较慢，等页面稳定后再加载，避免一打开设置就卡一下。
    window.setTimeout(loadCompanionStatus, 1200);
  }, []);

  // 切到「手机与配对」时立即补齐状态，不等延迟。
  useEffect(() => {
    if (active === "companion") loadCompanionStatus();
  }, [active]);

  // 切到「Agent 适配器」时加载三个适配器族（含自定义 ACP CLI）。
  useEffect(() => {
    if (active === "adapters") void loadAdapters();
  }, [active]);

  // Pairing is a state machine: the phone proves the QR secret in the
  // background, so the desktop must poll instead of relying on the last click.
  // This keeps "待扫码 → 已配对" accurate and removes expired rows.
  // 只在「手机与配对」页打开时轮询，其他页面不再每 3 秒打扰一次。
  useEffect(() => {
    if (active !== "companion") return;
    let alive = true;
    const tick = async () => {
      try {
        const next = await api.companionDevices();
        if (alive) setDevices(next);
      } catch {
        // The companion may be restarting; keep the last known state.
      }
    };
    const timer = window.setInterval(tick, 3000);
    const onFocus = () => tick();
    window.addEventListener("focus", onFocus);
    return () => {
      alive = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [active]);

  useEffect(() => {
    setDraft(snapshot.config);
  }, [snapshot.config]);

  useEffect(() => {
    setHijack(snapshot.gatewayHijack);
  }, [snapshot.gatewayHijack]);

  const saveGateway = async () => {
    setGatewayBusy(true);
    try {
      const saved = await api.updateConfig(draft);
      setDraft(saved);
      const status = await api.gatewayRestart();
      setGateway(status);
      notify(
        status.running ? "ok" : "info",
        status.running
          ? `网关已监听 127.0.0.1:${status.port}`
          : "网关已关闭",
      );
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setGatewayBusy(false);
    }
  };

  const toggleHijack = async () => {
    const enabling = !hijack?.enabled;
    const ok = await dialog.confirm({
      title: enabling ? "接管 Agent 网关" : "恢复 Agent 原始配置",
      message: enabling
        ? "将检测 Claude Code / OpenCode / Codex 的本地配置，把 Base URL 改到 Log Trace 网关，并保留密钥、模型等其他字段。修改前会自动备份，关闭时可恢复。继续？"
        : "将把 Base URL 恢复为接管前的值（只恢复仍等于 Log Trace 注入值的字段）。继续？",
      confirmText: enabling ? "开启接管" : "恢复",
      danger: !enabling,
    });
    if (!ok) return;
    setHijackBusy(true);
    try {
      const status = enabling
        ? await api.gatewayHijackEnable(draft.gatewayPort)
        : await api.gatewayHijackDisable();
      setHijack(status);
      notify(
        status.enabled ? "ok" : "info",
        status.enabled
          ? `已接管 ${status.entries} 处 Base URL，涉及 ${status.files.length} 个配置文件；新会话生效`
          : "已恢复原始 Base URL 配置",
      );
      await refresh();
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setHijackBusy(false);
    }
  };

  const openFirewall = async () => {
    try {
      notify("info", await api.openCompanionFirewall());
    } catch (e) {
      notify("error", errText(e));
    }
  };

  const saveCompanion = async () => {
    setCompanionBusy(true);
    try {
      const saved = await api.updateConfig(draft);
      setDraft(saved);
      const status = await api.companionRestart();
      setCompanion(status);
      setDevices(await api.companionDevices());
      notify(
        status.running ? "ok" : "info",
        status.running
          ? `手机伴侣已启动：${status.urls[0] ?? `http://127.0.0.1:${status.port}`}`
          : "手机伴侣已关闭",
      );
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setCompanionBusy(false);
    }
  };

  const toggleCompanionLan = async () => {
    if (companionBusy) return;
    setCompanionBusy(true);
    try {
      const next = { ...draft, companionLan: !draft.companionLan };
      const saved = await api.updateConfig(next);
      setDraft(saved);
      const status = await api.companionRestart();
      setCompanion(status);
      setDevices(await api.companionDevices());
      notify(
        status.running ? "ok" : "info",
        saved.companionLan
          ? "已开启局域网；重新生成二维码后手机可直连"
          : "已关闭局域网（仅本机可访问）",
      );
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setCompanionBusy(false);
    }
  };

  const saveRelay = async () => {
    setRelayBusy(true);
    try {
      const saved = await api.updateConfig(draft);
      setDraft(saved);
      const status = await api.relayRestart();
      setRelay(status);
      notify(
        status.running ? "ok" : "info",
        status.running
          ? `公网中转已连接：${status.publicUrl || `${status.host}:${status.remotePort}`}`
          : status.detail || "公网中转已关闭",
      );
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setRelayBusy(false);
    }
  };

  const enableOfficialRelay = async () => {
    setOfficialBusy(true);
    try {
      const status = await api.officialRelayEnable();
      setRelay(status);
      notify("ok", "官方中继已启用；重新生成配对二维码即可远程连接");
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setOfficialBusy(false);
    }
  };

  const disableOfficialRelay = async () => {
    setOfficialBusy(true);
    try {
      const status = await api.officialRelayDisable();
      setRelay(status);
      notify("ok", "官方中继已关闭；自建中继配置未受影响");
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setOfficialBusy(false);
    }
  };

  const toggleAutostart = async () => {
    const next = !autostart;
    setAutostartBusy(true);
    try {
      const value = await api.autostartSet(next);
      setAutostart(value);
      notify("ok", value ? "已加入开机启动" : "已取消开机启动");
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setAutostartBusy(false);
    }
  };

  const generatePairing = async (rotateId?: string, modeOverride?: PairMode) => {
    const mode = modeOverride ?? pairingMode;
    if (modeOverride) setPairingMode(modeOverride);
    setPairingBusy(true);
    try {
      const info = rotateId
        ? await api.companionRotateDevice(rotateId, mode)
        : await api.companionPairDevice(undefined, undefined, mode);
      // Load devices before showing the QR so the new pending record exists
      // immediately; otherwise the panel briefly renders as "已失效".
      const nextDevices = await api.companionDevices();
      setDevices(nextDevices);
      setPairing(info);
      notify(
        "ok",
        rotateId
          ? "已轮换设备密钥，旧密钥立即失效；请用新二维码重新配对"
          : mode === "lan"
            ? "局域网配对二维码已生成，30 分钟内有效（只含局域网地址）"
            : "公网配对二维码已生成，30 分钟内有效（不含局域网地址，强制走公共中继）",
      );
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setPairingBusy(false);
    }
  };

  const switchPairingMode = (mode: PairMode) => {
    if (mode === pairingMode) return;
    setPairingMode(mode);
    if (pairing) void generatePairing(undefined, mode);
  };

  const pairingDevice = pairing
    ? devices.find((device) => device.id === pairing.deviceId)
    : undefined;
  const pairingState: "none" | "pending" | "paired" | "expired" | "removed" = !pairing
    ? "none"
    : pairingDevice
      ? pairingDevice.paired
        ? "paired"
        : Date.now() > pairingDevice.expiresAt
          ? "expired"
          : "pending"
      : Date.now() > pairing.expiresAt
        ? "expired"
        : "removed";

  const urlKind = (url: string): string => {
    const host = url
      .replace(/^https?:\/\//i, "")
      .split("/")[0]
      .split(":")[0];
    if (host === "127.0.0.1" || host === "localhost") return "USB/本机";
    if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)) return "局域网";
    if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host)) return "组网";
    // 公共中继和自建 SSH 中继是两种不同来源，界面上要分清楚。
    return url.includes("workers.dev") || url.includes("/v1/room/")
      ? "公共中继"
      : "自建中继";
  };

  /// 中继地址里带着房间口令，列表里只显示类型，复制走单独的按钮。
  const maskUrl = (url: string) =>
    urlKind(url).includes("中继") ? "已配置（点「复制中继地址」获取）" : url;

  const peerLabel = (peer?: string): string => {
    if (!peer) return "未连接";
    if (peer === "127.0.0.1" || peer === "::1" || peer === "local") {
      return "回环（USB 或中转）";
    }
    if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(peer)) {
      return `局域网 ${peer}`;
    }
    if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(peer)) {
      return `组网 ${peer}`;
    }
    return `远程 ${peer}`;
  };

  const activeDevice = [...devices]
    .filter((device) => device.paired && !device.revoked)
    .sort((a, b) => b.lastSeenAt - a.lastSeenAt)[0];

  const revokeDevice = async (device: CompanionDevice) => {
    const ok = await dialog.confirm({
      title: "移除这台设备",
      message: `移除「${device.name || "手机"}」后，它立即失去所有访问权限，记录也会从列表删除；必须重新扫码才能继续使用。继续？`,
      confirmText: "移除",
      danger: true,
    });
    if (!ok) return;
    try {
      await api.companionRevokeDevice(device.id);
      setDevices(await api.companionDevices());
      if (pairing?.deviceId === device.id) setPairing(null);
      notify("ok", "设备已移除");
    } catch (e) {
      notify("error", errText(e));
    }
  };

  const copyPairing = async () => {
    if (!pairing) return;
    const ok = await copyText(pairing.qrPayload);
    notify(ok ? "ok" : "error", ok ? "已复制配对内容，可粘贴到手机端" : "复制失败");
  };

  const deviceState = (device: CompanionDevice): string => {
    if (device.revoked) return "已吊销";
    if (Date.now() > device.expiresAt) return "已过期";
    return device.paired ? "已配对" : "待扫码";
  };

  const fmtDeviceTime = (value: number): string =>
    value > 0 ? new Date(value).toLocaleString() : "从未";

  const chooseAppearance = async (patch: Partial<Appearance>) => {
    const next = { ...appearance, ...patch };
    setAppearance(next);
    saveAppearance(next);
    try {
      await api.setWindowTheme(next.mode);
    } catch {
      // 标题栏颜色同步失败不影响页面主题。
    }
  };

  const saveConfig = async () => {
    setSaving(true);
    try {
      await api.updateConfig(draft);
      notify("ok", "参数已保存");
      await refresh();
      await loadInfo();
      api.assistantStatus().then(setAssistant).catch(() => {});
      await refreshAssistantStatus();
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setSaving(false);
    }
  };

  const cleanup = async () => {
    const keep = snapshot.config.backupKeep || 5;
    const ok = await dialog.confirm({
      title: "清理旧备份",
      message: `将按「每文件保留 ${keep} 份」删除更早的注入备份。账本正文与项目文件不受影响。继续？`,
      confirmText: "清理",
      danger: true,
    });
    if (!ok) return;
    setCleanupBusy(true);
    try {
      const r = await api.cleanupBackups(keep);
      notify(
        "ok",
        `按「每文件保留 ${keep} 份」清理 ${r.removed} 个旧备份，释放 ${fmtSize(r.freed)}`,
      );
      await loadInfo();
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setCleanupBusy(false);
    }
  };

  const cleanupDev = async () => {
    const ok = await dialog.confirm({
      title: "清理开发缓存",
      message:
        "清理源码目录的 Debug/Release 编译缓存、Vite 缓存与 dist？不会删除账本正文或项目文件。",
      confirmText: "清理",
      danger: true,
    });
    if (!ok) return;
    setCleanupBusy(true);
    try {
      const r = await api.cleanupDevArtifacts();
      notify(
        r.removed > 0 ? "ok" : "info",
        r.removed > 0
          ? `清理完成，释放 ${fmtSize(r.freed)}`
          : "没有可清理的缓存（或文件正被占用）",
      );
      await loadInfo();
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setCleanupBusy(false);
    }
  };

  const installGuard = async (projectId: string, name: string) => {
    const ok = await dialog.confirm({
      title: "安装 Git 守卫",
      message: `为「${name}」安装 pre-commit + pre-push 守卫？\n安装后该仓库的 git push 只能在 Log Trace 中执行。`,
      confirmText: "安装",
    });
    if (!ok) return;
    try {
      const r = await api.installGuard(projectId);
      notify("ok", r.message);
      await refresh();
    } catch (e) {
      notify("error", errText(e));
    }
  };

  const uninstallGuard = async (projectId: string, name: string) => {
    const ok = await dialog.confirm({
      title: "移除 Git 守卫",
      message: `移除「${name}」的 Log Trace Git 守卫？原有 hook 会恢复。`,
      confirmText: "移除",
      danger: true,
    });
    if (!ok) return;
    try {
      const r = await api.uninstallGuard(projectId);
      notify("ok", r.message);
      await refresh();
    } catch (e) {
      notify("error", errText(e));
    }
  };

  const installClaude = async () => {
    setHooksBusy(true);
    try {
      const r = await api.installClaudeGuard();
      notify(r.installed ? "ok" : "info", r.message);
      await refresh();
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setHooksBusy(false);
    }
  };

  const installAllGuards = async () => {
    const targets = snapshot.projects.filter((p) => p.isGit && !p.guardInstalled);
    if (targets.length === 0) {
      notify("info", "所有 Git 项目都已安装守卫");
      return;
    }
    if (
      !(await dialog.confirm({
        title: "批量安装 Git 守卫",
        message:
          `将为 ${targets.length} 个 Git 项目安装 pre-commit + pre-push 守卫。\n\n` +
          "安装后这些仓库的 git push 只能在 Log Trace 中执行，终端与其他 Agent 会被阻断。继续？",
        confirmText: "全部安装",
      }))
    ) {
      return;
    }
    setInstallingAll(true);
    try {
      let ok = 0;
      for (const p of targets) {
        await api.installGuard(p.id);
        ok += 1;
      }
      notify("ok", `已为 ${ok} 个 Git 项目安装双钩子`);
      await refresh();
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setInstallingAll(false);
    }
  };

  const saveGithub = async (withToken: boolean) => {
    setGhBusy("save");
    try {
      const cfg = await api.githubSave(
        withToken && token.trim() ? token.trim() : undefined,
        syncRepo.trim(),
      );
      setGh(cfg);
      setToken("");
      notify("ok", "GitHub 配置已保存");
      if (cfg.syncRepo.trim().split("/").length === 2) {
        api
          .githubInspectSyncRepo(cfg.syncRepo)
          .then(setSyncRepoInfo)
          .catch(() => setSyncRepoInfo(null));
      }
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setGhBusy("");
    }
  };

  const testGithub = async () => {
    setGhBusy("test");
    try {
      const login = await api.githubTest();
      notify("ok", `GitHub 连接成功：@${login}`);
      await loadGithub();
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setGhBusy("");
    }
  };

  const useGh = async () => {
    setGhBusy("gh");
    try {
      const cfg = await api.githubUseGh();
      setGh(cfg);
      notify("ok", `已切换到 gh 登录${cfg.ghLogin ? `：@${cfg.ghLogin}` : ""}`);
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setGhBusy("");
    }
  };

  const saveKey = async (clear = false) => {
    setKeyBusy(true);
    try {
      if (clear) {
        const status = await api.assistantSetKey(null);
        setAssistant(status);
        await refreshAssistantStatus();
        notify("ok", "已清除内存中的 API Key");
        return;
      }
      // Save the model/endpoint and enable the assistant in the same click.
      const saved = await api.updateConfig({ ...draft, assistantEnabled: true });
      setDraft(saved);
      let status = await api.assistantStatus();
      if (apiKey.trim()) {
        status = await api.assistantSetKey(apiKey.trim());
        setApiKey("");
      }
      setAssistant(status);
      await refreshAssistantStatus();
      notify(
        "ok",
        status.keyPresent
          ? "AI 助理已启用；API Key 只保存在本次运行内存"
          : "模型已保存；还没有 API Key，请在下方填入",
      );
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setKeyBusy(false);
    }
  };

  const testAssistant = async () => {
    setKeyBusy(true);
    try {
      const reply = await api.assistantChat([
        { role: "user", content: "只回复一句：连接正常" },
      ]);
      notify("ok", `API 连接成功：${reply.slice(0, 60)}`);
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setKeyBusy(false);
    }
  };

  const syncLedger = async () => {
    setGhBusy("sync");
    try {
      const url = await api.githubSync();
      notify("ok", `账本已同步：${url}`);
      if (syncRepoInfo?.hasCode) {
        notify(
          "info",
          "提醒：这次账本提交进了项目代码仓库，建议换一个独立的私有仓库再继续同步。",
        );
      }
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setGhBusy("");
    }
  };

  const pullLedger = async () => {
    setGhBusy("pull");
    try {
      const added = await api.githubPull();
      notify("ok", added > 0 ? `已合并 ${added} 条远程账本记录` : "远程账本没有新记录");
      await refresh();
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setGhBusy("");
    }
  };

  const checkUpdate = async () => {
    setGhBusy("update");
    try {
      notify("info", await api.githubCheckUpdate());
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setGhBusy("");
    }
  };

  const runAppUpdateCheck = async () => {
    setOpsBusy("update");
    try {
      const result = await api.checkAppUpdate();
      setAppUpdate(result);
      notify(
        result.hasUpdate ? "info" : "ok",
        result.hasUpdate
          ? `发现新版本 ${result.latest}（当前 ${result.current}）`
          : `已是最新版本 ${result.current}`,
      );
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setOpsBusy("");
    }
  };

  const installUpdate = async () => {
    if (!appUpdate?.assetUrl) return;
    setOpsBusy("install");
    notify("info", "正在下载更新，下载完成后会自动安装并重启");
    try {
      await api.installAppUpdate(appUpdate.assetUrl, appUpdate.sha256);
      notify("ok", "安装器已就绪，应用即将退出");
      window.setTimeout(() => {
        void api.quitApp().catch(() => undefined);
      }, 1200);
    } catch (e) {
      notify("error", errText(e));
      setOpsBusy("");
    }
  };

  const exportDiagnostics = async () => {
    setOpsBusy("diag");
    try {
      const path = await api.exportDiagnostics();
      notify("ok", "诊断包已导出，可在打开的目录里附到 Issue");
      await api.openPath(path);
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setOpsBusy("");
    }
  };

  const openLogsDir = async () => {
    try {
      await api.openPath(await api.logsDir());
    } catch (e) {
      notify("error", errText(e));
    }
  };

  const hardenAcl = async () => {    const ok = await dialog.confirm({
      title: "加固数据目录 ACL",
      message:
        "加固数据目录 ACL？会禁用 ~/.agent-ledger 的权限继承，并确保当前用户拥有完全控制。不会删除任何数据。",
      confirmText: "加固",
    });
    if (!ok) return;
    setAclBusy(true);
    try {
      notify("ok", await api.hardenDataAcl());
      setAcl(await api.aclStatus());
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setAclBusy(false);
    }
  };

  const relaxAcl = async () => {
    const ok = await dialog.confirm({
      title: "解除数据目录 ACL 加固",
      message:
        "解除后 ~/.agent-ledger 会恢复从父目录继承权限，并移除显式授权。不会删除任何数据，但同一台电脑上的其他 Windows 账号可能重新看到账本。",
      confirmText: "解除加固",
      danger: true,
    });
    if (!ok) return;
    setAclBusy(true);
    try {
      notify("ok", await api.relaxDataAcl());
      setAcl(await api.aclStatus());
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setAclBusy(false);
    }
  };

  
  const gitProjects = snapshot.projects.filter((p) => p.isGit);
  const guarded = gitProjects.filter((p) => p.guardInstalled).length;
  const claude = snapshot.agents.find((a) => a.id === "claude-code");
  const contractCovered = snapshot.projects.filter((p) =>
    p.injected.some((item) => item.injected),
  ).length;

  const assistantReady = Boolean(
    assistant?.enabled &&
      (assistant.keyPresent || assistant.keySource === "local"),
  );
  const assistantBadgeText = !assistant
    ? "读取中…"
    : !assistant.enabled
      ? "助理未启用"
      : assistant.keyPresent
        ? "助理已连接"
        : assistant.keySource === "local"
          ? "本地端点"
          : "未配置 Key";
  const gatewayBadgeText = gateway?.running
    ? `网关运行中 · :${gateway.port}`
    : gateway
      ? "网关已关闭"
      : "网关读取中";
  const companionBadgeText = companion?.running
    ? `伴侣运行中 · :${companion.port}`
    : companion
      ? "伴侣已关闭"
      : "伴侣读取中";
  const githubBadgeText =
    gh?.mode === "gh"
      ? `gh 登录${gh.ghLogin ? ` @${gh.ghLogin}` : ""}`
      : gh?.mode === "token"
        ? "Token 已配置"
        : gh
          ? "未登录"
          : "读取中…";
  const securityBadgeText =
    gitProjects.length === 0 ? "暂无 Git 项目" : `守卫 ${guarded}/${gitProjects.length}`;
  const contractBadgeText =
    snapshot.projects.length === 0
      ? "暂无项目"
      : contractCovered > 0
        ? `${contractCovered}/${snapshot.projects.length} 已注入`
        : "尚未注入";

  const entries: SettingsEntry[] = [
    {
      id: "approval",
      title: "审批与自动化",
      summary: "自动放行阈值、无人值守提交与推送拦截",
      icon: <SlidersHorizontal size={18} />,
      badges: [
        {
          text: snapshot.config.autoCommit ? "自动提交 开" : "自动提交 关",
          tone: snapshot.config.autoCommit ? "ok" : "muted",
        },
      ],
    },
    {
      id: "assistant",
      title: "模型与 AI 助理",
      summary: "API 助理模型与密钥",
      icon: <Sparkles size={18} />,
      badges: [
        {
          text: assistantBadgeText,
          tone: assistantReady ? "ok" : "muted",
        },
      ],
    },
    {
      id: "gateway",
      title: "用量网关",
      summary: "本机统一计量、端口与上游地址",
      icon: <Cloud size={18} />,
      badges: [
        {
          text: gatewayBadgeText,
          tone: gateway?.running ? "ok" : "muted",
        },
      ],
    },
    {
      id: "companion",
      title: "手机与配对",
      summary: "加密配对、每设备密钥与吊销",
      icon: <Smartphone size={18} />,
      badges: [
        {
          text: companionBadgeText,
          tone: companion?.running ? "ok" : "muted",
        },
      ],
    },
    {
      id: "adapters",
      title: "Agent 适配器",
      summary: "三个适配器族与自定义 ACP CLI（如 PI）",
      icon: <Sparkles size={18} />,
      badges: [
        {
          text: adaptersLoaded ? `${adapters.length} 个适配器` : "加载中…",
          tone: "muted",
        },
      ],
    },
    {
      id: "contract",
      title: "记账契约",
      summary: "写入项目 AGENTS.md / CLAUDE.md 的记账规则",
      icon: <BookOpen size={18} />,
      badges: [
        {
          text: contractBadgeText,
          tone: contractCovered > 0 ? "ok" : "muted",
        },
      ],
    },
    {
      id: "github",
      title: "GitHub 与同步",
      summary: "登录方式、账本同步与跨设备拉取",
      icon: <Cloud size={18} />,
      badges: [
        {
          text: githubBadgeText,
          tone: gh?.mode ? "ok" : "muted",
        },
      ],
    },
    {
      id: "security",
      title: "安全与权限",
      summary: "Git 双钩子、Claude 守卫与数据目录 ACL",
      icon: <ShieldCheck size={18} />,
      badges: [
        {
          text: securityBadgeText,
          tone:
            gitProjects.length === 0
              ? "muted"
              : guarded === gitProjects.length
                ? "ok"
                : guarded === 0
                  ? "danger"
                  : "warn",
        },
      ],
    },
    {
      id: "data",
      title: "数据、备份与存储",
      summary: "账本位置、注入备份与旧备份清理",
      icon: <HardDrive size={18} />,
      badges: [
        {
          text: info ? `备份 ${info.backupCount} 个` : "读取中…",
          tone: "muted",
        },
      ],
    },
    {
      id: "general",
      title: "通用与外观",
      summary: "主题、启动行为",
      icon: <MonitorUp size={18} />,
      badges: [
        {
          text: snapshot.config.autoRegisterSessionProjects ? "启动登记 开" : "启动登记 关",
          tone: "muted",
        },
      ],
    },
    {
      id: "about",
      title: "关于与更新",
      summary: "版本信息、运行时与更新检查",
      icon: <Info size={18} />,
      badges: [
        {
          text: `v${info?.version ?? "0.1.0"}`,
          tone: "accent",
        },
      ],
    },
  ];

  const activeEntry = entries.find((entry) => entry.id === active);

  return (
    <div className="settings-center settings-split" ref={rootRef}>
      <aside className="settings-nav">
        {entries.map((entry) => (
          <button
            type="button"
            key={entry.id}
            className={`settings-nav-item${active === entry.id ? " active" : ""}`}
            onClick={() => setActive(entry.id)}
            title={entry.summary}
          >
            <span className="settings-nav-icon">{entry.icon}</span>
            <span className="settings-nav-name">{entry.title}</span>
          </button>
        ))}
      </aside>

      <div className="settings-detail settings-pane">
        {activeEntry && (
          <>
            <header className="settings-detail-head">
              <span className="settings-detail-icon">{activeEntry.icon}</span>
              <div className="settings-detail-title">
                <h2>{activeEntry.title}</h2>
              </div>
              <SettingsBadges badges={activeEntry.badges} />
            </header>

          {activeEntry.id === "approval" && (
            <div className="settings-stack">
              <section className="panel">
                <div className="panel-head">
                  <div className="panel-title">
                    <SlidersHorizontal size={14} /> 阈值与行为
                  </div>
                  <button
                    className="btn primary sm"
                    onClick={saveConfig}
                    disabled={saving}
                  >
                    <Save size={12} /> {saving ? "保存中…" : "保存参数"}
                  </button>
                </div>
                <div className="panel-body">
                  <div className="config-grid">
                    {(
                      [
                        ["autoAllowMaxLines", "自动放行行数", draft.autoAllowMaxLines],
                        ["autoAllowMaxFiles", "自动放行文件数", draft.autoAllowMaxFiles],
                        ["splitAboveLines", "强制拆分行数", draft.splitAboveLines],
                        ["splitAboveFiles", "强制拆分文件数", draft.splitAboveFiles],
                        ["maxCommitsPerHour", "每小时提交上限", draft.maxCommitsPerHour],
                        ["backupKeep", "每文件保留备份数", draft.backupKeep],
                      ] as const
                    ).map(([key, label, value]) => (
                      <div className="field" key={key} style={{ marginBottom: 0 }}>
                        <label>{label}</label>
                        <input
                          className="input"
                          type="number"
                          value={value}
                          onChange={(e) =>
                            setDraft({ ...draft, [key]: Number(e.target.value) || 0 })
                          }
                        />
                      </div>
                    ))}
                  </div>
                  <p className="muted small" style={{ marginTop: 10, lineHeight: 1.8 }}>
                    例子：一次改 20 行 / 2 个文件 → 自动放行；改 40 行 / 3 个文件 → 人工确认；
                    改 200 行 / 12 个文件 → 判定超限，需先拆分。阈值按「行数或文件数任一超过」计算。
                  </p>
                  <div className="divider" />
                  <div className="switch-row">
                    <div>
                      <strong style={{ fontSize: 12.5 }}>工作区变更兜底记录</strong>
                      <p className="muted small" style={{ marginTop: 2 }}>
                        Agent 不写账本时，文件安静 15 秒后自动补一条记录。
                        <HelpTip text="忽略契约文件、.git、node_modules；用于兜底，不替代 Agent 自己写的任务汇总。" />
                      </p>
                    </div>
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={draft.watchWorkspace}
                        onChange={(e) =>
                          setDraft({ ...draft, watchWorkspace: e.target.checked })
                        }
                      />
                      启用
                    </label>
                  </div>
                  <div className="switch-row">
                    <div>
                      <strong style={{ fontSize: 12.5 }}>推送拦截策略</strong>
                      <p className="muted small" style={{ marginTop: 2 }}>
                        实际拦截由各项目已安装的 pre-push 钩子执行。
                      </p>
                    </div>
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={draft.blockPush}
                        onChange={(e) =>
                          setDraft({ ...draft, blockPush: e.target.checked })
                        }
                      />
                      仅允许工作台推送
                    </label>
                  </div>
                  <div className="switch-row">
                    <div>
                      <strong style={{ fontSize: 12.5 }}>无人值守自动提交</strong>
                      <p className="muted small" style={{ marginTop: 2 }}>
                        只自动执行判定为「自动放行」的建议，其余留在审批。
                        <HelpTip text="后台每 30 秒检查一次；提交前仍会跑密钥扫描，超过拆分阈值的一律人工处理。" />
                      </p>
                    </div>
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={draft.autoCommit}
                        onChange={(e) =>
                          setDraft({ ...draft, autoCommit: e.target.checked })
                        }
                      />
                      启用
                    </label>
                  </div>
                </div>
              </section>
            </div>
          )}

          {activeEntry.id === "assistant" && (
            <div className="settings-stack">
              <section className="panel">
                <div className="panel-head">
                  <div className="panel-title">
                    <Sparkles size={14} /> API 助理模型
                  </div>
                  <span className={`chip ${assistantReady ? "ok" : "muted"}`}>
                    {assistant?.detail ?? "读取中…"}
                  </span>
                </div>
                <div className="panel-body">
                  <p className="muted small" style={{ lineHeight: 1.8, marginBottom: 12 }}>
                    任意 OpenAI 兼容接口。Key 只保存在本次运行内存，退出即消失。
                    <HelpTip text="也兼容环境变量 LOGTRACE_API_KEY。AI 助手在左侧「AI 助手」页使用这些配置。" />
                  </p>
                  <div className="assistant-presets">
                    {MODEL_PRESETS.map((preset) => (
                      <button
                        key={preset.name}
                        className="chip"
                        onClick={() =>
                          setDraft({
                            ...draft,
                            assistantBaseUrl: preset.base,
                            assistantModel: preset.model,
                          })
                        }
                      >
                        {preset.name}
                      </button>
                    ))}
                    <span className="hint">点一下填入预设，也可以直接手填任意兼容地址</span>
                  </div>
                  <div className="switch-row">
                    <div>
                      <strong style={{ fontSize: 12.5 }}>启用 API 助理</strong>
                      <p className="muted small" style={{ marginTop: 2 }}>
                        不启用时，审批闸门仍可手动填写提交信息，不影响其他功能。
                      </p>
                    </div>
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={draft.assistantEnabled}
                        onChange={(e) =>
                          setDraft({ ...draft, assistantEnabled: e.target.checked })
                        }
                      />
                      启用
                    </label>
                  </div>
                  <div className="config-grid">
                    <div className="field" style={{ marginBottom: 0 }}>
                      <label>Base URL</label>
                      <input
                        className="input"
                        placeholder="https://api.openai.com/v1"
                        value={draft.assistantBaseUrl}
                        onChange={(e) =>
                          setDraft({ ...draft, assistantBaseUrl: e.target.value })
                        }
                      />
                    </div>
                    <div className="field" style={{ marginBottom: 0 }}>
                      <label>模型名</label>
                      <input
                        className="input"
                        placeholder="gpt-4o-mini / deepseek-chat / …"
                        value={draft.assistantModel}
                        onChange={(e) =>
                          setDraft({ ...draft, assistantModel: e.target.value })
                        }
                      />
                    </div>
                  </div>
                  <div className="config-grid" style={{ marginTop: 12 }}>
                    <div className="field" style={{ marginBottom: 0 }}>
                      <label>
                        助手文档目录{" "}
                        <span className="muted">留空用默认目录</span>
                      </label>
                      <div className="row" style={{ gap: 8 }}>
                        <input
                          className="input"
                          placeholder={assistant?.notesDir || "~/.agent-ledger/assistant/docs"}
                          value={draft.assistantNotesDir}
                          onChange={(e) =>
                            setDraft({ ...draft, assistantNotesDir: e.target.value })
                          }
                        />
                        <button
                          className="btn"
                          onClick={() => {
                            const dir = assistant?.notesDir;
                            if (dir) void api.openPath(dir).catch(() => {});
                          }}
                          title="打开助手文档目录"
                        >
                          打开
                        </button>
                      </div>
                    </div>
                    <div className="field" style={{ marginBottom: 0 }}>
                      <label>
                        助手工作目录{" "}
                        <span className="muted">执行命令、临时文件落这里</span>
                      </label>
                      <div className="row" style={{ gap: 8 }}>
                        <input
                          className="input"
                          placeholder={assistant?.workDir || "~/.agent-ledger/assistant/work"}
                          value={draft.assistantWorkDir}
                          onChange={(e) =>
                            setDraft({ ...draft, assistantWorkDir: e.target.value })
                          }
                        />
                        <button
                          className="btn"
                          onClick={() => {
                            const dir = assistant?.workDir;
                            if (dir) void api.openPath(dir).catch(() => {});
                          }}
                          title="打开助手工作目录"
                        >
                          打开
                        </button>
                      </div>
                    </div>
                  </div>
                  <p className="muted small" style={{ marginTop: 8, lineHeight: 1.7 }}>
                    AI 助手有自己独立的文档目录和工作目录，不混进用户项目：写笔记/资料放文档目录，
                    执行命令默认在工作目录里运行。
                  </p>
                  <div className="field" style={{ marginTop: 12 }}>
                    <label>
                      API Key{" "}
                      <span className="muted">
                        {assistant?.keySource === "memory" ||
                        assistant?.keySource === "keyring"
                          ? "已保存到系统凭据管理器"
                          : assistant?.keySource === "env"
                            ? "正在使用环境变量 LOGTRACE_API_KEY"
                            : assistant?.keySource === "local"
                              ? "本地端点无需 Key"
                              : "未配置"}
                      </span>
                    </label>
                    <div className="row" style={{ gap: 8 }}>
                      <input
                        className="input"
                        type="password"
                        placeholder="sk-...（保存到 Windows 凭据管理器）"
                        value={apiKey}
                        onChange={(e) => setApiKey(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") saveKey();
                        }}
                      />
                      <button
                        className="btn primary"
                        onClick={() => saveKey()}
                        disabled={keyBusy}
                      >
                        <Lock size={12} /> {keyBusy ? "保存中…" : "保存并启用"}
                      </button>
                      <button className="btn" onClick={testAssistant} disabled={keyBusy}>
                        测试连接
                      </button>
                      <button
                        className="btn ghost"
                        onClick={() => saveKey(true)}
                        disabled={keyBusy}
                      >
                        清除
                      </button>
                    </div>
                  </div>
                  <p className="muted small" style={{ marginTop: 10 }}>
                    「保存并启用」会同时保存地址、模型并启用助手。当前状态：
                    {assistant?.detail ?? "读取中…"}
                  </p>
                </div>
              </section>
            </div>
          )}

          {activeEntry.id === "gateway" && (
            <div className="settings-stack">
              <section className="panel">
                <div className="panel-head">
                  <div className="panel-title">
                    <Cloud size={14} /> 用量网关
                  </div>
                  <span className={`chip ${gateway?.running ? "ok" : "muted"}`}>
                    {gateway
                      ? gateway.running
                        ? `运行中 · :${gateway.port}`
                        : "已关闭"
                      : "读取中…"}
                  </span>
                </div>
                <div className="panel-body">
                  <p className="muted small" style={{ lineHeight: 1.8, marginBottom: 6 }}>
                    本机 Agent 统一计量；默认开启，换电脑也随应用启动。
                    <HelpTip text="网关只做本地转发与用量记录，不修改请求内容；关闭后 Agent 仍可直连上游，但不会计入用量。" />
                  </p>
                  <div className="switch-row">
                    <div>
                      <strong style={{ fontSize: 12.5 }}>本机网关</strong>
                      <div
                        className="muted small"
                        style={{ marginTop: 3, lineHeight: 1.7 }}
                      >
                        {gateway?.detail || "读取中…"} 今日 {gateway?.requestsToday ?? 0} 次请求 ·{" "}
                        {gateway?.tokensToday ?? 0} tok
                        {gateway?.estimatedToday
                          ? ` · ${gateway.estimatedToday} 次未计量`
                          : ""}
                      </div>
                    </div>
                    <label className="switch">
                      <input
                        type="checkbox"
                        checked={draft.gatewayEnabled}
                        onChange={(e) =>
                          setDraft({ ...draft, gatewayEnabled: e.target.checked })
                        }
                      />
                      启用
                    </label>
                  </div>
                  <div className="config-grid" style={{ marginTop: 10 }}>
                    <div className="field">
                      <label>端口</label>
                      <input
                        className="input"
                        type="number"
                        value={draft.gatewayPort}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            gatewayPort: Number(e.target.value) || 8787,
                          })
                        }
                      />
                    </div>
                    <div className="field">
                      <label>OpenAI 上游（Base URL）</label>
                      <input
                        className="input"
                        value={draft.gatewayOpenaiUpstream}
                        onChange={(e) =>
                          setDraft({ ...draft, gatewayOpenaiUpstream: e.target.value })
                        }
                        placeholder="https://api.openai.com"
                      />
                    </div>
                    <div className="field">
                      <label>Anthropic 上游（Base URL）</label>
                      <input
                        className="input"
                        value={draft.gatewayAnthropicUpstream}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            gatewayAnthropicUpstream: e.target.value,
                          })
                        }
                        placeholder="https://api.anthropic.com"
                      />
                    </div>
                  </div>
                  <div className="row" style={{ marginTop: 10, gap: 8, flexWrap: "wrap" }}>
                    <button
                      className="btn primary sm"
                      onClick={saveGateway}
                      disabled={gatewayBusy}
                    >
                      {gatewayBusy ? "重启中…" : "保存并重启网关"}
                    </button>
                    {gateway?.running && (
                      <>
                        <button
                          className="btn ghost sm"
                          onClick={async () => {
                            const ok = await copyText(gateway.openaiBase);
                            notify(
                              ok ? "ok" : "error",
                              ok ? "已复制 OpenAI 网关地址" : "复制失败",
                            );
                          }}
                        >
                          复制 OpenAI 地址
                        </button>
                        <button
                          className="btn ghost sm"
                          onClick={async () => {
                            const ok = await copyText(gateway.anthropicBase);
                            notify(
                              ok ? "ok" : "error",
                              ok ? "已复制 Anthropic 网关地址" : "复制失败",
                            );
                          }}
                        >
                          复制 Anthropic 地址
                        </button>
                      </>
                    )}
                  </div>
                  <div className="muted small" style={{ marginTop: 10, lineHeight: 1.8 }}>
                    要让请求真正经过网关：Log Trace 启动的 CLI 会自动注入{" "}
                    <span className="mono">OPENAI_BASE_URL</span> /{" "}
                    <span className="mono">ANTHROPIC_BASE_URL</span>；GUI/IDE Agent
                    需要在厂商设置里把自定义 API 地址改成{" "}
                    <span className="mono">
                      {gateway?.openaiBase || "http://127.0.0.1:8787/v1"}
                    </span>{" "}
                    或{" "}
                    <span className="mono">
                      {gateway?.anthropicBase || "http://127.0.0.1:8787"}
                    </span>
                    。想按项目归属，用 <span className="mono">/p/&lt;项目&gt;/v1</span>{" "}
                    前缀。如果系统环境变量里已经设置了{" "}
                    <span className="mono">OPENAI_BASE_URL</span>，Log Trace
                    不会覆盖它，请先删除或改成网关地址，否则请求会直连上游、不产生网关数据。
                  </div>
                  <div className="divider" />
                  <div className="switch-row">
                    <div>
                      <strong style={{ fontSize: 12.5 }}>Agent 自动走网关（可恢复）</strong>
                      <p className="muted small" style={{ marginTop: 2, lineHeight: 1.7 }}>
                        自动检测 Claude Code / OpenCode / Codex 的 Base URL，改成 Log Trace
                        网关；只改地址，保留密钥、模型和其他配置。修改前备份，关闭时恢复原值。
                      </p>
                      {hijack?.enabled ? (
                        <p className="muted small" style={{ marginTop: 2 }}>
                          已接管 {hijack.entries} 处，涉及 {hijack.files.length} 个文件；新会话生效。
                        </p>
                      ) : (
                        <p className="muted small" style={{ marginTop: 2 }}>
                          WorkBuddy 的模型地址可能保存在加密存储中，暂不自动修改。
                        </p>
                      )}
                    </div>
                    <button
                      className={`btn ${hijack?.enabled ? "danger" : "primary"} sm`}
                      onClick={toggleHijack}
                      disabled={hijackBusy}
                    >
                      {hijackBusy
                        ? "处理中…"
                        : hijack?.enabled
                          ? "恢复原配置"
                          : "开启接管"}
                    </button>
                  </div>
                  <p className="muted small" style={{ marginTop: 8, lineHeight: 1.7 }}>
                    接管会保留原 URL 的路径，并按 provider 各自转发上游；OpenCode 内置的{" "}
                    <span className="mono">opencode/*</span>{" "}
                    也会写入 provider 覆盖。无法自定义 Base URL 的客户端仍会直连，网关统计不到。
                  </p>
                </div>
              </section>
            </div>
          )}

          {activeEntry.id === "companion" && (
            <div className="settings-stack">
              <section className="panel">
                <div className="panel-head">
                  <div className="panel-title">
                    <Smartphone size={14} /> 手机配对
                  </div>
                  <div className="row" style={{ gap: 6 }}>
                    <span className={`chip ${companion?.running ? "ok" : "muted"}`}>
                      {companion
                        ? companion.running
                          ? `伴侣运行中 · :${companion.port}`
                          : "伴侣已关闭"
                        : "读取中…"}
                    </span>
                    <span className={`chip ${remoteRelay?.connected ? "ok" : "muted"}`}>
                      {remoteRelay?.connected
                        ? "公共中继已连接"
                        : remoteRelay?.url
                          ? "公共中继连接中…"
                          : "公共中继未配置"}
                    </span>
                  </div>
                </div>
                <div className="panel-body">
                  <div
                    className="row"
                    style={{
                      gap: 12,
                      alignItems: "center",
                      flexWrap: "wrap",
                      marginBottom: 14,
                    }}
                  >
                    <button
                      className="btn primary"
                      style={{ padding: "11px 20px", fontSize: 14 }}
                      onClick={() => generatePairing()}
                      disabled={pairingBusy || !companion?.running}
                    >
                      <QrCode size={15} />{" "}
                      {pairingBusy
                        ? "生成中…"
                        : pairingMode === "lan"
                          ? "生成局域网配对二维码"
                          : "生成公网配对二维码"}
                    </button>
                    <span className="muted small" style={{ lineHeight: 1.7, flex: "1 1 260px" }}>
                      {!companion?.running
                        ? "伴侣还没运行：在页面最下方「高级设置」里保存并重启伴侣即可。"
                        : "手机打开 Log Trace → 扫二维码即可自动连上，不需要填任何数据。"}
                    </span>
                  </div>

                  <div
                    className="row"
                    style={{ gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 12 }}
                  >
                    <span className="muted small" style={{ fontWeight: 600 }}>
                      二维码线路：
                    </span>
                    <button
                      className={`btn sm ${pairingMode === "lan" ? "primary" : "ghost"}`}
                      onClick={() => switchPairingMode("lan")}
                      disabled={pairingBusy}
                    >
                      局域网（同一 Wi-Fi）
                    </button>
                    <button
                      className={`btn sm ${pairingMode === "public" ? "primary" : "ghost"}`}
                      onClick={() => switchPairingMode("public")}
                      disabled={pairingBusy}
                    >
                      公网（异地 / 强制公共中继）
                    </button>
                    <span className="muted small" style={{ lineHeight: 1.6 }}>
                      {pairingMode === "lan"
                        ? "局域网二维码只含电脑局域网地址，手机必须在同一 Wi-Fi。"
                        : "公网二维码不包含局域网地址，即使手机在同一 Wi-Fi 也会强制走公共中继。"}
                    </span>
                  </div>

                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
                      gap: 10,
                    }}
                  >
                    {/* 局域网 */}
                    <div style={pairCardStyle}>
                      <div className="row" style={{ justifyContent: "space-between", gap: 8 }}>
                        <strong style={{ fontSize: 13 }}>同一 Wi-Fi 局域网</strong>
                        <span
                          className={`chip ${
                            companion?.running && companion.lan ? "ok" : "muted"
                          }`}
                        >
                          {companion?.running && companion.lan ? "已开启" : "未开启"}
                        </span>
                      </div>
                      <div className="muted small" style={{ lineHeight: 1.7, marginTop: 5 }}>
                        {companion?.running && companion.lan
                          ? (companion.urls.find(
                              (url) =>
                                !url.includes("127.0.0.1") && !url.includes("localhost"),
                            ) ?? "等待获取局域网地址")
                          : "只在家里的 Wi-Fi 有效，速度最快；出门自动走公共中继。"}
                      </div>
                      <div className="row" style={{ gap: 8, marginTop: 9, flexWrap: "wrap" }}>
                        <button
                          className="btn ghost sm"
                          onClick={toggleCompanionLan}
                          disabled={companionBusy}
                        >
                          {companionBusy
                            ? "处理中…"
                            : companion?.running && companion.lan
                              ? "关闭局域网"
                              : "开启局域网"}
                        </button>
                        {companion?.running && companion.lan ? (
                          <button className="btn ghost sm" onClick={openFirewall}>
                            放行防火墙
                          </button>
                        ) : null}
                      </div>
                    </div>

                    {/* 公共中继 */}
                    <div style={pairCardStyle}>
                      <div className="row" style={{ justifyContent: "space-between", gap: 8 }}>
                        <strong style={{ fontSize: 13 }}>异地公共中继</strong>
                        <span className={`chip ${remoteRelay?.connected ? "ok" : "muted"}`}>
                          {remoteRelay?.connected
                            ? "已连接"
                            : remoteRelay?.url
                              ? "未连接"
                              : "未配置"}
                        </span>
                      </div>
                      <div className="muted small" style={{ lineHeight: 1.7, marginTop: 5 }}>
                        零配置，不在同一 Wi-Fi 也能用。每台电脑独立房间（随机房间号 + 口令隔离），
                        扫码自动带上，内容端到端加密。
                      </div>
                      <div className="row" style={{ gap: 8, marginTop: 9, flexWrap: "wrap" }}>
                        <button
                          className="btn primary sm"
                          onClick={() => generatePairing(undefined, "public")}
                          disabled={pairingBusy || !companion?.running}
                        >
                          <QrCode size={12} /> 生成公网扫码
                        </button>
                        {remoteRelay?.url ? (
                          <button
                            className="btn ghost sm"
                            onClick={() =>
                              copyText(remoteRelay.url).then((ok) =>
                                notify(
                                  ok ? "ok" : "error",
                                  ok
                                    ? "已复制中继地址（手机可作为备用地址粘贴）"
                                    : "复制失败",
                                ),
                              )
                            }
                          >
                            复制地址
                          </button>
                        ) : null}
                        <button
                          className="btn ghost sm"
                          onClick={async () => {
                            setRelayBusy(true);
                            try {
                              const next = await api.remoteRelayRestart();
                              setRemoteRelay(next);
                              notify(
                                "ok",
                                next.url
                                  ? "已重新发起连接，稍候片刻"
                                  : "当前构建没有内置中继地址",
                              );
                              await refresh();
                            } catch (e) {
                              notify("error", errText(e));
                            } finally {
                              setRelayBusy(false);
                            }
                          }}
                          disabled={relayBusy || !remoteRelay?.url}
                        >
                          {relayBusy ? "重连中…" : "重连"}
                        </button>
                      </div>
                      {remoteRelay?.detail && !remoteRelay.connected ? (
                        <div className="muted small" style={{ lineHeight: 1.6, marginTop: 7 }}>
                          {remoteRelay.detail}
                        </div>
                      ) : null}
                    </div>

                    {/* 组网与自建 */}
                    <div style={pairCardStyle}>
                      <div className="row" style={{ justifyContent: "space-between", gap: 8 }}>
                        <strong style={{ fontSize: 13 }}>组网 / 自建中继</strong>
                        <span
                          className={`chip ${
                            relay?.running || draft.meshUrl.trim() ? "ok" : "muted"
                          }`}
                        >
                          {relay?.running
                            ? "自建中继已连接"
                            : draft.meshUrl.trim()
                              ? "已填组网地址"
                              : "未配置"}
                        </span>
                      </div>
                      <div className="muted small" style={{ lineHeight: 1.7, marginTop: 5 }}>
                        Tailscale / WireGuard 组网地址，或你自己的 SSH 中继服务器（可选，普通用户不用填）。
                      </div>
                      <div className="row" style={{ gap: 8, marginTop: 9, flexWrap: "wrap" }}>
                        <button
                          className="btn ghost sm"
                          onClick={() => {
                            setPairAdvancedOpen(true);
                            setTimeout(
                              () =>
                                document
                                  .getElementById("pair-advanced")
                                  ?.scrollIntoView({ behavior: "smooth", block: "start" }),
                              60,
                            );
                          }}
                        >
                          去配置
                        </button>
                      </div>
                    </div>
                  </div>

                  {pairing ? (
                    <div
                      style={{
                        marginTop: 14,
                        padding: 14,
                        borderRadius: 12,
                        background: "var(--surface-2, rgba(255,255,255,0.04))",
                        display: "flex",
                        gap: 16,
                        flexWrap: "wrap",
                        alignItems: "center",
                      }}
                    >
                      {pairingState === "pending" ? (
                        <>
                          <div
                            className="pairing-qr"
                            style={{
                              width: 208,
                              height: 208,
                              background: "#fff",
                              borderRadius: 10,
                              padding: 8,
                              flex: "0 0 auto",
                            }}
                            dangerouslySetInnerHTML={{ __html: pairing.qrSvg }}
                          />
                          <div style={{ flex: "1 1 240px", minWidth: 220 }}>
                            <strong style={{ fontSize: 15 }}>用手机 Log Trace 扫码</strong>
                            <p className="muted small" style={{ lineHeight: 1.8, margin: "6px 0" }}>
                              {new Date(pairing.expiresAt).toLocaleTimeString()}{" "}
                              前有效，用一次即作废。
                              {pairingMode === "lan"
                                ? "当前是局域网二维码：只包含局域网地址，手机必须连接同一 Wi-Fi。"
                                : "当前是公网二维码：只包含公共中继地址，不含局域网地址；即使手机在同一 Wi-Fi 也会强制走公共中继。"}
                            </p>
                            <div className="muted small" style={{ lineHeight: 1.8 }}>
                              这次二维码包含：
                              {pairing.urls.map((url) => (
                                <div key={url} className="mono" style={{ wordBreak: "break-all" }}>
                                  [{urlKind(url)}] {maskUrl(url)}
                                </div>
                              ))}
                            </div>
                            <div className="row" style={{ gap: 8, marginTop: 8, flexWrap: "wrap" }}>
                              <button className="btn primary sm" onClick={copyPairing}>
                                复制配对码（手机手动配对用）
                              </button>
                              <button
                                className="btn ghost sm"
                                onClick={() => generatePairing(undefined, pairingMode)}
                                disabled={pairingBusy}
                              >
                                重新生成
                              </button>
                              <button
                                className="btn ghost sm"
                                onClick={() => setPairing(null)}
                              >
                                收起
                              </button>
                            </div>
                            <div style={{ marginTop: 10 }}>
                              <div
                                className="muted small"
                                style={{ marginBottom: 4, fontWeight: 600 }}
                              >
                                配对码原文（扫码不方便时，整段复制到手机手动配对）
                              </div>
                              <textarea
                                readOnly
                                value={pairing.qrPayload}
                                onFocus={(event) => event.currentTarget.select()}
                                style={{
                                  width: "100%",
                                  minHeight: 76,
                                  padding: 8,
                                  borderRadius: 8,
                                  border: "1px solid var(--border)",
                                  background: "var(--surface-2, rgba(255,255,255,0.04))",
                                  color: "var(--muted)",
                                  fontSize: 11,
                                  lineHeight: 1.6,
                                  fontFamily: "var(--mono, monospace)",
                                  resize: "vertical",
                                }}
                              />
                            </div>
                          </div>
                        </>
                      ) : (
                        <div style={{ flex: "1 1 260px", minWidth: 220 }}>
                          <strong style={{ fontSize: 13 }}>
                            {pairingState === "paired"
                              ? "手机已配对登录"
                              : pairingState === "expired"
                                ? "二维码已过期"
                                : "二维码已失效"}
                          </strong>
                          <p className="muted small" style={{ lineHeight: 1.8, margin: "6px 0" }}>
                            {pairingState === "paired"
                              ? `${pairingDevice?.name || pairing.deviceName} 已用这张二维码登录；为避免重复使用，二维码已自动作废。`
                              : "这张二维码已过期，或已被新生成的二维码替换，手机无法再用它登录。"}
                          </p>
                          <div className="row" style={{ gap: 8, marginTop: 8, flexWrap: "wrap" }}>
                            {pairingState === "paired" && pairingDevice ? (
                              <button
                                className="btn ghost sm"
                                onClick={() => generatePairing(pairingDevice.id)}
                                disabled={pairingBusy}
                              >
                                换密钥重新配对
                              </button>
                            ) : (
                              <button
                                className="btn primary sm"
                                onClick={() => generatePairing()}
                                disabled={pairingBusy}
                              >
                                重新生成二维码
                              </button>
                            )}
                            <button className="btn ghost sm" onClick={() => setPairing(null)}>
                              收起
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  ) : null}
                </div>
              </section>

              <section className="panel">
                <div className="panel-head">
                  <div className="panel-title">
                    <Smartphone size={14} /> 已配对手机
                  </div>
                  <span className="muted small">{devices.length} 台</span>
                </div>
                <div className="panel-body">
                  {activeDevice ? (
                    <div className="kv-row">
                      <span className="k">手机当前链路</span>
                      <span className="v">{peerLabel(activeDevice.lastPeer)}</span>
                    </div>
                  ) : null}
                  {devices.length === 0 ? (
                    <p className="muted small" style={{ marginTop: 8 }}>
                      还没有设备。生成二维码后用手机扫描；每台设备都有独立密钥，可单独移除。
                    </p>
                  ) : (
                    <div style={{ display: "grid", gap: 8, marginTop: 8 }}>
                      {devices.map((device) => (
                        <div
                          key={device.id}
                          className="row"
                          style={{
                            justifyContent: "space-between",
                            gap: 10,
                            padding: "8px 10px",
                            borderRadius: 10,
                            background: "var(--surface-2, rgba(255,255,255,0.04))",
                            flexWrap: "wrap",
                          }}
                        >
                          <div style={{ minWidth: 180 }}>
                            <strong style={{ fontSize: 12.5 }}>
                              {device.name || "手机"}
                              <span
                                className={`chip ${
                                  device.revoked || Date.now() > device.expiresAt
                                    ? "muted"
                                    : device.paired
                                      ? "ok"
                                      : "warn"
                                }`}
                                style={{ marginLeft: 8 }}
                              >
                                {deviceState(device)}
                              </span>
                            </strong>
                            <div className="muted small" style={{ marginTop: 3, lineHeight: 1.7 }}>
                              最近使用 {fmtDeviceTime(device.lastSeenAt)} · 到期{" "}
                              {fmtDeviceTime(device.expiresAt)} · 最近链路{" "}
                              {peerLabel(device.lastPeer)}
                            </div>
                          </div>
                          <div className="row" style={{ gap: 6 }}>
                            <button
                              className="btn ghost sm"
                              onClick={() => generatePairing(device.id)}
                              disabled={pairingBusy || device.revoked}
                            >
                              换密钥
                            </button>
                            {!device.revoked && (
                              <button
                                className="btn ghost sm"
                                onClick={() => revokeDevice(device)}
                              >
                                移除
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </section>

              <section className="panel">
                <details
                  id="pair-advanced"
                  className="pair-advanced"
                  open={pairAdvancedOpen}
                  onToggle={(event) =>
                    setPairAdvancedOpen((event.currentTarget as HTMLDetailsElement).open)
                  }
                >
                  <summary
                    style={{
                      cursor: "pointer",
                      padding: "10px 14px",
                      fontSize: 13,
                      fontWeight: 600,
                    }}
                  >
                    高级设置：伴侣端口、组网地址、自建中继 / 自定义中继地址（一般不用动）
                  </summary>
                  <div className="panel-body" style={{ paddingTop: 10 }}>
                    <p className="muted small" style={{ lineHeight: 1.8, marginBottom: 10 }}>
                      默认已经走上面的公共中继，这里全部留空即可。只有想改端口、使用 Tailscale /
                      WireGuard 组网、或换成自己的服务器中转时才需要配置。
                      <strong>这些设置只保存在这台电脑，不会写入安装包，也不会出现在其他用户的界面上。</strong>
                    </p>

                    <strong style={{ fontSize: 12.5 }}>手机伴侣与局域网</strong>
                    <div className="switch-row" style={{ marginTop: 8 }}>
                      <div>
                        <strong style={{ fontSize: 12.5 }}>启用手机伴侣</strong>
                        <div className="muted small" style={{ marginTop: 3, lineHeight: 1.7 }}>
                          默认端口 {draft.companionPort}；关闭后手机立即无法连接。
                        </div>
                      </div>
                      <label className="check">
                        <input
                          type="checkbox"
                          checked={draft.companionEnabled}
                          onChange={(e) =>
                            setDraft({ ...draft, companionEnabled: e.target.checked })
                          }
                        />
                        启用
                      </label>
                    </div>
                    <div className="config-grid" style={{ marginTop: 10 }}>
                      <div className="field">
                        <label>端口</label>
                        <input
                          className="input"
                          type="number"
                          value={draft.companionPort}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              companionPort: Number(e.target.value) || 8789,
                            })
                          }
                        />
                      </div>
                      <div className="field">
                        <label>监听范围</label>
                        <label className="check" style={{ minHeight: 34 }}>
                          <input
                            type="checkbox"
                            checked={draft.companionLan}
                            onChange={(e) =>
                              setDraft({ ...draft, companionLan: e.target.checked })
                            }
                          />
                          允许局域网访问（关闭时仅本机）
                        </label>
                      </div>
                      <div className="field" style={{ gridColumn: "1 / -1" }}>
                        <label>组网地址（Tailscale / WireGuard，可选）</label>
                        <input
                          className="input"
                          value={draft.meshUrl}
                          onChange={(e) => setDraft({ ...draft, meshUrl: e.target.value })}
                          placeholder="http://100.64.0.10:8789"
                        />
                        <span className="muted small" style={{ marginTop: 4, lineHeight: 1.6 }}>
                          填电脑在 Tailscale/WireGuard 里的地址；会写进配对二维码，出门不经过中转。
                        </span>
                      </div>
                    </div>
                    <div className="row" style={{ marginTop: 10, gap: 8, flexWrap: "wrap" }}>
                      <button
                        className="btn primary sm"
                        onClick={saveCompanion}
                        disabled={companionBusy}
                      >
                        {companionBusy ? "重启中…" : "保存并重启伴侣"}
                      </button>
                      {draft.companionLan && (
                        <button className="btn ghost sm" onClick={openFirewall}>
                          放行防火墙
                        </button>
                      )}
                    </div>
                    {!draft.companionLan && (
                      <p className="muted small" style={{ marginTop: 8 }}>
                        当前仅本机可访问。手机要连接，请勾选「允许局域网访问」、保存并重启伴侣，再放行防火墙。
                      </p>
                    )}

                    <div
                      className="divider"
                      style={{ margin: "16px 0 12px" }}
                    />
                    <strong style={{ fontSize: 12.5 }}>自建 SSH 中继（可选）</strong>
                    <p className="muted small" style={{ lineHeight: 1.8, margin: "6px 0 10px" }}>
                      原理：桌面主动发起出站 SSH，不开放入站端口；服务器只转发密文，不保存请求体。
                    </p>
                    {officialRelay && !relay?.official && (
                      <div className="switch-row" style={{ marginBottom: 10 }}>
                        <div>
                          <strong style={{ fontSize: 12.5 }}>使用官方中继</strong>
                          <div className="muted small" style={{ marginTop: 3 }}>
                            一个开关，不需要填写服务器、端口或密钥。
                          </div>
                        </div>
                        <button
                          className="btn primary sm"
                          onClick={enableOfficialRelay}
                          disabled={officialBusy}
                        >
                          {officialBusy ? "连接中…" : "一键启用"}
                        </button>
                      </div>
                    )}
                    {relay?.official ? (
                      <div className="switch-row">
                        <div>
                          <strong style={{ fontSize: 12.5 }}>官方中继已启用</strong>
                          <div className="muted small" style={{ marginTop: 3 }}>
                            保持此开关即可；服务器地址与端口不会显示在界面或日志中。
                          </div>
                        </div>
                        <button
                          className="btn ghost sm"
                          onClick={disableOfficialRelay}
                          disabled={officialBusy}
                        >
                          {officialBusy ? "处理中…" : "关闭"}
                        </button>
                      </div>
                    ) : (
                      <>
                        <div className="switch-row">
                          <div>
                            <strong style={{ fontSize: 12.5 }}>启用公网中转</strong>
                            <div className="muted small" style={{ marginTop: 3 }}>
                              远程端口由服务器分配，nginx 把公网路径反向代理到该端口。
                            </div>
                          </div>
                          <label className="check">
                            <input
                              type="checkbox"
                              checked={draft.relayEnabled}
                              onChange={(e) =>
                                setDraft({ ...draft, relayEnabled: e.target.checked })
                              }
                            />
                            启用
                          </label>
                        </div>
                        <div className="config-grid" style={{ marginTop: 10 }}>
                          <div className="field">
                            <label>服务器地址</label>
                            <input
                              className="input"
                              value={draft.relayHost}
                              onChange={(e) =>
                                setDraft({ ...draft, relayHost: e.target.value })
                              }
                              placeholder="relay.example.com"
                            />
                          </div>
                          <div className="field">
                            <label>SSH 用户名</label>
                            <input
                              className="input"
                              value={draft.relayUser}
                              onChange={(e) =>
                                setDraft({ ...draft, relayUser: e.target.value })
                              }
                              placeholder="admin"
                            />
                          </div>
                          <div className="field">
                            <label>SSH 私钥</label>
                            <input
                              className="input"
                              value={draft.relayKey}
                              onChange={(e) =>
                                setDraft({ ...draft, relayKey: e.target.value })
                              }
                              placeholder="C:\\Users\\you\\.ssh\\id_ed25519"
                            />
                          </div>
                          <div className="field">
                            <label>远程端口（服务器回环）</label>
                            <input
                              className="input"
                              type="number"
                              value={draft.relayRemotePort}
                              onChange={(e) =>
                                setDraft({
                                  ...draft,
                                  relayRemotePort: Number(e.target.value) || 19000,
                                })
                              }
                            />
                          </div>
                          <div className="field">
                            <label>公网配对地址</label>
                            <input
                              className="input"
                              value={draft.relayPublicUrl}
                              onChange={(e) =>
                                setDraft({ ...draft, relayPublicUrl: e.target.value })
                              }
                              placeholder="https://relay.example.com/d/you"
                            />
                          </div>
                        </div>
                        <div className="row" style={{ marginTop: 10, gap: 8, flexWrap: "wrap" }}>
                          <button
                            className="btn primary sm"
                            onClick={saveRelay}
                            disabled={relayBusy}
                          >
                            {relayBusy ? "连接中…" : "保存并连接"}
                          </button>
                          {relay?.running && relay.publicUrl && (
                            <button
                              className="btn ghost sm"
                              onClick={() =>
                                copyText(relay.publicUrl).then((ok) =>
                                  notify(
                                    ok ? "ok" : "error",
                                    ok ? "已复制公网地址；配对请使用上方的二维码" : "复制失败",
                                  ),
                                )
                              }
                            >
                              复制公网地址
                            </button>
                          )}
                        </div>
                      </>
                    )}
                    {!officialRelay && !relay?.official && (
                      <p className="muted small" style={{ marginTop: 8 }}>
                        当前构建未配置官方中继，可继续使用上面的自建服务器。
                      </p>
                    )}
                    {relay?.detail ? (
                      <p className="muted small" style={{ marginTop: 8 }}>
                        {relay.detail}
                      </p>
                    ) : null}

                    <div
                      className="field"
                      style={{
                        marginTop: 14,
                        borderTop: "1px solid var(--border)",
                        paddingTop: 12,
                      }}
                    >
                      <label>自定义公共中继地址（留空用内置公共中继）</label>
                      <input
                        className="input"
                        value={draft.relayRemoteBase}
                        onChange={(e) =>
                          setDraft({ ...draft, relayRemoteBase: e.target.value })
                        }
                        placeholder="https://relay.example.com/relay"
                      />
                      <span className="hint">
                        留空就用内置公共中继，新用户无需任何操作。只有想换成自己的地址（例如自建的
                        Cloudflare Worker 或其它中继）时才填完整地址并保存；保存后手机会按新地址重连，需要重新扫码。
                      </span>
                    </div>
                    <div className="row" style={{ marginTop: 8 }}>
                      <button
                        className="btn ghost sm"
                        onClick={async () => {
                          setRelayBusy(true);
                          try {
                            await api.updateConfig(draft);
                            const next = await api.remoteRelayRestart();
                            setRemoteRelay(next);
                            notify(
                              "ok",
                              next.url
                                ? "中继已按新地址重连，请用手机重新扫码"
                                : "已保存；当前构建没有内置中继地址",
                            );
                            await refresh();
                          } catch (e) {
                            notify("error", errText(e));
                          } finally {
                            setRelayBusy(false);
                          }
                        }}
                        disabled={relayBusy}
                      >
                        {relayBusy ? "重连中…" : "保存中继"}
                      </button>
                    </div>
                  </div>
                </details>
              </section>
            </div>
          )}

          {activeEntry.id === "adapters" && (
            <div className="settings-stack">
              <section className="panel">
                <div className="panel-head">
                  <div className="panel-title">
                    <Sparkles size={14} /> 三个适配器族
                  </div>
                  <span className="chip muted">{adapters.length} 个</span>
                </div>
                <div className="panel-body">
                  <div className="adapter-grid">
                    {adapters.map((a) => (
                      <div className="adapter-card" key={a.agentId}>
                        <div className="adapter-card-head">
                          <strong>{a.name}</strong>
                          <span className={`chip ${a.cataloged ? "muted" : "accent"}`}>
                            {a.cataloged ? "内置" : "自定义"}
                          </span>
                        </div>
                        <div className="adapter-meta">
                          <span className="mono">{a.agentId}</span>
                          <span>{a.vendor || "—"}</span>
                        </div>
                        <div className="adapter-tags">
                          <span className="chip muted">{a.family.toUpperCase()}</span>
                          {a.capabilities.chat && <span className="chip ok">续聊</span>}
                          {a.capabilities.listSessions && <span className="chip muted">会话列表</span>}
                          {a.capabilities.nativeUsage && <span className="chip muted">本地用量</span>}
                        </div>
                        <div className="adapter-cmd mono">
                          {a.commands.join(" / ")}
                          {a.args.length > 0 ? ` ${a.args.join(" ")}` : ""}
                        </div>
                        {!a.cataloged && (
                          <button
                            className="btn ghost sm"
                            disabled={adapterBusy}
                            onClick={async () => {
                              setAdapterBusy(true);
                              try {
                                setAdapters(await api.removeAcpAdapter(a.agentId));
                                notify("ok", `已移除 ${a.name}`);
                              } catch (e) {
                                notify("error", errText(e));
                              } finally {
                                setAdapterBusy(false);
                              }
                            }}
                          >
                            <Trash2 size={12} /> 移除
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              </section>

              <section className="panel">
                <div className="panel-head">
                  <div className="panel-title">
                    <Sparkles size={14} /> 添加自定义 ACP CLI
                  </div>
                </div>
                <div className="panel-body">
                  <p className="muted small" style={{ lineHeight: 1.7, marginBottom: 10 }}>
                    内置列表覆盖不到所有 ACP CLI（例如 PI）。填命令与参数后，Log Trace 会先发一次
                    JSON-RPC <span className="mono">initialize</span> 探测，通过后按 ACP 适配器接入聊天、会话与用量。
                  </p>
                  <div className="config-grid">
                    {(
                      [
                        ["agentId", "适配器 ID", "例如 pi"],
                        ["name", "展示名", "例如 PI"],
                        ["vendor", "厂商（可选）", "例如 Parallel"],
                        ["command", "命令", "例如 pi"],
                        ["args", "参数（空格分隔，可选）", "例如 acp"],
                      ] as const
                    ).map(([key, label, placeholder]) => (
                      <div className="field" key={key}>
                        <label>{label}</label>
                        <input
                          className="input"
                          placeholder={placeholder}
                          value={adapterForm[key]}
                          onChange={(e) =>
                            setAdapterForm({ ...adapterForm, [key]: e.target.value })
                          }
                        />
                      </div>
                    ))}
                  </div>
                  <div style={{ marginTop: 12, display: "flex", gap: 8 }}>
                    <button
                      className="btn primary sm"
                      disabled={adapterBusy}
                      onClick={async () => {
                        const agentId = adapterForm.agentId.trim();
                        const command = adapterForm.command.trim();
                        if (!agentId || !command) {
                          notify("error", "适配器 ID 与命令不能为空");
                          return;
                        }
                        setAdapterBusy(true);
                        try {
                          setAdapters(
                            await api.addAcpAdapter({
                              agentId,
                              name: adapterForm.name.trim() || agentId,
                              vendor: adapterForm.vendor.trim(),
                              command,
                              args: adapterForm.args
                                .split(/\s+/)
                                .map((s) => s.trim())
                                .filter(Boolean),
                            }),
                          );
                          setAdapterForm({ agentId: "", name: "", vendor: "", command: "", args: "" });
                          notify("ok", "已探测并接入 ACP 适配器");
                        } catch (e) {
                          notify("error", errText(e));
                        } finally {
                          setAdapterBusy(false);
                        }
                      }}
                    >
                      {adapterBusy ? "探测中…" : "探测并接入"}
                    </button>
                  </div>
                </div>
              </section>
            </div>
          )}

          {activeEntry.id === "contract" && (
            <div className="settings-stack">
              <section className="panel">
                <div className="panel-head">
                  <div className="panel-title">
                    <BookOpen size={14} /> 全局记账契约
                  </div>
                  <button
                    className="btn ghost sm"
                    onClick={() =>
                      setContractFor(snapshot.projects[0]?.name ?? "示例项目")
                    }
                  >
                    <BookOpen size={12} /> 查看契约内容
                  </button>
                </div>
                <div className="panel-body">
                  <div className="kv-row">
                    <span className="k">契约覆盖</span>
                    <span className="v">
                      {contractCovered} / {snapshot.projects.length} 个项目已注入
                    </span>
                  </div>
                  <div className="kv-row">
                    <span className="k">写入文件</span>
                    <span className="v">AGENTS.md · CLAUDE.md · .trae/rules</span>
                  </div>
                  <p
                    className="muted small"
                    style={{ lineHeight: 1.7, marginTop: 10 }}
                  >
                    契约是写入项目 <span className="mono">AGENTS.md</span> /{" "}
                    <span className="mono">CLAUDE.md</span> /{" "}
                    <span className="mono">.trae/rules</span>{" "}
                    的记账规则；人设和技能在「记忆与技能」页管理，注入时会自动合并进契约。单个项目的注入、升级和移除仍在「项目」页操作。
                  </p>
                </div>
              </section>
            </div>
          )}

          {activeEntry.id === "github" && (
            <div className="settings-stack">
              <section className="panel">
                <div className="panel-head">
                  <div className="panel-title">
                    <Cloud size={14} /> GitHub 登录与账本同步
                  </div>
                  <span className={`chip ${gh?.mode ? "ok" : "muted"}`}>
                    {gh?.mode === "gh"
                      ? `gh 登录${gh.ghLogin ? ` @${gh.ghLogin}` : ""}`
                      : gh?.mode === "token"
                        ? `Token ${gh.tokenHint}`
                        : "未配置"}
                  </span>
                </div>
                <div className="panel-body">
                  <p
                    className="muted small"
                    style={{ lineHeight: 1.8, marginBottom: 14 }}
                  >
                    同步仓库只存账本数据，不是项目代码仓库。
                    <HelpTip text="项目代码推送在「项目」页的受控推送里，推送到各项目自己的 remote。Token 保存在 Windows 凭据管理器，github.json 只留仓库名与登录方式，不会写入项目或交给 Agent。" />
                  </p>

                  <div className="switch-row">
                    <div style={{ flex: 1, minWidth: 260 }}>
                      <strong style={{ fontSize: 12.5 }}>复用本机 GitHub CLI（推荐）</strong>
                      <p
                        className="muted small"
                        style={{ marginTop: 2, lineHeight: 1.7 }}
                      >
                        Log Trace 直接调用 <span className="mono">gh api</span>
                        ，不读取、不保存你的 Token——和别的 Agent 用 MCP 连 GitHub
                        是同一思路。没装就先安装，然后在终端执行一次
                        <span className="mono"> gh auth login</span>。
                        {gh?.ghLogin
                          ? ` 当前已登录 @${gh.ghLogin}。`
                          : gh?.ghAvailable
                            ? " 已安装 gh，但还没登录。"
                            : " 当前未检测到 gh。"}
                      </p>
                      <div className="row" style={{ marginTop: 6 }}>
                        <span className="hint">
                          {gh?.ghAvailable ? "命令：gh auth login" : "下载：https://cli.github.com/"}
                        </span>
                      </div>
                    </div>
                    <div className="row">
                      <button className="btn sm" onClick={useGh} disabled={ghBusy === "gh"}>
                        <CheckCircle2 size={12} />{" "}
                        {ghBusy === "gh" ? "检测中…" : "使用 gh 登录"}
                      </button>
                      {!gh?.ghAvailable && (
                        <button
                          className="btn ghost sm"
                          onClick={() => api.openUrl("https://cli.github.com/")}
                        >
                          安装 gh
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="divider" />

                  <p
                    className="muted small"
                    style={{ lineHeight: 1.8, marginBottom: 10 }}
                  >
                    没有 gh 时可手动填 Token，需要自己管理过期时间。
                    <HelpTip text="打开「创建 Token」，勾选 repo（fine-grained 给 Contents 读写），生成后把 github_pat_… 粘贴到下方输入框。" />
                  </p>
                  <div className="row" style={{ flexWrap: "wrap", marginBottom: 12 }}>
                    <button
                      className="btn sm"
                      onClick={() =>
                        api.openUrl(
                          "https://github.com/settings/tokens/new?scopes=repo&description=LogTrace",
                        )
                      }
                    >
                      创建 Token
                    </button>
                    <button
                      className="btn sm"
                      onClick={() =>
                        api.openUrl(
                          "https://github.com/new?name=logtrace-ledger&visibility=private",
                        )
                      }
                    >
                      创建私有同步仓库
                    </button>
                    <span className="hint">令牌生成后复制粘贴到下方，只保存在本机</span>
                  </div>
                  <div className="field">
                    <label>
                      Personal Access Token{" "}
                      {gh?.login && <span className="muted">已连接 @{gh.login}</span>}
                    </label>
                    <input
                      className="input"
                      type="password"
                      placeholder={
                        gh?.tokenSet
                          ? `已保存 ${gh.tokenHint}，留空则不修改`
                          : "github_pat_..."
                      }
                      value={token}
                      onChange={(e) => setToken(e.target.value)}
                    />
                  </div>
                  <div className="field">
                    <label>账本同步 / 检查更新仓库（owner/repo，建议私有仓库）</label>
                    <input
                      className="input"
                      placeholder="your-name/logtrace-ledger"
                      value={syncRepo}
                      onChange={(e) => setSyncRepo(e.target.value)}
                    />
                    {syncRepoInfo?.hasCode && (
                      <p className="hint" style={{ color: "var(--warn, #d8a13a)", marginTop: 6 }}>
                        ⚠ 这个仓库是项目代码仓库（根目录有源码）。账本会以
                        ledger/&lt;设备&gt;.jsonl 提交到同一分支，混进代码历史
                        {syncRepoInfo.private ? "" : "，而且是公开仓库，速记内容会一起公开"}
                        。建议点上面的「创建私有同步仓库」，换成独立的私有仓库。
                      </p>
                    )}
                  </div>
                  <details className="settings-details">
                    <summary>私人仓库 → 邀请合作者 → 成品后转公开</summary>
                    <div style={{ paddingTop: 10 }}>
                      <ol
                        className="muted small"
                        style={{ lineHeight: 1.8, margin: "6px 0 8px 18px" }}
                      >
                        <li>在 GitHub 创建仓库时选「Private」，先不要勾选许可证，方便之后决定。</li>
                        <li>
                          邀请合作者：仓库 Settings → Collaborators → Add people，输入对方
                          GitHub 用户名。
                        </li>
                        <li>
                          成品后转公开：Settings → General → 最下方 Danger Zone → Change
                          repository visibility → Public。
                        </li>
                        <li>
                          想「开源但不许商用」要注意：MIT / Apache / GPL 都允许商用，属于 OSI
                          开源；禁止商用要用 PolyForm Noncommercial 1.0.0 或 CC BY-NC 4.0
                          这类 source-available 许可证，并在仓库里放 LICENSE 文件。
                        </li>
                      </ol>
                      <div className="row" style={{ flexWrap: "wrap" }}>
                        <button
                          className="btn sm"
                          onClick={() => api.openUrl("https://github.com/new")}
                        >
                          新建仓库
                        </button>
                        {syncRepo.trim().split("/").length === 2 && (
                          <>
                            <button
                              className="btn sm"
                              onClick={() =>
                                api.openUrl(
                                  `https://github.com/${syncRepo.trim()}/settings/access`,
                                )
                              }
                            >
                              合作者设置
                            </button>
                            <button
                              className="btn sm"
                              onClick={() =>
                                api.openUrl(
                                  `https://github.com/${syncRepo.trim()}/settings`,
                                )
                              }
                            >
                              修改可见性
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  </details>
                  <div className="row" style={{ flexWrap: "wrap", marginTop: 10 }}>
                    <button
                      className="btn primary"
                      onClick={() => saveGithub(true)}
                      disabled={ghBusy === "save"}
                    >
                      <Lock size={12} /> 保存配置
                    </button>
                    <button
                      className="btn"
                      onClick={testGithub}
                      disabled={ghBusy === "test"}
                    >
                      <CheckCircle2 size={12} />{" "}
                      {ghBusy === "test" ? "测试中…" : "测试连接"}
                    </button>
                    <button
                      className="btn"
                      onClick={syncLedger}
                      disabled={ghBusy === "sync"}
                    >
                      <Cloud size={12} />{" "}
                      {ghBusy === "sync" ? "同步中…" : "推送账本快照"}
                    </button>
                    <button
                      className="btn"
                      onClick={pullLedger}
                      disabled={ghBusy === "pull"}
                    >
                      <Cloud size={12} />{" "}
                      {ghBusy === "pull" ? "拉取中…" : "拉取并合并账本"}
                    </button>
                  </div>
                  <p className="muted small" style={{ lineHeight: 1.7, marginTop: 12 }}>
                    项目级 GitHub 数据（commits / PR / issues）在「进度折线」页按项目同步；
                    这里负责全局 Token 与账本跨设备同步。账本快照是整台设备共用的一份，不按项目区分；
                    项目代码请在项目卡片点「推送 / GitHub 推送」，只会推到该项目自己的 remote。
                    GitHub 写权限不交给任何 Agent。
                  </p>
                </div>
              </section>
            </div>
          )}

          {activeEntry.id === "security" && (
            <div className="settings-stack">
              <section className="panel">
                <div className="panel-head">
                  <div className="panel-title">
                    <ShieldCheck size={14} /> Git 守卫
                  </div>
                  <span
                    className={`chip ${
                      gitProjects.length === 0
                        ? "muted"
                        : guarded === gitProjects.length
                          ? "ok"
                          : guarded === 0
                            ? "danger"
                            : "warn"
                    }`}
                  >
                    {securityBadgeText}
                  </span>
                </div>
                <div className="panel-body">
                  <p
                    className="muted small"
                    style={{ lineHeight: 1.7, marginBottom: 6 }}
                  >
                    Git 双钩子对所有 Agent 生效；Claude PreToolUse 只覆盖 Claude。
                  </p>
                  {gitProjects.length === 0 ? (
                    <div className="muted small">还没有 Git 项目。</div>
                  ) : (
                    gitProjects.map((p) => (
                      <div className="switch-row" key={p.id}>
                        <div>
                          <div className="row" style={{ gap: 7 }}>
                            <strong style={{ fontSize: 12.5 }}>
                              {p.alias || p.name}
                            </strong>
                            <span
                              className={`chip guard-strong ${
                                p.guardState === "installed"
                                  ? "ok"
                                  : p.guardState === "partial"
                                    ? "warn"
                                    : "danger"
                              }`}
                            >
                              {p.guardState === "installed" ? (
                                <>
                                  <ShieldCheck size={11} /> 已安装
                                </>
                              ) : p.guardState === "partial" ? (
                                <>
                                  <ShieldX size={11} /> 部分安装
                                </>
                              ) : (
                                <>
                                  <ShieldX size={11} />{" "}
                                  {p.guardDisabled ? "已关闭" : "未安装"}
                                </>
                              )}
                            </span>
                          </div>
                          <p className="muted small" style={{ marginTop: 2 }}>
                            {p.guardState === "installed"
                              ? "pre-commit + pre-push 已安装"
                              : p.guardState === "partial"
                                ? "只安装了一部分，建议重装或卸载"
                                : p.guardDisabled
                                  ? "已手动关闭，重启后不会自动安装"
                                  : "未安装守卫"}
                            {p.remote ? ` · ${shortPath(p.remote, 40)}` : ""}
                          </p>
                        </div>
                        <div className="row">
                          <button
                            className="btn sm"
                            onClick={() => installGuard(p.id, p.name)}
                          >
                            安装 / 修复
                          </button>
                          <button
                            className="btn ghost sm"
                            onClick={() => uninstallGuard(p.id, p.name)}
                          >
                            卸载
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                  <div className="divider" style={{ margin: "12px 0" }} />
                  <div className="kv-row">
                    <span className="k">守卫覆盖</span>
                    <span className="v">
                      {guarded} / {gitProjects.length} Git 项目已安装
                    </span>
                  </div>
                  <div className="kv-row">
                    <span className="k">Claude PreToolUse</span>
                    <span className="v">
                      {claude?.installed ? "已检测到 Claude Code" : "未检测到"}
                    </span>
                  </div>
                  <p
                    className="muted small"
                    style={{ lineHeight: 1.7, margin: "10px 0 12px" }}
                  >
                    pre-commit 负责 diff budget 与密钥扫描；pre-push
                    只允许工作台的受控推送，对 Claude、Cursor、CodeBuddy 和终端一致生效。Claude
                    的 PreToolUse 只作用于 Claude。
                  </p>
                  <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                    <button
                      className="btn sm"
                      onClick={installClaude}
                      disabled={hooksBusy || !claude?.installed}
                    >
                      <ShieldCheck size={12} />{" "}
                      {hooksBusy ? "安装中…" : "安装 / 检查 Claude 守卫"}
                    </button>
                    <button
                      className="btn sm"
                      onClick={installAllGuards}
                      disabled={installingAll}
                    >
                      <ShieldCheck size={12} />{" "}
                      {installingAll ? "安装中…" : "为所有 Git 项目安装双钩子"}
                    </button>
                  </div>
                </div>
              </section>

              <section className="panel">
                <div className="panel-head">
                  <div className="panel-title">
                    <Lock size={14} /> OS ACL（可选加固）
                  </div>
                  <span className={`chip ${acl?.protected ? "ok" : "muted"}`}>
                    {acl?.protected ? "仅关闭继承" : "继承父目录权限"}
                  </span>
                </div>
                <div className="panel-body">
                  <p className="muted small" style={{ lineHeight: 1.7 }}>
                    只关闭父目录权限继承，不加密文件，也不承诺阻止同一台电脑的其他账号。
                    <HelpTip text="底层使用 icacls 的 /inheritance:d；不会移除 Users、Authenticated Users 等已有主体。它只是整理权限继承，不是安全边界。" />
                  </p>
                  <p
                    className="mono small muted"
                    style={{ lineHeight: 1.6, wordBreak: "break-all", marginTop: 6 }}
                  >
                    {acl?.detail}
                  </p>
                  <div className="row" style={{ gap: 8, marginTop: 12, flexWrap: "wrap" }}>
                    <button className="btn" onClick={hardenAcl} disabled={aclBusy}>
                      <Lock size={12} /> {aclBusy ? "处理中…" : "加固数据目录 ACL"}
                    </button>
                    <button className="btn ghost" onClick={relaxAcl} disabled={aclBusy}>
                      <Unlock size={12} /> 解除加固
                    </button>
                  </div>
                </div>
              </section>
            </div>
          )}

          {activeEntry.id === "data" && (
            <div className="settings-stack">
              <section className="panel">
                <div className="panel-head">
                  <div className="panel-title">
                    <BookOpen size={14} /> 本地账本
                  </div>
                  <button
                    className="btn ghost sm"
                    onClick={() =>
                      api.openPath(
                        snapshot.ledgerPath.replace(/[\\/][^\\/]+$/, ""),
                      )
                    }
                  >
                    <FolderOpen size={12} /> 打开目录
                  </button>
                </div>
                <div className="panel-body" style={{ paddingTop: 10 }}>
                  <div className="kv-row">
                    <span className="k">账本文件</span>
                    <span className="v" title={snapshot.ledgerPath}>
                      {shortPath(snapshot.ledgerPath, 64)}
                    </span>
                  </div>
                  <div className="kv-row">
                    <span className="k">项目指令 Inbox</span>
                    <span className="v">~/.agent-ledger/inbox/</span>
                  </div>
                  <div className="kv-row">
                    <span className="k">注入备份</span>
                    <span className="v">~/.agent-ledger/injected/backups</span>
                  </div>
                  <div className="kv-row">
                    <span className="k">提交阈值</span>
                    <span className="v">
                      自动放行 ≤ {snapshot.config.autoAllowMaxLines} 行 / ≤{" "}
                      {snapshot.config.autoAllowMaxFiles} 文件 · 强制拆分 &gt;{" "}
                      {snapshot.config.splitAboveLines} 行 / &gt;{" "}
                      {snapshot.config.splitAboveFiles} 文件
                    </span>
                  </div>
                  <p
                    className="muted small"
                    style={{ lineHeight: 1.7, margin: "10px 0 0" }}
                  >
                    账本只追加不覆盖；阈值在「审批与自动化」中修改，提交前仍会执行密钥扫描。
                  </p>
                </div>
              </section>

              <section className="panel">
                <div className="panel-head">
                  <div className="panel-title">
                    <HardDrive size={14} /> 备份与存储
                  </div>
                  <span className="chip muted">
                    备份 {info?.backupCount ?? 0} 个 · {fmtSize(info?.backupSize ?? 0)}
                  </span>
                </div>
                <div className="panel-body">
                  <div className="kv-row">
                    <span className="k">本地数据</span>
                    <span className="v">
                      {fmtSize(info?.dataSize ?? 0)} · {shortPath(info?.dataDir ?? "", 44)}
                    </span>
                  </div>
                  <div className="kv-row">
                    <span className="k">注入备份</span>
                    <span className="v">
                      {info?.backupCount ?? 0} 个 · {fmtSize(info?.backupSize ?? 0)}
                    </span>
                  </div>
                  <p
                    className="muted small"
                    style={{ lineHeight: 1.7, marginTop: 10 }}
                  >
                    契约备份按「每文件最近 N 份」保留，可随时手动清理。清理开发缓存会处理源码目录的
                    Debug/Release 编译缓存、Vite 缓存和 dist；不会删除账本正文或项目文件。
                  </p>
                  <div
                    className="row"
                    style={{ gap: 8, marginTop: 12, flexWrap: "wrap" }}
                  >
                    <button
                      className="btn"
                      onClick={() => api.openPath(info?.dataDir ?? "")}
                    >
                      <FolderOpen size={12} /> 打开数据目录
                    </button>
                    <button
                      className="btn"
                      onClick={cleanupDev}
                      disabled={cleanupBusy}
                    >
                      <Sparkles size={12} />{" "}
                      {cleanupBusy ? "清理中…" : "清理开发缓存"}
                    </button>
                    <button
                      className="btn danger"
                      onClick={cleanup}
                      disabled={cleanupBusy}
                    >
                      <Trash2 size={12} />{" "}
                      {cleanupBusy ? "清理中…" : "按配置清理旧备份"}
                    </button>
                  </div>
                </div>
              </section>
            </div>
          )}

          {activeEntry.id === "general" && (
            <div className="settings-stack">
              <section className="panel">
                <div className="panel-head">
                  <div className="panel-title">
                    <MonitorUp size={14} /> 外观主题
                  </div>
                  <span className="chip muted">立即生效</span>
                </div>
                <div className="panel-body">
                  <div
                    className="row"
                    style={{ justifyContent: "space-between", alignItems: "center", gap: 12 }}
                  >
                    <div className="section-sub" style={{ margin: 0 }}>
                      明暗模式
                    </div>
                    <div className="mode-toggle">
                      <button
                        type="button"
                        className={appearance.mode === "dark" ? "active" : ""}
                        onClick={() => chooseAppearance({ mode: "dark" })}
                        aria-pressed={appearance.mode === "dark"}
                      >
                        <Moon size={12} /> 深色
                      </button>
                      <button
                        type="button"
                        className={appearance.mode === "light" ? "active" : ""}
                        onClick={() => chooseAppearance({ mode: "light" })}
                        aria-pressed={appearance.mode === "light"}
                      >
                        <Sun size={12} /> 浅色
                      </button>
                    </div>
                  </div>

                  <div className="section-sub" style={{ marginTop: 18 }}>
                    配色
                  </div>
                  <div className="swatch-grid">
                    {COLOR_FAMILIES.map((family) => {
                      const { dark, light } = swatchColors(family);
                      const active = appearance.color === family.id;
                      return (
                        <button
                          key={family.id}
                          type="button"
                          className={`swatch${active ? " active" : ""}`}
                          style={{
                            background: `linear-gradient(135deg, ${dark} 0 50%, ${light} 50% 100%)`,
                          }}
                          title={`${family.name} · 深色 / 浅色`}
                          aria-label={family.name}
                          aria-pressed={active}
                          onClick={() => chooseAppearance({ color: family.id })}
                        />
                      );
                    })}
                    <label
                      className={`swatch custom${appearance.color === "custom" ? " active" : ""}`}
                      title="自定义颜色"
                    >
                      <Pipette size={15} />
                      <input
                        type="color"
                        value={appearance.custom}
                        aria-label="自定义颜色"
                        onChange={(event) =>
                          chooseAppearance({ color: "custom", custom: event.target.value })
                        }
                      />
                    </label>
                  </div>

                  <div className="section-sub" style={{ marginTop: 18 }}>
                    字体
                  </div>
                  <div className="font-chips">
                    {FONT_OPTIONS.map((option) => (
                      <button
                        key={option.id}
                        type="button"
                        className={`font-chip${appearance.font === option.id ? " active" : ""}`}
                        style={{ fontFamily: fontStackFor({ ...appearance, font: option.id }) }}
                        onClick={() => chooseAppearance({ font: option.id })}
                        aria-pressed={appearance.font === option.id}
                        title={option.desc}
                      >
                        {option.name}
                      </button>
                    ))}
                  </div>

                  <p className="appearance-note">
                    15 套色系 + 自定义强调色，深色与浅色可自由组合；「跟随主题」会按色系自动配对
                    Avenir 或 Charter。电脑端字号固定为标准，Windows 标题栏只跟随深色 / 浅色。
                  </p>
                </div>
              </section>

              <section className="panel">
                <div className="panel-head">
                  <div className="panel-title">
                    <SlidersHorizontal size={14} /> 启动行为
                  </div>
                  <button
                    className="btn primary sm"
                    onClick={saveConfig}
                    disabled={saving}
                  >
                    <Save size={12} /> {saving ? "保存中…" : "保存参数"}
                  </button>
                </div>
                <div className="panel-body">
                  <div className="switch-row">
                    <div>
                      <strong style={{ fontSize: 12.5 }}>开机自动启动 Log Trace</strong>
                      <p className="muted small" style={{ marginTop: 2 }}>
                        写入当前用户的 Windows 启动项（不需要管理员权限）；关闭后立即移除。
                      </p>
                    </div>
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={autostart}
                        disabled={autostartBusy}
                        onChange={toggleAutostart}
                      />
                      启用
                    </label>
                  </div>
                  <div className="divider" />
                  <div className="switch-row">
                    <div>
                      <strong style={{ fontSize: 12.5 }}>
                        启动时自动登记人设 Agent 的最近项目
                      </strong>
                      <p className="muted small" style={{ marginTop: 2 }}>
                        默认关闭。关闭时启动只同步已登记项目，不会在第三方仓库里新建登记或写契约。
                        <HelpTip text="例子：Codex 最近在 D:\demo 工作过。开启后，下次启动会把 D:\demo 自动登记成项目并注入契约；关闭时只有你手动把 Codex 拖进人设池，才会登记它最近的目录。豆包/Codex 的聊天导出目录也会因此被当成项目，所以默认关闭。" />
                      </p>
                    </div>
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={draft.autoRegisterSessionProjects}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            autoRegisterSessionProjects: e.target.checked,
                          })
                        }
                      />
                      启用
                    </label>
                  </div>
                  <div className="divider" />
                  <div className="switch-row">
                    <div>
                      <strong style={{ fontSize: 12.5 }}>通知提示音</strong>
                      <p className="muted small" style={{ marginTop: 2 }}>
                        收到对话结束、待办完成等提醒时播放提示音。关闭后仍然显示弹窗与系统通知。
                      </p>
                    </div>
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={draft.notificationSound}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            notificationSound: e.target.checked,
                          })
                        }
                      />
                      启用
                    </label>
                  </div>
                  <div className="divider" />
                  <div className="switch-row">
                    <div>
                      <strong style={{ fontSize: 12.5 }}>语音朗读（TTS）</strong>
                      <p className="muted small" style={{ marginTop: 2 }}>
                        AI 助手与 Agent 对话的回复用语音合成朗读出来。默认关闭，随时可在这里开关。
                      </p>
                    </div>
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={draft.ttsEnabled}
                        onChange={(e) =>
                          setDraft({ ...draft, ttsEnabled: e.target.checked })
                        }
                      />
                      启用
                    </label>
                  </div>
                  {draft.ttsEnabled && (
                    <div className="field" style={{ marginTop: 10, marginBottom: 0 }}>
                      <label>
                        朗读语速{" "}
                        <span className="muted">{draft.ttsRate.toFixed(2)}×</span>
                      </label>
                      <input
                        type="range"
                        min={0.5}
                        max={2}
                        step={0.05}
                        value={draft.ttsRate}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            ttsRate: Number(e.target.value),
                          })
                        }
                        style={{ width: 220 }}
                      />
                    </div>
                  )}
                </div>
              </section>

              </div>
          )}

          {activeEntry.id === "about" && (
            <div className="settings-stack">
              <section className="panel">
                <div className="panel-head">
                  <div className="panel-title">
                    <Info size={14} /> 版本与更新
                  </div>
                  <span className="chip accent">v{info?.version ?? "0.1.0"}</span>
                </div>
                <div className="panel-body" style={{ paddingTop: 6 }}>
                  <div className="kv-row">
                    <span className="k">应用版本</span>
                    <span className="v">{info?.version ?? "读取中…"}</span>
                  </div>
                  <div className="kv-row">
                    <span className="k">运行时</span>
                    <span className="v">
                      Tauri {info?.tauriVersion ?? "2"} · 系统 WebView2
                    </span>
                  </div>
                  <div className="kv-row">
                    <span className="k">已检测 Agent</span>
                    <span className="v">
                      {info?.agentCount ?? snapshot.stats.installedAgents} 个
                    </span>
                  </div>
                  <div className="row" style={{ marginTop: 12, flexWrap: "wrap" }}>
                    <button
                      className="btn sm"
                      onClick={runAppUpdateCheck}
                      disabled={opsBusy === "update"}
                    >
                      <RefreshCw
                        size={12}
                        className={opsBusy === "update" ? "spin" : ""}
                      />{" "}
                      检查应用更新
                    </button>
                    <button
                      className="btn sm"
                      onClick={checkUpdate}
                      disabled={ghBusy === "update"}
                    >
                      <Cloud size={12} /> 检查账本仓库版本
                    </button>
                  </div>
                  {appUpdate && (
                    <div className="row" style={{ marginTop: 8, flexWrap: "wrap" }}>
                      <span className="muted small">
                        {appUpdate.hasUpdate
                          ? `新版本 ${appUpdate.latest}（当前 ${appUpdate.current}）`
                          : `已是最新 ${appUpdate.current}`}
                      </span>
                      {appUpdate.hasUpdate && appUpdate.assetUrl && appUpdate.sha256 && (
                        <button
                          className="btn sm primary"
                          onClick={installUpdate}
                          disabled={opsBusy === "install"}
                        >
                          <Download size={12} />{" "}
                          {opsBusy === "install"
                            ? "正在下载并安装…"
                            : `下载并安装 ${appUpdate.latest}`}
                        </button>
                      )}
                      {appUpdate.url && (
                        <button
                          className="btn sm"
                          onClick={() => api.openUrl(appUpdate.url)}
                        >
                          打开发布页
                        </button>
                      )}
                    </div>
                  )}
                  <div className="row" style={{ marginTop: 8 }}>
                    <span className="muted small">
                      当前版本 {info?.version ?? "—"}
                    </span>
                    <HelpTip text="「检查应用更新」优先读取官网服务器的最新清单（国内免梯子），读不到时回退 GitHub Release；发现新版本后可直接下载并静默安装，安装包会先做 SHA-256 校验。" />
                  </div>
                  <div className="row" style={{ marginTop: 12, flexWrap: "wrap" }}>
                    <button
                      className="btn sm"
                      onClick={exportDiagnostics}
                      disabled={opsBusy === "diag"}
                    >
                      <Save size={12} /> 导出诊断包
                    </button>
                    <button className="btn sm" onClick={openLogsDir}>
                      <FolderOpen size={12} /> 打开日志目录
                    </button>
                    <button
                      className="btn sm"
                      onClick={() =>
                        api.openUrl("https://github.com/lertone/logtrace/issues/new/choose")
                      }
                    >
                      <Info size={12} /> 反馈问题
                    </button>
                  </div>
                  <p
                    className="muted small"
                    style={{ lineHeight: 1.7, marginTop: 12 }}
                  >
                    崩溃与前端错误只写入本机 ~/.agent-ledger/logs，不会自动上传；诊断包会把用户目录替换为 ~、替换常见 Token 模式，但日志上下文仍可能包含项目名，公开前请自行检查再附到 Issue。
                  </p>
                </div>
              </section>
            </div>
          )}
        </>
        )}
      </div>

      {contractFor && (
        <ContractModal projectName={contractFor} onClose={() => setContractFor(null)} />
      )}
    </div>
  );
}
