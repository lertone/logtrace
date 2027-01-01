/**
 * 手机端 Agent 对话页的「沉浸模式」信号：双指外扩隐藏底部导航栏，双指内缩恢复。
 * 对话页和 (tabs) 布局共用这一份模块级状态，切换页面时不依赖路由参数。
 */
type Listener = (hidden: boolean) => void;

let hidden = false;
const listeners = new Set<Listener>();

export function getChatNavHidden(): boolean {
  return hidden;
}

export function setChatNavHidden(next: boolean): void {
  if (hidden === next) return;
  hidden = next;
  listeners.forEach((listener) => listener(next));
}

export function subscribeChatNavHidden(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
