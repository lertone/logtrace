import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useMemo, useState, type ComponentProps } from 'react';
import { Alert, Pressable, StyleSheet, View } from 'react-native';
import { Text } from '../components/Text';
import {
  AgentBadge,
  Btn,
  Card,
  Chip,
  EmptyState,
  Loading,
  Screen,
  SectionTitle,
  useDetail,
} from '../components/ui';
import { statusLabel, timeAgo } from '../lib/format';
import {
  useActions,
  useApi,
  useAppSelector,
  useEntries,
  useNotifications,
  usePalette,
  useProposals,
  useTodos,
} from '../lib/store';

type NoticeTone = 'ok' | 'warn' | 'danger' | 'muted';
interface Notice {
  id: string;
  kind: string;
  title: string;
  text: string;
  meta: string;
  time: string;
  icon: ComponentProps<typeof Ionicons>['name'];
  tone: NoticeTone;
  agentName?: string;
  agentId?: string;
}

export default function InboxScreen() {
  const router = useRouter();
  const palette = usePalette();
  const api = useApi();
  const proposals = useProposals();
  const todos = useTodos();
  const entries = useEntries();
  const notifications = useNotifications();
  const hasSnapshot = useAppSelector((state) => state.snapshot !== null);
  const { refresh, patchSnapshot } = useActions();
  const { open: openDetail } = useDetail();
  const [busyId, setBusyId] = useState('');

  const openUrl = (raw?: string) => {
    const url = (raw ?? '').trim();
    if (!url.startsWith('/')) return;
    if (url.startsWith('/chat')) {
      const query = url.includes('?') ? url.slice(url.indexOf('?') + 1) : '';
      const params: Record<string, string> = {};
      for (const part of query.split('&')) {
        if (!part) continue;
        const [key, value = ''] = part.split('=');
        params[decodeURIComponent(key)] = decodeURIComponent(value);
      }
      params.t = String(Date.now());
      router.push({ pathname: '/chat', params } as never);
    } else {
      router.push(url as never);
    }
  };
  const sharedNotices = useMemo(
    () => [...notifications].reverse().slice(0, 30),
    [notifications],
  );

  const sortedProposals = useMemo(
    () =>
      [...proposals].sort((a, b) => {
        const rank: Record<string, number> = {
          pending: 0,
          approved: 1,
          executed: 2,
          rejected: 3,
        };
        const diff = (rank[a.status] ?? 9) - (rank[b.status] ?? 9);
        return diff !== 0 ? diff : (b.createdAt || '').localeCompare(a.createdAt || '');
      }),
    [proposals],
  );

  const notices = useMemo<Notice[]>(() => {
    const list: Notice[] = [];
    for (const todo of todos) {
      if (todo.status !== 'done' && todo.status !== 'failed') continue;
      list.push({
        id: `todo-${todo.id}`,
        kind: todo.status === 'done' ? '待办完成' : '执行失败',
        title: todo.content,
        text: `${todo.project} · ${statusLabel(todo.status)}${todo.executorAgent ? ` · ${todo.executorAgent}` : ''}`,
        meta: todo.project,
        time: todo.updatedAt,
        icon: todo.status === 'done' ? 'checkmark-circle-outline' : 'alert-circle-outline',
        tone: todo.status === 'done' ? 'ok' : 'danger',
        agentId: todo.executorAgent,
      });
    }
    for (const item of sortedProposals) {
      if (item.status === 'pending') continue;
      list.push({
        id: `proposal-${item.id}`,
        kind: item.status === 'rejected' ? '提交已拒绝' : '提交已处理',
        title: item.message || item.summary || '提交建议',
        text: `${item.project} · ${item.files} 文件 / ${item.lines} 行${item.commitHash ? ` · ${item.commitHash.slice(0, 8)}` : ''}`,
        meta: item.project,
        time: item.createdAt,
        icon: item.status === 'rejected' ? 'close-circle-outline' : 'git-commit-outline',
        tone: item.status === 'rejected' ? 'danger' : 'ok',
        agentName: item.sourceAgent,
      });
    }
    for (const entry of entries) {
      if (!/security|agent_record|task_summary|commit/i.test(entry.kind)) continue;
      list.push({
        id: `entry-${entry.id}`,
        kind: entry.kind === 'security_event' ? '安全事件' : '电脑端记录',
        title: entry.summary || entry.message || '无摘要',
        text: `${entry.project || '未归属'} · ${entry.agent || '未知 Agent'}`,
        meta: entry.project,
        time: entry.timestamp,
        icon: entry.kind === 'security_event' ? 'shield-outline' : 'desktop-outline',
        tone: entry.kind === 'security_event' ? 'warn' : 'muted',
        agentId: entry.agent,
      });
    }
    return list
      .sort((a, b) => (b.time || '').localeCompare(a.time || ''))
      .slice(0, 40);
  }, [todos, sortedProposals, entries]);

  if (!hasSnapshot) return <Loading label="正在同步通知…" />;

  const pending = proposals.filter((item) => item.status === 'pending');

  const decide = async (id: string, action: 'approve' | 'reject') => {
    if (!api) return;
    const previous = proposals.find((item) => item.id === id);
    // 先让这条审批从待处理里消失，再后台通知电脑执行。
    patchSnapshot((current) => ({
      ...current,
      proposals: current.proposals.map((item) =>
        item.id === id
          ? { ...item, status: action === 'approve' ? 'approved' : 'rejected' }
          : item,
      ),
    }));
    setBusyId(id);
    try {
      await api.decideProposal(id, action);
      void refresh(true);
    } catch (e) {
      if (previous) {
        patchSnapshot((current) => ({
          ...current,
          proposals: current.proposals.map((item) =>
            item.id === id ? { ...item, status: previous.status } : item,
          ),
        }));
      }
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
    <Screen onRefresh={() => refresh()}>
      <View style={{ paddingTop: 10 }}>
        <Text style={[styles.subtitle, { color: palette.muted }]}>
          {pending.length} 条待审批 · 其余为电脑端动态，只读
        </Text>

        {pending.length > 0 && (
          <>
            <SectionTitle title="待审批" icon="shield-checkmark-outline" hint="审批会在电脑上执行" />
            <View style={{ gap: 9 }}>
              {pending.map((item) => (
                <Card key={item.id} style={{ gap: 8 }}>
                  <Pressable
                    onPress={() =>
                      openDetail({
                        title: item.project,
                        subtitle: `${item.sourceAgent || 'Agent'} · ${timeAgo(item.createdAt)}`,
                        text: `${item.message || item.summary || '无提交说明'}\n\n文件：\n${item.fileList.join('\n') || '—'}`,
                      })
                    }
                    style={{ gap: 7 }}
                  >
                    <View style={styles.row}>
                      <AgentBadge id={item.sourceAgent} name={item.sourceAgent} size={20} />
                      <Text style={[styles.project, { color: palette.text }]} numberOfLines={1}>
                        {item.project}
                      </Text>
                      <Chip label="待审批" tone="warn" />
                    </View>
                    <Text style={[styles.message, { color: palette.muted }]} numberOfLines={3}>
                      {item.message || item.summary || '无提交说明'}
                    </Text>
                    <View style={styles.meta}>
                      <Chip label={`${item.files} 文件`} icon="document-text-outline" />
                      <Chip label={`${item.lines} 行`} icon="code-outline" />
                      <Text style={[styles.time, { color: palette.faint }]}>
                        {timeAgo(item.createdAt)}
                      </Text>
                    </View>
                  </Pressable>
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
                </Card>
              ))}
            </View>
          </>
        )}

        {sharedNotices.length > 0 && (
          <>
            <SectionTitle title="通知" icon="notifications-outline" hint="点一条直接进入对应对话或页面" />
            <View style={{ gap: 8 }}>
              {sharedNotices.map((item) => (
                <Card
                  key={item.id}
                  style={{ padding: 12, gap: 5 }}
                  onPress={() => {
                    if (item.url) openUrl(item.url);
                    else if (item.sessionId) {
                      openUrl(
                        `/chat?sessionId=${encodeURIComponent(item.sessionId)}${
                          item.agentId ? `&agentId=${encodeURIComponent(item.agentId)}` : ''
                        }`,
                      );
                    } else {
                      openDetail({
                        title: item.title,
                        subtitle: item.createdAt ? timeAgo(item.createdAt) : '',
                        text: item.body,
                      });
                    }
                  }}
                >
                  <View style={styles.row}>
                    <View
                      style={[
                        styles.noticeIcon,
                        {
                          backgroundColor: `${
                            item.kind === 'chat_failed' ? palette.danger : palette.ok
                          }22`,
                        },
                      ]}
                    >
                      <Ionicons
                        name={item.kind === 'chat_failed' ? 'alert-circle-outline' : 'checkmark-circle-outline'}
                        size={14}
                        color={item.kind === 'chat_failed' ? palette.danger : palette.ok}
                      />
                    </View>
                    {item.agentId ? (
                      <AgentBadge id={item.agentId} name={item.agentId} size={16} />
                    ) : null}
                    <Text style={[styles.entryText, { color: palette.text, flex: 1 }]} numberOfLines={1}>
                      {item.title}
                    </Text>
                    <Text style={[styles.time, { color: palette.faint }]}>
                      {item.createdAt ? timeAgo(item.createdAt) : ''}
                    </Text>
                  </View>
                  <Text style={[styles.entryMeta, { color: palette.muted }]} numberOfLines={2}>
                    {item.body}
                  </Text>
                  {item.url || item.sessionId ? (
                    <Text style={{ color: palette.accent, fontSize: 10.5, fontWeight: '600' }}>
                      点击进入 →
                    </Text>
                  ) : null}
                </Card>
              ))}
            </View>
          </>
        )}

        <SectionTitle title="电脑端动态" icon="desktop-outline" hint="执行完成、提交结果与安全事件" />
        {notices.length === 0 ? (
          <EmptyState title="还没有通知" hint="电脑端执行完待办或提交后，这里会收到消息。" icon="notifications-off-outline" />
        ) : (
          <View style={{ gap: 8 }}>
            {notices.map((item) => {
              const tone =
                item.tone === 'ok'
                  ? palette.ok
                  : item.tone === 'warn'
                    ? palette.warn
                    : item.tone === 'danger'
                      ? palette.danger
                      : palette.muted;
              return (
                <Card
                  key={item.id}
                  style={{ padding: 12, gap: 5 }}
                  onPress={() =>
                    openDetail({
                      title: item.kind,
                      subtitle: `${item.meta || '未归属'} · ${timeAgo(item.time)}`,
                      text: `${item.title}\n\n${item.text}`,
                    })
                  }
                >
                  <View style={styles.row}>
                    <View style={[styles.noticeIcon, { backgroundColor: `${tone}22` }]}>
                      <Ionicons name={item.icon} size={14} color={tone} />
                    </View>
                    {item.agentName || item.agentId ? (
                      <AgentBadge id={item.agentId} name={item.agentName} size={16} />
                    ) : null}
                    <Chip label={item.kind} />
                    <Text style={[styles.time, { color: palette.faint }]}>{timeAgo(item.time)}</Text>
                  </View>
                  <Text style={[styles.entryText, { color: palette.text }]} numberOfLines={2}>
                    {item.title}
                  </Text>
                  <Text style={[styles.entryMeta, { color: palette.faint }]} numberOfLines={1}>
                    {item.text}
                  </Text>
                </Card>
              );
            })}
          </View>
        )}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  subtitle: { fontSize: 12, marginBottom: 10, lineHeight: 18 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  project: { fontSize: 14.5, fontWeight: '700', flex: 1 },
  message: { fontSize: 12, lineHeight: 18 },
  meta: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  time: { fontSize: 10, marginLeft: 'auto' },
  actions: { flexDirection: 'row', gap: 8, marginTop: 3 },
  entryText: { fontSize: 12.5, lineHeight: 18 },
  entryMeta: { fontSize: 10.5 },
  noticeIcon: {
    width: 24,
    height: 24,
    borderRadius: 7,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
