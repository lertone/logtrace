import { Ionicons } from '@expo/vector-icons';
import { usePathname, useRouter } from 'expo-router';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  FlatList,
  Pressable,
  StyleProp,
  StyleSheet,
  TextInput,
  View,
  ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Text } from './Text';
import { AgentBadge, Btn, Sheet, useToast } from './ui';
import {
  useActions,
  useApi,
  useChatRecent,
  useChatSessionMeta,
  usePalette,
} from '../lib/store';
import { openChatDrawer, setChatDrawerOpener } from '../lib/chat-drawer';
import { requestChatOpen, type ChatOpenRequest } from '../lib/chat-open-signal';
import { readSessionCache, readSessionCacheSync, writeSessionCache } from '../lib/session-cache';
import { prettySessionTitle, timeAgo } from '../lib/format';
import type { AgentSession, ChatSessionMeta } from '../lib/types';

const ALIAS_KEY = 'logtrace.chat.alias.v1';
const HIDDEN_KEY = 'logtrace.chat.hidden.v1';

/** 本地改名/删除偏好：读一次后缓存在进程内，抽屉再打开时秒出。 */
let prefsMemory: { alias: Record<string, string>; hidden: string[] } | null = null;

/** 所有界面右上角的入口：打开右侧「项目和对话」抽屉。 */
export function ConversationsButton({
  style,
  size = 16,
  badge = 0,
}: {
  style?: StyleProp<ViewStyle>;
  size?: number;
  /** 未读消息数：显示在按钮右上角，对话列表才是查看全部未读的地方。 */
  badge?: number;
}) {
  const palette = usePalette();
  return (
    <Pressable
      onPress={() => openChatDrawer()}
      hitSlop={12}
      accessibilityLabel={
        badge > 0 ? `打开项目和对话列表，${badge} 条未读消息` : '打开项目和对话列表'
      }
      style={({ pressed }) => [
        styles.sideBtn,
        {
          borderColor: palette.border,
          backgroundColor: palette.surface2,
          opacity: pressed ? 0.55 : 1,
        },
        style,
      ]}
    >
      <Ionicons name="list-outline" size={size} color={palette.text} />
      {badge > 0 ? (
        <View
          style={[
            styles.sideBadge,
            { backgroundColor: palette.accent, borderColor: palette.bg },
          ]}
        >
          <Text style={{ color: palette.accentText, fontSize: 8.5, fontWeight: '800' }}>
            {badge > 99 ? '99+' : badge}
          </Text>
        </View>
      ) : null}
    </Pressable>
  );
}

/**
 * 右侧的项目/对话抽屉：像常见手机 AI 那样，主界面是对话，
 * 历史会话按项目分组收进右侧抽屉，顶部可搜索，长按可改名或移除。
 */
export function ConversationsDrawer() {
  const router = useRouter();
  const pathname = usePathname();
  const insets = useSafeAreaInsets();
  const api = useApi();
  const palette = usePalette();
  const chatRecent = useChatRecent();
  const sharedMeta = useChatSessionMeta();
  const { markChatRecent, patchSnapshot } = useActions();
  const { show } = useToast();
  const [open, setOpen] = useState(false);
  const [sessions, setSessions] = useState<AgentSession[]>(() => readSessionCacheSync() ?? []);
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState('');
  const [alias, setAlias] = useState<Record<string, string>>(() => prefsMemory?.alias ?? {});
  const [hidden, setHidden] = useState<string[]>(() => prefsMemory?.hidden ?? []);
  const [manage, setManage] = useState<{ session: AgentSession; mode: 'rename' | 'delete' } | null>(
    null,
  );
  const [manageName, setManageName] = useState('');
  const slide = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    setChatDrawerOpener(() => setOpen(true));
    return () => setChatDrawerOpener(null);
  }, []);

  useEffect(() => {
    if (!open) return;
    slide.setValue(1);
    Animated.timing(slide, {
      toValue: 0,
      duration: 200,
      useNativeDriver: true,
    }).start();
  }, [open, slide]);

  const loadPrefs = useCallback(async () => {
    if (prefsMemory) return;
    try {
      const [rawAlias, rawHidden] = await Promise.all([
        AsyncStorage.getItem(ALIAS_KEY),
        AsyncStorage.getItem(HIDDEN_KEY),
      ]);
      const nextAlias = rawAlias ? (JSON.parse(rawAlias) as Record<string, string>) : {};
      const nextHidden = rawHidden ? (JSON.parse(rawHidden) as string[]) : [];
      prefsMemory = { alias: nextAlias, hidden: nextHidden };
      setAlias(nextAlias);
      setHidden(nextHidden);
    } catch {
      // 本地偏好读不出来不影响列表。
    }
  }, []);

  const load = useCallback(async () => {
    // 先用本地缓存直接铺满，不等网络。
    const cachedSync = readSessionCacheSync();
    if (cachedSync?.length) {
      setSessions(cachedSync);
    } else {
      const cached = await readSessionCache();
      if (cached.length) setSessions(cached);
    }
    if (!api) return;
    if (!cachedSync?.length) setLoading(true);
    try {
      // 不每次强制重扫：桌面扫描缓存 30 秒有效，聊天结束/切前台时对话页已经刷新过共享缓存。
      const list = await api.sessions(60, false);
      void writeSessionCache(list);
      setSessions((prev) => [...prev.filter((session) => session.id.startsWith('draft-')), ...list]);
    } catch {
      // 离线时保留缓存列表。
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    if (!open) return;
    void load();
    void loadPrefs();
  }, [open, load, loadPrefs]);

  const metaKey = (session: AgentSession) => `${session.agentId}|${session.id}`;
  const titleOf = (session: AgentSession) =>
    sharedMeta[metaKey(session)]?.alias?.trim() ||
    alias[metaKey(session)] ||
    alias[session.id] ||
    prettySessionTitle(session.title);
  const isHidden = (session: AgentSession) =>
    Boolean(
      sharedMeta[metaKey(session)]?.hidden ||
        hidden.includes(metaKey(session)) ||
        hidden.includes(session.id),
    );

  /** 按项目分组，组内按最近更新时间；组之间也按最新会话排序。 */
  const groups = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    const filtered = sessions
      .filter(
        (session) =>
          session.id.startsWith('draft-') || session.messageCount > 0 || session.source,
      )
      .filter((session) => !isHidden(session))
      .filter(
        (session) =>
          !keyword ||
          `${titleOf(session)} ${session.project} ${session.agent}`
            .toLowerCase()
            .includes(keyword),
      );
    const map = new Map<string, AgentSession[]>();
    for (const session of filtered) {
      const key = session.project?.trim() || '未归属项目';
      const bucket = map.get(key);
      if (bucket) bucket.push(session);
      else map.set(key, [session]);
    }
    return [...map.entries()]
      .map(([name, list]) => {
        const ordered = [...list].sort((a, b) =>
          (b.updatedAt || '').localeCompare(a.updatedAt || ''),
        );
        const latestMs = Date.parse(ordered[0]?.updatedAt || '') || 0;
        // 手机刚聊过的项目用本地时间兜底，即使桌面扫描的 updatedAt 还旧也排在前面。
        const localChatAt = chatRecent[name] || 0;
        return { name, sessions: ordered, sortAt: Math.max(latestMs, localChatAt) };
      })
      .sort((a, b) => b.sortAt - a.sortAt);
  }, [sessions, sharedMeta, hidden, alias, query, chatRecent]);

  type DrawerRow =
    | { key: string; type: 'group'; name: string }
    | { key: string; type: 'session'; session: AgentSession };
  const flatRows = useMemo<DrawerRow[]>(() => {
    const rows: DrawerRow[] = [];
    for (const group of groups) {
      rows.push({ key: `group:${group.name}`, type: 'group', name: group.name });
      for (const session of group.sessions) {
        rows.push({
          key: `session:${session.agentId}:${session.id}`,
          type: 'session',
          session,
        });
      }
    }
    return rows;
  }, [groups]);

  const close = () => setOpen(false);

  /** 已经在对话页时直接通知对话页打开标签，否则走路由跳转。 */
  const goChat = (params: Record<string, string>, request: ChatOpenRequest) => {
    if (pathname === '/chat' && requestChatOpen(request)) return;
    // 每次跳转带一个时间戳 nonce：同一个会话再次点开也能被识别为新请求，同时避免旧参数重放。
    const next = { ...params, t: String(Date.now()) };
    if (pathname === '/chat') {
      router.replace({ pathname: '/chat', params: next });
    } else {
      router.push({ pathname: '/chat', params: next });
    }
  };

  const openSession = (session: AgentSession) => {
    close();
    markChatRecent([session.project]);
    goChat({ sessionId: session.id, agentId: session.agentId }, { session });
  };

  const startNew = () => {
    close();
    goChat({ new: String(Date.now()) }, { isNew: true });
  };

  const openRename = (session: AgentSession) => {
    setManageName(titleOf(session));
    setManage({ session, mode: 'rename' });
  };

  const openDelete = (session: AgentSession) => {
    setManage({ session, mode: 'delete' });
  };

  const patchMeta = (key: string, meta: ChatSessionMeta | null) => {
    patchSnapshot((current) => {
      const next = { ...(current.chatSessionMeta ?? {}) };
      if (meta) next[key] = meta;
      else delete next[key];
      return { ...current, chatSessionMeta: next };
    });
  };

  const applyAlias = (nextAlias: Record<string, string>) => {
    setAlias(nextAlias);
    prefsMemory = {
      alias: nextAlias,
      hidden: prefsMemory?.hidden ?? hidden,
    };
    void AsyncStorage.setItem(ALIAS_KEY, JSON.stringify(nextAlias)).catch(() => {});
  };

  const applyHidden = (nextHidden: string[]) => {
    setHidden(nextHidden);
    prefsMemory = {
      alias: prefsMemory?.alias ?? alias,
      hidden: nextHidden,
    };
    void AsyncStorage.setItem(HIDDEN_KEY, JSON.stringify(nextHidden)).catch(() => {});
  };

  /** 改名：先更新本地并关闭面板，再后台同步到电脑端，失败回滚。 */
  const saveManage = async () => {
    if (!manage) return;
    const target = manage.session;
    const value = manageName.trim();
    const key = metaKey(target);
    const prevMeta = sharedMeta[key];
    const prevAlias = alias;
    const nextMeta: ChatSessionMeta = {
      alias: value,
      hidden: prevMeta?.hidden ?? false,
      updatedAt: new Date().toISOString(),
    };
    applyAlias({ ...alias, [key]: value });
    patchMeta(key, nextMeta);
    setManage(null);
    show(value ? '名称已保存' : '已恢复默认名称', 'ok');
    if (!api) return;
    try {
      const result = await api.chatSetSessionMeta({
        agentId: target.agentId,
        sessionId: target.id,
        alias: value,
      });
      if (result.items) {
        patchSnapshot((current) => ({ ...current, chatSessionMeta: result.items }));
      } else if (result.meta) {
        patchMeta(key, result.meta);
      }
    } catch (e) {
      applyAlias(prevAlias);
      patchMeta(key, prevMeta ?? null);
      show(e instanceof Error ? e.message : '同步到电脑失败，已恢复原名', 'error');
    }
  };

  /** 删除：先本地隐藏并关闭面板，再后台同步到电脑端，失败回滚。 */
  const hideManaged = async () => {
    if (!manage) return;
    const target = manage.session;
    const key = metaKey(target);
    const prevMeta = sharedMeta[key];
    const prevHidden = hidden;
    const nextMeta: ChatSessionMeta = {
      alias: prevMeta?.alias ?? alias[key] ?? '',
      hidden: true,
      updatedAt: new Date().toISOString(),
    };
    applyHidden([...new Set([...hidden, key])]);
    patchMeta(key, nextMeta);
    setManage(null);
    show('已删除', 'ok');
    if (!api) return;
    try {
      const result = await api.chatSetSessionMeta({
        agentId: target.agentId,
        sessionId: target.id,
        hidden: true,
      });
      if (result.items) {
        patchSnapshot((current) => ({ ...current, chatSessionMeta: result.items }));
      } else if (result.meta) {
        patchMeta(key, result.meta);
      }
    } catch (e) {
      applyHidden(prevHidden);
      patchMeta(key, prevMeta ?? null);
      show(e instanceof Error ? e.message : '同步到电脑失败，已恢复', 'error');
    }
  };

  if (!open) return null;

  return (
    <View style={styles.wrap}>
      <Pressable style={StyleSheet.absoluteFill} onPress={close} />
      <Animated.View
        style={[
          styles.panel,
          {
            backgroundColor: palette.bgElev,
            borderColor: palette.border,
            paddingTop: insets.top + 10,
            paddingBottom: insets.bottom + 10,
            transform: [
              {
                translateX: slide.interpolate({
                  inputRange: [0, 1],
                  outputRange: [0, 400],
                }),
              },
            ],
          },
        ]}
      >
        <View style={styles.head}>
          <Text style={[styles.headTitle, { color: palette.text }]}>项目和对话</Text>
          <Pressable onPress={close} hitSlop={10} accessibilityLabel="关闭对话列表">
            <Ionicons name="close" size={18} color={palette.faint} />
          </Pressable>
        </View>

        <View
          style={[
            styles.search,
            { backgroundColor: palette.surface2, borderColor: palette.border },
          ]}
        >
          <Ionicons name="search" size={13} color={palette.faint} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="搜索对话内容或项目…"
            placeholderTextColor={palette.faint}
            autoCapitalize="none"
            style={[styles.searchInput, { color: palette.text }]}
          />
          {loading ? <ActivityIndicator size="small" color={palette.muted} /> : null}
        </View>

        <Pressable
          onPress={startNew}
          style={[
            styles.newRow,
            { borderColor: palette.border, backgroundColor: palette.surface },
          ]}
        >
          <Ionicons name="add" size={15} color={palette.accent} />
          <Text style={{ color: palette.text, fontSize: 12.5, fontWeight: '600' }}>
            新建对话
          </Text>
        </Pressable>

        <FlatList
          data={flatRows}
          keyExtractor={(item) => item.key}
          style={{ flex: 1 }}
          contentContainerStyle={{ paddingBottom: 20, gap: 6, paddingTop: 4 }}
          keyboardShouldPersistTaps="handled"
          initialNumToRender={12}
          maxToRenderPerBatch={8}
          windowSize={5}
          renderItem={({ item }) => {
            if (item.type === 'group') {
              return (
                <Text
                  style={[styles.groupName, { color: palette.faint, marginTop: 6 }]}
                  numberOfLines={1}
                >
                  {item.name}
                </Text>
              );
            }
            const session = item.session;
            return (
              <Pressable
                onPress={() => openSession(session)}
                onLongPress={() => openRename(session)}
                delayLongPress={320}
                style={({ pressed }) => [
                  styles.row,
                  pressed && { backgroundColor: palette.surface2 },
                ]}
              >
                <AgentBadge id={session.agentId} name={session.agent} />
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text
                    numberOfLines={1}
                    style={{ color: palette.text, fontSize: 12.5, fontWeight: '600' }}
                  >
                    {titleOf(session)}
                  </Text>
                  <Text numberOfLines={1} style={{ color: palette.faint, fontSize: 9.5 }}>
                    {session.agent}
                    {session.messageCount > 0 ? ` · ${session.messageCount} 条` : ''}
                    {session.updatedAt ? ` · ${timeAgo(session.updatedAt)}` : ''}
                  </Text>
                </View>
                <View style={styles.rowActions}>
                  <Pressable
                    onPress={() => openRename(session)}
                    hitSlop={8}
                    accessibilityLabel="重命名"
                    style={[styles.rowAction, { borderColor: palette.border }]}
                  >
                    <Ionicons name="pencil-outline" size={13} color={palette.muted} />
                  </Pressable>
                  <Pressable
                    onPress={() => openDelete(session)}
                    hitSlop={8}
                    accessibilityLabel="删除"
                    style={[styles.rowAction, { borderColor: palette.border }]}
                  >
                    <Ionicons name="trash-outline" size={13} color={palette.muted} />
                  </Pressable>
                </View>
              </Pressable>
            );
          }}
          ListEmptyComponent={
            <Text style={{ color: palette.faint, fontSize: 11.5, lineHeight: 19 }}>
              {query
                ? '没有匹配的对话。'
                : '还没有可续聊的会话。先在电脑端跑一次 Claude Code、Codex、OpenCode 或 Copilot，这里就会出现。'}
            </Text>
          ) : (
            groups.map((group) => (
              <View key={group.name} style={{ gap: 4 }}>
                <Text style={[styles.groupName, { color: palette.faint }]} numberOfLines={1}>
                  {group.name}
                </Text>
                {group.sessions.map((session) => (
                  <Pressable
                    key={`${session.agentId}-${session.id}`}
                    onPress={() => openSession(session)}
                    onLongPress={() => openRename(session)}
                    delayLongPress={320}
                    style={({ pressed }) => [
                      styles.row,
                      pressed && { backgroundColor: palette.surface2 },
                    ]}
                  >
                    <AgentBadge id={session.agentId} name={session.agent} />
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text
                        numberOfLines={1}
                        style={{ color: palette.text, fontSize: 12.5, fontWeight: '600' }}
                      >
                        {titleOf(session)}
                      </Text>
                      <Text numberOfLines={1} style={{ color: palette.faint, fontSize: 9.5 }}>
                        {session.agent}
                        {session.messageCount > 0 ? ` · ${session.messageCount} 条` : ''}
                        {session.updatedAt ? ` · ${timeAgo(session.updatedAt)}` : ''}
                      </Text>
                    </View>
                    <View style={styles.rowActions}>
                      <Pressable
                        onPress={() => openRename(session)}
                        hitSlop={8}
                        accessibilityLabel="重命名"
                        style={[styles.rowAction, { borderColor: palette.border }]}
                      >
                        <Ionicons name="pencil-outline" size={13} color={palette.muted} />
                      </Pressable>
                      <Pressable
                        onPress={() => openDelete(session)}
                        hitSlop={8}
                        accessibilityLabel="删除"
                        style={[styles.rowAction, { borderColor: palette.border }]}
                      >
                        <Ionicons name="trash-outline" size={13} color={palette.muted} />
                      </Pressable>
                    </View>
                  </Pressable>
                ))}
              </View>
            ))
          )}
        </ScrollView>

        <Sheet
          visible={!!manage}
          onClose={() => setManage(null)}
          title={manage?.mode === 'delete' ? '删除对话' : '重命名对话'}
        >
          {manage?.mode === 'delete' ? (
            <>
              <Text style={{ color: palette.text, fontSize: 12.5, lineHeight: 19, fontWeight: '600' }}>
                从手机和电脑的列表里移除「{titleOf(manage.session)}」？
              </Text>
              <Text style={{ color: palette.faint, fontSize: 10.5, marginTop: 8, lineHeight: 16 }}>
                只移出对话列表，不删除 CLI 原始会话文件，之后仍可在电脑端恢复。
              </Text>
              <View style={{ flexDirection: 'row', gap: 8, marginTop: 14 }}>
                <Btn title="取消" small variant="ghost" onPress={() => setManage(null)} />
                <Btn title="删除" small variant="danger" onPress={() => void hideManaged()} />
              </View>
            </>
          ) : (
            <>
              <Text style={{ color: palette.muted, fontSize: 11.5, fontWeight: '700', marginBottom: 8 }}>
                显示名称
              </Text>
              <TextInput
                value={manageName}
                onChangeText={setManageName}
                placeholder={manage?.session.title ?? '会话名称'}
                placeholderTextColor={palette.faint}
                autoFocus
                style={[
                  styles.manageInput,
                  {
                    color: palette.text,
                    backgroundColor: palette.surface,
                    borderColor: palette.border,
                  },
                ]}
              />
              <Text style={{ color: palette.faint, fontSize: 10.5, marginTop: 8, lineHeight: 16 }}>
                改名会同步到电脑端，并保留在这台手机和电脑的共享记录里；留空恢复默认名称。
              </Text>
              <View style={{ flexDirection: 'row', gap: 8, marginTop: 14 }}>
                <Btn title="保存名称" small onPress={() => void saveManage()} />
              </View>
            </>
          )}
        </Sheet>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    flexDirection: 'row',
    justifyContent: 'flex-end',
    zIndex: 60,
    elevation: 20,
  },
  panel: {
    width: '88%',
    maxWidth: 380,
    height: '100%',
    borderLeftWidth: 1,
    paddingHorizontal: 14,
    gap: 10,
  },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingBottom: 2,
  },
  headTitle: { fontSize: 15, fontWeight: '700' },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 38,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 10,
  },
  searchInput: { flex: 1, fontSize: 12, paddingVertical: 6 },
  newRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    height: 40,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 11,
  },
  groupName: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.6,
    textTransform: 'uppercase',
    paddingHorizontal: 2,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    paddingHorizontal: 8,
    paddingVertical: 9,
    borderRadius: 10,
  },
  rowActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginLeft: 2,
  },
  rowAction: {
    width: 28,
    height: 28,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  manageInput: {
    height: 42,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 11,
    fontSize: 13,
  },
  sideBtn: {
    width: 32,
    height: 32,
    borderWidth: 1,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sideBadge: {
    position: 'absolute',
    top: -6,
    right: -6,
    minWidth: 15,
    height: 15,
    paddingHorizontal: 3,
    borderRadius: 8,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
