/**
 * 对话页右滑打开文件面板的轻量信号。
 * 根布局的手势在 UI 线程判定，只有真正右滑时才通知当前打开的会话，
 * 不用把整段消息列表再包一层 Pan 手势（那会抢走滚动）。
 */
let opener: (() => void) | null = null;

export function setChatFilesOpener(fn: (() => void) | null) {
  opener = fn;
}

/** 返回 true 表示当前有会话接住了这次右滑。 */
export function openChatFiles(): boolean {
  if (!opener) return false;
  opener();
  return true;
}
