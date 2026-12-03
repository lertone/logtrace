import {
  ArrowUpRight,
  FileCode2,
  FolderOpen,
  GitBranch,
  MessageSquare,
  ShieldCheck,
  ShieldOff,
  Trash2,
} from "lucide-react";
import type { LedgerEntry, ProjectView } from "../lib/types";
import { fmtTokens, timeAgo } from "../lib/format";
import { Sparkline } from "./Sparkline";

export function ProjectCard({
  project,
  entries,
  onOpenFolder,
  onInject,
  onProgress,
  onRemove,
  onConversations,
}: {
  project: ProjectView;
  entries: LedgerEntry[];
  onOpenFolder: () => void;
  onInject: () => void;
  onProgress: () => void;
  onRemove: () => void;
  onConversations: () => void;
}) {
  return (
    <article className="project-card">
      <div className="project-top">
        <div className="project-name">
          <span title={project.alias ? `${project.alias}（${project.name}）` : project.name}>
            {project.alias || project.name}
          </span>
        </div>
        <div className="row" style={{ gap: 5 }}>
          {project.pendingProposals > 0 && (
            <span className="chip warn">{project.pendingProposals} 待审批</span>
          )}
          <span
            className={`chip guard-strong ${project.guardInstalled ? "ok" : "danger"}`}
          >
            {project.guardInstalled ? (
              <>
                <ShieldCheck size={11} /> 守卫已安装
              </>
            ) : (
              <>
                <ShieldOff size={11} /> 守卫未安装
              </>
            )}
          </span>
          <span
            className={`chip ${project.injected.some((i) => i.injected) ? "accent" : "warn"}`}
            title="记账契约是否已写入这个项目的 Agent 指令文件"
          >
            {project.injected.some((i) => i.injected)
              ? `契约 ${project.injected.filter((i) => i.injected).length} 文件`
              : "契约缺失"}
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
        <span
          className={`chip ${project.tokens > 0 ? "violet" : "muted"}`}
          title={
            project.tokens > 0
              ? `来自 ${project.tokenSessions} 个本地 Agent 会话的 token 计数`
              : "本地 Agent 会话里还没有可读的 token 计数"
          }
        >
          {fmtTokens(project.tokens)} tok
        </span>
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
          <button
            className="btn ghost sm"
            onClick={onConversations}
            title="把该项目的本地 Agent 会话与账本整合成 Markdown"
          >
            <MessageSquare size={12} />
          </button>
          <button className="btn sm" onClick={onProgress}>
            折线 <ArrowUpRight size={12} />
          </button>
          <button
            className="btn ghost sm danger"
            onClick={onRemove}
            title="移入项目垃圾桶：4 秒内可撤回，之后目录进系统回收站并删除账本历史"
          >
            <Trash2 size={12} />
          </button>
        </div>
      </div>
    </article>
  );
}
