import AsyncStorage from '@react-native-async-storage/async-storage';
import type { SkillView, TodoStatus } from './types';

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
