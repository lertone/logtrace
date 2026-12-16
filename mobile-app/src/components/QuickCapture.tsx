import { Ionicons } from '@expo/vector-icons';
import { usePathname } from 'expo-router';
import { useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import type { ScrollViewInstance } from 'react-native';
import { Text } from './Text';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Btn, Sheet, useToast } from './ui';
import { AttachmentPicker, type PickedAttachment } from './AttachmentPicker';
import { useApp } from '../lib/store';
import { radius } from '../lib/theme';

type Kind = 'quick_note' | 'todo';

/**
 * Global "+" entry shown on every screen. It opens the same quick-capture
 * sheet everywhere and writes either a note or a todo into the selected
 * project, mirroring the strip of the desktop quick-capture box.
 */
export function QuickCaptureFab() {
  const pathname = usePathname();
  const insets = useSafeAreaInsets();
  const { snapshot, palette, api, refresh, online, queueAction, patchSnapshot } = useApp();
  const { show } = useToast();
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<Kind>('todo');
  const [projectId, setProjectId] = useState('');
  const [text, setText] = useState('');
  const [files, setFiles] = useState<PickedAttachment[]>([]);
  const [saving, setSaving] = useState(false);
  const scrollRef = useRef<ScrollViewInstance | null>(null);

  const project = useMemo(
    () => snapshot?.projects.find((item) => item.id === projectId) ?? snapshot?.projects[0],
    [snapshot?.projects, projectId],
  );

  if (!snapshot || !api || pathname.startsWith('/pair')) return null;

  const start = () => {
    setProjectId(snapshot.projects[0]?.id || '');
    setText('');
    setFiles([]);
    setOpen(true);
  };

  const submit = async () => {
    const body = text.trim();
    if (!body) return;
    if (kind === 'todo' && !project) return;
    if (!online) {
      const now = new Date().toISOString();
      const localId = kind === 'quick_note' ? `local-${Date.now()}` : `local-todo-${Date.now()}`;
      if (kind === 'quick_note') {
        patchSnapshot((current) => ({
          ...current,
          entries: [
            {
              id: localId,
              kind: 'quick_note',
              timestamp: now,
              project: '',
              agent: '',
              summary: body,
              versionTag: '',
              filesTouched: [],
              nextStep: '',
              message: '',
              content: body,
              source: 'phone-offline',
            },
            ...current.entries,
          ],
        }));
      } else if (project) {
        patchSnapshot((current) => ({
          ...current,
          todos: [
            {
              id: localId,
              project: project.name,
              content: body,
              attachments: files.map((item) => ({
                name: item.name,
                path: item.path,
                mime: '',
                size: 0,
                kind: 'file',
              })),
              status: 'open',
              createdAt: now,
              updatedAt: now,
              source: 'user',
              ready: true,
            },
            ...current.todos,
          ],
        }));
      }
      queueAction({
        kind: 'capture',
        projectId: kind === 'todo' ? project?.id || '' : '',
        content: body,
        noteKind: kind,
        localId,
      });
      setOpen(false);
      show(kind === 'todo' ? '已离线保存待办，联网后同步' : '已离线速记，联网后同步', 'ok');
      return;
    }
    // 先写入本地快照立刻反馈，再后台同步到电脑；失败时撤回这一条。
    const now = new Date().toISOString();
    const localId = kind === 'quick_note' ? `local-${Date.now()}` : `local-todo-${Date.now()}`;
    const attachmentList = files.map((item) => ({
      name: item.name,
      path: item.path,
      mime: '',
      size: 0,
      kind: 'file',
    }));
    if (kind === 'quick_note') {
      patchSnapshot((current) => ({
        ...current,
        entries: [
          {
            id: localId,
            kind: 'quick_note',
            timestamp: now,
            project: '',
            agent: '',
            summary: body,
            versionTag: '',
            filesTouched: [],
            nextStep: '',
            message: '',
            content: body,
            source: 'phone-optimistic',
          },
          ...current.entries,
        ],
      }));
    } else if (project) {
      patchSnapshot((current) => ({
        ...current,
        todos: [
          {
            id: localId,
            project: project.name,
            content: body,
            attachments: attachmentList,
            status: 'open',
            createdAt: now,
            updatedAt: now,
            source: 'user',
            ready: true,
          },
          ...current.todos,
        ],
      }));
    }
    setFiles([]);
    setText('');
    setOpen(false);
    setSaving(false);
    show(kind === 'todo' ? '已写入待办' : '已速记', 'ok');
    api
      .capture(
        kind === 'todo' ? project?.id || '' : '',
        body,
        kind,
        files.map((item) => ({ path: item.path })),
      )
      .then(() => refresh(true))
      .catch((e) => {
        patchSnapshot((current) => ({
          ...current,
          entries: current.entries.filter((entry) => entry.id !== localId),
          todos: current.todos.filter((todo) => todo.id !== localId),
        }));
        show(e instanceof Error ? e.message : String(e), 'error');
      });
  };

  return (
    <>
      <Pressable
        onPress={start}
        style={({ pressed }) => [
          styles.fab,
          {
            bottom: insets.bottom + 72,
            backgroundColor: palette.accent,
            opacity: pressed ? 0.85 : 1,
            transform: [{ scale: pressed ? 0.95 : 1 }],
          },
        ]}
        accessibilityLabel="速记或新建待办"
      >
        <Ionicons name="add" size={27} color={palette.accentText} />
      </Pressable>

      <Sheet visible={open} onClose={() => setOpen(false)} title="快速登记">
        <ScrollView
          ref={scrollRef}
          contentContainerStyle={{ paddingBottom: 10 }}
          keyboardShouldPersistTaps="handled"
        >
          <View style={styles.kinds}>
            {(
              [
                { key: 'todo', label: '待办', icon: 'checkbox-outline' },
                { key: 'quick_note', label: '速记', icon: 'book-outline' },
              ] as const
            ).map((item) => {
              const active = kind === item.key;
              return (
                <Pressable
                  key={item.key}
                  onPress={() => setKind(item.key)}
                  style={[
                    styles.kind,
                    {
                      backgroundColor: active ? palette.accent : palette.surface2,
                      borderColor: active ? palette.accent : palette.border,
                    },
                  ]}
                >
                  <Ionicons
                    name={item.icon}
                    size={14}
                    color={active ? palette.accentText : palette.muted}
                  />
                  <Text
                    style={{
                      color: active ? palette.accentText : palette.muted,
                      fontSize: 12,
                      fontWeight: '600',
                    }}
                  >
                    {item.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {kind === 'todo' ? (
            <>
              <Text style={[styles.label, { color: palette.muted }]}>项目</Text>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={{ gap: 7, paddingBottom: 2 }}
              >
                {snapshot.projects.map((item) => {
                  const active = item.id === project?.id;
                  return (
                    <Pressable
                      key={item.id}
                      onPress={() => setProjectId(item.id)}
                      style={[
                        styles.project,
                        {
                          backgroundColor: active ? palette.accent : palette.surface2,
                          borderColor: active ? palette.accent : palette.border,
                        },
                      ]}
                    >
                      <Text
                        style={{
                          color: active ? palette.accentText : palette.muted,
                          fontSize: 11,
                          fontWeight: '600',
                        }}
                      >
                        {item.alias || item.name}
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
            </>
          ) : null}

          <Text style={[styles.label, { color: palette.muted }]}>内容</Text>
          <TextInput
            value={text}
            onChangeText={setText}
            placeholder={kind === 'todo' ? '写一条待办…' : '随手记一条…'}
            placeholderTextColor={palette.faint}
            multiline
            autoFocus
            onFocus={() => {
              // 键盘弹出后把输入框和写入按钮滚进可视区。
              setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 150);
            }}
            style={[
              styles.input,
              {
                backgroundColor: palette.surface2,
                borderColor: palette.border,
                color: palette.text,
              },
            ]}
          />
          <Text style={[styles.label, { color: palette.muted }]}>附件</Text>
          <View style={{ marginBottom: 12 }}>
            <AttachmentPicker value={files} onChange={setFiles} />
          </View>
          <Btn
            title={saving ? '写入中…' : kind === 'todo' ? '写入待办' : '保存速记'}
            onPress={submit}
            disabled={saving || !text.trim() || (kind === 'todo' && !project)}
          />
        </ScrollView>
      </Sheet>
    </>
  );
}

const styles = StyleSheet.create({
  fab: {
    position: 'absolute',
    right: 18,
    width: 54,
    height: 54,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOpacity: 0.35,
    shadowRadius: 14,
    elevation: 9,
  },
  kinds: { flexDirection: 'row', gap: 8, marginBottom: 4 },
  kind: {
    flex: 1,
    height: 40,
    borderRadius: radius.md,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  label: { fontSize: 11.5, fontWeight: '600', marginTop: 10, marginBottom: 6 },
  project: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: radius.pill, borderWidth: 1 },
  input: {
    minHeight: 96,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 13.5,
    textAlignVertical: 'top',
    marginBottom: 12,
  },
});
