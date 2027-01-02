import AsyncStorage from '@react-native-async-storage/async-storage';
import type { UsageLedger } from './types';

/**
 * 统一用量账本本地缓存：账本体积大，从主快照拆出来后按需拉取。
 * 打开用量页先同步读进程内缓存（秒开），再带版本号向桌面端确认是否有更新。
 */
const KEY = 'logtrace.usage.ledger.v1';

export interface UsageCacheEntry {
  version: string;
  ledger: UsageLedger;
  savedAt: number;
}

let memory: UsageCacheEntry | null = null;

export function readUsageCacheSync(): UsageCacheEntry | null {
  return memory;
}

export async function readUsageCache(): Promise<UsageCacheEntry | null> {
  if (memory) return memory;
  try {
    const raw = await AsyncStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as UsageCacheEntry;
    if (parsed?.ledger && typeof parsed.ledger.totalTokens === 'number') {
      memory = parsed;
      return parsed;
    }
  } catch {
    // 缓存损坏时忽略，等在线拉取。
  }
  return null;
}

export async function writeUsageCache(entry: UsageCacheEntry): Promise<void> {
  memory = entry;
  try {
    await AsyncStorage.setItem(KEY, JSON.stringify(entry));
  } catch {
    // 缓存写失败不影响展示。
  }
}
