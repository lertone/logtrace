import AsyncStorage from '@react-native-async-storage/async-storage';
import type { AgentSession, ChatMessage } from './types';

const KEY = 'logtrace.sessions.v1';
const HISTORY_PREFIX = 'logtrace.chat-history.v1';
const HISTORY_MAX = 80;
const HISTORY_TEXT_MAX = 4000;

function historyKey(agentId: string, sessionId: string): string {
  return `${HISTORY_PREFIX}:${agentId}:${sessionId}`;
}

/** 内存缓存：同一进程里切标签/重挂页面时同步读取，不用等 AsyncStorage 异步返回。 */
const memoryHistory = new Map<string, ChatMessage[]>();
let memorySessions: AgentSession[] | null = null;

/** 同步读取上次缓存的对话历史（冷启动时为空，异步读盘后填充）。 */
export function readChatHistorySync(agentId: string, sessionId: string): ChatMessage[] {
  if (!agentId || !sessionId || sessionId.startsWith('draft-')) return [];
  return memoryHistory.get(historyKey(agentId, sessionId)) ?? [];
}

/** 每个会话最近一段消息缓存在本机：打开对话先显示上次记录，再后台拉最新。 */
export async function readChatHistory(
  agentId: string,
  sessionId: string,
): Promise<ChatMessage[]> {
  if (!agentId || !sessionId || sessionId.startsWith('draft-')) return [];
  const key = historyKey(agentId, sessionId);
  const hit = memoryHistory.get(key);
  if (hit) return hit;
  try {
    const raw = await AsyncStorage.getItem(key);
    const list = raw ? (JSON.parse(raw) as ChatMessage[]) : [];
    const safe = Array.isArray(list) ? list : [];
    if (safe.length > 0 && !memoryHistory.has(key)) memoryHistory.set(key, safe);
    return safe;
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
    memoryHistory.set(historyKey(agentId, sessionId), trimmed);
    await AsyncStorage.setItem(historyKey(agentId, sessionId), JSON.stringify(trimmed));
  } catch {
    // 本地缓存失败不影响正常对话。
  }
}

/** 最近一次会话列表本地快照（同步版本：已经读过一次后直接返回内存副本）。 */
export function readSessionCacheSync(): AgentSession[] | null {
  return memorySessions;
}

/** 最近一次会话列表本地快照：进入对话页先显示，再后台刷新。 */
export async function readSessionCache(): Promise<AgentSession[]> {
  if (memorySessions) return memorySessions;
  try {
    const raw = await AsyncStorage.getItem(KEY);
    const list = raw ? (JSON.parse(raw) as AgentSession[]) : [];
    const safe = Array.isArray(list) ? list : [];
    if (safe.length > 0 && !memorySessions) memorySessions = safe;
    return safe;
  } catch {
    return [];
  }
}

export async function writeSessionCache(list: AgentSession[]): Promise<void> {
  try {
    const trimmed = list.slice(0, 80);
    memorySessions = trimmed;
    await AsyncStorage.setItem(KEY, JSON.stringify(trimmed));
  } catch {
    // 缓存写不进去不影响对话。
  }
}
