import { useEffect, useMemo, useState } from "react";
import {
  BookOpen,
  Check,
  ChevronRight,
  CloudUpload,
  Eye,
  FileCode2,
  FolderOpen,
  FolderPlus,
  FolderSearch,
  GitBranch,
  KeyRound,
  MessageSquare,
  Minus,
  MonitorUp,
  ScanSearch,
  ShieldCheck,
  ShieldOff,
  ShieldX,
  Trash2,
} from "lucide-react";
import type {
  DetectedAgent,
  InjectionRecord,
  ProjectView,
  ScanReport,
  Snapshot,
} from "../lib/types";
import { api, errText } from "../lib/api";
import { useDialog } from "../components/Dialog";
import { Modal } from "../components/Modal";
import { AgentIcon } from "../components/AgentIcon";
import { fmtTokens, shortPath, timeAgo } from "../lib/format";

const UNIVERSAL = "__universal__";

function actionTone(action: string): string {
  switch (action) {
    case "created":
      return "ok";
    case "appended":
      return "accent";
    case "updated":
      return "info";
    case "removed":
      return "danger";
    default:
      return "muted";
  }
}

function actionLabel(action: string): string {
  switch (action) {
    case "created":
      return "新建";
    case "appended":
      return "追加";
    case "updated":
      return "更新";
    case "removed":
      return "移除";
    default:
      return "跳过";
  }
}

function BriefModal({
  project,
  onClose,
  notify,
}: {
  project: ProjectView;
  onClose: () => void;
  notify: (kind: "ok" | "error" | "info", message: string) => void;
}) {
  const [text, setText] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api
      .getBrief(project.id)
      .then(setText)
      .catch((e) => notify("error", errText(e)))
      .finally(() => setLoading(false));
  }, [project.id]);

  const save = async () => {
    setSaving(true);
    try {
      const file = await api.saveBrief(project.id, text);
      notify("ok", `项目指令已保存：${shortPath(file, 52)}`);
      onClose();
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title={`给 Agent 的项目指令 · ${project.name}`}
      subtitle="保存到 ~/.agent-ledger/inbox/，注入的契约会在会话开始时要求 Agent 读取"
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>
            取消
          </button>
          <button className="btn primary" onClick={save} disabled={saving || loading}>
            {saving ? "保存中…" : "保存指令"}
          </button>
        </>
      }
    >
      <p className="muted small" style={{ lineHeight: 1.7, marginBottom: 12 }}>
        这里写“交代给 Agent 的事情”：目标、约束、不要做什么、当前优先事项。它不会自动执行，
        而是作为项目级 Inbox，由 Agent 在下次会话开始时读取。
      </p>
      <textarea
        className="textarea"
        style={{ minHeight: 220 }}
        placeholder={`例如：\n- 优先修复 H5 端横屏图标挤压\n- 不要改动服务器配置\n- 完成后写 commit_proposal，不要自行 push`}
        value={loading ? "读取中…" : text}
        onChange={(e) => setText(e.target.value)}
        disabled={loading}
      />
    </Modal>
  );
}

function ContractModal({
  projectName,
  onClose,
}: {
  projectName: string;
  onClose: () => void;
}) {
  const [text, setText] = useState("");
  useEffect(() => {
    api.contractTemplate(projectName).then(setText).catch(() => setText("读取契约模板失败"));
  }, [projectName]);
  return (
    <Modal
      wide
      title="全局记账契约（注入到项目根目录的内容）"
      subtitle={`项目：${projectName} · 这是写入 CLAUDE.md / AGENTS.md 等的实际文本`}
      onClose={onClose}
      footer={
        <button className="btn primary" onClick={onClose}>
          知道了
        </button>
      }
    >
      <pre className="contract-preview">{text || "加载中…"}</pre>
    </Modal>
  );
}

function InjectModal({
  project,
  agents,
  onClose,
  onDone,
  notify,
}: {
  project: ProjectView;
  agents: DetectedAgent[];
  onClose: () => void;
  onDone: () => Promise<void>;
  notify: (kind: "ok" | "error" | "info", message: string) => void;
}) {
  const hinted = project.agentHints;
  const defaultIds = project.agents.length
    ? hinted.length
      ? project.agents.filter((id) => hinted.includes(id))
      : project.agents
    : hinted.length
      ? hinted
      : [UNIVERSAL];
  const [selected, setSelected] = useState<Set<string>>(
    new Set(defaultIds.length ? defaultIds : [UNIVERSAL]),
  );
  const [force, setForce] = useState(false);
  const [onlyInstalled, setOnlyInstalled] = useState(true);
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<InjectionRecord[] | null>(null);
  const [showContract, setShowContract] = useState(false);

  const list = useMemo(
    () =>
      agents
        .filter((a) => (onlyInstalled ? a.installed : true))
        .sort((a, b) => {
          if (a.installed !== b.installed) return a.installed ? -1 : 1;
          return a.name.localeCompare(b.name, "zh-CN");
        }),
    [agents, onlyInstalled],
  );

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const submit = async () => {
    if (selected.size === 0) return;
    setBusy(true);
    try {
      const recs = await api.injectContract(project.id, [...selected], force);
      setResults(recs);
      const created = recs.filter((r) => r.action !== "skipped").length;
      notify("ok", `注入完成：${created} 个文件写入，${recs.length - created} 个已是最新`);
      await onDone();
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      wide
      title={`向 ${project.name} 注入记账契约`}
      subtitle="只追加不覆盖；注入前自动备份到 ~/.agent-ledger/injected/backups/"
      onClose={onClose}
      footer={
        results ? (
          <button className="btn primary" onClick={onClose}>
            完成
          </button>
        ) : (
          <>
            <button className="btn ghost" onClick={() => setShowContract(true)}>
              <Eye size={13} /> 查看契约内容
            </button>
            <button className="btn ghost" onClick={onClose}>
              取消
            </button>
            <button
              className="btn primary"
              onClick={submit}
              disabled={busy || selected.size === 0}
            >
              <FileCode2 size={14} /> {busy ? "写入中…" : `注入 ${selected.size} 个契约`}
            </button>
          </>
        )
      }
    >
      {results ? (
        <div>
          <div className="section-head" style={{ marginTop: 0 }}>
            <h2>注入结果</h2>
          </div>
          <div className="version-list">
            {results.map((r, i) => (
              <div className="version-row" key={`${r.agentId}-${i}`}>
                <span className={`chip ${actionTone(r.action)}`}>{actionLabel(r.action)}</span>
                <div className="version-main">
                  <strong>{r.agentName}</strong>
                  <span className="mono" style={{ wordBreak: "break-all" }}>
                    {r.file || "—"}
                  </span>
                  <span>{r.detail}</span>
                </div>
                <span className="muted small">{timeAgo(r.timestamp)}</span>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <>
          <div className="inject-hint">
            <strong>每个 Agent 的人设、记忆和技能不同，所以契约内容不同。</strong>
            {project.agentHints.length > 0 ? (
              <span>
                {" "}
                检测到项目标记：
                {project.agentHints.map((id) => {
                  const a = agents.find((x) => x.id === id);
                  return a ? a.name : id;
                }).join("、")}
                。
              </span>
            ) : (
              <span>
                {" "}
                未检测到专属 Agent 目录，因此默认只写通用 AGENTS.md；如果项目实际由某个 Agent
                使用，请手动勾选它。
              </span>
            )}
            不同 Agent 共享 AGENTS.md 时会自动去重。
          </div>

          <div className="toolbar" style={{ marginBottom: 10 }}>
            <div className="toolbar-left">
              <span className="chip accent">{selected.size} 已选择</span>
              <button
                className="chip-btn"
                onClick={() => setSelected(new Set([UNIVERSAL]))}
              >
                只选通用契约
              </button>
              <button
                className="chip-btn"
                onClick={() =>
                  setSelected(
                    new Set([UNIVERSAL, ...agents.filter((a) => a.installed).map((a) => a.id)]),
                  )
                }
              >
                全选已安装
              </button>
              <button className="chip-btn" onClick={() => setSelected(new Set())}>
                清空
              </button>
            </div>
            <div className="toolbar-right">
              <label className="check">
                <input
                  type="checkbox"
                  checked={onlyInstalled}
                  onChange={(e) => setOnlyInstalled(e.target.checked)}
                />
                仅显示已安装
              </label>
            </div>
          </div>

          <div className="agent-picker">
            <label className={`agent-opt${selected.has(UNIVERSAL) ? " checked" : ""}`}>
              <input
                type="checkbox"
                checked={selected.has(UNIVERSAL)}
                onChange={() => toggle(UNIVERSAL)}
              />
              <AgentIcon id={UNIVERSAL} name="通用契约" size={24} />
              <div style={{ minWidth: 0 }}>
                <div className="n">
                  通用契约 <span className="muted">· Log Trace</span>
                </div>
                <div className="f">AGENTS.md</div>
              </div>
              <div className="tags">
                <span className="chip ok">通用</span>
              </div>
            </label>
            {list.map((a) => (
              <label
                key={a.id}
                className={`agent-opt${selected.has(a.id) ? " checked" : ""}`}
              >
                <input
                  type="checkbox"
                  checked={selected.has(a.id)}
                  onChange={() => toggle(a.id)}
                />
                <AgentIcon id={a.id} name={a.name} size={24} />
                <div style={{ minWidth: 0 }}>
                  <div className="n">
                    {a.name} <span className="muted">· {a.vendor}</span>
                  </div>
                  <div className="f" title={a.instructionFile}>
                    {a.instructionFile}
                  </div>
                </div>
                <div className="tags">
                  {a.installed && <span className="dot ok" title="已安装" />}
                  {a.supportsHooks && <span className="chip accent">Hooks</span>}
                </div>
              </label>
            ))}
          </div>

          <div className="divider" />
          <label className="check">
            <input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} />
            强制更新已有契约（备份后从标记处替换；旧版本 v1 / v2 契约会在下次注入时自动升级）
          </label>
        </>
      )}

      {showContract && (
        <ContractModal projectName={project.name} onClose={() => setShowContract(false)} />
      )}
    </Modal>
  );
}

export function Projects({
  snapshot,
  refresh,
  notify,
  onAddProject,
  onDiscover,
  onOpenPath,
}: {
  snapshot: Snapshot;
  refresh: () => Promise<void>;
  notify: (kind: "ok" | "error" | "info", message: string) => void;
  onAddProject: () => void;
  onDiscover: () => void;
  onOpenPath: (path: string) => void;
}) {
  const [injectTarget, setInjectTarget] = useState<ProjectView | null>(null);
  const [briefTarget, setBriefTarget] = useState<ProjectView | null>(null);
  const [contractFor, setContractFor] = useState<string | null>(null);
  const [scanMap, setScanMap] = useState<Record<string, ScanReport>>({});
  const [scanningId, setScanningId] = useState("");
  const [installingId, setInstallingId] = useState("");
  const [pushingId, setPushingId] = useState("");
  const [removingKey, setRemovingKey] = useState("");
  const [hooksBusy, setHooksBusy] = useState(false);
  const [widgetBusy, setWidgetBusy] = useState(false);
  const [upgrading, setUpgrading] = useState(false);
  const [installingAll, setInstallingAll] = useState(false);
  const [trash, setTrash] = useState<{ project: ProjectView; until: number } | null>(null);
  const [trashLeft, setTrashLeft] = useState(4);
  const dialog = useDialog();

  useEffect(() => {
    if (!trash) return;
    const tick = () => {
      const left = Math.max(0, trash.until - Date.now());
      setTrashLeft(Math.ceil(left / 1000));
      if (left > 0) return;
      const target = trash.project;
      setTrash(null);
      api
        .trashProject(target.id, true)
        .then(async (message) => {
          notify("ok", message);
          await refresh();
        })
        .catch((e) => notify("error", errText(e)));
    };
    tick();
    const timer = window.setInterval(tick, 200);
    return () => window.clearInterval(timer);
  }, [trash]);

  const gitProjects = snapshot.projects.filter((p) => p.isGit);
  const guarded = snapshot.projects.filter((p) => p.guardInstalled).length;
  const claude = snapshot.agents.find((a) => a.id === "claude-code");
  const outdated = snapshot.projects.reduce(
    (n, p) => n + p.injected.filter((i) => i.outdated).length,
    0,
  );

  const editLabel = async (project: ProjectView) => {
    const alias = await dialog.prompt({
      title: "项目显示名称",
      message:
        "只改界面显示，不改磁盘目录，也不会断开账本/待办关联。留空恢复文件夹名。",
      defaultValue: project.alias ?? "",
      placeholder: project.name,
      confirmText: "下一步",
      allowEmpty: true,
    });
    if (alias === null) return;
    const note = await dialog.prompt({
      title: "项目备注",
      message: "例如：客户、版本、用途。留空可清除。",
      defaultValue: project.note ?? "",
      placeholder: "这个项目是做什么的",
      confirmText: "保存",
      allowEmpty: true,
    });
    if (note === null) return;
    try {
      await api.updateProjectLabel(project.id, alias.trim(), note.trim());
      notify("ok", "项目名称/备注已更新");
      await refresh();
    } catch (e) {
      notify("error", errText(e));
    }
  };

  const saveExecutor = async (project: ProjectView, agentId: string) => {
    try {
      await api.setProjectExecutor(project.id, agentId || null);
      notify(
        "ok",
        agentId
          ? `「${project.name}」的任务将优先交给 ${snapshot.agents.find((a) => a.id === agentId)?.name ?? agentId}`
          : `「${project.name}」已恢复自动选择执行 Agent`,
      );
      await refresh();
    } catch (e) {
      notify("error", errText(e));
    }
  };

  const installAllGuards = async () => {
    const targets = snapshot.projects.filter((p) => p.isGit && !p.guardInstalled);
    if (targets.length === 0) {
      notify("info", "所有 Git 项目都已安装守卫");
      return;
    }
    if (
      !(await dialog.confirm({
        title: "批量安装 Git 守卫",
        message:
          `将为 ${targets.length} 个 Git 项目安装 pre-commit + pre-push 守卫。\n\n` +
          "安装后这些仓库的 git push 只能在 Log Trace 中执行，终端与其他 Agent 会被阻断。继续？",
        confirmText: "全部安装",
      }))
    ) {
      return;
    }
    setInstallingAll(true);
    try {
      let ok = 0;
      for (const p of targets) {
        await api.installGuard(p.id);
        ok += 1;
      }
      notify("ok", `已为 ${ok} 个 Git 项目安装双钩子`);
      await refresh();
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setInstallingAll(false);
    }
  };

  const upgradeAll = async () => {
    if (
      !(await dialog.confirm({
        title: "升级旧版契约",
        message: `将把 ${outdated} 个旧版契约升级到 v3（新增 Inbox / 待办回写要求）。\n每个文件会先备份再替换，原有内容保留。继续？`,
        confirmText: "升级",
      }))
    ) {
      return;
    }
    setUpgrading(true);
    try {
      let count = 0;
      for (const p of snapshot.projects) {
        const ids = [...new Set(p.injected.filter((i) => i.outdated).map((i) => i.agentId))];
        if (ids.length > 0) {
          await api.injectContract(p.id, ids, false);
          count += ids.length;
        }
      }
      notify("ok", `已升级 ${count} 个契约到 v2`);
      await refresh();
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setUpgrading(false);
    }
  };

  const scan = async (p: ProjectView) => {
    setScanningId(p.id);
    try {
      const r = await api.scan(p.id);
      setScanMap((m) => ({ ...m, [p.id]: r }));
      notify(
        r.clean ? "ok" : "error",
        r.clean ? `${p.name} 扫描通过` : `${p.name} 命中 ${r.hits.length} 处敏感内容`,
      );
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setScanningId("");
    }
  };

  const installGuard = async (p: ProjectView) => {
    const ok = await dialog.confirm({
      title: "安装 Git 守卫",
      message:
        `将为「${p.name}」安装 pre-commit + pre-push 守卫。\n\n` +
        "安装后：\n" +
        "· 任何 Agent / 终端的大规模提交与密钥提交都会被阻断；\n" +
        "· git push 只能在 Log Trace 中通过「受控推送」执行，终端与其他 Agent 会被拒绝。\n\n" +
        "继续安装？",
      confirmText: "安装",
    });
    if (!ok) return;
    setInstallingId(p.id);
    try {
      const r = await api.installGuard(p.id);
      notify("ok", r.message);
      await refresh();
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setInstallingId("");
    }
  };

  const uninstallGuard = async (p: ProjectView) => {
    const ok = await dialog.confirm({
      title: "移除 Git 守卫",
      message: `移除「${p.name}」的 Log Trace Git 守卫？\npre-commit / pre-push 会被还原或删除，原有 hook 会恢复。`,
      confirmText: "移除",
      danger: true,
    });
    if (!ok) return;
    try {
      const r = await api.uninstallGuard(p.id);
      notify("ok", r.message);
      await refresh();
    } catch (e) {
      notify("error", errText(e));
    }
  };

  const push = async (p: ProjectView) => {
    const ok = await dialog.confirm({
      title: "受控推送",
      message: `将先扫描待推送的提交，再推送「${p.name}」到：\n${p.remote}\n\n继续？`,
      confirmText: "推送",
    });
    if (!ok) return;
    setPushingId(p.id);
    try {
      const r = await api.pushProject(p.id);
      notify(r.ok ? "ok" : "error", r.message);
      await refresh();
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setPushingId("");
    }
  };

  const removeContract = async (p: ProjectView, agentId: string, agentName: string, file: string) => {
    const ok = await dialog.confirm({
      title: "移除记账契约",
      message:
        `移除「${agentName}」的记账契约？\n\n${file}\n\n` +
        "如果多个 Agent 共享同一个文件（如 AGENTS.md），它们的契约会一起被移除。原文件会先备份。",
      confirmText: "移除",
      danger: true,
    });
    if (!ok) return;
    setRemovingKey(`${p.id}-${agentId}`);
    try {
      await api.removeContract(p.id, agentId);
      notify("ok", "已移除契约段落");
      await refresh();
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setRemovingKey("");
    }
  };

  const remove = async (p: ProjectView) => {
    setTrashLeft(4);
    setTrash({ project: p, until: Date.now() + 4000 });
  };

  const exportConversations = async (p: ProjectView) => {
    try {
      const path = await api.exportProjectConversations(p.id);
      notify("ok", "已导出会话正文与账本附录，并打开导出目录");
      onOpenPath(path.replace(/[\\/][^\\/]+$/, ""));
    } catch (e) {
      notify("error", errText(e));
    }
  };

  const allowContainer = async (p: ProjectView) => {
    const ok = await dialog.confirm({
      title: "保留容器目录",
      message: `「${p.name}」包含多个子项目。允许后，所有子项目的改动会混在同一条账本与折线里。\n\n建议先移除，再分别登记子项目。仍然保留？`,
      confirmText: "仍然保留",
    });
    if (!ok) return;
    try {
      await api.setContainerPolicy(p.id, true);
      notify("ok", "已允许容器目录；记账与注入恢复");
      await refresh();
    } catch (e) {
      notify("error", errText(e));
    }
  };

  const purgeContracts = async (p: ProjectView) => {
    const ok = await dialog.confirm({
      title: "移除已注入契约",
      message: `移除「${p.name}」里所有已注入的记账契约？\n原文件会先备份，之后这些 Agent 不会再自动记账。`,
      confirmText: "移除",
      danger: true,
    });
    if (!ok) return;
    try {
      const n = await api.removeAllContracts(p.id);
      notify("ok", `已移除 ${n} 个 Agent 的契约`);
      await refresh();
    } catch (e) {
      notify("error", errText(e));
    }
  };

  const installClaude = async () => {
    setHooksBusy(true);
    try {
      const r = await api.installClaudeGuard();
      notify(r.installed ? "ok" : "info", r.message);
      await refresh();
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setHooksBusy(false);
    }
  };

  const toggleWidget = async (visible: boolean) => {
    setWidgetBusy(true);
    try {
      await api.setWidgetVisible(visible);
      notify("info", visible ? "桌面组件已显示，可拖动到任意位置" : "桌面组件已隐藏");
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setWidgetBusy(false);
    }
  };

  const unlockWidget = async () => {
    setWidgetBusy(true);
    try {
      await api.setWidgetPinned(false);
      notify("ok", "桌面组件已解除固定，可以重新拖动和交互");
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setWidgetBusy(false);
    }
  };

  return (
    <div>
      {trash && (
        <div className="trash-toast">
          <div>
            <strong>「{trash.project.alias || trash.project.name}」将在 {trashLeft} 秒后移入项目垃圾桶</strong>
            <span>
              项目目录会移入 Windows 回收站（可还原）；账本历史先备份再删除。
            </span>
          </div>
          <button className="btn primary sm" onClick={() => setTrash(null)}>
            撤回
          </button>
        </div>
      )}
      <div className="toolbar">
        <div className="toolbar-left">
          <span className="chip mono">{snapshot.stats.totalProjects} 个项目</span>
          <span className="chip ok">{guarded} 个守卫</span>
          <span className="chip muted">{gitProjects.length} 个 Git 仓库</span>
        </div>
        <div className="toolbar-right">
          <button className="btn" onClick={onDiscover}>
            <FolderSearch size={14} /> 自动发现项目
          </button>
          <button className="btn primary" onClick={onAddProject}>
            <FolderPlus size={14} /> 添加项目目录
          </button>
        </div>
      </div>

      {outdated > 0 && (
        <div className="notice-banner">
          <strong>检测到 {outdated} 个旧版契约。</strong>
          <span>
            v3 契约新增了「会话开始时读取 inbox 项目指令与待办清单」以及 Agent 用
            todo_update 回写状态的要求。可以一键升级，也可以打开对应项目的「注入契约」逐个处理（都会先备份）。
          </span>
          <button className="btn sm warn" onClick={upgradeAll} disabled={upgrading}>
            {upgrading ? "升级中…" : "一键升级全部"}
          </button>
        </div>
      )}

      {snapshot.projects.length === 0 ? (
        <div className="empty">
          <div className="empty-icon">
            <FolderPlus size={22} />
          </div>
          <h3>登记第一个项目</h3>
          <p>
            Log Trace 只会向你登记的项目注入契约、安装守卫、写入账本记录。自动发现只读取各
            Agent 会话里记录的工作目录，不做全盘扫描；也可以手动选择目录。
          </p>
          <div className="btn-row">
            <button className="btn primary" onClick={onDiscover}>
              <FolderSearch size={14} /> 自动发现项目
            </button>
            <button className="btn" onClick={onAddProject}>
              <FolderPlus size={14} /> 手动选择目录
            </button>
          </div>
        </div>
      ) : (
        snapshot.projects.map((p) => {
          const report = scanMap[p.id];
          const injectedCount = p.injected.length;
          const usage = (snapshot.usage ?? []).find(
            (u) => u.projectId === p.id || u.project === p.name,
          );
          return (
            <div className="project-detail" key={p.id}>
              <div className="project-detail-head">
                <div style={{ minWidth: 0 }}>
                  <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                    <strong style={{ fontSize: 15 }}>{p.alias || p.name}</strong>
                    {p.alias && (
                      <span className="muted small" title={p.path}>
                        {p.name}
                      </span>
                    )}
                    {p.isGit ? (
                      <>
                        <span className="chip accent">
                          <GitBranch size={10} /> {p.branch || "git"}
                        </span>
                        <span className="chip mono">{p.currentVersion || "—"}</span>
                        {p.dirty && <span className="chip warn">有未提交变更</span>}
                      </>
                    ) : (
                      <span className="chip muted">非 Git 仓库</span>
                    )}
                    <span
                      className={`chip guard-strong ${
                        p.guardState === "installed"
                          ? "ok"
                          : p.guardState === "partial"
                            ? "warn"
                            : "danger"
                      }`}
                    >
                      {p.guardState === "installed" ? (
                        <>
                          <ShieldCheck size={11} /> 守卫已安装
                        </>
                      ) : p.guardState === "partial" ? (
                        <>
                          <ShieldX size={11} /> 守卫待补全
                        </>
                      ) : (
                        <>
                          <ShieldOff size={11} /> 守卫未安装
                        </>
                      )}
                    </span>
                    <span className={`chip ${injectedCount > 0 ? "accent" : "warn"}`}>
                      {injectedCount > 0 ? `契约 ${injectedCount} 文件` : "契约缺失"}
                    </span>
                    {usage && usage.calls > 0 ? (
                      <span
                        className={`chip ${usage.totalTokens > 0 ? "violet" : "warn"}`}
                        title={
                          `网关实测 ${usage.calls} 次 · 输入 ${usage.inputTokens} / 输出 ${usage.outputTokens}` +
                          (usage.unobservedCalls > 0
                            ? ` · ${usage.unobservedCalls} 次未取到 usage`
                            : "") +
                          (usage.estimatedCalls > 0 ? ` · ${usage.estimatedCalls} 次为估算` : "")
                        }
                      >
                        {usage.totalTokens > 0 ? fmtTokens(usage.totalTokens) : "—"} tok
                        {usage.unobservedCalls > 0 ? " · 未计量" : ""}
                      </span>
                    ) : p.tokens > 0 ? (
                      <span
                        className="chip muted"
                        title={`来自 ${p.tokenSessions} 个本地 Agent 会话（未经过网关，仅供参考）`}
                      >
                        {fmtTokens(p.tokens)} tok
                      </span>
                    ) : null}
                    {p.containerWarning && (
                      <span className="chip danger" title={p.containerWarning}>
                        容器目录
                      </span>
                    )}
                    {p.briefExists && <span className="chip info">有项目指令</span>}
                  </div>
                  <div className="path-line" title={p.path} onClick={() => onOpenPath(p.path)}>
                    <FolderOpen size={11} />
                    <span>{shortPath(p.path, 82)}</span>
                    <ChevronRight size={11} />
                  </div>
                  {p.note && (
                    <div className="muted small" style={{ marginTop: 4, lineHeight: 1.6 }}>
                      备注：{p.note}
                    </div>
                  )}
                  {usage && usage.calls > 0 && usage.agents.length > 0 && (
                    <div className="muted small" style={{ marginTop: 4, lineHeight: 1.6 }}>
                      网关 {usage.calls} 次 ·{" "}
                      {usage.agents
                        .map((a) => `${a.agent} ${fmtTokens(a.tokens)}`)
                        .join(" / ")}
                      {usage.unobservedCalls > 0
                        ? ` · ${usage.unobservedCalls} 次未计量`
                        : ""}
                    </div>
                  )}
                  {p.remote && (
                    <div className="path-line" title={p.remote}>
                      <CloudUpload size={11} />
                      <span>{shortPath(p.remote, 82)}</span>
                    </div>
                  )}
                  <div className="row" style={{ marginTop: 7, gap: 7 }}>
                    <span className="chip muted">执行 Agent</span>
                    <select
                      className="input"
                      style={{ width: 210, height: 28, padding: "0 8px" }}
                      value={p.executorAgent || ""}
                      onChange={(e) => saveExecutor(p, e.target.value)}
                      title="只影响待办启动时优先使用哪个 Agent，不改变契约注入目标"
                    >
                      <option value="">自动选择</option>
                      {snapshot.agents
                        .filter((a) => a.installed)
                        .sort((a, b) => a.name.localeCompare(b.name, "zh-CN"))
                        .map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name}
                          </option>
                        ))}
                    </select>
                    <span className="hint">只改任务执行，不改契约注入</span>
                  </div>
                  {p.containerWarning && (
                    <div className="path-line" style={{ color: "var(--warn)" }}>
                      <ShieldX size={11} />
                      <span>{p.containerWarning}</span>
                    </div>
                  )}
                  {p.containerBlocked && (
                    <div className="row" style={{ marginTop: 8 }}>
                      <button className="btn sm warn" onClick={() => allowContainer(p)}>
                        仍然保留并启用记账
                      </button>
                      <button className="btn sm danger" onClick={() => remove(p)}>
                        移除登记
                      </button>
                      <button className="btn sm ghost" onClick={() => purgeContracts(p)}>
                        移除已注入契约
                      </button>
                    </div>
                  )}
                </div>
                <div className="detail-actions">
                  <button className="btn ghost sm" onClick={() => onOpenPath(p.path)}>
                    <FolderOpen size={12} /> 目录
                  </button>
                  <button
                    className="btn ghost sm"
                    onClick={() => editLabel(p)}
                    title="改显示名称或备注，不改磁盘目录"
                  >
                    改名/备注
                  </button>
                  <button className="btn sm" onClick={() => setBriefTarget(p)}>
                    <MessageSquare size={12} /> 项目指令
                  </button>
                  <button
                    className="btn ghost sm"
                    onClick={() => exportConversations(p)}
                    title="把该项目的本地 Agent 会话与账本整合成 Markdown"
                  >
                    <MessageSquare size={12} /> 对话整合
                  </button>
                  <button className="btn sm" onClick={() => setInjectTarget(p)} disabled={p.containerBlocked}>
                    <FileCode2 size={12} /> 注入契约
                  </button>
                  {p.isGit && (
                    <>
                      {p.guardState === "installed" ? (
                        <button className="btn sm danger" onClick={() => uninstallGuard(p)}>
                          <ShieldOff size={12} /> 卸载守卫
                        </button>
                      ) : (
                        <button
                          className="btn sm ok"
                          onClick={() => installGuard(p)}
                          disabled={installingId === p.id || p.containerBlocked}
                        >
                          <ShieldCheck size={12} />{" "}
                          {installingId === p.id
                            ? "安装中…"
                            : p.guardState === "partial"
                              ? "修复守卫"
                              : "安装守卫"}
                        </button>
                      )}
                      <button
                        className="btn sm"
                        onClick={() => scan(p)}
                        disabled={scanningId === p.id || p.containerBlocked}
                      >
                        <ScanSearch size={12} />{" "}
                        {scanningId === p.id ? "扫描中…" : "安全扫描"}
                      </button>
                      {p.remote && (
                        <button
                          className="btn sm ok"
                          onClick={() => push(p)}
                          disabled={pushingId === p.id || p.containerBlocked}
                        >
                          <CloudUpload size={12} />{" "}
                          {pushingId === p.id ? "推送中…" : "受控推送"}
                        </button>
                      )}
                    </>
                  )}
                  <button className="btn ghost sm" onClick={() => remove(p)} title="移除登记">
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>

              {p.injected.length > 0 && (
                <div className="injected-list">
                  {p.injected.slice(0, 10).map((i) => (
                    <div className="injected-item" key={i.agentId}>
                      <AgentIcon id={i.agentId} name={i.agentName} size={16} />
                      {i.injected ? (
                        <Check size={12} color="var(--ok)" />
                      ) : i.exists ? (
                        <Minus size={12} color="var(--warn)" />
                      ) : (
                        <Minus size={12} color="var(--text-3)" />
                      )}
                      <span style={{ minWidth: 110 }}>{i.agentName}</span>
                      <span className="mono" title={i.file}>
                        {i.file}
                      </span>
                      <span
                        className={`chip ${
                          i.injected ? "ok" : i.outdated ? "warn" : "muted"
                        }`}
                        style={{ marginLeft: "auto" }}
                      >
                        {i.injected ? "已注入" : i.outdated ? "旧版契约" : i.exists ? "文件存在" : "未生成"}
                      </span>
                      <button
                        className="icon-btn"
                        title="移除该文件的契约段落"
                        disabled={removingKey === `${p.id}-${i.agentId}`}
                        onClick={() => removeContract(p, i.agentId, i.agentName, i.file)}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {report && (
                <div className={`scan-result ${report.clean ? "ok" : "bad"}`}>
                  <div className="row" style={{ gap: 7 }}>
                    {report.clean ? (
                      <ShieldCheck size={14} color="var(--ok)" />
                    ) : (
                      <ShieldX size={14} color="var(--danger)" />
                    )}
                    <strong style={{ fontSize: 12 }}>
                      {report.clean ? "安全扫描通过" : `命中 ${report.hits.length} 处敏感内容`}
                    </strong>
                    <span className="mono right" style={{ fontSize: 10, color: "var(--text-3)" }}>
                      {report.files} 文件 · {report.lines} 行
                    </span>
                  </div>
                  {report.hits.map((h, idx) => (
                    <div className="hit-row" key={idx}>
                      <div>
                        <div className="hit-rule">{h.rule}</div>
                        <div className="hit-file">
                          {h.file}
                          {h.line > 0 ? `:${h.line}` : ""}
                        </div>
                      </div>
                      <div className="hit-preview">{h.preview}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })
      )}

      <div className="section-head">
        <h2>项目 Token 用量</h2>
        <span className="muted small">
          网关累计 · 归属键是项目，换 Agent 继续累加
        </span>
      </div>
      <div className="panel">
        <div className="panel-body" style={{ paddingTop: 10 }}>
          {(snapshot.usage ?? []).length === 0 ? (
            <p className="muted small" style={{ lineHeight: 1.7, margin: 0 }}>
              还没有经过网关的调用。用 Log Trace 启动待办，或把 Agent 的 Base URL
              指向网关后，这里会按项目累计 Token 和 Agent 拆分。
            </p>
          ) : (
            <div className="version-list">
              {(snapshot.usage ?? []).map((u) => {
                const target = snapshot.projects.find(
                  (p) => p.id === u.projectId || p.name === u.project,
                );
                return (
                  <div className="version-row" key={u.projectId || u.project}>
                    <div className="version-main">
                      <strong>{target?.alias || target?.name || u.project}</strong>
                      <span className="mono">
                        {u.calls} 次 · 输入 {u.inputTokens} / 输出 {u.outputTokens}
                      </span>
                      <span>
                        {u.agents
                          .map((a) => `${a.agent} ${fmtTokens(a.tokens)}（${a.calls} 次）`)
                          .join(" · ") || "Agent 未知"}
                      </span>
                    </div>
                    <span className="chip violet">{fmtTokens(u.totalTokens)} tok</span>
                    {u.unobservedCalls > 0 && (
                      <span className="chip warn" title="上游没有返回 usage，未计入权威总量">
                        {u.unobservedCalls} 次未计量
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <div className="section-head">
        <h2>账本与治理配置</h2>
      </div>
      <div className="settings-grid">
        <div className="panel">
          <div className="panel-head">
            <div className="panel-title">
              <KeyRound size={14} /> 本地账本
            </div>
            <div className="row">
              <button
                className="btn ghost sm"
                onClick={() => onOpenPath(snapshot.ledgerPath.replace(/[\\/][^\\/]+$/, ""))}
              >
                打开目录
              </button>
            </div>
          </div>
          <div className="panel-body" style={{ paddingTop: 6 }}>
            <div className="kv-row">
              <span className="k">账本文件</span>
              <span className="v" title={snapshot.ledgerPath}>
                {shortPath(snapshot.ledgerPath, 52)}
              </span>
            </div>
            <div className="kv-row">
              <span className="k">自动放行</span>
              <span className="v">
                ≤ {snapshot.config.autoAllowMaxLines} 行 / ≤ {snapshot.config.autoAllowMaxFiles} 文件
              </span>
            </div>
            <div className="kv-row">
              <span className="k">强制拆分</span>
              <span className="v">
                &gt; {snapshot.config.splitAboveLines} 行 / &gt; {snapshot.config.splitAboveFiles} 文件
              </span>
            </div>
            <div className="kv-row">
              <span className="k">提交频率上限</span>
              <span className="v">{snapshot.config.maxCommitsPerHour} 次 / 小时</span>
            </div>
            <div className="kv-row">
              <span className="k">项目指令 Inbox</span>
              <span className="v">~/.agent-ledger/inbox/</span>
            </div>
            <div className="kv-row">
              <span className="k">注入备份</span>
              <span className="v">~/.agent-ledger/injected/backups</span>
            </div>
          </div>
        </div>

        <div className="panel">
          <div className="panel-head">
            <div className="panel-title">
              <ShieldCheck size={14} /> 安全守卫覆盖
            </div>
            <span className={`chip ${guarded > 0 ? "ok" : "muted"}`}>
              {guarded} / {snapshot.projects.length} 项目
            </span>
          </div>
          <div className="panel-body" style={{ paddingTop: 10 }}>
            <div className="kv-row">
              <span className="k">Git 双钩子（跨 Agent）</span>
              <span className="v">
                {guarded} 个已安装，{snapshot.projects.filter((p) => p.isGit && !p.guardInstalled).length}{" "}
                个待安装
              </span>
            </div>
            <div className="kv-row">
              <span className="k">Claude PreToolUse</span>
              <span className="v">{claude?.installed ? "检测到 Claude Code" : "未检测到"}</span>
            </div>
            <p className="muted small" style={{ margin: "10px 0 12px", lineHeight: 1.7 }}>
              pre-commit 负责 diff budget 与密钥扫描；pre-push 只允许工作台的受控推送，
              对 Claude、Cursor、CodeBuddy 和终端一致生效。Claude 的 PreToolUse 只作用于 Claude。
            </p>
            <button
              className="btn block"
              onClick={installClaude}
              disabled={hooksBusy || !claude?.installed}
            >
              <ShieldCheck size={13} /> {hooksBusy ? "安装中…" : "安装 / 检查 Claude 守卫"}
            </button>
            <button
              className="btn block"
              style={{ marginTop: 8 }}
              onClick={installAllGuards}
              disabled={installingAll}
            >
              <ShieldCheck size={13} />{" "}
              {installingAll ? "安装中…" : "为所有 Git 项目安装双钩子"}
            </button>
          </div>
        </div>

        <div className="panel" style={{ gridColumn: "1 / -1" }}>
          <div className="panel-head">
            <div className="panel-title">
              <MonitorUp size={14} /> 桌面组件
            </div>
            <span className="chip muted">常驻置顶 · 可拖动</span>
          </div>
          <div className="panel-body row" style={{ gap: 16, flexWrap: "wrap" }}>
            <p className="muted small" style={{ flex: 1, minWidth: 280, lineHeight: 1.7, margin: 0 }}>
              右侧全高小窗：速记 / 待办 / 指令登记、速记与待办编辑删除、Agent 会话登记/打开目录、进行中任务与最近 14 天进度折线（悬停/轻触看每日条数）。
              顶部栏可拖动、切换迷你模式、固定/取消固定和隐藏；固定只锁定位置，固定键仍可点击解除。
            </p>
            <div className="row">
              <button className="btn" onClick={() => toggleWidget(true)} disabled={widgetBusy}>
                显示组件
              </button>
              <button className="btn ghost" onClick={() => toggleWidget(false)} disabled={widgetBusy}>
                隐藏组件
              </button>
              <button className="btn ghost" onClick={unlockWidget} disabled={widgetBusy}>
                解除固定
              </button>
            </div>
          </div>
        </div>
      </div>

      <div className="section-head">
        <h2>记账契约</h2>
        <button
          className="btn ghost sm"
          onClick={() => setContractFor(snapshot.projects[0]?.name ?? "示例项目")}
        >
          <BookOpen size={12} /> 查看契约内容
        </button>
      </div>
      <div className="panel">
        <div className="panel-body muted small" style={{ lineHeight: 1.7 }}>
          契约是写入项目 <span className="mono">AGENTS.md</span> /{" "}
          <span className="mono">CLAUDE.md</span> /{" "}
          <span className="mono">.trae/rules</span> 的记账规则；人设和技能在「人设与技能」页管理，
          注入时会自动合并进契约。
        </div>
      </div>

      {injectTarget && (
        <InjectModal
          project={injectTarget}
          agents={snapshot.agents}
          onClose={() => setInjectTarget(null)}
          onDone={refresh}
          notify={notify}
        />
      )}
      {briefTarget && (
        <BriefModal
          project={briefTarget}
          onClose={() => setBriefTarget(null)}
          notify={notify}
        />
      )}
      {contractFor && (
        <ContractModal projectName={contractFor} onClose={() => setContractFor(null)} />
      )}
    </div>
  );
}
