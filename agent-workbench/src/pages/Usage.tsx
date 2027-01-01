import { useMemo, useState } from "react";
import {
  Activity,
  ChevronDown,
  Clock3,
  Coins,
  Database,
  FolderOpen,
  Gauge,
  Search,
} from "lucide-react";
import type {
  AppNotification,
  Snapshot,
  UsageAgentRow,
  UsageLedger,
  UsageSessionRow,
  UsageSourceRow,
} from "../lib/types";
import { AgentIcon } from "../components/AgentIcon";

function compact(n: number): string {
  if (Math.abs(n) >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (Math.abs(n) >= 1000) return `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k`;
  return String(n);
}

function fmtMinutes(minutes: number): string {
  if (!minutes || minutes <= 0) return "—";
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest > 0 ? `${hours} 小时 ${rest} 分` : `${hours} 小时`;
}

function fmtTime(iso: string): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso.slice(0, 16).replace("T", " ");
  const now = new Date();
  const sameYear = date.getFullYear() === now.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  const hh = String(date.getHours()).padStart(2, "0");
  const mi = String(date.getMinutes()).padStart(2, "0");
  return sameYear ? `${mm}-${dd} ${hh}:${mi}` : `${date.getFullYear()}-${mm}-${dd} ${hh}:${mi}`;
}

const SOURCE_LABEL: Record<string, string> = {
  native: "本地日志实测",
  gateway: "网关实测",
  estimate: "文本粗估",
  unmetered: "未计量",
};

const SOURCE_CLASS: Record<string, string> = {
  native: "is-native",
  gateway: "is-gateway",
  estimate: "is-estimate",
  unmetered: "is-unmetered",
};

function SourceBadge({ id }: { id: string }) {
  return (
    <span className={`ul-badge ${SOURCE_CLASS[id] ?? ""}`}>
      {SOURCE_LABEL[id] ?? id}
    </span>
  );
}

function AgentCell({ agent }: { agent: UsageAgentRow }) {
  return (
    <span className="ul-agent-cell">
      <AgentIcon id={agent.agentId || agent.agent} name={agent.agent} size={20} />
      <span className="ul-agent-name">{agent.agent}</span>
    </span>
  );
}

function EmptyLedger() {
  return (
    <div className="ul-empty">
      <Database size={22} />
      <strong>还没有可统计的用量</strong>
      <span>
        打开一次 Agent 对话或让请求经过本地网关后，这里会按来源汇总 token 与耗时。
      </span>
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
  void notify;
  void refresh;
  void onOpenPath;
  const ledger: UsageLedger | undefined = snapshot.usageLedger;
  const [rangeDays, setRangeDays] = useState(30);
  const [sourceFilter, setSourceFilter] = useState("all");
  const [sessionQuery, setSessionQuery] = useState("");
  const [showCalls, setShowCalls] = useState(false);

  const daily = useMemo(() => {
    const rows = ledger?.daily ?? [];
    return rows.slice(-rangeDays);
  }, [ledger, rangeDays]);
  const dailyMax = useMemo(
    () => Math.max(1, ...daily.map((row) => row.tokens)),
    [daily],
  );

  const agents = ledger?.agents ?? [];
  const models = ledger?.models ?? [];
  const projects = ledger?.projects ?? [];
  const sessions = ledger?.sessions ?? [];
  const recent = ledger?.recent ?? [];
  const sources = ledger?.sources ?? [];

  const filteredSessions = useMemo(() => {
    const keyword = sessionQuery.trim().toLowerCase();
    return sessions
      .filter((session) => {
        if (sourceFilter === "all") return true;
        if (sourceFilter === "unmetered") return session.source === "unmetered";
        return session.source === sourceFilter;
      })
      .filter((session) => {
        if (!keyword) return true;
        return `${session.title} ${session.agent} ${session.project} ${session.model} ${session.cwd}`
          .toLowerCase()
          .includes(keyword);
      })
      .slice(0, 80);
  }, [sessions, sourceFilter, sessionQuery]);

  const filteredRecent = useMemo(() => {
    if (sourceFilter === "all") return recent;
    return recent.filter((call) => call.source === sourceFilter);
  }, [recent, sourceFilter]);

  if (!ledger || (ledger.totalTokens === 0 && ledger.totalSessions === 0 && ledger.totalCalls === 0)) {
    return (
      <div className="usage-page ul-page">
        <EmptyLedger />
      </div>
    );
  }

  const sourceNote = (row: UsageSourceRow) => row.note;

  return (
    <div className="usage-page ul-page">
      <section className="ul-hero">
        <div className="ul-hero-main">
          <span className="ul-eyebrow">TOKEN 总量（实测 + 估算）</span>
          <strong className="ul-total">{compact(ledger.totalTokens)}</strong>
          <div className="ul-hero-split">
            <span>
              <i className="ul-dot is-native" /> 实测 {compact(ledger.observedTokens)}
            </span>
            <span>
              <i className="ul-dot is-estimate" /> 估算 {compact(ledger.estimatedTokens)}
            </span>
            <span>
              <i className="ul-dot is-unmetered" /> 未计量会话 {ledger.unmeteredSessions}
            </span>
          </div>
          <p className="ul-hero-hint">
            输入 {compact(ledger.inputTokens)} · 输出 {compact(ledger.outputTokens)} · 缓存读{" "}
            {compact(ledger.cacheReadTokens)} · 缓存写 {compact(ledger.cacheWriteTokens)}
          </p>
        </div>
        <div className="ul-stat-grid">
          <div className="ul-stat">
            <span className="ul-stat-icon">
              <Activity size={15} />
            </span>
            <strong>{fmtMinutes(ledger.activeMinutes)}</strong>
            <span>本地会话活跃时长</span>
          </div>
          <div className="ul-stat">
            <span className="ul-stat-icon">
              <Gauge size={15} />
            </span>
            <strong>{fmtMinutes(Math.round(ledger.gatewayLatencyMs / 60000))}</strong>
            <span>网关请求累计耗时</span>
          </div>
          <div className="ul-stat">
            <span className="ul-stat-icon">
              <Coins size={15} />
            </span>
            <strong>{ledger.totalCalls}</strong>
            <span>模型调用次数</span>
          </div>
          <div className="ul-stat">
            <span className="ul-stat-icon">
              <Clock3 size={15} />
            </span>
            <strong>{ledger.totalSessions}</strong>
            <span>本地会话数</span>
          </div>
        </div>
      </section>

      <section className="ul-sources">
        {sources.map((source) => (
          <button
            key={source.id}
            type="button"
            className={`ul-source-card${sourceFilter === source.id ? " is-active" : ""}${
              sourceFilter === "all" ? "" : sourceFilter === source.id ? "" : " is-dim"
            }`}
            onClick={() => setSourceFilter((current) => (current === source.id ? "all" : source.id))}
            title={sourceNote(source)}
          >
            <span className="ul-source-head">
              <i className={`ul-dot ${SOURCE_CLASS[source.id] ?? ""}`} />
              <strong>{source.label}</strong>
              {sourceFilter === source.id ? <em>筛选中</em> : null}
            </span>
            <span className="ul-source-value">{compact(source.tokens)} tok</span>
            <span className="ul-source-meta">
              {source.sessions > 0 ? `${source.sessions} 个会话 · ` : ""}
              {source.calls} 次调用
            </span>
            <span className="ul-source-note">{source.note}</span>
          </button>
        ))}
      </section>

      <section className="ul-card">
        <header className="ul-card-head">
          <div>
            <strong>每日 Token 趋势</strong>
            <span>实测与估算分开堆叠，悬停查看当天数值</span>
          </div>
          <div className="ul-seg">
            {[7, 30, 60].map((days) => (
              <button
                key={days}
                type="button"
                className={rangeDays === days ? "is-active" : ""}
                onClick={() => setRangeDays(days)}
              >
                {days} 天
              </button>
            ))}
          </div>
        </header>
        <div className="ul-bars" role="img" aria-label="每日 Token 趋势">
          {daily.map((row) => {
            const height = Math.max(2, Math.round((row.tokens / dailyMax) * 100));
            const observedH = row.tokens > 0 ? (row.observedTokens / row.tokens) * 100 : 0;
            return (
              <div
                className="ul-bar-col"
                key={row.date}
                title={`${row.date}\n实测 ${compact(row.observedTokens)} · 估算 ${compact(
                  row.estimatedTokens,
                )} · ${row.calls} 次调用`}
              >
                <div className="ul-bar-track">
                  <div className="ul-bar" style={{ height: `${height}%` }}>
                    <i
                      className="ul-bar-est"
                      style={{ height: `${Math.max(0, 100 - observedH)}%` }}
                    />
                  </div>
                </div>
                <span>{row.date.slice(5)}</span>
              </div>
            );
          })}
        </div>
      </section>

      <div className="ul-two">
        <section className="ul-card">
          <header className="ul-card-head">
            <div>
              <strong>按 Agent</strong>
              <span>实测与估算分别列出，来源标签可对照上方说明</span>
            </div>
          </header>
          {agents.length === 0 ? (
            <div className="ul-empty-inline">暂无 Agent 用量</div>
          ) : (
            <div className="ul-table">
              <div className="ul-row ul-row-head ul-row-agent">
                <span>Agent</span>
                <span>Token</span>
                <span>实测 / 估算</span>
                <span>会话 / 调用</span>
                <span>时长</span>
              </div>
              {agents.map((agent) => (
                <div className="ul-row ul-row-agent" key={`${agent.agentId}-${agent.agent}`}>
                  <AgentCell agent={agent} />
                  <span className="ul-num">{compact(agent.tokens)}</span>
                  <span className="ul-split-cell">
                    <b>{compact(agent.observedTokens)}</b>
                    {agent.estimatedTokens > 0 ? (
                      <em>估算 {compact(agent.estimatedTokens)}</em>
                    ) : null}
                  </span>
                  <span className="ul-muted">
                    {agent.sessions} / {agent.calls}
                  </span>
                  <span className="ul-muted">{fmtMinutes(agent.minutes)}</span>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="ul-card">
          <header className="ul-card-head">
            <div>
              <strong>按模型</strong>
              <span>本地日志与网关实测的模型拆分</span>
            </div>
          </header>
          {models.length === 0 ? (
            <div className="ul-empty-inline">暂无模型用量</div>
          ) : (
            <div className="ul-table">
              <div className="ul-row ul-row-model">
                <span>模型</span>
                <span>Token</span>
                <span>输入 / 输出</span>
                <span>调用</span>
              </div>
              {models.slice(0, 18).map((model) => (
                <div className="ul-row ul-row-model" key={`${model.model}-${model.provider}`}>
                  <span className="ul-model-cell">
                    <strong>{model.model}</strong>
                    <em>
                      {model.provider || "未知来源"} · {model.agents.join("、") || "—"}
                    </em>
                  </span>
                  <span className="ul-num">{compact(model.tokens)}</span>
                  <span className="ul-muted">
                    {compact(model.inputTokens)} / {compact(model.outputTokens)}
                  </span>
                  <span className="ul-muted">{model.calls}</span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      <section className="ul-card">
        <header className="ul-card-head">
          <div>
            <strong>按项目</strong>
            <span>同一项目下各 Agent 的消耗与未计量会话数</span>
          </div>
        </header>
        {projects.length === 0 ? (
          <div className="ul-empty-inline">暂无项目用量</div>
        ) : (
          <div className="ul-table">
            <div className="ul-row ul-row-project">
              <span>项目</span>
              <span>Token</span>
              <span>Agent 拆分</span>
              <span>会话</span>
              <span>时长</span>
              <span>最近活动</span>
            </div>
            {!hasGatewayDaily ? (
              <div className="usage-empty-note">暂无每日网关序列。</div>
            ) : (
              <div className="usage-daily-chart">
                <ResponsiveContainer width="100%" height={168}>
                  <ComposedChart data={daily} margin={{ top: 8, right: 8, left: -6, bottom: 0 }}>
                    <CartesianGrid stroke={gridColor} strokeDasharray="2 6" vertical={false} />
                    <XAxis
                      dataKey="label"
                      tick={{ fill: axisColor, fontSize: 9 }}
                      axisLine={{ stroke: gridColor }}
                      tickLine={false}
                      minTickGap={24}
                      tickMargin={6}
                    />
                    <YAxis
                      tick={{ fill: axisColor, fontSize: 9 }}
                      axisLine={false}
                      tickLine={false}
                      width={36}
                      tickFormatter={compact}
                    />
                    <Tooltip content={<DailyTip />} cursor={{ fill: "rgba(127,127,127,0.08)" }} />
                    <Bar dataKey="tokens" fill={chartColor} radius={[2, 2, 0, 0]} maxBarSize={12} />
                    <Line
                      dataKey="cumulative"
                      type="monotone"
                      stroke={isLight ? "#8b93a3" : "#9a9a9a"}
                      strokeWidth={1.4}
                      dot={false}
                      isAnimationActive={false}
                    />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            )}
          </section>
        </div>

        <div className="usage-insight-grid">
          <section className="chart-card usage-panel">
            <div className="usage-panel-head">
              <h3>项目 Token 对比</h3>
              <span>总计 {fmtTokens(totalMeasured)}</span>
            </div>
            {ranked.length === 0 ? (
              <div className="usage-empty-note">还没有项目。</div>
            ) : (
              <div className="usage-rank-list">
                {ranked.map((row) => (
                  <div className="usage-rank-row" key={row.project.id}>
                    <span className="usage-rank-name" title={row.project.path}>
                      {row.project.alias || row.project.name}
                    </span>
                    <span className="usage-rank-bar">
                      <i style={{ width: `${Math.round((row.tokens / rankedMax) * 100)}%` }} />
                    </span>
                    <span className="usage-rank-value">
                      {fmtTokens(row.tokens)}
                      {row.source === "本地" ? <em>本地</em> : null}
                      {row.source === "原生" ? <em>原生</em> : null}
                      {row.source === "混合" ? <em>混合</em> : null}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="chart-card usage-panel">
            <div className="usage-panel-head">
              <h3>任务成本</h3>
              <span>周期来自待办，Token 按项目均值估算</span>
            </div>
            <div className="task-cost-grid">
              <div className="task-cost-stat">
                <span>已完成待办</span>
                <strong>{doneRows.length}</strong>
              </div>
              <div className="task-cost-stat">
                <span>平均任务时长</span>
                <strong>{fmtDuration(avgTaskMinutes)}</strong>
              </div>
              <div className="task-cost-stat">
                <span>平均任务 Token</span>
                <strong>
                  {avgTaskTokens > 0
                    ? `${measuredTasks.length > 0 ? "" : "≈ "}${fmtTokens(avgTaskTokens)}`
                    : "—"}
                </strong>
              </div>
              <div className="task-cost-stat">
                <span>Token / 小时</span>
                <strong>{tokensPerHour > 0 ? `≈ ${fmtTokens(tokensPerHour)}` : "—"}</strong>
              </div>
            </div>
            {doneRows.length === 0 ? (
              <div className="usage-empty-note">完成待办后，这里会出现任务级的周期与成本估算。</div>
            ) : (
              <div className="task-cost-list">
                {doneRows.slice(0, 6).map((row) => (
                  <div className="task-cost-row" key={row.todo.id}>
                    <span className="task-cost-main" title={row.todo.content}>
                      <strong>{row.todo.content}</strong>
                      <em>{row.projectLabel}</em>
                    </span>
                    <span className="task-cost-meta">
                      <span>
                        <Clock3 size={10} /> {fmtDuration(row.minutes)}
                      </span>
                      <span title={row.measured ? "网关按 todo 头实测" : `按项目已完成待办均值估算（${row.source} Token）`}>
                        <Coins size={10} />{" "}
                        {row.tokens > 0
                          ? `${row.measured ? "" : "≈ "}${fmtTokens(row.tokens)}`
                          : "—"}
                      </span>
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        <div className="section-head">
          <h2>网关调用明细</h2>
          <div className="row">
            <span className="muted small">{filteredCalls.length} 次请求，默认折叠</span>
            {filteredCalls.length > 0 && (
              <button className="btn sm" onClick={() => setShowCalls((value) => !value)}>
                {showCalls ? "收起明细" : "展开明细"}
              </button>
            )}
          </div>
        </div>
        {filteredCalls.length === 0 ? (
          <div className="empty">
            <h3>还没有网关调用</h3>
            <p>开启网关接管后，Agent 的每次请求都会记录在这里。</p>
          </div>
        ) : !showCalls ? null : (
          <div style={{ display: "grid", gap: 6, marginBottom: 18 }}>
            {filteredCalls.slice(0, 200).map((call) => (
              <div
                key={call.callId}
                style={{
                  display: "flex",
                  gap: 10,
                  alignItems: "center",
                  flexWrap: "wrap",
                  padding: "8px 10px",
                  borderRadius: 10,
                  background: "var(--surface-2, rgba(255,255,255,0.04))",
                }}
              >
                <span className="muted small" style={{ width: 70 }} title={call.timestamp}>
                  {new Date(call.timestamp).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </span>
                <span style={{ minWidth: 104, fontWeight: 600, fontSize: 12 }}>
                  {call.agent || "未知 Agent"}
                </span>
                <span className="mono" style={{ minWidth: 150, fontSize: 11 }} title={call.provider}>
                  {modelLabel(call)}
                </span>
                <span className="muted small" style={{ flex: 1, minWidth: 130 }}>
                  {fmtTokens(call.inputTokens)} in · {fmtTokens(call.outputTokens)} out
                  {call.estimated ? " · 估算" : !call.observed ? " · 未计量" : ""}
                </span>
                <span className="chip violet">
                  <Coins size={11} /> {fmtTokens(call.totalTokens)}
                </span>
                <span className={`chip ${call.status >= 400 ? "warn" : "muted"}`}>
                  {call.status || "—"}
                </span>
              </div>
            ))}
          </div>
        )}

        <div className="section-head">
          <h2>按项目</h2>
          <span className="muted small">Token 与耗时都按项目归属，换 Agent 不清零</span>
        </div>

        {agentOptions.length > 0 && (
          <div className="usage-agent-tabs">
            <button
              className={agentFilter === "all" ? "active" : ""}
              onClick={() => setAgentFilter("all")}
            >
              全部
            </button>
            {agentOptions.map((agent) => (
              <button
                key={agent}
                className={agentFilter === agent ? "active" : ""}
                onClick={() => setAgentFilter(agent)}
              >
                {agent}
              </button>
            ))}
          </div>
        )}

        {snapshot.projects.length === 0 ? (
          <div className="empty">
            <h3>还没有登记项目</h3>
            <p>登记项目并执行待办后，这里会显示每个项目的 Token 和待办周期。</p>
          </div>
        ) : (
          <div className="usage-list">
            {snapshot.projects
              .filter((project) => {
                if (agentFilter === "all") return true;
                const item = usageForProject(project, usage, snapshot.projects);
                return !!item?.agents.some((agent) => agent.agent === agentFilter);
              })
              .map((project) => {
              const usageItem = usageForProject(project, usage, snapshot.projects);
              const timingItem = timing.find(
                (item) => item.projectId === project.id || item.project === project.name,
              );
              const nativeCalls = usageItem?.nativeCalls ?? 0;
              const gatewayCalls = Math.max(0, (usageItem?.calls ?? 0) - nativeCalls);
              const sourceLine =
                gatewayCalls > 0 && nativeCalls > 0
                  ? `网关 ${gatewayCalls} 次 + 原生 ${nativeCalls} 条`
                  : nativeCalls > 0
                    ? `原生 ${nativeCalls} 条会话日志`
                    : `网关 ${gatewayCalls} 次`;
              const agentLine =
                usageItem && usageItem.calls > 0
                  ? `${sourceLine} · ${
                      usageItem.agents
                        .map((agent) => `${agent.agent} ${fmtTokens(agent.tokens)}`)
                        .join(" / ") || "Agent 未知"
                    }`
                  : project.tokens > 0
                    ? `本地会话 ${fmtTokens(project.tokens)} tok · ${project.tokenSessions} 个会话（未经网关）`
                    : "未经过网关，暂无 Token 数据";
              const measuredMinutes = timingItem
                ? timingItem.sessionMinutes || timingItem.ledgerMinutes || 0
                : 0;
              const timingLine = timingItem
                ? `项目处理 ${fmtDuration(measuredMinutes)}${
                    timingItem.sessionMinutes === 0 && (timingItem.ledgerMinutes ?? 0) > 0
                      ? "（账本节奏估算）"
                      : `（${timingItem.sessionCount} 个会话）`
                  } · 待办 ${timingItem.openTodos} 未开始 / ${timingItem.doingTodos} 进行中 / ${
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
                      {usageItem && (usageItem.nativeTokens ?? 0) > 0 && (
                        <span
                          className="chip muted"
                          title="来自 Agent 本地会话日志，未经网关"
                        >
                          原生 {fmtTokens(usageItem.nativeTokens ?? 0)} tok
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
                        <span className="v">{fmtDuration(measuredMinutes)}</span>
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
                      <div className="usage-mini-bars">
                        {(usageItem?.series ?? []).slice(-30).map((point) => {
                          const max = Math.max(
                            1,
                            ...(usageItem?.series ?? []).map((row) => row.tokens),
                          );
                          return (
                            <span
                              key={point.date}
                              className={`bar${point.tokens > 0 ? "" : " zero"}`}
                              style={{
                                height: `${Math.max(2, Math.round((point.tokens / max) * 100))}%`,
                              }}
                              title={`${point.date} · ${fmtTokens(point.tokens)} tok · ${point.calls} 次调用`}
                            />
                          );
                        })}
                      </div>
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
              网关 Token 需要 Agent 的 Base URL 指向本机网关；不经过网关时，会用 Agent
              本地会话日志里的 Token 作为回退（同一项目 + Agent 只要网关有数据，就不再叠加
              原生值，避免重复计数），并标注「原生」。平均待办周期需要至少一条回写 done 的待办；
              未计量只统计网关请求里上游没返回 usage 的调用。
            </div>
            <div>
              <strong>项目处理时间</strong>
              优先使用本地 Agent 会话日志的「创建 → 最后写入」时长；并行会话的重叠区间会先去重，
              读不到会话时用账本记录的相邻间隔（≤30 分钟）估算，因此会标注「账本节奏估算」。
              它是近似活跃时长，不是待办周期，也不是项目存在时长。
            </div>
            <div>
              <strong>任务成本</strong>
              任务时长 = 待办创建 → 回写 done。如果请求经过网关且带有 todo 归属头，任务 Token
              是实测值；否则用项目 Token ÷ 已完成待办数估算，标有「≈」的为估算值。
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
              读取 Claude Code、Codex、Copilot、WorkBuddy 等 Agent 本地会话日志里的 Token，
              在网关没有同一项目 + Agent 数据时补入总量，并标为「原生」；有网关数据时以网关为准。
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
