import { Clock3, Coins, FolderOpen } from "lucide-react";
import type { Snapshot } from "../lib/types";
import { fmtTokens, shortPath, timeAgo } from "../lib/format";

function fmtDuration(minutes: number): string {
  if (!minutes || minutes <= 0) return "—";
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = minutes / 60;
  if (hours < 24) return `${hours.toFixed(1)} 小时`;
  return `${(hours / 24).toFixed(1)} 天`;
}

export function Usage({
  snapshot,
  onOpenPath,
}: {
  snapshot: Snapshot;
  onOpenPath: (path: string) => void;
}) {
  const usage = snapshot.usage ?? [];
  const timing = snapshot.timing ?? [];
  const totalTokens = usage.reduce((sum, item) => sum + item.totalTokens, 0);
  const totalCalls = usage.reduce((sum, item) => sum + item.calls, 0);
  const unobserved = usage.reduce((sum, item) => sum + item.unobservedCalls, 0);
  const localTotal = snapshot.projects.reduce((sum, project) => sum + project.tokens, 0);
  const doneTodos = snapshot.todos.filter((todo) => todo.status === "done");
  const timingWithData = timing.filter((item) => item.doneTodos > 0);
  const overallAvg = timingWithData.length
    ? Math.round(
        timingWithData.reduce((sum, item) => sum + item.avgMinutes, 0) / timingWithData.length,
      )
    : 0;

  return (
    <div>
      <div className="toolbar">
        <div className="toolbar-left">
          <span className="chip violet">{fmtTokens(totalTokens)} tok</span>
          <span className="chip mono">{totalCalls} 次调用</span>
          {localTotal > 0 && (
            <span className="chip muted" title="Agent 会话日志里的本地计数，仅作参考">
              本地会话 {fmtTokens(localTotal)} tok
            </span>
          )}
          {unobserved > 0 && <span className="chip warn">{unobserved} 次未计量</span>}
          <span className="chip accent">
            <Clock3 size={11} /> 平均待办周期 {fmtDuration(overallAvg)}
          </span>
          <span className="chip muted">{doneTodos.length} 条已完成待办</span>
        </div>
      </div>

      <div className="section-head">
        <h2>按项目</h2>
        <span className="muted small">Token 与耗时都按项目归属，换 Agent 不清零</span>
      </div>

      {snapshot.projects.length === 0 ? (
        <div className="empty">
          <h3>还没有登记项目</h3>
          <p>登记项目并执行待办后，这里会显示每个项目的 Token 和待办周期。</p>
        </div>
      ) : (
        <div className="version-list">
          {snapshot.projects.map((project) => {
            const usageItem = usage.find(
              (item) => item.projectId === project.id || item.project === project.name,
            );
            const timingItem = timing.find(
              (item) => item.projectId === project.id || item.project === project.name,
            );
            return (
              <div className="version-row" key={project.id}>
                <div className="version-main">
                  <strong>{project.alias || project.name}</strong>
                  <span className="mono" title={project.path}>
                    <FolderOpen size={11} /> {shortPath(project.path, 64)}
                  </span>
                  <span>
                    {usageItem && usageItem.calls > 0
                      ? `${usageItem.calls} 次调用 · ${
                          usageItem.agents
                            .map((agent) => `${agent.agent} ${fmtTokens(agent.tokens)}`)
                            .join(" / ") || "Agent 未知"
                        }`
                      : project.tokens > 0
                        ? `本地会话记录 ${fmtTokens(project.tokens)} tok（${project.tokenSessions} 个会话，未经网关）`
                        : "未经过网关，暂无 Token 数据"}
                  </span>
                  <span>
                    {timingItem
                      ? `待办 ${timingItem.openTodos} 待处理 / ${timingItem.doingTodos} 进行中 / ${timingItem.doneTodos} 已完成 · 平均周期 ${fmtDuration(
                          timingItem.avgMinutes,
                        )}${
                          timingItem.lastDoneAt
                            ? ` · 最近完成 ${timeAgo(timingItem.lastDoneAt)}（${fmtDuration(
                                timingItem.lastMinutes,
                              )}）`
                            : ""
                        }`
                      : "暂无待办数据"}
                  </span>
                </div>
                <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                  {usageItem && usageItem.totalTokens > 0 ? (
                    <span className="chip violet">
                      <Coins size={11} /> {fmtTokens(usageItem.totalTokens)} tok
                    </span>
                  ) : project.tokens > 0 ? (
                    <span
                      className="chip muted"
                      title={`来自 ${project.tokenSessions} 个本地会话，未经网关，仅供参考`}
                    >
                      <Coins size={11} /> 本地 {fmtTokens(project.tokens)} tok
                    </span>
                  ) : (
                    <span className="chip muted">
                      <Coins size={11} /> — tok
                    </span>
                  )}
                  {usageItem && usageItem.unobservedCalls > 0 && (
                    <span className="chip warn">{usageItem.unobservedCalls} 次未计量</span>
                  )}
                  <span className="chip accent">
                    <Clock3 size={11} /> {fmtDuration(timingItem?.avgMinutes ?? 0)}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div className="section-head">
        <h2>口径</h2>
      </div>
      <div className="panel">
        <div className="panel-body muted small" style={{ lineHeight: 1.8, paddingTop: 10 }}>
          <div>
            <strong>Token：</strong>来自本地网关的请求级 usage，归属键是项目；换 Agent
            后继续累加到同一项目。上游没返回 usage 的请求记为「未计量」，不计入权威总量。
          </div>
          <div>
            <strong>本地会话：</strong>WorkBuddy、Cindy 等不经过网关的 Agent，会读取其本地会话日志里的
            token 计数并标为「本地」。它只作参考；同一项目同时有网关数据时，以网关为准。
          </div>
          <div>
            <strong>耗时：</strong>待办从创建到回写 done 的周期，直接从账本推导，不依赖 Agent
            自报；进行中的任务不计入平均值。
          </div>
          <div>
            <strong>数据位置：</strong>
            <button
              className="chip-btn"
              onClick={() => onOpenPath(snapshot.ledgerPath.replace(/[\\/][^\\/]+$/, ""))}
            >
              打开账本目录
            </button>
            （调用明细在 llm-calls.jsonl）。
          </div>
        </div>
      </div>
    </div>
  );
}
