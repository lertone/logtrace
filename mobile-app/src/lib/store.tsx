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
import * as SecureStore from 'expo-secure-store';
import { CompanionApi, type PairPayload } from './api';
import type { Snapshot } from './types';
import { paletteFor, type Palette, type ThemeMode } from './theme';

const SESSION_KEY = 'logtrace.session.v2';
const LEGACY_SESSION_KEY = 'logtrace.session.v1';
const THEME_KEY = 'logtrace.theme.v1';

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
  loading: boolean;
  syncing: boolean;
  online: boolean;
  error: string;
  lastSync: number | null;
  /// Address that actually answered the last request (LAN / mesh / relay).
  activeUrl: string;
  toggleTheme: () => Promise<void>;
  pair: (payload: PairPayload) => Promise<void>;
  refresh: (silent?: boolean) => Promise<void>;
  act: <T>(run: (api: CompanionApi) => Promise<T>) => Promise<T>;
  disconnect: () => Promise<void>;
}

const AppContext = createContext<AppContextValue | null>(null);

export function AppProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [mode, setMode] = useState<ThemeMode>('dark');
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [online, setOnline] = useState(false);
  const [error, setError] = useState('');
  const [lastSync, setLastSync] = useState<number | null>(null);
  const [activeUrl, setActiveUrl] = useState('');
  const mounted = useRef(true);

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
  // The pairing/login experience is always dark; the saved light theme only
  // applies after a session exists, so returning to login never renders
  // light-gray copy on a light background.
  const palette = useMemo(() => paletteFor(session ? mode : 'dark'), [mode, session]);

  // Keep the Android home-screen widget fed with the latest snapshot.
  useEffect(() => {
    if (!snapshot || Platform.OS !== 'android') return;
    let alive = true;
    (async () => {
      try {
        const { buildWidgetData, writeWidgetData, WIDGET_NAME } = await import('../widget/data');
        const data = buildWidgetData(snapshot);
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
  }, [snapshot]);

  useEffect(() => {
    mounted.current = true;
    (async () => {
      try {
        const [rawSession, storedTheme] = await Promise.all([
          storage.get(SESSION_KEY),
          storage.get(THEME_KEY),
        ]);
        if (rawSession) {
          const parsed = JSON.parse(rawSession) as Session;
          if (parsed?.baseUrl && parsed?.deviceId && parsed?.secret) {
            setSession({
              ...parsed,
              altUrls: Array.isArray(parsed.altUrls) ? parsed.altUrls : [],
            });
            setActiveUrl(parsed.baseUrl);
          }
        }
        // The old global-token session is not accepted by the desktop any more.
        storage.remove(LEGACY_SESSION_KEY).catch(() => {});
        if (storedTheme === 'light' || storedTheme === 'dark') setMode(storedTheme);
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
        setSnapshot(next);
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
    [api],
  );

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
          setSnapshot(next);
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
  }, [api, refresh]);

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
    setSnapshot(first);
    setOnline(true);
    setError('');
    setLastSync(Date.now());
    setActiveUrl(nextApi.baseUrl);
  }, []);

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
    setSession(null);
    setSnapshot(null);
    setOnline(false);
    setError('');
    setLastSync(null);
    setActiveUrl('');
  }, [api]);

  const toggleTheme = useCallback(async () => {
    const next = mode === 'dark' ? 'light' : 'dark';
    setMode(next);
    await storage.set(THEME_KEY, next);
  }, [mode]);

  const value: AppContextValue = {
    session,
    api,
    snapshot,
    palette,
    mode,
    loading,
    syncing,
    online,
    error,
    lastSync,
    activeUrl,
    toggleTheme,
    pair,
    refresh,
    act,
    disconnect,
  };

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppContextValue {
  const context = useContext(AppContext);
  if (!context) throw new Error('useApp must be used inside AppProvider');
  return context;
}
