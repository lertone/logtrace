import * as SecureStore from 'expo-secure-store';
import { File, Paths } from 'expo-file-system';
import { CompanionApi } from '../lib/api';
import { SESSION_KEY } from '../lib/keys';
import {
  applyPendingToSnapshot,
  enqueuePending,
  readPending,
} from '../lib/pending';
import { buildWidgetData, writeWidgetData, type WidgetData, type WidgetTab } from './data';

interface StoredSession {
  baseUrl: string;
  altUrls: string[];
  deviceId: string;
  secret: string;
}

async function client(): Promise<CompanionApi | null> {
  try {
    const raw = await SecureStore.getItemAsync(SESSION_KEY);
    if (!raw) return null;
    const session = JSON.parse(raw) as StoredSession;
    if (!session?.baseUrl || !session?.deviceId || !session?.secret) return null;
    return new CompanionApi(
      session.baseUrl,
      session.deviceId,
      session.secret,
      Array.isArray(session.altUrls) ? session.altUrls : [],
    );
  } catch {
    return null;
  }
}

/** Pull a fresh snapshot and update the widget cache; offline fall back to cached data. */
export async function refreshWidgetData(tab: WidgetTab): Promise<WidgetData | null> {
  const api = await client();
  if (!api) return null;
  try {
    const snapshot = await api.snapshot();
    const pending = await readPending();
    // 还没同步到电脑的离线速记/勾选/删除也要体现在组件上。
    const merged = applyPendingToSnapshot(snapshot, pending);
    const data = buildWidgetData(merged, pending.length, tab);
    await writeWidgetData(data);
    return data;
  } catch {
    return null;
  }
}

/** Execute a todo; an offline phone keeps the request for the next sync. */
export async function runTodoFromWidget(todoId: string): Promise<void> {
  const api = await client();
  if (!api) {
    await enqueuePending({ kind: 'run', todoId });
    return;
  }
  try {
    await api.runTodo(todoId);
  } catch {
    await enqueuePending({ kind: 'run', todoId });
  }
}

/** Mark a quick note done; offline the same action is queued. */
export async function completeNoteFromWidget(noteId: string): Promise<void> {
  const api = await client();
  if (!api) {
    await enqueuePending({ kind: 'note_status', noteId, done: true });
    return;
  }
  try {
    await api.setNoteStatus(noteId, true);
  } catch {
    await enqueuePending({ kind: 'note_status', noteId, done: true });
  }
}

export type FlushedCapture =
  | { status: 'sent'; kind: 'quick_note' | 'todo'; content: string }
  | {
      status: 'queued';
      kind: 'quick_note' | 'todo';
      content: string;
      localId: string;
      projectId: string;
    };

/**
 * 原生弹窗（桌面小组件的 +）把草稿写到 quick-capture.json。
 * 联网时立即发送；断网时转成离线队列条目并立刻画到组件上，等联网后由 App 回放。
 */
export async function flushQuickCapture(): Promise<FlushedCapture | null> {
  const file = new File(Paths.document, 'quick-capture.json');
  if (!file.exists) return null;
  try {
    const draft = JSON.parse(await file.text()) as {
      kind?: string;
      content?: string;
      projectId?: string;
    };
    const content = (draft.content || '').trim();
    if (!content) {
      file.delete();
      return null;
    }
    const kind: 'quick_note' | 'todo' = draft.kind === 'todo' ? 'todo' : 'quick_note';
    const projectId = kind === 'todo' ? draft.projectId || '' : '';
    const api = await client();
    if (api) {
      try {
        await api.capture(projectId, content, kind);
        file.delete();
        return { status: 'sent', kind, content };
      } catch {
        // 网络不可用：落到下面进入离线队列。
      }
    }
    const localId = kind === 'quick_note' ? `local-${Date.now()}` : `local-todo-${Date.now()}`;
    await enqueuePending({
      kind: 'capture',
      projectId,
      content,
      noteKind: kind,
      localId,
    });
    file.delete();
    return { status: 'queued', kind, content, localId, projectId };
  } catch {
    return null;
  }
}
