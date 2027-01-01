import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { runOnJS } from 'react-native-reanimated';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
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
import type { NativeScrollEvent, NativeSyntheticEvent } from 'react-native';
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
import { readChatHistory, readSessionCache, writeChatHistory, writeSessionCache } from '../../lib/session-cache';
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
import { useApp } from '../../lib/store';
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
