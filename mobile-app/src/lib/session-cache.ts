import AsyncStorage from '@react-native-async-storage/async-storage';
import type { AgentSession } from './types';

const KEY = 'logtrace.sessions.v1';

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
