import AsyncStorage from '@react-native-async-storage/async-storage';
import type { LedgerEntry, SkillView, Snapshot, TodoStatus, TodoView } from './types';

export const PENDING_KEY = 'logtrace.pending.v1';

/**
 * Actions created while the phone has no link to the desktop. They are kept in
 * AsyncStorage and replayed in order once a snapshot request succeeds, so the
 * app can be used as an offline notepad without losing anything.
 */
export type PendingAction = { id: string; at: number } & (
  | {
      kind: 'capture';
      projectId: string;
      content: string;
      noteKind: 'todo' | 'quick_note';
      /// Temporary id shown while offline; used to map later actions after replay.
      localId?: string;
      /// Desktop inbox paths already uploaded (online quick-capture with files).
      attachments?: string[];
    }
  | { kind: 'note_status'; noteId: string; done: boolean }
  | { kind: 'note_edit'; noteId: string; content: string }
  | { kind: 'todo_status'; todoId: string; status: TodoStatus }
  | { kind: 'run'; todoId: string; agentId?: string }
  | { kind: 'stop'; todoId: string }
  | { kind: 'delete_entry'; entryId: string }
  /// 人设与技能：离线编辑先落本地，联网后按顺序回放。
  | { kind: 'persona_assign'; agentId: string; poolId: string | null }
  | { kind: 'persona_save'; poolId: string; name: string; content: string; base: string }
  | { kind: 'skill_save'; skill: Partial<SkillView> & { id: string; name: string } }
  | { kind: 'skill_assign'; skillId: string; agentId: string; attached: boolean }
  | { kind: 'skill_delete'; skillId: string }
);

type DistributiveOmit<T, K extends keyof any> = T extends unknown ? Omit<T, K> : never;

export type PendingInput = DistributiveOmit<PendingAction, 'id' | 'at'>;

export function isLocalId(id: string | undefined | null): boolean {
  return Boolean(id && id.startsWith('local-'));
}

/**
 * 丢掉失去依赖的孤儿动作：旧版本可能把「勾选/编辑/删除本地速记」留在队列里，
 * 但对应的 capture 已经不在（被取消或被回放时永久失败）。这类动作回放时
 * 永远拿不到真实 id，不清掉会让「待同步」一直挂在界面上。
 */
export function sanitizePending(list: PendingAction[]): PendingAction[] {
  if (!Array.isArray(list)) return [];
  const localCaptures = new Set<string>();
  for (const action of list) {
    if (action && action.kind === 'capture' && action.localId) {
      localCaptures.add(action.localId);
    }
  }
  return list.filter((action) => {
    if (!action || typeof action !== 'object' || typeof action.kind !== 'string') return false;
    if (action.kind === 'note_status' || action.kind === 'note_edit') {
      return !isLocalId(action.noteId) || localCaptures.has(action.noteId);
    }
    if (action.kind === 'todo_status' || action.kind === 'run' || action.kind === 'stop') {
      return !isLocalId(action.todoId) || localCaptures.has(action.todoId);
    }
    if (action.kind === 'delete_entry') {
      return !isLocalId(action.entryId) || localCaptures.has(action.entryId);
    }
    return true;
  });
}

export async function readPending(): Promise<PendingAction[]> {
  try {
    const raw = await AsyncStorage.getItem(PENDING_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as PendingAction[];
    return Array.isArray(parsed) ? sanitizePending(parsed) : [];
  } catch {
    return [];
  }
}

export async function writePending(list: PendingAction[]): Promise<void> {
  try {
    await AsyncStorage.setItem(PENDING_KEY, JSON.stringify(list));
  } catch {
    // Storage failures must never break the UI.
  }
}

function stamp(input: PendingInput): PendingAction {
  return {
    ...input,
    id: `pending-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    at: Date.now(),
  } as PendingAction;
}

/**
 * 把一条新的离线动作并入队列。
 * - 删除还没同步的本地记录：直接取消对应的 capture，不再追加无意义的 id。
 * - 修改/勾选还没同步的本地记录：就地更新 capture，或保留状态动作等回放时映射真实 id。
 * - 同一目标的同类状态动作只保留最后一次，避免来回切换后全量重放。
 */
export function mergePendingActions(
  existing: PendingAction[],
  input: PendingInput,
): PendingAction[] {
  const base = sanitizePending(existing);
  if (input.kind === 'delete_entry' && isLocalId(input.entryId)) {
    const target = input.entryId;
    return sanitizePending(
      base.filter(
        (action) =>
          !(
            (action.kind === 'capture' && action.localId === target) ||
            ((action.kind === 'note_status' || action.kind === 'note_edit') &&
              action.noteId === target) ||
            ((action.kind === 'todo_status' || action.kind === 'run' || action.kind === 'stop') &&
              action.todoId === target)
          ),
      ),
    );
  }
  if (input.kind === 'note_edit' && isLocalId(input.noteId)) {
    const index = base.findIndex(
      (action) =>
        action.kind === 'capture' &&
        action.localId === input.noteId &&
        action.noteKind === 'quick_note',
    );
    if (index >= 0) {
      return sanitizePending(
        base.map((action, i) =>
          i === index && action.kind === 'capture'
            ? ({ ...action, content: input.content } as PendingAction)
            : action,
        ),
      );
    }
  }
  const sameTarget = (action: PendingAction): boolean => {
    if (input.kind === 'note_status' || input.kind === 'note_edit') {
      return (
        action.kind === input.kind &&
        'noteId' in action &&
        action.noteId === input.noteId
      );
    }
    if (input.kind === 'todo_status') {
      return (
        action.kind === 'todo_status' && action.todoId === input.todoId
      );
    }
    return false;
  };
  const kept = base.filter((action) => !sameTarget(action));
  return sanitizePending([...kept, stamp(input)]);
}

export async function enqueuePending(input: PendingInput): Promise<PendingAction[]> {
  const list = mergePendingActions(await readPending(), input);
  await writePending(list);
  return list;
}

/**
 * 把还没同步成功的离线改动合并回快照。
 *
 * 服务端快照里没有这些还在队列里的速记/待办/勾选/删除；所有快照写入都先过
 * 这一层，保证离线时界面、缓存快照、桌面组件看到的是同一份状态，联网回放
 * 成功后再自然换成服务端的真实记录。
 */
export function applyPendingToSnapshot(snapshot: Snapshot, pending: PendingAction[]): Snapshot {
  if (pending.length === 0) return snapshot;
  const deleteIds = new Set(
    pending
      .filter((action): action is Extract<PendingAction, { kind: 'delete_entry' }> =>
        action.kind === 'delete_entry',
      )
      .map((action) => action.entryId),
  );

  const entries: LedgerEntry[] = snapshot.entries.filter(
    (entry) =>
      !isLocalId(entry.id) &&
      !entry.id.startsWith('local-status-') &&
      !deleteIds.has(entry.id),
  );
  let todos: TodoView[] = snapshot.todos.filter(
    (todo) => !isLocalId(todo.id) && !deleteIds.has(todo.id),
  );

  const entryIds = new Set(entries.map((entry) => entry.id));
  const todoIds = new Set(todos.map((todo) => todo.id));
  const localEntries: LedgerEntry[] = [];
  const localTodos: TodoView[] = [];

  for (const action of pending) {
    if (action.kind !== 'capture' || !action.localId) continue;
    const id = action.localId;
    const at = new Date(action.at).toISOString();
    if (action.noteKind === 'quick_note') {
      if (entryIds.has(id)) continue;
      entryIds.add(id);
      localEntries.push({
        id,
        kind: 'quick_note',
        timestamp: at,
        project: '',
        agent: '',
        summary: action.content,
        versionTag: '',
        filesTouched: [],
        nextStep: '',
        message: '',
        content: action.content,
        source: 'phone-offline',
      });
    } else {
      if (todoIds.has(id)) continue;
      todoIds.add(id);
      const project = snapshot.projects.find((item) => item.id === action.projectId);
      localTodos.push({
        id,
        project: project?.name ?? '',
        content: action.content,
        status: 'open',
        createdAt: at,
        updatedAt: at,
        source: 'user',
        ready: true,
        attachments: (action.attachments ?? []).map((path) => ({
          name: path.split(/[\\/]/).pop() || path,
          path,
          mime: '',
          size: 0,
          kind: 'file',
        })),
      });
    }
  }
  localEntries.reverse();
  localTodos.reverse();

  const editMap = new Map<string, string>();
  for (const action of pending) {
    if (action.kind === 'note_edit') editMap.set(action.noteId, action.content);
  }
  const mergedEntries = [...localEntries, ...entries].map((entry) => {
    const text = editMap.get(entry.id);
    return text === undefined
      ? entry
      : { ...entry, summary: text, content: text, message: text };
  });
  const statusMap = new Map<string, { done: boolean; at: number }>();
  for (const action of pending) {
    if (action.kind === 'note_status') {
      statusMap.set(action.noteId, { done: action.done, at: action.at });
    }
  }
  for (const [noteId, value] of statusMap) {
    mergedEntries.push({
      id: `local-status-${noteId}-${value.at}`,
      kind: 'note_update',
      timestamp: new Date(value.at).toISOString(),
      project: '',
      agent: '',
      summary: '',
      versionTag: '',
      filesTouched: [],
      nextStep: '',
      message: '',
      content: '',
      source: 'phone-offline',
      todoId: noteId,
      status: value.done ? 'done' : 'open',
    });
  }

  const todoStatus = new Map<string, { status: TodoStatus; at: number }>();
  for (const action of pending) {
    if (action.kind === 'todo_status') {
      todoStatus.set(action.todoId, { status: action.status, at: action.at });
    } else if (action.kind === 'stop') {
      todoStatus.set(action.todoId, { status: 'failed', at: action.at });
    } else if (action.kind === 'run') {
      todoStatus.set(action.todoId, { status: 'doing', at: action.at });
    }
  }
  todos = [...localTodos, ...todos].map((todo) => {
    const overlay = todoStatus.get(todo.id);
    return overlay
      ? { ...todo, status: overlay.status, updatedAt: new Date(overlay.at).toISOString() }
      : todo;
  });

  if (
    localEntries.length === 0 &&
    localTodos.length === 0 &&
    editMap.size === 0 &&
    statusMap.size === 0 &&
    todoStatus.size === 0 &&
    deleteIds.size === 0
  ) {
    return snapshot;
  }
  return { ...snapshot, entries: mergedEntries, todos };
}
