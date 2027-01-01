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

function heatLevel(value: number, max: number): number {
  if (value <= 0) return 0;
  if (max <= 0) return 1;
  const ratio = value / max;
  if (ratio <= 0.15) return 1;
  if (ratio <= 0.35) return 2;
  if (ratio <= 0.6) return 3;
  if (ratio <= 0.85) return 4;
  return 5;
}

/**
 * Attribute a usage row to a registered project. Ids are authoritative; a
 * name match is only accepted when the name is unique, because two projects
 * can share a folder name (two "new-chat" directories) and would otherwise
 * both display the same native session total.
 */
function usageForProject(
  project: { id: string; name: string },
  usage: ProjectUsage[],
  projects: { name: string }[],
) {
  const byId = usage.find((row) => row.projectId && row.projectId === project.id);
  if (byId) return byId;
  if (projects.filter((item) => item.name === project.name).length !== 1) return undefined;
  return usage.find((row) => !row.projectId && row.project === project.name);
}

function projectTokens(
  project: { id: string; name: string; tokens: number },
  usage: ProjectUsage[],
  projects: { name: string }[],
) {
  const item = usageForProject(project, usage, projects);
  if (item && item.totalTokens > 0) {
    const gateway = item.gatewayTokens ?? item.totalTokens;
    const native = item.nativeTokens ?? 0;
    return {
      tokens: item.totalTokens,
      source: (gateway > 0 ? (native > 0 ? "混合" : "网关") : "原生") as
        | "网关"
        | "原生"
        | "混合",
    };
  }
  if (project.tokens > 0) {
    return { tokens: project.tokens, source: "本地" as const };
  }
  return { tokens: 0, source: "—" as const };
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
  const [agentFilter, setAgentFilter] = useState("all");
  const [rangeDays, setRangeDays] = useState(30);
  const [providerFilter, setProviderFilter] = useState("");
  const [modelFilter, setModelFilter] = useState("");
  const [report, setReport] = useState<UsageReport | null>(null);
  // 调用明细可能上千条，默认折叠；否则会把「按项目」等真正要看的模块顶到很下面。
  const [showCalls, setShowCalls] = useState(false);

  useEffect(() => {
    let alive = true;
    api
      .usageReport(rangeDays, providerFilter, modelFilter)
      .then((next) => {
        if (alive) setReport(next);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [rangeDays, providerFilter, modelFilter, snapshot.usage]);

  const usage = report?.projects ?? snapshot.usage ?? [];
  const gatewayCalls = snapshot.gatewayCalls ?? [];
  const filteredCalls = gatewayCalls.filter(
    (call) =>
      (!providerFilter || call.provider === providerFilter) &&
      (!modelFilter || call.model === modelFilter),
  );
  const latestCall = filteredCalls[0];
  const modelLabel = (call: { model: string; provider: string }) =>
    call.model && call.model !== "unknown" ? call.model : call.provider || "未知模型";
  const timing = snapshot.timing ?? [];
  const isLight = document.documentElement.dataset.theme === "light";
  const totalTokens = usage.reduce((sum, item) => sum + item.totalTokens, 0);
  const totalCalls = usage.reduce((sum, item) => sum + item.calls, 0);
  const gatewayTotal = usage.reduce((sum, item) => sum + (item.gatewayTokens ?? 0), 0);
  const nativeTotal = usage.reduce((sum, item) => sum + (item.nativeTokens ?? 0), 0);
  const cacheRead = usage.reduce((sum, item) => sum + (item.cacheReadTokens ?? 0), 0);
  const cacheWrite = usage.reduce((sum, item) => sum + (item.cacheWriteTokens ?? 0), 0);
  const unobserved = usage.reduce((sum, item) => sum + item.unobservedCalls, 0);
  const agentOptions = useMemo(() => {
    const names = new Set<string>();
    for (const item of usage) {
      for (const agent of item.agents) {
        if (agent.agent) names.add(agent.agent);
      }
    }
    return [...names].sort((a, b) => a.localeCompare(b));
  }, [usage]);
  const providerOptions = report?.providers ?? [];
  const modelOptions = report?.models ?? [];
  const localTotal = snapshot.projects.reduce((sum, project) => sum + project.tokens, 0);
  const gatewayOn = snapshot.config.gatewayEnabled;
  const doneTodos = snapshot.todos.filter((todo) => todo.status === "done");
  const timingWithData = timing.filter((item) => item.doneTodos > 0);
  const overallAvg = timingWithData.length
    ? Math.round(
        timingWithData.reduce((sum, item) => sum + item.avgMinutes, 0) / timingWithData.length,
      )
    : 0;
  const totalMinutes = timing.reduce(
    (sum, item) => sum + (item.sessionMinutes || item.ledgerMinutes || 0),
    0,
  );
  const totalSessionCount = timing.reduce((sum, item) => sum + item.sessionCount, 0);
  const hijack = snapshot.gatewayHijack;

  const ranked = useMemo(
    () =>
      snapshot.projects
        .map((project) => ({
          project,
          ...projectTokens(project, usage, snapshot.projects),
        }))
        .sort((a, b) => b.tokens - a.tokens),
    [snapshot.projects, usage],
  );
  const rankedMax = Math.max(1, ...ranked.map((row) => row.tokens));
  const totalMeasured = ranked.reduce((sum, row) => sum + row.tokens, 0);

  const daily = useMemo<DayRow[]>(() => {
    const map = new Map<string, DayRow>();
    for (const item of usage) {
      for (const point of item.series ?? []) {
        const row =
          map.get(point.date) ??
          ({
            date: point.date,
            label: point.date.slice(5),
            tokens: 0,
            calls: 0,
            cumulative: 0,
          } satisfies DayRow);
        row.tokens += point.tokens;
        row.calls += point.calls;
        map.set(point.date, row);
      }
    }
    const rows = [...map.values()].sort((a, b) => a.date.localeCompare(b.date));
    let running = 0;
    for (const row of rows) {
      running += row.tokens;
      row.cumulative = running;
    }
    return rows;
  }, [usage]);
  const heatMax = Math.max(1, ...daily.map((row) => row.tokens));
  const hasGatewayDaily = daily.some((row) => row.tokens > 0);
  const activeDays = daily.filter((row) => row.tokens > 0).length;
  const peakDay = daily.reduce<DayRow | null>(
    (best, row) => (!best || row.tokens > best.tokens ? row : best),
    null,
  );

  const doneRows = useMemo(() => {
    const byTask = new Map(
      (snapshot.taskUsage ?? []).map((item) => [item.todoId, item]),
    );
    return doneTodos
      .map((todo) => {
        const project =
          snapshot.projects.find(
            (item) => item.name === todo.project || item.alias === todo.project,
          ) ?? snapshot.projects.find((item) => item.id === todo.project);
        const timingItem = timing.find(
          (item) =>
            (project && (item.projectId === project.id || item.project === project.name)) ||
            item.project === todo.project,
        );
        const measured = project
          ? projectTokens(project, usage, snapshot.projects)
          : { tokens: 0, source: "—" as const };
        const doneCount = Math.max(0, timingItem?.doneTodos ?? 0);
        const estTokens = doneCount > 0 ? Math.round(measured.tokens / doneCount) : 0;
        const actual = byTask.get(todo.id);
        const started = new Date(todo.createdAt).getTime();
        const ended = new Date(todo.updatedAt).getTime();
        const minutes =
          Number.isFinite(started) && Number.isFinite(ended) && ended > started
            ? Math.round((ended - started) / 60000)
            : 0;
        return {
          todo,
          projectLabel: project?.alias || project?.name || todo.project,
          minutes,
          tokens: actual?.tokens ?? estTokens,
          measured: Boolean(actual && actual.tokens > 0),
          source: measured.source,
        };
      })
      .sort((a, b) => b.todo.updatedAt.localeCompare(a.todo.updatedAt));
  }, [doneTodos, snapshot.projects, snapshot.taskUsage, timing, usage]);

  const timedRows = doneRows.filter((row) => row.minutes > 0);
  const avgTaskMinutes = timedRows.length
    ? Math.round(timedRows.reduce((sum, row) => sum + row.minutes, 0) / timedRows.length)
    : 0;
  const measuredTasks = doneRows.filter((row) => row.measured);
  const avgTaskTokens =
    measuredTasks.length > 0
      ? Math.round(
          measuredTasks.reduce((sum, row) => sum + row.tokens, 0) / measuredTasks.length,
        )
      : doneRows.length > 0 && totalMeasured > 0
        ? Math.round(totalMeasured / doneRows.length)
        : 0;
  const tokensPerHour =
    totalMinutes > 0 && totalMeasured > 0
      ? Math.round(totalMeasured / (totalMinutes / 60))
      : 0;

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

  const chartColor = isLight ? "#20242b" : "#e6e6e6";
  const gridColor = isLight ? "#e3e6ec" : "#262626";
  const axisColor = isLight ? "#7b8290" : "#777777";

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
          <span className="stat-num">{fmtTokens(gatewayTotal)}</span>
          <span className="stat-seg-foot">
            {nativeTotal > 0
              ? `网关 ${fmtTokens(gatewayTotal)} + 原生日志 ${fmtTokens(nativeTotal)}`
              : hijack.enabled
                ? `已接管 ${hijack.entries} 处 Agent 配置`
                : totalCalls > 0
                  ? `${totalCalls} 次调用`
                  : gatewayOn
                    ? "还没有请求经过本地网关"
                    : "网关已关闭，不产生数据"}
          </span>
          {latestCall ? (
            <span
              className="stat-seg-foot"
              title={`${latestCall.provider} · ${latestCall.timestamp}`}
            >
              最近：{latestCall.agent || "未知 Agent"} · {modelLabel(latestCall)} ·{" "}
              {fmtTokens(latestCall.totalTokens)} tok
            </span>
          ) : null}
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
          <span className="stat-num">{fmtDuration(totalMinutes)}</span>
          <span className="stat-seg-foot">
            {totalMinutes > 0
              ? `${totalSessionCount} 个会话 + 账本活动估算`
              : "还没有可读的本地会话"}
          </span>
        </div>
      </div>

      <div className="usage-scroll">
        <div className="usage-filter-bar">
          <div className="usage-range-tabs">
            {[
              ["今天", 1],
              ["7 天", 7],
              ["30 天", 30],
              ["90 天", 90],
              ["全部", 0],
            ].map(([label, value]) => (
              <button
                key={label}
                className={rangeDays === value ? "active" : ""}
                onClick={() => setRangeDays(value as number)}
              >
                {label}
              </button>
            ))}
          </div>
          <select
            value={providerFilter}
            onChange={(e) => setProviderFilter(e.target.value)}
          >
            <option value="">全部 Provider</option>
            {providerOptions.map((provider) => (
              <option key={provider} value={provider}>
                {provider}
              </option>
            ))}
          </select>
          <select
            value={modelFilter}
            onChange={(e) => setModelFilter(e.target.value)}
          >
            <option value="">全部模型</option>
            {modelOptions.map((model) => (
              <option key={model} value={model}>
                {model}
              </option>
            ))}
          </select>
          {(cacheRead > 0 || cacheWrite > 0) && (
            <span className="chip muted" title="网关请求的提示词缓存 Token（读 / 写）">
              缓存 读 {fmtTokens(cacheRead)} · 写 {fmtTokens(cacheWrite)}
            </span>
          )}
        </div>
        <div className="usage-insight-grid">
          <section className="chart-card usage-panel">
            <div className="usage-panel-head">
              <h3>Token 活动方阵</h3>
              <span>近 30 天 · {activeDays} 天有消耗</span>
            </div>
            {!hasGatewayDaily ? (
              <div className="usage-empty-note">
                还没有网关 Token 数据。开启网关接管后，Agent 的每次请求都会落到这里。
              </div>
            ) : (
              <>
                <div className="token-heatmap" role="img" aria-label="每日 Token 消耗方阵">
                  {daily.map((row) => {
                    const level = heatLevel(row.tokens, heatMax);
                    return (
                      <span
                        key={row.date}
                        className={`token-cell level-${level}`}
                        title={`${row.date} · ${fmtTokens(row.tokens)} tok · ${row.calls} 次调用`}
                      >
                        <i>{row.date.slice(8)}</i>
                      </span>
                    );
                  })}
                </div>
                <div className="token-heat-foot">
                  <span>峰值 {peakDay ? `${peakDay.date.slice(5)} · ${fmtTokens(peakDay.tokens)}` : "—"}</span>
                  <span className="token-heat-legend">
                    少 <i className="level-0" /> <i className="level-2" /> <i className="level-3" />{" "}
                    <i className="level-4" /> <i className="level-5" /> 多
                  </span>
                </div>
              </>
            )}
          </section>

          <section className="chart-card usage-panel">
            <div className="usage-panel-head">
              <h3>每日 Token 与累计</h3>
              <span>
                {totalTokens > 0
                  ? `${fmtTokens(totalTokens)} tok · ${totalCalls} 次调用`
                  : "等待网关数据"}
              </span>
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
