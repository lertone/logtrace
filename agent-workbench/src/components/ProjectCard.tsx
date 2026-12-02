import { ArrowUpRight, FileCode2, FolderOpen, GitBranch, Trash2 } from "lucide-react";
import type { LedgerEntry, ProjectView } from "../lib/types";
import { timeAgo } from "../lib/format";
import { Sparkline } from "./Sparkline";

export function ProjectCard({
  project,
  entries,
  onOpenFolder,
  onInject,
  onProgress,
  onRemove,
}: {
  project: ProjectView;
  entries: LedgerEntry[];
  onOpenFolder: () => void;
  onInject: () => void;
  onProgress: () => void;
  onRemove: () => void;
}) {
  return (
    <article className="project-card">
      <div className="project-top">
        <div className="project-name">
          <span title={project.name}>{project.name}</span>
        </div>
        <div className="row" style={{ gap: 5 }}>
          {project.pendingProposals > 0 && (
            <span className="chip warn">{project.pendingProposals} 待审批</span>
          )}
          <span className={`chip ${project.guardInstalled ? "ok" : "muted"}`}>
            {project.guardInstalled ? "守卫已挂" : "无守卫"}
          </span>
          {project.containerWarning && (
            <span className="chip danger" title={project.containerWarning}>
              {project.containerBlocked ? "容器暂停" : "容器"}
            </span>
          )}
        </div>
      </div>

      <div className="project-meta">
        {project.isGit ? (
          <>
            <span className="chip accent">
              <GitBranch size={10} /> {project.branch || "git"}
            </span>
            <span className="chip muted mono">{project.currentVersion || "—"}</span>
            {project.dirty && (
              <span className="chip warn">
                <span className="dot warn" /> 有未提交变更
              </span>
            )}
          </>
        ) : (
          <span className="chip muted">非 Git 仓库</span>
        )}
      </div>

      <div className={`project-summary${project.lastSummary ? "" : " muted"}`}>
        {project.lastSummary || "尚无账本记录。向该项目注入记账契约后，Agent 会在工作结束时自动写入。"}
      </div>

      <Sparkline entries={entries} />

      <div className="project-foot">
        <div className="project-foot-meta">
          <span>{project.entryCount} 条</span>
          <span>·</span>
          <span>{project.injected.length} 文件</span>
          <span>·</span>
          <span>{project.lastActivity ? timeAgo(project.lastActivity) : "无活动"}</span>
        </div>
        <div className="project-actions">
          <button className="btn ghost sm" onClick={onOpenFolder} title="打开项目目录">
            <FolderOpen size={12} />
          </button>
          <button className="btn ghost sm" onClick={onInject} title="注入记账契约">
            <FileCode2 size={12} />
          </button>
          <button className="btn sm" onClick={onProgress}>
            折线 <ArrowUpRight size={12} />
          </button>
          <button
            className="btn ghost sm danger"
            onClick={onRemove}
            title="从账本移除这个项目（不删除磁盘文件）"
          >
            <Trash2 size={12} />
          </button>
        </div>
      </div>
    </article>
  );
}
