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
import { useDialog } from "../components/Dialog";
import { SelectMenu } from "../components/SelectMenu";
import {
  decisionMeta,
  fmtDateTime,
  projectLabel,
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
  const [reviseId, setReviseId] = useState("");
  const [requirements, setRequirements] = useState<Record<string, string>>({});
  const dialog = useDialog();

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

  const rejectStale = async () => {
    const ok = await dialog.confirm({
      title: "清理过期建议",
      message:
        "每个项目只保留最新一条待审批建议，旧建议会标记为拒绝。它不会改动代码或暂存区。",
      confirmText: "清理",
    });
    if (!ok) return;
    try {
      const count = await api.rejectSupersededProposals();
      notify("ok", count ? `已清理 ${count} 条过期建议` : "没有过期建议");
      await refresh();
    } catch (e) {
      notify("error", errText(e));
    }
  };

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

  const sendToAgent = async (p: ProposalView) => {
    setBusyId(p.id);
    try {
      const r = await api.sendProposalToAgent(p.id, requirements[p.id] || undefined);
      notify(r.ok ? "ok" : "error", r.message);
      setReviseId("");
      await refresh();
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setBusyId("");
    }
  };

  const suggest = async (p: ProposalView) => {    const project = snapshot.projects.find((pr) => pr.name === p.project);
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

      <div className="panel" style={{ marginBottom: 18, overflow: "visible" }}>
        <div className="panel-head">
          <div className="panel-title">
            <ScanSearch size={14} /> 提交前安全扫描
          </div>
          <div className="row">
            <SelectMenu
              value={scanProjectId}
              options={gitProjects.map((p) => ({
                value: p.id,
                label: p.alias || p.name,
                title: p.name,
              }))}
              placeholder={gitProjects.length === 0 ? "没有 Git 项目" : "选择项目"}
              onChange={(id) => {
                setScanProjectId(id);
                setReport(null);
              }}
              title="选择要扫描的 Git 项目"
              width={200}
              disabled={gitProjects.length === 0}
            />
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

      <details className="panel" style={{ marginBottom: 18, padding: "12px 14px" }}>
        <summary style={{ cursor: "pointer", fontWeight: 600, fontSize: 12.5 }}>
          这四个按钮到底做什么？点开看一个例子
        </summary>
        <div className="muted small" style={{ lineHeight: 1.9, marginTop: 10 }}>
          <p>
            <strong>批准并受控提交：</strong>只提交这张建议列出的文件，提交前再跑一次密钥扫描；
            不会 push。适合规模在阈值内、你已经看过的改动。
          </p>
          <p>
            <strong>交给 Agent 拆分：</strong>按当前阈值或你写的补充要求创建一条待办，交给项目当前执行 Agent；
            它在项目里拆分/修改并回写 todo done，之后新的提交建议会重新进入审批。不会自动 push。
          </p>
          <p>
            <strong>AI 建议：</strong>用设置里的 API 模型读当前 diff，生成一条 commit message
            填到输入框；它不改代码、不提交。
          </p>
          <p>
            <strong>拒绝：</strong>关闭这张建议，不动工作区。适合重复建议或你决定不提交的改动。
          </p>
          <p>
            示例：截图里 194 行 / 8 文件，超过 150 行阈值 → 判定「强制拆分」。点「交给 Agent 拆分」会创建一条待办，
            要求按功能或目录拆成 2–3 次提交；Agent 回写 done 后，新的建议会重新进入审批。
          </p>
        </div>
      </details>

      <div className="section-head">
        <h2>
          <ShieldCheck size={15} /> 待审批提交建议{" "}
          <span className="count">{pending.length}</span>
        </h2>
        <div className="row" style={{ gap: 8 }}>
          <span className="hint">Agent 只写建议，exe 决定是否、何时、如何提交</span>
          {pending.length > 1 && (
            <button className="btn ghost sm" onClick={rejectStale}>
              清理过期建议
            </button>
          )}
        </div>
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
                    <strong title={p.project}>{projectLabel(snapshot.projects, p.project)}</strong>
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
                <button
                  className="btn ghost"
                  disabled={busy}
                  onClick={() => setReviseId((id) => (id === p.id ? "" : p.id))}
                  title="创建一条待办，把拆分/修改要求交给项目当前 Agent"
                >
                  <Split size={13} /> 交给 Agent 拆分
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

              {reviseId === p.id && (
                <div className="approval-revise">
                  <textarea
                    className="textarea"
                    rows={3}
                    placeholder={`给项目 Agent 的要求（留空则按当前阈值自动拆：>${snapshot.config.splitAboveLines} 行 / >${snapshot.config.splitAboveFiles} 文件）`}
                    value={requirements[p.id] ?? ""}
                    onChange={(e) =>
                      setRequirements((r) => ({ ...r, [p.id]: e.target.value }))
                    }
                  />
                  <div className="row" style={{ justifyContent: "flex-end", gap: 8 }}>
                    <button className="btn ghost sm" onClick={() => setReviseId("")}>
                      取消
                    </button>
                    <button
                      className="btn primary sm"
                      disabled={busy}
                      onClick={() => sendToAgent(p)}
                    >
                      {busy ? "发送中…" : "创建待办并交给 Agent"}
                    </button>
                  </div>
                </div>
              )}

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
