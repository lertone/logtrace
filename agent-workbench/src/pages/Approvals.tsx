import { useEffect, useState } from "react";
import {
  AlertTriangle,
  Check,
  ScanSearch,
  ShieldCheck,
  ShieldX,
  Sparkles,
  Split,
  X,
} from "lucide-react";
import type { ProposalView, ScanReport, Snapshot } from "../lib/types";
import { api, errText } from "../lib/api";
import {
  decisionMeta,
  fmtDateTime,
  statusMeta,
  timeAgo,
} from "../lib/format";

export function Approvals({
  snapshot,
  refresh,
  notify,
}: {
  snapshot: Snapshot;
  refresh: () => Promise<void>;
  notify: (kind: "ok" | "error" | "info", message: string) => void;
}) {
  const gitProjects = snapshot.projects.filter((p) => p.isGit);
  const [scanProjectId, setScanProjectId] = useState(gitProjects[0]?.id ?? "");
  const [report, setReport] = useState<ScanReport | null>(null);
  const [scanning, setScanning] = useState(false);
  const [busyId, setBusyId] = useState("");
  const [suggestingId, setSuggestingId] = useState("");
  const [messages, setMessages] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!gitProjects.some((p) => p.id === scanProjectId)) {
      setScanProjectId(gitProjects[0]?.id ?? "");
      setReport(null);
    }
  }, [snapshot.projects]);

  const pending = snapshot.proposals.filter((p) => p.status === "pending");
  const history = snapshot.proposals.filter((p) => p.status !== "pending").slice(0, 8);
  const securityEvents = snapshot.entries
    .filter((e) => e.kind === "security_event")
    .slice(-5)
    .reverse();

  const scan = async () => {
    if (!scanProjectId) return;
    setScanning(true);
    try {
      const r = await api.scan(scanProjectId);
      setReport(r);
      notify(r.clean ? "ok" : "error", r.clean ? "扫描通过：未发现敏感信息" : `扫描命中 ${r.hits.length} 处敏感内容`);
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setScanning(false);
    }
  };

  const act = async (p: ProposalView, action: "approve" | "reject" | "split") => {
    setBusyId(p.id);
    try {
      const r = await api.decideProposal(p.id, action, messages[p.id] ?? p.message);
      notify(r.ok ? "ok" : "error", r.message);
      await refresh();
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setBusyId("");
    }
  };

  const suggest = async (p: ProposalView) => {
    const project = snapshot.projects.find((pr) => pr.name === p.project);
    if (!project) {
      notify("info", "该项目未登记，无法读取 diff");
      return;
    }
    setSuggestingId(p.id);
    try {
      const message = await api.suggestCommitMessage(project.id);
      setMessages((m) => ({ ...m, [p.id]: message }));
      notify("ok", "API 助理已生成提交信息");
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setSuggestingId("");
    }
  };

  return (
    <div>
      <div className="threshold-grid">
        <div className="threshold-card">
          <div className="k">轻量 checkpoint</div>
          <div className="v">
            ≤ {snapshot.config.autoAllowMaxLines} 行 且 ≤ {snapshot.config.autoAllowMaxFiles} 文件
          </div>
          <span className="chip ok" style={{ marginTop: 8 }}>
            自动放行
          </span>
        </div>
        <div className="threshold-card">
          <div className="k">标准提交</div>
          <div className="v">
            31–{snapshot.config.splitAboveLines} 行 或 4–{snapshot.config.splitAboveFiles} 文件
          </div>
          <span className="chip warn" style={{ marginTop: 8 }}>
            人工确认
          </span>
        </div>
        <div className="threshold-card">
          <div className="k">超限提交</div>
          <div className="v">
            &gt; {snapshot.config.splitAboveLines} 行 或 &gt; {snapshot.config.splitAboveFiles} 文件
          </div>
          <span className="chip danger" style={{ marginTop: 8 }}>
            强制拆分
          </span>
        </div>
        <div className="threshold-card">
          <div className="k">不可逆出口</div>
          <div className="v">push / release 永不自动触发</div>
          <span className="chip accent" style={{ marginTop: 8 }}>
            必须人工审批
          </span>
        </div>
      </div>

      <div className="panel" style={{ marginBottom: 18 }}>
        <div className="panel-head">
          <div className="panel-title">
            <ScanSearch size={14} /> 提交前安全扫描
          </div>
          <div className="row">
            <select
              className="select"
              style={{ width: 200, padding: "6px 30px 6px 10px" }}
              value={scanProjectId}
              onChange={(e) => {
                setScanProjectId(e.target.value);
                setReport(null);
              }}
            >
              {gitProjects.length === 0 && <option value="">没有 Git 项目</option>}
              {gitProjects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <button
              className="btn primary sm"
              onClick={scan}
              disabled={scanning || !scanProjectId}
            >
              {scanning ? "扫描中…" : "扫描当前变更"}
            </button>
          </div>
        </div>
        <div className="panel-body" style={{ paddingTop: 12 }}>
          {!report ? (
            <div className="muted small">
              扫描暂存区；若暂存区为空，则扫描工作区 diff 与未跟踪文件。密钥、私钥、token
              前缀和敏感文件名都会阻断提交。
            </div>
          ) : (
            <div className={`scan-result ${report.clean ? "ok" : "bad"}`}>
              <div className="row" style={{ justifyContent: "space-between" }}>
                <div className="row" style={{ gap: 7 }}>
                  {report.clean ? (
                    <ShieldCheck size={15} color="var(--ok)" />
                  ) : (
                    <ShieldX size={15} color="var(--danger)" />
                  )}
                  <strong style={{ fontSize: 12.5 }}>
                    {report.clean ? "扫描通过" : `命中 ${report.hits.length} 处敏感内容`}
                  </strong>
                </div>
                <span className="mono" style={{ fontSize: 10, color: "var(--text-3)" }}>
                  {report.files} 文件 · {report.lines} 行 · {timeAgo(report.scannedAt)}
                </span>
              </div>
              {report.hits.map((h, i) => (
                <div className="hit-row" key={`${h.file}-${h.line}-${i}`}>
                  <div>
                    <div className="hit-rule">{h.rule}</div>
                    <div className="hit-file">
                      {h.file}
                      {h.line > 0 ? `:${h.line}` : ""}
                    </div>
                  </div>
                  <div className="hit-preview">{h.preview}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="section-head">
        <h2>
          <ShieldCheck size={15} /> 待审批提交建议{" "}
          <span className="count">{pending.length}</span>
        </h2>
        <span className="hint">Agent 只写建议，exe 决定是否、何时、如何提交</span>
      </div>

      {pending.length === 0 ? (
        <div className="empty" style={{ padding: "34px 24px" }}>
          <div className="empty-icon">
            <ShieldCheck size={20} />
          </div>
          <h3>闸门清空</h3>
          <p>
            暂无待审批的 commit proposal。Agent 在注入契约后会写入提交建议，阈值引擎先判定规模，再由你确认。
          </p>
        </div>
      ) : (
        pending.map((p) => {
          const dm = decisionMeta(p.decision);
          const sm = statusMeta(p.status);
          const busy = busyId === p.id;
          const pct = Math.min(
            100,
            Math.round((p.lines / Math.max(1, snapshot.config.splitAboveLines)) * 100),
          );
          return (
            <div className="approval-card" key={p.id}>
              <div className="approval-head">
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="approval-title">
                    <span className={`chip ${dm.tone}`}>{dm.label}</span>
                    <span className={`chip ${sm.tone}`}>{sm.label}</span>
                    <strong>{p.project}</strong>
                    <span className="muted small">来自 {p.sourceAgent || "Agent"}</span>
                  </div>
                  <input
                    className="input mono"
                    style={{ marginTop: 10, fontSize: 12 }}
                    value={messages[p.id] ?? p.message}
                    onChange={(e) =>
                      setMessages((m) => ({ ...m, [p.id]: e.target.value }))
                    }
                    placeholder="commit message"
                  />
                </div>
              </div>

              {p.summary && p.summary !== p.message && (
                <p className="muted small" style={{ marginTop: 8, lineHeight: 1.6 }}>
                  {p.summary}
                </p>
              )}

              <div className="scale">
                <div className="scale-bar">
                  <div
                    className={`scale-fill${p.decision === "block" ? " danger" : ""}`}
                    style={{ width: `${Math.max(4, pct)}%` }}
                  />
                </div>
                <div className="scale-labels">
                  <span>
                    {p.lines} 行 · {p.files} 文件
                  </span>
                  <span>拆分阈值 {snapshot.config.splitAboveLines} 行</span>
                </div>
              </div>

              {p.fileList.length > 0 && (
                <div className="file-list">
                  {p.fileList.slice(0, 8).map((f) => (
                    <span className="file-chip" key={f} title={f}>
                      {f}
                    </span>
                  ))}
                  {p.fileList.length > 8 && (
                    <span className="file-chip">+{p.fileList.length - 8}</span>
                  )}
                </div>
              )}

              <div className="approval-meta" style={{ marginTop: 10 }}>
                <span>{fmtDateTime(p.createdAt)}</span>
                <span>·</span>
                <span>{dm.desc}</span>
                {p.note && (
                  <>
                    <span>·</span>
                    <span className="mono" style={{ color: "var(--warn)" }}>
                      {p.note}
                    </span>
                  </>
                )}
              </div>

              <div className="approval-actions">
                {p.decision === "block" ? (
                  <span className="chip danger">
                    <AlertTriangle size={11} /> 规模超限，需先拆分
                  </span>
                ) : (
                  <button
                    className="btn ok"
                    disabled={busy}
                    onClick={() => act(p, "approve")}
                  >
                    <Check size={14} /> {busy ? "执行中…" : "批准并受控提交"}
                  </button>
                )}
                <button className="btn ghost" disabled={busy} onClick={() => act(p, "split")}>
                  <Split size={13} /> 标记待拆分
                </button>
                <button
                  className="btn ghost"
                  disabled={busy || suggestingId === p.id}
                  onClick={() => suggest(p)}
                  title="用设置中的 API 助理根据 diff 生成提交信息"
                >
                  <Sparkles size={13} />
                  {suggestingId === p.id ? "生成中…" : "AI 建议"}
                </button>
                <div className="spacer" />
                <button className="btn danger" disabled={busy} onClick={() => act(p, "reject")}>
                  <X size={13} /> 拒绝
                </button>
              </div>
            </div>
          );
        })
      )}

      {history.length > 0 && (
        <>
          <div className="section-head">
            <h2>已处理</h2>
            <span className="hint">最近 {history.length} 条</span>
          </div>
          <div className="panel">
            <div className="version-list">
              {history.map((p) => {
                const sm = statusMeta(p.status);
                return (
                  <div className="version-row" key={p.id}>
                    <span className="version-tag" title={p.status}>
                      {p.commitHash || p.status}
                    </span>
                    <div className="version-main">
                      <strong>{p.message || p.summary}</strong>
                      <span>
                        {p.project} · {p.lines} 行 / {p.files} 文件 · {fmtDateTime(p.createdAt)}
                        {p.note ? ` · ${p.note}` : ""}
                      </span>
                    </div>
                    <span className={`chip ${sm.tone}`}>{sm.label}</span>
                  </div>
                );
              })}
            </div>
          </div>
        </>
      )}

      <div className="section-head">
        <h2>
          <ShieldX size={15} /> 安全事件 <span className="count">{snapshot.stats.securityEvents}</span>
        </h2>
      </div>
      <div className="panel">
        {securityEvents.length === 0 ? (
          <div className="panel-body muted small">暂无安全事件。提交前的敏感扫描会在这里留下审计记录。</div>
        ) : (
          <div className="version-list">
            {securityEvents.map((e) => (
              <div className="version-row" key={e.id}>
                <span className="version-tag" style={{ color: "var(--danger)", background: "var(--danger-soft)", borderColor: "rgba(255,107,107,0.2)" }}>
                  blocked
                </span>
                <div className="version-main">
                  <strong>{e.summary}</strong>
                  <span>{e.content}</span>
                </div>
                <span className="muted small">{timeAgo(e.timestamp)}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
