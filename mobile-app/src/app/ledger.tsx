import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { memo, useCallback, useMemo, useState } from 'react';
import { FlatList, Pressable, RefreshControl, StyleSheet, View } from 'react-native';
import { Text } from '../components/Text';
import {
  AgentBadge,
  Card,
  Chip,
  EmptyState,
  Loading,
  useDetail,
} from '../components/ui';
import { timeAgo } from '../lib/format';
import {
  useActions,
  useAppSelector,
  useEntries,
  usePalette,
  useProposals,
} from '../lib/store';
import type { LedgerEntry } from '../lib/types';
import { radius } from '../lib/theme';

const KINDS = ['全部', '任务', '提交', '安全', '速记'] as const;

export default function LedgerScreen() {
  const router = useRouter();
  const entriesAll = useEntries();
  const proposals = useProposals();
  const palette = usePalette();
  const syncing = useAppSelector((state) => state.sync.syncing);
  const hasSnapshot = useAppSelector((state) => state.snapshot !== null);
  const { refresh } = useActions();
  const { open: openDetail } = useDetail();
  const [kind, setKind] = useState<(typeof KINDS)[number]>('全部');
  const pendingCount = useMemo(
    () => proposals.filter((item) => item.status === 'pending').length,
    [proposals],
  );

  const entries = useMemo(() => {
    const list = entriesAll.filter((entry) => entry.kind !== 'note_update');
    if (kind === '全部') return list;
    return list.filter((entry) => {
      if (kind === '任务') return entry.kind.includes('agent') || entry.kind.includes('todo');
      if (kind === '提交') return entry.kind.includes('commit') || entry.kind.includes('proposal');
      if (kind === '安全') return entry.kind.includes('security') || entry.kind.includes('guard');
      return entry.kind.includes('note') || entry.kind.includes('quick');
    });
  }, [entriesAll, kind]);

  const shown = useMemo(() => entries.slice(0, 120), [entries]);
  const renderItem = useCallback(
    ({ item }: { item: LedgerEntry }) => <LedgerRow entry={item} onOpen={openDetail} />,
    [openDetail],
  );

  if (!hasSnapshot) return <Loading label="正在同步账本…" />;

  return (
    <View style={[styles.page, { backgroundColor: palette.bg }]}>
      <View style={styles.head}>
        <View style={styles.headRow}>
          <Text style={[styles.hint, { color: palette.muted, marginTop: 0, flex: 1 }]}>
            最近 {entriesAll.length} 条记录 · 完整账本仍在电脑上
          </Text>
          <Pressable
            onPress={() => router.push('/inbox')}
            hitSlop={8}
            style={[
              styles.noticeBtn,
              { borderColor: palette.border, backgroundColor: palette.surface2 },
            ]}
          >
            <Ionicons name="notifications-outline" size={12} color={palette.muted} />
            <Text style={{ color: palette.muted, fontSize: 11, fontWeight: '600' }}>
              通知{pendingCount > 0 ? ` · 待审批 ${pendingCount}` : ''}
            </Text>
          </Pressable>
        </View>

        <View style={styles.filters}>
          {KINDS.map((item) => {
            const active = kind === item;
            return (
              <Pressable
                key={item}
                onPress={() => setKind(item)}
                style={[
                  styles.filter,
                  {
                    backgroundColor: active ? palette.accent : palette.surface,
                    borderColor: active ? palette.accent : palette.border,
                  },
                ]}
              >
                <Text
                  style={{
                    color: active ? palette.accentText : palette.muted,
                    fontSize: 11.5,
                    fontWeight: '600',
                  }}
                >
                  {item}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      <FlatList
        data={shown}
        keyExtractor={(item) => item.id}
        renderItem={renderItem}
        contentContainerStyle={styles.listContent}
        initialNumToRender={10}
        maxToRenderPerBatch={6}
        windowSize={5}
        refreshControl={
          <RefreshControl
            refreshing={Boolean(syncing)}
            onRefresh={() => refresh()}
            tintColor={palette.muted}
            colors={[palette.accent]}
          />
        }
        ListEmptyComponent={
          <EmptyState title="没有匹配的记录" hint="换个分类试试。" icon="document-text-outline" />
        }
      />
    </View>
  );
}

const LedgerRow = memo(function LedgerRow({
  entry,
  onOpen,
}: {
  entry: LedgerEntry;
  onOpen: (item: { title: string; subtitle: string; text: string }) => void;
}) {
  const palette = usePalette();
  return (
    <Card
      style={{ padding: 13, gap: 5 }}
      onPress={() =>
        onOpen({
          title: entry.kind || '账本记录',
          subtitle: `${entry.project || '未归属'} · ${timeAgo(entry.timestamp)}`,
          text: entry.summary || entry.message || entry.content || '无摘要',
        })
      }
    >
      <View style={styles.top}>
        <Chip label={entry.kind || 'record'} />
        <Text style={[styles.time, { color: palette.faint }]}>{timeAgo(entry.timestamp)}</Text>
      </View>
      <Text style={[styles.summary, { color: palette.text }]} numberOfLines={5}>
        {entry.summary || entry.message || entry.content || '无摘要'}
      </Text>
      <View style={styles.metaRow}>
        <AgentBadge id={entry.agent} name={entry.agent} size={14} />
        <Text style={[styles.meta, { color: palette.faint }]}>
          {entry.project} · {entry.agent || '未知 Agent'}
          {entry.versionTag ? ` · ${entry.versionTag}` : ''}
        </Text>
      </View>
      {entry.filesTouched?.length > 0 ? (
        <Text style={[styles.files, { color: palette.faint }]} numberOfLines={2}>
          {entry.filesTouched.slice(0, 5).join(' · ')}
        </Text>
      ) : null}
    </Card>
  );
});

const styles = StyleSheet.create({
  page: { flex: 1 },
  head: { paddingHorizontal: 16, paddingTop: 10 },
  listContent: { paddingHorizontal: 16, paddingTop: 2, paddingBottom: 140, gap: 8 },
  title: { fontSize: 24, fontWeight: '800', letterSpacing: -0.6 },
  headRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  noticeBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: radius.pill,
    borderWidth: 1,
  },
  hint: { fontSize: 11.5, lineHeight: 17, marginTop: 5 },
  filters: { flexDirection: 'row', gap: 7, marginTop: 14, marginBottom: 11, flexWrap: 'wrap' },
  filter: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: radius.pill, borderWidth: 1 },
  top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  time: { fontSize: 10 },
  summary: { fontSize: 12.5, lineHeight: 18 },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  meta: { fontSize: 10.5, flexShrink: 1 },
  files: { fontSize: 10, lineHeight: 15 },
});
