import { useMemo, useState } from "react";
import { Bot, RefreshCw, Search, ShieldCheck, TerminalSquare } from "lucide-react";
import type { Snapshot } from "../lib/types";
import { api, errText } from "../lib/api";
import { categoryLabel } from "../lib/format";
import { AgentIcon } from "../components/AgentIcon";

export function Agents({
  snapshot,
  refresh,
  notify,
}: {
  snapshot: Snapshot;
  refresh: () => Promise<void>;
  notify: (kind: "ok" | "error" | "info", message: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [region, setRegion] = useState<"all" | "cn" | "global" | "local">("all");
  const [showAll, setShowAll] = useState(false);
  const [installingHooks, setInstallingHooks] = useState(false);
  const [scanning, setScanning] = useState(false);

  const claude = snapshot.agents.find((a) => a.id === "claude-code");

  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    return snapshot.agents
      .filter((a) => (showAll ? true : a.installed))
      .filter((a) => (region === "all" ? true : a.region === region))
      .filter((a) =>
        q
          ? `${a.name} ${a.vendor} ${a.description} ${a.instructionFile}`
              .toLowerCase()
              .includes(q)
          : true,
      )
      .sort((a, b) => {
        if (a.installed !== b.installed) return a.installed ? -1 : 1;
        if (a.region !== b.region) return a.region === "cn" ? -1 : 1;
        return a.name.localeCompare(b.name, "zh-CN");
      });
  }, [snapshot.agents, query, region, showAll]);

  const installHooks = async () => {
    setInstallingHooks(true);
    try {
      const r = await api.installClaudeGuard();
      notify(r.installed ? "ok" : "info", r.message);
      await refresh();
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setInstallingHooks(false);
    }
  };

  const rescan = async () => {
    setScanning(true);
    try {
      await api.rescanAgents();
      await refresh();
      notify("ok", "已重新扫描本机 Agent 与账本");
    } finally {
      setScanning(false);
    }
  };

  return (
    <div>
      <div className="toolbar">
        <div className="toolbar-left">
          <div className="seg">
            <button className={!showAll ? "active" : ""} onClick={() => setShowAll(false)}>
              已安装 {snapshot.stats.installedAgents}
            </button>
            <button className={showAll ? "active" : ""} onClick={() => setShowAll(true)}>
              全部 {snapshot.agents.length}
            </button>
          </div>
          <div className="chips-row">
            {(
              [
                ["all", "全部地区"],
                ["cn", "国内"],
                ["global", "国际"],
                ["local", "本机发现"],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                className={`chip-btn${region === k ? " active" : ""}`}
                onClick={() => setRegion(k)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className="toolbar-right">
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
              style={{ width: 210, paddingLeft: 29, paddingTop: 7, paddingBottom: 7 }}
              placeholder="搜索 Agent / 厂商 / 指令文件"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <button className="btn ghost sm" onClick={rescan} disabled={scanning}>
            <RefreshCw size={12} className={scanning ? "spin" : ""} /> 重新扫描
          </button>
          <button
            className="btn primary sm"
            onClick={installHooks}
            disabled={installingHooks || !claude?.installed}
            title={claude?.installed ? "向 ~/.claude/settings.json 合并 PreToolUse 守卫" : "未检测到 Claude Code"}
          >
            <ShieldCheck size={13} /> {installingHooks ? "安装中…" : "安装 Claude 守卫"}
          </button>
        </div>
      </div>

      <div className="panel">
        <div className="panel-head">
          <div className="panel-title">
            <Bot size={14} /> Agent 检测注册表
          </div>
          <span className="hint">
            检测依据：配置目录 / 安装路径 / PATH 命令；注入目标为项目内指令文件
          </span>
        </div>
        <p className="hint" style={{ padding: "0 14px 10px", lineHeight: 1.7 }}>
          CLI / IDE / Desktop 只表示产品形态，不代表共享记忆。各产品只读自己的指令文件
          （CLAUDE.md、AGENTS.md、CODEBUDDY.md 等）；Log Trace 通过同一份人设与账本契约分别注入来对齐，
          不会把一个产品的私有记忆自动同步给另一个。
        </p>
        <div className="agent-table">
          {list.length === 0 ? (
            <div className="panel-body muted small">没有匹配的 Agent。</div>
          ) : (
            list.map((a) => (
              <div className="agent-row" key={a.id}>
                <div className="agent-name">
                  <AgentIcon id={a.id} name={a.name} size={30} />
                  <div style={{ minWidth: 0 }}>
                    <strong title={a.description}>{a.name}</strong>
                    <span>{a.vendor}</span>
                  </div>
                </div>
                <div className="row" style={{ gap: 5 }}>
                  <span className="chip muted">{categoryLabel(a.category)}</span>
                  <span className={`chip ${a.region === "cn" ? "violet" : "info"}`}>
                    {a.region === "cn" ? "国内" : "国际"}
                  </span>
                </div>
                <div>
                  {a.installed ? (
                    <span className="chip ok">
                      <span className="dot ok" /> 已安装
                    </span>
                  ) : (
                    <span className="chip muted">未检测到</span>
                  )}
                </div>
                <div style={{ minWidth: 0 }}>
                  <div className="agent-evidence" title={a.evidence.join("  |  ") || a.command || ""}>
                    {a.evidence[0] || (a.command ? `命令：${a.command}` : "—")}
                  </div>
                  <div className="agent-instruction" title={a.instructionFile}>
                    <TerminalSquare size={9} style={{ verticalAlign: -1, marginRight: 4 }} />
                    {a.instructionFile}
                  </div>
                </div>
                <div style={{ textAlign: "right" }}>
                  {a.supportsHooks ? (
                    <span className="chip accent">Hooks</span>
                  ) : (
                    <span className="chip muted">契约</span>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      <div className="section-head">
        <h2>三层权限架构</h2>
        <span className="hint">第三层 OS ACL 为可选方向，未纳入 MVP</span>
      </div>
      <div className="settings-grid">
        <div className="panel">
          <div className="panel-head">
            <div className="panel-title">
              <ShieldCheck size={14} /> 第一层 · Claude Code PreToolUse
            </div>
            <span className={`chip ${claude?.installed ? "ok" : "muted"}`}>
              {claude?.installed ? "可安装" : "未检测到 Claude Code"}
            </span>
          </div>
          <div className="panel-body small muted" style={{ lineHeight: 1.75 }}>
            向 <span className="mono">~/.claude/settings.json</span> 合并守卫：拦截{" "}
            <span className="mono">git push</span>、<span className="mono">git reset --hard</span>、
            <span className="mono">git commit -a</span>，并限制 Write/Edit 只能写入已登记项目与账本目录。
            只有 Claude Code 提供成熟的 PreToolUse 协议，因此这一层只覆盖 Claude；其余 Agent
            由第二层兜底。</div>
        </div>
        <div className="panel">
          <div className="panel-head">
            <div className="panel-title">
              <ShieldCheck size={14} /> 第二层 · Git 双钩子（跨 Agent）
            </div>
            <span className="chip ok">确定性</span>
          </div>
          <div className="panel-body small muted" style={{ lineHeight: 1.75 }}>
            在每个项目安装 <span className="mono">pre-commit</span>（diff budget + 密钥扫描）与{" "}
            <span className="mono">pre-push</span>（只允许工作台受控推送）。无论提交来自 Claude、
            Cursor、CodeBuddy 还是终端，都必须经过同一套检查，不依赖 Agent 运行时。
          </div>
        </div>
      </div>
    </div>
  );
}
