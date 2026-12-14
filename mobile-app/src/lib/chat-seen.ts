import AsyncStorage from '@react-native-async-storage/async-storage';

/** 手机端记录每个会话最后一次打开时的时间，用来算入口上的未读会话数。 */
const KEY = 'logtrace.chatseen.v1';

export async function readChatSeen(): Promise<Record<string, string>> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    const parsed = raw ? (JSON.parse(raw) as Record<string, string>) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export async function markChatSeen(sessions: { id: string; updatedAt: string }[]): Promise<void> {
  const list = sessions.filter((item) => item.id && item.updatedAt);
  if (!list.length) return;
  const seen = await readChatSeen();
  let changed = false;
  for (const item of list) {
    if ((seen[item.id] ?? '') < item.updatedAt) {
      seen[item.id] = item.updatedAt;
      changed = true;
    }
  }
  if (!changed) return;
  try {
    await AsyncStorage.setItem(KEY, JSON.stringify(seen));
  } catch {
    // 本地偏好写不进去不影响对话。
  }
}

/** 有更新且真正有消息的会话数；空会话和超过一周的旧会话不提醒。 */
export function countChatUnread(
  sessions: { id: string; updatedAt: string; messageCount: number }[],
  seen: Record<string, string>,
): number {
  const since = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();
  return sessions.filter(
    (item) =>
      item.messageCount > 0 &&
      item.updatedAt >= since &&
      (seen[item.id] ?? '') < item.updatedAt,
  ).length;
}
