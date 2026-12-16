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
      /// Temporary id shown while offline; used to cancel a queued capture.
      localId?: string;
    }
  | { kind: 'note_status'; noteId: string; done: boolean }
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

export async function readPending(): Promise<PendingAction[]> {
  try {
    const raw = await AsyncStorage.getItem(PENDING_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as PendingAction[];
    return Array.isArray(parsed) ? parsed : [];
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

export async function enqueuePending(input: PendingInput): Promise<PendingAction> {
  const action = { ...input, id: `pending-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, at: Date.now() } as PendingAction;
  const list = await readPending();
  list.push(action);
  await writePending(list);
  return action;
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
