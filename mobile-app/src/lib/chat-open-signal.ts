import type { AgentSession } from './types';

/**
 * 对话页已经在前台时，从抽屉/其它入口直接打开指定会话或新建面板的轻量信号。
 * 避免 router.replace 相同参数时页面不重新响应。
 */
export interface ChatOpenRequest {
  session?: AgentSession;
  isNew?: boolean;
}

let handler: ((request: ChatOpenRequest) => void) | null = null;

export function setChatOpenHandler(fn: ((request: ChatOpenRequest) => void) | null) {
  handler = fn;
}

/** 返回 true 表示对话页已经接住了这次请求。 */
export function requestChatOpen(request: ChatOpenRequest): boolean {
  if (!handler) return false;
  handler(request);
  return true;
}
