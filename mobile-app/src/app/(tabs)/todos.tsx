import { Ionicons } from '@expo/vector-icons';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { Text } from '../../components/Text';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  AgentBadge,
  Btn,
  Card,
  Chip,
  EmptyState,
  Loading,
  Screen,
  Sheet,
  useDetail,
  useToast,
} from '../../components/ui';
import { statusLabel, timeAgo } from '../../lib/format';
import { ConversationsButton } from '../../components/ConversationsDrawer';
import { useApp } from '../../lib/store';
import { radius } from '../../lib/theme';
import type { TodoStatus, TodoView } from '../../lib/types';

const FILTERS: { key: 'all' | TodoStatus; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'open', label: '未开始' },
  { key: 'doing', label: '进行中' },
  { key: 'failed', label: '失败' },
  { key: 'done', label: '已完成' },
];

export default function TodosScreen() {
  const { activeHostId } = useApp();
  return <HostTodos key={activeHostId} />;
}

function HostTodos() {
  const insets = useSafeAreaInsets();
  const { snapshot, palette, api, syncing, refresh, online, pending, queueAction, patchSnapshot, hosts, activeHostId } =
    useApp();
  const { show } = useToast();
  const { open: openDetail } = useDetail();
  const [filter, setFilter] = useState<'all' | TodoStatus>('all');
  const [busyId, setBusyId] = useState('');
  const [agentId, setAgentId] = useState('');
  const [agentPick, setAgentPick] = useState<TodoView | null>(null);
  const [stopPick, setStopPick] = useState<TodoView | null>(null);
  const [limit, setLimit] = useState(40);
  const [receipt, setReceipt] = useState('');
  const controlling = useRef(false);
  const mounted = useRef(false);
  const hostName = hosts.find(host => host.id === activeHostId)?.name || '配对电脑';
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const installedAgents = useMemo(
    () => (snapshot?.agents ?? []).filter((agent) => agent.installed),
    [snapshot?.agents],
  );

  const todos = useMemo(() => {
    const list = snapshot?.todos ?? [];
    const filtered = filter === 'all' ? list : list.filter((todo) => todo.status === filter);
    const rank: Record<string, number> = { doing: 0, open: 1, failed: 2, done: 3 };
    return [...filtered].sort((a, b) => {
      const diff = (rank[a.status] ?? 9) - (rank[b.status] ?? 9);
      if (diff !== 0) return diff;
      return (b.updatedAt || '').localeCompare(a.updatedAt || '');
    });
  }, [snapshot?.todos, filter]);

  if (!snapshot) return <Loading label="正在同步待办…" />;

  const counts = { open: 0, doing: 0, failed: 0, done: 0 };
  for (const item of snapshot.todos) counts[item.status] += 1;

  const runAction = async (
    todo: TodoView,
    action: 'run' | 'stop' | 'done' | 'open',
    agent = '',
  ) => {
    if (controlling.current || !mounted.current) return;
    if (action === 'run' || action === 'stop') {
      if (!api || !online || todo.id.startsWith('local-')) {
        show('请连接电脑并同步待办后再试', 'error');
        return;
      }
      controlling.current = true;
      setBusyId(todo.id);
      setReceipt('正在等待电脑确认…');
      try {
        const result = action === 'run'
          ? await api.runTodo(todo.id, agent || undefined, todo.updatedAt)
          : await api.stopTodo(todo.id, todo.updatedAt);
        if (!mounted.current) return;
        if (!result?.ok) throw new Error('未收到有效回执，请刷新确认');
        const message = result.receipt || result.message;
        setReceipt(`${todo.project} · ${message}${result.recorded === false ? '（历程未写入）' : ''}`);
        show(message, 'ok');
      } catch (error) {
        if (!mounted.current) return;
        const message = error instanceof Error ? error.message : String(error);
        setReceipt(`${todo.project} · ${message}。请刷新确认状态，不会自动重发。`);
        show(message, 'error');
      } finally {
        if (mounted.current) await refresh(true);
        controlling.current = false;
        setBusyId('');
      }
      return;
    }
    patchSnapshot(current => ({
      ...current,
      todos: current.todos.map(item => item.id === todo.id
        ? { ...item, status: action, updatedAt: new Date().toISOString() } : item),
    }));
    if (!api || !online || todo.id.startsWith('local-')) {
      queueAction({ kind: 'todo_status', todoId: todo.id, status: action });
      show('已记录，联网后同步', 'ok');
      return;
    }
    setBusyId(todo.id);
    try {
      await api.setTodoStatus(todo.id, action);
      show(action === 'done' ? '已完成' : '已重开', 'ok');
      void refresh(true);
    } catch (error) {
      if (!mounted.current) return;
      if (error instanceof Error && 'status' in error) {
        show(error.message, 'error');
        void refresh(true);
      } else {
        queueAction({ kind: 'todo_status', todoId: todo.id, status: action });
        show('已记录，联网后同步', 'ok');
      }
    } finally {
      setBusyId('');
    }
  };

  const confirmRun = (todo: TodoView) => {
    setAgentPick(todo);
  };

  const startWithAgent = (agent: string) => {
    const todo = agentPick;
    setAgentPick(null);
    if (todo) void runAction(todo, 'run', agent);
  };

  return (
    <>
      <Screen refreshing={syncing} onRefresh={() => refresh()}>
        <View style={{ paddingTop: insets.top + 14 }}>
          <View style={styles.titleRow}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.eyebrow, { color: palette.muted }]}>TODOS</Text>
              <Text style={[styles.title, { color: palette.text }]}>待办</Text>
              <Text style={[styles.subtitle, { color: palette.muted }]}>
                {counts.doing} 进行中 · {counts.open} 未开始 · {counts.failed} 失败 · {counts.done} 已完成
              </Text>
            </View>
            <ConversationsButton />
          </View>
          <View style={[styles.control, { backgroundColor: palette.surface, borderColor: palette.border }]}>
            <View style={styles.controlHead}>
              <Ionicons name="desktop-outline" size={16} color={online ? palette.ok : palette.warn} />
              <Text numberOfLines={1} style={{ color: palette.text, flex: 1, fontWeight: '600' }}>
                {hostName} · {online ? '在线' : '离线'}
              </Text>
              <Btn small variant="ghost" title={syncing ? '同步中' : '刷新'} disabled={syncing || !api} onPress={() => void refresh()} />
            </View>
            <Text style={{ color: palette.muted, fontSize: 12, lineHeight: 18 }}>
              {online ? receipt || '远程启停以电脑回执为准。' : '离线可编辑待办，启停指令不会排队执行。'}
            </Text>
          </View>
          {!online && pending.length > 0 ? (
            <Text style={{ color: palette.warn, fontSize: 10.5, marginTop: 6 }}>
              离线保存了 {pending.length} 条，联网后自动同步
            </Text>
          ) : null}

          <View style={styles.agentBar}>
            <Text style={[styles.agentBarLabel, { color: palette.faint }]}>执行 Agent</Text>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{ gap: 6, paddingRight: 8 }}
            >
              <Pressable
                onPress={() => setAgentId('')}
                style={[
                  styles.agentChip,
                  {
                    backgroundColor: agentId ? palette.surface : palette.accent,
                    borderColor: agentId ? palette.border : palette.accent,
                  },
                ]}
              >
                <Text
                  style={{
                    color: agentId ? palette.muted : palette.accentText,
                    fontSize: 10.5,
                    fontWeight: '600',
                  }}
                >
                  自动选择
                </Text>
              </Pressable>
              {installedAgents.map((agent) => {
                const active = agentId === agent.id;
                return (
                  <Pressable
                    key={agent.id}
                    onPress={() => setAgentId(agent.id)}
                    style={[
                      styles.agentChip,
                      {
                        backgroundColor: active ? palette.accent : palette.surface,
                        borderColor: active ? palette.accent : palette.border,
                      },
                    ]}
                  >
                    <AgentBadge id={agent.id} name={agent.name} size={13} />
                    <Text
                      style={{
                        color: active ? palette.accentText : palette.muted,
                        fontSize: 10.5,
                        fontWeight: '600',
                      }}
                    >
                      {agent.name}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          </View>
          {agentId ? (
            <Text style={[styles.agentHint, { color: palette.faint }]}>
              {installedAgents.find((agent) => agent.id === agentId)?.command
                ? '将用选中的 Agent 执行；启动前仍会确认。'
                : '该 Agent 是 IDE 类，可能只打开对话，需要你在电脑上确认后才会开始。'}
            </Text>
          ) : null}

          <View style={styles.filters}>
            {FILTERS.map((item) => {
              const active = filter === item.key;
              return (
                <Pressable
                  key={item.key}
                  onPress={() => { setFilter(item.key); setLimit(40); }}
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
                    {item.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {todos.length === 0 ? (
            <EmptyState
              title="这里还没有待办"
              hint="点右下角的 + 速记一条，或在桌面端分配。"
              icon="checkbox-outline"
            />
          ) : (
            <View style={{ gap: 9 }}>
              {todos.slice(0, limit).map((todo) => (
                <Card key={todo.id} style={{ gap: 9 }}>
                  <View style={styles.todoHead}>
                    <View
                      style={[
                        styles.statusDot,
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
                      style={{ flex: 1 }}
                      onPress={() =>
                        openDetail({
                          title: '待办详情',
                          subtitle: `${todo.project} · ${statusLabel(todo.status)}`,
                          text: todo.content,
                          kind: 'todo',
                          id: todo.id,
                          attachments: todo.attachments ?? [],
                          onSave: async (text) => {
                            if (!api) throw new Error('还没有连接桌面端');
                            patchSnapshot((current) => ({
                              ...current,
                              todos: current.todos.map((item) =>
                                item.id === todo.id ? { ...item, content: text } : item,
                              ),
                            }));
                            try {
                              await api.editTodoContent(todo.id, text);
                            } catch (e) {
                              void refresh(true);
                              throw e;
                            }
                            void refresh(true);
                          },
                        })
                      }
                    >
                      <Text style={[styles.todoText, { color: palette.text }]} numberOfLines={3}>
                        {todo.content}
                      </Text>
                    </Pressable>
                  </View>
                  {todo.attachments?.length ? (
                    <View style={styles.attachments}>
                      {todo.attachments.map((item) => (
                        <Chip key={item.path} label={item.name} icon="document-outline" />
                      ))}
                    </View>
                  ) : null}
                  <View style={styles.metaRow}>
                    <AgentBadge id={todo.executorAgent} name={todo.executorAgent} size={16} />
                    <Chip label={todo.project} icon="folder-outline" />
                    {todo.blockedBy?.length ? (
                      <Chip label={`阻塞 ${todo.blockedBy.length}`} tone="warn" />
                    ) : null}
                    {todo.attempts ? (
                      <Chip label={`尝试 ${todo.attempts}`} tone="muted" />
                    ) : null}
                    {todo.dispatchStage ? (
                      <Chip
                        label={todo.dispatchStage}
                        tone={
                          todo.dispatchStage === '已确认接收' ||
                          todo.dispatchStage === '已启动（终端）'
                            ? 'ok'
                            : todo.dispatchStage.startsWith('已发送') ||
                                todo.dispatchStage.startsWith('已写入')
                              ? 'warn'
                              : 'muted'
                        }
                      />
                    ) : null}
                    <Chip
                      label={statusLabel(todo.status)}
                      tone={
                        todo.status === 'done'
                          ? 'ok'
                          : todo.status === 'failed'
                            ? 'danger'
                            : todo.status === 'doing'
                              ? 'warn'
                              : 'muted'
                      }
                    />
                    <Text style={[styles.time, { color: palette.faint }]}>
                      {timeAgo(todo.updatedAt)}
                    </Text>
                  </View>
                  {todo.status === 'failed' && Boolean(todo.lastError) && (
                    <Text numberOfLines={3} style={{ color: palette.danger, fontSize: 12 }}>{todo.lastError}</Text>
                  )}
                  <View style={styles.actions}>
                    {todo.status === 'open' && (
                      <>
                        <Btn
                          title={busyId === todo.id ? '确认中…' : '开始'}
                          icon="play"
                          small
                          disabled={Boolean(busyId) || !online || todo.ready === false || todo.id.startsWith('local-')}
                          onPress={() => confirmRun(todo)}
                        />
                        <Btn
                          title="完成"
                          icon="checkmark"
                          small
                          variant="ghost"
                          disabled={Boolean(busyId)}
                          onPress={() => runAction(todo, 'done')}
                        />
                      </>
                    )}
                    {todo.status === 'doing' && (
                      <>
                        <Btn
                          title="完成"
                          icon="checkmark"
                          small
                          disabled={Boolean(busyId)}
                          onPress={() => runAction(todo, 'done')}
                        />
                        <Btn
                          title={busyId === todo.id ? '确认中…' : '停止'}
                          icon="stop"
                          small
                          variant="danger"
                          disabled={Boolean(busyId) || !online}
                          onPress={() => setStopPick(todo)}
                        />
                      </>
                    )}
                    {(todo.status === 'done' || todo.status === 'failed') && (
                      <Btn
                        title="重开"
                        icon="refresh"
                        small
                        variant="ghost"
                        disabled={Boolean(busyId)}
                        onPress={() => runAction(todo, 'open')}
                      />
                    )}
                  </View>
                </Card>
              ))}
              {todos.length > limit && <Btn variant="ghost" title={`加载更多 · 还有 ${todos.length - limit} 条`} onPress={() => setLimit(limit + 40)} />}
            </View>
          )}
        </View>
      </Screen>

      <Sheet visible={Boolean(stopPick)} onClose={() => setStopPick(null)} title="停止待办">
        <Text style={{ color: palette.text }} numberOfLines={3}>{stopPick?.project} · {stopPick?.content}</Text>
        <Text style={{ color: palette.muted, marginVertical: 14 }}>
          将尝试在{hostName}上终止任务并标记失败。若未确认终止，请在电脑上检查。
        </Text>
        <View style={styles.actions}>
          <Btn title="取消" variant="ghost" onPress={() => setStopPick(null)} />
          <Btn title="请求停止" variant="danger" disabled={!online || Boolean(busyId)} onPress={() => {
            setStopPick(null);
            if (stopPick) void runAction(stopPick, 'stop');
          }} />
        </View>
      </Sheet>
      <Sheet
        visible={Boolean(agentPick)}
        onClose={() => setAgentPick(null)}
        title={`${hostName} · 选择执行 Agent`}
      >
        <Text style={{ color: palette.muted, fontSize: 11.5, lineHeight: 17, marginBottom: 6 }}>
          {agentPick?.project} · {agentPick?.content || ''}
        </Text>
        <ScrollView style={{ maxHeight: 400 }} contentContainerStyle={{ paddingBottom: 12 }}>
          {Boolean(agentId) && installedAgents.some(agent => agent.id === agentId) && (
            <Btn title={`用 ${installedAgents.find(agent => agent.id === agentId)?.name} 执行`}
              disabled={!online || Boolean(busyId)} onPress={() => startWithAgent(agentId)} />
          )}
          <Pressable
            onPress={() => startWithAgent('')}
            style={[styles.pickRow, { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: palette.border }]}
          >
            <Ionicons name="sparkles-outline" size={16} color={palette.muted} />
            <View style={{ flex: 1 }}>
              <Text style={[styles.pickName, { color: palette.text }]}>自动选择</Text>
              <Text style={{ color: palette.faint, fontSize: 10.5 }}>
                按项目登记的 Agent 与已安装的 CLI 依次尝试
              </Text>
            </View>
            <Ionicons name="chevron-forward" size={15} color={palette.faint} />
          </Pressable>
          {installedAgents.filter(agent => agent.id !== agentId).map((agent) => (
            <Pressable key={agent.id} onPress={() => startWithAgent(agent.id)} style={styles.pickRow}>
              <AgentBadge id={agent.id} name={agent.name} size={18} />
              <View style={{ flex: 1 }}>
                <Text style={[styles.pickName, { color: palette.text }]}>{agent.name}</Text>
                <Text style={{ color: palette.faint, fontSize: 10.5 }}>
                  {agent.command ? 'CLI · 可直接执行' : 'IDE · 需在电脑上确认'}
                </Text>
              </View>
              <Ionicons name="chevron-forward" size={15} color={palette.faint} />
            </Pressable>
          ))}
        </ScrollView>
      </Sheet>
    </>
  );
}

const styles = StyleSheet.create({
  control: { paddingHorizontal: 13, paddingVertical: 10, marginTop: 14, borderRadius: 14, borderWidth: 1, gap: 4 },
  controlHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  titleRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  attachments: { flexDirection: 'row', flexWrap: 'wrap', gap: 5 },
  eyebrow: { fontSize: 9.5, letterSpacing: 1.6, fontWeight: '700' },
  title: { fontSize: 28, fontWeight: '800', letterSpacing: -0.8, marginTop: 4 },
  subtitle: { fontSize: 12, marginTop: 5 },
  agentBar: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 12 },
  agentBarLabel: { fontSize: 10, fontWeight: '600' },
  agentChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radius.pill,
    borderWidth: 1,
  },
  agentHint: { fontSize: 10, lineHeight: 15, marginTop: 6 },
  pickRow: { flexDirection: 'row', alignItems: 'center', gap: 9, paddingVertical: 12 },
  pickName: { fontSize: 13, fontWeight: '600' },
  filters: { flexDirection: 'row', gap: 7, marginTop: 14, marginBottom: 12, flexWrap: 'wrap' },
  filter: { flexGrow: 1, alignItems: 'center', paddingHorizontal: 7, paddingVertical: 9, borderRadius: radius.pill, borderWidth: 1 },
  todoHead: { flexDirection: 'row', alignItems: 'flex-start', gap: 9 },
  statusDot: { width: 7, height: 7, borderRadius: 4, marginTop: 6 },
  todoText: { flex: 1, fontSize: 13.5, fontWeight: '600', lineHeight: 19 },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  time: { fontSize: 10, marginLeft: 'auto' },
  actions: { flexDirection: 'row', gap: 8, marginTop: 2 },
});
