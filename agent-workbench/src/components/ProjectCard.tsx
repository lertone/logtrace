import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  FileCode2,
  FolderOpen,
  GripVertical,
  LineChart,
  ListTodo,
  ShieldCheck,
  ShieldOff,
  Trash2,
} from "lucide-react";
import type { ProjectView } from "../lib/types";
import { shortPath } from "../lib/format";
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
  dragging = false,
  onOpen,
  onOpenFolder,
  onInject,
  onProgress,
  onRemove,
  onAddTodo,
}: {
  project: ProjectView;
  todoCount: number;
  dragging?: boolean;
  onOpen: () => void;
  onOpenFolder: () => void;
  onInject: () => void;
  onProgress: () => void;
  onRemove: () => void;
  onAddTodo: () => void;
}) {
  const guardOk = project.guardInstalled;
  const contractCount = project.injected.filter((i) => i.injected).length;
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

  const boxRef = useRef<HTMLDivElement>(null);
  const [rowSizes, setRowSizes] = useState<number[]>([chipDefs.length]);
  const chipKey = [
    guardOk,
    project.isGit,
    project.dirty,
    project.currentVersion,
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

  const rows: ReactNode[][] = [];
  let cursor = 0;
  for (const size of rowSizes) {
    rows.push(chipDefs.slice(cursor, cursor + size).map((c) => c.node));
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
            {row}
          </div>
        ))}
      </div>

      <div className="project-path" title={project.path}>
        {shortPath(project.path, 46)}
      </div>

      <p className={`project-summary${project.lastSummary ? "" : " muted"}`}>
        {project.lastSummary || "尚无账本记录。向该项目注入记账契约后，Agent 会在工作结束时自动写入。"}
      </p>

      {project.lastAgent && (
        <div
          className="row muted small"
          style={{ marginTop: 6, gap: 6, alignItems: "center" }}
          title={`上次接手：${project.lastAgent}`}
        >
          <AgentIcon
            id={project.lastAgentId || ""}
            name={project.lastAgent}
            size={16}
          />
          <span>上次接手：{project.lastAgent}</span>
        </div>
      )}

      <div className="project-actions-row">
        <button className="card-action" title="为该项目登记待办" onClick={stop(onAddTodo)}>
          <ListTodo size={12} /> 待办
        </button>
        <button className="card-action" title="打开项目目录" onClick={stop(onOpenFolder)}>
          <FolderOpen size={12} /> 目录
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