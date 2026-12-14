import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { Text } from '../components/Text';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Card, EmptyState, useToast } from '../components/ui';
import { useApp } from '../lib/store';
import { radius, space } from '../lib/theme';
import type { SearchHit } from '../lib/types';

const GROUPS: { kind: string; label: string }[] = [
  { kind: 'project', label: '项目' },
  { kind: 'session', label: 'Agent 对话' },
  { kind: 'todo', label: '待办' },
  { kind: 'entry', label: '账本' },
];

/** 手机端全局搜索：项目、待办、账本和所有 Agent 对话正文。 */
export default function SearchScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { api, palette, online } = useApp();
  const { show } = useToast();
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const keyword = query.trim();
    if (keyword.length < 2 || !api) {
      setHits([]);
      setBusy(false);
      return;
    }
    let alive = true;
    setBusy(true);
    const timer = setTimeout(async () => {
      try {
        const list = await api.search(keyword, 40);
        if (alive) setHits(list);
      } catch (e) {
        if (alive) show(e instanceof Error ? e.message : String(e), 'error');
      } finally {
        if (alive) setBusy(false);
      }
    }, 240);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [query, api, show]);

  const grouped = useMemo(
    () =>
      GROUPS.map((group) => ({
        ...group,
        items: hits.filter((hit) => hit.kind === group.kind),
      })).filter((group) => group.items.length > 0),
    [hits],
  );

  const open = (hit: SearchHit) => {
    if (hit.kind === 'session') {
      router.push({
        pathname: '/chat',
        params: { sessionId: hit.sessionId, agentId: hit.agentId },
      });
      return;
    }
    if (hit.kind === 'project') {
      if (hit.projectId) router.push(`/project/${hit.projectId}`);
      else router.push('/(tabs)/projects');
      return;
    }
    if (hit.kind === 'todo') {
      router.push('/(tabs)/todos');
      return;
    }
    router.push('/(tabs)');
  };

  return (
    <View style={{ flex: 1, backgroundColor: palette.bg }}>
      <View style={[styles.searchBar, { borderColor: palette.border, backgroundColor: palette.surface }]}>
        <Ionicons name="search" size={15} color={palette.faint} />
        <TextInput
          value={query}
          onChangeText={setQuery}
          autoFocus
          placeholder="搜索项目、待办和 Agent 对话…"
          placeholderTextColor={palette.faint}
          style={[styles.input, { color: palette.text }]}
        />
        {busy ? <ActivityIndicator size="small" color={palette.muted} /> : null}
      </View>

      <ScrollView
        contentContainerStyle={{ padding: space.lg, paddingBottom: insets.bottom + 24 }}
        keyboardShouldPersistTaps="handled"
      >
        {!online ? (
          <Text style={{ color: palette.warn, fontSize: 11, marginBottom: 10 }}>
            当前离线：搜索需要桌面端在线。
          </Text>
        ) : null}
        {query.trim().length < 2 ? (
          <EmptyState
            icon="search-outline"
            title="搜索所有对话和项目"
            hint="输入至少两个字，会同时检索项目名称/备注、待办、账本以及最近 Agent 对话正文。"
          />
        ) : grouped.length === 0 && !busy ? (
          <EmptyState
            icon="file-tray-outline"
            title="没有找到相关内容"
            hint="换个关键词试试，或确认相关对话在桌面端已经落盘。"
          />
        ) : (
          grouped.map((group) => (
            <View key={group.kind} style={{ marginBottom: 16 }}>
              <Text style={[styles.groupLabel, { color: palette.faint }]}>{group.label}</Text>
              <Card style={{ padding: 0 }}>
                {group.items.map((hit, index) => (
                  <Pressable
                    key={`${hit.kind}-${hit.sessionId}-${index}`}
                    onPress={() => open(hit)}
                    style={({ pressed }) => [
                      styles.row,
                      pressed && { backgroundColor: palette.surface2 },
                      index > 0 && {
                        borderTopWidth: StyleSheet.hairlineWidth,
                        borderTopColor: palette.border,
                      },
                    ]}
                  >
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text numberOfLines={2} style={[styles.title, { color: palette.text }]}>
                        {hit.title || '（无标题）'}
                      </Text>
                      {hit.subtitle ? (
                        <Text numberOfLines={1} style={[styles.sub, { color: palette.faint }]}>
                          {hit.subtitle}
                        </Text>
                      ) : null}
                    </View>
                    <Ionicons name="chevron-forward" size={15} color={palette.faint} />
                  </Pressable>
                ))}
              </Card>
            </View>
          ))
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  searchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    marginHorizontal: space.lg,
    marginTop: 12,
    paddingHorizontal: 11,
    height: 42,
    borderWidth: 1,
    borderRadius: radius.md,
  },
  input: { flex: 1, fontSize: 13, paddingVertical: 0 },
  groupLabel: { fontSize: 10.5, fontWeight: '700', marginBottom: 6, letterSpacing: 0.4 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  title: { fontSize: 12.5, fontWeight: '600', lineHeight: 18 },
  sub: { fontSize: 10, marginTop: 2 },
});
