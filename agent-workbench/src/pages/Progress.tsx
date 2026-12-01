import { useEffect, useMemo, useState } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  Copy,
  GitCommitHorizontal,
  Github,
  History,
  LineChart as LineIcon,
  RefreshCw,
  Download,
  Trash2,
} from "lucide-react";
import type { GitCommit, GithubRepoData, Snapshot } from "../lib/types";
import { api, errText } from "../lib/api";
import { copyText, fmtDate, fmtDateTime, fmtTime, kindMeta, timeAgo } from "../lib/format";

function ChartTip({ active, payload }: any) {
  if (!active || !payload || payload.length === 0) return null;
  const point = payload[0].payload;
  const e = point.entry;
  const meta = kindMeta(e.kind);
  return (
    <div className="tooltip-card">
      <strong>{e.summary || e.message || "（无摘要）"}</strong>
      <span>
        {e.agent} · {fmtDateTime(e.timestamp)}
      </span>
      <br />
      <span>
        {meta.label}
        {e.versionTag && e.versionTag !== "unversioned" ? ` · ${e.versionTag}` : ""}
      </span>
    </div>
  );
}

export function Progress({
  snapshot,
  selectedProjectId,
  onSelectProject,
  onOpenPath,
  refresh,
  notify,
  onDeleteEntry,
}: {
  snapshot: Snapshot;
  selectedProjectId: string;
  onSelectProject: (id: string) => void;
  onOpenPath: (path: string) => void;
  refresh: () => Promise<void>;
  notify: (kind: "ok" | "error" | "info", message: string) => void;
  onDeleteEntry: (id: string) => void;
}) {
  const [metric, setMetric] = useState<"records" | "versions">("records");
  const [commits, setCommits] = useState<GitCommit[]>([]);
  const [loadingCommits, setLoadingCommits] = useState(false);
  const [importing, setImporting] = useState(false);
  const [ghData, setGhData] = useState<GithubRepoData | null>(null);
  const [ghLoading, setGhLoading] = useState(false);

  const project =
    snapshot.projects.find((p) => p.id === selectedProjectId) ?? snapshot.projects[0];

  useEffect(() => {
    setCommits([]);
    setGhData(null);
  }, [project?.id]);

  const importHistory = async () => {
    if (!project) return;
    setImporting(true);
    try {
      const count = await api.importGitHistory(project.id, 200);
      notify(
        count > 0 ? "ok" : "info",
        count > 0
          ? `已导入 ${count} 条 Git 历史到账本与折线`
          : "Git 历史已全部在账本中，没有新增",
      );
      await refresh();
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setImporting(false);
    }
  };

  const loadGithub = async () => {
    if (!project) return;
    setGhLoading(true);
    try {
      const data = await api.githubRepo(project.id);
      setGhData(data);
      notify("ok", `GitHub 同步完成：${data.owner}/${data.repo}`);
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setGhLoading(false);
    }
  };

  const projectEntries = useMemo(() => {
    if (!project) return [];
    return snapshot.entries
      .filter((e) => e.project === project.name && e.kind !== "injection")
      .sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  }, [snapshot.entries, project]);

  const versionEntries = useMemo(
    () =>
      projectEntries.filter(
        (e) => e.versionTag && e.versionTag !== "unversioned" && e.versionTag !== "",
      ),
    [projectEntries],
  );

  const data = useMemo(() => {
    const source = metric === "versions" ? versionEntries : projectEntries;
    return source.map((e, i) => ({
      ts: e.timestamp,
      label:
        metric === "versions"
          ? e.versionTag
          : `${fmtDate(e.timestamp)} ${fmtTime(e.timestamp)}`,
      count: i + 1,
      entry: e,
    }));
  }, [metric, projectEntries, versionEntries]);

  const loadCommits = async () => {
    if (!project) return;
    setLoadingCommits(true);
    try {
      const list = await api.commits(project.id, 20);
      setCommits(list);
      if (list.length === 0) notify("info", "该仓库还没有 Git 提交记录");
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setLoadingCommits(false);
    }
  };

  const copyRestore = async (hash: string) => {
    if (!project) return;
    const cmd = `git -C "${project.path}" checkout ${hash}`;
    const ok = await copyText(cmd);
    notify(ok ? "ok" : "error", ok ? "恢复命令已复制到剪贴板" : "复制失败，请手动复制");
  };

  if (!project) {
    return (
      <div className="empty" style={{ marginTop: 40 }}>
        <div className="empty-icon">
          <LineIcon size={22} />
        </div>
        <h3>还没有可绘制的项目</h3>
        <p>先登记一个项目，再注入记账契约。Agent 产生的第一条记录会成为折线的原点。</p>
      </div>
    );
  }

  return (
    <div>
      <div className="toolbar">
        <div className="chips-row">
          {snapshot.projects.map((p) => (
            <button
              key={p.id}
              className={`chip-btn${p.id === project.id ? " active" : ""}`}
              onClick={() => onSelectProject(p.id)}
            >
              {p.name}
            </button>
          ))}
        </div>
        <div className="toolbar-right">
          <span className="chip mono">{project.currentVersion || "unversioned"}</span>
          <button className="btn ghost sm" onClick={() => onOpenPath(project.path)}>
            打开目录
          </button>
        </div>
      </div>

      <div className="chart-card">
        <div className="chart-head">
          <div>
            <h3>{project.name} · 累积进度</h3>
            <p>
              {metric === "records"
                ? "纵轴为累计有效记录数（不含注入事件），由 Agent 真实工作驱动"
                : "纵轴为版本节点序号，仅保留带 Git commit 的节点"}
            </p>
          </div>
          <div className="chart-tools">
            <div className="seg">
              <button
                className={metric === "records" ? "active" : ""}
                onClick={() => setMetric("records")}
              >
                累计记录
              </button>
              <button
                className={metric === "versions" ? "active" : ""}
                onClick={() => setMetric("versions")}
              >
                版本节点
              </button>
            </div>
          </div>
        </div>

        {data.length === 0 ? (
          <div className="chart-empty">
            {metric === "versions"
              ? "还没有带版本号的节点。让 Agent 在写账本时附带 git short hash。"
              : "还没有账本记录。注入契约后，让 Agent 完成一次真实改动。"}
          </div>
        ) : (
          <ResponsiveContainer width="100%" height={318}>
            <AreaChart data={data} margin={{ top: 18, right: 16, left: -18, bottom: 4 }}>
              <defs>
                <linearGradient id="progress-fill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#6ea8fe" stopOpacity={0.28} />
                  <stop offset="100%" stopColor="#6ea8fe" stopOpacity={0.01} />
                </linearGradient>
              </defs>
              <CartesianGrid stroke="#1e2530" strokeDasharray="3 5" vertical={false} />
              <XAxis
                dataKey="label"
                tick={{ fill: "#6f7a8d", fontSize: 10 }}
                axisLine={{ stroke: "#232a36" }}
                tickLine={false}
                minTickGap={34}
              />
              <YAxis
                allowDecimals={false}
                tick={{ fill: "#6f7a8d", fontSize: 10 }}
                axisLine={false}
                tickLine={false}
                width={44}
              />
              <Tooltip content={<ChartTip />} cursor={{ stroke: "#3a455a", strokeWidth: 1 }} />
              <Area
                type="monotone"
                dataKey="count"
                stroke="#6ea8fe"
                strokeWidth={2}
                fill="url(#progress-fill)"
                dot={{ r: 2.6, fill: "#0a0c10", stroke: "#6ea8fe", strokeWidth: 1.6 }}
                activeDot={{ r: 4, fill: "#6ea8fe" }}
                isAnimationActive={false}
              />
            </AreaChart>
          </ResponsiveContainer>
        )}
      </div>

      <div className="section-head">
        <h2>
          <History size={15} /> 版本节点 <span className="count">{versionEntries.length}</span>
        </h2>
        <div className="row">
          <span className="hint">账本节点 ↔ Git commit 映射，可复制恢复命令</span>
          <button className="btn sm" onClick={importHistory} disabled={importing}>
            <Download size={12} /> {importing ? "导入中…" : "导入 Git 历史"}
          </button>
        </div>
      </div>

      <div className="panel">
        {versionEntries.length === 0 ? (
          <div className="panel-body muted small">
            暂无版本节点。记录里的 <span className="mono">version_tag</span> 会在这里自动关联 Git
            提交。
          </div>
        ) : (
          <div className="version-list">
            {[...versionEntries].reverse().map((e) => (
              <div className="version-row" key={e.id}>
                <span className="version-tag" title={e.versionTag}>
                  {e.versionTag}
                </span>
                <div className="version-main">
                  <strong>{e.summary || e.message}</strong>
                  <span>
                    {e.agent || "未知 Agent"} · {fmtDateTime(e.timestamp)}
                    {e.changeScale ? ` · +${e.changeScale.lines} 行 / ${e.changeScale.files} 文件` : ""}
                  </span>
                </div>
                <button className="btn ghost sm" onClick={() => copyRestore(e.versionTag)}>
                  <Copy size={12} /> 恢复命令
                </button>
                <button
                  className="btn ghost sm"
                  onClick={() => onDeleteEntry(e.id)}
                  title="删除该账本节点（先备份）"
                >
                  <Trash2 size={12} />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {project.isGit && (
        <>
          <div className="section-head">
            <h2>
              <GitCommitHorizontal size={15} /> Git 提交映射
            </h2>
            <div className="row">
              <span className="hint">只读展示，不在此执行回滚</span>
              <button className="btn sm" onClick={loadCommits} disabled={loadingCommits}>
                {loadingCommits ? "读取中…" : "读取最近提交"}
              </button>
            </div>
          </div>
          <div className="panel">
            {commits.length === 0 ? (
              <div className="panel-body muted small">
                点击「读取最近提交」从本机 Git 拉取 <span className="mono">{project.branch || "HEAD"}</span>{" "}
                的提交记录，与账本节点交叉验证。
              </div>
            ) : (
              <div className="version-list">
                {commits.map((c) => (
                  <div className="version-row" key={c.hash}>
                    <span className="version-tag" title={c.hash}>
                      {c.short}
                    </span>
                    <div className="version-main">
                      <strong>{c.subject}</strong>
                      <span>
                        {c.author} · {c.date}
                      </span>
                    </div>
                    <button className="btn ghost sm" onClick={() => copyRestore(c.short)}>
                      <Copy size={12} /> checkout
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}

      {project.remote.includes("github.com") && (
        <>
          <div className="section-head">
            <h2>
              <Github size={15} /> GitHub 聚合
            </h2>
            <div className="row">
              <span className="hint">只读：远程 commits / PR / Issue，与本地账本交叉验证</span>
              <button className="btn sm" onClick={loadGithub} disabled={ghLoading}>
                <RefreshCw size={12} className={ghLoading ? "spin" : ""} />{" "}
                {ghLoading ? "同步中…" : "同步 GitHub"}
              </button>
            </div>
          </div>

          {ghData ? (
            <>
              <div className="github-stats">
                <div>
                  <strong>{ghData.stars}</strong>
                  <span>Stars</span>
                </div>
                <div>
                  <strong>{ghData.openIssues}</strong>
                  <span>Open Issues</span>
                </div>
                <div>
                  <strong>{ghData.commits.length}</strong>
                  <span>Commits</span>
                </div>
                <div>
                  <strong>{ghData.pulls.length}</strong>
                  <span>Pull Requests</span>
                </div>
                <div className="github-repo">
                  <strong>
                    {ghData.owner}/{ghData.repo}
                  </strong>
                  <span>
                    {ghData.defaultBranch} · 更新于 {timeAgo(ghData.fetchedAt)}
                  </span>
                </div>
              </div>
              <div className="settings-grid" style={{ marginTop: 12 }}>
                <div className="panel">
                  <div className="panel-head">
                    <div className="panel-title">远程提交</div>
                    <span className="chip muted">{ghData.commits.length}</span>
                  </div>
                  <div className="github-list">
                    {ghData.commits.slice(0, 8).map((c) => (
                      <div className="github-row" key={c.sha}>
                        <span className="version-tag">{c.short}</span>
                        <div>
                          <strong>{c.message}</strong>
                          <span>
                            {c.author} · {fmtDateTime(c.date)}
                          </span>
                        </div>
                      </div>
                    ))}
                    {ghData.commits.length === 0 && (
                      <div className="muted small" style={{ padding: 12 }}>
                        暂无远程提交
                      </div>
                    )}
                  </div>
                </div>
                <div className="panel">
                  <div className="panel-head">
                    <div className="panel-title">Issues / Pull Requests</div>
                    <span className="chip muted">
                      {ghData.issues.length + ghData.pulls.length}
                    </span>
                  </div>
                  <div className="github-list">
                    {[...ghData.pulls, ...ghData.issues].slice(0, 10).map((i) => (
                      <div className="github-row" key={`${i.isPr}-${i.number}`}>
                        <span className={`chip ${i.isPr ? "violet" : "info"}`}>
                          {i.isPr ? "PR" : "Issue"} #{i.number}
                        </span>
                        <div>
                          <strong>{i.title}</strong>
                          <span>
                            @{i.user} · {i.state} · {timeAgo(i.updatedAt)}
                          </span>
                        </div>
                      </div>
                    ))}
                    {ghData.issues.length + ghData.pulls.length === 0 && (
                      <div className="muted small" style={{ padding: 12 }}>
                        暂无 Issue / PR
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </>
          ) : (
            <div className="panel">
              <div className="panel-body muted small" style={{ lineHeight: 1.7 }}>
                在「设置 → GitHub」配置 Token 后，可读取该 remote 对应的远程 commits、PR 与
                Issue。GitHub 只作为只读感知层，写操作与 push 仍由工作台执行。
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
