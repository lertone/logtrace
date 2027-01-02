import { Ionicons } from '@expo/vector-icons';
import { useEffect, useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { Text } from '../components/Text';
import {
  AgentBadge,
  Btn,
  Card,
  EmptyState,
  Loading,
  Screen,
  Sheet,
  useToast,
} from '../components/ui';
import { AttachmentPicker, type PickedAttachment } from '../components/AttachmentPicker';
import {
  useActions,
  useApi,
  useAppSelector,
  usePalette,
  useSkills,
} from '../lib/store';
import { radius } from '../lib/theme';
import type { AgentRef, SkillFile, SkillView } from '../lib/types';
import {
  readPersonaCache,
  readPersonaCacheSync,
  readSkillCache,
  readSkillCacheSync,
  writePersonaCache,
  writeSkillCache,
} from '../lib/content-cache';

interface Draft {
  original: SkillView | null;
  name: string;
  description: string;
  triggers: string;
  content: string;
}

const EMPTY: Draft = { original: null, name: '', description: '', triggers: '', content: '' };

export default function SkillsScreen() {
  const palette = usePalette();
  const api = useApi();
  const online = useAppSelector((state) => state.sync.online);
  const skillsSnapshot = useSkills();
  const { queueAction } = useActions();
  const { show } = useToast();
  const [skills, setSkills] = useState<SkillView[]>(() => readSkillCacheSync() ?? []);
  const [agents, setAgents] = useState<AgentRef[]>(
    () => readPersonaCacheSync()?.agents ?? [],
  );
  const [loading, setLoading] = useState(() => readSkillCacheSync() === null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [draftFiles, setDraftFiles] = useState<SkillFile[]>([]);
  const [pendingFiles, setPendingFiles] = useState<PickedAttachment[]>([]);
  const [saving, setSaving] = useState(false);
  const [assignSkill, setAssignSkill] = useState<SkillView | null>(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      if (!api) return;
      // 先展示本地缓存，断网时也能查看和编辑。
      const [cachedSkills, cachedPersonas] = await Promise.all([
        readSkillCache(),
        readPersonaCache(),
      ]);
      if (alive && cachedSkills) {
        setSkills(cachedSkills);
        setLoading(false);
      }
      if (alive && cachedPersonas) setAgents(cachedPersonas.agents);
      try {
        // 技能单独先拉：人设/Agent 列表偶尔失败不能连带把技能也卡成空列表。
        const skillData = await api.skills();
        if (!alive) return;
        setSkills(skillData.skills);
        void writeSkillCache(skillData.skills);
        setLoading(false);
        try {
          const personaData = await api.personas();
          if (!alive) return;
          setAgents(personaData.agents);
          void writePersonaCache(personaData);
        } catch {
          // Agent 列表读不到不影响查看技能，分配时沿用缓存里的 Agent。
        }
      } catch (e) {
        if (cachedSkills && alive) {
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

  // 快照里带着技能库时跟着刷新（新版桌面端把技能库拆出快照，这里为空时走 api.skills）。
  useEffect(() => {
    if (skillsSnapshot.length === 0) return;
    setSkills(skillsSnapshot);
    void writeSkillCache(skillsSnapshot);
    setLoading(false);
  }, [skillsSnapshot]);

  const reload = () => setRefreshKey((value) => value + 1);

  const openEdit = (skill: SkillView) => {
    setDraft({
      original: skill,
      name: skill.name,
      description: skill.description,
      triggers: skill.triggers,
      content: skill.content,
    });
    setDraftFiles(skill.files ?? []);
    setPendingFiles([]);
  };

  const openNew = () => {
    setDraft(EMPTY);
    setDraftFiles([]);
    setPendingFiles([]);
  };

  const closeDraft = () => {
    setDraft(null);
    setDraftFiles([]);
    setPendingFiles([]);
  };

  const removeExistingFile = async (name: string) => {
    const skillId = draft?.original?.id;
    if (!skillId || !api) return;
    if (!online) {
      show('离线时不能删除技能附件，联网后再试', 'error');
      return;
    }
    try {
      const next = await api.removeSkillFile(skillId, name);
      setDraftFiles(next.files ?? []);
      setSkills((prev) => prev.map((item) => (item.id === next.id ? next : item)));
      setDraft((current) => (current ? { ...current, original: next } : current));
      show(`已移除附件 ${name}`, 'ok');
    } catch (e) {
      show(e instanceof Error ? e.message : String(e), 'error');
    }
  };

  const save = async () => {
    if (!api || !draft || !draft.name.trim()) return;
    if (!online && pendingFiles.length > 0) {
      show('离线时不能上传附件，请联网后再保存', 'error');
      return;
    }
    setSaving(true);
    const original = draft.original;
    const payload = {
      id: original?.id || '',
      name: draft.name.trim(),
      description: draft.description,
      triggers: draft.triggers,
      content: draft.content,
      agents: original?.agents || [],
      path: original?.path || '',
      updatedAt: original?.updatedAt || '',
    };
    try {
      let saved = await api.saveSkill(payload);
      let attached = 0;
      const failed: PickedAttachment[] = [];
      for (const file of pendingFiles) {
        try {
          saved = await api.attachSkillFile(saved.id, file.path);
          attached += 1;
        } catch {
          failed.push(file);
        }
      }
      if (failed.length > 0) {
        setPendingFiles(failed);
        setDraft((current) => (current ? { ...current, original: saved } : current));
        setDraftFiles(saved.files ?? []);
        show(`技能已保存，但 ${failed.length} 个附件添加失败，请重试`, 'error');
        reload();
        return;
      }
      show(
        attached > 0
          ? `技能已${original ? '保存' : '创建'}，并添加 ${attached} 个附件`
          : original
            ? '技能已保存'
            : '技能已创建',
        'ok',
      );
      closeDraft();
      reload();
    } catch {
      if (online) {
        show('保存失败，请稍后重试', 'error');
        return;
      }
      // 离线：已有技能直接入队；新建技能先给临时 id，联网回放时由服务端创建。
      queueAction({ kind: 'skill_save', skill: original ? payload : { ...payload, id: '' } });
      setSkills((prev) =>
        original
          ? prev.map((item) => (item.id === original.id ? { ...item, ...payload } : item))
          : [
              ...prev,
              {
                ...payload,
                id: `local-skill-${Date.now()}`,
                updatedAt: new Date().toISOString(),
              },
            ],
      );
      show('已离线保存，联网后同步', 'ok');
      closeDraft();
    } finally {
      setSaving(false);
    }
  };

  const remove = (skill: SkillView) => {
    if (!api) return;
    Alert.alert('删除技能', `确定删除「${skill.name}」？会在电脑端移到备份目录。`, [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: async () => {
          try {
            await api.deleteSkill(skill.id);
            show('已删除', 'ok');
            setDraft(null);
            reload();
          } catch (e) {
            if (!online) {
              queueAction({ kind: 'skill_delete', skillId: skill.id });
              setSkills((prev) => prev.filter((item) => item.id !== skill.id));
              show('已离线删除，联网后同步', 'ok');
              setDraft(null);
              return;
            }
            show(e instanceof Error ? e.message : String(e), 'error');
          }
        },
      },
    ]);
  };

  const toggleAgent = async (skill: SkillView, agent: AgentRef) => {
    if (!api) return;
    const attached = skill.agents.includes(agent.id);
    try {
      await api.assignSkill(skill.id, agent.id, !attached);
      show(attached ? '已取消分配' : `已分配给 ${agent.name}`, 'ok');
      reload();
      setAssignSkill(null);
    } catch {
      if (!online) {
        queueAction({
          kind: 'skill_assign',
          skillId: skill.id,
          agentId: agent.id,
          attached: !attached,
        });
        setSkills((prev) =>
          prev.map((item) =>
            item.id === skill.id
              ? {
                  ...item,
                  agents: attached
                    ? item.agents.filter((id) => id !== agent.id)
                    : [...item.agents, agent.id],
                }
              : item,
          ),
        );
        show('已离线保存，联网后同步', 'ok');
        setAssignSkill(null);
        return;
      }
      show('分配失败，请稍后重试', 'error');
    }
  };

  if (loading) return <Loading label="正在读取技能…" />;

  const installed = agents.filter((agent) => agent.installed);

  return (
    <>
      <Screen>
        <View style={{ paddingTop: 10 }}>
          <View style={styles.headRow}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.hint, { color: palette.muted, marginTop: 0 }]}>
                技能按 Agent 分配；保存后会同步到全局技能目录和契约索引。
              </Text>
            </View>
            <Btn title="新建" icon="add" small variant="ghost" onPress={openNew} />
          </View>

          {skills.length === 0 ? (
            <EmptyState title="还没有技能" hint="在桌面端导入，或点右上角新建。" icon="construct-outline" />
          ) : (
            <View style={{ gap: 10, marginTop: 14 }}>
              {skills.map((skill) => (
                <Card key={skill.id} style={{ gap: 7 }}>
                  <Pressable onPress={() => openEdit(skill)} style={{ gap: 5 }}>
                    <View style={styles.skillHead}>
                      <Text style={[styles.skillName, { color: palette.text }]} numberOfLines={1}>
                        {skill.name}
                      </Text>
                      <Ionicons name="chevron-forward" size={14} color={palette.faint} />
                    </View>
                    <Text style={[styles.desc, { color: palette.muted }]} numberOfLines={2}>
                      {skill.description || '无描述'}
                    </Text>
                    {skill.triggers ? (
                      <Text style={[styles.trigger, { color: palette.faint }]} numberOfLines={2}>
                        触发：{skill.triggers}
                      </Text>
                    ) : null}
                    {skill.files && skill.files.length > 0 ? (
                      <View style={styles.fileRow}>
                        <Ionicons name="folder-open-outline" size={11} color={palette.faint} />
                        <Text
                          style={[styles.trigger, { color: palette.faint, flex: 1 }]}
                          numberOfLines={1}
                        >
                          {skill.files
                            .slice(0, 4)
                            .map((file) => file.name)
                            .join(' · ')}
                          {skill.files.length > 4 ? ` 等 ${skill.files.length} 项附件` : ''}
                        </Text>
                      </View>
                    ) : null}
                  </Pressable>
                  <View style={styles.agentRow}>
                    {skill.agents.length === 0 ? (
                      <Text style={{ color: palette.faint, fontSize: 10.5 }}>未分配 Agent</Text>
                    ) : (
                      skill.agents.map((agentId) => (
                        <View
                          key={agentId}
                          style={[
                            styles.agentTag,
                            { backgroundColor: palette.violetSoft, borderColor: palette.border },
                          ]}
                        >
                          <AgentBadge id={agentId} size={13} />
                          <Text
                            style={{ color: palette.violet, fontSize: 10.5, fontWeight: '600' }}
                          >
                            {agents.find((agent) => agent.id === agentId)?.name || agentId}
                          </Text>
                        </View>
                      ))
                    )}
                    <Pressable onPress={() => setAssignSkill(skill)} style={styles.assign}>
                      <Ionicons name="people-outline" size={12} color={palette.muted} />
                      <Text style={{ color: palette.muted, fontSize: 10.5, fontWeight: '600' }}>
                        分配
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
        visible={Boolean(draft)}
        onClose={closeDraft}
        title={draft?.original ? '编辑技能' : '新建技能'}
      >
        <ScrollView style={{ maxHeight: 520 }} keyboardShouldPersistTaps="handled">
          <View style={{ gap: 11, paddingBottom: 12 }}>
            <TextInput
              value={draft?.name || ''}
              onChangeText={(value) => setDraft((current) => (current ? { ...current, name: value } : current))}
              placeholder="技能名称"
              placeholderTextColor={palette.faint}
              style={[styles.input, { backgroundColor: palette.surface2, borderColor: palette.border, color: palette.text }]}
            />
            <TextInput
              value={draft?.description || ''}
              onChangeText={(value) =>
                setDraft((current) => (current ? { ...current, description: value } : current))
              }
              placeholder="一句话描述"
              placeholderTextColor={palette.faint}
              style={[styles.input, { backgroundColor: palette.surface2, borderColor: palette.border, color: palette.text }]}
            />
            <TextInput
              value={draft?.triggers || ''}
              onChangeText={(value) =>
                setDraft((current) => (current ? { ...current, triggers: value } : current))
              }
              placeholder="触发词，用逗号分隔"
              placeholderTextColor={palette.faint}
              style={[styles.input, { backgroundColor: palette.surface2, borderColor: palette.border, color: palette.text }]}
            />
            <TextInput
              value={draft?.content || ''}
              onChangeText={(value) =>
                setDraft((current) => (current ? { ...current, content: value } : current))
              }
              placeholder="SKILL.md 正文"
              placeholderTextColor={palette.faint}
              multiline
              style={[styles.content, { backgroundColor: palette.surface2, borderColor: palette.border, color: palette.text }]}
            />
            <View
              style={{
                gap: 7,
                padding: 10,
                borderRadius: radius.md,
                borderWidth: StyleSheet.hairlineWidth,
                borderColor: palette.border,
                backgroundColor: palette.surface2,
              }}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Ionicons name="folder-open-outline" size={13} color={palette.muted} />
                <Text style={{ color: palette.text, fontSize: 11.5, fontWeight: '700' }}>
                  技能附件
                </Text>
                <Text style={{ color: palette.faint, fontSize: 10 }}>
                  {draftFiles.length + pendingFiles.length} 项
                </Text>
              </View>
              {draftFiles.map((file) => (
                <View key={`saved-${file.path}`} style={styles.attachRow}>
                  <Ionicons
                    name={file.isDir ? 'folder-outline' : 'document-outline'}
                    size={12}
                    color={palette.muted}
                  />
                  <Text
                    numberOfLines={1}
                    style={{ color: palette.text, fontSize: 11, flex: 1 }}
                  >
                    {file.name}
                  </Text>
                  <Pressable
                    hitSlop={6}
                    onPress={() => void removeExistingFile(file.name)}
                    style={styles.attachRemove}
                  >
                    <Ionicons name="close" size={12} color={palette.faint} />
                  </Pressable>
                </View>
              ))}
              {pendingFiles.map((file) => (
                <View key={`pending-${file.path}`} style={styles.attachRow}>
                  <Ionicons name="cloud-upload-outline" size={12} color={palette.accent} />
                  <Text
                    numberOfLines={1}
                    style={{ color: palette.text, fontSize: 11, flex: 1 }}
                  >
                    {file.name}
                  </Text>
                  <Pressable
                    hitSlop={6}
                    onPress={() =>
                      setPendingFiles((prev) => prev.filter((item) => item.path !== file.path))
                    }
                    style={styles.attachRemove}
                  >
                    <Ionicons name="close" size={12} color={palette.faint} />
                  </Pressable>
                </View>
              ))}
              <AttachmentPicker
                value={pendingFiles}
                onChange={setPendingFiles}
                max={20}
                label="添加文件"
              />
              <Text style={{ color: palette.faint, fontSize: 10, lineHeight: 15 }}>
                手机选中的文件会先传到电脑，保存技能后自动复制进技能目录，并同步给已分配的 Agent。
              </Text>
            </View>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <Btn
                title={saving ? '保存中…' : '保存'}
                onPress={save}
                disabled={saving || !draft?.name.trim()}
                style={{ flex: 1 }}
              />
              {draft?.original ? (
                <Btn title="删除" variant="danger" onPress={() => remove(draft.original!)} />
              ) : null}
            </View>
          </View>
        </ScrollView>
      </Sheet>

      <Sheet
        visible={Boolean(assignSkill)}
        onClose={() => setAssignSkill(null)}
        title={`分配技能 · ${assignSkill?.name || ''}`}
      >
        <ScrollView style={{ maxHeight: 440 }} contentContainerStyle={{ paddingBottom: 12 }}>
          {installed.length === 0 ? (
            <EmptyState title="没有检测到已安装的 Agent" />
          ) : (
            installed.map((agent, index) => {
              const attached = Boolean(assignSkill?.agents.includes(agent.id));
              return (
                <Pressable
                  key={agent.id}
                  onPress={() => assignSkill && toggleAgent(assignSkill, agent)}
                  style={[
                    styles.agentOption,
                    index > 0 && {
                      borderTopWidth: StyleSheet.hairlineWidth,
                      borderTopColor: palette.border,
                    },
                  ]}
                >
                  <View style={{ flex: 1 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
                      <AgentBadge id={agent.id} name={agent.name} size={18} />
                      <Text style={[styles.agentName, { color: palette.text }]}>{agent.name}</Text>
                    </View>
                  </View>
                  <Ionicons
                    name={attached ? 'checkmark-circle' : 'ellipse-outline'}
                    size={20}
                    color={attached ? palette.ok : palette.faint}
                  />
                </Pressable>
              );
            })
          )}
        </ScrollView>
      </Sheet>
    </>
  );
}

const styles = StyleSheet.create({
  headRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  title: { fontSize: 24, fontWeight: '800', letterSpacing: -0.6 },
  hint: { fontSize: 11.5, lineHeight: 17, marginTop: 5 },
  skillHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  skillName: { flex: 1, fontSize: 14.5, fontWeight: '700' },
  desc: { fontSize: 11.5, lineHeight: 17 },
  trigger: { fontSize: 10.5, lineHeight: 15 },
  fileRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  attachRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 24,
    paddingHorizontal: 8,
    borderRadius: 6,
    backgroundColor: 'rgba(120,120,120,0.08)',
  },
  attachRemove: {
    width: 20,
    height: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  agentRow: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  agentTag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
  },
  assign: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderStyle: 'dashed',
  },
  input: {
    minHeight: 44,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    fontSize: 13.5,
  },
  content: {
    minHeight: 200,
    maxHeight: 320,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 12,
    fontSize: 12.5,
    lineHeight: 19,
    textAlignVertical: 'top',
  },
  agentOption: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 13 },
  agentName: { fontSize: 13.5, fontWeight: '600' },
});
