/**
 * 全局「项目和对话」抽屉的开关信号。
 *
 * 抽屉只在根布局挂一次，任何界面右上角的按钮调用 openChatDrawer()
 * 即可打开；没有挂载时返回 false，调用方可以退回到页面跳转。
 */
let opener: (() => void) | null = null;

export function setChatDrawerOpener(fn: (() => void) | null): void {
  opener = fn;
}

export function openChatDrawer(): boolean {
  if (!opener) return false;
  opener();
  return true;
}
