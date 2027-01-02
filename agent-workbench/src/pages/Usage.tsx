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
import { Sparkline, UsageChartModal, modelSeries } from "../components/UsageChart";

function compact(n: number): string {
  if (Math.abs(n) >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (Math.abs(n) >= 1000) return `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k`;
  return String(n);
}

/** 估算金额：小额保留更多小数，大额用千分位。0 表示没有内置价格的模型。 */
function fmtCost(usd: number | undefined): string {
  if (!usd || usd <= 0) return "—";
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  if (usd < 1) return `$${usd.toFixed(3)}`;
  return `$${usd.toFixed(2)}`;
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
  const [chartOpen, setChartOpen] = useState(false);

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

  if (!ledger) {
    return (
      <div className="usage-page ul-page">
        <div className="ul-skeleton" aria-busy="true" aria-label="正在统计用量">
          <div className="ul-stat-grid">
            {[0, 1, 2, 3].map((i) => (
              <div className="skeleton" key={i} style={{ height: 72, borderRadius: 12 }} />
            ))}
          </div>
          <div className="skeleton" style={{ height: 18, width: "38%", marginTop: 18 }} />
          <div className="skeleton" style={{ height: 10, width: "70%", marginTop: 10 }} />
          <div className="skeleton" style={{ height: 148, marginTop: 18, borderRadius: 12 }} />
        </div>
      </div>
    );
  }
  if (ledger.totalTokens === 0 && ledger.totalSessions === 0 && ledger.totalCalls === 0) {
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
          <div className="ul-stat ul-stat-cost" title="按内置模型价格表估算，仅供对比；未匹配价格的模型不计入">
            <span className="ul-stat-icon">
              <Coins size={15} />
            </span>
            <strong>{fmtCost(ledger.estimatedCostUsd)}</strong>
            <span>估算成本（USD）</span>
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
            {models.length > 0 ? (
              <button
                className={`ul-chart-toggle${chartOpen ? " is-on" : ""}`}
                onClick={() => setChartOpen(true)}
                title="展开全屏折线统计图"
                aria-pressed={chartOpen}
              >
                <Activity size={12} /> 折线图
              </button>
            ) : null}
          </header>
          {models.length === 0 ? (
            <div className="ul-empty-inline">暂无模型用量</div>
          ) : (
            <div className="ul-table">
              <div className="ul-row ul-row-model">
                <span>模型</span>
                <span>趋势</span>
                <span>Token</span>
                <span>输入 / 输出</span>
                <span>估算成本</span>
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
                  <span className="ul-spark-cell">
                    <Sparkline values={modelSeries(model, daily)} />
                  </span>
                  <span className="ul-num">{compact(model.tokens)}</span>
                  <span className="ul-muted">
                    {compact(model.inputTokens)} / {compact(model.outputTokens)}
                  </span>
                  <span className="ul-num">{fmtCost(model.estimatedCostUsd)}</span>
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
              <span>估算成本</span>
              <span>最近活动</span>
            </div>
            {projects.slice(0, 24).map((project) => (
              <div className="ul-row ul-row-project" key={project.project}>
                <span className="ul-project-cell">
                  <FolderOpen size={14} />
                  <strong>{project.project}</strong>
                  {project.unmeteredSessions > 0 ? (
                    <em>另有 {project.unmeteredSessions} 个未计量会话</em>
                  ) : null}
                </span>
                <span className="ul-num">{compact(project.tokens)}</span>
                <span className="ul-project-agents">
                  {project.agents.slice(0, 5).map((agent) => (
                    <span
                      className="ul-project-agent"
                      key={`${project.project}-${agent.agent}`}
                      title={`${agent.agent}：${compact(agent.tokens)} tok${
                        agent.estimatedTokens > 0 ? `（估算 ${compact(agent.estimatedTokens)}）` : ""
                      }${agent.sessions > 0 ? ` · ${agent.sessions} 个会话` : ""}`}
                    >
                      <AgentIcon id={agent.agentId || agent.agent} name={agent.agent} size={16} />
                      <span>{agent.agent}</span>
                      <b>{agent.tokens > 0 ? compact(agent.tokens) : "未计量"}</b>
                    </span>
                  ))}
                  {project.agents.length > 5 ? (
                    <span className="ul-project-more">+{project.agents.length - 5}</span>
                  ) : null}
                </span>
                <span className="ul-muted">
                  {project.sessions}
                  {project.unmeteredSessions > 0 ? `（${project.unmeteredSessions} 未计量）` : ""}
                </span>
                <span className="ul-muted">{fmtMinutes(project.minutes)}</span>
                <span className="ul-num">{fmtCost(project.estimatedCostUsd)}</span>
                <span className="ul-muted">{fmtTime(project.lastAt)}</span>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="ul-card">
        <header className="ul-card-head">
          <div>
            <strong>按会话</strong>
            <span>
              {sourceFilter === "all" ? "全部来源" : `只看「${SOURCE_LABEL[sourceFilter] ?? sourceFilter}」`}
              ，点上方来源卡片可筛选
            </span>
          </div>
          <div className="ul-search">
            <Search size={13} />
            <input
              value={sessionQuery}
              onChange={(event) => setSessionQuery(event.target.value)}
              placeholder="搜索会话标题 / Agent / 项目 / 模型"
            />
          </div>
        </header>
        {filteredSessions.length === 0 ? (
          <div className="ul-empty-inline">没有匹配的会话</div>
        ) : (
          <div className="ul-table">
            <div className="ul-row ul-row-session">
              <span>会话</span>
              <span>Agent</span>
              <span>模型</span>
              <span>Token</span>
              <span>时长</span>
              <span>更新时间</span>
            </div>
            {filteredSessions.map((session: UsageSessionRow) => (
              <div className="ul-row ul-row-session" key={`${session.agentId}-${session.sessionId}`}>
                <span className="ul-session-cell">
                  <strong title={session.title}>{session.title || "（无标题会话）"}</strong>
                  <em title={session.cwd}>
                    {session.project || "未归属"} · {session.messageCount} 条消息
                  </em>
                </span>
                <span className="ul-session-agent">
                  <AgentIcon id={session.agentId} name={session.agent} size={18} />
                  <span>{session.agent}</span>
                </span>
                <span className="ul-muted ul-model-text">{session.model || "—"}</span>
                <span className="ul-num ul-session-tokens">
                  {session.metered ? compact(session.tokens) : "未计量"}
                  {session.metered ? (
                    <SourceBadge id={session.source} />
                  ) : (
                    <SourceBadge id="unmetered" />
                  )}
                </span>
                <span className="ul-muted">{fmtMinutes(session.minutes)}</span>
                <span className="ul-muted">{fmtTime(session.updatedAt)}</span>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="ul-card">
        <header className="ul-card-head">
          <div>
            <strong>最近调用明细</strong>
            <span>
              {sourceFilter === "all"
                ? `最近 ${filteredRecent.length} 条（本地日志 + 网关）`
                : `最近 ${filteredRecent.length} 条「${SOURCE_LABEL[sourceFilter] ?? sourceFilter}」`}
            </span>
          </div>
          <button
            type="button"
            className="btn ghost sm"
            onClick={() => setShowCalls((value) => !value)}
          >
            <ChevronDown
              size={13}
              style={{ transform: showCalls ? "rotate(180deg)" : undefined }}
            />
            {showCalls ? "收起明细" : "展开明细"}
          </button>
        </header>
        {showCalls ? (
          filteredRecent.length === 0 ? (
            <div className="ul-empty-inline">没有匹配的调用</div>
          ) : (
            <div className="ul-table">
              <div className="ul-row ul-row-call">
                <span>时间</span>
                <span>来源</span>
                <span>Agent</span>
                <span>模型</span>
                <span>项目</span>
                <span>Token</span>
                <span>耗时</span>
              </div>
              {filteredRecent.map((call, index) => (
                <div className="ul-row ul-row-call" key={`${call.timestamp}-${index}`}>
                  <span className="ul-muted">{fmtTime(call.timestamp)}</span>
                  <span>
                    <SourceBadge id={call.source} />
                  </span>
                  <span className="ul-session-agent">
                    <AgentIcon id={call.agentId || call.agent} name={call.agent} size={16} />
                    <span>{call.agent}</span>
                  </span>
                  <span className="ul-muted ul-model-text">{call.model}</span>
                  <span className="ul-muted">{call.project}</span>
                  <span className="ul-num">{compact(call.tokens)}</span>
                  <span className="ul-muted">
                    {call.durationMs > 0
                      ? `${(call.durationMs / 1000).toFixed(1)}s`
                      : call.latencyMs > 0
                        ? `${(call.latencyMs / 1000).toFixed(1)}s`
                        : "—"}
                  </span>
                </div>
              ))}
            </div>
          )
        ) : null}
      </section>

      <footer className="ul-footnote">
        <strong>口径说明</strong>
        <span>
          「本地日志实测」来自各 CLI 自己写入磁盘的 usage 记录（GitHub Copilot 的 events.jsonl、Claude
          Code 的 projects/*.jsonl 等），按次调用累加；「网关实测」来自 ~/.agent-ledger/llm-calls.jsonl；
          「文本粗估」只在日志没有 usage 记录时按可见正文字数估算，不含上下文重发，仅作参考；
          Trae IDE / 豆包等云端会话本地拿不到正文与 token，只计入「未计量会话」。
          网关与本地日志是两套独立来源，若同一请求同时经过两者可能重复计入，请以来源卡片分开查看。
        </span>
      </footer>
      {chartOpen ? (
        <UsageChartModal
          models={models}
          days={daily}
          rangeDays={rangeDays}
          onRange={setRangeDays}
          onClose={() => setChartOpen(false)}
        />
      ) : null}
    </div>
  );
}

/** 供总览等页面复用的通知跳转辅助（保持类型导出，避免未使用告警）。 */
export type UsageNotification = AppNotification;
