import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useMemo, useRef, useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import type { ScrollViewInstance } from 'react-native';
import { Text } from '../components/Text';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Btn, Loading, useKeyboardHeight, useToast } from '../components/ui';
import { AttachmentPicker, type PickedAttachment } from '../components/AttachmentPicker';
import { useApp } from '../lib/store';
import { radius } from '../lib/theme';

type Kind = 'quick_note' | 'todo';

/**
 * Deep-link target for the widget "+" button (`logtrace://capture`). The same
 * offline rules as the in-app FAB: save locally, replay when connected.
 */
export default function CaptureScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const {
    snapshot,
    palette,
    api,
    online,
    refresh,
    queueAction,
    patchSnapshot,
  } = useApp();
  const { show } = useToast();
  const keyboard = useKeyboardHeight();
  const scrollRef = useRef<ScrollViewInstance | null>(null);
  const [kind, setKind] = useState<Kind>('quick_note');
  const [projectId, setProjectId] = useState('');
  const [text, setText] = useState('');
  const [files, setFiles] = useState<PickedAttachment[]>([]);
  const [saving, setSaving] = useState(false);

  const project = useMemo(
    () => snapshot?.projects.find((item) => item.id === projectId) ?? snapshot?.projects[0],
    [snapshot?.projects, projectId],
  );

  if (!snapshot || !api) return <Loading label="正在读取本地数据…" />;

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
      show('已离线保存，联网后同步', 'ok');
      router.back();
      return;
    }
    // 先写入本地快照并立即返回，再在后台同步电脑端。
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
    setSaving(false);
    show(kind === 'todo' ? '已写入待办' : '已速记', 'ok');
    router.back();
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
    <ScrollView
      ref={scrollRef}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{
        padding: 16,
        paddingBottom: insets.bottom + 24 + keyboard,
      }}
    >
      <View style={styles.kinds}>
        {(
          [
            { key: 'quick_note', label: '速记', icon: 'book-outline' },
            { key: 'todo', label: '待办', icon: 'checkbox-outline' },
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
        onFocus={() =>
          setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 150)
        }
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
      {!online ? (
        <Text style={{ color: palette.warn, fontSize: 11, marginBottom: 10 }}>
          当前离线：文字会先保存在手机上，附件需要联网后重新添加。
        </Text>
      ) : null}
      <Btn
        title={saving ? '写入中…' : kind === 'todo' ? '写入待办' : '保存速记'}
        onPress={submit}
        disabled={saving || !text.trim() || (kind === 'todo' && !project)}
      />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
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
  label: { fontSize: 11.5, fontWeight: '600', marginTop: 12, marginBottom: 6 },
  project: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: radius.pill, borderWidth: 1 },
  input: {
    minHeight: 120,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 13.5,
    textAlignVertical: 'top',
    marginBottom: 12,
  },
});
