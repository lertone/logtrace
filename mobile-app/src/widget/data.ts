import AsyncStorage from '@react-native-async-storage/async-storage';
import { WIDGET_DATA_KEY, WIDGET_TAB_KEY } from '../lib/keys';
import type { Snapshot } from '../lib/types';

export const WIDGET_NAME = 'LogTraceWidget';
export { WIDGET_TAB_KEY };

export type WidgetTab = 'notes' | 'todos';

export interface WidgetNote {
  id: string;
  text: string;
}

export interface WidgetTodo {
  id: string;
  text: string;
  project: string;
  agent: string;
}

export interface WidgetData {
  updatedAt: number;
  tab: WidgetTab;
  notes: WidgetNote[];
  todos: WidgetTodo[];
  /** Offline actions waiting to be replayed. */
  pending: number;
}

export function buildWidgetData(
  snapshot: Snapshot,
  pending = 0,
  tab: WidgetTab = 'notes',
): WidgetData {
  const done = new Map<string, boolean>();
  snapshot.entries
    .filter((entry) => entry.kind === 'note_update' && entry.todoId)
    .forEach((entry) => done.set(String(entry.todoId), entry.status === 'done'));

  const notes = [...snapshot.entries]
    .filter((entry) => entry.kind === 'quick_note' && !done.get(entry.id))
    .sort((a, b) => (b.timestamp || '').localeCompare(a.timestamp || ''))
    .slice(0, 24)
    .map((entry) => ({
      id: entry.id,
      text: entry.summary || entry.message || entry.content || '速记',
    }));

  const rank: Record<string, number> = { doing: 0, open: 1, failed: 2 };
  const todos = [...snapshot.todos]
    .filter((todo) => todo.status === 'open' || todo.status === 'doing')
    .sort((a, b) => {
      const diff = (rank[a.status] ?? 9) - (rank[b.status] ?? 9);
      if (diff !== 0) return diff;
      return (b.updatedAt || '').localeCompare(a.updatedAt || '');
    })
    .slice(0, 24)
    .map((todo) => ({
      id: todo.id,
      text: todo.content,
      project: todo.project,
      agent:
        todo.executorAgent ||
        snapshot.projects.find((project) => project.name === todo.project)?.lastAgentId ||
        '',
    }));

  return { updatedAt: Date.now(), tab, notes, todos, pending };
}

export async function writeWidgetData(data: WidgetData) {
  cachedData = data;
  await AsyncStorage.setItem(WIDGET_DATA_KEY, JSON.stringify(data));
}

export async function readWidgetData(): Promise<WidgetData | null> {
  if (cachedData) return cachedData;
  const raw = await AsyncStorage.getItem(WIDGET_DATA_KEY);
  if (!raw) return null;
  try {
    cachedData = JSON.parse(raw) as WidgetData;
    return cachedData;
  } catch {
    return null;
  }
}

export async function readWidgetTab(): Promise<WidgetTab> {
  if (cachedTab) return cachedTab;
  cachedTab = (await AsyncStorage.getItem(WIDGET_TAB_KEY)) === 'todos' ? 'todos' : 'notes';
  return cachedTab;
}

export async function writeWidgetTab(tab: WidgetTab) {
  cachedTab = tab;
  await AsyncStorage.setItem(WIDGET_TAB_KEY, tab);
}

/** 任务之间复用同一份内存缓存，点击切换时不必先等磁盘读取。 */
let cachedData: WidgetData | null = null;
let cachedTab: WidgetTab | null = null;
