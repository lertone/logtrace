import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { AppState, NativeModules, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { CompanionApi, normalizeBaseUrl, setReportedDeviceName, type PairPayload } from './api';
import { resolveDeviceName } from './device-name';
import {
  applyPendingToSnapshot,
  isLocalId,
  mergePendingActions,
  readPending,
  sanitizePending,
  writePending,
  type PendingAction,
  type PendingInput,
} from './pending';
import type {
  AgentRef,
  AppNotification,
  ChatRunView,
  ChatSessionMeta,
  DetectedAgent,
  LedgerEntry,
  ProjectTiming,
  ProjectUsage,
  ProjectView,
  ProposalView,
  SkillView,
  Snapshot,
  Stats,
  TodoView,
} from './types';
import { detectSnapshotEvents, ensureNotifications } from './notifications';
import {
  DEFAULT_APPEARANCE,
  normalizeAppearance,
  paletteForAppearance,
  type Appearance,
  type Palette,
  type ThemeMode,
} from './theme';
import { ACTIVE_HOST_KEY, HOSTS_KEY, SESSION_KEY, SNAPSHOT_KEY, WIDGET_TAB_KEY } from './keys';
import {
  checkForUpdate,
  currentAppVersion,
  downloadAndInstallApk,
  manifestCandidatesFromSession,
  type UpdateInfo,
} from './update';

const LEGACY_SESSION_KEY = 'logtrace.session.v1';
const LEGACY_THEME_KEY = 'logtrace.theme.v1';
const APPEARANCE_KEY = 'logtrace.appearance.v2';
const PREVIOUS_APPEARANCE_KEY = 'logtrace.appearance.v1';
const CHAT_RECENT_KEY = 'logtrace.chat.recent.v1';

/** 首次离线启动、本地还没有缓存快照时用的空白底稿，让备忘录照常可用。 */
const EMPTY_SNAPSHOT: Snapshot = {
  projects: [],
  agents: [],
  entries: [],
  proposals: [],
  todos: [],
  stats: {
    totalProjects: 0,
    totalEntries: 0,
    entriesLast7d: 0,
    pendingProposals: 0,
    securityEvents: 0,
    installedAgents: 0,
  },
  config: {
    autoAllowMaxLines: 0,
    autoAllowMaxFiles: 0,
    splitAboveLines: 0,
    splitAboveFiles: 0,
    maxCommitsPerHour: 0,
    blockPush: true,
    watchWorkspace: false,
    backupKeep: 0,
    autoRegisterSessionProjects: false,
    autoCommit: false,
    assistantEnabled: false,
    assistantBaseUrl: '',
    assistantModel: '',
    gatewayEnabled: false,
    gatewayPort: 0,
    gatewayOpenaiUpstream: '',
    gatewayAnthropicUpstream: '',
    companionEnabled: true,
    companionPort: 0,
    companionLan: false,
    widgetMini: false,
  },
  ledgerPath: '',
  chatRuns: [],
  skills: [],
};

/** 最近聊过的项目/目录：项目列表、对话抽屉与新建对话选项据此把刚聊过的排前面。 */
export type ChatRecentMap = Record<string, number>;

/// 旧版 7 套预设 → 新版色系 + 明暗。
const LEGACY_PRESET_MAP: Record<string, { color: Appearance['color']; mode: ThemeMode }> = {
  graphite: { color: 'graphite', mode: 'dark' },
  midnight: { color: 'midnight', mode: 'dark' },
  moss: { color: 'moss', mode: 'dark' },
  ember: { color: 'amber', mode: 'dark' },
  paper: { color: 'graphite', mode: 'light' },
  blossom: { color: 'rose', mode: 'light' },
  jade: { color: 'pine', mode: 'light' },
};

const storage = {
  get: (key: string): Promise<string | null> =>
    Platform.OS === 'web'
      ? Promise.resolve(globalThis.localStorage?.getItem(key) ?? null)
      : SecureStore.getItemAsync(key),
  set: (key: string, value: string): Promise<void> =>
    Platform.OS === 'web'
      ? Promise.resolve(globalThis.localStorage?.setItem(key, value))
      : SecureStore.setItemAsync(key, value),
  remove: (key: string): Promise<void> =>
    Platform.OS === 'web'
      ? Promise.resolve(globalThis.localStorage?.removeItem(key))
      : SecureStore.deleteItemAsync(key),
};

interface Session {
  baseUrl: string;
  altUrls: string[];
  deviceId: string;
  secret: string;
  name?: string;
}

/** 一台已配对的电脑。同一台电脑重新配对时按 deviceId 覆盖。 */
export interface HostProfile extends Session {
  id: string;
  addedAt: number;
}

interface AppContextValue {
  session: Session | null;
  api: CompanionApi | null;
  snapshot: Snapshot | null;
  palette: Palette;
  mode: ThemeMode;
  appearance: Appearance;
  loading: boolean;
  syncing: boolean;
  online: boolean;
  error: string;
  lastSync: number | null;
  /// Address that actually answered the last request (LAN / mesh / relay).
  activeUrl: string;
  /// Actions saved offline and waiting for the next successful sync.
  pending: PendingAction[];
  /// 从待同步队列里移除符合条件的动作（例如撤销一条还没同步的删除）。
  discardPending: (match: (action: PendingAction) => boolean) => void;
  /// 最近聊过的项目名/目录 → 时间戳。
  chatRecent: ChatRecentMap;
  markChatRecent: (keys: string[]) => void;
  /// 已配对的电脑列表，支持一人管理多台机器。
  hosts: HostProfile[];
  activeHostId: string;
  switchHost: (id: string) => Promise<void>;
  /// 修改某台电脑的地址或备注（IP 变化后不用重新扫码）。
  updateHost: (
    id: string,
    patch: { baseUrl?: string; name?: string; altUrls?: string[] },
  ) => Promise<void>;
  /// 从列表里删除一台电脑；删的是当前电脑时自动切到下一台。
  removeHost: (id: string) => Promise<void>;
  setAppearance: (patch: Partial<Appearance>) => void;
  pair: (payload: PairPayload) => Promise<void>;
  refresh: (silent?: boolean) => Promise<void>;
  act: <T>(run: (api: CompanionApi) => Promise<T>) => Promise<T>;
  /// Persist an action for replay and show it optimistically in the snapshot.
  queueAction: (action: PendingInput) => void;
  /// Optimistically patch the cached snapshot (offline capture / status).
  patchSnapshot: (update: (snapshot: Snapshot) => Snapshot) => void;
  disconnect: () => Promise<void>;
  /// 手机端自动更新：发现的新版本、检查/下载状态与安装入口。
  updateInfo: UpdateInfo | null;
  updateChecking: boolean;
  updateProgress: number | null;
  updateInstalling: boolean;
  updateError: string;
  checkUpdate: (manual?: boolean) => Promise<UpdateInfo | null>;
  installUpdate: () => Promise<boolean>;
}

async function replayPending(
  client: CompanionApi,
  action: PendingAction,
  localMap: Map<string, string>,
): Promise<string | undefined> {
  const resolve = (id: string) => localMap.get(id) ?? id;
  switch (action.kind) {
    case 'capture': {
      const created = await client.capture(
        action.projectId,
        action.content,
        action.noteKind,
        action.attachments?.map((path) => ({ path })),
      );
      return created?.id;
    }
    case 'note_status': {
      const target = resolve(action.noteId);
      // 依赖的本地记录还没同步成功：留在队列里等下一轮，不能当成已完成丢掉。
      if (isLocalId(target)) throw new Error('本地速记尚未同步');
      await client.setNoteStatus(target, action.done);
      return;
    }
    case 'note_edit': {
      const target = resolve(action.noteId);
      if (isLocalId(target)) throw new Error('本地速记尚未同步');
      await client.editNote(target, action.content);
      return;
    }
    case 'todo_status': {
      const target = resolve(action.todoId);
      if (isLocalId(target)) throw new Error('本地待办尚未同步');
      await client.setTodoStatus(target, action.status);
      return;
    }
    case 'run': {
      const target = resolve(action.todoId);
      if (isLocalId(target)) throw new Error('本地待办尚未同步');
      await client.runTodo(target, action.agentId);
      return;
    }
    case 'stop': {
      const target = resolve(action.todoId);
      if (isLocalId(target)) throw new Error('本地待办尚未同步');
      await client.stopTodo(target);
      return;
    }
    case 'delete_entry': {
      // 旧版队列可能先 capture 再 delete 同一个本地 id：映射到真实 id 后补删。
      const target = resolve(action.entryId);
      if (!isLocalId(target)) await client.deleteEntry(target);
      return;
    }
    case 'persona_assign':
      await client.assignPersona(action.agentId, action.poolId);
      return;
    case 'persona_save':
      await client.savePersona(action.poolId, action.name, action.content, action.base);
      return;
    case 'skill_save':
      await client.saveSkill(action.skill);
      return;
    case 'skill_assign':
      await client.assignSkill(action.skillId, action.agentId, action.attached);
      return;
    case 'skill_delete':
      await client.deleteSkill(action.skillId);
      return;
  }
}

/// 4xx（除未授权/超时/限流）说明这条动作本身已经不可能成功——例如目标项目或
/// 待办已被删除——继续留在队列里只会让「待同步」永远清不掉，直接丢弃即可。
function isPermanentReplayError(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status;
  return (
    typeof status === 'number' &&
    status >= 400 &&
    status < 500 &&
    status !== 401 &&
    status !== 408 &&
    status !== 429
  );
}

/* ------------------------------------------------------------------ *
 * 细粒度外部 store
 *
 * 以前所有组件都消费同一个 React Context：只要 store 里任何字段变化
 * （快照、syncing、lastSync…），整棵组件树——包括每个 Card / Chip / Text /
 * Markdown——都会重渲染，切 Tab 时冻结的页面还要一次性补算所有积压更新，
 * 于是切栏目、进页面都很卡。这里把状态镜像到模块级外部 store，组件用
 * useSyncExternalStore + 选择器只订阅自己用到的切片；快照再按分区版本
 * 复用未变化分区的引用，聊天流式输出时概览/项目/待办不再跟着重绘。
 * ------------------------------------------------------------------ */

export interface ThemeSlice {
  palette: Palette;
  mode: ThemeMode;
  appearance: Appearance;
}

export interface SyncSlice {
  loading: boolean;
  syncing: boolean;
  online: boolean;
  error: string;
  lastSync: number | null;
  activeUrl: string;
}

export interface UpdateSlice {
  info: UpdateInfo | null;
  checking: boolean;
  progress: number | null;
  installing: boolean;
  error: string;
}

interface MirrorState {
  session: Session | null;
  api: CompanionApi | null;
  hosts: HostProfile[];
  activeHostId: string;
  theme: ThemeSlice;
  sync: SyncSlice;
  snapshot: Snapshot | null;
  pending: PendingAction[];
  chatRecent: ChatRecentMap;
  update: UpdateSlice;
}

const INITIAL_THEME: ThemeSlice = {
  palette: paletteForAppearance(DEFAULT_APPEARANCE),
  mode: DEFAULT_APPEARANCE.mode,
  appearance: DEFAULT_APPEARANCE,
};

const INITIAL_SYNC: SyncSlice = {
  loading: true,
  syncing: false,
  online: false,
  error: '',
  lastSync: null,
  activeUrl: '',
};

const INITIAL_UPDATE: UpdateSlice = {
  info: null,
  checking: false,
  progress: null,
  installing: false,
  error: '',
};

let mirrorState: MirrorState = {
  session: null,
  api: null,
  hosts: [],
  activeHostId: '',
  theme: INITIAL_THEME,
  sync: INITIAL_SYNC,
  snapshot: null,
  pending: [],
  chatRecent: {},
  update: INITIAL_UPDATE,
};

const mirrorListeners = new Set<() => void>();

function subscribeMirror(listener: () => void) {
  mirrorListeners.add(listener);
  return () => {
    mirrorListeners.delete(listener);
  };
}

function updateMirror(patch: Partial<MirrorState>) {
  let changed = false;
  const next: MirrorState = { ...mirrorState };
  for (const key of Object.keys(patch) as (keyof MirrorState)[]) {
    const value = patch[key];
    if (value !== undefined && value !== next[key]) {
      (next as unknown as Record<string, unknown>)[key] = value;
      changed = true;
    }
  }
  if (!changed) return;
  mirrorState = next;
  mirrorListeners.forEach((listener) => listener());
}

function useMirror<T>(
  selector: (state: MirrorState) => T,
  isEqual: (a: T, b: T) => boolean = Object.is,
): T {
  const cache = useRef<{ state: MirrorState; value: T } | null>(null);
  const getSnapshot = () => {
    const state = mirrorState;
    const previous = cache.current;
    if (previous && previous.state === state) return previous.value;
    const next = selector(state);
    if (previous && isEqual(previous.value, next)) {
      cache.current = { state, value: previous.value };
      return previous.value;
    }
    cache.current = { state, value: next };
    return next;
  };
  return useSyncExternalStore(subscribeMirror, getSnapshot, getSnapshot);
}

/** 动作表用模块级引用转发：方法身份永远不变，组件不会因为回调变化重渲染。 */
const actionsHolder: { current: AppContextValue | null } = { current: null };

export interface AppActions {
  refresh: (silent?: boolean) => Promise<void>;
  act: <T>(run: (api: CompanionApi) => Promise<T>) => Promise<T>;
  queueAction: (action: PendingInput) => void;
  discardPending: (match: (action: PendingAction) => boolean) => void;
  patchSnapshot: (update: (snapshot: Snapshot) => Snapshot) => void;
  markChatRecent: (keys: string[]) => void;
  setAppearance: (patch: Partial<Appearance>) => void;
  pair: (payload: PairPayload) => Promise<void>;
  switchHost: (id: string) => Promise<void>;
  updateHost: (
    id: string,
    patch: { baseUrl?: string; name?: string; altUrls?: string[] },
  ) => Promise<void>;
  removeHost: (id: string) => Promise<void>;
  disconnect: () => Promise<void>;
  checkUpdate: (manual?: boolean) => Promise<UpdateInfo | null>;
  installUpdate: () => Promise<boolean>;
}

const appActions: AppActions = {
  refresh: (silent) => actionsHolder.current!.refresh(silent),
  act: (run) => actionsHolder.current!.act(run),
  queueAction: (action) => actionsHolder.current!.queueAction(action),
  discardPending: (match) => actionsHolder.current!.discardPending(match),
  patchSnapshot: (update) => actionsHolder.current!.patchSnapshot(update),
  markChatRecent: (keys) => actionsHolder.current!.markChatRecent(keys),
  setAppearance: (patch) => actionsHolder.current!.setAppearance(patch),
  pair: (payload) => actionsHolder.current!.pair(payload),
  switchHost: (id) => actionsHolder.current!.switchHost(id),
  updateHost: (id, patch) => actionsHolder.current!.updateHost(id, patch),
  removeHost: (id) => actionsHolder.current!.removeHost(id),
  disconnect: () => actionsHolder.current!.disconnect(),
  checkUpdate: (manual) => actionsHolder.current!.checkUpdate(manual),
  installUpdate: () => actionsHolder.current!.installUpdate(),
};

export function useActions(): AppActions {
  return appActions;
}

export function useTheme(): ThemeSlice {
  return useMirror((state) => state.theme);
}

export function usePalette(): Palette {
  return useMirror((state) => state.theme.palette);
}

export function useMode(): ThemeMode {
  return useMirror((state) => state.theme.mode);
}

export function useAppearance(): Appearance {
  return useMirror((state) => state.theme.appearance);
}

export function useSyncStatus(): SyncSlice {
  return useMirror((state) => state.sync);
}

export function useApi(): CompanionApi | null {
  return useMirror((state) => state.api);
}

export function useSession(): Session | null {
  return useMirror((state) => state.session);
}

export function useHosts(): HostProfile[] {
  return useMirror((state) => state.hosts);
}

export function useActiveHostId(): string {
  return useMirror((state) => state.activeHostId);
}

export function useSnapshot(): Snapshot | null {
  return useMirror((state) => state.snapshot);
}

export function usePending(): PendingAction[] {
  return useMirror((state) => state.pending);
}

export function useChatRecent(): ChatRecentMap {
  return useMirror((state) => state.chatRecent);
}

export function useUpdateState(): UpdateSlice {
  return useMirror((state) => state.update);
}

export function useLoading(): boolean {
  return useMirror((state) => state.sync.loading);
}

/** 通用切片选择器：只在选中的值变化时重渲染。 */
export function useAppSelector<T>(
  selector: (state: MirrorState) => T,
  isEqual?: (a: T, b: T) => boolean,
): T {
  return useMirror(selector, isEqual);
}

const EMPTY_PROJECTS: ProjectView[] = [];
const EMPTY_AGENTS: DetectedAgent[] = [];
const EMPTY_ENTRIES: LedgerEntry[] = [];
const EMPTY_PROPOSALS: ProposalView[] = [];
const EMPTY_TODOS: TodoView[] = [];
const EMPTY_USAGE: ProjectUsage[] = [];
const EMPTY_TIMING: ProjectTiming[] = [];
const EMPTY_RUNS: ChatRunView[] = [];
const EMPTY_SKILLS: SkillView[] = [];
const EMPTY_META: Record<string, ChatSessionMeta> = {};
const EMPTY_NOTIFICATIONS: AppNotification[] = [];
const EMPTY_STATS: Stats = {
  totalProjects: 0,
  totalEntries: 0,
  entriesLast7d: 0,
  pendingProposals: 0,
  securityEvents: 0,
  installedAgents: 0,
};

export const useProjects = (): ProjectView[] =>
  useMirror((state) => state.snapshot?.projects ?? EMPTY_PROJECTS);
export const useAgents = (): DetectedAgent[] =>
  useMirror((state) => state.snapshot?.agents ?? EMPTY_AGENTS);
export const useEntries = (): LedgerEntry[] =>
  useMirror((state) => state.snapshot?.entries ?? EMPTY_ENTRIES);
export const useProposals = (): ProposalView[] =>
  useMirror((state) => state.snapshot?.proposals ?? EMPTY_PROPOSALS);
export const useTodos = (): TodoView[] =>
  useMirror((state) => state.snapshot?.todos ?? EMPTY_TODOS);
export const useProjectUsage = (): ProjectUsage[] =>
  useMirror((state) => state.snapshot?.usage ?? EMPTY_USAGE);
export const useTiming = (): ProjectTiming[] =>
  useMirror((state) => state.snapshot?.timing ?? EMPTY_TIMING);
export const useChatRuns = (): ChatRunView[] =>
  useMirror((state) => state.snapshot?.chatRuns ?? EMPTY_RUNS);
export const useChatRevision = (): number | undefined =>
  useMirror((state) => state.snapshot?.chatRevision);
export const useSkills = (): SkillView[] =>
  useMirror((state) => state.snapshot?.skills ?? EMPTY_SKILLS);
export const useChatSessionMeta = (): Record<string, ChatSessionMeta> =>
  useMirror((state) => state.snapshot?.chatSessionMeta ?? EMPTY_META);
export const useNotifications = (): AppNotification[] =>
  useMirror((state) => state.snapshot?.notifications ?? EMPTY_NOTIFICATIONS);
export const useStats = (): Stats =>
  useMirror((state) => state.snapshot?.stats ?? EMPTY_STATS);
export const useRunningCount = (): number =>
  useMirror((state) => state.snapshot?.chatRuns?.length ?? 0);
export const useHasSnapshot = (): boolean =>
  useMirror((state) => state.snapshot !== null);

/** 桌面端快照带分区版本号：版本一致的分区沿用旧对象，选择器就不会误触发重渲染。 */
function reconcileSnapshot(previous: Snapshot | null, incoming: Snapshot): Snapshot {
  const nextVersions = incoming.sectionVersions;
  if (!previous || !nextVersions || !previous.sectionVersions) return incoming;
  const prevVersions = previous.sectionVersions;
  const next: Snapshot = { ...incoming };
  let changed = false;
  const keys = [
    'projects',
    'agents',
    'entries',
    'proposals',
    'todos',
    'stats',
    'config',
    'usage',
    'timing',
    'chatRuns',
    'skills',
    'chatSessionMeta',
    'notifications',
  ] as const;
  for (const key of keys) {
    const incomingValue = (incoming as unknown as Record<string, unknown>)[key];
    const previousValue = (previous as unknown as Record<string, unknown>)[key];
    if (incomingValue === undefined && previousValue === undefined) continue;
    const version = nextVersions[key];
    if (version && prevVersions[key] === version && previousValue !== undefined) {
      (next as unknown as Record<string, unknown>)[key] = previousValue;
    } else {
      changed = true;
    }
  }
  if (previous.chatRevision !== incoming.chatRevision) changed = true;
  // 全部一致时直接沿用旧快照对象，避免任何订阅者重渲染。
  if (!changed && previous.version === incoming.version) return previous;
  return next;
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [appearance, setAppearanceState] = useState<Appearance>(DEFAULT_APPEARANCE);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [online, setOnline] = useState(false);
  const [error, setError] = useState('');
  const [lastSync, setLastSync] = useState<number | null>(null);
  const [activeUrl, setActiveUrl] = useState('');
  const [pending, setPending] = useState<PendingAction[]>([]);
  const [chatRecent, setChatRecent] = useState<ChatRecentMap>({});
  const [hosts, setHosts] = useState<HostProfile[]>([]);
  const [activeHostId, setActiveHostId] = useState('');
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [updateChecking, setUpdateChecking] = useState(false);
  const [updateProgress, setUpdateProgress] = useState<number | null>(null);
  const [updateInstalling, setUpdateInstalling] = useState(false);
  const [updateError, setUpdateError] = useState('');
  const updateCheckingRef = useRef(false);
  const mounted = useRef(true);
  const snapshotRef = useRef<Snapshot | null>(null);
  const persistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const persistLatestRef = useRef<Snapshot | null>(null);
  const persistWroteRef = useRef(false);
  const pendingRef = useRef<PendingAction[]>([]);
  const flushing = useRef(false);
  const onlineRef = useRef(false);
  const widgetFingerprintRef = useRef('');
  const captureProjectsKeyRef = useRef('');
  const [flushTick, setFlushTick] = useState(0);

  useEffect(() => {
    onlineRef.current = online;
  }, [online]);

  // 通知权限只在启动时申请一次（Android 13+ 需要运行时授权）。
  useEffect(() => {
    void ensureNotifications();
  }, []);

  // 把手机的真实设备名称告诉桌面端，让电脑上能认出是哪台手机（旧配对也会自动更新）。
  useEffect(() => {
    void resolveDeviceName().then(setReportedDeviceName);
  }, []);

  // 退到后台时启动前台保活服务，让长轮询继续收到电脑端的任务完成通知；
  // 回到前台立即停止，不留常驻通知。
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    try {
      const ongoing = (
        NativeModules as unknown as {
          LogTraceOngoing?: {
            setBackgroundSync?: (enabled: boolean) => void;
            setBackgroundSyncReady?: (ready: boolean) => void;
          };
        }
      ).LogTraceOngoing;
      if (!ongoing?.setBackgroundSync) return;
      ongoing.setBackgroundSyncReady?.(Boolean(session));
      const sync = (state: string | null | undefined) => {
        ongoing.setBackgroundSync?.(state !== 'active' && Boolean(session));
      };
      sync(AppState.currentState);
      const subscription = AppState.addEventListener('change', sync);
      return () => {
        subscription.remove();
        ongoing.setBackgroundSyncReady?.(false);
        ongoing.setBackgroundSync?.(false);
      };
    } catch {
      return;
    }
  }, [session]);

  // Agent 会话进行中：把状态推到系统状态栏 / 刘海区的常驻通知（Android 16 Live Updates 风格，
  // 和音乐播放器、热点共享同一类胶囊），而不是只在 App 内部顶部放一条横幅。
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    try {
      const ongoing = (
        NativeModules as unknown as {
          LogTraceOngoing?: {
            update?: (
              count: number,
              text: string | null,
              sessionId?: string | null,
              agentId?: string | null,
            ) => void;
          };
        }
      ).LogTraceOngoing;
      if (!ongoing?.update) return;
      const runs = snapshot?.chatRuns ?? [];
      if (runs.length === 0) {
        ongoing.update(0, null, null, null);
        return;
      }
      const primary = runs[0];
      const agent = primary?.agentId || 'Agent';
      const prompt = (primary?.prompt ?? '').trim().replace(/\s+/g, ' ').slice(0, 20);
      const latest = primary?.text?.trim().replace(/\s+/g, ' ').slice(0, 48) ?? '';
      const fallback =
        runs.length > 1
          ? `${runs.length} 个会话正在回复`
          : prompt
            ? `${agent} · ${prompt}`
            : `${agent} 正在回复`;
      // 常驻胶囊不只写「回复中」：带上 Agent、会话标题（首条指令）与最新进度，便于区分。
      const text =
        runs.length > 1
          ? fallback
          : latest
            ? `${prompt ? `${agent} · ${prompt}` : agent}：${latest}`
            : fallback;
      // 带上会话 id，点状态栏胶囊直接进入这场对话，而不是只打开 App。
      ongoing.update(
        runs.length,
        text,
        primary?.sessionId ?? '',
        primary?.agentId ?? '',
      );
    } catch {
      // 原生模块不可用时忽略（旧安装包或非 Android 环境）。
    }
  }, [snapshot?.chatRuns]);

  /// 落盘 AsyncStorage：首次立即写入保证离线冷启动缓存就绪，后续变更加 2200ms 尾随防抖，
  /// 避免对话流式期间频繁整份序列化写盘阻塞 JS 线程。
  const schedulePersist = useCallback((next: Snapshot) => {
    if (Platform.OS === 'web') return;
    persistLatestRef.current = next;
    if (!persistWroteRef.current) {
      persistWroteRef.current = true;
      if (persistTimerRef.current) {
        clearTimeout(persistTimerRef.current);
        persistTimerRef.current = null;
      }
      AsyncStorage.setItem(SNAPSHOT_KEY, JSON.stringify(next)).catch(() => {});
      return;
    }
    if (persistTimerRef.current) clearTimeout(persistTimerRef.current);
    persistTimerRef.current = setTimeout(() => {
      persistTimerRef.current = null;
      const latest = persistLatestRef.current;
      if (latest) {
        AsyncStorage.setItem(SNAPSHOT_KEY, JSON.stringify(latest)).catch(() => {});
      }
    }, 2200);
  }, []);

  /// 切换/断开电脑时清空快照指纹与待写盘内容，避免旧主机的数据串台或被延迟写回。
  const resetPersistState = useCallback(() => {
    if (persistTimerRef.current) {
      clearTimeout(persistTimerRef.current);
      persistTimerRef.current = null;
    }
    persistLatestRef.current = null;
    persistWroteRef.current = false;
  }, []);

  /// Single write path for snapshots: React state, offline cache and the
  /// Android widget all follow the same data.
  const applySnapshot = useCallback(
    (incoming: Snapshot) => {
      const previous = snapshotRef.current;
      // 版本号一致且没有待同步的离线动作：服务端内容没变，直接跳过，
      // 不再整份 JSON.stringify / 事件检测 / 触发界面更新。
      if (
        incoming.version &&
        previous?.version === incoming.version &&
        pendingRef.current.length === 0
      ) {
        return false;
      }
      // 服务端快照里没有那些还在队列里的离线速记；先合并再落地，
      // 否则每次刷新都会把它们从界面上抹掉，看起来就像丢了。
      const merged = applyPendingToSnapshot(incoming, pendingRef.current);
      // 队列里还有本地速记/待办时，entries/todos 不能沿用旧分区引用，否则会盖掉刚合并进来的离线内容。
      const versioned =
        pendingRef.current.length > 0 && merged.sectionVersions
          ? {
              ...merged,
              sectionVersions: { ...merged.sectionVersions, entries: '', todos: '' },
            }
          : merged;
      const next = reconcileSnapshot(previous, versioned);
      if (next === previous) return false;
      snapshotRef.current = next;
      if (previous) detectSnapshotEvents(previous, next);
      setSnapshot(next);
      // 只有正在回复的会话预览（chatRuns）等临时字段变化时不写盘，避免流式期间反复序列化大快照。
      const ephemeralOnly =
        previous !== null &&
        next.projects === previous.projects &&
        next.agents === previous.agents &&
        next.entries === previous.entries &&
        next.proposals === previous.proposals &&
        next.todos === previous.todos &&
        next.stats === previous.stats &&
        next.config === previous.config &&
        next.usage === previous.usage &&
        next.timing === previous.timing &&
        next.chatSessionMeta === previous.chatSessionMeta &&
        next.notifications === previous.notifications;
      if (!ephemeralOnly) schedulePersist(next);
      return true;
    },
    [schedulePersist],
  );

  const patchSnapshot = useCallback(
    (update: (current: Snapshot) => Snapshot) => {
      const current = snapshotRef.current;
      if (!current) return;
      const updated = update(current);
      if (updated === current) return;
      // 本地乐观修改后清掉服务端版本号：下一次服务端快照即使版本没变也要重新落地，
      // 把本地临时状态与服务端对齐。
      const next: Snapshot = updated.version ? { ...updated, version: undefined } : updated;
      snapshotRef.current = next;
      setSnapshot(next);
      schedulePersist(next);
    },
    [schedulePersist],
  );

  const queueAction = useCallback((action: PendingInput) => {
    const next = mergePendingActions(pendingRef.current, action);
    pendingRef.current = next;
    setPending(next);
    void writePending(next);
  }, []);

  const discardPending = useCallback((match: (action: PendingAction) => boolean) => {
    const next = pendingRef.current.filter((action) => !match(action));
    pendingRef.current = next;
    setPending(next);
    void writePending(next);
  }, []);

  const markChatRecent = useCallback((keys: string[]) => {
    const cleaned = keys.map((key) => key.trim()).filter(Boolean);
    if (!cleaned.length) return;
    setChatRecent((current) => {
      const now = Date.now();
      const next: ChatRecentMap = { ...current };
      for (const key of cleaned) next[key] = now;
      const trimmed = Object.fromEntries(
        Object.entries(next)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 80),
      );
      AsyncStorage.setItem(CHAT_RECENT_KEY, JSON.stringify(trimmed)).catch(() => {});
      return trimmed;
    });
  }, []);

  const api = useMemo(
    () =>
      session
        ? new CompanionApi(
            session.baseUrl,
            session.deviceId,
            session.secret,
            session.altUrls,
          )
        : null,
    [session],
  );
  // The pairing/login experience is always dark; the saved palette only
  // applies after a session exists, so returning to login never renders
  // light-gray copy on a light background.
  const mode = appearance.mode;
  const palette = useMemo(
    () =>
      paletteForAppearance(
        session ? appearance : { ...DEFAULT_APPEARANCE, mode: 'dark' },
      ),
    [appearance, session],
  );

  // Keep the Android home-screen widget fed with the latest snapshot.
  // 只在项目/速记/待办内容变化时才重绘桌面组件，聊天流式输出或状态变化不再触发。
  const widgetProjects = snapshot?.projects;
  const widgetEntries = snapshot?.entries;
  const widgetTodos = snapshot?.todos;
  useEffect(() => {
    const current = snapshotRef.current;
    if (!current || Platform.OS !== 'android') return;
    let alive = true;
    const timer = setTimeout(() => {
      (async () => {
        try {
          const { buildWidgetData, writeWidgetData, WIDGET_NAME } = await import('../widget/data');
          const tab = (await AsyncStorage.getItem(WIDGET_TAB_KEY)) === 'todos' ? 'todos' : 'notes';
          const data = buildWidgetData(current, pending.length, tab);
          const fingerprint = JSON.stringify({ ...data, updatedAt: 0 });
          if (fingerprint === widgetFingerprintRef.current) return;
          widgetFingerprintRef.current = fingerprint;
          await writeWidgetData(data);
          if (!alive) return;
          const { requestWidgetUpdate } = await import('react-native-android-widget');
          const { LogTraceWidget } = await import('../widget/LogTraceWidget');
          await requestWidgetUpdate({
            widgetName: WIDGET_NAME,
            renderWidget: (info) => (
              <LogTraceWidget data={data} width={info.width} height={info.height} />
            ),
          });
        } catch {
          // The widget is optional; a failure must never break syncing.
        }
      })();
    }, 900);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [widgetProjects, widgetEntries, widgetTodos, pending.length]);

  // 组件原生「+」弹窗读取这份项目列表；alias 优先，方便快速选项目。
  useEffect(() => {
    if (!widgetProjects || Platform.OS !== 'android') return;
    const list = widgetProjects.map((project) => ({
      id: project.id,
      label: project.alias || project.name,
    }));
    const key = JSON.stringify(list);
    if (key === captureProjectsKeyRef.current) return;
    captureProjectsKeyRef.current = key;
    (async () => {
      try {
        const { File, Paths } = await import('expo-file-system');
        const file = new File(Paths.document, 'quick-capture-projects.json');
        file.write(key);
      } catch {
        // 组件弹窗是可选能力，写文件失败不影响主流程。
      }
    })();
  }, [widgetProjects]);

  useEffect(() => {
    mounted.current = true;
    (async () => {
      try {
        const [rawSession, rawHosts, rawActiveHost, storedAppearance, previousAppearance, storedTheme, rawSnapshot] =
          await Promise.all([
            storage.get(SESSION_KEY),
            storage.get(HOSTS_KEY),
            storage.get(ACTIVE_HOST_KEY),
            storage.get(APPEARANCE_KEY),
            storage.get(PREVIOUS_APPEARANCE_KEY),
            storage.get(LEGACY_THEME_KEY),
            Platform.OS === 'web' ? Promise.resolve(null) : AsyncStorage.getItem(SNAPSHOT_KEY),
          ]);
        // 离线队列要先读：合并缓存快照时要用它把没同步的速记补回来。
        const queued = await readPending();
        pendingRef.current = queued;
        setPending(queued);
        try {
          const rawRecent = Platform.OS === 'web' ? null : await AsyncStorage.getItem(CHAT_RECENT_KEY);
          if (rawRecent) {
            const parsedRecent = JSON.parse(rawRecent) as ChatRecentMap;
            if (parsedRecent && typeof parsedRecent === 'object') setChatRecent(parsedRecent);
          }
        } catch {
          // 最近对话记录损坏时忽略，不影响数据。
        }
        // 多台电脑：hosts 是主数据，SESSION_KEY 只保存当前激活的那一台，
        // 兼容旧版本只存一台的格式（首次启动自动迁移）。
        let list: HostProfile[] = [];
        if (rawHosts) {
          try {
            const parsed = JSON.parse(rawHosts) as HostProfile[];
            if (Array.isArray(parsed)) {
              list = parsed.filter(
                (host) => host && host.baseUrl && host.deviceId && host.secret,
              );
            }
          } catch {
            // 忽略损坏的列表，退回单机会话。
          }
        }
        if (list.length === 0 && rawSession) {
          try {
            const parsed = JSON.parse(rawSession) as Session;
            if (parsed?.baseUrl && parsed?.deviceId && parsed?.secret) {
              list = [
                {
                  ...parsed,
                  altUrls: Array.isArray(parsed.altUrls) ? parsed.altUrls : [],
                  id: parsed.deviceId,
                  addedAt: Date.now(),
                },
              ];
              await storage.set(HOSTS_KEY, JSON.stringify(list));
            }
          } catch {
            // 旧会话损坏时保持未配对状态。
          }
        }
        // 旧版本每次重新配对都会新增一条，按地址去重只保留最近的一条。
        const byUrl = new Map<string, HostProfile>();
        for (const host of list) {
          const key = normalizeBaseUrl(host.baseUrl);
          const current = byUrl.get(key);
          if (!current || (host.addedAt || 0) > (current.addedAt || 0)) {
            byUrl.set(key, host);
          }
        }
        if (byUrl.size !== list.length) {
          list = [...byUrl.values()];
          await storage.set(HOSTS_KEY, JSON.stringify(list));
        }
        const active =
          list.find((host) => host.id === rawActiveHost) ?? list[0] ?? null;
        setHosts(list);
        setActiveHostId(active?.id ?? '');
        if (active) {
          setSession(active);
          setActiveUrl(active.baseUrl);
          // Show the last known data immediately; the event loop will
          // replace it once the desktop answers.
          if (rawSnapshot) {
            try {
              const cached = JSON.parse(rawSnapshot) as Snapshot;
              if (cached && Array.isArray(cached.projects)) {
                // 缓存里可能没有最近几条离线速记，用队列补齐后再显示。
                const initial = applyPendingToSnapshot(cached, queued);
                snapshotRef.current = initial;
                setSnapshot(initial);
              }
            } catch {
              // Ignore a corrupt cache.
            }
          }
        }
        // The old global-token session is not accepted by the desktop any more.
        storage.remove(LEGACY_SESSION_KEY).catch(() => {});
        if (storedAppearance) {
          try {
            setAppearanceState(normalizeAppearance(JSON.parse(storedAppearance)));
          } catch {
            // Ignore a corrupt appearance value.
          }
        } else if (previousAppearance) {
          try {
            const parsed = JSON.parse(previousAppearance) as {
              theme?: string;
              font?: string;
              size?: string;
            };
            const preset = LEGACY_PRESET_MAP[parsed.theme ?? ''] ?? {
              color: 'graphite' as const,
              mode: 'dark' as const,
            };
            setAppearanceState({
              ...DEFAULT_APPEARANCE,
              color: preset.color,
              mode: preset.mode,
              size: (['sm', 'md', 'lg', 'xl'] as const).includes(
                parsed.size as 'sm' | 'md' | 'lg' | 'xl',
              )
                ? (parsed.size as Appearance['size'])
                : 'md',
            });
          } catch {
            // Ignore a corrupt appearance value.
          }
        } else if (storedTheme === 'light' || storedTheme === 'dark') {
          setAppearanceState({
            ...DEFAULT_APPEARANCE,
            mode: storedTheme,
          });
        }
      } catch {
        // Corrupt storage should never block the app.
      } finally {
        if (mounted.current) setLoading(false);
      }
    })();
    return () => {
      mounted.current = false;
    };
  }, []);

  const refresh = useCallback(
    async (silent = false) => {
      if (!api) return;
      // 后台静默刷新不翻转 syncing：避免每 20 秒让所有下拉刷新指示器和状态条重绘。
      if (!silent) setSyncing(true);
      try {
        const next = await api.snapshotIfChanged(snapshotRef.current?.version);
        if (!mounted.current) return;
        const applied = next ? applySnapshot(next) : false;
        setOnline(true);
        if (applied) setLastSync(Date.now());
        setActiveUrl(api.baseUrl);
        setError('');
      } catch (e) {
        if (!mounted.current) return;
        setOnline(false);
        // 首次离线启动且没有缓存快照时，给一份空白底稿：概览仍能当单机备忘录用。
        if (!snapshotRef.current) applySnapshot(EMPTY_SNAPSHOT);
        if (!silent) setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (!silent && mounted.current) setSyncing(false);
      }
    },
    [api, applySnapshot],
  );

  // Replay offline actions as soon as the desktop becomes reachable.
  useEffect(() => {
    if (!api || !online || pending.length === 0 || flushing.current) return;
    let retry: ReturnType<typeof setTimeout> | null = null;
    (async () => {
      flushing.current = true;
      try {
        // 可能有多轮：回放期间用户又记了新东西，或者上一轮刚拿到本地 id 的真实映射。
        let rounds = 0;
        while (mounted.current && pendingRef.current.length > 0 && rounds < 4) {
          rounds += 1;
          const queue = [...pendingRef.current];
          const queueIds = new Set(queue.map((action) => action.id));
          const localMap = new Map<string, string>();
          const settled = new Set<string>();
          let progressed = false;
          for (const action of queue) {
            if (!mounted.current) break;
            try {
              const createdId = await replayPending(api, action, localMap);
              if (action.kind === 'capture' && action.localId && createdId) {
                localMap.set(action.localId, createdId);
              }
              settled.add(action.id);
              progressed = true;
            } catch (e) {
              // 永久失败也结算掉；网络抖动等临时错误保留到下一轮重试。
              if (isPermanentReplayError(e)) settled.add(action.id);
            }
          }
          if (!mounted.current) return;
          // 按 id 只移除已结算的动作：回放期间新加/合并进来的动作会自然保留；
          // 本轮 capture 拿到的真实 id 也顺手写回剩余动作的引用里。
          const rewrite = (action: PendingAction): PendingAction => {
            if (
              (action.kind === 'note_status' || action.kind === 'note_edit') &&
              localMap.has(action.noteId)
            ) {
              return { ...action, noteId: localMap.get(action.noteId)! };
            }
            if (
              (action.kind === 'todo_status' || action.kind === 'run' || action.kind === 'stop') &&
              localMap.has(action.todoId)
            ) {
              return { ...action, todoId: localMap.get(action.todoId)! };
            }
            if (action.kind === 'delete_entry' && localMap.has(action.entryId)) {
              return { ...action, entryId: localMap.get(action.entryId)! };
            }
            return action;
          };
          const hadNew = pendingRef.current.some((action) => !queueIds.has(action.id));
          const remaining = sanitizePending(
            pendingRef.current
              .filter((action) => !settled.has(action.id))
              .map(rewrite),
          );
          const shrank = remaining.length !== pendingRef.current.length;
          pendingRef.current = remaining;
          setPending(remaining);
          void writePending(remaining);
          if (progressed) {
            try {
              const next = await api.snapshot();
              if (mounted.current) applySnapshot(next);
            } catch {
              // Keep the optimistic copy; the next sync will reconcile.
            }
          }
          if (remaining.length === 0 || (!progressed && !hadNew && !shrank)) break;
        }
      } finally {
        flushing.current = false;
      }
      // 还有没成功的动作且当前仍在线（短暂抖动等）：过几秒自动重试，避免队列卡住。
      if (mounted.current && onlineRef.current && pendingRef.current.length > 0) {
        retry = setTimeout(() => {
          if (mounted.current && onlineRef.current && pendingRef.current.length > 0) {
            setFlushTick((value) => value + 1);
          }
        }, 4000);
      }
    })();
    return () => {
      if (retry) clearTimeout(retry);
    };
  }, [api, online, pending.length, applySnapshot, flushTick]);

  useEffect(() => {
    if (!api) return;
    let closed = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let revision = 0;
    let delay = 2_000;

    // 事件驱动同步：先挂一个 20 秒长轮询，桌面端任何写操作都会立刻唤醒，
    // 然后拉一次快照。没有变化时到期重挂，网络断开则指数退避重连。
    const loop = async () => {
      if (closed) return;
      try {
        const result = await api.events(revision, 10_000);
        if (closed) return;
        revision = result.revision;
        if (result.changed) {
          // 带上本地版本号：服务端内容没变时直接 204，跳过下载/解密/解析。
          const next = await api.snapshotIfChanged(snapshotRef.current?.version);
          if (closed) return;
          if (next && applySnapshot(next)) setLastSync(Date.now());
          setActiveUrl(api.baseUrl);
        } else {
          // 桌面端没有变化（或事件等待名额已满）：稍等再重新挂起，避免空转。
          await new Promise((resolve) => setTimeout(resolve, 500));
          if (closed) return;
        }
        setOnline(true);
        setError('');
        delay = 2_000;
        void loop();
      } catch (e) {
        if (closed) return;
        setOnline(false);
        timer = setTimeout(() => void loop(), delay);
        delay = Math.min(delay * 2, 30_000);
      }
    };
    void loop();

    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        // 桌面组件是在无界面任务里改队列的；回到前台先重读队列并叠加到当前快照，
        // 再刷新服务端数据，备忘录勾选/删除就能立刻和组件保持一致。
        void (async () => {
          try {
            const queued = await readPending();
            if (closed) return;
            const changed = JSON.stringify(queued) !== JSON.stringify(pendingRef.current);
            pendingRef.current = queued;
            setPending(queued);
            const current = snapshotRef.current;
            if (current && changed) {
              const next = applyPendingToSnapshot(current, queued);
              if (next !== current) {
                snapshotRef.current = next;
                setSnapshot(next);
                schedulePersist(next);
              }
            }
          } catch {
            // 队列读取失败不影响后面的刷新。
          }
          if (!closed) {
            // 回到前台：重置线路偏好（在家重新优先局域网），再按版本条件刷新快照。
            api.resetNetworkPreference?.();
            revision = 0;
            void refresh(true);
          }
        })();
      }
    });
    return () => {
      closed = true;
      if (timer) clearTimeout(timer);
      subscription.remove();
    };
  }, [api, refresh, applySnapshot, schedulePersist]);

  // 原生 Agent 会话日志（Claude/Codex/Gemini 等）更新不会触发桌面端账本事件，
  // 前台每 20 秒先问一次快照版本（几十字节），版本没变就不拉整份快照。
  useEffect(() => {
    if (!api || !online) return;
    const timer = setInterval(() => {
      if (AppState.currentState !== 'active') return;
      void (async () => {
        try {
          const meta = await api.snapshotMeta();
          if (meta?.version && meta.version === snapshotRef.current?.version) return;
          const next = await api.snapshotIfChanged(snapshotRef.current?.version);
          if (next && mounted.current && applySnapshot(next)) setLastSync(Date.now());
          if (mounted.current) setOnline(true);
        } catch (e) {
          // 旧版桌面端没有 /snapshot/meta：退回条件拉取完整快照。
          if ((e as { status?: number } | null)?.status === 404) {
            void refresh(true);
          }
        }
      })();
    }, 20_000);
    return () => clearInterval(timer);
  }, [api, online, applySnapshot, refresh]);

  const pair = useCallback(async (payload: PairPayload) => {
    const primary = payload.urls[0];
    if (!primary) throw new Error('配对信息里没有可用地址');
    setReportedDeviceName(await resolveDeviceName());
    const nextApi = new CompanionApi(
      primary,
      payload.deviceId,
      payload.secret,
      payload.urls.slice(1),
    );
    const first = await nextApi.snapshot();
    // 二维码里的 name 是旧版留下的设备名，可能编码不对；按列表顺序给一个好认的默认名。
    const existing = hosts.find((host) => host.id === payload.deviceId);
    const name = existing?.name?.trim() || `电脑 ${hosts.length + 1}`;
    const next: Session = {
      baseUrl: nextApi.baseUrl,
      // 首个地址失败、备用地址连上时，工作地址会变成备用那一个；
      // 这里去掉与工作地址重复的备用项，避免列表里出现两条一样的地址。
      altUrls: nextApi.altUrls.filter(
        (url) => normalizeBaseUrl(url) !== normalizeBaseUrl(nextApi.baseUrl),
      ),
      deviceId: payload.deviceId,
      secret: payload.secret,
      name,
    };
    const profile: HostProfile = {
      ...next,
      id: payload.deviceId,
      addedAt: Date.now(),
    };
    setHosts((current) => {
      const kept = current.filter(
        (host) =>
          host.id !== profile.id &&
          normalizeBaseUrl(host.baseUrl) !== normalizeBaseUrl(profile.baseUrl),
      );
      const merged = [...kept, profile];
      storage.set(HOSTS_KEY, JSON.stringify(merged)).catch(() => {});
      return merged;
    });
    setActiveHostId(profile.id);
    await storage.set(ACTIVE_HOST_KEY, profile.id);
    await storage.set(SESSION_KEY, JSON.stringify(next));
    setSession(next);
    applySnapshot(first);
    setOnline(true);
    setError('');
    setLastSync(Date.now());
    setActiveUrl(nextApi.baseUrl);
  }, [applySnapshot, hosts]);

  /// 在多台已配对的电脑之间切换：清掉上一台的缓存，避免数据串台。
  const switchHost = useCallback(
    async (id: string) => {
      if (id === activeHostId) return;
      const target = hosts.find((host) => host.id === id);
      if (!target) throw new Error('这台电脑已从列表里移除');
      await storage.set(ACTIVE_HOST_KEY, id);
      await storage.set(SESSION_KEY, JSON.stringify(target));
      setActiveHostId(id);
      setSession(target);
      setSnapshot(null);
      snapshotRef.current = null;
      resetPersistState();
      setOnline(false);
      setError('');
      setLastSync(null);
      setActiveUrl(target.baseUrl);
      if (Platform.OS !== 'web') {
        AsyncStorage.removeItem(SNAPSHOT_KEY).catch(() => {});
      }
    },
    [activeHostId, hosts, resetPersistState],
  );

  /// 修改电脑地址或备注：换网络后不用重新扫码配对。
  const updateHost = useCallback(
    async (
      id: string,
      patch: { baseUrl?: string; name?: string; altUrls?: string[] },
    ) => {
      const current = hosts.find((host) => host.id === id);
      if (!current) throw new Error('这台电脑已从列表里移除');
      const baseUrl = patch.baseUrl ? normalizeBaseUrl(patch.baseUrl) : current.baseUrl;
      const altUrls = patch.altUrls
        ? patch.altUrls
            .map((value) => {
              try {
                return normalizeBaseUrl(value);
              } catch {
                return '';
              }
            })
            .filter((value) => Boolean(value) && value !== baseUrl)
        : current.altUrls;
      const next: HostProfile = { ...current, ...patch, baseUrl, altUrls };
      const list = hosts.map((host) => (host.id === id ? next : host));
      setHosts(list);
      await storage.set(HOSTS_KEY, JSON.stringify(list));
      if (id === activeHostId) {
        await storage.set(SESSION_KEY, JSON.stringify(next));
        setSession(next);
        setSnapshot(null);
        snapshotRef.current = null;
        resetPersistState();
        setOnline(false);
        setError('');
        setActiveUrl(baseUrl);
      }
    },
    [hosts, activeHostId, resetPersistState],
  );

  const act = useCallback(
    async <T,>(run: (client: CompanionApi) => Promise<T>) => {
      if (!api) throw new Error('还没有配对桌面端');
      const result = await run(api);
      await refresh(true);
      return result;
    },
    [api, refresh],
  );

  /// 删除一台已配对的电脑。删当前电脑时自动切到列表里的下一台。
  const removeHost = useCallback(
    async (id: string) => {
      const rest = hosts.filter((host) => host.id !== id);
      setHosts(rest);
      await storage.set(HOSTS_KEY, JSON.stringify(rest));
      if (id !== activeHostId) return;
      const next = rest[0] ?? null;
      if (Platform.OS !== 'web') {
        AsyncStorage.removeItem(SNAPSHOT_KEY).catch(() => {});
      }
      pendingRef.current = [];
      setPending([]);
      void writePending([]);
      setSnapshot(null);
      snapshotRef.current = null;
      resetPersistState();
      setLastSync(null);
      if (next) {
        await storage.set(ACTIVE_HOST_KEY, next.id);
        await storage.set(SESSION_KEY, JSON.stringify(next));
        setActiveHostId(next.id);
        setSession(next);
        setOnline(false);
        setActiveUrl(next.baseUrl);
      } else {
        await storage.remove(SESSION_KEY);
        await storage.remove(ACTIVE_HOST_KEY);
        setActiveHostId('');
        setSession(null);
        setOnline(false);
        setActiveUrl('');
      }
      setError('');
    },
    [hosts, activeHostId, resetPersistState],
  );

  const disconnect = useCallback(async () => {
    if (api) {
      // Remove the device on the desktop too; cap the wait so a dead network
      // never blocks the local logout.
      try {
        await Promise.race([
          api.revokeSelf(),
          new Promise<void>((resolve) => setTimeout(resolve, 2500)),
        ]);
      } catch {
        // Local logout still proceeds.
      }
    }
    const rest = hosts.filter((host) => host.id !== activeHostId);
    const next = rest[0] ?? null;
    setHosts(rest);
    await storage.set(HOSTS_KEY, JSON.stringify(rest));
    if (Platform.OS !== 'web') {
      AsyncStorage.removeItem(SNAPSHOT_KEY).catch(() => {});
    }
    pendingRef.current = [];
    setPending([]);
    void writePending([]);
    setSnapshot(null);
    snapshotRef.current = null;
    resetPersistState();
    setLastSync(null);
    if (next) {
      // 还有别的电脑：直接切过去，不打断使用。
      await storage.set(ACTIVE_HOST_KEY, next.id);
      await storage.set(SESSION_KEY, JSON.stringify(next));
      setActiveHostId(next.id);
      setSession(next);
      setOnline(false);
      setActiveUrl(next.baseUrl);
    } else {
      await storage.remove(SESSION_KEY);
      await storage.remove(ACTIVE_HOST_KEY);
      setActiveHostId('');
      setSession(null);
      setOnline(false);
      setActiveUrl('');
    }
    setError('');
  }, [api, hosts, activeHostId, resetPersistState]);

  const checkUpdate = useCallback(
    async (manual = false): Promise<UpdateInfo | null> => {
      if (Platform.OS !== 'android') {
        if (manual) setUpdateError('当前平台请通过对应安装渠道更新');
        return null;
      }
      if (updateCheckingRef.current) return null;
      updateCheckingRef.current = true;
      setUpdateChecking(true);
      if (manual) setUpdateError('');
      try {
        const candidates = manifestCandidatesFromSession(
          session?.baseUrl,
          session?.altUrls ?? [],
        );
        const found = await checkForUpdate(candidates);
        setUpdateInfo(found);
        if (!found) {
          setUpdateError(manual ? `当前已是最新版本 v${currentAppVersion()}` : '');
          return null;
        }
        if (manual) setUpdateError(`发现新版本 v${found.version}`);
        return found;
      } catch {
        setUpdateError(manual ? '检查更新失败，请检查网络后重试' : '');
        return null;
      } finally {
        updateCheckingRef.current = false;
        setUpdateChecking(false);
      }
    },
    [session?.baseUrl, session?.altUrls],
  );

  const installUpdate = useCallback(async (): Promise<boolean> => {
    if (!updateInfo || updateInstalling) return false;
    setUpdateInstalling(true);
    setUpdateProgress(null);
    setUpdateError('');
    try {
      await downloadAndInstallApk(updateInfo, (fraction) => {
        setUpdateProgress(fraction);
      });
      setUpdateError('安装包已下载完成，请在系统安装界面完成安装');
      return true;
    } catch (e) {
      setUpdateError(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setUpdateInstalling(false);
    }
  }, [updateInfo, updateInstalling]);

  // 启动后自动检测一次新版本；App 回到前台时再静默检测一次。
  useEffect(() => {
    if (Platform.OS !== 'android' || loading) return;
    const timer = setTimeout(() => {
      void checkUpdate(false);
    }, 1800);
    return () => clearTimeout(timer);
  }, [loading, checkUpdate]);

  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') void checkUpdate(false);
    });
    return () => subscription.remove();
  }, [checkUpdate]);

  const setAppearance = useCallback((patch: Partial<Appearance>) => {
    setAppearanceState((current) => {
      const next = { ...current, ...patch };
      storage.set(APPEARANCE_KEY, JSON.stringify(next)).catch(() => {});
      return next;
    });
  }, []);

  const value = useMemo<AppContextValue>(
    () => ({
      session,
    api,
    snapshot,
    palette,
    mode,
    appearance,
    loading,
    syncing,
    online,
    error,
    lastSync,
    activeUrl,
    pending,
    hosts,
    activeHostId,
    switchHost,
    updateHost,
    removeHost,
    setAppearance,
    pair,
    refresh,
    act,
    queueAction,
    discardPending,
    chatRecent,
    markChatRecent,
    patchSnapshot,
    disconnect,
    updateInfo,
    updateChecking,
    updateProgress,
    updateInstalling,
    updateError,
    checkUpdate,
    installUpdate,
    }),
    [
      session,
      api,
      snapshot,
      palette,
      mode,
      appearance,
      loading,
      syncing,
      online,
      error,
      lastSync,
      activeUrl,
      pending,
      hosts,
      activeHostId,
      switchHost,
      updateHost,
      removeHost,
      setAppearance,
      pair,
      refresh,
      act,
      queueAction,
      discardPending,
      chatRecent,
      markChatRecent,
      patchSnapshot,
      disconnect,
      updateInfo,
      updateChecking,
      updateProgress,
      updateInstalling,
      updateError,
      checkUpdate,
      installUpdate,
    ],
  );

  const themeValue = useMemo<ThemeSlice>(
    () => ({ palette, mode, appearance }),
    [palette, mode, appearance],
  );
  const syncValue = useMemo<SyncSlice>(
    () => ({ loading, syncing, online, error, lastSync, activeUrl }),
    [loading, syncing, online, error, lastSync, activeUrl],
  );
  const updateValue = useMemo<UpdateSlice>(
    () => ({
      info: updateInfo,
      checking: updateChecking,
      progress: updateProgress,
      installing: updateInstalling,
      error: updateError,
    }),
    [updateInfo, updateChecking, updateProgress, updateInstalling, updateError],
  );

  // 动作表指向最新闭包，但方法身份不变，组件订阅动作时不会因为依赖变化重渲染。
  actionsHolder.current = value;

  // 把状态镜像到外部 store：订阅了对应切片的组件才会更新，AppProvider 自身不包 Context。
  useLayoutEffect(() => {
    updateMirror({
      session,
      api,
      hosts,
      activeHostId,
      theme: themeValue,
      sync: syncValue,
      snapshot,
      pending,
      chatRecent,
      update: updateValue,
    });
  }, [
    session,
    api,
    hosts,
    activeHostId,
    themeValue,
    syncValue,
    snapshot,
    pending,
    chatRecent,
    updateValue,
  ]);

  return <>{children}</>;
}

/** 旧的全量订阅入口：保留给尚未迁移的组件，新代码请用细粒度 hooks。 */
export function useApp(): AppContextValue {
  const state = useMirror((s) => s);
  return useMemo<AppContextValue>(
    () => ({
      session: state.session,
      api: state.api,
      snapshot: state.snapshot,
      palette: state.theme.palette,
      mode: state.theme.mode,
      appearance: state.theme.appearance,
      loading: state.sync.loading,
      syncing: state.sync.syncing,
      online: state.sync.online,
      error: state.sync.error,
      lastSync: state.sync.lastSync,
      activeUrl: state.sync.activeUrl,
      pending: state.pending,
      chatRecent: state.chatRecent,
      hosts: state.hosts,
      activeHostId: state.activeHostId,
      updateInfo: state.update.info,
      updateChecking: state.update.checking,
      updateProgress: state.update.progress,
      updateInstalling: state.update.installing,
      updateError: state.update.error,
      ...appActions,
    }),
    [state],
  );
}
