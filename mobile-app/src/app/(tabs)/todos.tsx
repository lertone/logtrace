import { Ionicons } from '@expo/vector-icons';
import { useMemo, useState } from 'react';
import {
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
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
import { useApp } from '../../lib/store';
import { radius, space } from '../../lib/theme';
import type { TodoStatus, TodoView } from '../../lib/types';

const FILTERS: { key: 'all' | TodoStatus; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'open', label: '未开始' },
  { key: 'doing', label: '进行中' },
  { key: 'done', label: '已完成' },
];

export default function TodosScreen() {
  const insets = useSafeAreaInsets();
  const { snapshot, palette, api, syncing, refresh } = useApp();
  const { show } = useToast();
  const { open: openDetail } = useDetail();
  const [filter, setFilter] = useState<'all' | TodoStatus>('all');
  const [busyId, setBusyId] = useState('');
  const [captureOpen, setCaptureOpen] = useState(false);
  const [projectId, setProjectId] = useState('');
  const [content, setContent] = useState('');
  const [saving, setSaving] = useState(false);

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

  const counts = {
    open: snapshot.todos.filter((item) => item.status === 'open').length,
    doing: snapshot.todos.filter((item) => item.status === 'doing').length,
    done: snapshot.todos.filter((item) => item.status === 'done').length,
  };

  const openCapture = () => {
    setProjectId(snapshot.projects[0]?.id || '');
    setContent('');
    setCaptureOpen(true);
  };

  const submitCapture = async () => {
    if (!api || !projectId || !content.trim()) return;
    setSaving(true);
    try {
      await api.capture(projectId, content.trim(), 'todo');
      await refresh(true);
      setCaptureOpen(false);
      show('已写入待办', 'ok');
    } catch (e) {
      show(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      setSaving(false);
    }
  };

  const runAction = async (todo: TodoView, action: 'run' | 'stop' | 'done' | 'open') => {
    if (!api) return;
    setBusyId(todo.id);
    try {
      if (action === 'run') await api.runTodo(todo.id);
      if (action === 'stop') await api.stopTodo(todo.id);
      if (action === 'done') await api.setTodoStatus(todo.id, 'done');
      if (action === 'open') await api.setTodoStatus(todo.id, 'open');
      await refresh(true);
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
    } catch (e) {
      show(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      setBusyId('');
    }
  };

  const confirmRun = (todo: TodoView) => {
    Alert.alert('启动 Agent', `让电脑上的 Log Trace 执行：\n\n${todo.content}`, [
      { text: '取消', style: 'cancel' },
      { text: '启动', onPress: () => runAction(todo, 'run') },
    ]);
  };

  const confirmStop = (todo: TodoView) => {
    Alert.alert('停止待办', '将把待办标记为失败；系统终端里的进程需要你在电脑上手动关闭。', [
      { text: '取消', style: 'cancel' },
      { text: '标记失败', style: 'destructive', onPress: () => runAction(todo, 'stop') },
    ]);
  };

  return (
    <>
      <Screen refreshing={syncing} onRefresh={() => refresh()}>
        <View style={{ paddingTop: insets.top + 14 }}>
          <Text style={[styles.eyebrow, { color: palette.muted }]}>TODOS</Text>
          <Text style={[styles.title, { color: palette.text }]}>待办</Text>
          <Text style={[styles.subtitle, { color: palette.muted }]}>
            {counts.doing} 进行中 · {counts.open} 未开始 · {counts.done} 已完成
          </Text>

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
                        })
                      }
                    >
                      <Text style={[styles.todoText, { color: palette.text }]} numberOfLines={3}>
                        {todo.content}
                      </Text>
                    </Pressable>
                  </View>
                  <View style={styles.metaRow}>
                    <AgentBadge id={todo.executorAgent} name={todo.executorAgent} size={16} />
                    <Chip label={todo.project} icon="folder-outline" />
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
                  <View style={styles.actions}>
                    {todo.status === 'open' && (
                      <>
                        <Btn
                          title="开始"
                          icon="play"
                          small
                          disabled={busyId === todo.id}
                          onPress={() => confirmRun(todo)}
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

      <Pressable
        onPress={openCapture}
        style={[styles.fab, { backgroundColor: palette.accent, bottom: insets.bottom + 78 }]}
      >
        <Ionicons name="add" size={26} color={palette.accentText} />
      </Pressable>

      <Sheet visible={captureOpen} onClose={() => setCaptureOpen(false)} title="速记待办">
        <ScrollView
          style={{ maxHeight: 480 }}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ gap: 14, paddingBottom: 10 }}
        >
          <Text style={[styles.captureLabel, { color: palette.muted }]}>选择项目</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 7 }}>
            {snapshot.projects.map((project) => {
              const active = project.id === projectId;
              return (
                <Pressable
                  key={project.id}
                  onPress={() => setProjectId(project.id)}
                  style={[
                    styles.projectChip,
                    {
                      backgroundColor: active ? palette.accent : palette.surface2,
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
                    {project.alias || project.name}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>

          <Text style={[styles.captureLabel, { color: palette.muted }]}>内容</Text>
          <TextInput
            value={content}
            onChangeText={setContent}
            placeholder="例如：修复手机端配对后返回 401 的问题"
            placeholderTextColor={palette.faint}
            multiline
            style={[
              styles.captureInput,
              {
                backgroundColor: palette.surface2,
                borderColor: palette.border,
                color: palette.text,
              },
            ]}
          />
          <Btn
            title={saving ? '写入中…' : '写入待办'}
            onPress={submitCapture}
            disabled={saving || !projectId || !content.trim()}
          />
        </ScrollView>
      </Sheet>
    </>
  );
}

const styles = StyleSheet.create({
  eyebrow: { fontSize: 9.5, letterSpacing: 1.6, fontWeight: '700' },
  title: { fontSize: 28, fontWeight: '800', letterSpacing: -0.8, marginTop: 4 },
  subtitle: { fontSize: 12, marginTop: 5 },
  filters: { flexDirection: 'row', gap: 7, marginTop: 14, marginBottom: 12, flexWrap: 'wrap' },
  filter: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: radius.pill, borderWidth: 1 },
  todoHead: { flexDirection: 'row', alignItems: 'flex-start', gap: 9 },
  statusDot: { width: 7, height: 7, borderRadius: 4, marginTop: 6 },
  todoText: { flex: 1, fontSize: 13.5, fontWeight: '600', lineHeight: 19 },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  time: { fontSize: 10, marginLeft: 'auto' },
  actions: { flexDirection: 'row', gap: 8, marginTop: 2 },
  fab: {
    position: 'absolute',
    right: 20,
    width: 52,
    height: 52,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOpacity: 0.35,
    shadowRadius: 12,
    elevation: 8,
  },
  captureLabel: { fontSize: 11.5, fontWeight: '600' },
  projectChip: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: radius.pill, borderWidth: 1 },
  captureInput: {
    minHeight: 120,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 12,
    fontSize: 13.5,
    lineHeight: 20,
    textAlignVertical: 'top',
  },
});
