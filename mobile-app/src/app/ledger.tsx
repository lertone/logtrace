import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Text } from '../components/Text';
import {
  AgentBadge,
  Btn,
  Card,
  Chip,
  EmptyState,
  Loading,
  Screen,
  useDetail,
} from '../components/ui';
import { timeAgo } from '../lib/format';
import { useApp } from '../lib/store';
import { radius } from '../lib/theme';

const KINDS = ['全部', '任务', '远控', '提交', '安全', '速记'] as const;
const entryLabel = (kind: string) => kind === 'remote_control' ? '手机远控' : kind === 'executor_change' ? '执行人变更' : kind;

export default function LedgerScreen() {
  const router = useRouter();
  const { snapshot, palette, syncing, refresh } = useApp();
  const { open: openDetail } = useDetail();
  const [kind, setKind] = useState<(typeof KINDS)[number]>('全部');
  const [limit, setLimit] = useState(40);
  const pendingCount = useMemo(
    () => (snapshot?.proposals ?? []).filter((item) => item.status === 'pending').length,
    [snapshot?.proposals],
  );

  const entries = useMemo(() => {
    const list = (snapshot?.entries ?? []).filter((entry) => entry.kind !== 'note_update')
      .sort((left, right) => Date.parse(right.timestamp) - Date.parse(left.timestamp));
    if (kind === '全部') return list;
    return list.filter((entry) => {
      if (kind === '远控') return entry.kind === 'remote_control';
      if (kind === '任务') return entry.kind === 'executor_change' || entry.kind.includes('agent') || entry.kind.includes('todo');
      if (kind === '提交') return entry.kind.includes('commit') || entry.kind.includes('proposal');
      if (kind === '安全') return entry.kind.includes('security') || entry.kind.includes('guard');
      return entry.kind.includes('note') || entry.kind.includes('quick');
    });
  }, [snapshot?.entries, kind]);

  if (!snapshot) return <Loading label="正在同步账本…" />;

  return (
    <Screen refreshing={syncing} onRefresh={() => refresh()}>
      <View style={{ paddingTop: 10 }}>
        <View style={styles.headRow}>
          <Text style={[styles.hint, { color: palette.muted, marginTop: 0, flex: 1 }]}>
            最近 {snapshot.entries.length} 条记录 · 完整账本仍在电脑上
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
                onPress={() => { setKind(item); setLimit(40); }}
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

        {entries.length === 0 ? (
          <EmptyState title="没有匹配的记录" hint="换个分类试试。" icon="document-text-outline" />
        ) : (
          <View style={{ gap: 8 }}>
            {entries.slice(0, limit).map((entry) => (
              <Card
                key={entry.id}
                style={{ padding: 13, gap: 5 }}
                onPress={() =>
                  openDetail({
                    title: entryLabel(entry.kind) || '账本记录',
                    subtitle: `${entry.project || '未归属'} · ${timeAgo(entry.timestamp)}`,
                    text:
                      entry.summary || entry.message || entry.content || '无摘要',
                  })
                }
              >
                <View style={styles.top}>
                  <Chip label={entryLabel(entry.kind) || '记录'} />
                  <Text style={[styles.time, { color: palette.faint }]}>
                    {timeAgo(entry.timestamp)}
                  </Text>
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
            ))}
            {entries.length > limit && <Btn variant="ghost" title={`加载更多 · 还有 ${entries.length - limit} 条`} onPress={() => setLimit(limit + 40)} />}
          </View>
        )}
        <View style={{ height: 40 }} />
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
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
