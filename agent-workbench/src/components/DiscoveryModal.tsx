import { useEffect, useMemo, useState } from "react";
import { FolderOpen, FolderSearch, GitBranch, RefreshCw, Search } from "lucide-react";
import { Modal } from "./Modal";
import { api, errText } from "../lib/api";import { shortPath } from "../lib/format";
import type { DiscoveredProject, Snapshot } from "../lib/types";

export function DiscoveryModal({
  snapshot,
  onClose,
  onDone,
  notify,
}: {
  snapshot: Snapshot;
  onClose: () => void;
  onDone: () => Promise<void>;
  notify: (kind: "ok" | "error" | "info", message: string) => void;
}) {
  const [items, setItems] = useState<DiscoveredProject[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");
  const [onlyGit, setOnlyGit] = useState(false);
  const [busy, setBusy] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [installGuard, setInstallGuard] = useState(false);
  const [injectContract, setInjectContract] = useState(false);

  const scan = async () => {
    setScanning(true);
    try {
      const list = await api.discoverProjects();
      setItems(list);
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setScanning(false);
    }
  };

  useEffect(() => {
    scan();
  }, []);

  const list = useMemo(() => {
    if (!items) return [];
    const q = query.trim().toLowerCase();
    return items.filter((p) => (onlyGit ? p.isGit : true)).filter((p) =>
      q ? `${p.name} ${p.path} ${p.source}`.toLowerCase().includes(q) : true,
    );
  }, [items, query, onlyGit]);

  const toggle = (path: string, registered: boolean) => {
    if (registered) return;
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const addSelected = async () => {
    if (selected.size === 0) return;
    setBusy(true);
    let ok = 0;
    try {
      for (const path of selected) {
        await api.addProject(path, { installGuard, injectContract });
        ok += 1;
      }
      notify("ok", `已登记 ${ok} 个项目`);
      await onDone();
      onClose();
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      wide
      title="自动发现项目目录"
      subtitle="从各 Agent 会话记录的工作目录中发现项目，不扫描 Desktop / Documents / 全盘"
      onClose={onClose}
      footer={
        <>
          <span className="muted small">
            已登记 {snapshot.projects.length} 个项目 · 选中 {selected.size} 个
          </span>
          <div className="grow" />
          <button className="btn ghost" onClick={onClose}>
            取消
          </button>
          <button
            className="btn primary"
            onClick={addSelected}
            disabled={busy || selected.size === 0}
          >
            <FolderSearch size={14} /> {busy ? "登记中…" : `登记选中 ${selected.size} 个`}
          </button>
        </>
      }
    >
      <div className="toolbar" style={{ marginBottom: 12 }}>
        <div className="toolbar-left">
          <div style={{ position: "relative" }}>
            <Search
              size={13}
              style={{
                position: "absolute",
                left: 10,
                top: 9,
                color: "var(--text-3)",
                pointerEvents: "none",
              }}
            />
            <input
              className="input"
              style={{ width: 240, paddingLeft: 29, paddingTop: 7, paddingBottom: 7 }}
              placeholder="搜索项目名 / 路径 / 来源"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <label className="check">
            <input
              type="checkbox"
              checked={onlyGit}
              onChange={(e) => setOnlyGit(e.target.checked)}
            />
            只看 Git 仓库
          </label>
        </div>
        <div className="toolbar-right">
          <label className="check" title="写入 .git/hooks/pre-commit 与 pre-push，终端提交/推送会被检查">
            <input
              type="checkbox"
              checked={installGuard}
              onChange={(e) => setInstallGuard(e.target.checked)}
            />
            同时安装 Git 守卫
          </label>
          <label className="check" title="改写项目里的 AGENTS.md / CLAUDE.md 等指令文件">
            <input
              type="checkbox"
              checked={injectContract}
              onChange={(e) => setInjectContract(e.target.checked)}
            />
            同时注入契约
          </label>
          <button className="btn ghost sm" onClick={scan} disabled={scanning}>
            <RefreshCw size={12} className={scanning ? "spin" : ""} /> 重新扫描
          </button>
        </div>
      </div>

      {items === null ? (
        <div className="muted small" style={{ padding: "28px 0", textAlign: "center" }}>
          正在汇总 Agent 会话中的工作目录…
        </div>
      ) : list.length === 0 ? (
        <div className="muted small" style={{ padding: "28px 0", textAlign: "center" }}>
          没有从 Agent 会话中发现新的项目目录。可以点「添加项目目录」手动选择。
        </div>
      ) : (
        <div className="discover-list">
          {list.map((p) => (
            <label
              key={p.path}
              className={`discover-row${p.registered ? " registered" : ""}${
                selected.has(p.path) ? " checked" : ""
              }`}
            >
              <input
                type="checkbox"
                checked={p.registered || selected.has(p.path)}
                disabled={p.registered}
                onChange={() => toggle(p.path, p.registered)}
              />
              <div className="discover-main">
                <div className="discover-title">
                  <strong>{p.name}</strong>
                  <span className="chip muted">{p.source}</span>
                  {p.isGit && (
                    <span className="chip accent">
                      <GitBranch size={9} /> git
                    </span>
                  )}
                  {p.registered && <span className="chip ok">已登记</span>}
                </div>
                <div className="discover-path-row">
                  <span className="discover-path mono" title={p.path}>
                    {shortPath(p.path, 78)}
                  </span>
                  <button
                    type="button"
                    className="chip-btn"
                    title="打开目录确认内容"
                    onClick={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      api.openPath(p.path).catch((e) => notify("error", errText(e)));
                    }}
                  >
                    <FolderOpen size={11} /> 打开目录
                  </button>
                </div>
                <div className="discover-markers">
                  {p.markers.slice(0, 6).map((m) => (
                    <span className="file-chip" key={m}>
                      {m}
                    </span>
                  ))}
                </div>
              </div>
            </label>
          ))}
        </div>
      )}
    </Modal>
  );
}
