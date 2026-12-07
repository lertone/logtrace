import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BrandMark } from '../../components/BrandMark';
import {
  AgentBadge,
  Card,
  Chip,
  EmptyState,
  Loading,
  Screen,
  SectionTitle,
  Sheet,
  Stat,
  useDetail,
  useToast,
} from '../../components/ui';
import { fmtDuration, fmtTokens, shortPath, statusLabel, timeAgo } from '../../lib/format';
import { useApp } from '../../lib/store';
import type { LedgerEntry } from '../../lib/types';

export default function OverviewScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { api, snapshot, palette, online, syncing, refresh, lastSync, error } = useApp();
  const { show } = useToast();
  const { open: openDetail } = useDetail();
  const [noteText, setNoteText] = useState('');
  const [noteProjectId, setNoteProjectId] = useState('');
  const [noteSheet, setNoteSheet] = useState(false);
  const [savingNote, setSavingNote] = useState(false);
  const [deletedNote, setDeletedNote] = useState<LedgerEntry | null>(null);
  const [noteBusy, setNoteBusy] = useState('');

  if (!snapshot) {
    return (
      <Screen refreshing={syncing} onRefresh={() => refresh()}>
        <View style={{ paddingTop: insets.top + 18 }}>
          <BrandHeader online={online} syncing={syncing} lastSync={lastSync} />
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
  const totalTokens = usage.reduce((sum, item) => sum + item.totalTokens, 0);
  const localTokens = snapshot.projects.reduce((sum, project) => sum + project.tokens, 0);
  const totalMinutes = timing.reduce((sum, item) => sum + item.sessionMinutes, 0);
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
  const projects = [...snapshot.projects]
    .sort((a, b) => (b.lastActivity || '').localeCompare(a.lastActivity || ''))
    .slice(0, 6);
  const notes = [...snapshot.entries]
    .filter((entry) => /note|quick/i.test(entry.kind))
    .sort((a, b) => (b.timestamp || '').localeCompare(a.timestamp || ''))
    .slice(0, 4);
  const noteProject =
    snapshot.projects.find((project) => project.id === noteProjectId) ?? snapshot.projects[0];

  const submitNote = async () => {
    if (!api || !noteProject || !noteText.trim()) return;
    setSavingNote(true);
    try {
      await api.capture(noteProject.id, noteText.trim(), 'quick_note');
      setNoteText('');
      await refresh(true);
      show('已速记', 'ok');
    } catch (e) {
      show(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      setSavingNote(false);
    }
  };

  const removeNote = async (note: LedgerEntry) => {
    if (!api) return;
    setNoteBusy(note.id);
    try {
      await api.deleteEntry(note.id);
      setDeletedNote(note);
      await refresh(true);
      show('速记已删除，可撤销', 'ok');
    } catch (e) {
      show(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      setNoteBusy('');
    }
  };

  const undoRemoveNote = async () => {
    if (!api || !deletedNote) return;
    setNoteBusy(deletedNote.id);
    try {
      await api.restoreEntry(deletedNote);
      setDeletedNote(null);
      await refresh(true);
      show('速记已恢复', 'ok');
    } catch (e) {
      show(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      setNoteBusy('');
    }
  };

  return (
    <>
    <Screen refreshing={syncing} onRefresh={() => refresh()}>
      <View style={{ paddingTop: insets.top + 14 }}>
        <BrandHeader online={online} syncing={syncing} lastSync={lastSync} />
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

        <View style={styles.statGrid}>
          <Stat
            label="网关 Token"
            value={fmtTokens(totalTokens)}
            foot={
              usage.length
                ? '按项目累计'
                : localTokens > 0
                  ? `本地会话 ${fmtTokens(localTokens)} tok（未经网关）`
                  : '还没有经过网关的请求'
            }
            icon="flash-outline"
          />
          <Stat
            label="项目处理时间"
            value={fmtDuration(totalMinutes)}
            foot={
              timing.reduce((sum, item) => sum + item.sessionCount, 0) > 0
                ? '本地会话累计'
                : '等待会话数据'
            }
            icon="time-outline"
          />
          <Stat
            label="平均待办周期"
            value={fmtDuration(avgMinutes)}
            foot={`${snapshot.todos.filter((item) => item.status === 'done').length} 条已完成`}
            icon="pulse-outline"
          />
          <Stat
            label="本地 Token"
            value={fmtTokens(localTokens)}
            foot={
              totalSessionCount > 0
                ? `${totalSessionCount} 个本地会话 · 未经网关`
                : '还没有可读的本地会话'
            }
            icon="hardware-chip-outline"
          />
        </View>

        <SectionTitle
          title="小组件预览"
          icon="apps-outline"
          hint="同一份数据的小 / 中 / 大三种排版"
        />
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ gap: 10, paddingRight: 18 }}
        >
          <Card style={{ width: 132, gap: 6 }}>
            <Text style={[styles.widgetLabel, { color: palette.muted }]}>小</Text>
            <Text style={[styles.widgetBig, { color: palette.text }]}>
              {activeTodos.length}
            </Text>
            <Text style={[styles.widgetFoot, { color: palette.faint }]}>待处理待办</Text>
          </Card>
          <Card style={{ width: 196, gap: 6 }}>
            <Text style={[styles.widgetLabel, { color: palette.muted }]}>中 · 速记</Text>
            <Text style={[styles.widgetLine, { color: palette.text }]} numberOfLines={2}>
              {notes[0]?.summary || notes[0]?.message || notes[0]?.content || '暂无速记'}
            </Text>
            <Text style={[styles.widgetFoot, { color: palette.faint }]}>
              {fmtTokens(totalTokens)} tok · {fmtDuration(totalMinutes)}
            </Text>
          </Card>
          <Card style={{ width: 248, gap: 6 }}>
            <Text style={[styles.widgetLabel, { color: palette.muted }]}>大 · 工作台</Text>
            <Text style={[styles.widgetLine, { color: palette.text }]} numberOfLines={2}>
              {activeTodos[0]?.content || '没有待处理待办'}
            </Text>
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <Text style={[styles.widgetFoot, { color: palette.faint }]}>
                {fmtTokens(totalTokens)} tok
              </Text>
              <Text style={[styles.widgetFoot, { color: palette.faint }]}>
                {fmtDuration(totalMinutes)}
              </Text>
              <Text style={[styles.widgetFoot, { color: palette.faint }]}>
                {activeTodos.length} 待办
              </Text>
            </View>
          </Card>
        </ScrollView>

        <SectionTitle
          title="速记"
          icon="book-outline"
          hint="先记下来，不打断当前任务"
          action={
            <Pressable
              onPress={() => setNoteSheet(true)}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 3, maxWidth: 150 }}
            >
              <Text
                style={[styles.link, { color: palette.muted }]}
                numberOfLines={1}
              >
                {noteProject ? noteProject.alias || noteProject.name : '选择项目'}
              </Text>
              <Ionicons name="chevron-down" size={12} color={palette.muted} />
            </Pressable>
          }
        />
        <Card style={{ gap: 8 }}>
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
                  borderColor: palette.border,
                  color: palette.text,
                },
              ]}
              onSubmitEditing={submitNote}
              returnKeyType="send"
            />
            <Pressable
              onPress={submitNote}
              disabled={savingNote || !noteText.trim() || !noteProject}
              style={[
                styles.noteSend,
                {
                  backgroundColor: palette.accent,
                  opacity: savingNote || !noteText.trim() || !noteProject ? 0.35 : 1,
                },
              ]}
            >
              <Ionicons name="arrow-up" size={18} color={palette.accentText} />
            </Pressable>
          </View>
          {notes.length > 0 ? (
            <View>
              {notes.map((note) => (
                <View
                  key={note.id}
                  style={[styles.noteItem, { borderTopColor: palette.border }]}
                >
                  <Ionicons name="book-outline" size={13} color={palette.violet} />
                  <Pressable
                    style={{ flex: 1 }}
                    onPress={() =>
                      openDetail({
                        title: '速记详情',
                        subtitle: `${note.project || '未归属'} · ${timeAgo(note.timestamp)}`,
                        text: note.summary || note.message || note.content || '速记',
                      })
                    }
                  >
                    <Text
                      style={[styles.noteText, { color: palette.muted }]}
                      numberOfLines={1}
                    >
                      {note.summary || note.message || note.content || '速记'}
                    </Text>
                  </Pressable>
                  <Text style={[styles.noteTime, { color: palette.faint }]}>
                    {timeAgo(note.timestamp)}
                  </Text>
                  <Pressable
                    onPress={() => removeNote(note)}
                    disabled={noteBusy === note.id}
                    hitSlop={8}
                    style={{ opacity: noteBusy === note.id ? 0.4 : 1 }}
                  >
                    <Ionicons name="trash-outline" size={14} color={palette.faint} />
                  </Pressable>
                </View>
              ))}
            </View>
          ) : null}
          {deletedNote ? (
            <View
              style={[
                styles.noteItem,
                { borderTopColor: palette.border, justifyContent: 'space-between' },
              ]}
            >
              <Text style={[styles.noteText, { color: palette.muted }]}>
                已删除一条速记
              </Text>
              <Pressable
                onPress={undoRemoveNote}
                disabled={noteBusy === deletedNote.id}
                hitSlop={8}
              >
                <Text style={{ color: palette.accent, fontSize: 11.5, fontWeight: '700' }}>
                  撤销
                </Text>
              </Pressable>
            </View>
          ) : null}
        </Card>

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
    <Sheet visible={noteSheet} onClose={() => setNoteSheet(false)} title="速记到项目">
      <ScrollView style={{ maxHeight: 440 }} contentContainerStyle={{ paddingBottom: 12 }}>
        {snapshot.projects.map((project, index) => {
          const active = project.id === noteProject?.id;
          return (
            <Pressable
              key={project.id}
              onPress={() => {
                setNoteProjectId(project.id);
                setNoteSheet(false);
              }}
              style={[
                styles.pickRow,
                index > 0 && {
                  borderTopWidth: StyleSheet.hairlineWidth,
                  borderTopColor: palette.border,
                },
              ]}
            >
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={[styles.pickName, { color: palette.text }]}>
                  {project.alias || project.name}
                </Text>
                <Text style={{ color: palette.faint, fontSize: 10.5 }} numberOfLines={1}>
                  {shortPath(project.path)}
                </Text>
              </View>
              {active ? (
                <Ionicons name="checkmark-circle" size={20} color={palette.ok} />
              ) : null}
            </Pressable>
          );
        })}
      </ScrollView>
    </Sheet>
    </>
  );
}

function BrandHeader({
  online,
  syncing,
  lastSync,
}: {
  online: boolean;
  syncing: boolean;
  lastSync: number | null;
}) {
  const { palette } = useApp();
  return (
    <View style={styles.brandRow}>
      <BrandMark size={38} />
      <View style={{ flex: 1 }}>
        <Text style={[styles.brandName, { color: palette.text }]}>Log Trace</Text>
        <Text style={[styles.brandMeta, { color: palette.faint }]}>
          {syncing
            ? '同步中…'
            : lastSync
              ? `上次同步 ${timeAgo(new Date(lastSync).toISOString())}`
              : '等待同步'}
        </Text>
      </View>
      <View
        style={[
          styles.connPill,
          {
            backgroundColor: online ? palette.okSoft : palette.dangerSoft,
            borderColor: online ? 'transparent' : palette.danger,
          },
        ]}
      >
        <View
          style={[
            styles.connDot,
            { backgroundColor: online ? palette.ok : palette.danger },
          ]}
        />
        <Text style={{ color: online ? palette.ok : palette.danger, fontSize: 10.5, fontWeight: '600' }}>
          {online ? '桌面在线' : '离线'}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  brandRow: { flexDirection: 'row', alignItems: 'center', gap: 11 },
  brandName: { fontSize: 15.5, fontWeight: '700' },
  brandMeta: { fontSize: 10.5, marginTop: 1 },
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
  statGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 18 },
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
  widgetLabel: { fontSize: 9.5, fontWeight: '700', letterSpacing: 0.4 },
  widgetBig: { fontSize: 26, fontWeight: '800', letterSpacing: -0.6 },
  widgetLine: { fontSize: 12, lineHeight: 17, fontWeight: '600' },
  widgetFoot: { fontSize: 10 },
  noteRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  noteInput: {
    flex: 1,
    minHeight: 42,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    fontSize: 13,
  },
  noteSend: {
    width: 42,
    height: 42,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  noteItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingTop: 8,
    marginTop: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  noteText: { flex: 1, fontSize: 11.5 },
  noteTime: { fontSize: 10 },
  pickRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 13 },
  pickName: { fontSize: 13.5, fontWeight: '600' },
});
