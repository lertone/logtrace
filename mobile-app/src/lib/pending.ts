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
 * 把还没同步成功的离线速记/待办合并回快照。
 *
 * 之前只在本地 patch 一次快照，联网后服务端快照一回来，这些只有手机知道的
 * 记录就被覆盖掉（看起来像丢失）；同步又排在刷新之后，用户永远看不到它们。
 * 现在所有快照写入都先过这一层，只要队列里还有未同步的 capture，就一直在界面上。
 */
export function applyPendingToSnapshot(snapshot: Snapshot, pending: PendingAction[]): Snapshot {
  const captures = pending.filter(
    (action): action is Extract<PendingAction, { kind: 'capture' }> =>
      action.kind === 'capture' && Boolean(action.localId),
  );
  if (captures.length === 0) return snapshot;

  const entryIds = new Set(snapshot.entries.map((entry) => entry.id));
  const todoIds = new Set(snapshot.todos.map((todo) => todo.id));
  const entries: LedgerEntry[] = [];
  const todos: TodoView[] = [];

  for (const action of captures) {
    const id = action.localId!;
    const at = new Date(action.at).toISOString();
    if (action.noteKind === 'quick_note') {
      if (entryIds.has(id)) continue;
      entryIds.add(id);
      entries.push({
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
      todos.push({
        id,
        project: project?.name ?? '',
        content: action.content,
        status: 'open',
        createdAt: at,
        updatedAt: at,
        source: 'user',
        ready: true,
        attachments: [],
      });
    }
  }

  if (entries.length === 0 && todos.length === 0) return snapshot;
  return {
    ...snapshot,
    entries: [...entries, ...snapshot.entries],
    todos: [...todos, ...snapshot.todos],
  };
}
