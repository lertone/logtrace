import { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  CloudUpload,
  Eye,
  FileCode2,
  FolderOpen,
  FolderPlus,
  FolderSearch,
  GitBranch,
  Github,
  ListTodo,
  MessageSquare,
  Minus,
  Pencil,
  ScanSearch,
  ShieldCheck,
  ShieldOff,
  ShieldX,
  Timer,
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
import { ContractModal } from "../components/ContractModal";
import { AgentIcon } from "../components/AgentIcon";
import { ProjectSearchBar, type ProjectSortMode } from "../components/ProjectSearchBar";
import { fmtDuration, fmtTokens, shortPath, timeAgo } from "../lib/format";
import {
  projectChatTime,
  readProjectOpenTimes,
  readRecentChatProjects,
  readRecentProjects,
  recentRank,
} from "../lib/recent-projects";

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

function AgentSelect({
  value,
  fallbackId,
  agents,
  onChange,
}: {
  value: string;
  fallbackId?: string;
  agents: { id: string; name: string }[];
  onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [scrolling, setScrolling] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const hideTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  useEffect(() => () => window.clearTimeout(hideTimer.current), []);

  const current =
    agents.find((agent) => agent.id === value) ||
    agents.find((agent) => agent.id === fallbackId);

  return (
    <div className="agent-select" ref={boxRef}>
      <button
        type="button"
        className={`agent-select-trigger${open ? " open" : ""}`}
        onClick={() => setOpen((v) => !v)}
        title="只影响待办启动时优先使用哪个 Agent，不改变契约注入目标"
      >
        <span className="agent-select-value">
          {current && <AgentIcon id={current.id} name={current.name} size={14} />}
          <span>{current ? current.name : "选择执行 Agent"}</span>
        </span>
        <ChevronDown size={14} className={`agent-select-caret${open ? " open" : ""}`} />
      </button>
      {open && (
        <div
          className={`agent-select-menu${scrolling ? " scrolling" : ""}`}
          onScroll={() => {
            setScrolling(true);
            window.clearTimeout(hideTimer.current);
            hideTimer.current = window.setTimeout(() => setScrolling(false), 700);
          }}
        >
          {agents.map((agent) => (
            <button
              type="button"
              key={agent.id}
              className={`agent-option${value === agent.id ? " selected" : ""}`}
              onClick={() => {
                onChange(agent.id);
                setOpen(false);
              }}
            >
              <AgentIcon id={agent.id} name={agent.name} size={14} />
              {agent.name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function Projects({
  snapshot,
  refresh,
  notify,
  onAddProject,
  onDiscover,
  onOpenPath,
  onAddTodo,
  onOpenProgress,
  onRenameProject,
  focusProjectId,
  patchSnapshot,
}: {
  snapshot: Snapshot;
  refresh: () => Promise<void>;
  notify: (kind: "ok" | "error" | "info", message: string) => void;
  onAddProject: () => void;
  onDiscover: () => void;
  onOpenPath: (path: string) => void;
  onAddTodo: (projectId: string) => void;
  onOpenProgress: (projectId: string) => void;
  onRenameProject: (project: ProjectView) => void;
  focusProjectId?: string;
  patchSnapshot?: (update: (current: Snapshot) => Snapshot) => void;
}) {
  const [injectTarget, setInjectTarget] = useState<ProjectView | null>(null);
  const [briefTarget, setBriefTarget] = useState<ProjectView | null>(null);
  const [query, setQuery] = useState("");
  const [sortMode, setSortMode] = useState<ProjectSortMode>("default");
  const [agentFilter, setAgentFilter] = useState("");
  const [scanMap, setScanMap] = useState<Record<string, ScanReport>>({});
  const [scanErrors, setScanErrors] = useState<Record<string, string>>({});
  const [scanningId, setScanningId] = useState("");
  const [installingId, setInstallingId] = useState("");
  const [pushingId, setPushingId] = useState("");
  const [removingKey, setRemovingKey] = useState("");
  const [upgrading, setUpgrading] = useState(false);
  const [trash, setTrash] = useState<{
    project: ProjectView;
    until: number;
    deleteFiles: boolean;
  } | null>(null);
  const [trashLeft, setTrashLeft] = useState(4);
  const dialog = useDialog();

  // Project cards no longer auto-scan every Git repository on page entry.
  // Scanning is explicit (button) and the result panel only appears on hits or
  // errors, which keeps the page fast and removes the constant green block.
  useEffect(() => {
    if (!focusProjectId) return;
    let stopped = false;
    let attempts = 0;
    let removeTimer: number | undefined;
    let retryTimer: number | undefined;
    const tryFocus = () => {
      if (stopped) return;
      const node = document.querySelector<HTMLElement>(
        `[data-project-id="${CSS.escape(focusProjectId)}"]`,
      );
      if (node) {
        node.scrollIntoView({ behavior: "smooth", block: "center" });
        node.classList.remove("project-flash");
        void node.offsetWidth;
        node.classList.add("project-flash");
        removeTimer = window.setTimeout(
          () => node.classList.remove("project-flash"),
          1800,
        );
        return;
      }
      if (attempts++ < 30) {
        retryTimer = window.setTimeout(tryFocus, 70);
      }
    };
    retryTimer = window.setTimeout(tryFocus, 60);
    return () => {
      stopped = true;
      if (retryTimer) window.clearTimeout(retryTimer);
      if (removeTimer) window.clearTimeout(removeTimer);
    };
  }, [focusProjectId]);

  useEffect(() => {
    if (!trash) return;
    const tick = () => {
      const left = Math.max(0, trash.until - Date.now());
      setTrashLeft(Math.ceil(left / 1000));
      if (left > 0) return;
      const target = trash.project;
      setTrash(null);
      api
        .trashProject(target.id, trash.deleteFiles)
        .then(async (message) => {
          notify("ok", message);
          await refresh();
        })
        .catch((e) => {
          patchSnapshot?.((current) => ({
            ...current,
            projects: current.projects.some((item) => item.id === target.id)
              ? current.projects
              : [target, ...current.projects],
          }));
          notify("error", errText(e));
        });
    };
    tick();
    const timer = window.setInterval(tick, 200);
    return () => window.clearInterval(timer);
  }, [trash]);

  const outdated = snapshot.projects.reduce(
    (n, p) => n + p.injected.filter((i) => i.outdated).length,
    0,
  );

  const saveExecutor = async (project: ProjectView, agentId: string) => {
    try {
      await api.setProjectExecutor(project.id, agentId || null);
      notify(
        "ok",
        `「${project.name}」的任务将优先交给 ${snapshot.agents.find((a) => a.id === agentId)?.name ?? agentId}`,
      );
      await refresh();
    } catch (e) {
      notify("error", errText(e));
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
      setScanErrors((m) => {
        if (!(p.id in m)) return m;
        const next = { ...m };
        delete next[p.id];
        return next;
      });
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

  // 账本快照同步是整台设备一份，放在设置页；项目卡片只推本项目自己的 remote。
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
    const ok = await dialog.confirm({
      title: "移除项目面板",
      message:
        `从 Log Trace 移除「${p.alias || p.name}」？\n\n` +
        "只移除登记和面板，不删除磁盘文件；会同步移除注入的契约段落和人设规则文件；账本历史会先备份再清理。",
      confirmText: "移除面板",
    });
    if (!ok) return;
    // 先从列表移除卡片，后台清理；失败时放回。
    patchSnapshot?.((current) => ({
      ...current,
      projects: current.projects.filter((item) => item.id !== p.id),
    }));
    notify("ok", "已移除项目面板，磁盘文件未改动");
    try {
      await api.removeProject(p.id);
      void refresh();
    } catch (e) {
      patchSnapshot?.((current) => ({
        ...current,
        projects: current.projects.some((item) => item.id === p.id)
          ? current.projects
          : [p, ...current.projects],
      }));
      notify("error", errText(e));
    }
  };

  const trashFiles = async (p: ProjectView) => {
    const ok = await dialog.confirm({
      title: "删除项目文件",
      message:
        `把「${p.alias || p.name}」的整个目录移入 Windows 回收站？\n\n` +
        "会先同步移除注入的契约段落和人设规则文件；账本历史先备份再清理；目录可从回收站还原。",
      confirmText: "删除文件",
      danger: true,
    });
    if (!ok) return;
    // 卡片立刻从列表消失；4 秒内点「撤回」再放回，之后才真正移入回收站。
    patchSnapshot?.((current) => ({
      ...current,
      projects: current.projects.filter((item) => item.id !== p.id),
    }));
    setTrashLeft(4);
    setTrash({ project: p, until: Date.now() + 4000, deleteFiles: true });
  };

  const exportConversations = async (p: ProjectView) => {
    try {
      const path = await api.exportProjectConversations(p.id);
      notify("ok", "已导出项目记录（概况/提交/待办/改动/账本/会话），并打开导出目录");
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

  const visibleProjects = useMemo(() => {
    const needle = query.trim().toLowerCase();
    let list = snapshot.projects.filter((project) => {
      if (needle) {
        const hit = [project.name, project.alias, project.path, project.note]
          .filter((value): value is string => Boolean(value))
          .some((value) => value.toLowerCase().includes(needle));
        if (!hit) return false;
      }
      if (agentFilter) {
        const used =
          project.executorAgent === agentFilter ||
          project.lastAgentId === agentFilter ||
          project.agents.includes(agentFilter) ||
          project.injected.some((item) => item.agentId === agentFilter);
        if (!used) return false;
      }
      return true;
    });
    const recent = readRecentProjects();
    const chatProjects = readRecentChatProjects();
    const openTimes = readProjectOpenTimes();
    list = [...list];
    if (sortMode === "default") {
      // 默认排序：刚聊过 Agent 或刚打开过的项目排最前，其次保持手动/最近顺序。
      const timeOf = (project: ProjectView) =>
        Math.max(projectChatTime(project, chatProjects), openTimes[project.id] ?? 0);
      list.sort((a, b) => {
        const diff = timeOf(b) - timeOf(a);
        if (diff !== 0) return diff;
        return recentRank(a.id, recent) - recentRank(b.id, recent);
      });
    } else if (sortMode === "tokens") {
      list.sort((a, b) => {
        const tokens = (project: ProjectView) => {
          const sameName = snapshot.projects.filter(
            (item) => item.name === project.name,
          ).length;
          return (
            (snapshot.usage ?? []).find((item) => item.projectId === project.id)
              ?.totalTokens ??
            (sameName === 1
              ? (snapshot.usage ?? []).find(
                  (item) => !item.projectId && item.project === project.name,
                )?.totalTokens
              : undefined) ??
            project.tokens
          );
        };
        return tokens(b) - tokens(a);
      });
    } else if (sortMode === "time") {
      list.sort((a, b) => {
        const minutes = (project: ProjectView) => {
          const sameName = snapshot.projects.filter(
            (item) => item.name === project.name,
          ).length;
          const timing =
            (snapshot.timing ?? []).find((item) => item.projectId === project.id) ??
            (sameName === 1
              ? (snapshot.timing ?? []).find(
                  (item) => !item.projectId && item.project === project.name,
                )
              : undefined);
          return (
            timing?.todayMinutes ||
            timing?.sessionMinutes ||
            timing?.ledgerMinutes ||
            timing?.avgMinutes ||
            0
          );
        };
        return minutes(b) - minutes(a);
      });
    } else {
      list.sort((a, b) => b.entryCount - a.entryCount);
    }
    return list;
  }, [snapshot.projects, snapshot.usage, snapshot.timing, query, agentFilter, sortMode]);

  return (
    <div className="projects-page">
      {trash && (
        <div className="trash-toast">
          <div>
            <strong>
              「{trash.project.alias || trash.project.name}」将在 {trashLeft} 秒后移入项目垃圾桶
            </strong>
            <span>
              {trash.deleteFiles
                ? "项目目录会移入 Windows 回收站（可还原）；账本历史先备份再删除。"
                : "只移除登记和面板，磁盘文件不会改动；账本历史先备份再删除。"}
            </span>
          </div>
          <button
            className="btn primary sm"
            onClick={() => {
              const target = trash.project;
              setTrash(null);
              patchSnapshot?.((current) =>
                current.projects.some((item) => item.id === target.id)
                  ? current
                  : { ...current, projects: [target, ...current.projects] },
              );
            }}
          >
            撤回
          </button>
        </div>
      )}
      <div className="toolbar">
        <div className="toolbar-left">
          <button className="btn" onClick={onDiscover}>
            <FolderSearch size={14} /> 自动发现项目
          </button>
          <button className="btn primary" onClick={onAddProject}>
            <FolderPlus size={14} /> 添加项目目录
          </button>
          {outdated > 0 && (
            <div className="upgrade-inline">
              <span
                className="upgrade-inline-label"
                title="v3 契约新增「会话开始时读取 inbox 项目指令与待办清单」及 todo_update 回写要求；升级前会先备份。"
              >
                {outdated} 个旧版契约
              </span>
              <button className="btn sm warn" onClick={upgradeAll} disabled={upgrading}>
                {upgrading ? "升级中…" : "一键升级"}
              </button>
            </div>
          )}
        </div>
      </div>

      <ProjectSearchBar
        query={query}
        onQuery={setQuery}
        sortMode={sortMode}
        onSortMode={setSortMode}
        agents={snapshot.agents}
        agentFilter={agentFilter}
        onAgentFilter={setAgentFilter}
        showAgentFilter
        onOpenPath={onOpenPath}
      />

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
      ) : visibleProjects.length === 0 ? (
        <div className="empty">
          <h3>没有匹配的项目</h3>
          <p>试试项目名、显示名、路径或项目内文件名；也可以清空 Agent 筛选。</p>
        </div>
      ) : (
        visibleProjects.map((p) => {
          const report = scanMap[p.id];
          const scanError = scanErrors[p.id];
          const scanPending = scanningId === p.id;
          const injectedCount = p.injected.length;
          const sameName = snapshot.projects.filter(
            (item) => item.name === p.name,
          ).length;
          const usage = (snapshot.usage ?? []).find((u) => u.projectId === p.id)
            ?? (sameName === 1
              ? (snapshot.usage ?? []).find(
                  (u) => !u.projectId && u.project === p.name,
                )
              : undefined);
          const ledgerUsage = (snapshot.usageLedger?.projects ?? []).find(
            (u) => u.projectId === p.id,
          ) ?? (sameName === 1
            ? (snapshot.usageLedger?.projects ?? []).find(
                (u) => !u.projectId && u.project === p.name,
              )
            : undefined);
          const timing = (snapshot.timing ?? []).find(
            (t) => t.projectId === p.id,
          ) ?? (sameName === 1
            ? (snapshot.timing ?? []).find(
                (t) => !t.projectId && t.project === p.name,
              )
            : undefined);
          const workMinutes =
            timing?.todayMinutes ||
            timing?.sessionMinutes ||
            timing?.ledgerMinutes ||
            timing?.avgMinutes ||
            0;
          const workHint =
            (timing?.todayMinutes ?? 0) > 0
              ? `今天活跃 ${fmtDuration(timing?.todayMinutes ?? 0)}${
                  (timing?.sessionMinutes ?? 0) > 0
                    ? ` · 本地会话累计 ${fmtDuration(timing?.sessionMinutes ?? 0)}`
                    : ""
                }`
              : (timing?.sessionMinutes ?? 0) > 0
                ? `本地 Agent 会话累计 ${fmtDuration(timing?.sessionMinutes ?? 0)}`
                : (timing?.ledgerMinutes ?? 0) > 0
                  ? `会话日志不可读，按账本记录节奏估算约 ${fmtDuration(
                      timing?.ledgerMinutes ?? 0,
                    )}`
                  : timing && timing.doneTodos > 0
                    ? `已完成 ${timing.doneTodos} 条待办 · 平均周期 ${fmtDuration(
                        timing.avgMinutes,
                      )}`
                    : "暂无会话或待办周期；导入的 Git 历史不计入用时";
          return (
            <div className="project-detail" key={p.id} data-project-id={p.id}>
              <div
                className="project-detail-head"
                role="button"
                tabIndex={0}
                title="进入进度页查看变更与提交"
                onClick={(event) => {
                  const target = event.target as Element;
                  if (
                    target.closest(
                      "button, a, input, textarea, select, .agent-select, .project-head-path, [data-no-detail]",
                    )
                  ) {
                    return;
                  }
                  onOpenProgress(p.id);
                }}
                onKeyDown={(event) => {
                  if (event.target !== event.currentTarget) return;
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    onOpenProgress(p.id);
                  }
                }}
              >
                <div className="project-head-main">
                  <div className="project-head-line">
                    <strong
                      className="project-head-name"
                      title={p.alias ? `${p.alias}（${p.name}）` : p.name}
                    >
                      {p.alias || p.name}
                    </strong>
                    {p.lastAgent && (
                      <span className="chip muted" title={`上次接手：${p.lastAgent}`}>
                        <AgentIcon id={p.lastAgentId || ""} name={p.lastAgent} size={14} />
                        {p.lastAgent}
                      </span>
                    )}
                    <span
                      className="project-head-path"
                      title={p.path}
                      onClick={() => onOpenPath(p.path)}
                    >
                      <FolderOpen size={11} />
                      <span className="project-head-path-text">{shortPath(p.path, 58)}</span>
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
                        className="chip accent mono"
                        title={`来自 ${p.tokenSessions} 个本地 Agent 会话（未经过网关，仅供参考）`}
                      >
                        {fmtTokens(p.tokens)} tok
                      </span>
                    ) : (
                      <span className="chip muted mono" title="尚未统计到 Token 消耗">
                        0 tok
                      </span>
                    )}
                    <span className="chip mono" title={workHint}>
                      <Timer size={10} />{" "}
                      {(timing?.todayMinutes ?? 0) > 0 ? "今日" : "用时"}{" "}
                      {workMinutes > 0 ? fmtDuration(workMinutes) : "—"}
                    </span>
                  </div>

                  <div className="project-head-tags">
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
                      ) : p.guardDisabled ? (
                        <>
                          <ShieldOff size={11} /> 守卫已关闭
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
                    {p.dirty && <span className="chip warn">有未提交变更</span>}
                    {p.isGit ? (
                      <>
                        <span className="chip accent">
                          <GitBranch size={10} /> {p.branch || "git"}
                        </span>
                        <span className="chip mono">{p.currentVersion || "—"}</span>
                      </>
                    ) : (
                      <span className="chip muted">非 Git 仓库</span>
                    )}
                    {p.containerWarning && (
                      <span className="chip danger" title={p.containerWarning}>
                        {p.containerBlocked ? "容器暂停" : "容器目录"}
                      </span>
                    )}
                    {p.briefExists && <span className="chip info">有项目指令</span>}
                  </div>
                  {p.note && (
                    <div className="muted small" style={{ marginTop: 4, lineHeight: 1.6 }}>
                      备注：{p.note}
                    </div>
                  )}
                  {ledgerUsage &&
                  (ledgerUsage.tokens > 0 || ledgerUsage.unmeteredSessions > 0) ? (
                    <div className="muted small" style={{ marginTop: 4, lineHeight: 1.6 }}>
                      {fmtTokens(ledgerUsage.tokens)} tok
                      {ledgerUsage.observedTokens > 0
                        ? ` · 实测 ${fmtTokens(ledgerUsage.observedTokens)}`
                        : ""}
                      {ledgerUsage.estimatedTokens > 0
                        ? ` · 估算 ${fmtTokens(ledgerUsage.estimatedTokens)}`
                        : ""}
                      {ledgerUsage.agents
                        .filter((a) => a.tokens > 0)
                        .slice(0, 3)
                        .map((a) => ` · ${a.agent} ${fmtTokens(a.tokens)}`)
                        .join("")}
                      {ledgerUsage.unmeteredSessions > 0
                        ? ` · ${ledgerUsage.unmeteredSessions} 个未计量会话`
                        : ""}
                    </div>
                  ) : usage && usage.calls > 0 && usage.agents.length > 0 ? (
                    <div className="muted small" style={{ marginTop: 4, lineHeight: 1.6 }}>
                      累计 {usage.calls} 次 ·{" "}
                      {usage.agents
                        .filter((a) => a.tokens > 0)
                        .map((a) => `${a.agent} ${fmtTokens(a.tokens)}`)
                        .join(" / ")}
                      {usage.unobservedCalls > 0
                        ? ` · ${usage.unobservedCalls} 次未计量`
                        : ""}
                    </div>
                  ) : null}
                  {p.remote && (
                    <div className="path-line" title={p.remote}>
                      <CloudUpload size={11} />
                      <span>{shortPath(p.remote, 82)}</span>
                    </div>
                  )}
                  <div className="row" style={{ marginTop: 7, gap: 7 }}>
                    <AgentSelect
                      value={p.executorAgent || ""}
                      fallbackId={p.lastAgentId}
                      agents={snapshot.agents
                        .filter((a) => a.installed)
                        .sort((a, b) => a.name.localeCompare(b.name, "zh-CN"))}
                      onChange={(value) => saveExecutor(p, value)}
                    />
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
                <div className="project-head-side">
                  <div className="detail-actions">
                  <button
                    className="btn ghost sm"
                    onClick={() => onAddTodo(p.id)}
                    title="为该项目登记待办"
                  >
                    <ListTodo size={12} /> 待办
                  </button>
                  <button
                    className="btn ghost sm"
                    onClick={() => onOpenPath(p.path)}
                    title="打开项目目录"
                  >
                    <FolderOpen size={12} /> 目录
                  </button>
                  <button
                    className="btn ghost sm"
                    onClick={() => onRenameProject(p)}
                    title="改显示名称或备注，不改磁盘目录"
                  >
                    <Pencil size={12} /> 改名
                  </button>
                  <button className="btn sm" onClick={() => setBriefTarget(p)} title="项目指令">
                    <MessageSquare size={12} /> 指令
                  </button>
                  <button
                    className="btn ghost sm"
                    onClick={() => exportConversations(p)}
                    title="把该项目的概况、Git 提交、待办、工作区改动、账本事件与本地会话整合成 Markdown"
                  >
                    <MessageSquare size={12} /> 记录
                  </button>
                  <button
                    className="btn sm"
                    onClick={() => setInjectTarget(p)}
                    disabled={p.containerBlocked}
                    title="注入记账契约"
                  >
                    <FileCode2 size={12} /> 注入
                  </button>
                  {p.isGit && (
                    <>
                      {p.guardState === "installed" ? (
                        <button
                          className="btn sm danger"
                          onClick={() => uninstallGuard(p)}
                          title="卸载守卫"
                        >
                          <ShieldOff size={12} /> 卸载
                        </button>
                      ) : (
                        <button
                          className="btn sm ok"
                          onClick={() => installGuard(p)}
                          disabled={installingId === p.id || p.containerBlocked}
                          title="安装或修复守卫"
                        >
                          <ShieldCheck size={12} />{" "}
                          {installingId === p.id
                            ? "安装中"
                            : p.guardState === "partial"
                              ? "修复"
                              : "安装"}
                        </button>
                      )}
                      <button
                        className="btn sm"
                        onClick={() => scan(p)}
                        disabled={scanningId === p.id || p.containerBlocked}
                        title="安全扫描"
                      >
                        <ScanSearch size={12} /> {scanningId === p.id ? "扫描中" : "扫描"}
                      </button>
                      {p.remote && (
                        <button
                          className="btn sm ok"
                          onClick={() => push(p)}
                          disabled={pushingId === p.id || p.containerBlocked}
                          title={`受控推送：只把「${p.alias || p.name}」推到它自己的远程仓库\n${p.remote}`}
                        >
                          {p.remote.includes("github.com") ? (
                            <Github size={12} />
                          ) : (
                            <CloudUpload size={12} />
                          )}{" "}
                          {pushingId === p.id
                            ? "推送中"
                            : p.remote.includes("github.com")
                              ? "GitHub 推送"
                              : "推送"}
                        </button>
                      )}
                    </>
                  )}
                  <button
                    className="btn ghost sm"
                    onClick={() => remove(p)}
                    title="只移除项目面板，不删除磁盘文件"
                  >
                    移除面板
                  </button>
                  </div>
                  <button
                    className="project-progress-link"
                    onClick={() => onOpenProgress(p.id)}
                    title="进入进度：改动强度、版本节点与 GitHub"
                  >
                    <span>进度</span>
                    <ChevronRight size={14} />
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

              <div className="row" style={{ marginTop: 10 }}>
                <button
                  className="btn sm danger"
                  onClick={() => trashFiles(p)}
                  title="删除整个项目目录（移入回收站）"
                >
                  <Trash2 size={12} /> 删除项目文件
                </button>
                <span className="hint" style={{ marginLeft: 8 }}>
                  目录进回收站，可在 Windows 还原
                </span>
              </div>

              {(scanError || (report && !report.clean)) && (
              <div className={`scan-result ${scanError ? "bad" : "bad"}`}>
                <div className="row" style={{ gap: 7 }}>
                  {!p.isGit ? (
                    <ShieldOff size={14} color="var(--text-3)" />
                  ) : report && !report.clean ? (
                    <ShieldX size={14} color="var(--danger)" />
                  ) : scanError ? (
                    <ShieldX size={14} color="var(--danger)" />
                  ) : report?.clean ? (
                    <ShieldCheck size={14} color="var(--ok)" />
                  ) : (
                    <ScanSearch size={14} color="var(--text-3)" />
                  )}
                  <strong style={{ fontSize: 12 }}>
                    {!p.isGit
                      ? "非 Git 仓库 · 无需安全扫描"
                      : scanPending && !report
                        ? "安全扫描中…"
                        : report
                          ? report.clean
                            ? "安全扫描通过"
                            : `命中 ${report.hits.length} 处敏感内容`
                          : scanError
                            ? "安全扫描失败"
                            : "等待安全扫描"}
                  </strong>
                  {report && (
                    <span className="mono right" style={{ fontSize: 10, color: "var(--text-3)" }}>
                      {report.files} 文件 · {report.lines} 行
                    </span>
                  )}
                </div>
                {report?.hits.map((h, idx) => (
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
                {scanError && (
                  <div className="hit-row">
                    <div>
                      <div className="hit-rule">扫描失败</div>
                      <div className="hit-file">点击上方「扫描」重试</div>
                    </div>
                    <div className="hit-preview">{scanError}</div>
                  </div>
                )}
              </div>
              )}
            </div>
          );
        })
      )}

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
    </div>
  );
}
