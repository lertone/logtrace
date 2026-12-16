import { Ionicons } from '@expo/vector-icons';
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
import { useApp } from '../lib/store';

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
  const { snapshot, palette, api, syncing, refresh, patchSnapshot } = useApp();
  const { open: openDetail } = useDetail();
  const [busyId, setBusyId] = useState('');

  const proposals = useMemo(
    () =>
      [...(snapshot?.proposals ?? [])].sort((a, b) => {
        const rank: Record<string, number> = {
          pending: 0,
          approved: 1,
          executed: 2,
          rejected: 3,
        };
        const diff = (rank[a.status] ?? 9) - (rank[b.status] ?? 9);
        return diff !== 0 ? diff : (b.createdAt || '').localeCompare(a.createdAt || '');
      }),
    [snapshot?.proposals],
  );

  const notices = useMemo<Notice[]>(() => {
    if (!snapshot) return [];
    const list: Notice[] = [];
    for (const todo of snapshot.todos) {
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
    for (const item of proposals) {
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
    for (const entry of snapshot.entries) {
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
  }, [snapshot, proposals]);

  if (!snapshot) return <Loading label="正在同步通知…" />;

  const pending = proposals.filter((item) => item.status === 'pending');

  const decide = async (id: string, action: 'approve' | 'reject') => {
    if (!api) return;
    const previous = snapshot?.proposals.find((item) => item.id === id);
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
