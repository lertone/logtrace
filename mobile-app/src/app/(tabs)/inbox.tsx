import { useState } from 'react';
import { Alert, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Btn, Card, Chip, EmptyState, Loading, Screen } from '../../components/ui';
import { statusLabel, timeAgo } from '../../lib/format';
import { useApp } from '../../lib/store';
import { space } from '../../lib/theme';

export default function InboxScreen() {
  const insets = useSafeAreaInsets();
  const { snapshot, palette, api, syncing, refresh } = useApp();
  const [busyId, setBusyId] = useState('');

  if (!snapshot) return <Loading label="正在同步审批…" />;

  const proposals = [...snapshot.proposals].sort((a, b) => {
    const rank: Record<string, number> = { pending: 0, approved: 1, executed: 2, rejected: 3 };
    const diff = (rank[a.status] ?? 9) - (rank[b.status] ?? 9);
    return diff !== 0 ? diff : (b.createdAt || '').localeCompare(a.createdAt || '');
  });
  const pending = proposals.filter((item) => item.status === 'pending').length;
  const entries = snapshot.entries.slice(0, 12);

  const decide = async (id: string, action: 'approve' | 'reject') => {
    if (!api) return;
    setBusyId(id);
    try {
      await api.decideProposal(id, action);
      await refresh(true);
    } catch (e) {
      Alert.alert('操作失败', e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId('');
    }
  };

  const confirm = (id: string, action: 'approve' | 'reject') => {
    Alert.alert(
      action === 'approve' ? '批准并提交' : '拒绝提交建议',
      action === 'approve'
        ? '电脑上的 Log Trace 会立即执行 git 提交。确认继续？'
        : '这条建议会标记为已拒绝，不会提交。',
      [
        { text: '取消', style: 'cancel' },
        {
          text: action === 'approve' ? '批准' : '拒绝',
          style: action === 'approve' ? 'default' : 'destructive',
          onPress: () => decide(id, action),
        },
      ],
    );
  };

  return (
    <Screen refreshing={syncing} onRefresh={() => refresh()}>
      <View style={{ paddingTop: insets.top + 14 }}>
        <Text style={[styles.eyebrow, { color: palette.muted }]}>INBOX</Text>
        <Text style={[styles.title, { color: palette.text }]}>审批与通知</Text>
        <Text style={[styles.subtitle, { color: palette.muted }]}>
          {pending} 条待审批 · 审批会在电脑上执行，手机只负责确认
        </Text>

        <Text style={[styles.group, { color: palette.text }]}>提交建议</Text>
        {proposals.length === 0 ? (
          <EmptyState title="没有提交建议" hint="Agent 产出改动后会出现在这里。" icon="shield-checkmark-outline" />
        ) : (
          <View style={{ gap: 9 }}>
            {proposals.map((item) => (
              <Card key={item.id} style={{ gap: 8 }}>
                <View style={styles.row}>
                  <Text style={[styles.project, { color: palette.text }]} numberOfLines={1}>
                    {item.project}
                  </Text>
                  <Chip
                    label={statusLabel(item.status)}
                    tone={
                      item.status === 'pending'
                        ? 'warn'
                        : item.status === 'executed'
                          ? 'ok'
                          : item.status === 'rejected'
                            ? 'danger'
                            : 'muted'
                    }
                  />
                </View>
                <Text style={[styles.message, { color: palette.muted }]} numberOfLines={4}>
                  {item.message || item.summary || '无提交说明'}
                </Text>
                <View style={styles.meta}>
                  <Chip label={`${item.files} 文件`} icon="document-text-outline" />
                  <Chip label={`${item.lines} 行`} icon="code-outline" />
                  <Text style={[styles.time, { color: palette.faint }]}>
                    {item.sourceAgent || 'Agent'} · {timeAgo(item.createdAt)}
                  </Text>
                </View>
                {item.fileList.length > 0 ? (
                  <Text style={[styles.files, { color: palette.faint }]} numberOfLines={3}>
                    {item.fileList.join(' · ')}
                  </Text>
                ) : null}
                {item.status === 'pending' ? (
                  <View style={styles.actions}>
                    <Btn
                      title="批准"
                      icon="checkmark"
                      small
                      disabled={busyId === item.id}
                      onPress={() => confirm(item.id, 'approve')}
                    />
                    <Btn
                      title="拒绝"
                      icon="close"
                      small
                      variant="danger"
                      disabled={busyId === item.id}
                      onPress={() => confirm(item.id, 'reject')}
                    />
                  </View>
                ) : item.commitHash ? (
                  <Text style={[styles.hash, { color: palette.ok }]}>
                    已提交 {item.commitHash.slice(0, 8)}
                  </Text>
                ) : null}
              </Card>
            ))}
          </View>
        )}

        <Text style={[styles.group, { color: palette.text }]}>最近通知</Text>
        {entries.length === 0 ? (
          <EmptyState title="还没有通知" hint="任务汇总、提交结果和安全事件会显示在这里。" />
        ) : (
          <View style={{ gap: 8 }}>
            {entries.map((entry) => (
              <Card key={entry.id} style={{ padding: 13, gap: 5 }}>
                <View style={styles.row}>
                  <Chip label={entry.kind || 'record'} />
                  <Text style={[styles.time, { color: palette.faint }]}>
                    {timeAgo(entry.timestamp)}
                  </Text>
                </View>
                <Text style={[styles.entryText, { color: palette.text }]} numberOfLines={3}>
                  {entry.summary || entry.message || '无摘要'}
                </Text>
                <Text style={[styles.entryMeta, { color: palette.faint }]}>
                  {entry.project} · {entry.agent || '未知 Agent'}
                </Text>
              </Card>
            ))}
          </View>
        )}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  eyebrow: { fontSize: 9.5, letterSpacing: 1.6, fontWeight: '700' },
  title: { fontSize: 28, fontWeight: '800', letterSpacing: -0.8, marginTop: 4 },
  subtitle: { fontSize: 12, marginTop: 5, lineHeight: 18 },
  group: { fontSize: 15, fontWeight: '700', marginTop: space.xl, marginBottom: 9 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  project: { fontSize: 14.5, fontWeight: '700', flex: 1 },
  message: { fontSize: 12, lineHeight: 18 },
  meta: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  time: { fontSize: 10, marginLeft: 'auto' },
  files: { fontSize: 10, lineHeight: 15 },
  actions: { flexDirection: 'row', gap: 8, marginTop: 3 },
  hash: { fontSize: 10.5, fontWeight: '600' },
  entryText: { fontSize: 12.5, lineHeight: 18 },
  entryMeta: { fontSize: 10.5 },
});
