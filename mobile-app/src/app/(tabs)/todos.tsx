import { Ionicons } from '@expo/vector-icons';
import { memo, useCallback, useMemo, useState } from 'react';
import {
  Alert,
  FlatList,
  Pressable,
  RefreshControl,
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
  Sheet,
  useDetail,
  useToast,
} from '../../components/ui';
import { statusLabel, timeAgo } from '../../lib/format';
import { ConversationsButton } from '../../components/ConversationsDrawer';
import {
  useActions,
  useAgents,
  useApi,
  useAppSelector,
  usePalette,
  usePending,
  useTodos,
} from '../../lib/store';
import { radius } from '../../lib/theme';
import type { TodoStatus, TodoView } from '../../lib/types';

const FILTERS: { key: 'all' | TodoStatus; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'open', label: '未开始' },
  { key: 'doing', label: '进行中' },
  { key: 'done', label: '已完成' },
];

export default function TodosScreen() {
  const insets = useSafeAreaInsets();
  const todosAll = useTodos();
  const agents = useAgents();
  const palette = usePalette();
  const api = useApi();
  const pending = usePending();
  const online = useAppSelector((state) => state.sync.online);
  const syncing = useAppSelector((state) => state.sync.syncing);
  const hasSnapshot = useAppSelector((state) => state.snapshot !== null);
  const { refresh, queueAction, patchSnapshot } = useActions();
  const { show } = useToast();
  const { open: openDetail } = useDetail();
  const [filter, setFilter] = useState<'all' | TodoStatus>('all');
  const [busyId, setBusyId] = useState('');
  const [agentId, setAgentId] = useState('');
  const [agentPick, setAgentPick] = useState<TodoView | null>(null);

  const installedAgents = useMemo(
    () => agents.filter((agent) => agent.installed),
    [agents],
  );

  const todos = useMemo(() => {
    const filtered =
      filter === 'all' ? todosAll : todosAll.filter((todo) => todo.status === filter);
    const rank: Record<string, number> = { doing: 0, open: 1, failed: 2, done: 3 };
    return [...filtered].sort((a, b) => {
      const diff = (rank[a.status] ?? 9) - (rank[b.status] ?? 9);
      if (diff !== 0) return diff;
      return (b.updatedAt || '').localeCompare(a.updatedAt || '');
    });
  }, [todosAll, filter]);

  const counts = useMemo(
    () => ({
      open: todosAll.filter((item) => item.status === 'open').length,
      doing: todosAll.filter((item) => item.status === 'doing').length,
      done: todosAll.filter((item) => item.status === 'done').length,
    }),
    [todosAll],
  );

  const runAction = useCallback(
    async (todo: TodoView, action: 'run' | 'stop' | 'done' | 'open', agent = '') => {
      if (!api) return;
      if (!online) {
        const isLocal = todo.id.startsWith('local-todo-');
        if (action === 'run') {
          if (!isLocal) queueAction({ kind: 'run', todoId: todo.id, agentId: agent || undefined });
          show(isLocal ? '这条待办还没同步，联网后才能执行' : '已记录，联网后自动执行', 'ok');
          return;
        }
        const status = action === 'stop' ? 'failed' : action === 'done' ? 'done' : 'open';
        patchSnapshot((current) => ({
          ...current,
          todos: current.todos.map((item) =>
            item.id === todo.id ? { ...item, status, updatedAt: new Date().toISOString() } : item,
          ),
        }));
        // 本地待办也照样入队：回放 capture 拿到真实 id 后会自动映射这条状态动作。
        if (action === 'stop') queueAction({ kind: 'stop', todoId: todo.id });
        else queueAction({ kind: 'todo_status', todoId: todo.id, status });
        show('已离线记录，联网后同步', 'ok');
        return;
      }
      // 先改本地状态让触控立即有反馈，再后台通知电脑；失败时恢复原状态。
      const optimisticStatus: TodoStatus =
        action === 'run'
          ? 'doing'
          : action === 'stop'
            ? 'failed'
            : action === 'done'
              ? 'done'
              : 'open';
      patchSnapshot((current) => ({
        ...current,
        todos: current.todos.map((item) =>
          item.id === todo.id
            ? { ...item, status: optimisticStatus, updatedAt: new Date().toISOString() }
            : item,
        ),
      }));
      setBusyId(todo.id);
      show(
        action === 'run'
          ? '已在电脑上启动'
          : action === 'stop'
            ? '已标记失败'
            : action === 'done'
              ? '已完成'
              : '已重开',
        'ok',
      );
      try {
        if (action === 'run') await api.runTodo(todo.id, agent || undefined);
        if (action === 'stop') await api.stopTodo(todo.id);
        if (action === 'done') await api.setTodoStatus(todo.id, 'done');
        if (action === 'open') await api.setTodoStatus(todo.id, 'open');
        void refresh(true);
      } catch (e) {
        if (action !== 'run') {
          // 断网瞬间（online 可能还没翻成 false）：保留本地状态并排队，联网后补发。
          if (action === 'stop') queueAction({ kind: 'stop', todoId: todo.id });
          else queueAction({ kind: 'todo_status', todoId: todo.id, status: optimisticStatus });
          show('网络不稳定，已先记录，联网后自动同步', 'ok');
        } else {
          patchSnapshot((current) => ({
            ...current,
            todos: current.todos.map((item) =>
              item.id === todo.id
                ? { ...item, status: todo.status, updatedAt: todo.updatedAt }
                : item,
            ),
          }));
          show(e instanceof Error ? e.message : String(e), 'error');
        }
      } finally {
        setBusyId('');
      }
    },
    [api, online, patchSnapshot, queueAction, refresh, show],
  );

  /** 让电脑端内部 AI 先拆解任务说明，再派发并监督执行（与桌面「AI 拆解并派发」一致）。 */
  const dispatchWithAi = useCallback(
    async (todo: TodoView) => {
      if (!api) return;
      if (!online) {
        show('AI 拆解并派发需要连接电脑端后使用', 'info');
        return;
      }
      setBusyId(todo.id);
      try {
        const result = await api.dispatchTodo(todo.id);
        show(result.message || 'AI 已接手，正在拆解并派发', 'ok');
        void refresh(true);
      } catch (e) {
        show(e instanceof Error ? e.message : String(e), 'error');
      } finally {
        setBusyId('');
      }
    },
    [api, online, refresh, show],
  );

  const confirmRun = useCallback((todo: TodoView) => {
    setAgentPick(todo);
  }, []);

  const startWithAgent = (agent: string) => {
    const todo = agentPick;
    setAgentPick(null);
    if (todo) void runAction(todo, 'run', agent);
  };

  const confirmStop = useCallback(
    (todo: TodoView) => {
      Alert.alert('停止待办', '将把待办标记为失败；系统终端里的进程需要你在电脑上手动关闭。', [
        { text: '取消', style: 'cancel' },
        { text: '标记失败', style: 'destructive', onPress: () => void runAction(todo, 'stop') },
      ]);
    },
    [runAction],
  );

  const openTodoDetail = useCallback(
    (todo: TodoView) => {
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
      });
    },
    [api, openDetail, patchSnapshot, refresh],
  );

  const renderItem = useCallback(
    ({ item }: { item: TodoView }) => (
      <TodoRow
        todo={item}
        busy={busyId === item.id}
        onRun={confirmRun}
        onStop={confirmStop}
        onDone={runAction}
        onOpen={runAction}
        onDispatch={dispatchWithAi}
        onDetail={openTodoDetail}
      />
    ),
    [busyId, confirmRun, confirmStop, runAction, dispatchWithAi, openTodoDetail],
  );

  if (!hasSnapshot) return <Loading label="正在同步待办…" />;

  return (
    <View style={[styles.page, { backgroundColor: palette.bg }]}>
      <View style={[styles.head, { paddingTop: insets.top + 14 }]}>
        <View style={styles.titleRow}>
          <View style={{ flex: 1 }}>
            <Text style={[styles.eyebrow, { color: palette.muted }]}>TODOS</Text>
            <Text style={[styles.title, { color: palette.text }]}>待办</Text>
            <Text style={[styles.subtitle, { color: palette.muted }]}>
              {counts.doing} 进行中 · {counts.open} 未开始 · {counts.done} 已完成
            </Text>
          </View>
          <ConversationsButton />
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
            </View>
            <ConversationsButton />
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
                  onPress={() => setFilter(item.key)}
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
              {todos.map((todo) => (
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
                  {todo.dispatchDetail ? (
                    <Text
                      style={{
                        color: palette.faint,
                        fontSize: 11.5,
                        lineHeight: 16,
                        marginTop: 6,
                      }}
                      numberOfLines={3}
                    >
                      {todo.dispatchDetail}
                    </Text>
                  ) : null}
                  <View style={styles.actions}>
                    {todo.status === 'open' && (
                      <>
                        <Btn
                          title="执行"
                          icon="play"
                          small
                          disabled={busyId === todo.id || todo.ready === false}
                          onPress={() => confirmRun(todo)}
                        />
                        <Btn
                          title="AI 派发"
                          icon="sparkles-outline"
                          small
                          variant="soft"
                          disabled={busyId === todo.id || todo.ready === false}
                          onPress={() => void dispatchWithAi(todo)}
                        />
                        <Btn
                          title="完成"
                          icon="checkmark"
                          small
                          variant="ghost"
                          disabled={busyId === todo.id}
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
                          disabled={busyId === todo.id}
                          onPress={() => runAction(todo, 'done')}
                        />
                        <Btn
                          title="停止"
                          icon="stop"
                          small
                          variant="danger"
                          disabled={busyId === todo.id}
                          onPress={() => confirmStop(todo)}
                        />
                      </>
                    )}
                    {(todo.status === 'done' || todo.status === 'failed') && (
                      <Btn
                        title="重开"
                        icon="refresh"
                        small
                        variant="ghost"
                        disabled={busyId === todo.id}
                        onPress={() => runAction(todo, 'open')}
                      />
                    )}
                  </View>
                </Card>
              ))}
            </View>
          )}
        </View>
      </Screen>

      <Sheet
        visible={Boolean(agentPick)}
        onClose={() => setAgentPick(null)}
        title="选择执行 Agent"
      >
        <Text style={{ color: palette.muted, fontSize: 11.5, lineHeight: 17, marginBottom: 6 }}>
          {agentPick?.content || ''}
        </Text>
        <Text style={{ color: palette.faint, fontSize: 10.5, lineHeight: 16, marginBottom: 8 }}>
          选一个 Agent 直接启动；也可以先让电脑端 AI 拆解成执行说明，再交给项目 Agent 并自动监督。
        </Text>
        <ScrollView style={{ maxHeight: 400 }} contentContainerStyle={{ paddingBottom: 12 }}>
          <Pressable
            onPress={() => {
              const todo = agentPick;
              setAgentPick(null);
              if (todo) void dispatchWithAi(todo);
            }}
            style={[styles.pickRow, { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: palette.border }]}
          >
            <Ionicons name="sparkles-outline" size={16} color={palette.accent} />
            <View style={{ flex: 1 }}>
              <Text style={[styles.pickName, { color: palette.text }]}>AI 拆解并派发</Text>
              <Text style={{ color: palette.faint, fontSize: 10.5 }}>
                先让内部 AI 生成执行说明，再启动项目 Agent 并监督到回写完成
              </Text>
            </View>
            <Ionicons name="chevron-forward" size={15} color={palette.faint} />
          </Pressable>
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
          {installedAgents.map((agent) => (
            <Pressable key={agent.id} onPress={() => startWithAgent(agent.id)} style={styles.pickRow}>
              <AgentBadge id={agent.id} name={agent.name} size={18} />
              <View style={{ flex: 1 }}>
                <Text style={[styles.pickName, { color: palette.text }]}>{agent.name}</Text>
                <Text style={{ color: palette.faint, fontSize: 10.5 }}>
                  {agent.command ? 'CLI · 可直接执行' : 'IDE · 需在电脑上确认'}
                  {agentId === agent.id ? ' · 已选为默认' : ''}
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
  filter: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: radius.pill, borderWidth: 1 },
  todoHead: { flexDirection: 'row', alignItems: 'flex-start', gap: 9 },
  statusDot: { width: 7, height: 7, borderRadius: 4, marginTop: 6 },
  todoText: { flex: 1, fontSize: 13.5, fontWeight: '600', lineHeight: 19 },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  time: { fontSize: 10, marginLeft: 'auto' },
  actions: { flexDirection: 'row', gap: 8, marginTop: 2 },
});
