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
import { CompanionApi } from './api';
import type { Snapshot } from './types';
import { paletteFor, type Palette, type ThemeMode } from './theme';

const SESSION_KEY = 'logtrace.session.v1';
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
  token: string;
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
  toggleTheme: () => Promise<void>;
  pair: (baseUrl: string, token: string) => Promise<void>;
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
  const mounted = useRef(true);

  const api = useMemo(
    () => (session ? new CompanionApi(session.baseUrl, session.token) : null),
    [session],
  );
  const palette = useMemo(() => paletteFor(mode), [mode]);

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
          if (parsed?.baseUrl && parsed?.token) setSession(parsed);
        }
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
    refresh(true);
    const timer = setInterval(() => refresh(true), 8_000);
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') refresh(true);
    });
    return () => {
      clearInterval(timer);
      subscription.remove();
    };
  }, [api, refresh]);

  const pair = useCallback(async (baseUrl: string, token: string) => {
    const nextApi = new CompanionApi(baseUrl, token);
    const first = await nextApi.snapshot();
    const next: Session = { baseUrl: nextApi.baseUrl, token: nextApi.token };
    await storage.set(SESSION_KEY, JSON.stringify(next));
    setSession(next);
    setSnapshot(first);
    setOnline(true);
    setError('');
    setLastSync(Date.now());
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
    await storage.remove(SESSION_KEY);
    setSession(null);
    setSnapshot(null);
    setOnline(false);
    setError('');
    setLastSync(null);
  }, []);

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
