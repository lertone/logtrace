import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  ArrowUp,
  Brain,
  ChevronDown,
  Copy,
  FolderOpen,
  Loader2,
  Lock,
  LogIn,
  Paperclip,
  Pencil,
  RotateCcw,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Square,
  Users,
  X,
} from "lucide-react";
import { open } from "@tauri-apps/plugin-dialog";
import type {
  AgentSession,
  ChatMessage,
  ChatPermissionRequest,
  ChatRunView,
  ModelOption,
  SessionChatEvent,
  SessionModelInfo,
  SessionOptionInfo,
} from "../lib/types";
import { api, errText } from "../lib/api";
import { copyText } from "../lib/format";
import { markProjectChatted } from "../lib/recent-projects";
import { extractArtifacts, fileBaseName } from "../lib/artifacts";
import { CHAT_AGENT_IDS } from "../lib/chatAgents";
import { AgentIcon } from "./AgentIcon";
import { useAttachmentIntake } from "./Attachments";
import { Markdown } from "./Markdown";
import { setChatWaiting } from "../lib/chat-status";
import { speakIfEnabled, stopSpeaking } from "../lib/speech";

/** 未发送的输入与附件草稿：按会话保存在本机，切换标签 / 关闭工作台后恢复。 */
const DRAFT_KEY = "chat-drafts.v1";

interface ChatDraft {
  text: string;
  attachments: string[];
  at: number;
}

function readDraftMap(): Record<string, ChatDraft> {
  try {
    const raw = JSON.parse(localStorage.getItem(DRAFT_KEY) || "{}");
    return raw && typeof raw === "object" ? (raw as Record<string, ChatDraft>) : {};
  } catch {
    return {};
  }
}

function readDraft(agentId: string, sessionId: string): ChatDraft | null {
  const key = `${agentId}:${sessionId}`;
  const draft = readDraftMap()[key];
  if (!draft) return null;
  return {
    text: typeof draft.text === "string" ? draft.text : "",
    attachments: Array.isArray(draft.attachments)
      ? draft.attachments.filter((item) => typeof item === "string")
      : [],
    at: Number(draft.at) || 0,
  };
}

function writeDraft(
  agentId: string,
  sessionId: string,
  text: string,
  attachments: string[],
) {
  if (!agentId || !sessionId) return;
  try {
    const map = readDraftMap();
    const key = `${agentId}:${sessionId}`;
    if (!text.trim() && attachments.length === 0) {
      if (!(key in map)) return;
      delete map[key];
    } else {
      map[key] = { text, attachments, at: Date.now() };
    }
    const entries = Object.entries(map)
      .sort((a, b) => (b[1].at || 0) - (a[1].at || 0))
      .slice(0, 120);
    localStorage.setItem(DRAFT_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // localStorage 满了只影响下次恢复草稿，不影响正常发送。
  }
}

const EMPTY_REPLY_HINT =
  "这次 Agent 没有返回任何内容。常见原因：CLI 首次运行需要登录或选择模型、项目目录里没有可读上下文、或者这条消息被上游安全策略拦下。可以换个 Agent 重发，或先在该 CLI 里手动跑一次完成登录。";

/** token 数只做展示，不做任何价格换算。 */
function formatTokens(count: number): string {
  if (count < 1000) return String(count);
  if (count < 1_000_000) return `${(count / 1000).toFixed(1)}k`;
  return `${(count / 1_000_000).toFixed(2)}M`;
}

/** 把模型/API 的英文报错翻译成中文，至少告诉用户怎么处理。 */
function friendlyChatError(raw: string): string {
  if (/Exceeded limit on max bytes to request body|BadRequest\.TooLarge|16777216/i.test(raw)) {
    return "这条会话的上下文太大了（历史消息、图片或工具输出累计超过模型 16MB 的请求体上限），模型服务拒绝了本次请求。请新建对话或切换模型后重试。";
  }
  if (/insufficient balance|余额不足|\(1008\)/i.test(raw)) {
    return `账号余额不足，CLI 拒绝了本次请求：${raw}\n请充值或在该 CLI 里切换模型供应商。`;
  }
  if (/Authentication required|auth_required|not logged in|未登录|请先登录|Unauthorized|401/i.test(raw)) {
    return `这个 CLI 尚未登录或登录已过期：${raw}\n点下面的「打开登录终端」，按提示完成后重新发送即可。`;
  }
  if (/没有找到 .* 命令|请先确认它已安装/.test(raw)) {
    return `${raw}\n请回到工作台「发现 CLI」安装对应 CLI，或确认它已加入系统 PATH。`;
  }
  if (/ACP 握手超时|超时/.test(raw) && /登录|auth|ACP/i.test(raw)) {
    return `${raw}\n通常是 CLI 等待登录、模型配置或网络超时，请先确认 CLI 已登录并能在终端正常启动。`;
  }
  return raw;
}

/** 会话历史本地缓存：先渲染上次看到的内容，再去磁盘拉最新，打开不再空屏。 */
const HISTORY_CACHE_PREFIX = "chat-history.v1";
/** 只留最近这些条、每条截断，避免把 localStorage 撑爆。 */
const HISTORY_CACHE_MAX = 60;
const HISTORY_CACHE_TEXT = 4000;

function historyCacheKey(agentId: string, sessionId: string): string {
  return `${HISTORY_CACHE_PREFIX}:${agentId}:${sessionId}`;
}

function readHistoryCache(agentId: string, sessionId: string): ChatMessage[] | null {
  if (!sessionId || sessionId.startsWith("draft-")) return null;
  try {
    const raw = localStorage.getItem(historyCacheKey(agentId, sessionId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ChatMessage[];
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function writeHistoryCache(agentId: string, sessionId: string, messages: ChatMessage[]) {
  if (!sessionId || sessionId.startsWith("draft-") || messages.length === 0) return;
  try {
    const trimmed = messages.slice(-HISTORY_CACHE_MAX).map((message) => ({
      ...message,
      text: message.text.slice(0, HISTORY_CACHE_TEXT),
    }));
    localStorage.setItem(historyCacheKey(agentId, sessionId), JSON.stringify(trimmed));
  } catch {
    // 容量满了就放弃缓存，不影响正常使用。
  }
}

function prettyTitle(title: string): string {
  const match = /^New session - (\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})/.exec(title);
  if (!match) return title;
  return `新会话 · ${match[1].slice(5)} ${match[2]}:${match[3]}`;
}

const MODEL_LABEL_KEY = "chat-model-labels.v1";

/** 记住每个会话上次选中的模型显示名，下次打开时先显示它，点开再刷新。 */
function readModelLabels(): Record<string, string> {
  try {
    const raw = JSON.parse(localStorage.getItem(MODEL_LABEL_KEY) || "{}");
    return raw && typeof raw === "object" ? (raw as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function rememberModelLabel(key: string, label: string) {
  if (!label) return;
  try {
    const map = readModelLabels();
    map[key] = label;
    const entries = Object.entries(map).slice(-80);
    localStorage.setItem(MODEL_LABEL_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // localStorage 不可用时忽略，只影响下次打开时的初始显示。
  }
}

/** 思考强度/子 Agent 等选项的显示缓存：刷新或重开工作台先显示上次选择，不启动 CLI。 */
const SESSION_CONTROLS_KEY = "chat-session-controls.v1";

interface CachedControlMeta {
  label: string;
  kind: string;
  text: string;
  value?: string;
}

type SessionControlsCache = Record<string, Record<string, CachedControlMeta>>;

function readSessionControlsCache(): SessionControlsCache {
  try {
    const raw = JSON.parse(localStorage.getItem(SESSION_CONTROLS_KEY) || "{}");
    return raw && typeof raw === "object" ? (raw as SessionControlsCache) : {};
  } catch {
    return {};
  }
}

function writeSessionControlsCache(cache: SessionControlsCache) {
  try {
    const keys = Object.keys(cache);
    const trimmed =
      keys.length > 120
        ? Object.fromEntries(keys.slice(-120).map((key) => [key, cache[key]]))
        : cache;
    localStorage.setItem(SESSION_CONTROLS_KEY, JSON.stringify(trimmed));
  } catch {
    // 容量不足时只影响下次打开的初始显示。
  }
}

export function readCachedSessionControls(key: string): Record<string, CachedControlMeta> {
  if (!key) return {};
  return readSessionControlsCache()[key] ?? {};
}

function rememberSessionControls(key: string, options: SessionOptionInfo[]) {
  if (!key || options.length === 0) return;
  const cache = readSessionControlsCache();
  const next: Record<string, CachedControlMeta> = {};
  for (const option of options) {
    if (!option?.id) continue;
    next[option.id] = {
      label: option.label || option.id,
      kind: option.kind || "select",
      text: option.current || "默认",
      value: option.selected,
    };
  }
  if (Object.keys(next).length === 0) return;
  delete cache[key];
  cache[key] = next;
  writeSessionControlsCache(cache);
}

/** 草稿会话拿到真实 id 后，把草稿阶段的选项显示缓存复制到真实会话键下。 */
export function migrateDraftSessionControls(agentId: string, realSessionId: string) {
  const real = realSessionId.trim();
  if (!agentId || !real) return;
  const cache = readSessionControlsCache();
  const draftKey = `${agentId}:`;
  const draft = cache[draftKey];
  if (!draft) return;
  cache[`${agentId}:${real}`] = { ...draft, ...(cache[`${agentId}:${real}`] ?? {}) };
  writeSessionControlsCache(cache);
}

/** 模型 id 与显示名实质不同才额外展示 id（例如 Claude 的别名）。 */
function showModelValue(option: ModelOption): boolean {
  const normalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");
  return normalize(option.value) !== normalize(option.label);
}

/** 比较落盘消息与流式正文时忽略空白差异。 */
function compactText(text: string): string {
  return text.replace(/\s+/g, "");
}

/** 把日志里的 ISO 时间格式化成 HH:mm（跨天带月日）；解析失败返回空串。 */
function messageTime(at?: string): string {
  if (!at) return "";
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  if (sameDay) return `${hh}:${mm}`;
  return `${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")} ${hh}:${mm}`;
}

/**
 * 一条历史消息。单独 memo：流式输出每几百毫秒刷新一次，
 * 避免每次都重新提取产物、重建整段 Markdown 把界面拖慢。
 */
const ChatHistoryRow = memo(function ChatHistoryRow({
  message,
  agentId,
  agent,
  cwd,
  notify,
  onEdit,
  onResend,
  onRetry,
  canRetry = false,
}: {
  message: ChatMessage;
  agentId: string;
  agent: string;
  cwd: string;
  notify: (kind: "ok" | "error" | "info", message: string) => void;
  /** 用户消息：把正文放回输入框继续改。 */
  onEdit?: (text: string) => void;
  /** 用户消息：用同样内容再发一次。 */
  onResend?: (text: string) => void;
  /** Agent 消息：让 Agent 重新回答上一轮。 */
  onRetry?: () => void;
  canRetry?: boolean;
}) {
  const artifacts =
    message.role === "assistant" ? extractArtifacts(message.text, cwd) : [];
  const isUser = message.role === "user";
  const time = messageTime(message.at);
  return (
    <div className={`chat-msg ${isUser ? "is-user" : "is-agent"}`}>
      <div className="chat-msg-role">
        {isUser ? null : (
          <span className="chat-msg-who is-agent">
            <AgentIcon id={agentId} name={agent} size={20} />
            <span>{agent}</span>
          </span>
        )}
        <span className="chat-msg-meta">
          {time ? <time className="chat-msg-time">{time}</time> : null}
          {isUser && onEdit ? (
            <button
              className="chat-copy"
              title="撤回并编辑：把这条消息放回输入框修改"
              onClick={() => onEdit(message.text)}
            >
              <Pencil size={11} />
            </button>
          ) : null}
          {isUser && onResend ? (
            <button
              className="chat-copy"
              title="用同样内容重新发送"
              onClick={() => onResend(message.text)}
            >
              <RotateCcw size={11} />
            </button>
          ) : null}
          {!isUser && canRetry && onRetry ? (
            <button
              className="chat-copy chat-retry"
              title="让 Agent 重新回答上一轮"
              onClick={onRetry}
            >
              <RotateCcw size={11} />
              <span>重试</span>
            </button>
          ) : null}
          <button
            className="chat-copy"
            title="复制这条消息"
            onClick={() => {
              void copyText(message.text).then((ok) =>
                notify(ok ? "ok" : "error", ok ? "已复制" : "复制失败，请重试"),
              );
            }}
          >
            <Copy size={11} />
          </button>
        </span>
      </div>
      <div className="chat-msg-text">
        <Markdown text={message.text} />
      </div>
      {artifacts.length > 0 ? (
        <div className="chat-artifacts">
          {artifacts.map((path) => (
            <button
              key={path}
              className="chat-artifact"
              title={`点击直接打开 ${fileBaseName(path)}；右键复制路径`}
              onClick={() =>
                void api
                  .openFile(path)
                  .then(() => notify("ok", `已打开 ${fileBaseName(path)}`))
                  .catch((e) => notify("error", errText(e)))
              }
              onContextMenu={(event) => {
                event.preventDefault();
                void copyText(path).then((ok) =>
                  notify(
                    ok ? "ok" : "error",
                    ok ? `已复制路径：${fileBaseName(path)}` : "复制失败，请重试",
                  ),
                );
              }}
            >
              <FolderOpen size={11} />
              {fileBaseName(path)}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
});

export function SessionChat({
  session,
  displayTitle,
  onClose,
  onDone,
  notify,
  inline = false,
  terminal = false,
  runs,
  chatRevision,
}: {
  session: AgentSession;
  /** 跨端同步的会话别名；不传时显示原始标题。 */
  displayTitle?: string;
  onClose: () => void;
  /** 一轮回复结束，把真实会话 id 交回给工作台刷新任务栏。 */
  onDone?: (sessionId: string, agentId?: string) => void;
  notify: (kind: "ok" | "error" | "info", message: string) => void;
  /** 嵌在工作台里时不再使用抽屉遮罩，直接铺满右侧。 */
  inline?: boolean;
  /** 终端皮肤：近黑背景、等宽字体、提示符式输入和欢迎块，用在多标签工作台里。 */
  terminal?: boolean;
  /** 正在进行的对话（含手机端发起的），用于同步「思考中」。 */
  runs?: ChatRunView[];
  /** 对话事件版本号：变化说明另一端产生了新回复，用于兜底重读历史。 */
  chatRevision?: number;
}) {
  const [history, setHistory] = useState<ChatMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [input, setInput] = useState("");
  const [attachments, setAttachments] = useState<string[]>([]);
  const [runId, setRunId] = useState<string | null>(null);
  // 从点发送到后端返回 runId 之间的空窗，也要立刻给出「正在启动」反馈。
  const [pending, setPending] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [streamText, setStreamText] = useState("");
  const [tools, setTools] = useState<{ label: string; result?: string }[]>([]);
  const [toolsOpen, setToolsOpen] = useState(false);
  const restoringDraftRef = useRef(false);
  const [error, setError] = useState("");
  // Agent 请求的工具审批：不用窗口确认（会挡住正文），直接显示在消息流末尾。
  const [permission, setPermission] = useState<ChatPermissionRequest | null>(null);
  const [permissionBusy, setPermissionBusy] = useState("");
  const [questionPicked, setQuestionPicked] = useState<Record<string, string[]>>({});
  const [questionOther, setQuestionOther] = useState("");
  const [readOnly, setReadOnly] = useState(false);
  const [modelInfo, setModelInfo] = useState<SessionModelInfo | null>(null);
  const [modelOpen, setModelOpen] = useState(false);
  const [modelLoading, setModelLoading] = useState(false);
  const [modelError, setModelError] = useState("");
  const [modelQuery, setModelQuery] = useState("");
  const [modelSaving, setModelSaving] = useState("");
  const [modelLabel, setModelLabel] = useState("");
  const [controls, setControls] = useState<Record<string, CachedControlMeta>>({});
  const [optionOpen, setOptionOpen] = useState<string | null>(null);
  const [optionQuery, setOptionQuery] = useState("");
  const [optionSaving, setOptionSaving] = useState("");
  const modelKeyRef = useRef("");
  const [usage, setUsage] = useState({ input: 0, output: 0, cost: 0 });
  // 会话已有的累计 token（来自扫描），加上本窗口里新跑的增量。
  const [baseTokens, setBaseTokens] = useState(session.tokens ?? 0);
  const [rate, setRate] = useState(0);
  // 新建会话的草稿 id 只是界面占位，发给 CLI 时必须为空，由 CLI 生成真 id。
  const [sessionId, setSessionId] = useState(
    session.id.startsWith("draft-") ? "" : session.id,
  );
  const bodyRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  // 是否跟随到底部：用户手动往上翻时暂停跟随，滚回底部附近自动恢复。
  const pinnedRef = useRef(true);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const runRef = useRef<string | null>(null);
  const awaitingRef = useRef(false);
  const sessionKeyRef = useRef("");
  const agentIdRef = useRef(session.agentId);
  const streamRef = useRef("");
  // 本轮是否已经报过错：结束时如果一句话都没有，也能区分「失败」和「空回复」。
  const errorRef = useRef("");
  // 流式输出尾随节流 + rAF 合并：最多约 20 次/秒刷新 Markdown，
  // 避免 CLI 每秒几十个 delta 让长会话连续掉帧。
  const flushTimerRef = useRef<number | null>(null);
  const flushRafRef = useRef<number | null>(null);
  const cancelScheduledStream = () => {
    if (flushTimerRef.current !== null) {
      window.clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
    if (flushRafRef.current !== null) {
      cancelAnimationFrame(flushRafRef.current);
      flushRafRef.current = null;
    }
  };
  const scheduleStream = () => {
    if (flushTimerRef.current !== null || flushRafRef.current !== null) return;
    flushTimerRef.current = window.setTimeout(() => {
      flushTimerRef.current = null;
      flushRafRef.current = requestAnimationFrame(() => {
        flushRafRef.current = null;
        setStreamText(streamRef.current);
      });
    }, 48);
  };
  // 历史窗口化：默认只挂最近 80 条，向上每次多展开 120 条。
  const [visibleCount, setVisibleCount] = useState(80);
  const historyAnchorRef = useRef<{ height: number; top: number } | null>(null);
  const roRafRef = useRef<number | null>(null);
  const startedRef = useRef(0);
  // 另一端起跑的回复：按 runId 轮询完整事件流，不再只依赖快照里的 200 字预览。
  const remotePollRef = useRef<{ runId: string; cancel: () => void } | null>(null);
  const lastRemoteTextRef = useRef("");
  // 已经收尾的远端 run：快照还没刷新掉的这一小段时间里不再显示「思考中」。
  const finishedRemoteRef = useRef("");
  // 回读会话文件的令牌：切换会话后旧的回读结果直接作废。
  const reloadKeyRef = useRef(0);
  const revisionRef = useRef<number | undefined>(chatRevision);
  // 刚完成本地/远端回复的短窗口内，不让版本号兜底再覆盖本地结果。
  const skipRevisionReloadRef = useRef(0);

  /**
   * 回复结束后重读 Agent 自己的会话文件（唯一真相），给 CLI 落盘留出余量：
   * 没读到本轮正文时按 0 / 300 / 900 / 2000ms 重试，手机和电脑最终显示同一份历史。
   */
  const reloadCanonical = (
    key: string,
    agentId: string,
    sid: string,
    source: string,
    expected?: string,
  ) => {
    if (!source) return;
    const token = ++reloadKeyRef.current;
    const delays = [120, 500, 1200, 2400];
    const target = compactText(expected ?? "").slice(-160);
    const attempt = (index: number) => {
      if (reloadKeyRef.current !== token) return;
      if (sessionKeyRef.current !== key) return;
      const fire = () => {
        if (reloadKeyRef.current !== token || sessionKeyRef.current !== key) return;
        void api
          .getSessionMessages(agentId, sid, source, 400)
          .then((list) => {
            if (reloadKeyRef.current !== token || sessionKeyRef.current !== key) return;
            // CLI 落盘读取偶尔会短暂返回空列表：不要拿空结果抹掉已经显示的历史。
            if (list.length > 0) {
              setHistory(list);
              writeHistoryCache(agentId, sid, list);
            }
            if (!target) return;
            const merged = compactText(
              list
                .filter((item) => item.role === "assistant")
                .map((item) => item.text)
                .join("\n"),
            );
            if (merged.includes(target)) return;
            if (index + 1 < delays.length) attempt(index + 1);
          })
          .catch(() => {
            if (index + 1 < delays.length) attempt(index + 1);
          });
      };
      const delay = delays[index] ?? 0;
      if (delay <= 0) fire();
      else window.setTimeout(fire, delay);
    };
    attempt(0);
  };
  // Ctrl+滚轮缩放会话正文；每个窗口独立记忆。
  const [fontScale, setFontScale] = useState(() => {
    const saved = Number(localStorage.getItem("chat-font-scale.v1"));
    return saved >= 0.8 && saved <= 1.8 ? saved : 1;
  });
  // 事件监听只注册一次，用 ref 拿到最新的结束回调。
  const onDoneRef = useRef(onDone);
  useEffect(() => {
    onDoneRef.current = onDone;
  }, [onDone]);

  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      setFontScale((prev) => {
        const next = Math.min(
          1.8,
          Math.max(0.8, Number((prev + (event.deltaY < 0 ? 0.08 : -0.08)).toFixed(2))),
        );
        localStorage.setItem("chat-font-scale.v1", String(next));
        return next;
      });
    };
    // React 的 onWheel 是被动监听，必须用原生监听才能阻止页面缩放。
    body.addEventListener("wheel", onWheel, { passive: false });
    return () => body.removeEventListener("wheel", onWheel);
  }, []);

  const supported = CHAT_AGENT_IDS.has(session.agentId);

  // 报错里出现登录/鉴权字样时给出可点击的登录入口，不必再让用户自己找命令。
  const needsLogin =
    Boolean(error) && /登录|auth|Authentication|Unauthorized|401|余额/i.test(error);
  const openLogin = async () => {
    try {
      const command = await api.loginCliAgent(session.agentId);
      notify("info", `已在终端执行 ${command}，完成后重新发送即可`);
    } catch (e) {
      notify("error", errText(e));
    }
  };

  useEffect(() => {
    let alive = true;
    // 切换会话（尤其不同项目/不同 Agent）时先清空历史与流式状态，避免上一个会话的
    // 消息或回复状态残留到当前会话；原会话仍在后台跑时由 runs 快照重新显示「回复中」。
    sessionKeyRef.current = `${session.agentId}:${session.id}`;
    agentIdRef.current = session.agentId;
    reloadKeyRef.current += 1;
    remotePollRef.current?.cancel();
    remotePollRef.current = null;
    lastRemoteTextRef.current = "";
    finishedRemoteRef.current = "";
    runRef.current = null;
    awaitingRef.current = false;
    streamRef.current = "";
    errorRef.current = "";
    const cachedHistory = readHistoryCache(session.agentId, session.id) ?? [];
    setHistory(cachedHistory);
    setLoading(true);
    // 恢复该会话上次没发出去的输入与附件；草稿为空时保持空输入框。
    const draft = readDraft(session.agentId, session.id);
    restoringDraftRef.current = true;
    setInput(draft?.text ?? "");
    setAttachments(draft?.attachments ?? []);
    window.setTimeout(() => {
      restoringDraftRef.current = false;
    }, 0);
    setRunId(null);
    setPending(false);
    setStreamText("");
    setTools([]);
    setToolsOpen(false);
    setError("");
    // 切换会话后即使还留着上一个会话的 run 结束事件也不能再影响本会话。
    setUsage({ input: 0, output: 0, cost: 0 });
    setBaseTokens(session.tokens ?? 0);
    setRate(0);
    setSessionId(session.id.startsWith("draft-") ? "" : session.id);
    markProjectChatted(session.cwd || session.project);
    if (!session.source) {
      // 新建会话还没有落盘文件，历史为空。
      setLoading(false);
      return () => {
        alive = false;
      };
    }
    api
      .getSessionMessages(session.agentId, session.id, session.source, 400)
      .then((list) => {
        if (!alive) return;
        if (list.length === 0 && cachedHistory.length > 0) return;
        setHistory(list);
        writeHistoryCache(session.agentId, session.id, list);
      })
      .catch((e) => {
        if (alive) setError(errText(e));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [session.agentId, session.id, session.source]);

  // 输入或附件变化时写入本机会话草稿，切换标签 / 关闭工作台后回来还在。
  useEffect(() => {
    if (restoringDraftRef.current) return;
    writeDraft(session.agentId, session.id, input, attachments);
  }, [input, attachments, session.agentId, session.id]);

  // 等待用户授权 / 抉择时告诉左下角会话列表和标签栏，用琥珀色图标而不是转圈。
  useEffect(() => {
    const key = `${session.agentId}:${session.id}`;
    setChatWaiting(key, Boolean(permission));
    return () => setChatWaiting(key, false);
  }, [permission, session.agentId, session.id]);

  // 切换会话时重置历史窗口，重新从最近 80 条开始显示。
  useEffect(() => {
    setVisibleCount(80);
    historyAnchorRef.current = null;
  }, [session.agentId, session.id]);

  const visibleStart = Math.max(0, history.length - visibleCount);
  const visibleHistory = history.slice(visibleStart);
  const loadEarlier = () => {
    const body = bodyRef.current;
    if (!body) return;
    historyAnchorRef.current = { height: body.scrollHeight, top: body.scrollTop };
    setVisibleCount((prev) => prev + 120);
  };
  // 展开更早消息后补偿 scrollTop，保证正在阅读的消息位置不跳动。
  useLayoutEffect(() => {
    const anchor = historyAnchorRef.current;
    const body = bodyRef.current;
    if (!anchor || !body) return;
    historyAnchorRef.current = null;
    body.scrollTop = anchor.top + (body.scrollHeight - anchor.height);
  }, [visibleStart, visibleHistory.length]);

  // 切换会话时重置模型选择器，并用上次记住的标签做初始显示。
  useEffect(() => {
    const normalizedId = session.id.startsWith("draft-") ? "" : session.id;
    const key = `${session.agentId}:${normalizedId}`;
    const cached = readModelLabels()[key] || "";
    setModelInfo(null);
    setModelOpen(false);
    setModelLoading(false);
    setModelError("");
    setModelQuery("");
    setModelSaving("");
    setModelLabel(cached);
    const cachedControls = readCachedSessionControls(key);
    setControls(cachedControls);
    const permissionValue = cachedControls.permission_mode?.value;
    if (session.agentId === "claude-code") {
      setReadOnly(permissionValue === "plan");
    } else if (session.agentId === "codex") {
      setReadOnly(permissionValue === "read-only");
    } else {
      setReadOnly(false);
    }
    setOptionOpen(null);
    setOptionQuery("");
    setOptionSaving("");
  }, [session.agentId, session.id]);

  useEffect(() => {
    const normalizedId = sessionId.startsWith("draft-") ? "" : sessionId;
    modelKeyRef.current = `${session.agentId}:${normalizedId}`;
  }, [session.agentId, sessionId]);

  // 打开会话时默认停在最底部，和手机端一致，不用手动往下滚。
  // 一次性 rAF 会早于字体/代码块的最终排版，所以补几个时间点，并由
  // ResizeObserver 在内容继续变高时继续贴底。
  const scrolledRef = useRef("");
  useEffect(() => {
    if (loading) return;
    const body = bodyRef.current;
    if (!body) return;
    const key = `${session.agentId}:${session.id}`;
    const fresh = scrolledRef.current !== key;
    scrolledRef.current = key;
    if (!fresh && !pinnedRef.current) return;
    pinnedRef.current = true;
    const stick = () => {
      if (pinnedRef.current) body.scrollTop = body.scrollHeight;
    };
    stick();
    requestAnimationFrame(stick);
    const timers = [80, 240, 600].map((ms) => window.setTimeout(stick, ms));
    return () => timers.forEach((id) => window.clearTimeout(id));
  }, [loading, session.agentId, session.id, history.length]);

  // 回复追加、重读历史后同步更新本地缓存，下次打开先显示最近内容。
  useEffect(() => {
    if (loading) return;
    writeHistoryCache(session.agentId, session.id, history);
  }, [history, loading, session.agentId, session.id]);

  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const onScroll = () => {
      pinnedRef.current = body.scrollHeight - body.scrollTop - body.clientHeight < 48;
    };
    body.addEventListener("scroll", onScroll, { passive: true });
    return () => body.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    const inner = innerRef.current;
    const body = bodyRef.current;
    if (!inner || !body) return;
    const observer = new ResizeObserver(() => {
      if (!pinnedRef.current || roRafRef.current !== null) return;
      roRafRef.current = requestAnimationFrame(() => {
        roRafRef.current = null;
        if (pinnedRef.current) body.scrollTop = body.scrollHeight;
      });
    });
    observer.observe(inner);
    return () => {
      observer.disconnect();
      if (roRafRef.current !== null) cancelAnimationFrame(roRafRef.current);
    };
  }, []);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let unlistenDone: (() => void) | undefined;
    let cancelled = false;
    // 审批弹窗：只接当前 Agent 的请求，别让别的会话的审批漏进来。
    void listen<ChatPermissionRequest>("chat-permission", (event) => {
      if (event.payload.agentId !== session.agentId) return;
      setPermission(event.payload);
      setPermissionBusy("");
    }).then((fn) => {
      if (cancelled) fn();
      else unlisten = fn;
    });
    void listen<{ permissionId: string }>("chat-permission-done", (event) => {
      setPermission((prev) =>
        prev && prev.permissionId === event.payload.permissionId ? null : prev,
      );
      setPermissionBusy("");
    }).then((fn) => {
      if (cancelled) fn();
      else unlistenDone = fn;
    });
    // 事件是一次性的：重新打开对话页时补拉一次，别让审批悄悄超时。
    void api
      .listChatPermissions()
      .then((list) => {
        if (cancelled) return;
        const mine = list.find(
          (item) =>
            item.agentId === session.agentId &&
            (!item.sessionId || !session.id || item.sessionId === session.id),
        );
        if (mine) setPermission(mine);
      })
      .catch(() => {
        // 拿不到就算了，等待事件即可。
      });
    return () => {
      cancelled = true;
      unlisten?.();
      unlistenDone?.();
    };
  }, [session.agentId]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    listen<SessionChatEvent>("session-chat", (event) => {
      const payload = event.payload;
      if (!runRef.current) {
        if (!awaitingRef.current) return;
        runRef.current = payload.runId;
        setRunId(payload.runId);
      } else if (payload.runId !== runRef.current) {
        return;
      }
      switch (payload.kind) {
        case "delta":
          streamRef.current += payload.text;
          scheduleStream();
          break;
        case "tool":
          setTools((prev) => [...prev, { label: payload.text }]);
          break;
        case "tool-result":
          setTools((prev) => {
            if (!prev.length) return [{ label: "工具输出", result: payload.text }];
            const next = [...prev];
            const last = { ...next[next.length - 1] };
            last.result = last.result ? `${last.result}\n${payload.text}` : payload.text;
            next[next.length - 1] = last;
            return next;
          });
          break;
        case "final":
          cancelScheduledStream();
          streamRef.current = payload.text;
          setStreamText(payload.text);
          break;
        case "error":
          errorRef.current = friendlyChatError(payload.text);
          setError(errorRef.current);
          setPending(false);
          break;
        case "done": {
          cancelScheduledStream();
          const text = streamRef.current;
          setPending(false);
          if (text.trim()) {
            setHistory((prev) => [...prev, { role: "assistant", text: text.trim() }]);
            speakIfEnabled(text);
          } else if (!errorRef.current) {
            // CLI 正常退出但一个字都没产出：不能静默收场，否则用户只看到
            // 思考气泡消失，不知道到底发生了什么。
            setHistory((prev) => [
              ...prev,
              { role: "assistant", text: EMPTY_REPLY_HINT },
            ]);
            speakIfEnabled(EMPTY_REPLY_HINT);
          }
          streamRef.current = "";
          setStreamText("");
          setTools([]);
          skipRevisionReloadRef.current = Date.now();
          // 快照里的 chatRuns 可能晚半拍才消失，别把自己的 run 当成远端回复接回来。
          finishedRemoteRef.current = payload.runId;
          runRef.current = null;
          setRunId(null);
          awaitingRef.current = false;
          if (payload.sessionId) {
            // 新建会话拿到真实 id：把草稿键下的模型/选项标签迁过去，再打开时仍能直接显示。
            const oldKey = modelKeyRef.current;
            if (oldKey.endsWith(":")) {
              const newKey = `${oldKey}${payload.sessionId}`;
              const label = readModelLabels()[oldKey];
              if (label) rememberModelLabel(newKey, label);
              migrateDraftSessionControls(session.agentId, payload.sessionId);
              setControls(readCachedSessionControls(newKey));
              modelKeyRef.current = newKey;
            }
            setSessionId(payload.sessionId);
          }
          onDoneRef.current?.(payload.sessionId, agentIdRef.current);
          if (payload.inputTokens > 0 || payload.outputTokens > 0) {
            setUsage((prev) => ({
              input: prev.input + payload.inputTokens,
              output: prev.output + payload.outputTokens,
              cost: prev.cost + payload.costUsd,
            }));
            // 速率按本轮计算：输出 token / 从发送到结束的秒数。
            const seconds = (Date.now() - startedRef.current) / 1000;
            if (seconds > 0.5) {
              setRate(Math.round(payload.outputTokens / seconds));
            }
          }
          break;
        }
        default:
          break;
      }
    }).then((fn) => {
      if (cancelled) fn();
      else unlisten = fn;
    });
    return () => {
      cancelled = true;
      unlisten?.();
      // 切换/关闭会话时停掉正在朗读的 TTS，避免旧会话的声音串到新会话。
      stopSpeaking();
      // 关闭面板不再中断正在运行的 CLI：回复继续，任务栏与手机端仍显示
      // 「回复中」，回来还能看到完整结果。需要停止时用「停止」按钮。
    };
  }, []);

  useEffect(() => {
    inputRef.current?.focus();
  }, [session.id]);

  const busy = runId !== null || pending;
  // 手机端发起、电脑端正看着的同一个会话：用同一个气泡同步「思考中」和正文。
  const rawRemoteRun = (runs ?? []).find(
    (run) =>
      run.runId !== runId &&
      run.agentId === session.agentId &&
      run.sessionId === sessionId,
  );
  const remoteRun =
    rawRemoteRun && rawRemoteRun.runId !== finishedRemoteRef.current
      ? rawRemoteRun
      : undefined;
  const remoteRunId = remoteRun?.runId ?? "";
  const thinking = pending || busy || Boolean(remoteRun);
  // 手机端发起时，会话文件里可能还没落盘新消息；用 run.prompt 先把用户气泡对齐。
  const remotePrompt = remoteRun?.prompt?.trim() ?? "";
  const lastHistory = history[history.length - 1];
  const showRemotePrompt =
    Boolean(remotePrompt) &&
    !(
      lastHistory &&
      lastHistory.role === "user" &&
      lastHistory.text.trim() === remotePrompt
    );

  const applyModelInfo = (info: SessionModelInfo, key: string) => {
    setModelInfo(info);
    if (info.current) {
      setModelLabel(info.current);
      rememberModelLabel(key, info.current);
    }
    const options = info.options ?? [];
    const next: Record<string, CachedControlMeta> = {};
    for (const option of options) {
      if (!option?.id) continue;
      next[option.id] = {
        label: option.label || option.id,
        kind: option.kind || "select",
        text: option.current || "默认",
        value: option.selected,
      };
    }
    setControls(next);
    rememberSessionControls(key, options);
    const permissionValue = next.permission_mode?.value;
    if (session.agentId === "claude-code") {
      setReadOnly(permissionValue === "plan");
    } else if (session.agentId === "codex") {
      setReadOnly(permissionValue === "read-only");
    }
  };

  // 模型与可选项按需读取：只有点开选择器时才启动/握手常驻进程，避免翻看历史会话时白起进程。
  const loadModels = async () => {
    if (!supported) return;
    const key = modelKeyRef.current;
    setModelLoading(true);
    setModelError("");
    try {
      const info = await api.getSessionModels({
        agentId: session.agentId,
        sessionId,
        cwd: session.cwd,
      });
      if (modelKeyRef.current !== key) return;
      applyModelInfo(info, key);
    } catch (e) {
      if (modelKeyRef.current !== key) return;
      setModelError(errText(e));
    } finally {
      if (modelKeyRef.current === key) setModelLoading(false);
    }
  };

  // 不再在打开会话时自动拉起 CLI 探测模型：那会在多标签工作台里同时起多个
  // 常驻进程，豆包等 ACP CLI 每次握手要数秒，直接把界面拖到「未响应」。
  // 模型与选项只在用户点开选择器时按需读取，平时用上次缓存的标签显示。

  const toggleModels = () => {
    if (!supported) return;
    const next = !modelOpen;
    setModelOpen(next);
    setOptionOpen(null);
    setModelQuery("");
    setModelError("");
    if (next) void loadModels();
  };

  const pickModel = async (value: string) => {
    if (!modelInfo || modelSaving) return;
    if (value === modelInfo.selected) {
      setModelOpen(false);
      return;
    }
    const key = modelKeyRef.current;
    setModelSaving(value);
    try {
      const info = await api.setSessionModel({
        agentId: session.agentId,
        sessionId,
        cwd: session.cwd,
        model: value,
      });
      if (modelKeyRef.current === key) {
        applyModelInfo(info, key);
        const label =
          info.models.find((item) => item.value === info.selected)?.label ||
          info.current ||
          value;
        notify("ok", `已切换模型：${label}`);
        setModelOpen(false);
      }
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setModelSaving("");
    }
  };

  const toggleOption = (optionId: string) => {
    if (!supported || optionLocked) return;
    const next = optionOpen === optionId ? null : optionId;
    setOptionOpen(next);
    setModelOpen(false);
    setOptionQuery("");
    setModelError("");
    if (next && !modelInfo) void loadModels();
  };

  const pickOption = async (optionId: string, value: string) => {
    const control = modelInfo?.options?.find((item) => item.id === optionId);
    if (!control || optionSaving) return;
    if (value === control.selected) {
      setOptionOpen(null);
      return;
    }
    const key = modelKeyRef.current;
    setOptionSaving(value);
    try {
      const info = await api.setSessionOption({
        agentId: session.agentId,
        sessionId,
        cwd: session.cwd,
        optionId,
        value,
      });
      if (modelKeyRef.current !== key) return;
      applyModelInfo(info, key);
      const updated = info.options?.find((item) => item.id === optionId);
      const picked =
        updated?.options.find((option) => option.value === updated.selected)?.label ||
        updated?.current ||
        value;
      notify("ok", `已切换${updated?.label ?? control.label}：${picked}`);
      setOptionOpen(null);
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setOptionSaving("");
    }
  };

  const toggleReadOnly = async () => {
    if (!supported || busy || remoteRun) return;
    if (session.agentId !== "claude-code" && session.agentId !== "codex") {
      setReadOnly((value) => !value);
      return;
    }
    const control = modelInfo?.options?.find((item) => item.id === "permission_mode");
    const current =
      control?.selected ||
      (session.agentId === "claude-code"
        ? readOnly
          ? "plan"
          : "acceptEdits"
        : readOnly
          ? "read-only"
          : "workspace-write");
    const next =
      session.agentId === "claude-code"
        ? current === "plan"
          ? "acceptEdits"
          : "plan"
        : current === "read-only"
          ? "workspace-write"
          : "read-only";
    const key = modelKeyRef.current;
    try {
      const info = await api.setSessionOption({
        agentId: session.agentId,
        sessionId,
        cwd: session.cwd,
        optionId: "permission_mode",
        value: next,
      });
      if (modelKeyRef.current !== key) return;
      applyModelInfo(info, key);
      setReadOnly(next === "plan" || next === "read-only");
    } catch (e) {
      notify("error", errText(e));
    }
  };

  // Claude Code 的只读模式走 Plan，会固定使用 Opus 模型，此时切换没有意义。
  const permissionControl = modelInfo?.options?.find((item) => item.id === "permission_mode");
  const claudePlanLocked =
    session.agentId === "claude-code" &&
    (permissionControl ? permissionControl.selected === "plan" : readOnly);
  const modelLocked = busy || Boolean(remoteRun) || claudePlanLocked;
  const optionLocked = busy || Boolean(remoteRun);
  const modelSearch = modelQuery.trim().toLowerCase();
  const filteredModels = (modelInfo?.models ?? []).filter((option) => {
    if (!modelSearch) return true;
    return `${option.label} ${option.value} ${option.description ?? ""}`
      .toLowerCase()
      .includes(modelSearch);
  });
  // 后端返回的 options 是实时结果；还没点开任何选择器时先用本地缓存显示上次选择。
  const shownControls: SessionOptionInfo[] = modelInfo
    ? (modelInfo.options ?? []).map((option) => ({
        ...option,
        current: option.current || controls[option.id]?.text || "默认",
      }))
    : Object.entries(controls).map(([id, meta]) => ({
        id,
        label: meta.label,
        kind: meta.kind,
        current: meta.text || "默认",
        selected: "",
        options: [],
        note: "",
        editable: false,
      }));
  const activeOption = modelInfo?.options?.find((option) => option.id === optionOpen) ?? null;
  const optionSearch = optionQuery.trim().toLowerCase();
  const filteredOptionValues = (activeOption?.options ?? []).filter((option) => {
    if (!optionSearch) return true;
    return `${option.label} ${option.value} ${option.description ?? ""}`
      .toLowerCase()
      .includes(optionSearch);
  });

  useEffect(() => {
    if (!thinking) {
      setElapsed(0);
      return;
    }
    const started = Date.now();
    setElapsed(0);
    const timer = window.setInterval(() => {
      setElapsed(Math.round((Date.now() - started) / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [thinking]);

  // 另一端起跑的回复：按 runId 拉完整事件流（与手机端 chat/poll 同源），
  // 不再依赖快照里截断的 200 字预览；结束后再回读会话文件校准。
  useEffect(() => {
    if (!remoteRunId) return;
    if (remotePollRef.current?.runId === remoteRunId) return;
    remotePollRef.current?.cancel();
    let cancelled = false;
    let timer: number | undefined;
    let since = 0;
    let text = "";
    let toolList: { label: string; result?: string }[] = [];
    const key = sessionKeyRef.current;
    const agentId = session.agentId;
    const sid = session.id;
    const source = session.source;
    const prompt = remoteRun?.prompt?.trim() ?? "";
    finishedRemoteRef.current = "";
    setError("");
    errorRef.current = "";
    setStreamText("");
    streamRef.current = "";
    lastRemoteTextRef.current = "";
    setTools([]);
    const finish = (sessionOut: string) => {
      const finalText = text.trim();
      finishedRemoteRef.current = remoteRunId;
      skipRevisionReloadRef.current = Date.now();
      setStreamText("");
      streamRef.current = "";
      setTools([]);
      if (finalText) {
        setHistory((prev) => {
          // 落盘历史可能已经先一步刷新进来：同一段回复不重复追加。
          const tail = compactText(finalText).slice(-160);
          const recent = prev.slice(-3);
          if (
            tail &&
            recent.some(
              (item) => item.role === "assistant" && compactText(item.text).includes(tail),
            )
          ) {
            return prev;
          }
          const next = [...prev];
          const last = next[next.length - 1];
          if (prompt && !(last && last.role === "user" && last.text.trim() === prompt)) {
            next.push({ role: "user", text: prompt });
          }
          next.push({ role: "assistant", text: finalText });
          return next;
        });
        reloadCanonical(key, agentId, sid, source, finalText);
      } else if (!errorRef.current) {
        setHistory((prev) => [...prev, { role: "assistant", text: EMPTY_REPLY_HINT }]);
      }
      if (remotePollRef.current?.runId === remoteRunId) remotePollRef.current = null;
      onDoneRef.current?.(sessionOut, agentId);
    };
    const step = async () => {
      if (cancelled) return;
      try {
        const res = await api.pollSessionChat(remoteRunId, since, 0);
        if (cancelled) return;
        since += res.events.length;
        let finished = false;
        let sessionOut = "";
        for (const ev of res.events) {
          if (ev.sessionId) sessionOut = ev.sessionId;
          if (ev.kind === "delta") {
            text += ev.text;
          } else if (ev.kind === "final") {
            if (ev.text) text = ev.text;
          } else if (ev.kind === "tool") {
            toolList = [...toolList, { label: ev.text }];
            setTools(toolList);
          } else if (ev.kind === "tool-result") {
            if (toolList.length) {
              const next = [...toolList];
              const last = { ...next[next.length - 1] };
              last.result = last.result ? `${last.result}\n${ev.text}` : ev.text;
              next[next.length - 1] = last;
              toolList = next;
            } else {
              toolList = [{ label: "工具输出", result: ev.text }];
            }
            setTools(toolList);
          } else if (ev.kind === "error") {
            errorRef.current = friendlyChatError(ev.text);
            setError(errorRef.current);
          } else if (ev.kind === "done") {
            finished = true;
          }
        }
        if (res.events.length) {
          streamRef.current = text;
          lastRemoteTextRef.current = text;
          setStreamText(text);
        }
        if (finished || res.done) {
          finish(sessionOut);
          return;
        }
      } catch {
        if (cancelled) return;
        // 事件缓冲区已回收（例如电脑休眠很久）：直接用落盘历史兜底。
        setStreamText("");
        streamRef.current = "";
        setTools([]);
        reloadCanonical(key, agentId, sid, source, lastRemoteTextRef.current);
        if (remotePollRef.current?.runId === remoteRunId) remotePollRef.current = null;
        return;
      }
      timer = window.setTimeout(() => void step(), 70);
    };
    remotePollRef.current = {
      runId: remoteRunId,
      cancel: () => {
        cancelled = true;
        if (timer) window.clearTimeout(timer);
      },
    };
    void step();
  }, [remoteRunId, session.agentId, session.id, session.source]);

  useEffect(
    () => () => {
      remotePollRef.current?.cancel();
      remotePollRef.current = null;
      cancelScheduledStream();
    },
    [],
  );

  // 远端回复结束后重新读一次真实会话文件，把流式气泡换成落盘消息。
  const prevRemote = useRef<string | null>(null);
  useEffect(() => {
    const current = remoteRun?.runId ?? null;
    const previous = prevRemote.current;
    prevRemote.current = current;
    if (current && current !== previous) {
      setError("");
      errorRef.current = "";
    }
    if (previous && !current && session.source) {
      const key = `${session.agentId}:${session.id}`;
      skipRevisionReloadRef.current = Date.now();
      // 给 CLI 一点时间把本轮消息与回复落盘，再重读历史，保证电脑与手机一致。
      reloadCanonical(
        key,
        session.agentId,
        session.id,
        session.source,
        lastRemoteTextRef.current,
      );
      lastRemoteTextRef.current = "";
    }
  }, [remoteRun?.runId, session.agentId, session.id, session.source]);

  // 另一端发起并结束的回复可能没在快照的 runs 里停留过：版本号变化时兜底重读。
  useEffect(() => {
    const revision = chatRevision;
    const previous = revisionRef.current;
    revisionRef.current = revision;
    if (revision === undefined || previous === undefined || revision === previous) return;
    if (busy || remoteRun || !session.source) return;
    if (Date.now() - skipRevisionReloadRef.current < 2500) return;
    reloadCanonical(
      `${session.agentId}:${session.id}`,
      session.agentId,
      session.id,
      session.source,
    );
  }, [chatRevision, busy, remoteRun, session.agentId, session.id, session.source]);

  // 输入框里 Ctrl+V 粘贴截图/文件，或粘贴本地路径，都直接变成待发送附件。
  // 同时把整个对话面板注册成拖放区：拖进对话的文件是「待发送附件」，
  // 不能落到全局拖放处理里被记成项目账本。
  const intake = useAttachmentIntake(
    (items, paths) => {
      // 拖进对话的文件直接用原路径，不再复制到附件库；文件夹会被过滤掉。
      const fromDrop = (paths ?? []).filter((path) => /\.[^./\\]{1,12}$/.test(path));
      const merged = [...items.map((item) => item.path), ...fromDrop];
      setAttachments((prev) => [...new Set([...prev, ...merged])].slice(0, 10));
    },
    notify,
    `session-chat-${session.agentId}-${session.id}`,
    { rawPaths: true },
  );

  const pickAttachments = async () => {
    try {
      const picked = await open({ multiple: true, directory: false });
      const list = Array.isArray(picked) ? picked : picked ? [picked] : [];
      const files = list.filter((item): item is string => typeof item === "string");
      if (files.length) {
        setAttachments((prev) => [...new Set([...prev, ...files])].slice(0, 10));
      }
    } catch (e) {
      notify("error", errText(e));
    }
  };

  /** 回应 Agent 的工具审批：把选中的 optionId 回给后端，由它转给 CLI。 */
  const answerPermission = async (optionId: string) => {
    if (!permission || permissionBusy) return;
    setPermissionBusy(optionId);
    try {
      await api.resolveChatPermission(permission.permissionId, optionId);
      setPermission(null);
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setPermissionBusy("");
    }
  };

  useEffect(() => {
    setQuestionPicked({});
    setQuestionOther("");
  }, [permission?.permissionId]);

  /** 回答 Claude / Codex 的结构化提问（AskUserQuestion / requestUserInput）。 */
  const submitQuestionAnswers = async () => {
    if (!permission?.questions?.length || permissionBusy) return;
    const answers: Record<string, string | string[]> = {};
    const free = questionOther.trim();
    for (const question of permission.questions) {
      const picked = questionPicked[question.id] ?? [];
      if (question.multiSelect) {
        if (picked.length > 0) answers[question.id] = picked;
        else if (free) answers[question.id] = free;
      } else if (picked[0]) {
        answers[question.id] = picked[0];
      } else if (free) {
        answers[question.id] = free;
      }
    }
    if (Object.keys(answers).length === 0 && !free) {
      notify("info", "请选择一个选项或填写补充说明");
      return;
    }
    await answerPermission(JSON.stringify({ answers, response: free }));
  };

  const sendText = async (rawText: string, files: string[], fromComposer: boolean) => {
    const text = rawText.trim();
    if ((!text && files.length === 0) || !supported || busy) return;
    const sendKey = sessionKeyRef.current;
    setError("");
    errorRef.current = "";
    finishedRemoteRef.current = "";
    setTools([]);
    streamRef.current = "";
    setStreamText("");
    const echo = files.length
      ? `${text || "（附件）"}\n\n附件：${files.map(fileBaseName).join("、")}`
      : text;
    setHistory((prev) => [
      ...prev,
      { role: "user", text: echo, at: new Date().toISOString() },
    ]);
    if (fromComposer) {
      setInput("");
      setAttachments([]);
      writeDraft(session.agentId, session.id, "", []);
    }
    awaitingRef.current = true;
    setPending(true);
    startedRef.current = Date.now();
    try {
      const id = await api.sendSessionMessage({
        agentId: session.agentId,
        sessionId,
        cwd: session.cwd,
        text: text || "请查看附件",
        readOnly,
        attachments: files.length ? files : undefined,
      });
      // 等待后端返回期间用户切到了别的会话：这轮继续在后台跑，别把状态写进新会话。
      if (sessionKeyRef.current !== sendKey) return;
      if (!runRef.current && awaitingRef.current) {
        runRef.current = id;
        setRunId(id);
      }
    } catch (e) {
      if (sessionKeyRef.current !== sendKey) return;
      awaitingRef.current = false;
      setPending(false);
      const message = friendlyChatError(errText(e));
      setError(message);
      notify("error", message);
    }
  };

  const send = async () => {
    await sendText(input, attachments, true);
  };

  const stop = async () => {
    // 本端发起的 run 用 runRef；手机端发起的 run 用快照里的 remoteRunId，同样能停。
    const current = runRef.current || remoteRunId;
    if (!current) return;
    try {
      await api.stopSessionChat(current);
    } catch (e) {
      notify("error", errText(e));
    }
  };

  /** 撤回/重试类便捷操作：把用户消息放回输入框，或原样重发。 */
  const editMessage = (text: string) => {
    if (busy) return;
    setInput(text);
    window.setTimeout(() => inputRef.current?.focus(), 0);
  };
  const resendMessage = (text: string) => {
    if (busy) return;
    void sendText(text, [], false);
  };
  const lastUserText = (() => {
    for (let i = history.length - 1; i >= 0; i -= 1) {
      if (history[i].role === "user") return history[i].text;
    }
    return "";
  })();
  const retryLast = () => {
    if (busy || !lastUserText) return;
    void sendText(lastUserText, [], false);
  };

  /** 重启会话：停掉当前回复，丢弃界面里的临时状态并重新读取 CLI 落盘的历史。 */
  const restartSession = async () => {
    if (busy) await stop();
    setError("");
    errorRef.current = "";
    setStreamText("");
    streamRef.current = "";
    setTools([]);
    setPending(false);
    setRunId(null);
    awaitingRef.current = false;
    runRef.current = null;
    finishedRemoteRef.current = "";
    if (!session.source) {
      notify("info", "已清空当前草稿，重新开始");
      return;
    }
    setLoading(true);
    try {
      const list = await api.getSessionMessages(session.agentId, session.id, session.source, 400);
      if (list.length > 0) {
        setHistory(list);
        writeHistoryCache(session.agentId, session.id, list);
      }
      notify("ok", "已重启会话并重新读取历史，下一条消息会重新连接 CLI");
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setLoading(false);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void send();
    }
  };

  return (
    <>
      {inline ? null : <div className="chat-scrim" onClick={onClose} />}
      <aside
        className={`${inline ? "chat-drawer chat-inline" : "chat-drawer"}${
          terminal ? " chat-term" : ""
        }${intake.dragging ? " is-drop-target" : ""}`}
        role="dialog"
        aria-modal="true"
        {...intake.zoneProps}
        onDragOver={intake.onDragOver}
        onDragLeave={intake.onDragLeave}
        onDrop={intake.onDrop}
        style={{ "--chat-scale": fontScale } as CSSProperties}
      >
        <header className={`chat-head${terminal ? " chat-term-head" : ""}`}>
          <AgentIcon id={session.agentId} name={session.agent} size={terminal ? 18 : 30} />
          <div className="chat-head-main">
            <strong title={displayTitle || session.title}>
              {displayTitle || prettyTitle(session.title)}
            </strong>
            <span className="chat-head-sub">
              {session.agent}
              {terminal
                ? session.cwd
                  ? ` · ${session.cwd}`
                  : ""
                : session.project
                  ? ` · ${session.project}`
                  : ""}
              {baseTokens + usage.input + usage.output > 0 &&
                ` · 本对话 ${formatTokens(baseTokens + usage.input + usage.output)} tok`}
              {(usage.input > 0 || usage.output > 0) &&
                `（本次 ${formatTokens(usage.input)} in / ${formatTokens(usage.output)} out）`}
              {rate > 0 && ` · ${rate} tok/s`}
            </span>
          </div>
          <button
            className={`chip${readOnly ? " accent" : " muted"}`}
            onClick={() => void toggleReadOnly()}
            disabled={Boolean(busy || remoteRun)}
            title={
              permissionControl
                ? `当前权限模式：${permissionControl.current}（点击快速切换）`
                : readOnly
                  ? "当前只读：不改文件、不跑命令"
                  : "当前可改文件；命令仍需批准"
            }
          >
            <Lock size={11} /> {readOnly ? "只读" : "可改文件"}
          </button>
          <button
            type="button"
            className="chat-zoom-pill"
            title="Ctrl + 滚轮缩放正文；点击恢复 100%"
            onClick={() => {
              setFontScale(1);
              localStorage.setItem("chat-font-scale.v1", "1");
            }}
          >
            {Math.round(fontScale * 100)}%
          </button>
          <button
            type="button"
            className="icon-btn"
            title={session.cwd ? `打开工作目录：${session.cwd}` : "这个会话没有记录工作目录"}
            aria-label="打开工作目录"
            disabled={!session.cwd}
            onClick={() => {
              if (!session.cwd) return;
              void api.openPath(session.cwd).catch((e) => notify("error", errText(e)));
            }}
          >
            <FolderOpen size={14} />
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={() => void restartSession()}
            title="重启会话：停止当前回复、清掉临时状态并重新读取历史"
            aria-label="重启会话"
          >
            <RotateCcw size={14} />
          </button>
          <button className="icon-btn" onClick={onClose} aria-label="关闭对话">
            <X size={15} />
          </button>
        </header>

        <div
          className="chat-body"
          ref={bodyRef}
          style={{ fontSize: `${13.5 * fontScale}px` }}
          title="Ctrl + 滚轮可缩放正文"
        >
          <div className="chat-body-inner" ref={innerRef}>
          {loading ? (
            <div className="chat-empty">
              <Loader2 size={16} className="spin" /> 正在读取会话记录…
            </div>
          ) : history.length === 0 && !streamText && !thinking ? (
            terminal ? (
              <div className="chat-term-welcome">
                <div className="chat-term-logo">
                  <AgentIcon id={session.agentId} name={session.agent} size={56} />
                </div>
                <div className="chat-term-welcome-main">
                  <strong>{session.agent}</strong>
                  <span>{modelInfo?.current || modelLabel || "CLI 对话"}</span>
                  <span>{session.cwd || "用户主目录"}</span>
                </div>
                <div className="chat-term-welcome-hint">
                  <span className="ws-prompt-mark">❯</span>{" "}
                  输入消息开始对话 · Enter 发送 · Shift+Enter 换行 · 可直接粘贴截图或拖入文件
                </div>
              </div>
            ) : (
              <div className="chat-empty">
                {session.agentId === "codex"
                  ? "Codex 的历史记录暂不可读，但可以直接发消息续聊。"
                  : "这个会话还没有可显示的消息，发一句试试。"}
              </div>
            )
          ) : (
            <>
              {visibleStart > 0 ? (
                <button
                  type="button"
                  className="btn ghost sm"
                  onClick={loadEarlier}
                >
                  加载更早消息（还有 {visibleStart} 条）
                </button>
              ) : null}
              {visibleHistory.map((message, index) => {
                const isLastAssistant =
                  message.role === "assistant" && index === visibleHistory.length - 1;
                return (
                  <ChatHistoryRow
                    key={`${message.role}-${visibleStart + index}`}
                    message={message}
                    agentId={session.agentId}
                    agent={session.agent}
                    cwd={session.cwd}
                    notify={notify}
                    onEdit={editMessage}
                    onResend={resendMessage}
                    onRetry={retryLast}
                    canRetry={
                      isLastAssistant &&
                      !busy &&
                      !thinking &&
                      !showRemotePrompt &&
                      Boolean(lastUserText)
                    }
                  />
                );
              })}
            </>
          )}

          {showRemotePrompt && (
            <ChatHistoryRow
              key={`remote-prompt-${remoteRunId}`}
              message={{ role: "user", text: remotePrompt }}
              agentId={session.agentId}
              agent={session.agent}
              cwd={session.cwd}
              notify={notify}
            />
          )}

          {(streamText || thinking) && (
            <div className="chat-msg is-agent is-streaming">
              <div className="chat-msg-role">
                <span className="chat-msg-who is-agent">
                  <AgentIcon id={session.agentId} name={session.agent} size={16} />
                  <span>{session.agent}</span>
                </span>
                <span className="chat-stream-status">
                  {remoteRun && !busy
                    ? "手机端回复中"
                    : !streamText && elapsed > 0
                      ? `${elapsed}s`
                      : ""}
                </span>
              </div>
              {tools.length > 0 && (
                <div className="chat-steps">
                  <button
                    type="button"
                    className="chat-steps-head"
                    onClick={() => setToolsOpen((value) => !value)}
                    aria-expanded={toolsOpen}
                  >
                    <span className="chat-steps-dot" aria-hidden />
                    <span className="chat-steps-title">
                      {thinking && !streamText ? "正在执行" : "执行过程"} · {tools.length} 步
                    </span>
                    <span className="chat-steps-latest">
                      {tools[tools.length - 1]?.label ?? ""}
                    </span>
                    <ChevronDown
                      size={12}
                      className={`chat-steps-caret${toolsOpen ? " is-open" : ""}`}
                    />
                  </button>
                  {toolsOpen ? (
                    <div className="chat-steps-list">
                      {tools.map((tool, index) =>
                        tool.result ? (
                          <details className="chat-step" key={`${tool.label}-${index}`}>
                            <summary>
                              <span className="chat-step-index">
                                {String(index + 1).padStart(2, "0")}
                              </span>
                              <span className="chat-step-label">{tool.label}</span>
                            </summary>
                            <pre>{tool.result}</pre>
                          </details>
                        ) : (
                          <div className="chat-step" key={`${tool.label}-${index}`}>
                            <span className="chat-step-index">
                              {String(index + 1).padStart(2, "0")}
                            </span>
                            <span className="chat-step-label">{tool.label}</span>
                          </div>
                        ),
                      )}
                    </div>
                  ) : null}
                </div>
              )}
              <div className="chat-msg-text">
                {streamText ? (
                  <Markdown text={streamText} />
                ) : (
                  <span className="chat-typing">
                    正在思考…
                    {elapsed >= 8
                      ? "（首次回复要加载上下文，通常 5–15 秒；进度会同步到手机上）"
                      : ""}
                  </span>
                )}
              </div>
              {streamText ? (
                <div className="chat-artifacts">
                  {extractArtifacts(streamText, session.cwd).map((path) => (
                    <button
                      key={path}
                      className="chat-artifact"
                      title={`点击直接打开 ${fileBaseName(path)}；右键复制路径`}
                      onClick={() =>
                        void api
                          .openFile(path)
                          .then(() => notify("ok", `已打开 ${fileBaseName(path)}`))
                          .catch((e) => notify("error", errText(e)))
                      }
                      onContextMenu={(event) => {
                        event.preventDefault();
                        void copyText(path).then((ok) =>
                          notify(
                            ok ? "ok" : "error",
                            ok ? `已复制路径：${fileBaseName(path)}` : "复制失败，请重试",
                          ),
                        );
                      }}
                    >
                      <FolderOpen size={11} />
                      {fileBaseName(path)}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          )}

          {permission ? (
            <div
              className={`chat-permission${permission.questions?.length ? " is-question" : ""}`}
              role="alertdialog"
              aria-label="工具审批"
            >
              <div className="chat-permission-head">
                <ShieldAlert size={14} className="chat-permission-icon" />
                <strong>{permission.title || "Agent 请求执行工具"}</strong>
                {permission.kind ? (
                  <span className="chat-permission-kind">{permission.kind}</span>
                ) : null}
              </div>
              {permission.questions && permission.questions.length > 0 ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  {permission.questions.map((question) => {
                    const picked = questionPicked[question.id] ?? [];
                    return (
                      <div key={question.id} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                        {question.header ? (
                          <span className="muted small">{question.header}</span>
                        ) : null}
                        <strong style={{ fontSize: "calc(12.5px * var(--chat-scale, 1))" }}>
                          {question.question}
                        </strong>
                        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                          {(question.options ?? []).map((option) => {
                            const active = picked.includes(option.label);
                            return (
                              <button
                                key={option.label}
                                type="button"
                                className={`btn sm${active ? "" : " ghost"}`}
                                style={{
                                  justifyContent: "flex-start",
                                  textAlign: "left",
                                  height: "auto",
                                  padding:
                                    "calc(6px * var(--chat-scale, 1)) calc(10px * var(--chat-scale, 1))",
                                }}
                                disabled={Boolean(permissionBusy)}
                                onClick={() =>
                                  setQuestionPicked((prev) => {
                                    const current = prev[question.id] ?? [];
                                    if (question.multiSelect) {
                                      return {
                                        ...prev,
                                        [question.id]: active
                                          ? current.filter((value) => value !== option.label)
                                          : [...current, option.label],
                                      };
                                    }
                                    return { ...prev, [question.id]: [option.label] };
                                  })
                                }
                              >
                                <span style={{ display: "flex", flexDirection: "column", gap: 2, alignItems: "flex-start", whiteSpace: "normal" }}>
                                  <span>{option.label}{active ? " ✓" : ""}</span>
                                  {option.description ? (
                                    <span
                                      className="muted"
                                      style={{
                                        fontSize: "calc(10.5px * var(--chat-scale, 1))",
                                        fontWeight: 400,
                                      }}
                                    >
                                      {option.description}
                                    </span>
                                  ) : null}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                  <input
                    className="input"
                    value={questionOther}
                    onChange={(event) => setQuestionOther(event.target.value)}
                    placeholder="其他补充（可选）"
                  />
                  <div className="chat-permission-actions">
                    <button
                      className="btn sm"
                      disabled={Boolean(permissionBusy)}
                      onClick={() => void submitQuestionAnswers()}
                    >
                      {permissionBusy ? "正在提交…" : "提交回答"}
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  {permission.detail ? (
                    <pre className="chat-permission-detail">{permission.detail}</pre>
                  ) : null}
                  <div className="chat-permission-actions">
                    {permission.options.map((option) => {
                      const reject = option.kind.startsWith("reject");
                      return (
                        <button
                          key={option.optionId}
                          className={`btn sm${reject ? " ghost" : ""}`}
                          disabled={Boolean(permissionBusy)}
                          onClick={() => void answerPermission(option.optionId)}
                        >
                          {permissionBusy === option.optionId
                            ? "处理中…"
                            : option.name || (reject ? "拒绝" : "允许")}
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
              <p className="chat-permission-hint">
                3 分钟内不选择会自动取消这一步，Agent 会另想办法继续。
              </p>
            </div>
          ) : null}

          {error && (
            <div className="chat-error">
              <span>{error}</span>
              {needsLogin && (
                <button className="btn ghost sm" onClick={() => void openLogin()}>
                  <LogIn size={12} /> 打开登录终端
                </button>
              )}
              <button
                className="chat-error-close"
                onClick={() => setError("")}
                title="关闭这条错误提示"
                aria-label="关闭错误提示"
              >
                ×
              </button>
            </div>
          )}
          {thinking ? (
            <div className={`chat-run-status${permission ? " is-waiting" : ""}`}>
              {permission ? (
                <>
                  <ShieldAlert size={15} className="chat-run-icon" />
                  <span>等待你的确认</span>
                </>
              ) : (
                <>
                  <span>{remoteRun && !busy ? "手机端正在运行" : "正在运行"}</span>
                  <span className="chat-bounce-dots" aria-hidden>
                    <i />
                    <i />
                    <i />
                  </span>
                </>
              )}
            </div>
          ) : null}
          </div>
        </div>

        <footer className="chat-composer">
          <div className="chat-model-bar">
            <div className="chat-control">
              <button
                type="button"
                className={`chip chat-model-btn${modelOpen ? " accent" : " muted"}`}
                onClick={toggleModels}
                disabled={!supported || modelLocked}
                title={
                  !supported
                    ? "这个 Agent 不支持在对话里切换模型"
                    : claudePlanLocked
                      ? "只读模式（Plan）下 Claude 固定使用 Opus 模型；切回「可改文件」后可切换模型"
                      : modelLocked
                        ? "回复进行中，结束后可切换模型"
                        : "切换当前会话使用的模型"
                }
              >
                <Sparkles size={11} />
                <span className="chat-model-label">
                  {modelInfo?.current || modelLabel || "模型"}
                </span>
                <ChevronDown size={11} />
              </button>
              {modelOpen ? (
                <div className="chat-model-pop" role="dialog" aria-label="切换模型">
                  <div className="chat-model-pop-head">
                    <strong>切换模型</strong>
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => setModelOpen(false)}
                      aria-label="关闭模型列表"
                    >
                      <X size={12} />
                    </button>
                  </div>
                  {modelLoading ? (
                    <div className="chat-model-hint">
                      <Loader2 size={12} className="spin" /> 正在读取可用模型…
                    </div>
                  ) : null}
                  {modelError ? <div className="chat-model-error">{modelError}</div> : null}
                  {modelInfo && modelInfo.models.length > 8 ? (
                    <input
                      className="chat-model-search"
                      value={modelQuery}
                      onChange={(event) => setModelQuery(event.target.value)}
                      placeholder="搜索模型…"
                      autoFocus
                    />
                  ) : null}
                  {modelInfo?.note ? (
                    <div className="chat-model-hint">{modelInfo.note}</div>
                  ) : null}
                  {modelInfo && modelInfo.models.length > 0 ? (
                    <div className="chat-model-list" role="listbox">
                      {filteredModels.map((option) => {
                        const isActive = option.value === modelInfo.selected;
                        const applying = modelSaving === option.value;
                        return (
                          <button
                            type="button"
                            key={option.value}
                            role="option"
                            aria-selected={isActive}
                            className={`chat-model-item${isActive ? " is-active" : ""}`}
                            disabled={Boolean(modelSaving) || modelLocked}
                            onClick={() => void pickModel(option.value)}
                          >
                            <span className="chat-model-item-main">
                              <span className="chat-model-item-label">
                                {option.label}
                                {isActive ? " ✓" : ""}
                              </span>
                              {option.description ? (
                                <span className="chat-model-item-desc">
                                  {option.description}
                                </span>
                              ) : null}
                              {showModelValue(option) ? (
                                <span className="chat-model-item-id mono">
                                  {option.value}
                                </span>
                              ) : null}
                            </span>
                            {applying ? <Loader2 size={12} className="spin" /> : null}
                          </button>
                        );
                      })}
                      {filteredModels.length === 0 ? (
                        <div className="chat-model-hint">没有匹配的模型</div>
                      ) : null}
                    </div>
                  ) : !modelLoading && !modelError && modelInfo ? (
                    <div className="chat-model-hint">这个 Agent 没有提供可切换的模型。</div>
                  ) : null}
                  <div className="chat-model-foot">
                    {claudePlanLocked
                      ? "只读模式（Plan）下 Claude 固定使用 Opus 模型；切回「可改文件」后可切换。"
                      : "切换只影响当前会话；回复进行中需等本轮结束后再切换。"}
                  </div>
                </div>
              ) : null}
            </div>

            {shownControls.map((control) => {
              const opening = optionOpen === control.id;
              const live = activeOption && activeOption.id === control.id ? activeOption : null;
              const disabled =
                !supported ||
                optionLocked ||
                (live ? live.editable === false : false);
              const Icon =
                control.kind === "effort"
                  ? Brain
                  : control.kind === "subagent"
                    ? Users
                    : SlidersHorizontal;
              return (
                <div className="chat-control" key={control.id}>
                  <button
                    type="button"
                    className={`chip chat-model-btn${opening ? " accent" : " muted"}`}
                    onClick={() => toggleOption(control.id)}
                    disabled={disabled}
                    title={
                      !supported
                        ? "这个 Agent 不支持在对话里调整选项"
                        : optionLocked
                          ? "回复进行中，结束后可调整"
                          : control.kind === "subagent"
                            ? "调整当前会话是否允许子 Agent 参与"
                            : control.kind === "effort"
                              ? "调整当前会话的思考强度"
                              : `切换当前会话的${control.label}`
                    }
                  >
                    <Icon size={11} />
                    <span className="chat-model-label">
                      {control.label}：{control.current}
                    </span>
                    <ChevronDown size={11} />
                  </button>
                  {opening ? (
                    <div
                      className="chat-model-pop chat-option-pop"
                      role="dialog"
                      aria-label={`切换${control.label}`}
                    >
                      <div className="chat-model-pop-head">
                        <strong>{control.label}</strong>
                        <button
                          type="button"
                          className="icon-btn"
                          onClick={() => setOptionOpen(null)}
                          aria-label={`关闭${control.label}选项`}
                        >
                          <X size={12} />
                        </button>
                      </div>
                      {modelLoading ? (
                        <div className="chat-model-hint">
                          <Loader2 size={12} className="spin" /> 正在读取可选项…
                        </div>
                      ) : null}
                      {modelError ? <div className="chat-model-error">{modelError}</div> : null}
                      {live ? (
                        <>
                          {live.note ? (
                            <div className="chat-model-hint">{live.note}</div>
                          ) : null}
                          {live.options.length > 8 ? (
                            <input
                              className="chat-model-search"
                              value={optionQuery}
                              onChange={(event) => setOptionQuery(event.target.value)}
                              placeholder={`搜索${live.label}…`}
                              autoFocus
                            />
                          ) : null}
                          {filteredOptionValues.length > 0 ? (
                            <div className="chat-model-list" role="listbox">
                              {filteredOptionValues.map((option) => {
                                const isActive = option.value === live.selected;
                                const applying = optionSaving === option.value;
                                return (
                                  <button
                                    type="button"
                                    key={option.value || "__default"}
                                    role="option"
                                    aria-selected={isActive}
                                    className={`chat-model-item${isActive ? " is-active" : ""}`}
                                    disabled={
                                      Boolean(optionSaving) ||
                                      optionLocked ||
                                      live.editable === false
                                    }
                                    onClick={() => void pickOption(live.id, option.value)}
                                  >
                                    <span className="chat-model-item-main">
                                      <span className="chat-model-item-label">
                                        {option.label}
                                        {isActive ? " ✓" : ""}
                                      </span>
                                      {option.description ? (
                                        <span className="chat-model-item-desc">
                                          {option.description}
                                        </span>
                                      ) : null}
                                      {showModelValue(option) ? (
                                        <span className="chat-model-item-id mono">
                                          {option.value}
                                        </span>
                                      ) : null}
                                    </span>
                                    {applying ? (
                                      <Loader2 size={12} className="spin" />
                                    ) : null}
                                  </button>
                                );
                              })}
                            </div>
                          ) : !modelLoading ? (
                            <div className="chat-model-hint">
                              {filteredOptionValues.length === 0 && optionSearch
                                ? "没有匹配的选项"
                                : "没有可选项"}
                            </div>
                          ) : null}
                          <div className="chat-model-foot">
                            只影响当前会话；回复进行中需等本轮结束后再切换。
                          </div>
                        </>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
          {attachments.length > 0 ? (
            <div className="chat-attachments">
              {attachments.map((path) => (
                <span
                  className="chat-attachment"
                  key={path}
                  title={`${path}（Ctrl+C 复制路径）`}
                  tabIndex={0}
                  onKeyDown={(event) => {
                    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "c") {
                      event.preventDefault();
                      void copyText(path).then((ok) =>
                        notify(ok ? "ok" : "error", ok ? "已复制附件路径" : "复制失败，请重试"),
                      );
                    }
                  }}
                >
                  {fileBaseName(path)}
                  <button
                    onClick={() =>
                      setAttachments((prev) => prev.filter((item) => item !== path))
                    }
                    title="移除"
                  >
                    <X size={10} />
                  </button>
                </span>
              ))}
            </div>
          ) : null}
          <div className="chat-composer-row">
            {terminal ? (
              <span className="chat-term-prompt" aria-hidden>
                ❯
              </span>
            ) : null}
            <button
              className="btn ghost icon-only"
              onClick={() => void pickAttachments()}
              disabled={!supported}
              title="添加附件（PDF / Markdown / HTML / 图片 / 视频等）"
            >
              <Paperclip size={14} />
            </button>
            <textarea
            ref={inputRef}
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={onKeyDown}
            onPaste={intake.onPaste}
            placeholder={
              supported
                ? "发消息给这个会话，Enter 发送；可直接粘贴截图/文件或文件路径"
                : `${session.agent} 暂不支持在 Log Trace 里续聊`
            }
            disabled={!supported}
            rows={2}
          />
          {thinking ? (
            <button
              type="button"
              className="btn chat-stop-btn"
              onClick={() => void stop()}
              disabled={!runId && !remoteRunId}
              title={
                remoteRun && !busy
                  ? "暂停手机端发起的回复"
                  : pending && !runId
                    ? "正在启动 Agent 进程"
                    : "暂停 / 停止本次回复"
              }
              aria-label="暂停回复"
            >
              <Square size={13} fill="currentColor" />
            </button>
          ) : (
            <button
              className="btn primary"
              onClick={() => void send()}
              disabled={!supported || (!input.trim() && attachments.length === 0)}
              title="发送"
            >
              <ArrowUp size={13} /> 发送
            </button>
          )}
          </div>
        </footer>
      </aside>
    </>
  );
}
