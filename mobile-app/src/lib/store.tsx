import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { AppState, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { CompanionApi, type PairPayload } from './api';
import {
  readPending,
  writePending,
  type PendingAction,
  type PendingInput,
} from './pending';
import type { Snapshot } from './types';
import {
  DEFAULT_APPEARANCE,
  normalizeAppearance,
  paletteForAppearance,
  type Appearance,
  type Palette,
  type ThemeMode,
} from './theme';
import { SESSION_KEY, SNAPSHOT_KEY, WIDGET_TAB_KEY } from './keys';

const LEGACY_SESSION_KEY = 'logtrace.session.v1';
const LEGACY_THEME_KEY = 'logtrace.theme.v1';
const APPEARANCE_KEY = 'logtrace.appearance.v2';
const PREVIOUS_APPEARANCE_KEY = 'logtrace.appearance.v1';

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
  setAppearance: (patch: Partial<Appearance>) => void;
  pair: (payload: PairPayload) => Promise<void>;
  refresh: (silent?: boolean) => Promise<void>;
  act: <T>(run: (api: CompanionApi) => Promise<T>) => Promise<T>;
  /// Persist an action for replay and show it optimistically in the snapshot.
  queueAction: (action: PendingInput) => void;
  /// Optimistically patch the cached snapshot (offline capture / status).
  patchSnapshot: (update: (snapshot: Snapshot) => Snapshot) => void;
  disconnect: () => Promise<void>;
}

async function replayPending(client: CompanionApi, action: PendingAction) {
  switch (action.kind) {
    case 'capture':
      await client.capture(action.projectId, action.content, action.noteKind);
      return;
    case 'note_status':
      await client.setNoteStatus(action.noteId, action.done);
      return;
    case 'todo_status':
      await client.setTodoStatus(action.todoId, action.status);
      return;
    case 'run':
      await client.runTodo(action.todoId, action.agentId);
      return;
    case 'stop':
      await client.stopTodo(action.todoId);
      return;
    case 'delete_entry':
      await client.deleteEntry(action.entryId);
      return;
  }
}

const AppContext = createContext<AppContextValue | null>(null);
/// Typography lives in its own context so the ~150 Text nodes in the app do
/// not re-render every time the desktop pushes a new snapshot.
const AppearanceContext = createContext<Appearance>(DEFAULT_APPEARANCE);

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
  const mounted = useRef(true);
  const pendingRef = useRef<PendingAction[]>([]);
  const flushing = useRef(false);

  /// Single write path for snapshots: React state, offline cache and the
  /// Android widget all follow the same data.
  const applySnapshot = useCallback((next: Snapshot) => {
    setSnapshot(next);
    if (Platform.OS !== 'web') {
      AsyncStorage.setItem(SNAPSHOT_KEY, JSON.stringify(next)).catch(() => {});
    }
  }, []);

  const patchSnapshot = useCallback(
    (update: (current: Snapshot) => Snapshot) => {
      setSnapshot((current) => {
        if (!current) return current;
        const next = update(current);
        if (Platform.OS !== 'web') {
          AsyncStorage.setItem(SNAPSHOT_KEY, JSON.stringify(next)).catch(() => {});
        }
        return next;
      });
    },
    [],
  );

  const queueAction = useCallback((action: PendingInput) => {
    const existing = pendingRef.current;
    // A note/todo that only exists on the phone has no server id yet. Deleting
    // it offline should cancel the queued capture instead of queueing an id the
    // desktop will never know.
    if (
      (action.kind === 'delete_entry' && action.entryId.startsWith('local-')) ||
      (action.kind === 'note_status' && action.noteId.startsWith('local-')) ||
      ((action.kind === 'todo_status' || action.kind === 'run' || action.kind === 'stop') &&
        action.todoId.startsWith('local-todo-'))
    ) {
      const target =
        action.kind === 'delete_entry'
          ? action.entryId
          : action.kind === 'note_status'
            ? action.noteId
            : action.todoId;
      const kept = existing.filter(
        (item) => !(item.kind === 'capture' && item.localId === target),
      );
      pendingRef.current = kept;
      setPending(kept);
      void writePending(kept);
      return;
    }
    const saved = {
      ...action,
      id: `pending-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      at: Date.now(),
    } as PendingAction;
    const next = [...existing, saved];
    pendingRef.current = next;
    setPending(next);
    void writePending(next);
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
  useEffect(() => {
    if (!snapshot || Platform.OS !== 'android') return;
    let alive = true;
    (async () => {
      try {
        const { buildWidgetData, writeWidgetData, WIDGET_NAME } = await import('../widget/data');
        const tab = (await AsyncStorage.getItem(WIDGET_TAB_KEY)) === 'todos' ? 'todos' : 'notes';
        const data = buildWidgetData(snapshot, pending.length, tab);
        await writeWidgetData(data);
        if (!alive) return;
        const { requestWidgetUpdate } = await import('react-native-android-widget');
        const { LogTraceWidget } = await import('../widget/LogTraceWidget');
        await requestWidgetUpdate({
          widgetName: WIDGET_NAME,
          renderWidget: () => <LogTraceWidget data={data} />,
        });
      } catch {
        // The widget is optional; a failure must never break syncing.
      }
    })();
    return () => {
      alive = false;
    };
  }, [snapshot, pending.length]);

  useEffect(() => {
    mounted.current = true;
    (async () => {
      try {
        const [rawSession, storedAppearance, previousAppearance, storedTheme, rawSnapshot] =
          await Promise.all([
            storage.get(SESSION_KEY),
            storage.get(APPEARANCE_KEY),
            storage.get(PREVIOUS_APPEARANCE_KEY),
            storage.get(LEGACY_THEME_KEY),
            Platform.OS === 'web' ? Promise.resolve(null) : AsyncStorage.getItem(SNAPSHOT_KEY),
          ]);
        if (rawSession) {
          const parsed = JSON.parse(rawSession) as Session;
          if (parsed?.baseUrl && parsed?.deviceId && parsed?.secret) {
            setSession({
              ...parsed,
              altUrls: Array.isArray(parsed.altUrls) ? parsed.altUrls : [],
            });
            setActiveUrl(parsed.baseUrl);
            // Show the last known data immediately; the event loop will
            // replace it once the desktop answers.
            if (rawSnapshot) {
              try {
                const cached = JSON.parse(rawSnapshot) as Snapshot;
                if (cached && Array.isArray(cached.projects)) setSnapshot(cached);
              } catch {
                // Ignore a corrupt cache.
              }
            }
          }
        }
        const queued = await readPending();
        pendingRef.current = queued;
        setPending(queued);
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
      setSyncing(true);
      try {
        const next = await api.snapshot();
        if (!mounted.current) return;
        applySnapshot(next);
        setOnline(true);
        setLastSync(Date.now());
        setActiveUrl(api.baseUrl);
        setError('');
      } catch (e) {
        if (!mounted.current) return;
        setOnline(false);
        if (!silent) setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (mounted.current) setSyncing(false);
      }
    },
    [api, applySnapshot],
  );

  // Replay offline actions as soon as the desktop becomes reachable.
  useEffect(() => {
    if (!api || !online || pending.length === 0 || flushing.current) return;
    let cancelled = false;
    (async () => {
      flushing.current = true;
      const queue = [...pendingRef.current];
      const failed: PendingAction[] = [];
      for (const action of queue) {
        try {
          await replayPending(api, action);
        } catch {
          failed.push(action);
        }
      }
      if (cancelled) return;
      pendingRef.current = failed;
      setPending(failed);
      void writePending(failed);
      if (failed.length !== queue.length) {
        try {
          const next = await api.snapshot();
          if (!cancelled) applySnapshot(next);
        } catch {
          // Keep the optimistic copy; the next sync will reconcile.
        }
      }
      flushing.current = false;
    })();
    return () => {
      cancelled = true;
    };
  }, [api, online, pending.length, applySnapshot]);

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
          const next = await api.snapshot();
          if (closed) return;
          applySnapshot(next);
          setLastSync(Date.now());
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
        revision = 0;
        refresh(true);
      }
    });
    return () => {
      closed = true;
      if (timer) clearTimeout(timer);
      subscription.remove();
    };
  }, [api, refresh, applySnapshot]);

  const pair = useCallback(async (payload: PairPayload) => {
    const primary = payload.urls[0];
    if (!primary) throw new Error('配对信息里没有可用地址');
    const nextApi = new CompanionApi(
      primary,
      payload.deviceId,
      payload.secret,
      payload.urls.slice(1),
    );
    const first = await nextApi.snapshot();
    const next: Session = {
      baseUrl: nextApi.baseUrl,
      altUrls: nextApi.altUrls,
      deviceId: payload.deviceId,
      secret: payload.secret,
      name: payload.name,
    };
    await storage.set(SESSION_KEY, JSON.stringify(next));
    setSession(next);
    applySnapshot(first);
    setOnline(true);
    setError('');
    setLastSync(Date.now());
    setActiveUrl(nextApi.baseUrl);
  }, [applySnapshot]);

  const act = useCallback(
    async <T,>(run: (client: CompanionApi) => Promise<T>) => {
      if (!api) throw new Error('还没有配对桌面端');
      const result = await run(api);
      await refresh(true);
      return result;
    },
    [api, refresh],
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
    await storage.remove(SESSION_KEY);
    if (Platform.OS !== 'web') {
      AsyncStorage.removeItem(SNAPSHOT_KEY).catch(() => {});
    }
    pendingRef.current = [];
    setPending([]);
    void writePending([]);
    setSession(null);
    setSnapshot(null);
    setOnline(false);
    setError('');
    setLastSync(null);
    setActiveUrl('');
  }, [api]);

  const setAppearance = useCallback((patch: Partial<Appearance>) => {
    setAppearanceState((current) => {
      const next = { ...current, ...patch };
      storage.set(APPEARANCE_KEY, JSON.stringify(next)).catch(() => {});
      return next;
    });
  }, []);

  const value: AppContextValue = {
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
    setAppearance,
    pair,
    refresh,
    act,
    queueAction,
    patchSnapshot,
    disconnect,
  };

  return (
    <AppearanceContext.Provider value={appearance}>
      <AppContext.Provider value={value}>{children}</AppContext.Provider>
    </AppearanceContext.Provider>
  );
}

export function useAppearance(): Appearance {
  return useContext(AppearanceContext);
}

export function useApp(): AppContextValue {
  const context = useContext(AppContext);
  if (!context) throw new Error('useApp must be used inside AppProvider');
  return context;
}
