import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';
import { Text } from '../../components/Text';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BrandMark } from '../../components/BrandMark';
import { ConversationsButton } from '../../components/ConversationsDrawer';
import {
  Card,
  EmptyState,
  Loading,
  Screen,
  SectionTitle,
  Stat,
  useDetail,
  useToast,
} from '../../components/ui';
import { fmtDuration, fmtTokens, timeAgo } from '../../lib/format';
import { countChatUnread, readChatSeen } from '../../lib/chat-seen';
import { writeSessionCache } from '../../lib/session-cache';
import { useApp } from '../../lib/store';
import type { LedgerEntry } from '../../lib/types';

// 与桌面组件保持同一组速记配色：左侧色条 + 圆圈描边，让速记在概览里更醒目。
const NOTE_COLORS = ['#5b8def', '#8a6cf2', '#e0873c', '#3fb27f', '#d15f7f', '#4aa3c7'] as const;

function noteColor(id: string): string {
  let hash = 0;
  for (let index = 0; index < id.length; index += 1) {
    hash = (hash * 31 + id.charCodeAt(index)) % 997;
  }
  return NOTE_COLORS[hash % NOTE_COLORS.length];
}

export default function OverviewScreen() {
  const insets = useSafeAreaInsets();
  const {
    api,
    snapshot,
    palette,
    online,
    syncing,
    refresh,
    lastSync,
    error,
    pending,
    queueAction,
    patchSnapshot,
    updateInfo,
    updateInstalling,
    installUpdate,
  } = useApp();
  const { show } = useToast();
  const { open: openDetail } = useDetail();
  const [noteText, setNoteText] = useState('');
  const [savingNote, setSavingNote] = useState(false);
  const [deletedNote, setDeletedNote] = useState<LedgerEntry | null>(null);
  const [noteBusy, setNoteBusy] = useState('');
  const [chatUnread, setChatUnread] = useState(0);

  // 入口上的消息数：有更新且真正有消息的会话，空会话不提醒。
  useEffect(() => {
    if (!api || !online) {
      setChatUnread(0);
      return;
    }
    let alive = true;
    const load = async () => {
      try {
        const [sessions, seen] = await Promise.all([api.sessions(60), readChatSeen()]);
        void writeSessionCache(sessions);
        if (alive) setChatUnread(countChatUnread(sessions, seen));
      } catch {
        // 桌面端短暂不可达时保留上一次的数字。
      }
    };
    void load();
    const timer = setInterval(load, 60000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [api, online]);

  if (!snapshot) {
    return (
      <Screen refreshing={syncing} onRefresh={() => refresh()}>
        <View style={{ paddingTop: insets.top + 18 }}>
          <BrandHeader online={online} syncing={syncing} lastSync={lastSync} unread={chatUnread} />
          {error ? (
            <Card style={{ marginTop: 18 }}>
              <EmptyState
                icon="cloud-offline-outline"
                title="暂时连不上桌面端"
                hint={error}
              />
            </Card>
          ) : (
            <Loading label="正在从桌面同步数据…" />
          )}
        </View>
      </Screen>
    );
  }

  const usage = snapshot.usage ?? [];
  const timing = snapshot.timing ?? [];
  const gatewayTokens = usage.reduce((sum, item) => sum + (item.gatewayTokens ?? 0), 0);
  const nativeTokens = usage.reduce((sum, item) => sum + (item.nativeTokens ?? 0), 0);
  const localTokens = snapshot.projects.reduce((sum, project) => sum + project.tokens, 0);
  // 与桌面端「用量」页保持同一口径：会话耗时优先，没有会话日志才退回账本估算。
  const totalMinutes = timing.reduce(
    (sum, item) => sum + (item.sessionMinutes || item.ledgerMinutes || 0),
    0,
  );
  const timingWithData = timing.filter((item) => item.doneTodos > 0);
  const avgMinutes = timingWithData.length
    ? Math.round(
        timingWithData.reduce((sum, item) => sum + item.avgMinutes, 0) /
          timingWithData.length,
      )
    : 0;
  const totalSessionCount = timing.reduce((sum, item) => sum + item.sessionCount, 0);
  const activeTodos = snapshot.todos.filter(
    (item) => item.status === 'open' || item.status === 'doing',
  );
  // 速记不截断：概览页整页可滚动，有多少条就展示多少条。
  const notes = [...snapshot.entries]
    .filter((entry) => entry.kind === 'quick_note')
    .sort((a, b) => (b.timestamp || '').localeCompare(a.timestamp || ''));
  const noteDone = new Map<string, boolean>();
  snapshot.entries
    .filter((entry) => entry.kind === 'note_update' && entry.todoId)
    .forEach((entry) => noteDone.set(String(entry.todoId), entry.status === 'done'));

  const submitNote = async () => {
    const text = noteText.trim();
    if (!text) return;
    if (!api) return;
    if (!online) {
      // Offline notepad: show it locally and replay the capture on reconnect.
      const id = `local-${Date.now()}`;
      const now = new Date().toISOString();
      patchSnapshot((current) => ({
        ...current,
        entries: [
          {
            id,
            kind: 'quick_note',
            timestamp: now,
            project: '',
            agent: '',
            summary: text,
            versionTag: '',
            filesTouched: [],
            nextStep: '',
            message: '',
            content: text,
            source: 'phone-offline',
          },
          ...current.entries,
        ],
      }));
      queueAction({ kind: 'capture', projectId: '', content: text, noteKind: 'quick_note', localId: id });
      setNoteText('');
      show('已离线保存，联网后自动同步', 'ok');
      return;
    }
    // 先在本地显示这条速记，再后台同步到电脑；不等网络往返。
    const optimisticId = `local-${Date.now()}`;
    const now = new Date().toISOString();
    patchSnapshot((current) => ({
      ...current,
      entries: [
        {
          id: optimisticId,
          kind: 'quick_note',
          timestamp: now,
          project: '',
          agent: '',
          summary: text,
          versionTag: '',
          filesTouched: [],
          nextStep: '',
          message: '',
          content: text,
          source: 'phone-optimistic',
        },
        ...current.entries,
      ],
    }));
    setNoteText('');
    setSavingNote(false);
    show('已速记', 'ok');
    api
      .capture('', text, 'quick_note')
      .then(() => refresh(true))
      .catch((e) => {
        patchSnapshot((current) => ({
          ...current,
          entries: current.entries.filter((entry) => entry.id !== optimisticId),
        }));
        setNoteText((current) => current || text);
        show(e instanceof Error ? e.message : String(e), 'error');
      });
  };

  const toggleNote = async (note: LedgerEntry) => {
    if (!api) return;
    const nextDone = !noteDone.get(note.id);
    if (!online) {
      patchSnapshot((current) => ({
        ...current,
        entries: [
          ...current.entries,
          {
            id: `local-status-${note.id}-${Date.now()}`,
            kind: 'note_update',
            timestamp: new Date().toISOString(),
            project: '',
            agent: '',
            summary: '',
            versionTag: '',
            filesTouched: [],
            nextStep: '',
            message: '',
            content: '',
            source: 'phone-offline',
            todoId: note.id,
            status: nextDone ? 'done' : 'open',
          },
        ],
      }));
      queueAction({ kind: 'note_status', noteId: note.id, done: nextDone });
      show('已离线标记，联网后同步', 'ok');
      return;
    }
    if (note.id.startsWith('local-')) {
      show('这条速记还在同步，稍后再标记', 'info');
      return;
    }
    // 勾选立即生效，后台再告诉电脑。
    const optimisticId = `local-status-${note.id}-${Date.now()}`;
    patchSnapshot((current) => ({
      ...current,
      entries: [
        ...current.entries,
        {
          id: optimisticId,
          kind: 'note_update',
          timestamp: new Date().toISOString(),
          project: '',
          agent: '',
          summary: '',
          versionTag: '',
          filesTouched: [],
          nextStep: '',
          message: '',
          content: '',
          source: 'phone-optimistic',
          todoId: note.id,
          status: nextDone ? 'done' : 'open',
        },
      ],
    }));
    api
      .setNoteStatus(note.id, nextDone)
      .then(() => refresh(true))
      .catch((e) => {
        patchSnapshot((current) => ({
          ...current,
          entries: current.entries.filter((entry) => entry.id !== optimisticId),
        }));
        show(e instanceof Error ? e.message : String(e), 'error');
      });
  };

  const removeNote = async (note: LedgerEntry) => {
    if (!api) return;
    if (!online) {
      patchSnapshot((current) => ({
        ...current,
        entries: current.entries.filter((entry) => entry.id !== note.id),
      }));
      queueAction({ kind: 'delete_entry', entryId: note.id });
      show('已离线删除，联网后同步', 'ok');
      return;
    }
    // 删除立即生效，后台再同步电脑；失败时放回原位。
    const index = snapshot.entries.findIndex((entry) => entry.id === note.id);
    patchSnapshot((current) => ({
      ...current,
      entries: current.entries.filter((entry) => entry.id !== note.id),
    }));
    setDeletedNote(note);
    show('速记已删除，可撤销', 'ok');
    api
      .deleteEntry(note.id)
      .then(() => refresh(true))
      .catch((e) => {
        patchSnapshot((current) => {
          if (current.entries.some((entry) => entry.id === note.id)) return current;
          const next = [...current.entries];
          next.splice(Math.max(0, Math.min(index, next.length)), 0, note);
          return { ...current, entries: next };
        });
        setDeletedNote((current) => (current?.id === note.id ? null : current));
        show(e instanceof Error ? e.message : String(e), 'error');
      });
  };

  const undoRemoveNote = async () => {
    if (!api || !deletedNote) return;
    const target = deletedNote;
    patchSnapshot((current) => {
      if (current.entries.some((entry) => entry.id === target.id)) return current;
      return { ...current, entries: [...current.entries, target] };
    });
    setDeletedNote(null);
    show('速记已恢复', 'ok');
    api
      .restoreEntry(target)
      .then(() => refresh(true))
      .catch((e) => {
        patchSnapshot((current) => ({
          ...current,
          entries: current.entries.filter((entry) => entry.id !== target.id),
        }));
        setDeletedNote(target);
        show(e instanceof Error ? e.message : String(e), 'error');
      });
  };

  return (
    <>
    <Screen refreshing={syncing} onRefresh={() => refresh()}>
      <View style={{ paddingTop: insets.top + 14 }}>
        <BrandHeader online={online} syncing={syncing} lastSync={lastSync} unread={chatUnread} />
        <Text style={[styles.eyebrow, { color: palette.muted }]}>WORKBENCH</Text>
        <Text style={[styles.title, { color: palette.text }]}>工作台概览</Text>
        <Text style={[styles.subtitle, { color: palette.muted }]}>
          {snapshot.projects.length} 个项目 · {activeTodos.length} 条待处理
        </Text>

        {!online && error ? (
          <Card style={{ marginTop: 14, borderColor: palette.warn }}>
            <Text style={{ color: palette.warn, fontSize: 12 }}>{error}</Text>
          </Card>
        ) : null}
        {pending.length > 0 ? (
          <Card style={{ marginTop: 10, borderColor: palette.warn }}>
            <Text style={{ color: palette.warn, fontSize: 11.5 }}>
              离线保存了 {pending.length} 条，联网后会自动同步
            </Text>
          </Card>
        ) : null}
        {updateInfo ? (
          <Pressable
            onPress={() => void installUpdate()}
            disabled={updateInstalling}
            accessibilityRole="button"
            accessibilityLabel={`发现新版本 ${updateInfo.version}，点击下载并安装`}
            style={[
              styles.updateBanner,
              { backgroundColor: palette.accentSoft, borderColor: palette.accent },
            ]}
          >
            <View style={[styles.updateIcon, { backgroundColor: palette.accent }]}>
              <Ionicons name="arrow-up-circle" size={17} color={palette.accentText} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={{ color: palette.text, fontSize: 13, fontWeight: '700' }}>
                发现新版本 v{updateInfo.version}
              </Text>
              <Text style={{ color: palette.muted, fontSize: 10.5, marginTop: 2 }}>
                {updateInstalling
                  ? '正在下载安装包，请稍候…'
                  : '点击一键下载并安装，更新手机端'}
              </Text>
            </View>
            <Ionicons
              name={updateInstalling ? 'hourglass-outline' : 'download-outline'}
              size={17}
              color={palette.accent}
            />
          </Pressable>
        ) : null}

        <View style={styles.statGrid}>
          <Stat
            compact
            label="网关 Token"
            value={fmtTokens(gatewayTokens)}
            foot={
              nativeTokens > 0
                ? `网关 ${fmtTokens(gatewayTokens)} + 原生日志 ${fmtTokens(nativeTokens)}`
                : gatewayTokens > 0
                  ? '真实经过本机网关的调用'
                  : '还没有经过网关的请求'
            }
            icon="flash-outline"
          />
          <Stat
            compact
            label="项目处理时间"
            value={fmtDuration(totalMinutes)}
            foot={
              totalSessionCount > 0
                ? `${totalSessionCount} 个会话 + 账本活动估算`
                : '按账本节奏估算'
            }
            icon="time-outline"
          />
          <Stat
            compact
            label="平均待办周期"
            value={fmtDuration(avgMinutes)}
            foot={`${snapshot.todos.filter((item) => item.status === 'done').length} 条已完成待办`}
            icon="pulse-outline"
          />
          <Stat
            compact
            label="本地会话"
            value={fmtTokens(localTokens)}
            foot={localTokens > 0 ? '未经网关，仅作参考' : '还没有可读的本地会话日志'}
            icon="hardware-chip-outline"
          />
        </View>

        <SectionTitle
          title="速记"
          icon="book-outline"
          hint={`全局备忘 · 共 ${notes.length} 条`}
        />
        <View
          style={[
            styles.notesPanel,
            { backgroundColor: palette.surface, borderColor: palette.accentLine },
          ]}
        >
          <View style={styles.notesHead}>
            <View style={[styles.notesMark, { backgroundColor: palette.accent }]}>
              <Ionicons name="bookmark" size={14} color={palette.accentText} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={[styles.notesTitle, { color: palette.text }]}>速记备忘录</Text>
              <Text style={[styles.notesSub, { color: palette.muted }]}>
                Log Trace · 速记 {notes.length}
                {pending.length > 0 ? ` · ${pending.length} 条待同步` : ''}
              </Text>
            </View>
            <View style={[styles.notesBadge, { backgroundColor: palette.accentSoft }]}>
              <Text style={{ color: palette.accent, fontSize: 11, fontWeight: '800' }}>
                {notes.length} 条
              </Text>
            </View>
          </View>
          <View style={styles.noteRow}>
            <TextInput
              value={noteText}
              onChangeText={setNoteText}
              placeholder="记一条速记…"
              placeholderTextColor={palette.faint}
              style={[
                styles.noteInput,
                {
                  backgroundColor: palette.surface2,
                  borderColor: palette.borderStrong,
                  color: palette.text,
                },
              ]}
              onSubmitEditing={submitNote}
              returnKeyType="send"
            />
            <Pressable
              onPress={submitNote}
              disabled={savingNote || !noteText.trim()}
              style={[
                styles.noteSend,
                {
                  backgroundColor: palette.accent,
                  opacity: savingNote || !noteText.trim() ? 0.35 : 1,
                },
              ]}
            >
              <Ionicons name="arrow-up" size={18} color={palette.accentText} />
            </Pressable>
          </View>
          {notes.length === 0 ? (
            <View style={[styles.notesEmpty, { borderColor: palette.border }]}>
              <Ionicons name="create-outline" size={20} color={palette.faint} />
              <Text style={{ color: palette.muted, fontSize: 12.5, lineHeight: 19 }}>
                还没有速记。上方输入一条，随手记下的内容会一直留在这里。
              </Text>
            </View>
          ) : (
            <View style={{ marginTop: 4 }}>
              {notes.map((note) => {
                const done = Boolean(noteDone.get(note.id));
                const accent = noteColor(note.id);
                return (
                  <View
                    key={note.id}
                    style={[
                      styles.noteItem,
                      {
                        backgroundColor: palette.surface2,
                        borderColor: done ? palette.border : `${accent}55`,
                      },
                    ]}
                  >
                    <View style={[styles.noteAccent, { backgroundColor: accent }]} />
                    <Pressable
                      onPress={() => toggleNote(note)}
                      disabled={noteBusy === note.id}
                      hitSlop={8}
                      accessibilityLabel="完成这条速记"
                      style={[
                        styles.noteCheck,
                        { borderColor: done ? palette.ok : accent },
                        done && { backgroundColor: palette.ok },
                      ]}
                    >
                      {done ? (
                        <Ionicons name="checkmark" size={12} color={palette.accentText} />
                      ) : null}
                    </Pressable>
                    <Pressable
                      style={{ flex: 1, gap: 4 }}
                      onPress={() =>
                        openDetail({
                          title: '速记详情',
                          subtitle: timeAgo(note.timestamp),
                          text: note.summary || note.message || note.content || '速记',
                          kind: 'note',
                          id: note.id,
                          attachments: note.attachments ?? [],
                          onSave: async (text) => {
                            if (!api) throw new Error('还没有连接桌面端');
                            patchSnapshot((current) => ({
                              ...current,
                              entries: current.entries.map((entry) =>
                                entry.id === note.id
                                  ? { ...entry, summary: text, content: text, message: text }
                                  : entry,
                              ),
                            }));
                            try {
                              await api.editNote(note.id, text);
                            } catch (e) {
                              void refresh(true);
                              throw e;
                            }
                            void refresh(true);
                          },
                        })
                      }
                    >
                      <Text
                        style={[
                          styles.noteText,
                          { color: done ? palette.faint : palette.text },
                          done && { textDecorationLine: 'line-through' },
                        ]}
                        numberOfLines={4}
                      >
                        {note.summary || note.message || note.content || '速记'}
                      </Text>
                      <Text style={[styles.noteTime, { color: palette.faint }]}>
                        {timeAgo(note.timestamp)} · 点开查看 / 编辑
                      </Text>
                    </Pressable>
                    <Pressable
                      onPress={() => removeNote(note)}
                      disabled={noteBusy === note.id}
                      hitSlop={10}
                      accessibilityLabel="删除这条速记"
                      style={{ opacity: noteBusy === note.id ? 0.4 : 1, padding: 2 }}
                    >
                      <Ionicons name="trash-outline" size={15} color={palette.faint} />
                    </Pressable>
                  </View>
                );
              })}
            </View>
          )}
          {deletedNote && online ? (
            <View
              style={[
                styles.noteItem,
                {
                  backgroundColor: palette.surface2,
                  borderColor: palette.border,
                  justifyContent: 'space-between',
                },
              ]}
            >
              <Text style={{ color: palette.muted, fontSize: 12.5 }}>已删除一条速记</Text>
              <Pressable
                onPress={undoRemoveNote}
                disabled={noteBusy === deletedNote.id}
                hitSlop={8}
              >
                <Text style={{ color: palette.accent, fontSize: 12, fontWeight: '700' }}>
                  撤销
                </Text>
              </Pressable>
            </View>
          ) : null}
        </View>

        <SectionTitle
          title="最近项目"
          icon="folder-outline"
          hint="按最后活动排序"
          action={
            <Text
              onPress={() => router.push('/(tabs)/projects')}
              style={[styles.link, { color: palette.muted }]}
            >
              全部
            </Text>
          }
        />
        {projects.length === 0 ? (
          <EmptyState title="还没有项目" hint="在桌面端登记项目后，这里会自动出现。" />
        ) : (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ gap: 10, paddingRight: 18 }}
          >
            {projects.map((project) => (
              <Card
                key={project.id}
                style={{ width: 226 }}
                onPress={() =>
                  router.push({ pathname: '/project/[id]', params: { id: project.id } })
                }
              >
                <View style={styles.projectTop}>
                  <Text style={[styles.projectName, { color: palette.text }]} numberOfLines={1}>
                    {project.alias || project.name}
                  </Text>
                  {project.dirty ? <Chip label="未提交" tone="warn" /> : null}
                </View>
                <Text style={[styles.projectPath, { color: palette.faint }]} numberOfLines={1}>
                  {shortPath(project.path)}
                </Text>
                <View style={styles.projectMeta}>
                  <Chip
                    label={project.isGit ? project.branch || 'git' : '非 Git'}
                    icon="git-branch-outline"
                  />
                  <Chip label={`${fmtTokens(project.tokens)} tok`} tone="violet" />
                </View>
                <Text style={[styles.projectSummary, { color: palette.muted }]} numberOfLines={2}>
                  {project.lastSummary || '还没有账本记录'}
                </Text>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 3 }}>
                  <AgentBadge id={project.lastAgentId} name={project.lastAgent} size={14} />
                  <Text style={{ color: palette.faint, fontSize: 10 }} numberOfLines={1}>
                    {project.lastAgent || '未知 Agent'} · {timeAgo(project.lastActivity)}
                  </Text>
                </View>
              </Card>
            ))}
          </ScrollView>
        )}

        <SectionTitle
          title="待处理待办"
          icon="checkbox-outline"
          hint="点击待办页可启动/完成"
          action={
            <Text
              onPress={() => router.push('/(tabs)/todos')}
              style={[styles.link, { color: palette.muted }]}
            >
              全部
            </Text>
          }
        />
        {activeTodos.length === 0 ? (
          <EmptyState title="没有待处理待办" hint="在待办页速记一条，或用桌面端分配。" />
        ) : (
          <Card style={{ paddingVertical: 4, gap: 0 }}>
            {activeTodos.slice(0, 5).map((todo, index) => (
              <View
                key={todo.id}
                style={[
                  styles.todoRow,
                  index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: palette.border },
                ]}
              >
                <View
                  style={[
                    styles.todoDot,
                    {
                      backgroundColor:
                        todo.status === 'doing' ? palette.ok : palette.surface3,
                    },
                  ]}
                />
                <Pressable
                  style={{ flex: 1, gap: 3 }}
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
                        await api.editTodoContent(todo.id, text);
                        await refresh(true);
                      },
                    })
                  }
                >
                  <Text style={[styles.todoText, { color: palette.text }]} numberOfLines={2}>
                    {todo.content}
                  </Text>
                  <Text style={[styles.todoMeta, { color: palette.faint }]}>
                    {todo.project} · {statusLabel(todo.status)}
                  </Text>
                </Pressable>
                <Ionicons name="chevron-forward" size={15} color={palette.faint} />
              </View>
            ))}
          </Card>
        )}

      </View>
    </Screen>
    </>
  );
}

function BrandHeader({
  online,
  syncing,
  lastSync,
  unread,
}: {
  online: boolean;
  syncing: boolean;
  lastSync: number | null;
  unread: number;
}) {
  const { palette } = useApp();
  const router = useRouter();
  return (
    <View style={styles.brandRow}>
      <BrandMark size={38} />
      <View style={{ flex: 1 }}>
        <Text style={[styles.brandName, { color: palette.text }]}>Log Trace</Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 1 }}>
          <View
            style={[
              styles.connDot,
              { backgroundColor: online ? palette.ok : palette.danger },
            ]}
          />
          <Text
            style={[
              styles.brandMeta,
              { color: online ? palette.ok : palette.danger, marginTop: 0 },
            ]}
          >
            {online ? '桌面在线' : '离线'}
            <Text style={{ color: palette.faint }}>
              {' · '}
              {syncing
                ? '同步中…'
                : lastSync
                  ? `上次同步 ${timeAgo(new Date(lastSync).toISOString())}`
                  : '等待同步'}
            </Text>
          </Text>
        </View>
      </View>
      <Pressable
        onPress={() => router.push('/search')}
        hitSlop={8}
        accessibilityLabel="搜索所有项目和对话"
        style={[
          styles.connPill,
          { backgroundColor: palette.surface2, borderColor: palette.border, marginRight: 6 },
        ]}
      >
        <Ionicons name="search" size={12} color={palette.text} />
      </Pressable>
      <Pressable
        onPress={() => router.push('/chat')}
        hitSlop={8}
        style={[
          styles.connPill,
          { backgroundColor: palette.surface2, borderColor: palette.border, marginRight: 6 },
        ]}
      >
        <Ionicons name="sparkles-outline" size={11} color={palette.text} />
        <Text style={{ color: palette.text, fontSize: 10.5, fontWeight: '700' }}>Agent</Text>
        {unread > 0 ? (
          <View style={[styles.agentBadge, { backgroundColor: palette.accent }]}>
            <Text style={{ color: palette.accentText, fontSize: 8.5, fontWeight: '800' }}>
              {unread > 99 ? '99+' : unread}
            </Text>
          </View>
        ) : null}
      </Pressable>
      <ConversationsButton size={15} style={{ width: 30, height: 30 }} />
    </View>
  );
}

const styles = StyleSheet.create({
  brandRow: { flexDirection: 'row', alignItems: 'center', gap: 11 },
  brandName: { fontSize: 15.5, fontWeight: '700' },
  brandMeta: { fontSize: 10.5, marginTop: 1 },
  agentBadge: {
    minWidth: 15,
    height: 15,
    paddingHorizontal: 3,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  connPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
  },
  connDot: { width: 6, height: 6, borderRadius: 3 },
  eyebrow: { fontSize: 9.5, letterSpacing: 1.6, fontWeight: '700', marginTop: 26 },
  title: { fontSize: 28, fontWeight: '800', letterSpacing: -0.8, marginTop: 4 },
  subtitle: { fontSize: 12, marginTop: 5, lineHeight: 18 },
  statGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 7, marginTop: 16 },
  link: { fontSize: 11.5, fontWeight: '600' },
  projectTop: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  projectName: { fontSize: 14, fontWeight: '700', flex: 1 },
  projectPath: { fontSize: 10.5 },
  projectMeta: { flexDirection: 'row', gap: 6, flexWrap: 'wrap', marginTop: 2 },
  projectSummary: { fontSize: 11.5, lineHeight: 16, marginTop: 4 },
  todoRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 11 },
  todoDot: { width: 7, height: 7, borderRadius: 4 },
  todoText: { fontSize: 12.5, fontWeight: '500', lineHeight: 17 },
  todoMeta: { fontSize: 10.5 },
  updateBanner: {
    marginTop: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 11,
    borderRadius: 14,
    borderWidth: 1,
  },
  updateIcon: {
    width: 32,
    height: 32,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  notesPanel: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 14,
    gap: 10,
    shadowColor: '#000',
    shadowOpacity: 0.16,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
    elevation: 3,
  },
  notesHead: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  notesMark: {
    width: 32,
    height: 32,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  notesTitle: { fontSize: 15.5, fontWeight: '800', letterSpacing: -0.2 },
  notesSub: { fontSize: 10.5, marginTop: 2 },
  notesBadge: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999 },
  notesEmpty: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: StyleSheet.hairlineWidth,
    borderStyle: 'dashed',
    borderRadius: 12,
    padding: 12,
    marginTop: 2,
  },
  noteRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  noteInput: {
    flex: 1,
    minHeight: 44,
    borderRadius: 13,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    fontSize: 13.5,
  },
  noteSend: {
    width: 44,
    height: 44,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
  },
  noteItem: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    paddingVertical: 11,
    paddingHorizontal: 11,
    borderRadius: 13,
    borderWidth: 1,
    marginTop: 8,
    overflow: 'hidden',
  },
  noteAccent: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    width: 3,
  },
  noteText: { fontSize: 13.5, lineHeight: 19, fontWeight: '600' },
  noteTime: { fontSize: 10.5 },
  noteCheck: {
    width: 19,
    height: 19,
    borderRadius: 10,
    borderWidth: 1.8,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 2,
    marginLeft: 2,
  },
});
