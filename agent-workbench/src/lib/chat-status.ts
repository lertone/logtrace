/**
 * 正在等待用户确认（工具授权 / 抉择提问）的会话集合。
 * 工作台左下角会话列表和标签栏用它显示琥珀色提示图标，而不是一直转圈。
 */
type Listener = () => void;

const waitingKeys = new Set<string>();
const listeners = new Set<Listener>();

export function setChatWaiting(key: string, waiting: boolean): void {
  const changed = waiting ? !waitingKeys.has(key) : waitingKeys.has(key);
  if (!changed) return;
  if (waiting) waitingKeys.add(key);
  else waitingKeys.delete(key);
  listeners.forEach((listener) => listener());
}

export function isChatWaiting(key: string): boolean {
  return waitingKeys.has(key);
}

export function subscribeChatWaiting(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
