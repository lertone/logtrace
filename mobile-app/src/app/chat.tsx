import { Ionicons } from '@expo/vector-icons';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  BackHandler,
  FlatList,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import type { NativeScrollEvent, NativeSyntheticEvent } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { setChatFilesOpener } from '../lib/chat-files-signal';
import { Text } from '../components/Text';
import { Markdown } from '../components/Markdown';
import { AgentBadge, Btn, Card, Chip, EmptyState, Sheet, useToast } from '../components/ui';
import { ConversationsButton } from '../components/ConversationsDrawer';
import { extractArtifacts, fileBaseName } from '../lib/artifacts';
import { downloadArtifactToFile, uploadFileFromUri } from '../lib/file-transfer';
import { markChatSeen } from '../lib/chat-seen';
import { readChatHistory, readSessionCache, writeChatHistory, writeSessionCache } from '../lib/session-cache';
import * as Clipboard from 'expo-clipboard';
import { prettySessionTitle } from '../lib/format';
import * as DocumentPicker from 'expo-document-picker';
import * as Sharing from 'expo-sharing';
import { File, Paths } from 'expo-file-system';
import type { AgentSession, ChatMessage, ChatRunView, ModelOption, SessionModelInfo } from '../lib/types';
import { useApp } from '../lib/store';
import { radius, space, type Palette } from '../lib/theme';

/** 能在 Log Trace 里续聊/新建会话的 CLI，与桌面端 is_chattable 保持一致。 */
const CHAT_AGENTS = [
  { id: 'claude-code', label: 'Claude Code' },
  { id: 'codex', label: 'Codex' },
  { id: 'opencode', label: 'OpenCode' },
  { id: 'copilot-cli', label: 'GitHub Copilot' },
  { id: 'gemini-cli', label: 'Gemini CLI' },
  { id: 'qwen-code', label: 'Qwen Code' },
  { id: 'cursor', label: 'Cursor CLI' },
  { id: 'kimi-cli', label: 'Kimi CLI' },
  { id: 'iflow', label: 'iFlow CLI' },
  { id: 'doubao', label: '豆包 CLI' },
  { id: 'minimax-code', label: 'MiniMax Code' },
  { id: 'qoder-cli', label: 'Qoder CLI' },
  { id: 'codebuddy-code', label: 'CodeBuddy Code' },
  { id: 'trae-cli', label: 'Trae CLI' },
  { id: 'cline', label: 'Cline CLI' },
  { id: 'kilo-code', label: 'Kilo Code CLI' },
  { id: 'auggie', label: 'Augment Code (Auggie)' },
  { id: 'goose', label: 'Goose' },
  { id: 'openhands', label: 'OpenHands' },
];

/** 比较落盘消息与流式正文时忽略空白差异。 */
function compactText(text: string): string {
  return text.replace(/\s+/g, '');
}

/** 手机端的会话续聊：历史只读，回复通过桌面端轮询拿增量。 */
function formatTokens(count: number): string {
  if (count < 1000) return String(count);
  if (count < 1_000_000) return `${(count / 1000).toFixed(1)}k`;
  return `${(count / 1_000_000).toFixed(2)}M`;
}

/** 记住每个会话上次看到的模型显示名，重新进页面时先显示它，点开再刷新。 */
const modelLabelCache = new Map<string, string>();

/** 模型 id 与显示名实质不同才额外展示 id（例如 Claude 的别名）。 */
function showModelValue(option: ModelOption): boolean {
  const normalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');
  return normalize(option.value) !== normalize(option.label);
}


/** 手机端的会话正文：交给 Markdown 渲染，保留长文与代码块折叠。 */
const MessageBody = memo(function MessageBody({
  text,
  color,
  live = false,
}: {
  text: string;
  color: string;
  live?: boolean;
}) {
  return <Markdown text={text} color={color} live={live} />;
});

/**
 * 一条已完成的对话。单独 memo：输入框打字、流式增量刷新时不再重排
 * 整段 Markdown，滑动才不卡。
 */
const TOOL_NOISE_PATTERNS = [
  /^\s*\$\s/,
  /^\s*X\s+(Shell|Search|Read|Write|Edit)/i,
  /^\s*\/Search\b/,
  /^\s*(Get-ChildItem|Set-Content|Add-Content|Remove-Item|Select-Object|Test-Path|New-Item)\b/,
  /"type"\s*:\s*"agent_record"/,
  /(Add-Content|LiteralPath|Select-Object|Get-ChildItem).*ledger\.jsonl/,
  /^\s*Approval check\b/i,
  /session so the user can approve/i,
  /^\s*git (status|diff)\b/,
  /^\s*\[(?:cli-chat|tool|debug)\]/i,
  /^\s*\{"(?:type|sessionId|role|toolUseId|providerData)"\s*:/,
  /^\s*\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/,
];

/** 去掉 ANSI 颜色码、回车覆盖与零宽控制字符，避免手机上出现乱码。 */
function cleanMobileText(text: string): string {
  return text
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\u001b\][^\u0007]*\u0007/g, '')
    .replace(/\[\d{1,2}(?:;\d{1,2})*m/g, '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 把 CLI 回显的命令行/JSON 噪声折叠起来，默认只显示结论和真正的 AI 正文。 */
function splitToolNoise(text: string): { visible: string; hidden: number } {
  const cleanedInput = cleanMobileText(text);
  if (!cleanedInput.includes('\n')) return { visible: cleanedInput, hidden: 0 };
  const lines = cleanedInput.split('\n');
  let hidden = 0;
  const visible = lines.filter((line) => {
    const noise = TOOL_NOISE_PATTERNS.some((pattern) => pattern.test(line));
    if (noise) hidden += 1;
    return !noise;
  });
  if (hidden === 0) return { visible: cleanedInput, hidden: 0 };
  const cleaned = visible.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return { visible: cleaned, hidden };
}

/** 把底层模型的英文报错翻译成能看懂、能处理的中文提示。 */
function friendlyChatError(raw: string): string {
  if (/Exceeded limit on max bytes to request body|BadRequest\.TooLarge|16777216/i.test(raw)) {
    return '这条会话的上下文太大了（历史消息、图片或工具输出累计超过模型 16MB 的请求体上限），模型服务拒绝了本次请求。请新建对话或切换模型后重试。';
  }
  if (/insufficient balance|余额不足|\(1008\)/i.test(raw)) {
    return `账号余额不足：${raw}\n请充值或在 CLI 里切换模型供应商。`;
  }
  if (/Authentication required|auth_required|not logged in|未登录|请先登录|Unauthorized|401/i.test(raw)) {
    return `这个 CLI 尚未登录或登录已过期：${raw}\n请先在电脑端终端登录后重试。`;
  }
  return cleanMobileText(raw);
}

const ChatMessageRow = memo(function ChatMessageRow({
  message,
  agent,
  cwd,
  palette,
  onCopy,
  onArtifact,
}: {
  message: ChatMessage;
  agent: string;
  cwd: string;
  palette: Palette;
  onCopy: (text: string) => void;
  onArtifact: (name: string, path: string) => void;
}) {
  const isUser = message.role === 'user';
  const cleanText = useMemo(() => cleanMobileText(message.text), [message.text]);
  const artifacts = isUser ? [] : extractArtifacts(cleanText, cwd);
  const [raw, setRaw] = useState(false);
  const noise = useMemo(
    () => (isUser ? { visible: cleanText, hidden: 0 } : splitToolNoise(cleanText)),
    [isUser, cleanText],
  );
  const shown = raw ? cleanText : noise.visible;
  return (
    <View style={[styles.msgRow, isUser ? styles.msgRowUser : styles.msgRowAgent]}>
      <View
        style={[
          styles.bubble,
          isUser
            ? { backgroundColor: palette.accentSoft, borderColor: palette.accent }
            : { backgroundColor: palette.surface2, borderColor: palette.border },
        ]}
      >
        <View style={styles.bubbleMeta}>
          <Text style={{ color: palette.faint, fontSize: 9.5 }}>
            {isUser ? '我' : agent}
          </Text>
          <Pressable onPress={() => onCopy(cleanText)} hitSlop={8}>
            <Ionicons name="copy-outline" size={12} color={palette.faint} />
          </Pressable>
        </View>
        {noise.hidden > 0 ? (
          <Pressable onPress={() => setRaw((value) => !value)} hitSlop={6}>
            <Text style={{ color: palette.accent, fontSize: 9.5, marginBottom: 4 }}>
              {raw ? '收起命令行/工具输出' : `已折叠 ${noise.hidden} 行命令行/工具输出，点此展开`}
            </Text>
          </Pressable>
        ) : null}
        {shown ? (
          <MessageBody text={shown} color={palette.text} />
        ) : (
          <Text style={{ color: palette.faint, fontSize: 11.5 }}>（工具执行记录已折叠）</Text>
        )}
        {artifacts.length > 0 ? (
          <View style={styles.artifacts}>
            {artifacts.map((path) => (
              <Pressable
                key={path}
                onPress={() => onArtifact(fileBaseName(path), path)}
                style={[styles.artifact, { borderColor: palette.border }]}
              >
                <Ionicons name="document-outline" size={12} color={palette.muted} />
                <Text numberOfLines={1} style={{ color: palette.text, fontSize: 10.5 }}>
                  {fileBaseName(path)}
                </Text>
              </Pressable>
            ))}
          </View>
        ) : null}
      </View>
    </View>
  );
});

export default function ChatScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { api, palette, online, snapshot, markChatRecent, chatRecent } = useApp();
  const { show } = useToast();
  const [sessions, setSessions] = useState<AgentSession[]>([]);
  const [loading, setLoading] = useState(true);
  const [active, setActive] = useState<AgentSession | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [streamText, setStreamText] = useState('');
  const [tools, setTools] = useState<string[]>([]);
  const [showTools, setShowTools] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // 长时间没有任何增量时给一句提示：多半是 Agent 在电脑端等工具授权。
  const [slow, setSlow] = useState(false);
  const [usage, setUsage] = useState({ input: 0, output: 0 });
  // 会话已有的累计 token（来自桌面端扫描），加上本次打开的增量。
  const [baseTokens, setBaseTokens] = useState(0);
  const [rate, setRate] = useState(0);
  // Android 全屏（edge-to-edge）下窗口不会随输入法缩放，KeyboardAvoidingView
  // 单独用不生效，这里按键盘高度把输入条整体抬起来。
  const [keyboardHeight, setKeyboardHeight] = useState(0);
  // 输入框随内容长高，但最多 120，超出后在框内滚动，避免把对话顶走。
  const [inputHeight, setInputHeight] = useState(42);
  const [newOpen, setNewOpen] = useState(false);
  const [newAgent, setNewAgent] = useState('claude-code');
  const [newProject, setNewProject] = useState('');
  const [attachments, setAttachments] = useState<{ name: string; path: string }[]>([]);
  // 用户上滑离开底部后，流式输出不再把列表拽回底部；打开长对话时先自动贴底。
  const atBottomRef = useRef(true);
  const initialPinRef = useRef(true);
  const pinTokenRef = useRef(0);
  const suppressScrollRef = useRef(false);
  const scrollSuppressTokenRef = useRef(0);
  const [showJump, setShowJump] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [artifact, setArtifact] = useState<{ name: string; path: string } | null>(null);
  const [artifactBusy, setArtifactBusy] = useState(false);
  const [filesOpen, setFilesOpen] = useState(false);
  const [downloading, setDownloading] = useState('');
  const [modelInfo, setModelInfo] = useState<SessionModelInfo | null>(null);
  const [modelOpen, setModelOpen] = useState(false);
  const [modelLoading, setModelLoading] = useState(false);
  const [modelError, setModelError] = useState('');
  const [modelQuery, setModelQuery] = useState('');
  const [modelSaving, setModelSaving] = useState('');
  const [modelLabel, setModelLabel] = useState('');
  const params = useLocalSearchParams<{
    sessionId?: string;
    agentId?: string;
    new?: string;
  }>();
  const scrollRef = useRef<FlatList<ChatMessage> | null>(null);
  const runRef = useRef<{ runId: string; since: number } | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const streamRef = useRef('');
  const toolsRef = useRef<string[]>([]);
  const sessionIdRef = useRef('');
  const startedRef = useRef(0);
  // 当前正在看的会话：异步回调（发送/轮询）回来时如果已经切走，就不要再改界面状态。
  const activeRef = useRef<AgentSession | null>(null);
  // 已经收尾的 run id / 正文：快照慢半拍时避免重复接回已结束的回复。
  const finishedRunRef = useRef('');
  const finishedTextRef = useRef('');
  // 另一端发起回复时的用户消息：流式阶段先对齐，收尾时写进消息列表。
  const activePromptRef = useRef('');
  // 刚由本机完成回复的短窗口内，不让版本号兜底覆盖本地结果。
  const skipRevisionReloadRef = useRef(0);
  // 回读会话文件的令牌：切走会话后旧结果作废。
  const canonicalTokenRef = useRef(0);
  const revisionRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    activeRef.current = active;
  }, [active]);

  const activeMeta = active ? snapshot?.chatSessionMeta?.[`${active.agentId}|${active.id}`] : undefined;
  const activeTitle = active
    ? activeMeta?.alias?.trim() || prettySessionTitle(active.title)
    : '';

  /**
   * 回复结束后重读 Agent 自己的会话文件（唯一真相），给 CLI 落盘留出余量：
   * 没读到本轮正文时自动重试，手机和电脑最终显示同一份历史。
   */
  const reloadCanonical = useCallback(
    (session: AgentSession, expected?: string) => {
      if (!api || !session.source) return;
      const token = ++canonicalTokenRef.current;
      const target = compactText(expected ?? '').slice(-160);
      const delays = [120, 500, 1200, 2400];
      const attempt = (index: number) => {
        if (canonicalTokenRef.current !== token) return;
        const fire = () => {
          if (canonicalTokenRef.current !== token) return;
          if (
            activeRef.current?.id !== session.id ||
            activeRef.current?.agentId !== session.agentId
          ) {
            return;
          }
          api
            .sessionMessages(session.agentId, session.id, session.source, 300)
            .then((list) => {
              if (canonicalTokenRef.current !== token) return;
              if (
                activeRef.current?.id !== session.id ||
                activeRef.current?.agentId !== session.agentId
              ) {
                return;
              }
              // 落盘读取短暂返回空列表时，保留本机缓存/当前正文，不把界面清空。
              const merged = compactText(
                list
                  .filter((item) => item.role === 'assistant')
                  .map((item) => item.text)
                  .join('\n'),
              );
              const missingExpected = Boolean(target) && !merged.includes(target);
              if (missingExpected && index + 1 < delays.length) {
                // CLI 还没把本轮回复落盘：先保留刚显示的正文，等下一次重试再替换。
                attempt(index + 1);
                return;
              }
              if (list.length > 0) {
                setMessages(list);
                void writeChatHistory(session.agentId, session.id, list);
              }
            })
            .catch(() => {
              if (index + 1 < delays.length) attempt(index + 1);
            });
        };
        const delay = delays[index] ?? 0;
        if (delay <= 0) fire();
        else setTimeout(fire, delay);
      };
      attempt(0);
    },
    [api],
  );

  const stopPolling = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
    runRef.current = null;
  }, []);

  // 另一端删除了当前会话：同步退出对话页，避免继续查看已移除的对话。
  useEffect(() => {
    if (!active || !active.id || active.id.startsWith('draft-')) return;
    if (!activeMeta?.hidden) return;
    stopPolling();
    setBusy(false);
    activeRef.current = null;
    setActive(null);
    setMessages([]);
    show('这个对话已在另一端删除', 'info');
  }, [activeMeta?.hidden, active?.agentId, active?.id, stopPolling, show]);

  useEffect(() => () => stopPolling(), [stopPolling]);

  // 切换会话时重置模型选择器，并用缓存里的标签做初始显示。
  useEffect(() => {
    setModelInfo(null);
    setModelOpen(false);
    setModelLoading(false);
    setModelError('');
    setModelQuery('');
    setModelSaving('');
    if (!active) {
      setModelLabel('');
      return;
    }
    const sid = sessionIdRef.current.startsWith('draft-') ? '' : sessionIdRef.current;
    setModelLabel(modelLabelCache.get(`${active.agentId}:${sid}`) ?? '');
  }, [active?.id, active?.agentId]);

  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', (event) => {
      setKeyboardHeight(event.endCoordinates?.height ?? 0);
    });
    const hide = Keyboard.addListener('keyboardDidHide', () => setKeyboardHeight(0));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);

  const loadSessions = useCallback(
    async (fresh = false) => {
      if (!api) return [];
      // 先用本地缓存铺满列表，网络结果回来后再替换，进页面不再白屏等待。
      const cached = await readSessionCache();
      if (cached.length) {
        setSessions((prev) =>
          prev.length ? prev : cached.filter((session) => session.messageCount > 0 || session.source),
        );
      }
      try {
        const list = await api.sessions(60, fresh);
        void writeSessionCache(list);
        setSessions((prev) => [
          ...prev.filter((session) => session.id.startsWith('draft-')),
          ...list,
        ]);
        return list;
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        return [];
      } finally {
        setLoading(false);
      }
    },
    [api],
  );

  // 返回键直接离开对话页，不再退回欢迎页（否则会叠出很多重复页面）。
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (active) {
        stopPolling();
        setBusy(false);
        if (router.canGoBack()) router.back();
        else setActive(null);
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [active, stopPolling, router]);

  // 最近聊过的项目排在最前，新建对话默认也选它，不用在长列表里找。
  const orderedProjects = useMemo(() => {
    const list = snapshot?.projects ?? [];
    const score = (project: (typeof list)[number]) =>
      Math.max(
        chatRecent[project.name] || 0,
        chatRecent[project.id] || 0,
        chatRecent[project.path] || 0,
      );
    return [...list].sort((a, b) => score(b) - score(a));
  }, [snapshot?.projects, chatRecent]);

  // 桌面端正在回复的会话（退出对话页后仍显示状态）。
  const running = useMemo(() => {
    const map = new Map<string, ChatRunView>();
    for (const run of snapshot?.chatRuns ?? []) {
      map.set(`${run.agentId}:${run.sessionId}`, run);
    }
    return map;
  }, [snapshot?.chatRuns]);

  // 任一端正在推进的回复：都接上同一份完整事件流（chat/poll），
  // 结束后重读落盘消息，保证手机和电脑看到同一份结果。
  const desktopRunId = useRef('');
  useEffect(() => {
    if (!active || !api) return;
    const run = running.get(`${active.agentId}:${active.id}`);
    const next = run?.runId ?? '';
    const previous = desktopRunId.current;
    desktopRunId.current = next;
    if (run) {
      if (run.runId === finishedRunRef.current) return;
      if (runRef.current?.runId === run.runId) return;
      // 另一端发起（或快照先到）的回复：重新接上完整事件流。
      finishedRunRef.current = '';
      finishedTextRef.current = '';
      stopPolling();
      streamRef.current = '';
      toolsRef.current = [];
      setStreamText('');
      setTools([]);
      setBusy(true);
      setError('');
      activePromptRef.current = run.prompt?.trim() ?? '';
      runRef.current = { runId: run.runId, since: 0 };
      startedRef.current = Date.now();
      timerRef.current = setTimeout(() => void poll(), 30);
      return;
    }
    if (previous && runRef.current === null) {
      // run 结束但本地还没收到 done（例如切回前台才看到快照）：重读落盘历史兜底。
      setBusy(false);
      streamRef.current = '';
      setStreamText('');
      skipRevisionReloadRef.current = Date.now();
      reloadCanonical(active, finishedTextRef.current);
    }
  }, [running, active, api, reloadCanonical, stopPolling]);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  // 右侧抽屉点「新建对话」时带一个 new 参数进来，直接弹出新建面板。
  const newParamHandled = useRef('');
  useEffect(() => {
    const token = params.new;
    if (!token || newParamHandled.current === token) return;
    if (!snapshot?.projects.length) return;
    newParamHandled.current = token;
    stopPolling();
    setActive(null);
    setNewProject(orderedProjects[0]?.id ?? snapshot.projects[0]?.id ?? '');
    setNewOpen(true);
  }, [params.new, snapshot?.projects, orderedProjects, stopPolling]);

  // 较长一段时间没有增量时提示可能是在等电脑端授权，避免用户以为卡死。
  useEffect(() => {
    if (!busy) {
      setSlow(false);
      return;
    }
    const timer = setTimeout(() => setSlow(true), 25000);
    return () => clearTimeout(timer);
  }, [busy, streamText, tools.length]);

  const openSession = async (session: AgentSession) => {
    if (!api) return;
    stopPolling();
    // 切换会话时把上一个会话的思考状态/流式文本全部清掉，避免串到新会话；
    // 如果新会话自身有正在跑的回复，下面会按 running 映射重新接上。
    setBusy(false);
    setError('');
    desktopRunId.current = '';
    canonicalTokenRef.current += 1;
    finishedRunRef.current = '';
    finishedTextRef.current = '';
    activePromptRef.current = '';
    skipRevisionReloadRef.current = 0;
    activeRef.current = session;
    setActive(session);
    setMessages([]);
    setStreamText('');
    setTools([]);
    setUsage({ input: 0, output: 0 });
    setBaseTokens(session.tokens ?? 0);
    setRate(0);
    streamRef.current = '';
    toolsRef.current = [];
    atBottomRef.current = true;
    initialPinRef.current = true;
    setShowJump(false);
    sessionIdRef.current = session.id.startsWith('draft-') ? '' : session.id;
    markChatRecent([session.project, session.cwd]);
    void markChatSeen([session]);
    if (!session.source) {
      // 新建的草稿会话还没有落盘文件，也没有历史。
      return;
    }
    const isCurrent = () =>
      activeRef.current?.id === session.id &&
      activeRef.current?.agentId === session.agentId;
    try {
      // 先用本机缓存铺满历史，再向电脑读最新内容，长对话打开不空屏。
      const cached = await readChatHistory(session.agentId, session.id);
      if (!isCurrent()) return;
      if (cached.length > 0) setMessages(cached);
      const list = await api.sessionMessages(
        session.agentId,
        session.id,
        session.source,
        300,
      );
      // 历史加载期间已经切到别的会话：不要把旧会话的消息写进当前界面。
      if (!isCurrent()) return;
      if (list.length > 0) {
        setMessages(list);
        void writeChatHistory(session.agentId, session.id, list);
      }
      // 这个会话还在回复（无论是哪一端发起的）：接回完整事件流。
      const run = running.get(`${session.agentId}:${session.id}`);
      if (run) {
        activePromptRef.current = run.prompt?.trim() ?? '';
        runRef.current = { runId: run.runId, since: 0 };
        startedRef.current = Date.now();
        if (run.text) {
          streamRef.current = run.text;
          setStreamText(run.text);
        }
        setBusy(true);
        timerRef.current = setTimeout(() => void poll(), 40);
      }
    } catch (e) {
      if (!isCurrent()) return;
      // 有缓存时离线/读取失败也保留已有记录，只提示错误。
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  // 从全局搜索跳进来时，等会话列表就绪后直接打开命中的会话。
  const focusHandled = useRef('');
  useEffect(() => {
    const targetId = typeof params.sessionId === 'string' ? params.sessionId : '';
    if (!targetId || !sessions.length || focusHandled.current === targetId) return;
    const match = sessions.find(
      (session) =>
        session.id === targetId &&
        (!params.agentId || session.agentId === params.agentId),
    );
    if (match) {
      focusHandled.current = targetId;
      void openSession(match);
    }
  }, [params.sessionId, params.agentId, sessions]);

  // 进入对话页时直接打开最近一个会话，不再停在多余的空白欢迎页。
  const autoOpenedRef = useRef(false);
  useEffect(() => {
    if (autoOpenedRef.current || active || loading) return;
    if (params.sessionId || params.new) return;
    const latest = [...sessions]
      .filter(
        (session) =>
          session.id.startsWith('draft-') ||
          session.messageCount > 0 ||
          session.source,
      )
      .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))[0];
    if (latest) {
      autoOpenedRef.current = true;
      void openSession(latest);
    }
  }, [sessions, loading, active, params.sessionId, params.new]);

  /// 手机端新建会话：选 Agent + 项目，首条消息发送后由桌面创建新 session。
  const startNew = () => {
    const project =
      snapshot?.projects.find((item) => item.id === newProject) ?? snapshot?.projects[0];
    const agent = CHAT_AGENTS.find((item) => item.id === newAgent) ?? CHAT_AGENTS[0];
    stopPolling();
    setNewOpen(false);
    const draft: AgentSession = {
      id: `draft-${Date.now()}`,
      agentId: agent.id,
      agent: agent.label,
      title: '新对话',
      project: project?.name ?? '',
      cwd: project?.path ?? '',
      updatedAt: new Date().toISOString(),
      messageCount: 0,
      source: '',
      tokens: 0,
    };
    // 草稿先进任务栏，发完第一条消息后由 fresh 扫描替换成真实会话。
    setSessions((prev) => [draft, ...prev]);
    setBusy(false);
    setError('');
    desktopRunId.current = '';
    canonicalTokenRef.current += 1;
    finishedRunRef.current = '';
    finishedTextRef.current = '';
    activePromptRef.current = '';
    skipRevisionReloadRef.current = 0;
    activeRef.current = draft;
    setActive(draft);
    setMessages([]);
    setStreamText('');
    setTools([]);
    setUsage({ input: 0, output: 0 });
    setBaseTokens(0);
    setRate(0);
    streamRef.current = '';
    toolsRef.current = [];
    sessionIdRef.current = '';
    atBottomRef.current = true;
    initialPinRef.current = true;
    setShowJump(false);
    markChatRecent([project?.name ?? '', project?.path ?? '']);
  };

  const poll = useCallback(async () => {
    const state = runRef.current;
    if (!state || !api) return;
    try {
      // 长轮询最多等 700ms，有新正文/工具事件时服务端会立刻唤醒返回。
      const result = await api.chatPoll(state.runId, state.since, 700);
      // 等待期间用户切到了别的会话/新建对话：这轮进度不再写进当前界面。
      if (runRef.current !== state) return;
      state.since += result.events.length;
      for (const event of result.events) {
        // 新建会话时，桌面端会在第一个事件里带上真正的 session id。
        if (!sessionIdRef.current && event.sessionId) {
          sessionIdRef.current = event.sessionId;
          setActive((prev) => (prev && !prev.id ? { ...prev, id: event.sessionId } : prev));
        }
        if (event.kind === 'delta') {
          streamRef.current += event.text;
          setStreamText(streamRef.current);
        } else if (event.kind === 'final') {
          streamRef.current = event.text;
          setStreamText(event.text);
        } else if (event.kind === 'tool') {
          toolsRef.current = [...toolsRef.current, event.text];
          setTools(toolsRef.current);
        } else if (event.kind === 'error') {
          setError(friendlyChatError(event.text));
        }
      }
      if (result.done) {
        const text = streamRef.current;
        finishedRunRef.current = state.runId;
        finishedTextRef.current = text;
        skipRevisionReloadRef.current = Date.now();
        const prompt = activePromptRef.current;
        activePromptRef.current = '';
        if (text.trim()) {
          setMessages((prev) => {
            // 落盘历史可能已经先一步刷新进来：同一段回复不重复追加。
            const tail = compactText(text.trim()).slice(-160);
            const recent = prev.slice(-3);
            if (
              tail &&
              recent.some(
                (item) => item.role === 'assistant' && compactText(item.text).includes(tail),
              )
            ) {
              return prev;
            }
            const next = [...prev];
            const last = next[next.length - 1];
            if (prompt && !(last && last.role === 'user' && last.text.trim() === prompt)) {
              next.push({ role: 'user', text: prompt });
            }
            next.push({ role: 'assistant', text: text.trim() });
            return next;
          });
        }
        const tokens = result.events.find((event) => event.kind === 'done');
        if (tokens && (tokens.inputTokens > 0 || tokens.outputTokens > 0)) {
          setUsage((prev) => ({
            input: prev.input + tokens.inputTokens,
            output: prev.output + tokens.outputTokens,
          }));
          const seconds = (Date.now() - startedRef.current) / 1000;
          if (seconds > 0.5) {
            setRate(Math.round(tokens.outputTokens / seconds));
          }
        }
        streamRef.current = '';
        toolsRef.current = [];
        setStreamText('');
        setTools([]);
        setBusy(false);
        stopPolling();
        const finishedTarget = activeRef.current;
        if (finishedTarget && finishedTarget.source) {
          // 已有会话：回读 Agent 自己的会话文件，和电脑端保持同一份历史。
          reloadCanonical(finishedTarget, text);
        }
        // 回复结束立刻重扫，新会话马上出现在任务栏，不用等 30 秒缓存。
        const finishedId = sessionIdRef.current;
        const finishedDraftId = finishedTarget?.id ?? '';
        void loadSessions(true).then((list) => {
          const real = finishedId
            ? list.find((session) => session.id === finishedId)
            : undefined;
          // 重扫期间用户可能已经切到别的会话/新建了草稿，只替换仍停在原会话的界面。
          if (real && activeRef.current?.id === finishedDraftId) {
            // 草稿阶段选过的模型标签迁到真实会话 id 下。
            const cached = modelLabelCache.get(`${real.agentId}:`);
            if (cached) modelLabelCache.set(`${real.agentId}:${real.id}`, cached);
            activeRef.current = real;
            setActive((prev) => (prev?.id.startsWith('draft-') ? real : prev));
            reloadCanonical(real, text);
          }
        });
        return;
      }
      timerRef.current = setTimeout(() => void poll(), 20);
    } catch (e) {
      if (runRef.current !== state) return;
      setError(friendlyChatError(e instanceof Error ? e.message : String(e)));
      setBusy(false);
      stopPolling();
    }
  }, [api, stopPolling, loadSessions, reloadCanonical]);

  // 回到前台：另一台设备可能在后台期间发了消息或完成了回复，
  // 重扫会话列表并重读当前会话文件，避免手机上停留在旧记录。
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active' || !api) return;
      void loadSessions(true);
      const current = activeRef.current;
      if (current && current.source && !runRef.current) {
        reloadCanonical(current);
      }
    });
    return () => sub.remove();
  }, [api, loadSessions, reloadCanonical]);

  // 快照里的对话版本号变化说明另一端产生了新回复；即使 run 已经在两次快照之间
  // 开始又结束，也靠版本号重读会话文件，保证两端消息同步。
  useEffect(() => {
    const revision = snapshot?.chatRevision;
    const previous = revisionRef.current;
    revisionRef.current = revision;
    if (revision === undefined || previous === undefined || revision === previous) return;
    if (!active || !api || busy || runRef.current) return;
    if (Date.now() - skipRevisionReloadRef.current < 2500) return;
    reloadCanonical(active);
  }, [snapshot?.chatRevision, active, api, busy, reloadCanonical]);

  const send = async () => {
    const text = input.trim();
    if ((!text && attachments.length === 0) || !api || !active || busy) return;
    const files = attachments;
    const target = active;
    const targetSessionId = sessionIdRef.current;
    setError('');
    canonicalTokenRef.current += 1;
    finishedRunRef.current = '';
    finishedTextRef.current = '';
    activePromptRef.current = '';
    const echo = files.length
      ? `${text || '（附件）'}\n\n附件：${files.map((item) => item.name).join('、')}`
      : text;
    setMessages((prev) => [...prev, { role: 'user', text: echo }]);
    setInput('');
    setAttachments([]);
    setBusy(true);
    streamRef.current = '';
    toolsRef.current = [];
    setStreamText('');
    setTools([]);
    startedRef.current = Date.now();
    markChatRecent([target.project, target.cwd]);
    try {
      const { runId } = await api.chatSend({
        agentId: target.agentId,
        sessionId: targetSessionId,
        cwd: target.cwd,
        text: text || '请查看附件',
        readOnly: false,
        attachments: files.length ? files.map((item) => item.path) : undefined,
      });
      if (activeRef.current?.id !== target.id || sessionIdRef.current !== targetSessionId) {
        // 发送等待期间已切走：这轮继续在桌面跑，回到原会话时可从快照接回。
        return;
      }
      runRef.current = { runId, since: 0 };
      timerRef.current = setTimeout(() => void poll(), 30);
      // 立刻把这条会话排到最前，退出对话后抽屉/项目列表能一眼找到。
      const nowIso = new Date().toISOString();
      setActive((prev) =>
        prev && prev.id === target.id ? { ...prev, updatedAt: nowIso } : prev,
      );
      setSessions((prev) =>
        prev.map((session) =>
          session.id === target.id ? { ...session, updatedAt: nowIso } : session,
        ),
      );
    } catch (e) {
      if (activeRef.current?.id !== target.id) return;
      setBusy(false);
      const message = friendlyChatError(e instanceof Error ? e.message : String(e));
      setError(message);
      show(message, 'error');
    }
  };

  /// 从手机选文件并上传到电脑；对话里只带路径，不内联正文。
  const pickFiles = async () => {
    if (!api) {
      show('还没有连接桌面端', 'error');
      return;
    }
    try {
      const result = await DocumentPicker.getDocumentAsync({
        multiple: true,
        copyToCacheDirectory: true,
        type: '*/*',
      });
      if (result.canceled || !result.assets.length) return;
      setUploading(true);
      const uploaded: { name: string; path: string }[] = [];
      for (const asset of result.assets) {
        try {
          const info = await uploadFileFromUri(api, {
            name: asset.name || 'file',
            uri: asset.uri,
            size: asset.size,
          });
          uploaded.push({ name: info.name || asset.name || 'file', path: info.path });
        } catch (e) {
          show(e instanceof Error ? e.message : String(e), 'error');
        }
      }
      if (uploaded.length) {
        setAttachments((prev) => [...prev, ...uploaded].slice(0, 10));
      }
    } catch (e) {
      show(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      setUploading(false);
    }
  };

  const copyMessage = useCallback(
    async (text: string) => {
      try {
        await Clipboard.setStringAsync(text);
        show('已复制', 'ok');
      } catch {
        show('复制失败，请长按文本手动复制', 'error');
      }
    },
    [show],
  );

  const copyText = useCallback(
    (text: string) => {
      void copyMessage(text);
    },
    [copyMessage],
  );

  const openArtifact = useCallback((name: string, path: string) => {
    setArtifact({ name, path });
  }, []);

  /** 这段会话里 Agent 产出的全部文件（右侧附件面板）。 */
  const artifacts = useMemo(() => {
    const list: { name: string; path: string }[] = [];
    const seen = new Set<string>();
    const push = (path: string) => {
      if (seen.has(path)) return;
      seen.add(path);
      list.push({ name: fileBaseName(path), path });
    };
    for (const message of messages) {
      if (message.role !== 'assistant') continue;
      extractArtifacts(message.text, active?.cwd ?? '').forEach(push);
    }
    if (streamText) extractArtifacts(streamText, active?.cwd ?? '').forEach(push);
    return list;
  }, [messages, streamText, active?.cwd]);

  // 根布局把「会话内的右滑」转成这个信号，避免在消息列表外包手势抢滚动。
  useEffect(() => {
    if (!active) {
      setChatFilesOpener(null);
      setFilesOpen(false);
      return;
    }
    setChatFilesOpener(() => setFilesOpen(true));
    return () => setChatFilesOpener(null);
  }, [active]);

  /// 模型列表按需读取：点开选择面板时才向桌面端请求（可能拉起常驻会话）。
  const loadModels = async () => {
    if (!api || !active) return;
    setModelLoading(true);
    setModelError('');
    try {
      const info = await api.chatModels({
        agentId: active.agentId,
        sessionId: sessionIdRef.current,
        cwd: active.cwd,
      });
      setModelInfo(info);
      if (info.current) {
        const sid = sessionIdRef.current.startsWith('draft-') ? '' : sessionIdRef.current;
        modelLabelCache.set(`${active.agentId}:${sid}`, info.current);
        setModelLabel(info.current);
      }
    } catch (e) {
      setModelError(e instanceof Error ? e.message : String(e));
    } finally {
      setModelLoading(false);
    }
  };

  const openModels = () => {
    if (!api || !active || busy) return;
    setModelQuery('');
    setModelError('');
    setModelOpen(true);
    void loadModels();
  };

  const pickModel = async (value: string) => {
    if (!api || !active || !modelInfo || modelSaving) return;
    if (value === modelInfo.selected) {
      setModelOpen(false);
      return;
    }
    setModelSaving(value);
    try {
      const info = await api.chatSetModel({
        agentId: active.agentId,
        sessionId: sessionIdRef.current,
        cwd: active.cwd,
        model: value,
      });
      setModelInfo(info);
      if (info.current) {
        const sid = sessionIdRef.current.startsWith('draft-') ? '' : sessionIdRef.current;
        modelLabelCache.set(`${active.agentId}:${sid}`, info.current);
        setModelLabel(info.current);
      }
      const label =
        info.models.find((item) => item.value === info.selected)?.label ||
        info.current ||
        value;
      show(`已切换模型：${label}`, 'ok');
      setModelOpen(false);
    } catch (e) {
      show(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      setModelSaving('');
    }
  };

  /// 下载 Agent 产物到手机缓存，再交给系统分享/保存。
  const downloadFile = async (target: { name: string; path: string }) => {
    if (!api || downloading === target.path) return;
    setDownloading(target.path);
    setArtifactBusy(true);
    try {
      const file = new File(Paths.cache, target.name || fileBaseName(target.path) || 'artifact');
      const info = await downloadArtifactToFile(api, target.path, file, () => {});
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(file.uri, {
          dialogTitle: `保存 ${info.name || target.name}`,
        });
      } else {
        show(`已保存到 ${file.uri}`, 'ok');
      }
    } catch (e) {
      show(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      setArtifactBusy(false);
      setDownloading('');
    }
  };

  /** 程序滚动期间短暂忽略 onScroll 的中间位置，避免自动贴底被误判成用户上滑。 */
  const scrollDown = (animated = true) => {
    const token = ++scrollSuppressTokenRef.current;
    suppressScrollRef.current = true;
    scrollRef.current?.scrollToEnd({ animated });
    setTimeout(
      () => {
        if (scrollSuppressTokenRef.current === token) suppressScrollRef.current = false;
      },
      animated ? 400 : 120,
    );
  };

  /** 只有停留在底部附近时才跟随新内容；上滑阅读时不再被拽回底部。 */
  const handleScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    // 打开长对话时的自动贴底阶段：虚拟列表分批渲染会触发多次中间滚动，
    // 不能把中间位置误判成用户上滑，否则后面的消息就再也贴不到底部。
    if (initialPinRef.current || suppressScrollRef.current) return;
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    const bottom =
      contentSize.height - contentOffset.y - layoutMeasurement.height < 64;
    atBottomRef.current = bottom;
    setShowJump((prev) => (prev === !bottom ? prev : !bottom));
  };

  const jumpToBottom = () => {
    initialPinRef.current = false;
    atBottomRef.current = true;
    setShowJump(false);
    scrollDown(true);
  };

  // 消息插入、缓存铺满或切换会话后，连续几次把列表钉在最底部；
  // 覆盖 FlatList 分批渲染导致的 contentSize 变化，直到用户主动拖动为止。
  useEffect(() => {
    if (!active || loading) return;
    if (!(initialPinRef.current || atBottomRef.current)) return;
    const token = ++pinTokenRef.current;
    const jump = () => {
      if (pinTokenRef.current !== token) return;
      if (!(initialPinRef.current || atBottomRef.current)) return;
      scrollDown(false);
    };
    jump();
    const timers = [50, 160, 360, 760, 1400].map((ms) => setTimeout(jump, ms));
    return () => timers.forEach((timer) => clearTimeout(timer));
  }, [active?.id, active?.agentId, messages.length, loading]);

  // 消息变化时写本机缓存，另一台设备发来的回复回读后也能离线查看。
  useEffect(() => {
    if (!active || !active.id || active.id.startsWith('draft-')) return;
    if (messages.length === 0) return;
    void writeChatHistory(active.agentId, active.id, messages);
  }, [messages, active?.agentId, active?.id]);

  /// 「中断」要把桌面端的 CLI 也停掉，而不只是停止本地轮询。
  const stopChat = async () => {
    const state = runRef.current;
    stopPolling();
    setBusy(false);
    if (state && api) {
      try {
        await api.chatStop(state.runId);
      } catch {
        // 已结束的 run 会被桌面拒绝，忽略即可。
      }
    }
  };

  const modelSearch = modelQuery.trim().toLowerCase();
  const filteredModels = (modelInfo?.models ?? []).filter((option) => {
    if (!modelSearch) return true;
    return `${option.label} ${option.value} ${option.description ?? ''}`
      .toLowerCase()
      .includes(modelSearch);
  });

  if (!active) {
    return (
      <View style={[styles.flex, { backgroundColor: palette.bg }]}>
        <Stack.Screen options={{ title: 'Agent 对话' }} />
        <View style={styles.listBar}>
          <Text numberOfLines={2} style={{ color: palette.faint, fontSize: 11, flex: 1 }}>
            新会话会在电脑上创建，手机端直接接着聊
          </Text>
          <ConversationsButton size={15} />
          <Btn
            title="新建对话"
            icon="add"
            small
            onPress={() => {
              if (!snapshot?.projects.length) {
                show('先在电脑端登记一个项目，再新建会话', 'error');
                return;
              }
              setNewProject(orderedProjects[0]?.id ?? snapshot.projects[0].id);
              setNewOpen(true);
            }}
          />
        </View>
        {loading ? (
          <View style={styles.center}>
            <ActivityIndicator color={palette.accent} />
          </View>
        ) : (
          <Text
            style={{
              color: palette.faint,
              fontSize: 11.5,
              lineHeight: 18,
              paddingHorizontal: space.lg,
              paddingTop: 18,
            }}
          >
            还没有可续聊的会话：点右上角列表按项目切换历史对话，或在电脑上跑一次
            Claude Code、Codex、OpenCode、Copilot、Gemini、Qwen、Cursor、Kimi、iFlow 等再回来。
          </Text>
        )}

        <Sheet visible={newOpen} onClose={() => setNewOpen(false)} title="新建对话">
          <ScrollView
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ paddingBottom: 10 }}
          >
          <Text style={[styles.pickLabel, { color: palette.muted }]}>选择 Agent</Text>
          <View style={styles.pickWrap}>
            {CHAT_AGENTS.map((agent) => {
              const activeAgent = newAgent === agent.id;
              return (
                <Pressable
                  key={agent.id}
                  onPress={() => setNewAgent(agent.id)}
                  style={[
                    styles.pickChip,
                    {
                      backgroundColor: activeAgent ? palette.accent : palette.surface2,
                      borderColor: activeAgent ? palette.accent : palette.border,
                    },
                  ]}
                >
                  <AgentBadge id={agent.id} name={agent.label} size={14} />
                  <Text
                    style={{
                      color: activeAgent ? palette.accentText : palette.muted,
                      fontSize: 11.5,
                      fontWeight: '600',
                    }}
                  >
                    {agent.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <Text style={[styles.pickLabel, { color: palette.muted, marginTop: 14 }]}>
            工作目录（项目）
          </Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false}>
            <View style={styles.pickRow}>
              {orderedProjects.map((project) => {
                const activeProject = newProject === project.id;
                return (
                  <Pressable
                    key={project.id}
                    onPress={() => setNewProject(project.id)}
                    style={[
                      styles.pickChip,
                      {
                        backgroundColor: activeProject ? palette.accent : palette.surface2,
                        borderColor: activeProject ? palette.accent : palette.border,
                      },
                    ]}
                  >
                    <Text
                      style={{
                        color: activeProject ? palette.accentText : palette.muted,
                        fontSize: 11.5,
                        fontWeight: '600',
                      }}
                    >
                      {project.alias || project.name}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </ScrollView>

          <Btn
            title="开始对话"
            onPress={startNew}
            disabled={!newProject}
            style={{ marginTop: 18 }}
          />
          </ScrollView>
        </Sheet>
      </View>
    );
  }

  // 电脑端发起的回复：历史里还没有这条用户消息时，先用 prompt 对齐显示用户气泡。
  const activeRun = running.get(`${active.agentId}:${active.id}`);
  const desktopRun = activeRun && !activeRun.remote ? activeRun : null;
  const remotePrompt = desktopRun?.prompt?.trim() ?? '';
  const lastMessage = messages[messages.length - 1];
  const showRemotePrompt =
    Boolean(remotePrompt) &&
    !(lastMessage && lastMessage.role === 'user' && lastMessage.text.trim() === remotePrompt);

  return (
    <KeyboardAvoidingView
      style={[styles.flex, { backgroundColor: palette.bg }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <Stack.Screen options={{ title: active.agent, headerBackVisible: false }} />
      <View style={[styles.detailHead, { borderBottomColor: palette.border }]}>
        <Pressable
          onPress={() => {
            stopPolling();
            setBusy(false);
            if (router.canGoBack()) router.back();
            else setActive(null);
          }}
          hitSlop={8}
        >
          <Ionicons name="chevron-back" size={20} color={palette.text} />
        </Pressable>
        <View style={{ flex: 1 }}>
          <Text numberOfLines={1} style={[styles.rowTitle, { color: palette.text }]}>
            {activeTitle}
          </Text>
          <Text numberOfLines={1} style={[styles.rowSub, { color: palette.faint }]}>
            {active.agent}
            {active.project ? ` · ${active.project}` : ''}
            {baseTokens + usage.input + usage.output > 0
              ? ` · 本对话 ${formatTokens(baseTokens + usage.input + usage.output)} tok`
              : ''}
            {usage.input > 0 || usage.output > 0
              ? `（本次 ${formatTokens(usage.input)} in / ${formatTokens(usage.output)} out）`
              : ''}
            {rate > 0 ? ` · ${rate} tok/s` : ''}
          </Text>
        </View>
        {busy && <Chip label="回复中" tone="accent" />}
        <Pressable
          onPress={() => setFilesOpen(true)}
          hitSlop={8}
          accessibilityLabel="打开文件附件面板"
          style={{ flexDirection: 'row', alignItems: 'center', gap: 3 }}
        >
          <Ionicons name="folder-open-outline" size={16} color={palette.muted} />
          {artifacts.length > 0 ? (
            <Text style={{ color: palette.faint, fontSize: 9.5 }}>{artifacts.length}</Text>
          ) : null}
        </Pressable>
        <ConversationsButton size={15} style={{ width: 30, height: 30 }} />
      </View>

      <FlatList
        ref={scrollRef}
        data={messages}
        keyExtractor={(item, index) => `${item.role}-${index}`}
        renderItem={({ item }) => (
          <ChatMessageRow
            message={item}
            agent={active.agent}
            cwd={active.cwd}
            palette={palette}
            onCopy={copyText}
            onArtifact={openArtifact}
          />
        )}
        ListFooterComponent={
          <>
            {showRemotePrompt ? (
              <ChatMessageRow
                message={{ role: 'user', text: remotePrompt }}
                agent={active.agent}
                cwd={active.cwd}
                palette={palette}
                onCopy={copyText}
                onArtifact={openArtifact}
              />
            ) : null}
            {(streamText || busy) && (
              <View
                style={[
                  styles.bubble,
                  {
                    alignSelf: 'flex-start',
                    backgroundColor: palette.surface2,
                    borderColor: palette.border,
                  },
                ]}
              >
                {tools.length > 0 ? (
                  <Pressable
                    onPress={() => setShowTools((value) => !value)}
                    hitSlop={6}
                    style={{ marginBottom: 6 }}
                  >
                    <Text style={{ color: palette.accent, fontSize: 10 }}>
                      {showTools ? '收起执行过程' : `执行过程 ${tools.length} 步（点此展开）`}
                    </Text>
                  </Pressable>
                ) : null}
                {showTools && tools.length > 0 ? (
                  <View style={styles.tools}>
                    {tools.map((tool, index) => (
                      <Chip key={`${tool}-${index}`} label={cleanMobileText(tool)} tone="muted" />
                    ))}
                  </View>
                ) : null}
                {streamText ? (
                  splitToolNoise(streamText).visible ? (
                    <MessageBody
                      text={splitToolNoise(streamText).visible}
                      color={palette.text}
                      live
                    />
                  ) : (
                    <Text style={{ color: palette.faint, fontSize: 11.5 }}>
                      （工具执行记录已折叠，回复生成中…）
                    </Text>
                  )
                ) : (
                  <Text style={{ color: palette.text, fontSize: 13, lineHeight: 20 }}>
                    正在思考…
                  </Text>
                )}
                {busy && slow ? (
                  <Text style={{ color: palette.faint, fontSize: 10.5, marginTop: 6 }}>
                    较久没有新内容。如果 Agent 要执行命令，需要到电脑端点「允许」；3 分钟不处理会自动跳过这一步。
                  </Text>
                ) : null}
                {streamText ? (
                  <View style={styles.artifacts}>
                    {extractArtifacts(cleanMobileText(streamText), active.cwd).map((path) => (
                      <Pressable
                        key={path}
                        onPress={() => openArtifact(fileBaseName(path), path)}
                        style={[styles.artifact, { borderColor: palette.border }]}
                      >
                        <Ionicons name="document-outline" size={12} color={palette.muted} />
                        <Text numberOfLines={1} style={{ color: palette.text, fontSize: 10.5 }}>
                          {fileBaseName(path)}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                ) : null}
              </View>
            )}
            {error ? (
              <Text style={{ color: palette.danger, fontSize: 12, lineHeight: 18 }}>{error}</Text>
            ) : null}
          </>
        }
        style={{ flex: 1 }}
        contentContainerStyle={{
          padding: space.lg,
          paddingBottom: insets.bottom + 18,
          gap: 12,
        }}
        onContentSizeChange={() => {
          if (initialPinRef.current || atBottomRef.current) scrollDown(false);
        }}
        onLayout={() => {
          if (initialPinRef.current || atBottomRef.current) scrollDown(false);
        }}
        onScrollBeginDrag={() => {
          initialPinRef.current = false;
        }}
        onScroll={handleScroll}
        scrollEventThrottle={80}
        keyboardShouldPersistTaps="handled"
        initialNumToRender={10}
        maxToRenderPerBatch={8}
        updateCellsBatchingPeriod={40}
        windowSize={7}
        removeClippedSubviews
      />

      {showJump ? (
        <Pressable
          onPress={jumpToBottom}
          accessibilityLabel="回到底部"
          style={[
            styles.jumpBtn,
            { backgroundColor: palette.bgElev, borderColor: palette.border },
          ]}
        >
          <Ionicons name="arrow-down" size={12} color={palette.text} />
          <Text style={{ color: palette.text, fontSize: 10, fontWeight: '600' }}>
            回到底部
          </Text>
        </Pressable>
      ) : null}

      <View
        style={[
          styles.composer,
          {
            borderTopColor: palette.border,
            backgroundColor: palette.bgElev,
            paddingBottom: keyboardHeight > 0 ? 8 : insets.bottom + 8,
            // 输入法上报的高度不含底部导航栏，补上 insets.bottom 才不会压住输入条。
            marginBottom:
              Platform.OS === 'android' && keyboardHeight > 0
                ? keyboardHeight + insets.bottom
                : 0,
          },
        ]}
      >
        <Pressable
          onPress={openModels}
          disabled={!api || busy}
          hitSlop={4}
          style={[
            styles.modelBar,
            {
              borderColor: palette.border,
              backgroundColor: palette.surface,
              opacity: busy ? 0.55 : 1,
            },
          ]}
        >
          <Ionicons name="sparkles-outline" size={12} color={palette.accent} />
          <Text
            numberOfLines={1}
            style={{ color: palette.muted, fontSize: 10.5, flex: 1 }}
          >
            模型 · {modelInfo?.current || modelLabel || '点击选择'}
          </Text>
          {modelLoading ? (
            <ActivityIndicator size="small" color={palette.muted} />
          ) : (
            <Ionicons name="chevron-up" size={12} color={palette.faint} />
          )}
        </Pressable>
        {attachments.length > 0 ? (
          <View style={styles.attachmentsRow}>
            {attachments.map((item) => (
              <View
                key={item.path}
                style={[styles.attachmentChip, { borderColor: palette.border }]}
              >
                <Text numberOfLines={1} style={{ color: palette.text, fontSize: 10.5, maxWidth: 150 }}>
                  {item.name}
                </Text>
                <Pressable
                  hitSlop={6}
                  onPress={() =>
                    setAttachments((prev) => prev.filter((entry) => entry.path !== item.path))
                  }
                >
                  <Ionicons name="close" size={11} color={palette.faint} />
                </Pressable>
              </View>
            ))}
          </View>
        ) : null}
        <View style={styles.composerRow}>
          <Pressable
            onPress={() => void pickFiles()}
            disabled={uploading}
            style={[styles.attachBtn, { borderColor: palette.border }]}
          >
            {uploading ? (
              <ActivityIndicator size="small" color={palette.muted} />
            ) : (
              <Ionicons name="attach" size={18} color={palette.muted} />
            )}
          </Pressable>
          <TextInput
            value={input}
            onChangeText={setInput}
            placeholder="发消息给这个会话"
            placeholderTextColor={palette.faint}
            multiline
            scrollEnabled={inputHeight >= 120}
            onContentSizeChange={(event) => {
              const next = Math.ceil(event.nativeEvent.contentSize.height);
              setInputHeight(Math.min(120, Math.max(42, next)));
            }}
            style={[
              styles.input,
              {
                height: inputHeight,
                backgroundColor: palette.surface,
                borderColor: palette.border,
                color: palette.text,
              },
            ]}
          />
          {busy ? (
            <Btn title="中断" variant="danger" small onPress={() => void stopChat()} />
          ) : (
            <Btn
              title="发送"
              small
              onPress={() => void send()}
              disabled={!input.trim() && attachments.length === 0}
            />
          )}
        </View>
      </View>

      <Sheet visible={modelOpen} onClose={() => setModelOpen(false)} title="切换模型">
        <View style={{ gap: 8 }}>
          {modelInfo && modelInfo.models.length > 8 ? (
            <TextInput
              value={modelQuery}
              onChangeText={setModelQuery}
              placeholder="搜索模型"
              placeholderTextColor={palette.faint}
              autoCapitalize="none"
              autoCorrect={false}
              style={[
                styles.modelSearch,
                {
                  borderColor: palette.border,
                  backgroundColor: palette.surface,
                  color: palette.text,
                },
              ]}
            />
          ) : null}
          {modelLoading ? (
            <View style={styles.modelState}>
              <ActivityIndicator size="small" color={palette.muted} />
              <Text style={{ color: palette.faint, fontSize: 11 }}>正在读取可用模型…</Text>
            </View>
          ) : null}
          {modelError ? (
            <Text style={{ color: palette.danger, fontSize: 11.5, lineHeight: 18 }}>
              {modelError}
            </Text>
          ) : null}
          {modelInfo?.note ? (
            <Text style={{ color: palette.faint, fontSize: 10.5, lineHeight: 16 }}>
              {modelInfo.note}
            </Text>
          ) : null}
          {busy ? (
            <Text style={{ color: palette.faint, fontSize: 10.5 }}>
              回复进行中，结束后可切换模型
            </Text>
          ) : null}
          {modelInfo && modelInfo.models.length > 0 ? (
            <ScrollView style={{ maxHeight: 380 }} keyboardShouldPersistTaps="handled">
              <View style={{ gap: 6 }}>
                {filteredModels.map((option) => {
                  const activeOption = option.value === modelInfo.selected;
                  const applying = modelSaving === option.value;
                  return (
                    <Pressable
                      key={option.value}
                      disabled={Boolean(modelSaving) || busy}
                      onPress={() => void pickModel(option.value)}
                      style={[
                        styles.modelRow,
                        {
                          borderColor: activeOption ? palette.accent : palette.border,
                          backgroundColor: activeOption ? palette.accentSoft : palette.surface,
                          opacity: busy ? 0.6 : 1,
                        },
                      ]}
                    >
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text style={{ color: palette.text, fontSize: 12.5, fontWeight: '600' }}>
                          {option.label}
                        </Text>
                        {option.description ? (
                          <Text
                            style={{
                              color: palette.muted,
                              fontSize: 10.5,
                              lineHeight: 15,
                              marginTop: 2,
                            }}
                          >
                            {option.description}
                          </Text>
                        ) : null}
                        {showModelValue(option) ? (
                          <Text
                            numberOfLines={1}
                            style={{
                              color: palette.faint,
                              fontSize: 9.5,
                              marginTop: 2,
                            }}
                          >
                            {option.value}
                          </Text>
                        ) : null}
                      </View>
                      {applying ? (
                        <ActivityIndicator size="small" color={palette.accent} />
                      ) : activeOption ? (
                        <Ionicons name="checkmark-circle" size={18} color={palette.accent} />
                      ) : null}
                    </Pressable>
                  );
                })}
                {filteredModels.length === 0 ? (
                  <Text style={{ color: palette.faint, fontSize: 11.5 }}>没有匹配的模型</Text>
                ) : null}
              </View>
            </ScrollView>
          ) : !modelLoading && !modelError && modelInfo ? (
            <Text style={{ color: palette.faint, fontSize: 11.5 }}>
              这个 Agent 没有提供可切换的模型。
            </Text>
          ) : null}
          <Text style={{ color: palette.faint, fontSize: 10, lineHeight: 15 }}>
            切换只影响当前会话；回复进行中需等本轮结束后再切换。
          </Text>
        </View>
      </Sheet>

      {filesOpen ? (
        <View style={styles.filesWrap}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setFilesOpen(false)} />
          <View
            style={[
              styles.filesPanel,
              {
                backgroundColor: palette.bgElev,
                borderColor: palette.border,
                paddingBottom: insets.bottom + 14,
              },
            ]}
          >
            <View style={styles.filesHead}>
              <Text style={[styles.rowTitle, { color: palette.text }]}>文件附件</Text>
              <Pressable onPress={() => setFilesOpen(false)} hitSlop={8}>
                <Ionicons name="close" size={16} color={palette.faint} />
              </Pressable>
            </View>
            <Text style={{ color: palette.faint, fontSize: 10.5, lineHeight: 16, marginBottom: 10 }}>
              这段会话里 Agent 产出的文件。右滑可再次打开；下载会交给系统分享，保存到手机。
            </Text>
            {artifacts.length === 0 ? (
              <Text style={{ color: palette.faint, fontSize: 11.5, lineHeight: 19 }}>
                还没有产物文件。可以让 Agent 生成文件后再来看，或在对话输入框里附上本机文件。
              </Text>
            ) : (
              <ScrollView style={{ flex: 1 }} contentContainerStyle={{ gap: 8 }}>
                {artifacts.map((item) => (
                  <View
                    key={item.path}
                    style={[styles.fileRow, { borderColor: palette.border }]}
                  >
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text
                        numberOfLines={1}
                        style={{ color: palette.text, fontSize: 12, fontWeight: '600' }}
                      >
                        {item.name}
                      </Text>
                      <Text numberOfLines={1} style={{ color: palette.faint, fontSize: 9.5 }}>
                        {item.path}
                      </Text>
                    </View>
                    <Pressable
                      onPress={async () => {
                        if (!api) return;
                        try {
                          await api.fileOpen(item.path);
                          show('已在电脑打开', 'ok');
                        } catch (e) {
                          show(e instanceof Error ? e.message : String(e), 'error');
                        }
                      }}
                      style={[styles.fileBtn, { borderColor: palette.border }]}
                    >
                      <Ionicons name="desktop-outline" size={12} color={palette.muted} />
                      <Text style={{ color: palette.muted, fontSize: 10 }}>电脑</Text>
                    </Pressable>
                    <Pressable
                      onPress={() => void downloadFile(item)}
                      disabled={downloading === item.path}
                      style={[styles.fileBtn, { borderColor: palette.accent }]}
                    >
                      {downloading === item.path ? (
                        <ActivityIndicator size="small" color={palette.accent} />
                      ) : (
                        <Ionicons name="download-outline" size={12} color={palette.accent} />
                      )}
                      <Text style={{ color: palette.accent, fontSize: 10 }}>
                        {downloading === item.path ? '下载中…' : '下载'}
                      </Text>
                    </Pressable>
                  </View>
                ))}
              </ScrollView>
            )}
          </View>
        </View>
      ) : null}

      <Sheet visible={!!artifact} onClose={() => setArtifact(null)} title={artifact?.name ?? '产物'}>
        <Text style={{ color: palette.faint, fontSize: 10.5, marginBottom: 10 }} numberOfLines={2}>
          {artifact?.path}
        </Text>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <Btn
            title="在电脑打开"
            small
            onPress={async () => {
              if (!api || !artifact) return;
              try {
                await api.fileOpen(artifact.path);
                show('已在电脑打开', 'ok');
              } catch (e) {
                show(e instanceof Error ? e.message : String(e), 'error');
              }
            }}
          />
          <Btn
            title={artifactBusy ? '下载中…' : '下载到手机'}
            small
            disabled={artifactBusy}
            onPress={() => artifact && void downloadFile(artifact)}
          />
        </View>
        <Text style={{ color: palette.faint, fontSize: 10.5, marginTop: 10, lineHeight: 16 }}>
          下载后会打开系统分享，可保存到文件或相册；超过 15MB 的文件请在电脑端打开。
        </Text>
      </Sheet>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  hint: { fontSize: 11, paddingHorizontal: space.lg, paddingTop: 8, lineHeight: 17 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  rowMain: { flex: 1, minWidth: 0 },
  rowTitle: { fontSize: 13, fontWeight: '600' },
  rowSub: { fontSize: 10.5, marginTop: 2 },
  listBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingHorizontal: space.lg,
    paddingTop: 10,
    paddingBottom: 4,
  },
  pickLabel: { fontSize: 11.5, fontWeight: '700', marginBottom: 8 },
  pickWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  pickRow: { flexDirection: 'row', gap: 7 },
  pickChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: radius.pill,
    borderWidth: 1,
  },
  detailHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderBottomWidth: 1,
  },
  msgRow: { width: '100%', alignItems: 'flex-start' },
  msgRowUser: { alignItems: 'flex-end' },
  msgRowAgent: { alignItems: 'flex-start' },
  bubble: {
    borderWidth: 1,
    borderRadius: radius.md,
    paddingHorizontal: 12,
    paddingVertical: 9,
    maxWidth: '90%',
  },
  tools: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 8 },
  codeBlock: {
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    fontSize: 11.5,
    lineHeight: 17,
    color: '#d7dad9',
    backgroundColor: '#0b0c0d',
    borderRadius: 7,
    paddingHorizontal: 9,
    paddingVertical: 7,
  },
  composer: {
    paddingHorizontal: 12,
    paddingTop: 8,
    borderTopWidth: 1,
    gap: 6,
  },
  modelBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    alignSelf: 'flex-start',
    maxWidth: '100%',
    height: 26,
    paddingHorizontal: 9,
    borderWidth: 1,
    borderRadius: 13,
  },
  modelSearch: {
    height: 36,
    borderWidth: 1,
    borderRadius: 9,
    paddingHorizontal: 10,
    fontSize: 12,
  },
  modelState: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingVertical: 4,
  },
  modelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  jumpBtn: {
    position: 'absolute',
    alignSelf: 'center',
    bottom: 96,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    height: 28,
    paddingHorizontal: 10,
    borderRadius: 14,
    borderWidth: 1,
    zIndex: 20,
  },
  composerRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 8,
  },
  attachBtn: {
    width: 36,
    height: 42,
    borderWidth: 1,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  attachmentsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  attachmentChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    height: 24,
    paddingHorizontal: 8,
    borderWidth: 1,
    borderRadius: 6,
  },
  bubbleMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  artifacts: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 8 },
  artifact: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    height: 26,
    paddingHorizontal: 8,
    borderWidth: 1,
    borderRadius: 6,
    maxWidth: '100%',
  },
  filesWrap: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    flexDirection: 'row',
    justifyContent: 'flex-end',
    zIndex: 30,
  },
  filesPanel: {
    width: '86%',
    maxWidth: 380,
    height: '100%',
    borderLeftWidth: 1,
    paddingHorizontal: 14,
    paddingTop: 16,
  },
  filesHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  fileRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 9,
    paddingVertical: 8,
  },
  fileBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    height: 28,
    paddingHorizontal: 8,
    borderWidth: 1,
    borderRadius: 7,
  },
  manageInput: {
    height: 42,
    borderWidth: 1,
    borderRadius: radius.md,
    paddingHorizontal: 11,
    fontSize: 13,
  },
  input: {
    flex: 1,
    minHeight: 42,
    maxHeight: 120,
    borderWidth: 1,
    borderRadius: radius.md,
    paddingHorizontal: 11,
    paddingVertical: 9,
    fontSize: 13,
  },});
