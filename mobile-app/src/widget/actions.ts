import * as SecureStore from 'expo-secure-store';
import { File, Paths } from 'expo-file-system';
import { CompanionApi } from '../lib/api';
import { SESSION_KEY } from '../lib/keys';
import { enqueuePending, readPending } from '../lib/pending';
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

/** Pull a fresh snapshot and update the widget cache. */
export async function refreshWidgetData(tab: WidgetTab): Promise<WidgetData | null> {
  const api = await client();
  if (!api) return null;
  try {
    const snapshot = await api.snapshot();
    const data = buildWidgetData(snapshot, (await readPending()).length, tab);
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

/**
 * 原生弹窗（桌面小组件的 +）把草稿写到 quick-capture.json。
 * 组件任务每次更新时把它发到电脑；失败则保留文件，下次再试。
 */
export async function flushQuickCapture(): Promise<boolean> {
  const file = new File(Paths.document, 'quick-capture.json');
  if (!file.exists) return false;
  try {
    const draft = JSON.parse(await file.text()) as {
      kind?: string;
      content?: string;
      projectId?: string;
    };
    const content = (draft.content || '').trim();
    if (!content) {
      file.delete();
      return false;
    }
    const api = await client();
    if (!api) return false;
    const kind = draft.kind === 'todo' ? 'todo' : 'quick_note';
    await api.capture(kind === 'todo' ? draft.projectId || '' : '', content, kind);
    file.delete();
    return true;
  } catch {
    return false;
  }
}
