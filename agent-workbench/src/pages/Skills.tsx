import { useEffect, useState } from "react";
import {
  Check,
  Fish,
  FolderOpen,
  Paperclip,
  Plus,
  RefreshCw,
  Save,
  Sparkles,
  Trash2,
} from "lucide-react";
import { open } from "@tauri-apps/plugin-dialog";
import { api, errText } from "../lib/api";
import type { SkillFile, SkillView, Snapshot } from "../lib/types";
import { AgentIcon } from "../components/AgentIcon";
import { useDialog } from "../components/Dialog";
import { appendAttachmentRefs, useAttachmentIntake } from "../components/Attachments";

const SKILL_TEMPLATE = `# 技能名

## 何时使用
- 

## 步骤
1. 

## 完成标准
- 
`;

export function SkillsLibrary({
  snapshot,
  notify,
  onRefresh,
  onStats,
}: {
  snapshot: Snapshot;
  notify: (kind: "ok" | "error" | "info", message: string) => void;
  onRefresh: () => Promise<void>;
  onStats?: (stats: { skills: number; assignments: number }) => void;
}) {
  const [skills, setSkills] = useState<SkillView[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [draft, setDraft] = useState<SkillView | null>(null);
  const [pendingFiles, setPendingFiles] = useState<SkillFile[]>([]);
  const [busy, setBusy] = useState(false);
  const dialog = useDialog();
  const intake = useAttachmentIntake(
    (items) =>
      setDraft((prev) =>
        prev ? { ...prev, content: appendAttachmentRefs(prev.content, items) } : prev,
      ),
    notify,
    "skill-editor",
  );

  const load = async (prefer?: string) => {
    try {
      const list = await api.listSkills();
      setSkills(list);
      const next =
        list.find((s) => s.id === (prefer ?? selectedId)) ?? list[0] ?? null;
      setSelectedId(next?.id ?? "");
      setDraft(next ? { ...next } : null);
      setPendingFiles([]);
    } catch (e) {
      notify("error", errText(e));
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    onStats?.({
      skills: skills.length,
      assignments: skills.reduce((n, skill) => n + skill.agents.length, 0),
    });
  }, [skills, onStats]);

  const create = () => {
    setSelectedId("");
    setPendingFiles([]);
    setDraft({
      id: "",
      name: "新技能",
      description: "",
      triggers: "",
      agents: [],
      content: SKILL_TEMPLATE,
      path: "",
      updatedAt: "",
      files: [],
    });
  };

  /// 在文件管理器中打开技能目录（SKILL.md 与附件都在这里）。
  const openLocation = () => {
    if (!draft?.path) return;
    const dir = draft.path.replace(/[\\/][^\\/]+$/, "");
    void api.openPath(dir).catch((e) => notify("error", errText(e)));
  };

  const attachFiles = async () => {
    if (!draft) return;
    try {
      const picked = await open({
        multiple: true,
        title: "选择技能附件",
      });
      const list = Array.isArray(picked) ? picked : typeof picked === "string" ? [picked] : [];
      if (list.length === 0) return;
      // 新建技能还没目录：先挂到待保存列表，点「保存」时自动复制进技能目录。
      if (!draft.id) {
        setPendingFiles((prev) => {
          const next = [...prev];
          for (const path of list) {
            const name = path.split(/[\\/]/).pop() || path;
            if (name.toLowerCase() === "skill.md") continue;
            if (!next.some((item) => item.path === path || item.name === name)) {
              next.push({ name, size: 0, path, isDir: false });
            }
          }
          return next;
        });
        notify("ok", `已选择 ${list.length} 个附件，保存技能后会自动复制到技能目录`);
        return;
      }
      let next = draft;
      for (const path of list) {
        next = await api.attachSkillFile(draft.id, path);
      }
      setDraft({ ...next });
      setSkills((items) => items.map((s) => (s.id === next.id ? next : s)));
      notify("ok", `已添加 ${list.length} 个附件`);
      await onRefresh();
    } catch (e) {
      notify("error", errText(e));
    }
  };

  const attachFolder = async () => {
    if (!draft) return;
    try {
      const picked = await open({
        directory: true,
        multiple: false,
        title: "选择技能附件文件夹",
      });
      const path = Array.isArray(picked) ? picked[0] : typeof picked === "string" ? picked : null;
      if (!path) return;
      const name = path.split(/[\\/]/).filter(Boolean).pop() || path;
      if (!draft.id) {
        setPendingFiles((prev) =>
          prev.some((item) => item.path === path || item.name === name)
            ? prev
            : [...prev, { name, size: 0, path, isDir: true }],
        );
        notify("ok", `已选择文件夹「${name}」，保存技能后会自动复制到技能目录`);
        return;
      }
      setBusy(true);
      const next = await api.attachSkillFile(draft.id, path);
      setDraft({ ...next });
      setSkills((items) => items.map((s) => (s.id === next.id ? next : s)));
      notify("ok", `已添加文件夹「${name}」`);
      await onRefresh();
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setBusy(false);
    }
  };

  const removeFile = async (name: string) => {
    if (!draft?.id) return;
    const ok = await dialog.confirm({
      title: "删除技能附件",
      message: `删除附件「${name}」？文件会移动到 backups，不会永久删除。`,
      confirmText: "删除",
      danger: true,
    });
    if (!ok) return;
    try {
      const next = await api.removeSkillFile(draft.id, name);
      setDraft({ ...next });
      setSkills((items) => items.map((s) => (s.id === next.id ? next : s)));
      notify("ok", "附件已删除");
    } catch (e) {
      notify("error", errText(e));
    }
  };

  const save = async () => {
    if (!draft) return;
    if (!draft.name.trim()) {
      notify("info", "技能名称不能为空");
      return;
    }
    setBusy(true);
    try {
      let saved = await api.saveSkill(draft);
      const queued = pendingFiles;
      let attached = 0;
      for (const file of queued) {
        try {
          saved = await api.attachSkillFile(saved.id, file.path);
          attached += 1;
          setPendingFiles((prev) => prev.filter((item) => item.path !== file.path));
        } catch (error) {
          notify("error", `技能已保存，但附件「${file.name}」添加失败：${errText(error)}`);
          break;
        }
      }
      notify(
        "ok",
        attached > 0
          ? `已保存技能「${saved.name}」，并添加 ${attached} 个附件`
          : `已保存技能「${saved.name}」`,
      );
      await load(saved.id);
      await onRefresh();
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!draft?.id) return;
    const ok = await dialog.confirm({
      title: "删除技能",
      message: `删除「${draft.name}」？目录会移动到 backups，不会永久删除。`,
      confirmText: "删除",
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteSkill(draft.id);
      notify("ok", "技能已删除");
      await load();
      await onRefresh();
    } catch (e) {
      notify("error", errText(e));
    }
  };

  const toggleAgent = async (agentId: string) => {
    if (!draft?.id) {
      notify("info", "先保存技能，再分配给 Agent");
      return;
    }
    const attached = !draft.agents.includes(agentId);
    try {
      const saved = await api.assignSkillAgent(draft.id, agentId, attached);
      setDraft({ ...saved });
      setSkills((list) => list.map((s) => (s.id === saved.id ? saved : s)));
      await onRefresh();
    } catch (e) {
      notify("error", errText(e));
    }
  };

  const installed = snapshot.agents.filter((a) => a.installed && a.id !== "__universal__");
  const savedSkill = draft?.id ? skills.find((skill) => skill.id === draft.id) : undefined;
  const dirty =
    !!draft &&
    (!savedSkill ||
      draft.name !== savedSkill.name ||
      draft.description !== savedSkill.description ||
      draft.triggers !== savedSkill.triggers ||
      draft.content !== savedSkill.content ||
      draft.agents.join("|") !== savedSkill.agents.join("|"));

  return (
    <div className="skills-page">
      <div className="toolbar">
        <div className="toolbar-left">
          <span className="hint">技能是 SKILL.md 指令包；分配给 Agent 后进入常驻技能索引，正文按需读取</span>
        </div>
        <div className="toolbar-right">
          <button className="btn primary" onClick={() => load()} title="刷新">
            <RefreshCw size={12} /> 刷新
          </button>
        </div>
      </div>

      <div className="skill-layout">
        <div className="panel skill-list">
          <div className="panel-head">
            <div className="panel-title">
              <Sparkles size={14} /> 技能库
            </div>
            <button className="skill-add" onClick={create} title="新建技能">
              <Plus size={15} />
            </button>
          </div>
          <div className="panel-body">
            <div className="persona-section-label">
              <span>技能</span>
              <span className="count">{skills.length}</span>
            </div>
            {skills.map((skill) => (
              <button
                key={skill.id}
                className={`persona-item${selectedId === skill.id ? " active" : ""}`}
                onClick={() => {
                  setSelectedId(skill.id);
                  setDraft({ ...skill });
                  setPendingFiles([]);
                }}
                title={
                  skill.agents.length > 0
                    ? `使用中的 Agent：${skill.agents
                        .map((id) => snapshot.agents.find((a) => a.id === id)?.name ?? id)
                        .join("、")}`
                    : "尚未分配给任何 Agent"
                }
              >
                <Fish size={14} />
                <div>
                  <strong>{skill.name}</strong>
                  <span className="skill-desc">
                    {skill.agents.length} 个 Agent · {skill.description || "无描述"}
                  </span>
                  <span className="skill-usage-agents">
                    {skill.agents.length === 0 ? (
                      <span className="skill-usage-more">未分配给 Agent</span>
                    ) : (
                      <>
                        {skill.agents.slice(0, 6).map((agentId) => {
                          const agent = snapshot.agents.find((a) => a.id === agentId);
                          return (
                            <span key={agentId} title={agent?.name ?? agentId}>
                              <AgentIcon
                                id={agentId}
                                name={agent?.name ?? agentId}
                                size={15}
                              />
                            </span>
                          );
                        })}
                        {skill.agents.length > 6 && (
                          <span className="skill-usage-more">
                            +{skill.agents.length - 6}
                          </span>
                        )}
                      </>
                    )}
                  </span>
                </div>
                {selectedId === skill.id && (
                  <Check size={14} className="skill-selected-mark" />
                )}
              </button>
            ))}
          </div>
        </div>

        <div className="panel skill-editor">
          <div className="panel-head">
            <div className="panel-title">
              {draft?.id ? `编辑技能 · ${draft.name}` : "新建技能"}
              {dirty && <span className="chip warn">未保存</span>}
            </div>
            <div className="row">
              {draft?.id && (
                <button
                  className="btn ghost sm"
                  onClick={openLocation}
                  title="在文件管理器中打开技能目录（SKILL.md 与附件）"
                >
                  <FolderOpen size={12} /> 打开位置
                </button>
              )}
              {draft?.id && (
                <button className="btn ghost sm" onClick={remove}>
                  <Trash2 size={12} /> 删除
                </button>
              )}
              <button
                className="btn primary sm"
                onClick={save}
                disabled={busy || !draft || !dirty}
                title={!dirty ? "没有未保存的修改" : undefined}
              >
                <Save size={12} /> {busy ? "保存中…" : "保存"}
              </button>
            </div>
          </div>
          <div className="panel-body skill-form">
            {draft ? (
              <>
                <div className="skill-fields">
                  <div className="field">
                    <label>名称</label>
                    <input
                      className="input"
                      value={draft.name}
                      onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                    />
                  </div>
                  <div className="field">
                    <label>何时使用</label>
                    <input
                      className="input"
                      placeholder="例如：需要写发布说明、做代码审查时"
                      value={draft.triggers}
                      onChange={(e) => setDraft({ ...draft, triggers: e.target.value })}
                    />
                  </div>
                </div>
                <div className="field">
                  <label>一句话描述</label>
                  <input
                    className="input"
                    placeholder="给 Agent 看的技能索引说明"
                    value={draft.description}
                    onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                  />
                </div>
                <div className="field">
                  <label>分配给 Agent</label>
                  <div className="skill-agent-row">
                    {installed.map((agent) => {
                      const active = draft.agents.includes(agent.id);
                      return (
                        <button
                          key={agent.id}
                          className={`skill-agent-chip${active ? " active" : ""}`}
                          onClick={() => toggleAgent(agent.id)}
                          aria-pressed={active}
                          title={draft.id ? (active ? "取消分配" : "分配给该 Agent") : "先保存技能"}
                        >
                          <AgentIcon id={agent.id} name={agent.name} size={16} />
                          {agent.name}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <div className="field">
                  <label>附件（模板 / 示例 / 脚本）</label>
                  <div className="skill-files">
                    {(draft.files ?? []).length === 0 && pendingFiles.length === 0 && (
                      <span className="muted small">
                        还没有附件。新建技能时也可以先选附件，保存后自动复制到技能目录；Agent 按索引里的路径读取。
                      </span>
                    )}
                    {(draft.files ?? []).map((file) => (
                      <div className="skill-file" key={file.path || file.name}>
                        <button
                          className="skill-file-open"
                          onClick={() =>
                            (file.isDir ? api.openPath(file.path) : api.openFile(file.path)).catch(
                              (e) => notify("error", errText(e)),
                            )
                          }
                          title={file.path}
                        >
                          {file.isDir ? <FolderOpen size={12} /> : <Paperclip size={12} />}
                          <strong>{file.name}</strong>
                          <span>
                            {file.isDir ? "文件夹 · " : ""}
                            {file.size >= 1024 * 1024
                              ? `${(file.size / 1048576).toFixed(1)} MB`
                              : `${Math.max(1, Math.round(file.size / 1024))} KB`}
                          </span>
                        </button>
                        <button
                          className="icon-btn"
                          onClick={() => removeFile(file.name)}
                          title="删除附件"
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    ))}
                    {pendingFiles.map((file) => (
                      <div className="skill-file" key={file.path}>
                        <button
                          className="skill-file-open"
                          onClick={() =>
                            (file.isDir ? api.openPath(file.path) : api.openFile(file.path)).catch(
                              (e) => notify("error", errText(e)),
                            )
                          }
                          title={file.path}
                        >
                          {file.isDir ? <FolderOpen size={12} /> : <Paperclip size={12} />}
                          <strong>{file.name}</strong>
                          <span>{file.isDir ? "文件夹 · 待保存" : "待保存"}</span>
                        </button>
                        <button
                          className="icon-btn"
                          onClick={() => {
                            setPendingFiles((prev) => prev.filter((item) => item.path !== file.path));
                            notify("info", `已移除待保存附件：${file.name}`);
                          }}
                          title="移除附件"
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    ))}
                    <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                      <button className="btn ghost sm" onClick={attachFiles} disabled={!draft || busy}>
                        <Paperclip size={12} /> 添加文件
                      </button>
                      <button className="btn ghost sm" onClick={attachFolder} disabled={!draft || busy}>
                        <FolderOpen size={12} /> 添加文件夹
                      </button>
                    </div>
                  </div>
                </div>
                <div className="field skill-content-field">
                  <label>SKILL.md 内容</label>
                  <textarea
                    className="textarea persona-textarea skill-textarea"
                    {...intake.zoneProps}
                    value={draft.content}
                    onChange={(e) => setDraft({ ...draft, content: e.target.value })}
                    onPaste={intake.onPaste}
                    onDragOver={intake.onDragOver}
                    onDragLeave={intake.onDragLeave}
                    onDrop={intake.onDrop}
                    placeholder="SKILL.md 内容…（可粘贴或拖入图片、md 等附件）"
                  />
                </div>
                <div className="persona-editor-foot">
                  <span>{draft.content.length} 字符</span>
                  <span>{dirty ? "修改尚未保存" : "已保存"}</span>
                </div>
                {draft.path && (
                  <div className="hint mono" style={{ marginTop: 8 }}>
                    {draft.path}
                  </div>
                )}
              </>
            ) : (
              <div className="muted small">选择左侧技能，或新建一条。</div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
