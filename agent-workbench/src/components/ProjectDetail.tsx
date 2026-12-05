import { ChevronLeft, FolderOpen } from "lucide-react";
import type { ProjectView, Snapshot } from "../lib/types";
import { shortPath } from "../lib/format";
import { Progress } from "../pages/Progress";
import { GithubPanel } from "./GithubPanel";
import { AgentIcon } from "./AgentIcon";

export function ProjectDetail({
  project,
  snapshot,
  onBack,
  onOpenPath,
  notify,
}: {
  project: ProjectView;
  snapshot: Snapshot;
  onBack: () => void;
  onOpenPath: (path: string) => void;
  notify: (kind: "ok" | "error" | "info", message: string) => void;
}) {
  return (
    <div>
      <div className="detail-page-bar">
        <button className="btn ghost sm" onClick={onBack}>
          <ChevronLeft size={13} /> 返回项目
        </button>
        <span className="detail-page-crumb">项目详情</span>
        <span className="detail-page-name"
          title={project.alias ? `${project.alias}（${project.name}）` : project.name}
        >
          {project.alias || project.name}
        </span>
        {project.lastAgent && (
          <span className="chip muted" title={`上次接手：${project.lastAgent}`}>
            <AgentIcon id={project.lastAgentId || ""} name={project.lastAgent} size={14} />
            {project.lastAgent}
          </span>
        )}
        <span className="detail-page-path" title={project.path}>
          {shortPath(project.path, 72)}
        </span>
        <span className="detail-page-open">
          <GithubPanel project={project} notify={notify} />
        </span>
        <button
          className="btn ghost sm"
          onClick={() => onOpenPath(project.path)}
          title="打开项目目录"
        >
          <FolderOpen size={12} /> 打开目录
        </button>
      </div>

      <Progress
        embedded
        snapshot={snapshot}
        selectedProjectId={project.id}
        onSelectProject={() => {}}
        onOpenPath={onOpenPath}
        notify={notify}
      />
    </div>
  );
}