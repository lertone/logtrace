import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from 'react';
import {
  ActivityIndicator,
  Animated,
  AppState,
  Easing,
  FlatList,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import type {
  NativeScrollEvent,
  NativeSyntheticEvent,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { setChatFilesOpener } from '../../lib/chat-files-signal';
import { setChatOpenHandler } from '../../lib/chat-open-signal';
import { openChatDrawer } from '../../lib/chat-drawer';
import {
  getChatNavHidden,
  setChatNavHidden,
  subscribeChatNavHidden,
} from '../../lib/chat-chrome';
import { Text } from '../../components/Text';
import { Markdown } from '../../components/Markdown';
import { AgentBadge, Btn, Chip, Sheet, useToast } from '../../components/ui';
import { ConversationsButton } from '../../components/ConversationsDrawer';
import { extractArtifacts, fileBaseName } from '../../lib/artifacts';
import { downloadArtifactToFile, uploadFileFromUri } from '../../lib/file-transfer';
import { markChatSeen } from '../../lib/chat-seen';
import { speakReply, stopSpeaking, loadTtsSettings } from '../../lib/tts';
import {
  readChatHistory,
  readChatHistorySync,
  readSessionCache,
  readSessionCacheSync,
  writeChatHistory,
  writeSessionCache,
} from '../../lib/session-cache';
import * as Clipboard from 'expo-clipboard';
import { prettySessionTitle, timeAgo } from '../../lib/format';
import * as DocumentPicker from 'expo-document-picker';
import * as Sharing from 'expo-sharing';
import { File, Paths } from 'expo-file-system';
import type {
  AgentSession,
  ChatMessage,
  ChatPermissionRequest,
  ChatRunView,
  ModelOption,
  SessionModelInfo,
} from '../../lib/types';
import {
  useActions,
  useAgents,
  useApi,
  useChatRevision,
  useChatRuns,
  useChatSessionMeta,
  useMode,
  usePalette,
} from '../../lib/store';
import { monoFont, radius, space, type Palette } from '../../lib/theme';

/** 终端皮肤配色：跟随应用明暗主题切换，暗色接近终端，浅色换成浅灰底 + 深色字。 */
type TermPalette = {
  bg: string;
  panel: string;
  panel2: string;
  tabBar: string;
  tabActive: string;
  border: string;
  border2: string;
  text: string;
  textBright: string;
  text2: string;
  text3: string;
  green: string;
  amber: string;
  red: string;
  blue: string;
  composer: string;
  placeholder: string;
  onGreen: string;
  userBg: string;
  userBorder: string;
  agentLine: string;
  codeBg: string;
};

const TERM_DARK: TermPalette = {
  bg: '#0c0c0c',
  panel: '#131313',
  panel2: '#1a1a1a',
  tabBar: '#1f1f1f',
  tabActive: '#2b2b2b',
  border: '#262626',
  border2: '#363636',
  text: '#d9d9d9',
  textBright: '#f2f2f2',
  text2: '#a9a9a9',
  text3: '#767676',
  green: '#7ee787',
  amber: '#e3b341',
  red: '#ff7b72',
  blue: '#79c0ff',
  composer: '#101010',
  placeholder: '#5c5c5c',
  onGreen: '#0b1a0f',
  userBg: 'rgba(126,231,135,0.07)',
  userBorder: 'rgba(126,231,135,0.28)',
  agentLine: 'rgba(255,255,255,0.10)',
  codeBg: '#0b0c0d',
};

const TERM_LIGHT: TermPalette = {
  bg: '#f6f7f9',
  panel: '#eef0f3',
  panel2: '#e6e9ee',
  tabBar: '#e8ebef',
  tabActive: '#ffffff',
  border: '#d7dbe2',
  border2: '#bfc5cf',
  text: '#1f2328',
  textBright: '#0f1419',
  text2: '#4f5866',
  text3: '#6e7781',
  green: '#1a7f37',
  amber: '#9a6700',
  red: '#cf222e',
  blue: '#0969da',
  composer: '#eef0f3',
  placeholder: '#8b949e',
  onGreen: '#ffffff',
  userBg: 'rgba(26,127,55,0.07)',
  userBorder: 'rgba(26,127,55,0.28)',
  agentLine: 'rgba(15,23,42,0.12)',
  codeBg: '#eef1f5',
};

let TERM: TermPalette = TERM_DARK;

/** 切换主题时重建样式表；组件在下一次渲染读取新的模块级 TERM / styles。 */
function applyTermTheme(mode: string | undefined) {
  const next = mode === 'light' ? TERM_LIGHT : TERM_DARK;
  if (next === TERM) return;
  TERM = next;
  styles = createStyles(next);
}

/** 把日志里的 ISO 时间格式化成 HH:mm（跨天带月日）；解析失败返回空串。 */
function fmtMsgTime(at?: string): string {
  if (!at) return '';
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  if (sameDay) return `${hh}:${mm}`;
  return `${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')} ${hh}:${mm}`;
}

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

/**
 * 模型与参数（思考强度 / 权限模式 / 子 Agent 等）本地缓存：
 * 第一次从电脑读到后落盘，之后打开会话直接用本地副本渲染参数行，
 * 切换模型/开关也先改本地再后台同步，不用每一步都等端到端往返。
 */
const MODEL_INFO_KEY = 'logtrace.chat.modelinfo.v1';
const modelInfoCache = new Map<string, SessionModelInfo>();
let modelInfoCacheLoaded = false;
let modelInfoSaveTimer: ReturnType<typeof setTimeout> | null = null;

function modelInfoKeyOf(agentId: string, sessionId: string): string {
  return `${agentId}:${sessionId || 'draft'}`;
}

function readModelInfoCache(agentId: string, sessionId: string): SessionModelInfo | null {
  return modelInfoCache.get(modelInfoKeyOf(agentId, sessionId)) ?? null;
}

function persistModelInfoCache(): void {
  if (modelInfoSaveTimer) clearTimeout(modelInfoSaveTimer);
  modelInfoSaveTimer = setTimeout(() => {
    modelInfoSaveTimer = null;
    try {
      const payload: Record<string, SessionModelInfo> = {};
      let count = 0;
      for (const [key, value] of modelInfoCache) {
        if (count >= 60) break;
        payload[key] = value;
        count += 1;
      }
      void AsyncStorage.setItem(MODEL_INFO_KEY, JSON.stringify(payload)).catch(() => {});
    } catch {
      // 本地缓存写不进去只影响下次进入时的初始显示。
    }
  }, 200);
}

function saveModelInfoCache(agentId: string, sessionId: string, info: SessionModelInfo | null): void {
  if (!info) return;
  const key = modelInfoKeyOf(agentId, sessionId);
  modelInfoCache.delete(key);
  modelInfoCache.set(key, info);
  persistModelInfoCache();
}

async function loadModelInfoCache(): Promise<void> {
  if (modelInfoCacheLoaded) return;
  modelInfoCacheLoaded = true;
  try {
    const raw = await AsyncStorage.getItem(MODEL_INFO_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, SessionModelInfo>;
    for (const [key, value] of Object.entries(parsed ?? {})) {
      if (value && typeof value === 'object' && !modelInfoCache.has(key)) {
        modelInfoCache.set(key, value);
      }
    }
  } catch {
    // 缓存损坏时忽略，等联网重新读取。
  }
}

/** 模型 id 与显示名实质不同才额外展示 id（例如 Claude 的别名）。 */
function showModelValue(option: ModelOption): boolean {
  const normalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');
  return normalize(option.value) !== normalize(option.label);
}


/** 手机端的会话正文：交给 Markdown 渲染，全文直出不做折叠。 */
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
  const cleaned = cleanMobileText(raw);
  return cleaned.length > 420 ? `${cleaned.slice(0, 420)}…（错误信息过长已截断）` : cleaned;
}

const ChatMessageRow = memo(function ChatMessageRow({
  message,
  agentId,
  agent,
  cwd,
  onCopy,
  onArtifact,
  onRetry,
  canRetry = false,
  onEdit,
  theme,
}: {
  message: ChatMessage;
  agentId?: string;
  agent: string;
  cwd: string;
  onCopy: (text: string) => void;
  onArtifact: (name: string, path: string) => void;
  onRetry?: () => void;
  canRetry?: boolean;
  /** 用户消息：把正文放回输入框修改后重发。 */
  onEdit?: (text: string) => void;
  /** 主题标识：变化时强制 memo 组件重绘，让颜色跟随明暗主题。 */
  theme?: string;
}) {
  void theme;
  const isUser = message.role === 'user';
  const cleanText = useMemo(() => cleanMobileText(message.text), [message.text]);
  const artifacts = isUser ? [] : extractArtifacts(cleanText, cwd);
  const shown = cleanText;
  const time = fmtMsgTime(message.at);

  if (isUser) {
    // 终端提示符风格：绿色 ❯ + 左侧色条 + 淡色底块，和 Agent 回复一眼区分。
    return (
      <View style={styles.termUserRow}>
        <Text style={styles.termPrompt}>❯</Text>
        <View style={styles.termUserBody}>
          <View style={styles.termUserHead}>
            {time ? <Text style={styles.termTime}>{time}</Text> : null}
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginLeft: 'auto' }}>
              <Pressable onPress={() => onCopy(cleanText)} hitSlop={8} accessibilityLabel="复制这条消息">
                <Ionicons name="copy-outline" size={12} color={TERM.text3} />
              </Pressable>
              {onEdit ? (
                <Pressable onPress={() => onEdit(message.text)} hitSlop={8}>
                  <Text style={{ color: TERM.green, fontSize: 10, fontWeight: '700' }}>
                    重新编辑
                  </Text>
                </Pressable>
              ) : null}
            </View>
          </View>
          <MessageBody text={shown} color={TERM.textBright} />
        </View>
      </View>
    );
  }

  return (
    <View style={[styles.msgRow, styles.msgRowAgent]}>
      <AgentBadge id={agentId} name={agent} size={24} />
      <View style={styles.assistantBody}>
        <View style={styles.termAgentHead}>
          <Text style={styles.termAgentName}>{agent}</Text>
          {time ? <Text style={styles.termTime}>{time}</Text> : null}
        </View>
        {shown ? <MessageBody text={shown} color={TERM.text} /> : null}
        {artifacts.length > 0 ? (
          <View style={styles.artifacts}>
            {artifacts.map((path) => (
              <Pressable
                key={path}
                onPress={() => onArtifact(fileBaseName(path), path)}
                style={[styles.artifact, { borderColor: TERM.border }]}
              >
                <Ionicons name="document-outline" size={12} color={TERM.text2} />
                <Text numberOfLines={1} style={{ color: TERM.text, fontSize: 10.5 }}>
                  {fileBaseName(path)}
                </Text>
              </Pressable>
            ))}
          </View>
        ) : null}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Pressable onPress={() => onCopy(cleanText)} hitSlop={8} style={styles.assistantCopy}>
            <Ionicons name="copy-outline" size={12} color={TERM.text3} />
          </Pressable>
          {canRetry && onRetry ? (
            <Pressable onPress={onRetry} hitSlop={6} style={styles.termRetryBtn}>
              <Ionicons name="refresh-outline" size={11} color={TERM.green} />
              <Text style={{ color: TERM.green, fontSize: 10, fontWeight: '700' }}>重试</Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    </View>
  );
});

/** 运行中的跳动省略号：三个点依次上跳，代替一直旋转的圈。 */
function BounceDots({ color, size = 4 }: { color: string; size?: number }) {
  const values = useRef([
    new Animated.Value(0),
    new Animated.Value(0),
    new Animated.Value(0),
  ]).current;
  useEffect(() => {
    const anims = values.map((value, index) =>
      Animated.loop(
        Animated.sequence([
          Animated.delay(index * 140),
          Animated.timing(value, {
            toValue: 1,
            duration: 240,
            easing: Easing.out(Easing.quad),
            useNativeDriver: true,
          }),
          Animated.timing(value, {
            toValue: 0,
            duration: 260,
            easing: Easing.in(Easing.quad),
            useNativeDriver: true,
          }),
          Animated.delay((2 - index) * 140),
        ]),
      ),
    );
    anims.forEach((anim) => anim.start());
    return () => anims.forEach((anim) => anim.stop());
  }, [values]);
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 3, height: size * 3 }}>
      {values.map((value, index) => (
        <Animated.View
          key={index}
          style={{
            width: size,
            height: size,
            borderRadius: size / 2,
            backgroundColor: color,
            opacity: value.interpolate({ inputRange: [0, 1], outputRange: [0.35, 1] }),
            transform: [
              {
                translateY: value.interpolate({ inputRange: [0, 1], outputRange: [0, -size - 1] }),
              },
            ],
          }}
        />
      ))}
    </View>
  );
}

/** 等待确认时的呼吸/跳动图标：用于「抉择 / 授权执行」等需要用户处理的状态。 */
function PulseIcon({
  name,
  size,
  color,
}: {
  name: ComponentProps<typeof Ionicons>['name'];
  size: number;
  color: string;
}) {
  const value = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const anim = Animated.loop(
      Animated.sequence([
        Animated.timing(value, {
          toValue: 1,
          duration: 620,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: true,
        }),
        Animated.timing(value, {
          toValue: 0,
          duration: 620,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: true,
        }),
      ]),
    );
    anim.start();
    return () => anim.stop();
  }, [value]);
  return (
    <Animated.View
      style={{
        opacity: value.interpolate({ inputRange: [0, 1], outputRange: [0.55, 1] }),
        transform: [
          { scale: value.interpolate({ inputRange: [0, 1], outputRange: [0.88, 1.16] }) },
        ],
      }}
    >
      <Ionicons name={name} size={size} color={color} />
    </Animated.View>
  );
}

type ChatTab = { tabId: string; session: AgentSession };

/**
 * 单个终端会话页：保留原有的历史加载、流式轮询、模型/参数、审批、文件传输逻辑，
 * 外观改成终端风格；由外层 ChatScreen 的横向分页容器挂载，左右滑即可切换标签。
 */
function ChatSessionPane({
  session,
  isActive,
  onSessionReplaced,
  refreshSessions,
  onRemoveSelf,
  onWaitingChange,
  onBusyChange,
}: {
  session: AgentSession;
  /** 是否是当前正在看的标签页（只有当前页注册文件面板入口）。 */
  isActive: boolean;
  /** 草稿拿到真实会话后回写父级标签。 */
  onSessionReplaced: (next: AgentSession) => void;
  /** 回复结束后重扫会话列表。 */
  refreshSessions: (fresh?: boolean) => Promise<AgentSession[]>;
  onRemoveSelf: () => void;
  onWaitingChange: (waiting: boolean) => void;
  /** 当前标签是否在回复中，用于顶部标签的运行指示动效。 */
  onBusyChange: (busy: boolean) => void;
}) {
  const insets = useSafeAreaInsets();
  const api = useApi();
  const palette = usePalette();
  const mode = useMode();
  const chatRuns = useChatRuns();
  const chatRevision = useChatRevision();
  const chatSessionMeta = useChatSessionMeta();
  const { markChatRecent } = useActions();
  applyTermTheme(mode);
  const { show } = useToast();
  const active = session;
  // 底部导航栏是否被参数行的「全屏」开关隐藏：隐藏时输入条补上系统底部安全区。
  const [navHidden, setNavHidden] = useState(getChatNavHidden());
  useEffect(() => subscribeChatNavHidden(setNavHidden), []);
  const toggleFullscreen = () => setChatNavHidden(!navHidden);
  const [messages, setMessages] = useState<ChatMessage[]>(() =>
    readChatHistorySync(session.agentId, session.id),
  );
  const [input, setInput] = useState(
    () => readDraft(session.agentId, session.id)?.input ?? '',
  );
  const [streamText, setStreamText] = useState('');
  const [tools, setTools] = useState<string[]>([]);
  const [showTools, setShowTools] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // 长时间没有任何增量时给一句提示：多半是 Agent 在电脑端等工具授权。
  const [slow, setSlow] = useState(false);
  const [usage, setUsage] = useState({ input: 0, output: 0 });
  // 会话已有的累计 token（来自桌面端扫描），加上本次打开的增量。
  const [baseTokens, setBaseTokens] = useState(session.tokens ?? 0);
  const [rate, setRate] = useState(0);
  // Android 全屏（edge-to-edge）下窗口不会随输入法缩放，KeyboardAvoidingView
  // 单独用不生效，这里按键盘高度把输入条整体抬起来。
  const [keyboardHeight, setKeyboardHeight] = useState(0);
  // 输入框随内容长高，但最多 120，超出后在框内滚动，避免把对话顶走。
  const [inputHeight, setInputHeight] = useState(42);
  const [attachments, setAttachments] = useState<{ name: string; path: string }[]>(
    () => readDraft(session.agentId, session.id)?.attachments ?? [],
  );
  const restoringDraftRef = useRef(false);
  const inputValueRef = useRef(input);
  inputValueRef.current = input;
  const attachmentsValueRef = useRef(attachments);
  attachmentsValueRef.current = attachments;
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
  const [modelInfo, setModelInfo] = useState<SessionModelInfo | null>(() =>
    readModelInfoCache(session.agentId, session.id),
  );
  const modelInfoRef = useRef(modelInfo);
  modelInfoRef.current = modelInfo;
  // 乐观修改的序号：只有最后一次修改的响应才允许覆盖本地状态。
  const modelSeqRef = useRef(0);
  const dismissedPermissionRef = useRef('');
  const [modelOpen, setModelOpen] = useState(false);
  const [modelLoading, setModelLoading] = useState(false);
  const [modelError, setModelError] = useState('');
  const [modelQuery, setModelQuery] = useState('');
  const [modelSaving, setModelSaving] = useState('');
  const [modelLabel, setModelLabel] = useState(
    () =>
      readModelInfoCache(session.agentId, session.id)?.current ||
      modelLabelCache.get(`${session.agentId}:${session.id}`) ||
      '',
  );
  const [optionSaving, setOptionSaving] = useState('');
  // 桌面端转来的工具审批 / Agent 提问（手机端也能直接点允许或选答案）。
  const [permission, setPermission] = useState<ChatPermissionRequest | null>(null);
  const [permissionBusy, setPermissionBusy] = useState('');
  const permissionBusyRef = useRef(false);
  const [questionPicked, setQuestionPicked] = useState<Record<string, string[]>>({});
  const [questionOther, setQuestionOther] = useState('');
  const scrollRef = useRef<FlatList<ChatMessage> | null>(null);
  const runRef = useRef<{ runId: string; since: number } | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 只有当前标签才向电脑拉历史：后台标签先读本机缓存，切过去再联网，打开对话不再同时拉起多个会话。
  const isActiveRef = useRef(isActive);
  isActiveRef.current = isActive;
  const mountedRef = useRef(true);
  useEffect(
    () => () => {
      mountedRef.current = false;
    },
    [],
  );
  const remoteLoadedRef = useRef(false);
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const sendTextRef = useRef<
    (text: string, files: { name: string; path: string }[], fromComposer: boolean) => Promise<void>
  >(async () => {});
  const streamRef = useRef('');
  const toolsRef = useRef<string[]>([]);
  const sessionIdRef = useRef(session.id.startsWith('draft-') ? '' : session.id);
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

  // 首次挂载：把本地保存的草稿读进来（如果用户还没开始输入）；之后输入/附件变化实时保存。
  useEffect(() => {
    let alive = true;
    void loadDraftsFromStorage().then(() => {
      if (!alive) return;
      const draft = readDraft(session.agentId, session.id);
      if (!draft) return;
      if (inputValueRef.current || attachmentsValueRef.current.length > 0) return;
      restoringDraftRef.current = true;
      setInput(draft.input);
      setAttachments(draft.attachments);
      setTimeout(() => {
        restoringDraftRef.current = false;
      }, 0);
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.agentId, session.id]);

  useEffect(() => {
    if (restoringDraftRef.current) return;
    saveDraft(session.agentId, session.id, input, attachments);
  }, [input, attachments, session.agentId, session.id]);

  const activeMeta = active ? chatSessionMeta[`${active.agentId}|${active.id}`] : undefined;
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
    setMessages([]);
    show('这个对话已在另一端删除', 'info');
    onRemoveSelf();
  }, [activeMeta?.hidden, active?.agentId, active?.id, stopPolling, show, onRemoveSelf]);

  useEffect(() => () => stopPolling(), [stopPolling]);

  // 切换会话时重置模型选择器，并先用本地缓存里的模型/参数做初始显示。
  useEffect(() => {
    const cached = active ? readModelInfoCache(active.agentId, active.id) : null;
    modelSeqRef.current += 1;
    setModelInfo(cached);
    setModelOpen(false);
    setModelLoading(false);
    setModelError('');
    setModelQuery('');
    setModelSaving('');
    setOptionSaving('');
    setPermission(null);
    dismissedPermissionRef.current = '';
    setPermissionBusy('');
    permissionBusyRef.current = false;
    setQuestionPicked({});
    setQuestionOther('');
    if (!active) {
      setModelLabel('');
      return;
    }
    const sid = sessionIdRef.current.startsWith('draft-') ? '' : sessionIdRef.current;
    setModelLabel(cached?.current || modelLabelCache.get(`${active.agentId}:${sid}`) || '');
  }, [active?.id, active?.agentId]);

  // 首次挂载：把落盘的模型/参数缓存读进内存，已有缓存时参数行直接可用。
  useEffect(() => {
    let alive = true;
    void loadModelInfoCache().then(() => {
      if (!alive) return;
      const current = activeRef.current;
      if (!current || modelInfoRef.current) return;
      const cached = readModelInfoCache(current.agentId, current.id);
      if (!cached) return;
      setModelInfo(cached);
      if (cached.current) setModelLabel(cached.current);
    });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    setQuestionPicked({});
    setQuestionOther('');
  }, [permission?.permissionId]);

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

  const loadSessions = refreshSessions;

  // 桌面端正在回复的会话（退出对话页后仍显示状态）。
  const running = useMemo(() => {
    const map = new Map<string, ChatRunView>();
    for (const run of chatRuns) {
      map.set(`${run.agentId}:${run.sessionId}`, run);
    }
    return map;
  }, [chatRuns]);
  const runningRef = useRef(running);
  runningRef.current = running;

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

  // 首次挂载：先用本机缓存铺满历史，长对话打开不空屏；联网拉最新放到 isActive 之后。
  useEffect(() => {
    if (!api) return;
    const current = session;
    markChatRecent([current.project, current.cwd]);
    void markChatSeen([current]);
    if (!current.source) return;
    let cancelled = false;
    (async () => {
      try {
        const cached = await readChatHistory(current.agentId, current.id);
        if (cancelled) return;
        // 同步内存缓存已经铺过就不重复覆盖。
        if (cached.length > 0) setMessages((prev) => (prev.length > 0 ? prev : cached));
      } catch {
        // 缓存读不出来就等联网拉取。
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 较长一段时间没有增量时提示可能是在等电脑端授权，避免用户以为卡死。
  useEffect(() => {
    if (!busy) {
      setSlow(false);
      return;
    }
    const timer = setTimeout(() => setSlow(true), 25000);
    return () => clearTimeout(timer);
  }, [busy, streamText, tools.length]);

  const poll = useCallback(async () => {
    const state = runRef.current;
    if (!state || !api) return;
    try {
      // 长轮询最多等 700ms，有新正文/工具事件时服务端会立刻唤醒返回。
      const result = await api.chatPoll(state.runId, state.since, 700);
      // 等待期间用户切到了别的会话/新建对话：这轮进度不再写进当前界面。
      if (runRef.current !== state) return;
      state.since += result.events.length;
      // 服务端把桌面端的工具审批 / 提问一起带回来：只显示当前会话的那一条。
      const pendingPermissions = result.permissions ?? [];
      const currentActive = activeRef.current;
      const sidNow = sessionIdRef.current.startsWith('draft-') ? '' : sessionIdRef.current;
      const relevantPermissions = pendingPermissions.filter((item) => {
        if (!currentActive || item.agentId !== currentActive.agentId) return false;
        if (item.sessionId && sidNow && item.sessionId !== sidNow) return false;
        // 已经点过允许/拒绝的那一条：桌面端还没处理完时不要又弹回来。
        if (item.permissionId === dismissedPermissionRef.current) return false;
        return true;
      });
      setPermission((prev) => {
        if (prev && relevantPermissions.some((item) => item.permissionId === prev.permissionId)) {
          return prev;
        }
        if (relevantPermissions.length > 0) return relevantPermissions[0];
        return prev && !permissionBusyRef.current ? null : prev;
      });
      for (const event of result.events) {
        // 新建会话时，桌面端会在第一个事件里带上真正的 session id。
        if (!sessionIdRef.current && event.sessionId) {
          sessionIdRef.current = event.sessionId;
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
          // 回复结束：按 TTS 开关朗读回复（与电脑端共用同一套开关逻辑）。
          speakReply(text);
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
        setPermission(null);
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
            // 草稿阶段选过的模型标签与参数缓存迁到真实会话 id 下。
            const cached = modelLabelCache.get(`${real.agentId}:`);
            if (cached) modelLabelCache.set(`${real.agentId}:${real.id}`, cached);
            if (modelInfoRef.current) {
              saveModelInfoCache(real.agentId, real.id, modelInfoRef.current);
            }
            activeRef.current = real;
            onSessionReplaced(real);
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
  }, [api, stopPolling, loadSessions, reloadCanonical, onSessionReplaced]);

  // 当前标签第一次激活时再向电脑拉最新历史；后台标签只用本机缓存，
  // 打开对话时不再同时向电脑请求多个会话（豆包等 ACP 会话尤其慢）。
  // 网络抖动先静默重试，多次失败才显示可点击的「重试」提示，不再甩一大段红色报错。
  const remoteLoadSeqRef = useRef(0);
  const loadRemoteHistory = useCallback(
    (current: AgentSession, attempt = 0) => {
      if (!api || !current.source) return;
      const seq = ++remoteLoadSeqRef.current;
      const alive = () => mountedRef.current && remoteLoadSeqRef.current === seq;
      (async () => {
        try {
          const list = await api.sessionMessages(current.agentId, current.id, current.source, 300);
          if (!alive()) return;
          if (list.length > 0) {
            setMessages(list);
            void writeChatHistory(current.agentId, current.id, list);
          }
          setError((prev) => (prev.startsWith('消息同步失败') ? '' : prev));
          const run = runningRef.current.get(`${current.agentId}:${current.id}`);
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
        } catch {
          if (!alive()) return;
          if (attempt < 2) {
            setTimeout(() => {
              if (alive()) loadRemoteHistory(current, attempt + 1);
            }, 1500 * (attempt + 1));
            return;
          }
          setError('消息同步失败，点此重试');
        }
      })();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [api],
  );

  useEffect(() => {
    if (!isActive || !api || !session.source || remoteLoadedRef.current) return;
    remoteLoadedRef.current = true;
    loadRemoteHistory(activeRef.current ?? session);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isActive, api, session.agentId, session.id, session.source, loadRemoteHistory]);

  // 回到前台：另一台设备可能在后台期间发了消息或完成了回复，
  // 只重读当前正在看的会话，后台标签不跟着发请求。
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active' || !api) return;
      void loadSessions(true);
      if (!isActiveRef.current) return;
      const current = activeRef.current;
      if (current && current.source && !runRef.current) {
        reloadCanonical(current);
      }
    });
    return () => sub.remove();
  }, [api, loadSessions, reloadCanonical]);

  // 快照里的对话版本号变化说明另一端产生了新回复；只有当前标签需要兜底重读。
  useEffect(() => {
    const revision = chatRevision;
    const previous = revisionRef.current;
    revisionRef.current = revision;
    if (revision === undefined || previous === undefined || revision === previous) return;
    if (!isActiveRef.current || !active || !api || busy || runRef.current) return;
    if (Date.now() - skipRevisionReloadRef.current < 2500) return;
    reloadCanonical(active);
  }, [chatRevision, active, api, busy, reloadCanonical]);

  const sendText = async (
    rawText: string,
    files: { name: string; path: string }[],
    fromComposer: boolean,
  ) => {
    const text = rawText.trim();
    if ((!text && files.length === 0) || !api || !active || busy) return;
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
    setMessages((prev) => [
      ...prev,
      { role: 'user', text: echo, at: new Date().toISOString() },
    ]);
    if (fromComposer) {
      setInput('');
      setAttachments([]);
      saveDraft(active.agentId, active.id, '', []);
    }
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
      onSessionReplaced({ ...target, updatedAt: nowIso });
    } catch (e) {
      if (activeRef.current?.id !== target.id) return;
      setBusy(false);
      const message = friendlyChatError(e instanceof Error ? e.message : String(e));
      setError(message);
      show(message, 'error');
    }
  };

  sendTextRef.current = sendText;
  const send = async () => {
    await sendText(input, attachments, true);
  };

  const lastUserText = (() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i].role === 'user') return messages[i].text;
    }
    return '';
  })();
  // 稳定回调：避免每次快照/状态刷新都让 memo 化的消息行全部重绘。
  const retryLast = useCallback(() => {
    if (busyRef.current) return;
    const list = messagesRef.current;
    let last = '';
    for (let i = list.length - 1; i >= 0; i -= 1) {
      if (list[i].role === 'user') {
        last = list[i].text;
        break;
      }
    }
    if (last) void sendTextRef.current(last, [], false);
  }, []);
  const editMessage = useCallback((text: string) => {
    if (busyRef.current) return;
    setInput(text);
  }, []);

  /** 重启会话：停掉当前回复、清空临时状态并重新读取 CLI 落盘的历史。 */
  const restartSession = async () => {
    if (busy) await stopChat();
    setError('');
    setStreamText('');
    streamRef.current = '';
    setTools([]);
    toolsRef.current = [];
    setBusy(false);
    if (active?.source) {
      reloadCanonical(active);
      show('已重新读取会话历史，下一条消息会重新连接 CLI', 'ok');
    } else {
      setMessages([]);
      show('已清空当前草稿', 'ok');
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

  // 只有当前正在看的标签页接管「打开文件面板」入口。
  useEffect(() => {
    if (!isActive) {
      setFilesOpen(false);
      // 切到别的会话/标签时停掉正在朗读的 TTS，避免声音串到新会话。
      stopSpeaking();
      return;
    }
    setChatFilesOpener(() => setFilesOpen(true));
    return () => setChatFilesOpener(null);
  }, [isActive]);

  // 进入页面时加载 TTS 开关（手机本地存储，与电脑端开关独立）。
  useEffect(() => {
    void loadTtsSettings();
  }, []);

  // 后台标签页收到工具审批时，让顶部标签亮起等待标记。
  const onWaitingChangeRef = useRef(onWaitingChange);
  onWaitingChangeRef.current = onWaitingChange;
  useEffect(() => {
    onWaitingChangeRef.current(Boolean(permission));
  }, [permission]);
  useEffect(() => () => onWaitingChangeRef.current(false), []);

  // 运行指示：标签条上的转圈动画跟着本页的回复状态走。
  const onBusyChangeRef = useRef(onBusyChange);
  onBusyChangeRef.current = onBusyChange;
  useEffect(() => {
    onBusyChangeRef.current(busy);
  }, [busy]);
  useEffect(() => () => onBusyChangeRef.current(false), []);

  /// 模型列表按需读取：先用本地缓存立即渲染，再后台向桌面端拉最新（可能拉起常驻会话）。
  const loadModels = async (silent = false) => {
    if (!api || !active) return;
    const seq = modelSeqRef.current;
    if (!modelInfoRef.current && !silent) setModelLoading(true);
    setModelError('');
    try {
      const info = await api.chatModels({
        agentId: active.agentId,
        sessionId: sessionIdRef.current,
        cwd: active.cwd,
      });
      // 读取期间用户已经改过模型/开关：不要用旧结果盖掉本地的乐观状态（也不要覆盖缓存）。
      if (modelSeqRef.current !== seq) return;
      saveModelInfoCache(active.agentId, sessionIdRef.current || active.id, info);
      setModelInfo(info);
      if (info.current) {
        const sid = sessionIdRef.current.startsWith('draft-') ? '' : sessionIdRef.current;
        modelLabelCache.set(`${active.agentId}:${sid}`, info.current);
        setModelLabel(info.current);
      }
    } catch (e) {
      if (!modelInfoRef.current) setModelError(e instanceof Error ? e.message : String(e));
    } finally {
      setModelLoading(false);
    }
  };

  const openModels = () => {
    if (!api || !active || busy) return;
    setModelQuery('');
    setModelError('');
    setModelOpen(true);
    // 有缓存就秒开面板，刷新放后台；没有缓存才显示加载中。
    const cached = modelInfoRef.current ?? readModelInfoCache(active.agentId, active.id);
    if (cached) {
      if (!modelInfoRef.current) setModelInfo(cached);
      setModelLoading(false);
      void loadModels(true);
    } else {
      void loadModels();
    }
  };

  // 不再在打开标签时自动拉起 CLI 探测模型：多标签分页会同时挂载多个会话，
  // 豆包等 ACP CLI 每次握手都要数秒，反复探测会把桌面端拖到「未响应」。
  // 参数胶囊先用本地缓存显示，点开模型面板时才真正读取。

  const pickModel = async (value: string) => {
    const current = modelInfoRef.current;
    if (!api || !active || !current || busy) return;
    if (value === current.selected) {
      setModelOpen(false);
      return;
    }
    const prev = current;
    const prevLabel = modelLabel;
    const sid = sessionIdRef.current.startsWith('draft-') ? '' : sessionIdRef.current;
    const label = current.models.find((item) => item.value === value)?.label || value;
    const seq = ++modelSeqRef.current;
    // 先改本地界面并落盘缓存，面板立刻收起；真正同步到桌面端放到后台。
    const optimistic: SessionModelInfo = { ...current, selected: value, current: label };
    setModelInfo(optimistic);
    modelInfoRef.current = optimistic;
    setModelLabel(label);
    modelLabelCache.set(`${active.agentId}:${sid}`, label);
    saveModelInfoCache(active.agentId, sessionIdRef.current || active.id, optimistic);
    setModelOpen(false);
    show(`已切换模型：${label}`, 'ok');
    setModelSaving(value);
    try {
      const info = await api.chatSetModel({
        agentId: active.agentId,
        sessionId: sessionIdRef.current,
        cwd: active.cwd,
        model: value,
      });
      saveModelInfoCache(active.agentId, sessionIdRef.current || active.id, info);
      if (modelSeqRef.current === seq) {
        setModelInfo(info);
        if (info.current) {
          modelLabelCache.set(`${active.agentId}:${sid}`, info.current);
          setModelLabel(info.current);
        }
      }
    } catch (e) {
      if (modelSeqRef.current === seq) {
        setModelInfo(prev);
        modelInfoRef.current = prev;
        setModelLabel(prevLabel);
        saveModelInfoCache(active.agentId, sessionIdRef.current || active.id, prev);
        show(e instanceof Error ? e.message : String(e), 'error');
      }
    } finally {
      if (modelSeqRef.current === seq) setModelSaving('');
    }
  };

  /** 切换当前会话的思考强度 / 权限模式 / 子 Agent / ACP 原生选项。 */
  const pickOption = async (optionId: string, value: string) => {
    const current = modelInfoRef.current;
    if (!api || !active || !current) return;
    const control = current.options?.find((item) => item.id === optionId);
    if (!control || control.selected === value) return;
    const prev = current;
    const seq = ++modelSeqRef.current;
    // 先改本地选项并落盘缓存，桌面端同步放后台；失败再回滚。
    const optimistic: SessionModelInfo = {
      ...current,
      options: current.options?.map((item) =>
        item.id === optionId ? { ...item, selected: value } : item,
      ),
    };
    setModelInfo(optimistic);
    modelInfoRef.current = optimistic;
    saveModelInfoCache(active.agentId, sessionIdRef.current || active.id, optimistic);
    const pickedLabel =
      control.options.find((option) => option.value === value)?.label || value || '默认';
    show(`已设置${control.label || '选项'}：${pickedLabel}`, 'ok');
    setOptionSaving(`${optionId}:${value}`);
    try {
      const info = await api.chatSetOption({
        agentId: active.agentId,
        sessionId: sessionIdRef.current,
        cwd: active.cwd,
        optionId,
        value,
      });
      saveModelInfoCache(active.agentId, sessionIdRef.current || active.id, info);
      if (modelSeqRef.current === seq) {
        setModelInfo(info);
        modelInfoRef.current = info;
      }
    } catch (e) {
      if (modelSeqRef.current === seq) {
        setModelInfo(prev);
        modelInfoRef.current = prev;
        saveModelInfoCache(active.agentId, sessionIdRef.current || active.id, prev);
        show(e instanceof Error ? e.message : String(e), 'error');
      }
    } finally {
      if (modelSeqRef.current === seq) setOptionSaving('');
    }
  };

  /** 回复桌面端转过来的工具审批 / Agent 提问：先收起面板，后台同步，失败再放回来重试。 */
  const resolvePermission = async (optionId: string) => {
    const current = permission;
    if (!api || !current || permissionBusyRef.current) return;
    permissionBusyRef.current = true;
    dismissedPermissionRef.current = current.permissionId;
    setPermissionBusy(optionId);
    setPermission(null);
    try {
      await api.chatResolvePermission(current.permissionId, optionId);
      // 桌面端已受理；留几秒宽限期，避免在途的旧轮询把刚点过的那条又带回来。
      setTimeout(() => {
        if (dismissedPermissionRef.current === current.permissionId) {
          dismissedPermissionRef.current = '';
        }
      }, 4000);
    } catch (e) {
      if (dismissedPermissionRef.current === current.permissionId) {
        dismissedPermissionRef.current = '';
      }
      setPermission(current);
      show(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      permissionBusyRef.current = false;
      setPermissionBusy('');
    }
  };

  const submitQuestionAnswers = async () => {
    const current = permission;
    if (!current?.questions?.length) return;
    const answers: Record<string, string | string[]> = {};
    const free = questionOther.trim();
    for (const question of current.questions) {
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
      show('请选择一个选项或填写补充说明', 'info');
      return;
    }
    await resolvePermission(JSON.stringify({ answers, response: free }));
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
    if (!active) return;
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
  }, [active?.id, active?.agentId, messages.length]);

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

// 电脑端发起的回复：历史里还没有这条用户消息时，先用 prompt 对齐显示用户气泡。
  const activeRun = running.get(`${active.agentId}:${active.id}`);
  const desktopRun = activeRun && !activeRun.remote ? activeRun : null;
  const remotePrompt = desktopRun?.prompt?.trim() ?? '';
  const lastMessage = messages[messages.length - 1];
  const showRemotePrompt =
    Boolean(remotePrompt) &&
    !(lastMessage && lastMessage.role === 'user' && lastMessage.text.trim() === remotePrompt);

  // 参数胶囊一行排下：模型 + 最多两个最常用的选项（思考强度 / 权限优先），其余收进 +N。
  const optionList = useMemo(() => {
    const list = [...(modelInfo?.options ?? [])];
    const score = (option: { id: string; label: string }) =>
      option.id.includes('effort') || option.label.includes('思考')
        ? 0
        : option.id.includes('permission') || option.label.includes('权限')
          ? 1
          : 2;
    return list.sort((a, b) => score(a) - score(b));
  }, [modelInfo?.options]);
  const visibleOptions = optionList.slice(0, 2);
  const extraOptions = Math.max(0, optionList.length - visibleOptions.length);

  return (
    <KeyboardAvoidingView
      style={[styles.flex, { backgroundColor: TERM.bg }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <View style={styles.termStatus}>
        <View style={styles.termStatusMain}>
          <Text numberOfLines={1} style={styles.termStatusTitle}>
            {active.agent}
            {active.project ? ` · ${active.project}` : ''}
            {baseTokens + usage.input + usage.output > 0
              ? ` · ${formatTokens(baseTokens + usage.input + usage.output)} tok`
              : ''}
            {rate > 0 ? ` · ${rate} tok/s` : ''}
          </Text>
          <Text numberOfLines={1} style={styles.termStatusSub}>
            {active.cwd || activeTitle}
          </Text>
        </View>
        {busy ? (
          <View style={styles.termBusy}>
            <ActivityIndicator
              size="small"
              color={TERM.green}
              style={{ transform: [{ scale: 0.55 }], marginRight: -4 }}
            />
            <Text style={{ color: TERM.green, fontSize: 10, fontWeight: '700' }}>回复中</Text>
          </View>
        ) : null}
        <Pressable
          onPress={() => void restartSession()}
          hitSlop={8}
          accessibilityLabel="重启会话"
          style={styles.termFileBtn}
        >
          <Ionicons name="refresh-outline" size={15} color={TERM.text2} />
        </Pressable>
        <Pressable
          onPress={() => setFilesOpen(true)}
          hitSlop={8}
          accessibilityLabel="打开文件附件面板"
          style={styles.termFileBtn}
        >
          <Ionicons name="folder-open-outline" size={16} color={TERM.text2} />
          {artifacts.length > 0 ? (
            <Text style={{ color: TERM.green, fontSize: 9.5, fontWeight: '700' }}>
              {artifacts.length}
            </Text>
          ) : null}
        </Pressable>
      </View>

      <FlatList
        ref={scrollRef}
        data={messages}
        extraData={`${mode}:${busy}:${lastUserText}`}
        keyExtractor={(item, index) => `${item.role}-${index}`}
        renderItem={({ item, index }) => (
          <ChatMessageRow
            message={item}
            agentId={active.agentId}
            agent={active.agent}
            cwd={active.cwd}
            onCopy={copyText}
            onArtifact={openArtifact}
            onEdit={editMessage}
            onRetry={retryLast}
            canRetry={
              index === messages.length - 1 &&
              item.role !== 'user' &&
              !busy &&
              Boolean(lastUserText)
            }
            theme={mode}
          />
        )}
        ListHeaderComponent={
          messages.length === 0 && !streamText && !busy ? (
            <View style={styles.termWelcome}>
              <AgentBadge id={active.agentId} name={active.agent} size={48} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.termWelcomeTitle}>{active.agent}</Text>
                <Text style={styles.termWelcomeSub}>
                  {modelInfo?.current || modelLabel || 'CLI 对话'}
                </Text>
                <Text numberOfLines={1} style={styles.termWelcomeSub}>
                  {active.cwd || '用户主目录'}
                </Text>
              </View>
              <Text style={styles.termWelcomeHint}>
                <Text style={{ color: TERM.green, fontWeight: '700' }}>❯ </Text>
                输入消息开始对话，Enter 发送；可直接在下方上传文件给电脑端 Agent 读取。
              </Text>
            </View>
          ) : undefined
        }
        ListFooterComponent={
          <>
            {showRemotePrompt ? (
              <ChatMessageRow
                message={{ role: 'user', text: remotePrompt }}
                agentId={active.agentId}
                agent={active.agent}
                cwd={active.cwd}
                onCopy={copyText}
                onArtifact={openArtifact}
                theme={mode}
              />
            ) : null}
            {(streamText || busy) && (
              <View style={styles.termStreaming}>
                {tools.length > 0 ? (
                  <Pressable
                    onPress={() => setShowTools((value) => !value)}
                    hitSlop={6}
                    style={styles.stepsHead}
                  >
                    <View style={styles.stepsDot} />
                    <Text style={styles.stepsTitle}>
                      {busy && !streamText ? '正在执行' : '执行过程'} · {tools.length} 步
                    </Text>
                    {!showTools ? (
                      <Text numberOfLines={1} style={styles.stepsLatest}>
                        {cleanMobileText(tools[tools.length - 1] ?? '')}
                      </Text>
                    ) : (
                      <Text style={styles.stepsToggle}>收起</Text>
                    )}
                  </Pressable>
                ) : null}
                {showTools && tools.length > 0 ? (
                  <View style={styles.stepList}>
                    {tools.map((tool, index) => (
                      <View key={`${tool}-${index}`} style={styles.stepLine}>
                        <Text style={styles.stepIndex}>
                          {String(index + 1).padStart(2, '0')}
                        </Text>
                        <Text style={styles.stepLabel}>{cleanMobileText(tool)}</Text>
                      </View>
                    ))}
                  </View>
                ) : null}
                {streamText ? (
                  <MessageBody
                    text={cleanMobileText(streamText)}
                    color={TERM.text}
                    live
                  />
                ) : (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <BounceDots color={TERM.green} />
                    <Text style={{ color: TERM.text2, fontSize: 12 }}>正在运行…</Text>
                  </View>
                )}
                {busy && slow ? (
                  <Text style={{ color: TERM.text3, fontSize: 10.5, marginTop: 6, lineHeight: 16 }}>
                    较久没有新内容。如果 Agent 要执行命令，需要到电脑端点「允许」；3 分钟不处理会自动跳过这一步。
                  </Text>
                ) : null}
                {streamText ? (
                  <View style={styles.artifacts}>
                    {extractArtifacts(cleanMobileText(streamText), active.cwd).map((path) => (
                      <Pressable
                        key={path}
                        onPress={() => openArtifact(fileBaseName(path), path)}
                        style={[styles.artifact, { borderColor: TERM.border }]}
                      >
                        <Ionicons name="document-outline" size={12} color={TERM.text2} />
                        <Text numberOfLines={1} style={{ color: TERM.text, fontSize: 10.5 }}>
                          {fileBaseName(path)}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                ) : null}
              </View>
            )}
            {error ? (
              error.startsWith('消息同步失败') ? (
                <Pressable
                  onPress={() => {
                    setError('');
                    const current = activeRef.current ?? session;
                    if (current) loadRemoteHistory(current);
                  }}
                  style={[styles.syncNotice, { borderColor: TERM.border, backgroundColor: TERM.panel }]}
                >
                  <Ionicons name="cloud-offline-outline" size={13} color={TERM.amber} />
                  <Text style={{ color: TERM.amber, fontSize: 11.5, flex: 1 }}>最新消息同步失败</Text>
                  <Text style={{ color: TERM.green, fontSize: 11.5, fontWeight: '700' }}>重试</Text>
                </Pressable>
              ) : (
                <Pressable
                  onPress={() => setError('')}
                  style={[styles.errorNotice, { borderColor: TERM.red, backgroundColor: TERM.panel }]}
                  accessibilityLabel="关闭错误提示"
                >
                  <Text style={{ color: TERM.red, fontSize: 12, lineHeight: 18, flex: 1 }}>
                    {error}
                  </Text>
                  <Ionicons name="close" size={14} color={TERM.red} />
                </Pressable>
              )
            ) : null}
            {busy && !permission ? (
              <View style={styles.runStatus}>
                <Text style={styles.runStatusText}>正在运行</Text>
                <BounceDots color={TERM.green} />
              </View>
            ) : null}
            {permission && isActive ? (
              <View style={[styles.runStatus, styles.waitStatus]}>
                <PulseIcon name="help-circle" size={15} color={TERM.amber} />
                <Text style={{ color: TERM.amber, fontSize: 11.5, fontWeight: '700' }}>
                  等待你的确认
                </Text>
              </View>
            ) : null}
          </>
        }
        style={{ flex: 1, backgroundColor: TERM.bg }}
        contentContainerStyle={{
          paddingHorizontal: 12,
          paddingTop: 10,
          paddingBottom: 12,
          gap: 10,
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
        initialNumToRender={8}
        maxToRenderPerBatch={6}
        updateCellsBatchingPeriod={40}
        windowSize={5}
        removeClippedSubviews
      />

      {showJump ? (
        <Pressable
          onPress={jumpToBottom}
          accessibilityLabel="回到底部"
          style={[
            styles.jumpBtn,
            { backgroundColor: TERM.panel2, borderColor: TERM.border2 },
          ]}
        >
          <Ionicons name="arrow-down" size={12} color={TERM.text} />
          <Text style={{ color: TERM.text, fontSize: 10, fontWeight: '600' }}>
            回到底部
          </Text>
        </Pressable>
      ) : null}

      <View
        style={[
          styles.composer,
          {
            borderTopColor: TERM.border,
            backgroundColor: TERM.composer,
            paddingBottom: navHidden ? Math.max(insets.bottom, 8) + 2 : 6,
            // 输入法上报的高度不含底部导航栏，补上 insets.bottom 才不会压住输入条。
            marginBottom:
              Platform.OS === 'android' && keyboardHeight > 0
                ? keyboardHeight + insets.bottom
                : 0,
          },
        ]}
      >
        <View style={styles.paramRow}>
          <Pressable
            onPress={openModels}
            disabled={!api || busy}
            hitSlop={4}
            style={[
              styles.paramChip,
              {
                borderColor: TERM.border,
                backgroundColor: TERM.panel2,
                opacity: busy ? 0.55 : 1,
              },
            ]}
          >
            <Ionicons name="cube-outline" size={12} color={TERM.green} />
            <Text
              numberOfLines={1}
              ellipsizeMode="tail"
              style={[styles.paramChipText, { color: TERM.text }]}
            >
              {modelInfo?.current || modelLabel || '选择模型'}
            </Text>
            {modelLoading ? (
              <ActivityIndicator size="small" color={TERM.text2} />
            ) : (
              <Ionicons name="chevron-up" size={11} color={TERM.text3} />
            )}
          </Pressable>
          {visibleOptions.map((option) => {
            const selected =
              option.options.find((item) => item.value === option.selected)?.label ||
              option.selected ||
              '默认';
            const isEffort = option.id.includes('effort') || option.label.includes('思考');
            const isPermission =
              option.id.includes('permission') || option.label.includes('权限');
            const label = isEffort ? `${option.label}：${selected}` : selected;
            const icon = isEffort
              ? 'bulb-outline'
              : isPermission
                ? 'shield-checkmark-outline'
                : 'options-outline';
            return (
              <Pressable
                key={option.id}
                onPress={openModels}
                disabled={!api || busy}
                hitSlop={4}
                style={[
                  styles.paramChip,
                  {
                    borderColor: TERM.border,
                    backgroundColor: TERM.panel2,
                    opacity: busy ? 0.55 : 1,
                  },
                ]}
              >
                <Ionicons name={icon as never} size={12} color={TERM.text2} />
                <Text
                  numberOfLines={1}
                  ellipsizeMode="tail"
                  style={[styles.paramChipText, { color: TERM.text2 }]}
                >
                  {label}
                </Text>
              </Pressable>
            );
          })}
          {extraOptions > 0 ? (
            <Pressable
              onPress={openModels}
              disabled={!api || busy}
              hitSlop={4}
              style={[
                styles.paramChip,
                styles.paramChipMore,
                {
                  borderColor: TERM.border,
                  backgroundColor: TERM.panel2,
                  opacity: busy ? 0.55 : 1,
                },
              ]}
            >
              <Text numberOfLines={1} style={[styles.paramChipText, { color: TERM.text2 }]}>
                +{extraOptions}
              </Text>
            </Pressable>
          ) : null}
          <Pressable
            onPress={toggleFullscreen}
            hitSlop={6}
            accessibilityRole="switch"
            accessibilityState={{ checked: navHidden }}
            accessibilityLabel={navHidden ? '退出全屏，恢复底部导航栏' : '全屏显示，隐藏底部导航栏'}
            style={[
              styles.paramChip,
              styles.paramChipFull,
              {
                borderColor: navHidden ? TERM.green : TERM.border,
                backgroundColor: navHidden ? TERM.userBg : TERM.panel2,
              },
            ]}
          >
            <Ionicons
              name={navHidden ? 'contract-outline' : 'expand-outline'}
              size={13}
              color={navHidden ? TERM.green : TERM.text2}
            />
            <Text
              numberOfLines={1}
              style={[styles.paramChipText, { color: navHidden ? TERM.green : TERM.text2 }]}
            >
              {navHidden ? '退出' : '全屏'}
            </Text>
          </Pressable>
        </View>
        {attachments.length > 0 ? (
          <View style={styles.attachmentsRow}>
            {attachments.map((item) => (
              <View
                key={item.path}
                style={[styles.attachmentChip, { borderColor: TERM.border }]}
              >
                <Text numberOfLines={1} style={{ color: TERM.text, fontSize: 10.5, maxWidth: 150 }}>
                  {item.name}
                </Text>
                <Pressable
                  hitSlop={6}
                  onPress={() =>
                    setAttachments((prev) => prev.filter((entry) => entry.path !== item.path))
                  }
                >
                  <Ionicons name="close" size={11} color={TERM.text3} />
                </Pressable>
              </View>
            ))}
          </View>
        ) : null}
        <View style={styles.termComposerRow}>
          <Text style={styles.termPrompt} aria-hidden>
            ❯
          </Text>
          <Pressable
            onPress={() => void pickFiles()}
            disabled={uploading}
            hitSlop={6}
            style={styles.termAttachBtn}
          >
            {uploading ? (
              <ActivityIndicator size="small" color={TERM.text2} />
            ) : (
              <Ionicons name="attach" size={19} color={TERM.text3} />
            )}
          </Pressable>
          <TextInput
            value={input}
            onChangeText={setInput}
            placeholder="输入消息，Enter 发送…"
            placeholderTextColor={TERM.placeholder}
            multiline
            scrollEnabled={inputHeight >= 120}
            onContentSizeChange={(event) => {
              const next = Math.ceil(event.nativeEvent.contentSize.height);
              setInputHeight(Math.min(120, Math.max(36, next)));
            }}
            style={[styles.termInput, { height: inputHeight }]}
          />
          {busy ? (
            <Pressable
              onPress={() => void stopChat()}
              style={[styles.termSendBtn, { backgroundColor: TERM.red }]}
              accessibilityLabel="中断回复"
            >
              <Ionicons name="stop" size={15} color={TERM.onGreen} />
            </Pressable>
          ) : (
            <Pressable
              onPress={() => void send()}
              disabled={!input.trim() && attachments.length === 0}
              style={[
                styles.termSendBtn,
                {
                  backgroundColor: TERM.green,
                  opacity: !input.trim() && attachments.length === 0 ? 0.35 : 1,
                },
              ]}
              accessibilityLabel="发送"
            >
              <Ionicons name="arrow-up" size={17} color={TERM.onGreen} />
            </Pressable>
          )}
        </View>
      </View>

      <Sheet visible={modelOpen} onClose={() => setModelOpen(false)} title="模型与参数">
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
                      disabled={busy}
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
          {(modelInfo?.options ?? []).length > 0 ? (
            <ScrollView
              style={{ maxHeight: 300 }}
              nestedScrollEnabled
              keyboardShouldPersistTaps="handled"
            >
              <View style={{ gap: 12 }}>
                {(modelInfo?.options ?? []).map((control) => (
                  <View key={control.id}>
                    <Text style={{ color: palette.text, fontSize: 12, fontWeight: '700' }}>
                      {control.label}
                    </Text>
                    {control.note ? (
                      <Text style={{ color: palette.faint, fontSize: 10.5, lineHeight: 15, marginTop: 2 }}>
                        {control.note}
                      </Text>
                    ) : null}
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                      {control.options.map((option) => {
                        const active = option.value === control.selected;
                        const applying = optionSaving === `${control.id}:${option.value}`;
                        return (
                          <Pressable
                            key={option.value || '__default'}
                            disabled={busy || control.editable === false}
                            onPress={() => void pickOption(control.id, option.value)}
                            style={[
                              styles.optionChip,
                              {
                                borderColor: active ? palette.accent : palette.border,
                                backgroundColor: active ? palette.accentSoft : palette.surface,
                                opacity: busy || control.editable === false ? 0.6 : 1,
                              },
                            ]}
                          >
                            <Text
                              style={{
                                color: active ? palette.accent : palette.text,
                                fontSize: 11,
                                fontWeight: '600',
                              }}
                            >
                              {option.label}
                            </Text>
                            {applying ? (
                              <ActivityIndicator size="small" color={palette.accent} />
                            ) : null}
                          </Pressable>
                        );
                      })}
                    </View>
                  </View>
                ))}
              </View>
            </ScrollView>
          ) : null}
          <Text style={{ color: palette.faint, fontSize: 10, lineHeight: 15 }}>
            模型和参数只影响当前会话；回复进行中需等本轮结束后再切换。
          </Text>
        </View>
      </Sheet>

      <Sheet
        visible={Boolean(permission) && isActive}
        onClose={() => {
          // 审批必须明确选择允许或拒绝；超时由桌面端自动取消。
        }}
        title={permission?.title || 'Agent 需要你的确认'}
      >
        {permission ? (
          <ScrollView
            style={{ maxHeight: 430 }}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ paddingBottom: 8, gap: 10 }}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <PulseIcon
                name={permission.questions?.length ? 'help-circle' : 'shield-checkmark'}
                size={15}
                color={palette.warn}
              />
              <Text style={{ color: palette.warn, fontSize: 11, fontWeight: '700' }}>
                {permission.questions?.length ? '需要你做一个选择' : '等待你的授权'}
              </Text>
            </View>
            {permission.questions && permission.questions.length > 0 ? (
              <>
                {permission.questions.map((question) => {
                  const picked = questionPicked[question.id] ?? [];
                  return (
                    <View key={question.id} style={{ gap: 6 }}>
                      {question.header ? (
                        <Text style={{ color: palette.faint, fontSize: 10 }}>
                          {question.header}
                        </Text>
                      ) : null}
                      <Text
                        style={{
                          color: palette.text,
                          fontSize: 12.5,
                          fontWeight: '600',
                          lineHeight: 18,
                        }}
                      >
                        {question.question}
                      </Text>
                      <View style={{ gap: 6 }}>
                        {(question.options ?? []).map((option) => {
                          const active = picked.includes(option.label);
                          return (
                            <Pressable
                              key={option.label}
                              disabled={Boolean(permissionBusy)}
                              onPress={() =>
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
                              style={[
                                styles.questionOption,
                                {
                                  borderColor: active ? palette.accent : palette.border,
                                  backgroundColor: active ? palette.accentSoft : palette.surface,
                                },
                              ]}
                            >
                              <Text
                                style={{
                                  color: active ? palette.accent : palette.text,
                                  fontSize: 12,
                                  fontWeight: active ? '700' : '600',
                                }}
                              >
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
                            </Pressable>
                          );
                        })}
                      </View>
                    </View>
                  );
                })}
                <TextInput
                  value={questionOther}
                  onChangeText={setQuestionOther}
                  placeholder="其他补充（可选）"
                  placeholderTextColor={palette.faint}
                  style={[
                    styles.questionInput,
                    {
                      borderColor: palette.border,
                      backgroundColor: palette.surface,
                      color: palette.text,
                    },
                  ]}
                />
                <Btn
                  title={permissionBusy ? '正在提交…' : '提交回答'}
                  small
                  disabled={Boolean(permissionBusy)}
                  onPress={() => void submitQuestionAnswers()}
                />
              </>
            ) : (
              <>
                <Text style={{ color: palette.muted, fontSize: 11.5, lineHeight: 17 }}>
                  {permission.detail || 'Agent 请求执行工具或操作，请选择允许或拒绝。'}
                </Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 }}>
                  {(permission.options ?? []).map((option) => {
                    const reject = (option.kind || '').startsWith('reject');
                    return (
                      <Btn
                        key={option.optionId}
                        title={
                          permissionBusy === option.optionId
                            ? '处理中…'
                            : option.name || option.optionId
                        }
                        small
                        variant={reject ? 'ghost' : undefined}
                        disabled={Boolean(permissionBusy)}
                        onPress={() => void resolvePermission(option.optionId)}
                      />
                    );
                  })}
                </View>
              </>
            )}
          </ScrollView>
        ) : null}
      </Sheet>

      {filesOpen ? (
        <View style={styles.filesWrap}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setFilesOpen(false)} />
          <View
            style={[
              styles.filesPanel,
              {
                backgroundColor: TERM.panel,
                borderColor: TERM.border,
                paddingBottom: 14,
              },
            ]}
          >
            <View style={styles.filesHead}>
              <Text style={[styles.rowTitle, { color: TERM.text }]}>文件附件</Text>
              <Pressable onPress={() => setFilesOpen(false)} hitSlop={8}>
                <Ionicons name="close" size={16} color={TERM.text3} />
              </Pressable>
            </View>
            <Text style={{ color: TERM.text3, fontSize: 10.5, lineHeight: 16, marginBottom: 10 }}>
              这段会话里 Agent 产出的文件。点「电脑」让电脑直接打开；点「下载」保存到手机。
            </Text>
            {artifacts.length === 0 ? (
              <Text style={{ color: TERM.text3, fontSize: 11.5, lineHeight: 19 }}>
                还没有产物文件。可以让 Agent 生成文件后再来看，或在对话输入框里附上本机文件。
              </Text>
            ) : (
              <ScrollView style={{ flex: 1 }} contentContainerStyle={{ gap: 8 }}>
                {artifacts.map((item) => (
                  <View
                    key={item.path}
                    style={[styles.fileRow, { borderColor: TERM.border }]}
                  >
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text
                        numberOfLines={1}
                        style={{ color: TERM.text, fontSize: 12, fontWeight: '600' }}
                      >
                        {item.name}
                      </Text>
                      <Text numberOfLines={1} style={{ color: TERM.text3, fontSize: 9.5 }}>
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
                      style={[styles.fileBtn, { borderColor: TERM.border2 }]}
                    >
                      <Ionicons name="desktop-outline" size={12} color={TERM.text2} />
                      <Text style={{ color: TERM.text2, fontSize: 10 }}>电脑</Text>
                    </Pressable>
                    <Pressable
                      onPress={() => void downloadFile(item)}
                      disabled={downloading === item.path}
                      style={[styles.fileBtn, { borderColor: TERM.green }]}
                    >
                      {downloading === item.path ? (
                        <ActivityIndicator size="small" color={TERM.green} />
                      ) : (
                        <Ionicons name="download-outline" size={12} color={TERM.green} />
                      )}
                      <Text style={{ color: TERM.green, fontSize: 10 }}>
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

const TABS_KEY = 'logtrace.chat.tabs.v1';

/**
 * 已打开标签的进程内缓存：重新进入对话页（或切回底部「对话」导航）时同步恢复，
 * 不再先渲染落地页/第一页再跳到上次的标签。
 */
let chatTabsMemory: { tabs: ChatTab[]; activeIndex: number } | null = null;

/**
 * 手机端 Agent 终端：顶部像终端一样横向排开多个会话标签，
 * 内容区用横向分页，左右滑屏直接切换标签；没有标签时显示开始新对话与最近对话。
 */
export default function ChatScreen() {
  const insets = useSafeAreaInsets();
  const { width: windowWidth } = useWindowDimensions();
  const api = useApi();
  const palette = usePalette();
  const mode = useMode();
  const chatRuns = useChatRuns();
  const agents = useAgents();
  const chatSessionMeta = useChatSessionMeta();
  applyTermTheme(mode);
  const router = useRouter();
  const params = useLocalSearchParams<{
    sessionId?: string;
    agentId?: string;
    new?: string;
    t?: string;
  }>();
  const [sessions, setSessions] = useState<AgentSession[]>(
    () => readSessionCacheSync() ?? [],
  );
  const [loading, setLoading] = useState(() => readSessionCacheSync() === null);
  const [tabs, setTabs] = useState<ChatTab[]>(() => chatTabsMemory?.tabs ?? []);
  const [activeIndex, setActiveIndex] = useState(() => chatTabsMemory?.activeIndex ?? 0);
  const [hydrated, setHydrated] = useState(() => chatTabsMemory !== null);
  const [newOpen, setNewOpen] = useState(false);
  const [tabMenu, setTabMenu] = useState(false);
  const [waiting, setWaiting] = useState<Record<string, boolean>>({});
  const [busyTabs, setBusyTabs] = useState<Record<string, boolean>>({});
  const [pageWidth, setPageWidth] = useState(windowWidth);
  const pagerRef = useRef<FlatList<ChatTab>>(null);
  const tabScrollRef = useRef<any>(null);
  const tabLayoutsRef = useRef<Record<string, { x: number; width: number }>>({});
  const pendingScrollRef = useRef<number | null>(null);
  // 程序化滚动（点标签/开新标签）期间忽略 onScroll 的中间页码，避免高亮跳回旧标签。
  const pagerSyncRef = useRef({ suppressUntil: 0 });
  const tabsPersistTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const activeIndexRef = useRef(activeIndex);
  activeIndexRef.current = activeIndex;
  const widthRef = useRef(pageWidth);
  widthRef.current = pageWidth;

  const loadSessions = useCallback(
    async (fresh = false) => {
      if (!api) return [];
      // 先用本地缓存铺满列表，网络结果回来后再替换，进页面不再白屏等待。
      const cached = await readSessionCache();
      if (cached.length) {
        setSessions((prev) =>
          prev.length
            ? prev
            : cached.filter((session) => session.messageCount > 0 || session.source),
        );
      }
      try {
        const list = await api.sessions(60, fresh);
        void writeSessionCache(list);
        setSessions(list);
        // 同步更新已打开标签里的标题、消息数和更新时间；没有变化就返回原数组，避免整页重绘。
        setTabs((prev) => {
          let changed = false;
          const next = prev.map((tab) => {
            if (tab.session.id.startsWith('draft-')) return tab;
            const freshSession = list.find(
              (session) =>
                session.id === tab.session.id && session.agentId === tab.session.agentId,
            );
            if (!freshSession) return tab;
            const merged = { ...tab.session, ...freshSession };
            if (
              merged.title === tab.session.title &&
              merged.updatedAt === tab.session.updatedAt &&
              merged.messageCount === tab.session.messageCount &&
              merged.tokens === tab.session.tokens &&
              merged.source === tab.session.source
            ) {
              return tab;
            }
            changed = true;
            return { ...tab, session: merged };
          });
          return changed ? next : prev;
        });
        return list;
      } catch {
        // 离线时保留缓存列表，不打断对话。
        return [];
      } finally {
        setLoading(false);
      }
    },
    [api],
  );

  // 恢复上次打开的标签页；草稿不落盘。进程内已有缓存时同步恢复，不再闪落地页。
  useEffect(() => {
    if (chatTabsMemory) {
      setHydrated(true);
      return;
    }
    let alive = true;
    AsyncStorage.getItem(TABS_KEY)
      .then((raw) => {
        if (!alive || !raw) return;
        try {
          const data = JSON.parse(raw) as { tabs?: ChatTab[]; activeIndex?: number };
          const list = (data.tabs ?? []).filter(
            (tab) =>
              tab?.tabId &&
              tab?.session?.agentId &&
              tab?.session?.id &&
              !tab.session.id.startsWith('draft-'),
          );
          if (list.length && tabsRef.current.length === 0) {
            const restored = Math.max(0, Math.min(list.length - 1, Number(data.activeIndex) || 0));
            setTabs(list);
            setActiveIndex(restored);
            pendingScrollRef.current = restored;
          }
        } catch {
          // 本地数据损坏时忽略，按空标签启动。
        }
      })
      .catch(() => {})
      .finally(() => {
        if (alive) setHydrated(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  const persistTabsNow = useCallback(() => {
    const latest = chatTabsMemory;
    if (!latest) return;
    const payload = {
      tabs: latest.tabs.filter((tab) => !tab.session.id.startsWith('draft-')),
      activeIndex: latest.activeIndex,
    };
    void AsyncStorage.setItem(TABS_KEY, JSON.stringify(payload)).catch(() => {});
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    // 进程内同步缓存立刻更新，落盘做防抖，滑屏切标签时不会频繁写 AsyncStorage。
    chatTabsMemory = { tabs, activeIndex };
    if (tabsPersistTimer.current) clearTimeout(tabsPersistTimer.current);
    tabsPersistTimer.current = setTimeout(() => {
      tabsPersistTimer.current = null;
      persistTabsNow();
    }, 300);
  }, [tabs, activeIndex, hydrated, persistTabsNow]);

  useEffect(
    () => () => {
      if (tabsPersistTimer.current) {
        clearTimeout(tabsPersistTimer.current);
        tabsPersistTimer.current = null;
        persistTabsNow();
      }
    },
    [persistTabsNow],
  );

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  const replaceSession = useCallback((tabId: string, next: AgentSession) => {
    setTabs((prev) =>
      prev.map((tab) => (tab.tabId === tabId ? { ...tab, session: next } : tab)),
    );
  }, []);

  const closeTab = useCallback((tabId: string) => {
    const list = tabsRef.current;
    const index = list.findIndex((tab) => tab.tabId === tabId);
    if (index < 0) return;
    const next = list.filter((tab) => tab.tabId !== tabId);
    let target = activeIndexRef.current;
    if (index < target) target -= 1;
    target = Math.max(0, Math.min(target, next.length - 1));
    setTabs(next);
    setActiveIndex(target);
    pendingScrollRef.current = target;
    setWaiting((prev) => {
      if (!prev[tabId]) return prev;
      const copy = { ...prev };
      delete copy[tabId];
      return copy;
    });
    setBusyTabs((prev) => {
      if (!prev[tabId]) return prev;
      const copy = { ...prev };
      delete copy[tabId];
      return copy;
    });
  }, []);

  const openSession = useCallback((session: AgentSession) => {
    const tabId = session.id.startsWith('draft-')
      ? session.id
      : `${session.agentId}:${session.id}`;
    const list = tabsRef.current;
    // 草稿标签拿到真实 id 后 tabId 仍是草稿 id，这里按会话身份再匹配一次，避免开出重复标签。
    const existing = list.findIndex(
      (tab) =>
        tab.tabId === tabId ||
        (tab.session.id === session.id && tab.session.agentId === session.agentId),
    );
    if (existing >= 0) {
      Keyboard.dismiss();
      pagerSyncRef.current.suppressUntil = Date.now() + 150;
      setActiveIndex(existing);
      // 已经在标签列表里的会话：直接同步分页位置，不等下一次 tabs 变化。
      pagerRef.current?.scrollToOffset({ offset: existing * widthRef.current, animated: false });
      return;
    }
    const next = [...list, { tabId, session }];
    pagerSyncRef.current.suppressUntil = Date.now() + 200;
    setTabs(next);
    setActiveIndex(next.length - 1);
    pendingScrollRef.current = next.length - 1;
  }, []);

  /** 新建标签：不选项目文件夹，直接在电脑主目录起一个普通 CLI 会话。 */
  const startNew = useCallback((agent: { id: string; label: string }) => {
    setNewOpen(false);
    const draft: AgentSession = {
      id: `draft-${Date.now()}`,
      agentId: agent.id,
      agent: agent.label,
      title: '新对话',
      project: '',
      cwd: '',
      updatedAt: new Date().toISOString(),
      messageCount: 0,
      source: '',
      tokens: 0,
    };
    const next = [...tabsRef.current, { tabId: draft.id, session: draft }];
    setTabs(next);
    setActiveIndex(next.length - 1);
    pendingScrollRef.current = next.length - 1;
  }, []);

  const goTo = (index: number) => {
    const list = tabsRef.current;
    if (index < 0 || index >= list.length) return;
    Keyboard.dismiss();
    pagerSyncRef.current.suppressUntil = Date.now() + 500;
    setActiveIndex(index);
    pagerRef.current?.scrollToOffset({ offset: index * widthRef.current, animated: true });
  };

  // 已经在对话页时，抽屉/其它入口通过轻量信号直接开标签或弹新建面板。
  useEffect(() => {
    setChatOpenHandler((request) => {
      if (request.isNew) {
        setNewOpen(true);
        return;
      }
      if (request.session) openSession(request.session);
    });
    return () => setChatOpenHandler(null);
  }, [openSession]);

  // 抽屉/搜索/通知带着会话参数跳进来时，打开对应标签。
  // 处理完立刻清掉路由参数并用模块级指纹去重：重挂或切回导航栏时不会又跳回上一次的会话。
  useEffect(() => {
    const sid = typeof params.sessionId === 'string' ? params.sessionId : '';
    const newToken = typeof params.new === 'string' ? params.new : '';
    const nonce = typeof params.t === 'string' ? params.t : '';
    const clearParams = () => {
      try {
        router.setParams({ sessionId: '', agentId: '', new: '', t: '' } as never);
      } catch {
        // 路由参数清理失败不影响已打开的标签，模块级指纹仍会阻止重复跳转。
      }
    };
    if (sid) {
      const token = `s:${sid}:${params.agentId ?? ''}:${nonce}`;
      if (handledChatParams === token) return;
      const match = sessions.find(
        (session) =>
          session.id === sid && (!params.agentId || session.agentId === params.agentId),
      );
      if (match) {
        handledChatParams = token;
        openSession(match);
        clearParams();
        return;
      }
      // 列表还没加载完就等下一次；已有列表但没找到（会话较旧/不在前 60 条）时扩大范围再拉一次。
      if (sessions.length > 0 && api) {
        handledChatParams = token;
        clearParams();
        void api
          .sessions(200, true)
          .then((list) => {
            const found = list.find(
              (session) =>
                session.id === sid &&
                (!params.agentId || session.agentId === params.agentId),
            );
            if (found) {
              setSessions(list);
              openSession(found);
            }
          })
          .catch(() => {});
      }
      return;
    }
    if (newToken) {
      const token = `n:${newToken}:${nonce}`;
      if (handledChatParams === token) return;
      handledChatParams = token;
      setNewOpen(true);
      clearParams();
    }
  }, [params.sessionId, params.agentId, params.new, params.t, sessions, openSession, api, router]);

  // 新增/关闭标签或宽度变化后，把横向分页对齐到当前标签（无动画，避免跳动）。
  // 用 layout effect 在绘制前完成对齐，避免先闪一下旧页再跳过去。
  useLayoutEffect(() => {
    if (pendingScrollRef.current === null) return;
    const target = pendingScrollRef.current;
    pendingScrollRef.current = null;
    pagerSyncRef.current.suppressUntil = Date.now() + 200;
    const jump = () =>
      pagerRef.current?.scrollToOffset({ offset: target * widthRef.current, animated: false });
    jump();
    // 首次挂载时 FlatList 可能还没完成布局，再补一次对齐兜底。
    const timer = setTimeout(jump, 60);
    return () => clearTimeout(timer);
  }, [tabs, pageWidth]);

  useEffect(() => {
    pagerRef.current?.scrollToOffset({
      offset: activeIndexRef.current * pageWidth,
      animated: false,
    });
  }, [pageWidth]);

  // 当前标签始终滚进可视区。
  useEffect(() => {
    const tab = tabs[activeIndex];
    if (!tab) return;
    const layout = tabLayoutsRef.current[tab.tabId];
    if (layout) {
      tabScrollRef.current?.scrollTo({ x: Math.max(0, layout.x - 48), animated: true });
    }
  }, [activeIndex, tabs]);

  // 左右滑屏时实时同步标签高亮：越过半页就切到相邻标签，而不是等惯性滚动结束。
  const onPagerScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (Date.now() < pagerSyncRef.current.suppressUntil) return;
    const width = widthRef.current || 1;
    const index = Math.round(event.nativeEvent.contentOffset.x / width);
    if (index >= 0 && index < tabsRef.current.length && index !== activeIndexRef.current) {
      setActiveIndex(index);
    }
  };

  const onPagerEnd = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    pagerSyncRef.current.suppressUntil = 0;
    const width = widthRef.current || 1;
    const index = Math.round(event.nativeEvent.contentOffset.x / width);
    if (index >= 0 && index < tabsRef.current.length && index !== activeIndexRef.current) {
      setActiveIndex(index);
    }
  };

  const runningKeys = useMemo(
    () => new Set(chatRuns.map((run) => `${run.agentId}:${run.sessionId}`)),
    [chatRuns],
  );

  const chatAgents = useMemo(() => {
    const installed = new Set(
      agents.filter((agent) => agent.installed).map((agent) => agent.id),
    );
    const list = CHAT_AGENTS.filter((agent) => installed.has(agent.id));
    return list.length > 0 ? list : CHAT_AGENTS.slice(0, 8);
  }, [agents]);

  const groupedSessions = useMemo(() => {
    const filtered = sessions
      .filter(
        (session) =>
          session.id.startsWith('draft-') || session.messageCount > 0 || session.source,
      )
      .filter((session) => !chatSessionMeta[`${session.agentId}|${session.id}`]?.hidden)
      .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
    const map = new Map<string, AgentSession[]>();
    for (const session of filtered) {
      const key = session.project?.trim() || '通用对话';
      const list = map.get(key) ?? [];
      list.push(session);
      map.set(key, list);
    }
    return [...map.entries()].map(([project, items]) => ({ project, items }));
  }, [sessions, chatSessionMeta]);

  const titleOf = (session: AgentSession) =>
    chatSessionMeta[`${session.agentId}|${session.id}`]?.alias?.trim() ||
    prettySessionTitle(session.title);

  // 全屏开关在参数行里直接切换底部导航栏显隐，不再用双指手势抢触摸事件。
  return (
    <View
      style={[styles.termShell, { paddingTop: insets.top, backgroundColor: TERM.bg }]}
    >
      <View style={styles.termTabBar}>
        <ScrollView
          ref={tabScrollRef}
          horizontal
          showsHorizontalScrollIndicator={false}
          style={{ flex: 1 }}
          contentContainerStyle={styles.termTabScroll}
          keyboardShouldPersistTaps="handled"
        >
          {tabs.length === 0 ? (
            <View style={styles.termTabBrand}>
              <Text style={styles.termTabBrandMark}>❯_</Text>
              <Text style={styles.termTabBrandText}>Agent 终端</Text>
            </View>
          ) : (
            tabs.map((tab, index) => {
              const focused = index === activeIndex;
              const running =
                Boolean(busyTabs[tab.tabId]) ||
                runningKeys.has(`${tab.session.agentId}:${tab.session.id}`);
              const isWaiting = Boolean(waiting[tab.tabId]);
              return (
                <Pressable
                  key={tab.tabId}
                  onPress={() => goTo(index)}
                  onLayout={(event) => {
                    tabLayoutsRef.current[tab.tabId] = {
                      x: event.nativeEvent.layout.x,
                      width: event.nativeEvent.layout.width,
                    };
                  }}
                  style={[styles.termTab, focused && styles.termTabActive]}
                >
                  <AgentBadge id={tab.session.agentId} name={tab.session.agent} size={15} />
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.termTabTitle,
                      { color: focused ? TERM.textBright : TERM.text2 },
                    ]}
                  >
                    {titleOf(tab.session)}
                  </Text>
                  {isWaiting ? (
                    <PulseIcon name="help-circle" size={14} color={TERM.amber} />
                  ) : running ? (
                    <BounceDots color={TERM.green} size={3} />
                  ) : null}
                  <Pressable
                    hitSlop={8}
                    onPress={() => closeTab(tab.tabId)}
                    style={styles.termTabClose}
                    accessibilityLabel="关闭标签页"
                  >
                    <Ionicons name="close" size={12} color={focused ? TERM.text2 : TERM.text3} />
                  </Pressable>
                </Pressable>
              );
            })
          )}
        </ScrollView>
        <View style={styles.termTabTools}>
          <Pressable
            onPress={() => {
              // 向左展开「项目和对话」抽屉：既能挑老对话加标签，也能从抽屉里新建对话。
              if (!openChatDrawer()) setNewOpen(true);
            }}
            style={styles.termTabTool}
            hitSlop={6}
            accessibilityLabel="展开项目和对话，添加标签页"
          >
            <Ionicons name="add" size={22} color={TERM.text2} />
          </Pressable>
          {tabs.length > 1 ? (
            <Pressable
              onPress={() => setTabMenu(true)}
              style={styles.termTabTool}
              hitSlop={6}
              accessibilityLabel="已打开的标签页"
            >
              <Ionicons name="chevron-down" size={15} color={TERM.text2} />
            </Pressable>
          ) : null}
        </View>
      </View>

      {!hydrated ? (
        // 还在读本地标签缓存：先给一块纯底色，不要先闪出落地页再跳标签。
        <View style={{ flex: 1, backgroundColor: TERM.bg }} />
      ) : tabs.length === 0 ? (
        <ScrollView
          style={{ flex: 1, backgroundColor: TERM.bg }}
          contentContainerStyle={{
            paddingHorizontal: 16,
            paddingTop: 16,
            paddingBottom: 28,
            gap: 16,
          }}
          keyboardShouldPersistTaps="handled"
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <View style={styles.termLandingLogo}>
              <Text style={styles.termLandingLogoText}>❯_</Text>
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={styles.termLandingTitle}>Agent 终端</Text>
              <Text style={styles.termLandingSub}>多标签 CLI 对话 · 左右滑屏切换 · 与电脑端同步</Text>
            </View>
            <ConversationsButton size={15} />
          </View>

          <View style={styles.termCard}>
            <Text style={styles.termCardTitle}>开始新对话</Text>
            <Text style={styles.termCardHint}>
              不指定文件夹，直接在电脑主目录起一个普通 CLI 会话。
            </Text>
            <View style={styles.termAgentGrid}>
              {chatAgents.map((agent) => (
                <Pressable
                  key={agent.id}
                  onPress={() => startNew(agent)}
                  style={({ pressed }) => [styles.termAgentBtn, { opacity: pressed ? 0.65 : 1 }]}
                >
                  <AgentBadge id={agent.id} name={agent.label} size={22} />
                  <Text numberOfLines={1} style={styles.termAgentLabel}>
                    {agent.label}
                  </Text>
                </Pressable>
              ))}
            </View>
          </View>

          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <Text style={{ color: TERM.text, fontSize: 13, fontWeight: '700' }}>最近对话</Text>
            <Text style={{ color: TERM.text3, fontSize: 11 }}>{sessions.length} 个</Text>
          </View>
          {loading && sessions.length === 0 ? (
            <View style={{ paddingVertical: 24, alignItems: 'center' }}>
              <ActivityIndicator color={TERM.green} />
            </View>
          ) : null}
          {!loading && sessions.length === 0 ? (
            <Text style={{ color: TERM.text3, fontSize: 12.5, lineHeight: 19 }}>
              还没有对话，选一个 Agent 开始吧。
            </Text>
          ) : null}
          {groupedSessions.map((group) => (
            <View key={group.project} style={{ gap: 7 }}>
              <View style={styles.groupHead}>
                <Text
                  numberOfLines={1}
                  style={{ color: TERM.text2, fontSize: 12, fontWeight: '700', flex: 1 }}
                >
                  {group.project}
                </Text>
                <Text style={{ color: TERM.text3, fontSize: 11 }}>{group.items.length}</Text>
              </View>
              <View style={styles.termListCard}>
                {group.items.map((session, index) => (
                  <Pressable
                    key={`${session.agentId}:${session.id}`}
                    onPress={() => openSession(session)}
                    style={({ pressed }) => [
                      styles.termListRow,
                      index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: TERM.border },
                      pressed && { opacity: 0.65 },
                    ]}
                  >
                    <AgentBadge id={session.agentId} name={session.agent} size={28} />
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text numberOfLines={1} style={styles.termListTitle}>
                        {titleOf(session)}
                      </Text>
                      <Text numberOfLines={1} style={styles.termListSub}>
                        {session.agent} · {timeAgo(session.updatedAt)}
                        {session.messageCount ? ` · ${session.messageCount} 条` : ''}
                      </Text>
                    </View>
                    <Ionicons name="chevron-forward" size={15} color={TERM.text3} />
                  </Pressable>
                ))}
              </View>
            </View>
          ))}
        </ScrollView>
      ) : (
        <View style={{ flex: 1 }} onLayout={(event) => setPageWidth(event.nativeEvent.layout.width)}>
          <FlatList
            ref={pagerRef}
            data={tabs}
            extraData={mode}
            horizontal
            pagingEnabled
            showsHorizontalScrollIndicator={false}
            keyExtractor={(item) => item.tabId}
            getItemLayout={(_, index) => ({
              length: pageWidth,
              offset: pageWidth * index,
              index,
            })}
            initialScrollIndex={Math.min(activeIndex, tabs.length - 1)}
            onScroll={onPagerScroll}
            onMomentumScrollEnd={onPagerEnd}
            onScrollBeginDrag={() => {
              Keyboard.dismiss();
              pagerSyncRef.current.suppressUntil = 0;
            }}
            scrollEventThrottle={16}
            decelerationRate="fast"
            initialNumToRender={1}
            maxToRenderPerBatch={2}
            windowSize={3}
            removeClippedSubviews={false}
            renderItem={({ item, index }) => (
              <View style={{ width: pageWidth, flex: 1 }}>
                <ChatSessionPane
                  session={item.session}
                  isActive={index === activeIndex}
                  onSessionReplaced={(next) => replaceSession(item.tabId, next)}
                  refreshSessions={loadSessions}
                  onRemoveSelf={() => closeTab(item.tabId)}
                  onWaitingChange={(flag) =>
                    setWaiting((prev) => {
                      if (Boolean(prev[item.tabId]) === flag) return prev;
                      const next = { ...prev };
                      if (flag) next[item.tabId] = true;
                      else delete next[item.tabId];
                      return next;
                    })
                  }
                  onBusyChange={(flag) =>
                    setBusyTabs((prev) => {
                      if (Boolean(prev[item.tabId]) === flag) return prev;
                      const next = { ...prev };
                      if (flag) next[item.tabId] = true;
                      else delete next[item.tabId];
                      return next;
                    })
                  }
                />
              </View>
            )}
          />
        </View>
      )}

      {newOpen ? (
      <Sheet visible={newOpen} onClose={() => setNewOpen(false)} title="新建标签页">
        <Text style={{ color: palette.faint, fontSize: 11, lineHeight: 16, marginBottom: 10 }}>
          选一个 CLI 直接开始；不指定文件夹，默认在电脑主目录运行，和终端里直接敲命令一样。
        </Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {chatAgents.map((agent) => (
            <Pressable
              key={agent.id}
              onPress={() => startNew(agent)}
              style={({ pressed }) => [
                styles.termSheetAgent,
                {
                  borderColor: palette.border,
                  backgroundColor: palette.surface2,
                  opacity: pressed ? 0.65 : 1,
                },
              ]}
            >
              <AgentBadge id={agent.id} name={agent.label} size={22} />
              <Text numberOfLines={1} style={{ color: palette.text, fontSize: 12, fontWeight: '600', flex: 1 }}>
                {agent.label}
              </Text>
            </Pressable>
          ))}
        </View>
      </Sheet>
      ) : null}

      {tabMenu ? (
      <Sheet visible={tabMenu} onClose={() => setTabMenu(false)} title="已打开的标签页">
        <View style={{ gap: 6 }}>
          {tabs.map((tab, index) => {
            const focused = index === activeIndex;
            const running =
              Boolean(busyTabs[tab.tabId]) ||
              runningKeys.has(`${tab.session.agentId}:${tab.session.id}`);
            const isWaiting = Boolean(waiting[tab.tabId]);
            return (
              <Pressable
                key={tab.tabId}
                onPress={() => {
                  setTabMenu(false);
                  goTo(index);
                }}
                style={[
                  styles.termSheetAgent,
                  {
                    width: '100%',
                    borderColor: focused ? palette.accent : palette.border,
                    backgroundColor: focused ? palette.accentSoft : palette.surface2,
                  },
                ]}
              >
                <AgentBadge id={tab.session.agentId} name={tab.session.agent} size={20} />
                <Text
                  numberOfLines={1}
                  style={{ color: palette.text, fontSize: 12.5, fontWeight: '600', flex: 1 }}
                >
                  {titleOf(tab.session)}
                </Text>
                {isWaiting ? (
                  <PulseIcon name="help-circle" size={15} color={TERM.amber} />
                ) : running ? (
                  <BounceDots color={TERM.green} size={3} />
                ) : null}
                <Pressable
                  hitSlop={8}
                  onPress={() => closeTab(tab.tabId)}
                  accessibilityLabel="关闭标签页"
                >
                  <Ionicons name="close" size={14} color={palette.faint} />
                </Pressable>
              </Pressable>
            );
          })}
        </View>
      </Sheet>
      ) : null}
    </View>
  );
}

const createStyles = (TERM: TermPalette) =>
  StyleSheet.create({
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
  msgRowAgent: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  bubble: {
    borderWidth: 1,
    borderRadius: 18,
    borderBottomRightRadius: 6,
    paddingHorizontal: 13,
    paddingVertical: 9,
    maxWidth: '82%',
  },
  assistantBody: { flex: 1, minWidth: 0, paddingTop: 1 },
  assistantCopy: { alignSelf: 'flex-start', paddingVertical: 4, paddingRight: 4, opacity: 0.75 },
  tools: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 8 },
  codeBlock: {
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    fontSize: 11.5,
    lineHeight: 17,
    color: TERM.text,
    backgroundColor: TERM.codeBg,
    borderRadius: 7,
    paddingHorizontal: 9,
    paddingVertical: 7,
  },
  composer: {
    paddingHorizontal: 10,
    paddingTop: 5,
    borderTopWidth: 1,
    gap: 4,
  },
  optionChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radius.pill,
    borderWidth: 1,
  },
  questionOption: {
    borderRadius: radius.md,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  questionInput: {
    borderWidth: 1,
    borderRadius: radius.md,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 12,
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
  paramChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    height: 25,
    paddingHorizontal: 7,
    borderWidth: 1,
    borderRadius: 13,
    flexShrink: 1,
    minWidth: 0,
    maxWidth: '46%',
  },
  paramChipMore: {
    flexShrink: 0,
    paddingHorizontal: 6,
    maxWidth: 44,
  },
  paramChipFull: {
    flexShrink: 0,
    marginLeft: 'auto',
    paddingHorizontal: 7,
  },
  paramChipText: { fontSize: 10.5, fontWeight: '600', flexShrink: 1 },
  newCard: {
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 14,
    gap: 8,
  },
  newCardTitle: { fontSize: 15, fontWeight: '700' },
  newCardLabel: { fontSize: 11.5, fontWeight: '600', marginTop: 4 },
  projectChip: {
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 7,
    maxWidth: 190,
  },
  agentGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 7,
  },
  agentBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    width: '48%',
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 9,
    paddingVertical: 8,
  },
  listHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  groupHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 2,
  },
  sessionCard: {
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
  },
  sessionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 11,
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
  },
  /* ---------- 终端皮肤：标签栏、分页、消息与输入条 ---------- */
  termShell: { flex: 1 },
  termTabBar: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    height: 36,
    backgroundColor: TERM.tabBar,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: TERM.border2,
  },
  termTabScroll: {
    alignItems: 'flex-end',
    paddingHorizontal: 5,
    paddingTop: 4,
    gap: 2,
  },
  termTabBrand: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    height: 30,
    paddingHorizontal: 5,
  },
  termTabBrandMark: {
    color: TERM.green,
    fontFamily: monoFont,
    fontSize: 12,
    fontWeight: '700',
  },
  termTabBrandText: {
    color: TERM.text2,
    fontSize: 12,
    fontWeight: '600',
    fontFamily: monoFont,
  },
  termTab: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    height: 30,
    minWidth: 94,
    maxWidth: 158,
    paddingLeft: 7,
    paddingRight: 3,
    borderTopLeftRadius: 7,
    borderTopRightRadius: 7,
    backgroundColor: 'transparent',
  },
  termTabActive: {
    backgroundColor: TERM.tabActive,
    borderWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: 0,
    borderColor: TERM.border2,
  },
  termTabTitle: {
    flexShrink: 1,
    fontSize: 11,
    fontFamily: monoFont,
  },
  termTabWaitDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: TERM.amber,
  },
  termTabClose: {
    width: 20,
    height: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  termTabTools: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingBottom: 3,
    paddingRight: 3,
    gap: 1,
  },
  termTabTool: {
    width: 27,
    height: 27,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 7,
  },
  termStatus: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 4,
    backgroundColor: TERM.panel,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: TERM.border,
  },
  termStatusMain: { flex: 1, minWidth: 0 },
  termStatusTitle: {
    color: TERM.text,
    fontSize: 10.5,
    fontWeight: '600',
    fontFamily: monoFont,
  },
  termStatusSub: {
    color: TERM.text3,
    fontSize: 9,
    marginTop: 0,
    fontFamily: monoFont,
  },
  termBusy: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
  },
  termFileBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 4,
    paddingVertical: 4,
  },
  termWelcome: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 12,
    paddingBottom: 6,
  },
  termWelcomeTitle: {
    color: TERM.textBright,
    fontSize: 14,
    fontWeight: '700',
    fontFamily: monoFont,
  },
  termWelcomeSub: {
    color: TERM.text2,
    fontSize: 11,
    marginTop: 2,
    fontFamily: monoFont,
  },
  termWelcomeHint: {
    width: '100%',
    color: TERM.text3,
    fontSize: 11,
    lineHeight: 17,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: TERM.border,
    borderStyle: 'dashed',
  },
  termStreaming: {
    width: '100%',
    alignItems: 'flex-start',
  },
  termUserRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 6,
    width: '100%',
    paddingHorizontal: 9,
    paddingVertical: 7,
    borderWidth: 1,
    borderLeftWidth: 3,
    borderColor: TERM.userBorder,
    borderLeftColor: TERM.green,
    borderRadius: 10,
    backgroundColor: TERM.userBg,
  },
  termUserHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 4,
  },
  termUserLabel: {
    color: TERM.green,
    fontSize: 10.5,
    fontWeight: '800',
  },
  termTime: {
    color: TERM.text3,
    fontSize: 9.5,
    fontFamily: monoFont,
  },
  termPrompt: {
    color: TERM.green,
    fontFamily: monoFont,
    fontSize: 14,
    fontWeight: '700',
    lineHeight: 18,
  },
  termUserBody: { flex: 1, minWidth: 0 },
  termAgentHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 3,
  },
  termAgentName: {
    color: TERM.text,
    fontSize: 11.5,
    fontWeight: '700',
  },
  termRetryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    alignSelf: 'flex-start',
    marginTop: 6,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 6,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: TERM.border,
    backgroundColor: TERM.panel2,
  },
  termComposerRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 5,
    borderWidth: 1,
    borderColor: TERM.border,
    borderRadius: 9,
    backgroundColor: TERM.bg,
    paddingHorizontal: 6,
    paddingVertical: 4,
  },
  paramRow: {
    flexDirection: 'row',
    flexWrap: 'nowrap',
    alignItems: 'center',
    gap: 4,
    overflow: 'hidden',
  },
  stepsHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 3,
    marginBottom: 2,
  },
  stepsDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: TERM.amber,
  },
  stepsTitle: {
    color: TERM.text,
    fontSize: 10.5,
    fontWeight: '700',
    fontFamily: monoFont,
  },
  stepsLatest: {
    flex: 1,
    minWidth: 0,
    color: TERM.text3,
    fontSize: 9.5,
    fontFamily: monoFont,
  },
  stepsToggle: {
    color: TERM.green,
    fontSize: 9.5,
    fontWeight: '700',
  },
  stepList: {
    marginLeft: 8,
    marginBottom: 4,
    paddingLeft: 9,
    borderLeftWidth: StyleSheet.hairlineWidth,
    borderLeftColor: TERM.border,
    gap: 3,
  },
  stepLine: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 7,
  },
  stepIndex: {
    width: 16,
    color: TERM.text3,
    fontSize: 9,
    lineHeight: 15,
    fontFamily: monoFont,
  },
  stepLabel: {
    flex: 1,
    color: TERM.text2,
    fontSize: 10.5,
    lineHeight: 15,
    fontFamily: monoFont,
  },
  runStatus: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingVertical: 2,
  },
  syncNotice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 8,
    paddingHorizontal: 9,
    paddingVertical: 7,
  },
  errorNotice: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 8,
    paddingHorizontal: 9,
    paddingVertical: 7,
  },
  runStatusText: {
    color: TERM.text2,
    fontSize: 11,
  },
  waitStatus: {
    paddingVertical: 4,
  },
  termAttachBtn: {
    width: 24,
    height: 30,
    alignItems: 'center',
    justifyContent: 'center',
  },
  termInput: {
    flex: 1,
    minHeight: 32,
    maxHeight: 110,
    paddingVertical: 4,
    paddingHorizontal: 2,
    fontSize: 12,
    lineHeight: 17,
    fontFamily: monoFont,
    color: TERM.textBright,
    backgroundColor: 'transparent',
  },
  termSendBtn: {
    width: 28,
    height: 28,
    borderRadius: 7,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 1,
  },
  termLandingLogo: {
    width: 44,
    height: 44,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: TERM.border2,
    backgroundColor: TERM.panel2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  termLandingLogoText: {
    color: TERM.green,
    fontFamily: monoFont,
    fontSize: 15,
    fontWeight: '700',
  },
  termLandingTitle: {
    color: TERM.textBright,
    fontSize: 17,
    fontWeight: '700',
  },
  termLandingSub: {
    color: TERM.text3,
    fontSize: 10.5,
    marginTop: 2,
  },
  termCard: {
    borderWidth: 1,
    borderColor: TERM.border,
    borderRadius: 12,
    backgroundColor: TERM.panel,
    padding: 14,
    gap: 8,
  },
  termCardTitle: {
    color: TERM.textBright,
    fontSize: 14,
    fontWeight: '700',
    fontFamily: monoFont,
  },
  termCardHint: {
    color: TERM.text3,
    fontSize: 11,
    lineHeight: 16,
  },
  termAgentGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 7,
    marginTop: 2,
  },
  termAgentBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    width: '48%',
    borderRadius: 9,
    borderWidth: 1,
    borderColor: TERM.border,
    backgroundColor: TERM.panel2,
    paddingHorizontal: 9,
    paddingVertical: 8,
  },
  termAgentLabel: {
    color: TERM.text,
    fontSize: 12,
    fontWeight: '500',
    flex: 1,
  },
  termListCard: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: TERM.border,
    backgroundColor: TERM.panel,
    paddingHorizontal: 12,
  },
  termListRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 11,
  },
  termListTitle: {
    color: TERM.text,
    fontSize: 13.5,
    fontWeight: '600',
  },
  termListSub: {
    color: TERM.text3,
    fontSize: 10.5,
    marginTop: 2,
  },
  termSheetAgent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    width: '48%',
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 9,
    paddingVertical: 8,
  },
});

let styles = createStyles(TERM_DARK);

/** 已处理过的路由参数指纹：跨页面重挂时保留，避免重复跳回上一次打开的会话。 */
let handledChatParams = '';

/** 每个会话未发送的输入与附件草稿：切走标签 / 退出对话页后回来还在。 */
type ChatDraft = { input: string; attachments: { name: string; path: string }[] };
const draftCache = new Map<string, ChatDraft>();
const DRAFTS_STORAGE_KEY = 'logtrace.chat.drafts.v1';
let draftsLoaded = false;
let draftSaveTimer: ReturnType<typeof setTimeout> | null = null;

function draftKeyOf(agentId: string, sessionId: string): string {
  return `${agentId}:${sessionId}`;
}

async function loadDraftsFromStorage(): Promise<void> {
  if (draftsLoaded) return;
  draftsLoaded = true;
  try {
    const raw = await AsyncStorage.getItem(DRAFTS_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, ChatDraft>;
    for (const [key, value] of Object.entries(parsed ?? {})) {
      if (!value || typeof value !== 'object') continue;
      if (draftCache.has(key)) continue;
      const input = typeof value.input === 'string' ? value.input : '';
      const attachments = Array.isArray(value.attachments)
        ? value.attachments.filter(
            (item) => item && typeof item.path === 'string' && typeof item.name === 'string',
          )
        : [];
      if (input.trim() || attachments.length > 0) {
        draftCache.set(key, { input, attachments });
      }
    }
  } catch {
    // 本地草稿损坏时忽略，不影响正常对话。
  }
}

function persistDrafts(): void {
  if (draftSaveTimer) clearTimeout(draftSaveTimer);
  draftSaveTimer = setTimeout(() => {
    const payload: Record<string, ChatDraft> = {};
    let count = 0;
    for (const [key, value] of draftCache) {
      if (count >= 60) break;
      if (value.input.trim() || value.attachments.length > 0) {
        payload[key] = value;
        count += 1;
      }
    }
    void AsyncStorage.setItem(DRAFTS_STORAGE_KEY, JSON.stringify(payload)).catch(() => {});
  }, 250);
}

function readDraft(agentId: string, sessionId: string): ChatDraft | null {
  return draftCache.get(draftKeyOf(agentId, sessionId)) ?? null;
}

function saveDraft(
  agentId: string,
  sessionId: string,
  input: string,
  attachments: { name: string; path: string }[],
): void {
  const key = draftKeyOf(agentId, sessionId);
  if (!input.trim() && attachments.length === 0) {
    if (!draftCache.has(key)) return;
    draftCache.delete(key);
  } else {
    draftCache.set(key, { input, attachments });
  }
  persistDrafts();
}
