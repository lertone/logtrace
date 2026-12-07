import type { Snapshot } from '../lib/types';

export const WIDGET_NAME = 'LogTraceWidget';
const KEY = 'logtrace.widget.v1';

export interface WidgetData {
  updatedAt: number;
  project: string;
  openTodos: number;
  doingTodo: string;
  note: string;
  tokens: number;
  minutes: number;
  projects: number;
}

export function buildWidgetData(snapshot: Snapshot): WidgetData {
  const done = new Map<string, boolean>();
  snapshot.entries
    .filter((entry) => entry.kind === 'note_update' && entry.todoId)
    .forEach((entry) => done.set(String(entry.todoId), entry.status === 'done'));
  const notes = [...snapshot.entries]
    .filter((entry) => entry.kind === 'quick_note')
    .sort((a, b) => (b.timestamp || '').localeCompare(a.timestamp || ''))
    .slice(0, 30);
  const openNotes = notes.filter((entry) => !done.get(entry.id));
  const latest = openNotes[0] ?? notes[0];
  const tokens =
    (snapshot.usage ?? []).reduce((sum, item) => sum + item.totalTokens, 0) ||
    snapshot.projects.reduce((sum, item) => sum + item.tokens, 0);
  const minutes = (snapshot.timing ?? []).reduce(
    (sum, item) => sum + (item.sessionMinutes || item.ledgerMinutes || 0),
    0,
  );
  return {
    updatedAt: Date.now(),
    project: '速记',
    openTodos: openNotes.length,
    doingTodo: latest?.summary || latest?.message || latest?.content || '',
    note: '',
    tokens,
    minutes,
    projects: snapshot.projects.length,
  };
}

export async function writeWidgetData(data: WidgetData) {
  const { default: AsyncStorage } = await import('@react-native-async-storage/async-storage');
  await AsyncStorage.setItem(KEY, JSON.stringify(data));
}

export async function readWidgetData(): Promise<WidgetData | null> {
  const { default: AsyncStorage } = await import('@react-native-async-storage/async-storage');
  const raw = await AsyncStorage.getItem(KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as WidgetData;
  } catch {
    return null;
  }
}
