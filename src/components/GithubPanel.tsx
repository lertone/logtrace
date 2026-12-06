import { useEffect, useState } from "react";
import { Github, RefreshCw } from "lucide-react";
import { Modal } from "./Modal";
import { api, errText } from "../lib/api";
import { fmtDateTime, timeAgo } from "../lib/format";
import type { GithubRepoData, ProjectView } from "../lib/types";

export function GithubPanel({
  project,
  notify,
}: {
  project: ProjectView;
  notify: (kind: "ok" | "error" | "info", message: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<GithubRepoData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    setData(null);
    setError("");
  }, [project.id]);

  if (!project.remote.includes("github.com")) return null;

  const load = async () => {
    setLoading(true);
    setError("");
    try {
      const next = await api.githubRepo(project.id);
      setData(next);
      notify("ok", `GitHub 同步完成：${next.owner}/${next.repo}`);
    } catch (e) {
      setError(errText(e));
      notify("error", errText(e));
    } finally {
      setLoading(false);
    }
  };

  const openPanel = () => {
    setOpen(true);
    if (!data) void load();
  };

  return (
    <>
      <button
        className="btn ghost sm"
        onClick={openPanel}
        title="GitHub 聚合（只读）：远程 commits / PR / Issue"
      >
        <Github size={12} /> GitHub
      </button>

      {open && (
        <Modal
          wide
          title="GitHub 聚合"
          subtitle="只读：远程 commits / PR / Issue，与本地账本交叉验证"
          onClose={() => setOpen(false)}
          footer={
            <button className="btn sm" onClick={load} disabled={loading}>
              <RefreshCw size={12} className={loading ? "spin" : ""} />{" "}
              {loading ? "同步中…" : "同步 GitHub"}
            </button>
          }
        >
          {loading && !data ? (
            <div className="muted small" style={{ padding: "8px 0" }}>
              正在读取远程 commits / PR / Issue…
            </div>
          ) : error && !data ? (
            <div className="panel">
              <div className="panel-body muted small" style={{ lineHeight: 1.7 }}>
                同步失败：{error}
                <br />
                可在「设置 → GitHub」配置 Token 后重试。
              </div>
            </div>
          ) : data ? (
            <>
              <div className="github-stats">
                <div>
                  <strong>{data.stars}</strong>
                  <span>Stars</span>
                </div>
                <div>
                  <strong>{data.openIssues}</strong>
                  <span>Open Issues</span>
                </div>
                <div>
                  <strong>{data.commits.length}</strong>
                  <span>Commits</span>
                </div>
                <div>
                  <strong>{data.pulls.length}</strong>
                  <span>Pull Requests</span>
                </div>
                <div className="github-repo">
                  <strong>
                    {data.owner}/{data.repo}
                  </strong>
                  <span>
                    {data.defaultBranch} · 更新于 {timeAgo(data.fetchedAt)}
                  </span>
                </div>
              </div>
              <div className="settings-grid" style={{ marginTop: 12 }}>
                <div className="panel">
                  <div className="panel-head">
                    <div className="panel-title">远程提交</div>
                    <span className="chip muted">{data.commits.length}</span>
                  </div>
                  <div className="github-list">
                    {data.commits.slice(0, 8).map((c) => (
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
                    {data.commits.length === 0 && (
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
                      {data.issues.length + data.pulls.length}
                    </span>
                  </div>
                  <div className="github-list">
                    {[...data.pulls, ...data.issues].slice(0, 10).map((i) => (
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
                    {data.issues.length + data.pulls.length === 0 && (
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
        </Modal>
      )}
    </>
  );
}