import { Ionicons } from '@expo/vector-icons';
import { Stack, useLocalSearchParams } from 'expo-router';
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import { Text } from '../../components/Text';
import { TrendChart } from '../../components/TrendChart';
import {
  AgentBadge,
  Card,
  Chip,
  EmptyState,
  Loading,
  Screen,
  Stat,
  useDetail,
} from '../../components/ui';
import { fmtDuration, fmtTokens, statusLabel, timeAgo } from '../../lib/format';
import {
  useActions,
  useAppSelector,
  useEntries,
  usePalette,
  useProjectUsage,
  useProjects,
  useTiming,
  useTodos,
} from '../../lib/store';

export default function ProjectDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { width: windowWidth } = useWindowDimensions();
  const projects = useProjects();
  const todosAll = useTodos();
  const entriesAll = useEntries();
  const timingList = useTiming();
  const usageList = useProjectUsage();
  const palette = usePalette();
  const hasSnapshot = useAppSelector((state) => state.snapshot !== null);
  const { refresh } = useActions();
  const { open: openDetail } = useDetail();

  if (!hasSnapshot) return <Loading label="正在读取项目…" />;
  const project = projects.find((item) => item.id === id);
  if (!project) {
    return (
      <Screen>
        <EmptyState title="项目不存在" hint="它可能已在桌面端被移除。" icon="folder-open-outline" />
      </Screen>
    );
  }

  const todos = todosAll.filter((todo) => todo.project === project.name);
  const entries = entriesAll.filter((entry) => entry.project === project.name);
  const timing = timingList.find(
    (item) => item.projectId === project.id || item.project === project.name,
  );
  const sameName = projects.filter((item) => item.name === project.name).length;
  const usage =
    usageList.find((item) => item.projectId === project.id) ??
    (sameName === 1
      ? usageList.find((item) => !item.projectId && item.project === project.name)
      : undefined);
  const gatewaySeries = usage?.series ?? [];
  const hasGateway = gatewaySeries.some((point) => point.tokens > 0);
  const days: string[] = [];
  const today = new Date();
  for (let offset = 29; offset >= 0; offset -= 1) {
    const day = new Date(today);
    day.setDate(today.getDate() - offset);
    days.push(day.toISOString().slice(0, 10));
  }
  const entryCounts = new Map(days.map((day) => [day, 0]));
  entriesAll
    .filter((entry) => entry.project === project.name)
    .forEach((entry) => {
      const day = (entry.timestamp || '').slice(0, 10);
      if (entryCounts.has(day)) {
        entryCounts.set(day, (entryCounts.get(day) || 0) + 1);
      }
    });
  const entrySeries = days.map((day) => ({
    date: day,
    tokens: entryCounts.get(day) || 0,
  }));
  const series = hasGateway ? gatewaySeries.slice(-30) : entrySeries;
  const hasSeries = series.some((point) => point.tokens > 0);

  return (
    <>
      <Stack.Screen options={{ title: project.alias || project.name }} />
      <Screen onRefresh={() => refresh()}>
        <Card style={{ marginTop: 12, gap: 9 }}>
          <View style={{ gap: 3 }}>
            <Text style={[styles.name, { color: palette.text }]}>
              {project.alias || project.name}
            </Text>
            <Text style={[styles.path, { color: palette.faint }]} numberOfLines={3}>
              {project.path}
            </Text>
          </View>
          <View style={styles.chips}>
            <Chip
              label={project.isGit ? project.branch || 'git' : '非 Git'}
              icon="git-branch-outline"
            />
            <Chip label={`${fmtTokens(project.tokens)} tok`} tone="violet" />
            {project.dirty ? <Chip label="未提交" tone="warn" /> : null}
            {project.pendingProposals > 0 ? (
              <Chip label={`${project.pendingProposals} 待审批`} tone="danger" />
            ) : null}
          </View>
          <Text style={[styles.summary, { color: palette.muted }]}>
            {project.lastSummary || '还没有账本记录'}
          </Text>
        </Card>

        <View style={styles.stats}>
          <Stat
            label="今日处理"
            value={fmtDuration(timing?.todayMinutes || timing?.sessionMinutes || 0)}
            foot={`${timing?.sessionCount ?? 0} 个会话`}
            icon="time-outline"
          />
          <Stat
            label="待办"
            value={String(timing?.openTodos ?? todos.filter((t) => t.status === 'open').length)}
            foot={`${timing?.doingTodos ?? 0} 进行中 · ${timing?.doneTodos ?? 0} 已完成`}
            icon="checkbox-outline"
          />
          <Stat
            label="网关调用"
            value={String(usage?.calls ?? 0)}
            foot={usage?.agents.map((agent) => agent.agent).join(' / ') || '暂无网关数据'}
            icon="flash-outline"
          />
          <Stat
            label="记录"
            value={String(project.entryCount)}
            foot={`最近 ${timeAgo(project.lastActivity)}`}
            icon="document-text-outline"
          />
        </View>

        <Text style={[styles.group, { color: palette.text }]}>
          {hasGateway ? '用量趋势' : '活跃趋势'}
        </Text>
        {!hasSeries ? (
          <Card>
            <EmptyState
              title="还没有趋势数据"
              hint="等桌面端累计几天账本或用量后自动出现。"
              icon="trending-up-outline"
            />
          </Card>
        ) : (
          <Card style={{ padding: 14 }}>
            <TrendChart
              points={series}
              width={Math.max(180, windowWidth - 64)}
              height={132}
              unit={hasGateway ? 'tok' : '条'}
            />
            <Text style={{ color: palette.faint, fontSize: 10, marginTop: 8 }}>
              最近 30 天 · {hasGateway ? '来自桌面端 Token 用量' : '来自桌面端账本记录'}
            </Text>
          </Card>
        )}

        <Text style={[styles.group, { color: palette.text }]}>待办</Text>
        {todos.length === 0 ? (
          <EmptyState title="这个项目还没有待办" />
        ) : (
          <Card style={{ paddingVertical: 4, gap: 0 }}>
            {todos.slice(0, 8).map((todo, index) => (
              <View
                key={todo.id}
                style={[
                  styles.todo,
                  index > 0 && {
                    borderTopWidth: StyleSheet.hairlineWidth,
                    borderTopColor: palette.border,
                  },
                ]}
              >
                <View
                  style={[
                    styles.dot,
                    {
                      backgroundColor:
                        todo.status === 'doing'
                          ? palette.ok
                          : todo.status === 'done'
                            ? palette.faint
                            : todo.status === 'failed'
                              ? palette.danger
                              : palette.warn,
                    },
                  ]}
                />
                <Pressable
                  style={{ flex: 1, gap: 3 }}
                  onPress={() =>
                    openDetail({
                      title: '待办详情',
                      subtitle: `${statusLabel(todo.status)} · ${timeAgo(todo.updatedAt)}`,
                      text: todo.content,
                    })
                  }
                >
                  <Text style={[styles.todoText, { color: palette.text }]} numberOfLines={2}>
                    {todo.content}
                  </Text>
                  <Text style={[styles.todoMeta, { color: palette.faint }]}>
                    {statusLabel(todo.status)} · {timeAgo(todo.updatedAt)}
                  </Text>
                </Pressable>
              </View>
            ))}
          </Card>
        )}

        <Text style={[styles.group, { color: palette.text }]}>最近账本</Text>
        {entries.length === 0 ? (
          <EmptyState title="还没有账本记录" />
        ) : (
          <View style={{ gap: 8 }}>
            {entries.slice(0, 10).map((entry) => (
              <Card
                key={entry.id}
                style={{ padding: 13, gap: 5 }}
                onPress={() =>
                  openDetail({
                    title: entry.kind || '账本记录',
                    subtitle: `${entry.agent || '未知 Agent'} · ${timeAgo(entry.timestamp)}`,
                    text: entry.summary || entry.message || '无摘要',
                  })
                }
              >
                <View style={styles.entryTop}>
                  <Chip label={entry.kind || 'record'} />
                  <Text style={[styles.time, { color: palette.faint }]}>
                    {timeAgo(entry.timestamp)}
                  </Text>
                </View>
                <Text style={[styles.entryText, { color: palette.text }]} numberOfLines={3}>
                  {entry.summary || entry.message || '无摘要'}
                </Text>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                  <AgentBadge id={entry.agent} name={entry.agent} size={14} />
                  <Text style={[styles.entryMeta, { color: palette.faint }]}>
                    {entry.agent || '未知 Agent'}
                    {entry.versionTag ? ` · ${entry.versionTag}` : ''}
                  </Text>
                </View>
              </Card>
            ))}
          </View>
        )}

        <Text style={[styles.group, { color: palette.text }]}>关联 Agent</Text>
        <Card style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 7 }}>
          {project.agents.length === 0 ? (
            <Text style={{ color: palette.faint, fontSize: 11.5 }}>还没有关联 Agent</Text>
          ) : (
            project.agents.map((agent) => (
              <View
                key={agent}
                style={[
                  styles.agentChip,
                  { backgroundColor: palette.surface2, borderColor: palette.border },
                ]}
              >
                <AgentBadge id={agent} name={agent} size={14} />
                <Text style={{ color: palette.muted, fontSize: 10.5 }}>{agent}</Text>
              </View>
            ))
          )}
        </Card>

        <View style={{ height: 40 }} />
      </Screen>
    </>
  );
}

const styles = StyleSheet.create({
  name: { fontSize: 21, fontWeight: '800', letterSpacing: -0.5 },
  path: { fontSize: 10.5, lineHeight: 15 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  summary: { fontSize: 12, lineHeight: 18 },
  stats: { flexDirection: 'row', flexWrap: 'wrap', gap: 9, marginTop: 12 },
  group: { fontSize: 15, fontWeight: '700', marginTop: 22, marginBottom: 9 },
  todo: { flexDirection: 'row', alignItems: 'flex-start', gap: 9, paddingVertical: 11 },
  dot: { width: 7, height: 7, borderRadius: 4, marginTop: 5 },
  todoText: { fontSize: 12.5, fontWeight: '500', lineHeight: 17 },
  todoMeta: { fontSize: 10 },
  entryTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  time: { fontSize: 10 },
  entryText: { fontSize: 12.5, lineHeight: 18 },
  entryMeta: { fontSize: 10.5 },
  agentChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
});
