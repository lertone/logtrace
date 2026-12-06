import { useEffect, useRef, useState } from "react";
import { Clock3, Coins, FolderOpen } from "lucide-react";
import type { Snapshot, UsagePoint } from "../lib/types";
import { api, errText } from "../lib/api";
import { useDialog } from "../components/Dialog";
import { fmtDuration, fmtTokens, timeAgo } from "../lib/format";

function UsageBars({ points }: { points: UsagePoint[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; left: number } | null>(null);
  const recent = points.slice(-30);

  useEffect(() => {
    const node = ref.current;
    if (node) node.scrollLeft = node.scrollWidth;
  }, [recent.length]);

  if (recent.length === 0) {
    return <div className="usage-bars usage-bars-empty" aria-hidden />;
  }

  const max = Math.max(1, ...recent.map((point) => point.tokens));

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    const node = ref.current;
    if (!node || node.scrollWidth <= node.clientWidth) return;
    drag.current = { x: event.clientX, left: node.scrollLeft };
    node.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const node = ref.current;
    const start = drag.current;
    if (!node || !start) return;
    node.scrollLeft = start.left - (event.clientX - start.x);
  };
  const endDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    drag.current = null;
    const node = ref.current;
    if (node?.hasPointerCapture(event.pointerId)) {
      node.releasePointerCapture(event.pointerId);
    }
  };

  return (
    <div
      className="usage-bars"
      ref={ref}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      title="按住拖动查看更早的用量"
    >
      {recent.map((point) => (
        <span
          key={point.date}
          className={`bar${point.tokens > 0 ? "" : " zero"}`}
          style={{
            height: `${Math.max(2, Math.round((point.tokens / max) * 100))}%`,
          }}
          title={`${point.date} · ${fmtTokens(point.tokens)} tok · ${point.calls} 次调用`}
        />
      ))}
    </div>
  );
}

export function Usage({
  snapshot,
  onOpenPath,
  notify,
  refresh,
}: {
  snapshot: Snapshot;
  onOpenPath: (path: string) => void;
  notify: (kind: "ok" | "error" | "info", message: string) => void;
  refresh: () => Promise<void>;
}) {
  const dialog = useDialog();
  const [hijackBusy, setHijackBusy] = useState(false);
  const usage = snapshot.usage ?? [];
  const timing = snapshot.timing ?? [];
  const totalTokens = usage.reduce((sum, item) => sum + item.totalTokens, 0);
  const totalCalls = usage.reduce((sum, item) => sum + item.calls, 0);
  const unobserved = usage.reduce((sum, item) => sum + item.unobservedCalls, 0);
  const localTotal = snapshot.projects.reduce((sum, project) => sum + project.tokens, 0);
  const gatewayOn = snapshot.config.gatewayEnabled;
  const doneTodos = snapshot.todos.filter((todo) => todo.status === "done");
  const timingWithData = timing.filter((item) => item.doneTodos > 0);
  const overallAvg = timingWithData.length
    ? Math.round(
        timingWithData.reduce((sum, item) => sum + item.avgMinutes, 0) / timingWithData.length,
      )
    : 0;
  const totalSessionMinutes = timing.reduce((sum, item) => sum + item.sessionMinutes, 0);
  const totalSessionCount = timing.reduce((sum, item) => sum + item.sessionCount, 0);
  const hijack = snapshot.gatewayHijack;

  const toggleHijack = async () => {
    const enabling = !hijack.enabled;
    const ok = await dialog.confirm({
      title: enabling ? "开启网关接管" : "恢复 Agent 配置",
      message: enabling
        ? "将把 Claude Code / OpenCode / Codex 的 Base URL 改到 Log Trace 网关，并保留密钥与模型；修改前备份，可随时恢复。继续？"
        : "将恢复接管前的 Base URL。继续？",
      confirmText: enabling ? "开启" : "恢复",
      danger: !enabling,
    });
    if (!ok) return;
    setHijackBusy(true);
    try {
      const status = enabling
        ? await api.gatewayHijackEnable(snapshot.config.gatewayPort)
        : await api.gatewayHijackDisable();
      notify(
        status.enabled ? "ok" : "info",
        status.enabled
          ? `已接管 ${status.entries} 处 Base URL；新会话生效`
          : "已恢复原始 Base URL",
      );
      await refresh();
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setHijackBusy(false);
    }
  };

  return (
    <div className="usage-page">
      <div className="stat-strip usage-stats">
        <div className="stat-seg">
          <span
            className="stat-label"
            style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}
          >
            网关 Token
            <button
              className="chip-btn"
              onClick={toggleHijack}
              disabled={hijackBusy}
              title={
                hijack.enabled
                  ? "恢复 Claude Code / OpenCode / Codex 的原始 Base URL"
                  : "自动把 Agent 的 Base URL 指向本机网关"
              }
            >
              {hijackBusy ? "处理中…" : hijack.enabled ? "关闭接管" : "开启接管"}
            </button>
          </span>
          <span className="stat-num">{fmtTokens(totalTokens)}</span>
          <span className="stat-seg-foot">
            {hijack.enabled
              ? `已接管 ${hijack.entries} 处 Agent 配置`
              : totalCalls > 0
                ? `${totalCalls} 次调用`
                : gatewayOn
                  ? "还没有请求经过本地网关"
                  : "网关已关闭，不产生数据"}
          </span>
        </div>
        <div className="stat-seg">
          <span className="stat-label">本地会话</span>
          <span className="stat-num">{fmtTokens(localTotal)}</span>
          <span className="stat-seg-foot">
            {localTotal > 0 ? "未经网关，仅作参考" : "还没有可读的本地会话日志"}
          </span>
        </div>
        <div className="stat-seg">
          <span className="stat-label">平均待办周期</span>
          <span className="stat-num">{fmtDuration(overallAvg)}</span>
          <span className="stat-seg-foot">
            {doneTodos.length > 0
              ? `${doneTodos.length} 条已完成待办`
              : "完成第一条待办后才有数据"}
          </span>
        </div>
        <div className="stat-seg">
          <span className="stat-label">项目处理时间</span>
          <span className="stat-num">{fmtDuration(totalSessionMinutes)}</span>
          <span className="stat-seg-foot">
            {totalSessionCount > 0
              ? `${totalSessionCount} 个本地会话累计`
              : "还没有可读的本地会话"}
          </span>
        </div>
      </div>

      <div className="usage-scroll">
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
        <div className="usage-list">
          {snapshot.projects.map((project) => {
            const usageItem = usage.find(
              (item) => item.projectId === project.id || item.project === project.name,
            );
            const timingItem = timing.find(
              (item) => item.projectId === project.id || item.project === project.name,
            );
            const agentLine =
              usageItem && usageItem.calls > 0
                ? `网关 ${usageItem.calls} 次 · ${
                    usageItem.agents
                      .map((agent) => `${agent.agent} ${fmtTokens(agent.tokens)}`)
                      .join(" / ") || "Agent 未知"
                  }`
                : project.tokens > 0
                  ? `本地会话 ${fmtTokens(project.tokens)} tok · ${project.tokenSessions} 个会话（未经网关）`
                  : "未经过网关，暂无 Token 数据";
            const timingLine = timingItem
              ? `项目处理 ${fmtDuration(timingItem.sessionMinutes)}（${timingItem.sessionCount} 个会话） · 待办 ${timingItem.openTodos} 未开始 / ${timingItem.doingTodos} 进行中 / ${
                  timingItem.doneTodos
                } 已完成 · 平均周期 ${fmtDuration(timingItem.avgMinutes)}${
                  timingItem.lastDoneAt
                    ? ` · 最近完成 ${timeAgo(timingItem.lastDoneAt)}（${fmtDuration(
                        timingItem.lastMinutes,
                      )}）`
                    : ""
                }`
              : "暂无待办数据";
            const maxAgentTokens = Math.max(
              1,
              ...(usageItem?.agents.map((agent) => agent.tokens) ?? [0]),
            );
            const tokenDisplay =
              usageItem && usageItem.totalTokens > 0
                ? fmtTokens(usageItem.totalTokens)
                : project.tokens > 0
                  ? `本地 ${fmtTokens(project.tokens)}`
                  : "—";
            const lastActivity = usageItem?.lastAt || timingItem?.lastSessionAt || "";
            const hasSeries = (usageItem?.series?.length ?? 0) > 0;

            return (
              <div
                className={`usage-card${hasSeries ? "" : " no-chart"}`}
                key={project.id}
              >
                <div className="usage-card-main">
                  <div className="usage-card-top">
                    <strong>{project.alias || project.name}</strong>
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
                  </div>
                  <button
                    className="usage-path"
                    title={project.path}
                    onClick={() => onOpenPath(project.path)}
                  >
                    <FolderOpen size={11} />
                    <span>{project.path}</span>
                  </button>
                  <div className="usage-card-stats">
                    <div className="usage-stat">
                      <span className="k">Token</span>
                      <span className="v">{tokenDisplay}</span>
                    </div>
                    <div className="usage-stat">
                      <span className="k">项目处理</span>
                      <span className="v">
                        {timingItem ? fmtDuration(timingItem.sessionMinutes) : "—"}
                      </span>
                    </div>
                    <div className="usage-stat">
                      <span className="k">待办</span>
                      <span className="v">
                        {timingItem
                          ? `${timingItem.doneTodos} 完成 · ${timingItem.openTodos} 待开始`
                          : "—"}
                      </span>
                    </div>
                    <div className="usage-stat">
                      <span className="k">最近活动</span>
                      <span className="v">
                        {lastActivity ? timeAgo(lastActivity) : "—"}
                      </span>
                    </div>
                  </div>
                  {usageItem && usageItem.agents.length > 0 && (
                    <div className="usage-agents">
                      {usageItem.agents.slice(0, 5).map((agent) => (
                        <div className="usage-agent-row" key={agent.agent}>
                          <span>{agent.agent}</span>
                          <span className="usage-agent-bar">
                            <i
                              style={{
                                width: `${Math.round(
                                  (agent.tokens / maxAgentTokens) * 100,
                                )}%`,
                              }}
                            />
                          </span>
                          <span>{fmtTokens(agent.tokens)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="usage-line">
                    <span className="usage-line-text" title={agentLine}>
                      {agentLine}
                    </span>
                  </div>
                  <div className="usage-line">
                    <Clock3 size={11} />
                    <span className="usage-line-text" title={timingLine}>
                      {timingLine}
                    </span>
                  </div>
                </div>
                {hasSeries && (
                  <div className="usage-card-chart">
                    <span className="usage-chart-label">近 30 天</span>
                    <UsageBars points={usageItem?.series ?? []} />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <div className="section-head">
        <h2>口径</h2>
      </div>
      <div className="panel">
        <div className="panel-body usage-notes">
          <div>
            <strong>怎么才会有数据</strong>
            这是四个独立来源：网关 Token 需要 Agent 的 Base URL 指向本机网关；本地会话直接读
            Agent 的本地日志；平均待办周期需要至少一条回写 done 的待办；未计量只统计网关请求里
            上游没返回 usage 的调用。所以不经过网关时，只有「本地会话」会有数字。
          </div>
          <div>
            <strong>项目处理时间</strong>
            本地 Agent 会话日志的「创建 → 最后写入」时长之和，按项目目录归属；它不是待办周期，
            也不是项目存在时长。视频/图片类会话无法计时，只统计有独立会话文件的 Agent。
          </div>
          <div>
            <strong>未计量调用</strong>
            当前 {unobserved} 次。只有请求经过网关、但上游没有返回 usage 时才会计数。
          </div>
          <div>
            <strong>Token</strong>
            来自本地网关的请求级 usage，按项目归属；上游没返回 usage 的请求记为「未计量」，
            不计入权威总量。
          </div>
          <div>
            <strong>本地会话</strong>
            WorkBuddy、Cindy 等不经过网关的 Agent，读取本地会话日志里的计数并标为「本地」，
            只作参考；有网关数据时以网关为准。
          </div>
          <div>
            <strong>耗时</strong>
            待办从创建到回写 done 的周期，直接从账本推导；进行中的任务不计入平均值。
          </div>
          <div>
            <strong>数据位置</strong>
            <button
              className="chip-btn"
              onClick={() => onOpenPath(snapshot.ledgerPath.replace(/[\\/][^\\/]+$/, ""))}
            >
              打开账本目录
            </button>
            调用明细在 llm-calls.jsonl。
          </div>
        </div>
      </div>
      </div>
    </div>
  );
}