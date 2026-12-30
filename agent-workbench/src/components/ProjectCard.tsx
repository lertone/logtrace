import { Fragment, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  Coins,
  FileCode2,
  FolderOpen,
  GripVertical,
  LineChart,
  ListTodo,
  Pencil,
  ShieldCheck,
  ShieldOff,
  Timer,
  Trash2,
} from "lucide-react";
import type { DetectedAgent, ProjectTiming, ProjectUsage, ProjectView } from "../lib/types";
import { fmtDuration, fmtTokens, shortPath } from "../lib/format";
import { AgentIcon } from "./AgentIcon";

function abbrOf(project: ProjectView): string {
  const label = project.alias || project.name;
  const parts = label.split(/[\s_-]+/).filter(Boolean);
  if (parts.length > 1) {
    return parts
      .slice(0, 2)
      .map((part) => part[0])
      .join("")
      .toUpperCase();
  }
  return label.slice(0, 2);
}

export function ProjectCard({
  project,
  todoCount,
  running,
  failed,
  agents,
  assigning,
  onAssign,
  usage,
  timing,
  dragging = false,
  onOpen,
  onOpenFolder,
  onInject,
  onProgress,
  onRemove,
  onAddTodo,
  onRename,
}: {
  project: ProjectView;
  todoCount: number;
  running: number;
  failed: number;
  agents: DetectedAgent[];
  assigning: boolean;
  onAssign: (agent: string) => void;
  usage?: ProjectUsage;
  timing?: ProjectTiming;
  dragging?: boolean;
  onOpen: () => void;
  onOpenFolder: () => void;
  onInject: () => void;
  onProgress: () => void;
  onRemove: () => void;
  onAddTodo: () => void;
  onRename: () => void;
}) {
  const guardOk = project.guardInstalled;
  const contractCount = project.injected.filter((i) => i.injected).length;
  const tokenCount = usage && usage.totalTokens > 0 ? usage.totalTokens : project.tokens;
  const tokenSource =
    usage && usage.totalTokens > 0
      ? usage.nativeTokens ? "含本地会话用量" : "网关记录"
      : project.tokens > 0
        ? "本地会话，仅供参考"
        : "尚未统计到 Token 消耗";
  const avgMinutes = timing?.avgMinutes ?? 0;
  const sessionMinutes = timing?.sessionMinutes ?? 0;
  const ledgerMinutes = timing?.ledgerMinutes ?? 0;
  const todayMinutes = timing?.todayMinutes ?? 0;
  const workMinutes = todayMinutes > 0 ? todayMinutes : sessionMinutes > 0 ? sessionMinutes : ledgerMinutes;
  const timeLabel =
    todayMinutes > 0
      ? `今日 ${fmtDuration(todayMinutes)}`
      : sessionMinutes > 0
        ? `用时 ${fmtDuration(sessionMinutes)}`
        : ledgerMinutes > 0
          ? `用时 ~${fmtDuration(ledgerMinutes)}`
          : avgMinutes > 0
            ? `周期 ${fmtDuration(avgMinutes)}`
            : "用时 —";
  const timeHint =
    todayMinutes > 0
      ? `今天活跃 ${fmtDuration(todayMinutes)}${sessionMinutes > 0 ? ` · 本地会话累计 ${fmtDuration(sessionMinutes)}` : ""}`
      : sessionMinutes > 0
        ? `本地 Agent 会话累计 ${fmtDuration(sessionMinutes)}（${timing?.sessionCount ?? 0} 个会话）`
        : ledgerMinutes > 0
          ? `Agent 会话日志不可读，按账本记录节奏估算约 ${fmtDuration(ledgerMinutes)}`
          : avgMinutes > 0
            ? `已完成 ${timing?.doneTodos ?? 0} 条待办 · 平均周期 ${fmtDuration(avgMinutes)}`
            : "暂无会话或待办周期；导入的 Git 历史不计入用时";
  const stop = (fn: () => void) => (event: React.MouseEvent) => {
    event.stopPropagation();
    fn();
  };

  // 重要信息在前：未提交 → 守卫 → 版本号。
  const chipDefs: { key: string; node: ReactNode }[] = [];
  if (project.isGit && project.dirty) {
    chipDefs.push({
      key: "dirty",
      node: <span className="chip warn">未提交</span>,
    });
  }
  chipDefs.push({
    key: "guard",
    node: (
      <span
        className={`chip icon-only ${guardOk ? "ok" : "danger"}`}
        title={guardOk ? "守卫已安装" : "守卫未安装"}
      >
        {guardOk ? <ShieldCheck size={11} /> : <ShieldOff size={11} />}
      </span>
    ),
  });
  if (project.isGit) {
    chipDefs.push({
      key: "version",
      node: <span className="chip muted mono">{project.currentVersion || "—"}</span>,
    });
  } else {
    chipDefs.push({
      key: "nogit",
      node: <span className="chip muted">非 Git 仓库</span>,
    });
  }
  chipDefs.push({
    key: "tokens",
    node: (
      <span
        className={`chip mono ${tokenCount > 0 ? "violet" : "muted"}`}
        title={`${fmtTokens(tokenCount)} Token · ${tokenSource}`}
      >
        <Coins size={10} /> {tokenCount > 0 ? fmtTokens(tokenCount) : "0"} tok
      </span>
    ),
  });
  chipDefs.push({
    key: "time",
    node: (
      <span
        className={`chip mono${workMinutes > 0 || avgMinutes > 0 ? "" : " muted"}`}
        title={timeHint}
      >
        <Timer size={10} /> {timeLabel}
      </span>
    ),
  });

  const boxRef = useRef<HTMLDivElement>(null);
  const [rowSizes, setRowSizes] = useState<number[]>([chipDefs.length]);
  const chipKey = [
    guardOk,
    project.isGit,
    project.dirty,
    project.currentVersion,
    tokenCount,
    avgMinutes,
    workMinutes,
    chipDefs.map((c) => c.key).join(","),
  ].join("|");

  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const measure = () => {
      const els = Array.from(box.querySelectorAll<HTMLElement>(".chip"));
      if (els.length === 0) return;
      const gap = 6;
      const widths = els.map((el) => el.getBoundingClientRect().width);
      const total = widths.reduce((a, b) => a + b, 0) + gap * (widths.length - 1);
      const avail = box.getBoundingClientRect().width;
      let next: number[];
      if (total <= avail || widths.length === 1) {
        next = [widths.length];
      } else {
        const widthOf = (count: number) =>
          widths.slice(0, count).reduce((a, b) => a + b, 0) + gap * Math.max(0, count - 1);
        let first = Math.floor(widths.length / 2);
        while (first > 1 && widthOf(first) > avail) first--;
        next = [first, widths.length - first];
      }
      setRowSizes((prev) =>
        prev.length === next.length && prev.every((v, i) => v === next[i]) ? prev : next,
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, [chipKey]);

  const rows: { key: string; node: ReactNode }[][] = [];
  let cursor = 0;
  for (const size of rowSizes) {
    rows.push(chipDefs.slice(cursor, cursor + size));
    cursor += size;
  }

  return (
    <article
      className={`project-card${dragging ? " is-dragging" : ""}`}
      data-project-id={project.id}
      draggable={false}
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onOpen();
        }
      }}
      title="进入项目"
    >
      <div className="project-top">
        <div className="project-name">
          <span className="project-abbr">{abbrOf(project)}</span>
          <span className="project-title">{project.alias || project.name}</span>
        </div>
        <div className="project-counts">
          <span>{project.entryCount} 条</span>
          <span>·</span>
          <span>{contractCount} 契约</span>
          <span>·</span>
          <span>{todoCount} 待办</span>
          <span className="project-grip" title="长按拖动排序" aria-hidden="true">
            <GripVertical size={12} />
          </span>
        </div>
      </div>

      <div className="project-tags" ref={boxRef}>
        {rows.map((row, index) => (
          <div className="project-tags-row" key={index}>
            {row.map((chip) => (
              <Fragment key={chip.key}>{chip.node}</Fragment>
            ))}
          </div>
        ))}
      </div>

      <div className="project-path" title={project.path}>
        {shortPath(project.path, 46)}
      </div>

      <p className={`project-summary${project.lastSummary ? "" : " muted"}`}>
        {project.lastSummary || "尚无账本记录。向该项目注入记账契约后，Agent 会在工作结束时自动写入。"}
      </p>

      <div className="project-executor" onClick={event => event.stopPropagation()}>
        <span>执行</span>
        {project.executorAgent && <AgentIcon id={project.executorAgent} name={project.executorAgent} size={15} />}
        <select aria-label={`${project.alias || project.name} 执行 Agent`} value={project.executorAgent || ""}
          disabled={assigning} onChange={event => onAssign(event.target.value)}>
          <option value="">自动分配</option>
          {project.executorAgent && !agents.some(agent => agent.id === project.executorAgent) &&
            <option value={project.executorAgent} disabled>{project.executorAgent}（未检测到）</option>}
          {agents.map(agent => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
        </select>
        {!!running && <span className="chip ok">{running} 执行中</span>}
        {!!failed && <span className="chip danger">{failed} 失败</span>}
        {!running && !failed && project.lastAgent && <span className="project-last-agent">上次：{project.lastAgent}</span>}
      </div>

      <div className="project-actions-row">
        <button className="card-action" title="为该项目登记待办" onClick={stop(onAddTodo)}>
          <ListTodo size={12} /> 待办
        </button>
        <button className="card-action" title="打开项目目录" onClick={stop(onOpenFolder)}>
          <FolderOpen size={12} /> 目录
        </button>
        <button
          className="card-action"
          title="修改显示名与备注，不改磁盘目录"
          onClick={stop(onRename)}
        >
          <Pencil size={12} /> 改名
        </button>
        <button className="card-action" title="注入记账契约" onClick={stop(onInject)}>
          <FileCode2 size={12} /> 注入
        </button>
        <button className="card-action" title="查看折线与进度" onClick={stop(onProgress)}>
          <LineChart size={12} /> 折线
        </button>
        <button className="card-action danger" title="移除项目面板（不删文件）" onClick={stop(onRemove)}>
          <Trash2 size={12} /> 移除
        </button>
      </div>
    </article>
  );
}
