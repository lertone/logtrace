import { Ionicons } from '@expo/vector-icons';
import { useEffect, useState } from 'react';
import {
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { Text } from '../components/Text';
import {
  AgentBadge,
  Btn,
  Card,
  Chip,
  Divider,
  EmptyState,
  Loading,
  Screen,
  Sheet,
  useToast,
} from '../components/ui';
import {
  useActions,
  useApi,
  useAppSelector,
  usePalette,
} from '../lib/store';
import { radius } from '../lib/theme';
import type { AgentRef, PersonaFile, PersonaPoolView } from '../lib/types';
import {
  readPersonaCache,
  readPersonaCacheSync,
  readPersonaContent,
  readPersonaDraft,
  writePersonaCache,
  writePersonaContent,
  writePersonaDraft,
} from '../lib/content-cache';

export default function PersonasScreen() {
  const palette = usePalette();
  const api = useApi();
  const online = useAppSelector((state) => state.sync.online);
  const { queueAction } = useActions();
  const { show } = useToast();
  const [pools, setPools] = useState<PersonaPoolView[]>(
    () => readPersonaCacheSync()?.pools ?? [],
  );
  const [agents, setAgents] = useState<AgentRef[]>(
    () => readPersonaCacheSync()?.agents ?? [],
  );
  const [loading, setLoading] = useState(() => readPersonaCacheSync() === null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [assignPool, setAssignPool] = useState<PersonaPoolView | null>(null);
  const [editing, setEditing] = useState<{
    pool: PersonaPoolView;
    file: PersonaFile;
    content: string;
    base: string;
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const [newPoolOpen, setNewPoolOpen] = useState(false);
  const [newPoolName, setNewPoolName] = useState('');
  const [renaming, setRenaming] = useState<PersonaPoolView | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [newFile, setNewFile] = useState<{
    pool: PersonaPoolView;
    name: string;
    content: string;
  } | null>(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      if (!api) return;
      // 先展示本地缓存，断网时页面也能打开。
      const cached = await readPersonaCache();
      if (cached && alive) {
        setPools(cached.pools);
        setAgents(cached.agents);
        setLoading(false);
      }
      try {
        const data = await api.personas();
        if (!alive) return;
        setPools(data.pools);
        setAgents(data.agents);
        void writePersonaCache(data);
      } catch (e) {
        if (cached && alive) {
          show('当前离线，显示的是本地缓存', 'info');
        } else {
          show(e instanceof Error ? e.message : String(e), 'error');
        }
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [api, refreshKey, show]);

  const reload = () => setRefreshKey((value) => value + 1);

  const assignAgent = async (agentId: string) => {
    if (!api || !assignPool) return;
    const current = pools.find((pool) => pool.agents.includes(agentId));
    const target = current?.id === assignPool.id ? null : assignPool.id;
    try {
      await api.assignPersona(agentId, target);
      show(target ? '已分配人设池' : '已移出人设池', 'ok');
      setAssignPool(null);
      reload();
    } catch {
      if (online) {
        show('分配失败，请稍后重试', 'error');
        return;
      }
      queueAction({ kind: 'persona_assign', agentId, poolId: target });
      setPools((prev) =>
        prev.map((pool) => ({
          ...pool,
          agents:
            pool.id === target
              ? [...pool.agents.filter((id) => id !== agentId), agentId]
              : pool.agents.filter((id) => id !== agentId),
        })),
      );
      show('已离线保存，联网后同步', 'ok');
      setAssignPool(null);
    }
  };

  const openFile = async (pool: PersonaPoolView, file: PersonaFile) => {
    if (!api) return;
    if (file.kind !== 'persona') {
      show('附件请在电脑上查看', 'info');
      return;
    }
    try {
      const data = await api.readPersona(pool.id, file.name);
      setEditing({ pool, file, content: data.content, base: data.content });
      void writePersonaContent(pool.id, file.name, data.content);
    } catch {
      const draft = await readPersonaDraft(pool.id, file.name);
      if (draft != null) {
        setEditing({ pool, file, content: draft, base: '' });
        show('离线草稿，联网后会自动同步', 'info');
        return;
      }
      const cached = await readPersonaContent(pool.id, file.name);
      if (cached != null) {
        setEditing({ pool, file, content: cached, base: '' });
        show('当前离线，显示的是本地缓存', 'info');
        return;
      }
      show('读取失败，请检查桌面端是否在线', 'error');
    }
  };

  const saveFile = async () => {
    if (!api || !editing) return;
    setSaving(true);
    try {
      await api.savePersona(
        editing.pool.id,
        editing.file.name,
        editing.content,
        editing.base,
      );
      show('已保存', 'ok');
      setEditing(null);
      reload();
    } catch {
      if (online) {
        show('保存失败，请稍后重试', 'error');
        return;
      }
      // 离线：正文落草稿，操作入队，联网后回放。
      await writePersonaDraft(editing.pool.id, editing.file.name, editing.content);
      queueAction({
        kind: 'persona_save',
        poolId: editing.pool.id,
        name: editing.file.name,
        content: editing.content,
        base: editing.base,
      });
      show('已离线保存，联网后同步', 'ok');
      setEditing(null);
    } finally {
      setSaving(false);
    }
  };

  const saveNewFile = async () => {
    if (!api || !newFile || !newFile.name.trim()) return;
    const raw = newFile.name.trim();
    const name = raw.endsWith('.md') ? raw : `${raw}.md`;
    setSaving(true);
    try {
      await api.savePersona(newFile.pool.id, name, newFile.content, '');
      show('已新建记忆文件', 'ok');
      setNewFile(null);
      reload();
    } catch {
      if (online) {
        show('新建失败，请稍后重试', 'error');
        return;
      }
      await writePersonaDraft(newFile.pool.id, name, newFile.content);
      queueAction({
        kind: 'persona_save',
        poolId: newFile.pool.id,
        name,
        content: newFile.content,
        base: '',
      });
      setPools((prev) =>
        prev.map((pool) =>
          pool.id === newFile.pool.id
            ? {
                ...pool,
                files: [
                  ...pool.files,
                  {
                    name,
                    path: `${pool.dir}/${name}`,
                    size: newFile.content.length,
                    modified: new Date().toISOString(),
                    kind: 'persona',
                  },
                ],
              }
            : pool,
        ),
      );
      show('已离线保存，联网后同步', 'ok');
      setNewFile(null);
    } finally {
      setSaving(false);
    }
  };

  const deleteFile = () => {
    if (!api || !editing) return;
    Alert.alert('删除文件', `确定删除 ${editing.file.name}？会在电脑端移到备份目录。`, [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: async () => {
          try {
            await api.deletePersona(editing.pool.id, editing.file.name);
            show('已删除', 'ok');
            setEditing(null);
            reload();
          } catch (e) {
            if (!online) {
              show('离线时不能删除文件，请联网后再试', 'info');
              return;
            }
            show(e instanceof Error ? e.message : String(e), 'error');
          }
        },
      },
    ]);
  };

  const createPool = async () => {
    if (!api || !newPoolName.trim()) return;
    try {
      await api.createPersonaPool(newPoolName.trim());
      show('已创建人设池', 'ok');
      setNewPoolOpen(false);
      setNewPoolName('');
      reload();
    } catch (e) {
      if (!online) {
        show('离线时不能新建人设池，请联网后再试', 'info');
        return;
      }
      show(e instanceof Error ? e.message : String(e), 'error');
    }
  };

  const renamePool = async () => {
    if (!api || !renaming || !renameValue.trim()) return;
    try {
      await api.renamePersonaPool(renaming.id, renameValue.trim());
      show('已重命名', 'ok');
      setRenaming(null);
      reload();
    } catch (e) {
      if (!online) {
        show('离线时不能重命名，请联网后再试', 'info');
        return;
      }
      show(e instanceof Error ? e.message : String(e), 'error');
    }
  };

  const deletePool = (pool: PersonaPoolView) => {
    if (!api) return;
    Alert.alert('删除人设池', `确定删除「${pool.name}」？文件会移到电脑端备份目录。`, [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: async () => {
          try {
            await api.deletePersonaPool(pool.id);
            show('已删除人设池', 'ok');
            reload();
          } catch (e) {
            if (!online) {
              show('离线时不能删除人设池，请联网后再试', 'info');
              return;
            }
            show(e instanceof Error ? e.message : String(e), 'error');
          }
        },
      },
    ]);
  };

  if (loading) return <Loading label="正在读取人设池…" />;

  const installed = agents.filter((agent) => agent.installed);
  const poolNameOf = (agentId: string) =>
    pools.find((pool) => pool.agents.includes(agentId))?.name;

  return (
    <>
      <Screen>
        <View style={{ paddingTop: 10 }}>
          <View style={styles.headRow}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.hint, { color: palette.muted, marginTop: 0 }]}>
                拖拽分配在电脑上完成；这里可以分配、编辑和新建。改动会立即写入全局指令或项目规则。
              </Text>
            </View>
            <Btn
              title="新建"
              icon="add"
              small
              variant="ghost"
              onPress={() => setNewPoolOpen(true)}
            />
          </View>

          {pools.length === 0 ? (
            <EmptyState
              title="还没有人设池"
              hint="先在电脑端创建，或在右上角新建一个。"
              icon="sparkles-outline"
            />
          ) : (
            <View style={{ gap: 11, marginTop: 14 }}>
              {pools.map((pool) => (
                <Card key={pool.id} style={{ gap: 9 }}>
                  <View style={styles.poolHead}>
                    <View style={{ flex: 1, gap: 2 }}>
                      <Text style={[styles.poolName, { color: palette.text }]}>{pool.name}</Text>
                      <Text style={[styles.poolMeta, { color: palette.faint }]}>
                        {pool.files.length} 个文件 · {pool.agents.length} 个 Agent
                      </Text>
                    </View>
                    <Pressable
                      hitSlop={8}
                      onPress={() => {
                        setRenaming(pool);
                        setRenameValue(pool.name);
                      }}
                      style={styles.iconBtn}
                    >
                      <Ionicons name="pencil-outline" size={15} color={palette.muted} />
                    </Pressable>
                    <Pressable hitSlop={8} onPress={() => deletePool(pool)} style={styles.iconBtn}>
                      <Ionicons name="trash-outline" size={15} color={palette.danger} />
                    </Pressable>
                  </View>

                  <View style={styles.agentRow}>
                    {pool.agents.map((agentId) => (
                      <View
                        key={agentId}
                        style={[
                          styles.agentTag,
                          { backgroundColor: palette.violetSoft, borderColor: palette.border },
                        ]}
                      >
                        <AgentBadge id={agentId} size={13} />
                        <Text style={{ color: palette.violet, fontSize: 10.5, fontWeight: '600' }}>
                          {agents.find((agent) => agent.id === agentId)?.name || agentId}
                        </Text>
                      </View>
                    ))}
                    <Pressable onPress={() => setAssignPool(pool)} style={styles.addAgent}>
                      <Ionicons name="add" size={13} color={palette.muted} />
                      <Text style={{ color: palette.muted, fontSize: 10.5, fontWeight: '600' }}>
                        分配 Agent
                      </Text>
                    </Pressable>
                  </View>

                  <Divider />

                  <View style={{ gap: 7 }}>
                    {pool.files.length === 0 ? (
                      <Text style={{ color: palette.faint, fontSize: 11 }}>池里还没有文件</Text>
                    ) : (
                      pool.files.map((file) => (
                        <Pressable
                          key={file.path}
                          onPress={() => openFile(pool, file)}
                          style={({ pressed }) => [styles.fileRow, pressed && { opacity: 0.7 }]}
                        >
                          <Ionicons
                            name={
                              file.kind === 'attachment'
                                ? 'attach-outline'
                                : file.name.startsWith('agent-')
                                  ? 'person-outline'
                                  : 'book-outline'
                            }
                            size={15}
                            color={palette.muted}
                          />
                          <Text
                            style={[styles.fileName, { color: palette.text }]}
                            numberOfLines={1}
                          >
                            {file.name}
                          </Text>
                          <Chip
                            label={
                              file.kind === 'attachment'
                                ? '附件'
                                : file.name.startsWith('agent-')
                                  ? '记忆'
                                  : '人设'
                            }
                            tone={file.name.startsWith('agent-') ? 'warn' : 'muted'}
                          />
                        </Pressable>
                      ))
                    )}
                    <Pressable
                      onPress={() => setNewFile({ pool, name: '', content: '' })}
                      style={styles.addAgent}
                    >
                      <Ionicons name="add" size={13} color={palette.muted} />
                      <Text style={{ color: palette.muted, fontSize: 10.5, fontWeight: '600' }}>
                        新建记忆文件
                      </Text>
                    </Pressable>
                  </View>
                </Card>
              ))}
            </View>
          )}

          <View style={{ height: 40 }} />
        </View>
      </Screen>

      <Sheet
        visible={Boolean(newFile)}
        onClose={() => setNewFile(null)}
        title={`新建记忆 · ${newFile?.pool.name || ''}`}
      >
        <Text style={{ color: palette.muted, fontSize: 11.5, lineHeight: 17 }}>
          写进人设池后，分配过的 Agent 下一次会话就会读到。
        </Text>
        <TextInput
          value={newFile?.name ?? ''}
          onChangeText={(value) =>
            setNewFile((current) => (current ? { ...current, name: value } : current))
          }
          autoCapitalize="none"
          autoCorrect={false}
          placeholder="文件名，例如 memory.md"
          placeholderTextColor={palette.faint}
          style={{
            marginTop: 10,
            borderRadius: radius.md,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: palette.border,
            backgroundColor: palette.surface2,
            color: palette.text,
            paddingHorizontal: 12,
            paddingVertical: 10,
            fontSize: 13,
          }}
        />
        <TextInput
          value={newFile?.content ?? ''}
          onChangeText={(value) =>
            setNewFile((current) => (current ? { ...current, content: value } : current))
          }
          multiline
          textAlignVertical="top"
          placeholder="写点什么…"
          placeholderTextColor={palette.faint}
          style={{
            marginTop: 10,
            marginBottom: 12,
            minHeight: 170,
            borderRadius: radius.md,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: palette.border,
            backgroundColor: palette.surface2,
            color: palette.text,
            paddingHorizontal: 12,
            paddingVertical: 10,
            fontSize: 13,
            lineHeight: 19,
          }}
        />
        <Btn
          title="保存"
          onPress={() => void saveNewFile()}
          disabled={!newFile?.name.trim() || saving}
        />
      </Sheet>

      <Sheet
        visible={Boolean(assignPool)}
        onClose={() => setAssignPool(null)}
        title={`分配 Agent · ${assignPool?.name || ''}`}
      >
        <ScrollView style={{ maxHeight: 440 }} contentContainerStyle={{ paddingBottom: 12 }}>
          {installed.length === 0 ? (
            <EmptyState title="没有检测到已安装的 Agent" />
          ) : (
            installed.map((agent, index) => {
              const currentPool = poolNameOf(agent.id);
              const inThisPool = currentPool === assignPool?.name;
              return (
                <Pressable
                  key={agent.id}
                  onPress={() => assignAgent(agent.id)}
                  style={[
                    styles.agentOption,
                    index > 0 && {
                      borderTopWidth: StyleSheet.hairlineWidth,
                      borderTopColor: palette.border,
                    },
                  ]}
                >
                  <View style={{ flex: 1, gap: 2 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
                      <AgentBadge id={agent.id} name={agent.name} size={18} />
                      <Text style={[styles.agentName, { color: palette.text }]}>{agent.name}</Text>
                    </View>
                    <Text style={{ color: palette.faint, fontSize: 10.5 }}>
                      {currentPool ? `当前：${currentPool}` : '未分配'}
                    </Text>
                  </View>
                  <Ionicons
                    name={inThisPool ? 'checkmark-circle' : 'ellipse-outline'}
                    size={20}
                    color={inThisPool ? palette.ok : palette.faint}
                  />
                </Pressable>
              );
            })
          )}
        </ScrollView>
      </Sheet>

      <Sheet
        visible={Boolean(editing)}
        onClose={() => setEditing(null)}
        title={editing?.file.name || '编辑'}
      >
        <TextInput
          value={editing?.content || ''}
          onChangeText={(value) =>
            setEditing((current) => (current ? { ...current, content: value } : current))
          }
          multiline
          style={[
            styles.editor,
            {
              backgroundColor: palette.surface2,
              borderColor: palette.border,
              color: palette.text,
            },
          ]}
        />
        <View style={{ flexDirection: 'row', gap: 8, marginTop: 12 }}>
          <Btn title={saving ? '保存中…' : '保存'} onPress={saveFile} disabled={saving} style={{ flex: 1 }} />
          <Btn title="删除" variant="danger" onPress={deleteFile} disabled={saving} />
        </View>
      </Sheet>

      <Sheet visible={newPoolOpen} onClose={() => setNewPoolOpen(false)} title="新建人设池">
        <TextInput
          value={newPoolName}
          onChangeText={setNewPoolName}
          placeholder="例如：代码审查专家"
          placeholderTextColor={palette.faint}
          style={[
            styles.smallInput,
            {
              backgroundColor: palette.surface2,
              borderColor: palette.border,
              color: palette.text,
            },
          ]}
        />
        <Btn title="创建" onPress={createPool} disabled={!newPoolName.trim()} style={{ marginTop: 12 }} />
      </Sheet>

      <Sheet visible={Boolean(renaming)} onClose={() => setRenaming(null)} title="重命名人设池">
        <TextInput
          value={renameValue}
          onChangeText={setRenameValue}
          placeholder="人设池名称"
          placeholderTextColor={palette.faint}
          style={[
            styles.smallInput,
            {
              backgroundColor: palette.surface2,
              borderColor: palette.border,
              color: palette.text,
            },
          ]}
        />
        <Btn title="保存" onPress={renamePool} disabled={!renameValue.trim()} style={{ marginTop: 12 }} />
      </Sheet>
    </>
  );
}

const styles = StyleSheet.create({
  headRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  title: { fontSize: 24, fontWeight: '800', letterSpacing: -0.6 },
  hint: { fontSize: 11.5, lineHeight: 17, marginTop: 5 },
  poolHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  poolName: { fontSize: 15.5, fontWeight: '700' },
  poolMeta: { fontSize: 10.5 },
  iconBtn: { width: 30, height: 30, alignItems: 'center', justifyContent: 'center' },
  agentRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' },
  agentTag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
  },
  addAgent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderStyle: 'dashed',
  },
  fileRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4 },
  fileName: { flex: 1, fontSize: 12 },
  agentOption: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 13 },
  agentName: { fontSize: 13.5, fontWeight: '600' },
  editor: {
    minHeight: 320,
    maxHeight: 460,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 12,
    fontSize: 12.5,
    lineHeight: 19,
    textAlignVertical: 'top',
  },
  smallInput: {
    minHeight: 46,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    fontSize: 14,
  },
});
