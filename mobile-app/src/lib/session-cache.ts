import AsyncStorage from '@react-native-async-storage/async-storage';
import type { AgentSession, ChatMessage } from './types';

const KEY = 'logtrace.sessions.v1';
const HISTORY_PREFIX = 'logtrace.chat-history.v1';
const HISTORY_MAX = 80;
const HISTORY_TEXT_MAX = 4000;

function historyKey(agentId: string, sessionId: string): string {
  return `${HISTORY_PREFIX}:${agentId}:${sessionId}`;
}

/** 每个会话最近一段消息缓存在本机：打开对话先显示上次记录，再后台拉最新。 */
export async function readChatHistory(
  agentId: string,
  sessionId: string,
): Promise<ChatMessage[]> {
  if (!agentId || !sessionId || sessionId.startsWith('draft-')) return [];
  try {
    const raw = await AsyncStorage.getItem(historyKey(agentId, sessionId));
    const list = raw ? (JSON.parse(raw) as ChatMessage[]) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export async function writeChatHistory(
  agentId: string,
  sessionId: string,
  messages: ChatMessage[],
): Promise<void> {
  if (!agentId || !sessionId || sessionId.startsWith('draft-') || messages.length === 0) return;
  try {
    const trimmed = messages.slice(-HISTORY_MAX).map((message) => ({
      ...message,
      text: message.text.slice(0, HISTORY_TEXT_MAX),
    }));
    await AsyncStorage.setItem(historyKey(agentId, sessionId), JSON.stringify(trimmed));
  } catch {
    // 本地缓存失败不影响正常对话。
  }
}

/** 最近一次会话列表本地快照：进入对话页先显示，再后台刷新。 */
export async function readSessionCache(): Promise<AgentSession[]> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    const list = raw ? (JSON.parse(raw) as AgentSession[]) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export async function writeSessionCache(list: AgentSession[]): Promise<void> {
  try {
    await AsyncStorage.setItem(KEY, JSON.stringify(list.slice(0, 80)));
  } catch {
    // 缓存写不进去不影响对话。
  }
}
