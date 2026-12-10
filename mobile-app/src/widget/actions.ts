import * as SecureStore from 'expo-secure-store';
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
