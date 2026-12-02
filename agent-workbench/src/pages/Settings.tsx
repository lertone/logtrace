import { useEffect, useState } from "react";
import {
  CheckCircle2,
  Cloud,
  Cpu,
  FolderOpen,
  HardDrive,
  Lock,
  RefreshCw,
  Save,
  Settings2,
  ShieldCheck,
  Trash2,
  Unlock,
} from "lucide-react";
import type {
  AclStatus,
  AppInfo,
  AssistantStatus,
  Config,
  GithubConfigView,
  Snapshot,
} from "../lib/types";
import { api, errText } from "../lib/api";
import { useDialog } from "../components/Dialog";
import { shortPath } from "../lib/format";
import { useAssistant } from "../lib/assistant-store";

function fmtSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const MODEL_PRESETS = [
  { name: "OpenAI", base: "https://api.openai.com/v1", model: "gpt-4o-mini" },
  { name: "DeepSeek", base: "https://api.deepseek.com/v1", model: "deepseek-chat" },
  { name: "Kimi", base: "https://api.moonshot.cn/v1", model: "moonshot-v1-8k" },
  {
    name: "通义千问",
    base: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    model: "qwen-plus",
  },
  { name: "智谱 GLM", base: "https://open.bigmodel.cn/api/paas/v4", model: "glm-4-flash" },
  { name: "OpenRouter", base: "https://openrouter.ai/api/v1", model: "openai/gpt-4o-mini" },
  {
    name: "硅基流动",
    base: "https://api.siliconflow.cn/v1",
    model: "Qwen/Qwen2.5-7B-Instruct",
  },
  { name: "xAI Grok", base: "https://api.x.ai/v1", model: "grok-2-latest" },
  {
    name: "Gemini",
    base: "https://generativelanguage.googleapis.com/v1beta/openai",
    model: "gemini-2.0-flash",
  },
  {
    name: "火山方舟",
    base: "https://ark.cn-beijing.volces.com/api/v3",
    model: "doubao-1-5-pro-32k-250115",
  },
  { name: "腾讯混元", base: "https://api.hunyuan.cloud.tencent.com/v1", model: "hunyuan-turbo" },
  {
    name: "百度千帆",
    base: "https://qianfan.baidubce.com/v2",
    model: "ernie-4.0-8k-latest",
  },
  { name: "MiniMax", base: "https://api.minimax.chat/v1", model: "MiniMax-Text-01" },
  {
    name: "Groq",
    base: "https://api.groq.com/openai/v1",
    model: "llama-3.3-70b-versatile",
  },
  { name: "Mistral", base: "https://api.mistral.ai/v1", model: "mistral-large-latest" },
  { name: "Ollama", base: "http://127.0.0.1:11434/v1", model: "qwen2.5:7b" },
  { name: "LM Studio", base: "http://127.0.0.1:1234/v1", model: "local-model" },
];

export function Settings({
  snapshot,
  refresh,
  notify,
  onCleanup,
}: {
  snapshot: Snapshot;
  refresh: () => Promise<void>;
  notify: (kind: "ok" | "error" | "info", message: string) => void;
  onCleanup: () => void;
}) {
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [draft, setDraft] = useState<Config>(snapshot.config);
  const [saving, setSaving] = useState(false);
  const [gh, setGh] = useState<GithubConfigView | null>(null);
  const [token, setToken] = useState("");
  const [syncRepo, setSyncRepo] = useState("");
  const [ghBusy, setGhBusy] = useState("");
  const [cleanupBusy, setCleanupBusy] = useState(false);
  const [acl, setAcl] = useState<AclStatus | null>(null);
  const [aclBusy, setAclBusy] = useState(false);
  const [assistant, setAssistant] = useState<AssistantStatus | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [keyBusy, setKeyBusy] = useState(false);
  const dialog = useDialog();
  const { refreshStatus: refreshAssistantStatus } = useAssistant();

  const loadInfo = async () => {
    try {
      setInfo(await api.appInfo());
    } catch (e) {
      notify("error", errText(e));
    }
  };

  const loadGithub = async () => {
    try {
      const cfg = await api.githubConfig();
      setGh(cfg);
      setSyncRepo(cfg.syncRepo);
    } catch (e) {
      notify("error", errText(e));
    }
  };

  useEffect(() => {
    loadInfo();
    loadGithub();
    api.aclStatus().then(setAcl).catch(() => {});
    api.assistantStatus().then(setAssistant).catch(() => {});
  }, []);

  useEffect(() => {
    setDraft(snapshot.config);
  }, [snapshot.config]);

  const saveConfig = async () => {
    setSaving(true);
    try {
      await api.updateConfig(draft);
      notify("ok", "参数已保存");
      await refresh();
      await loadInfo();
      api.assistantStatus().then(setAssistant).catch(() => {});
      await refreshAssistantStatus();
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setSaving(false);
    }
  };

  const cleanup = async () => {
    setCleanupBusy(true);
    try {
      const r = await api.cleanupBackups(snapshot.config.backupKeep || 5);
      notify(
        "ok",
        `按「每文件保留 ${snapshot.config.backupKeep || 5} 份」清理 ${r.removed} 个旧备份，释放 ${fmtSize(r.freed)}`,
      );
      await loadInfo();
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setCleanupBusy(false);
    }
  };

  const installGuard = async (projectId: string, name: string) => {
    const ok = await dialog.confirm({
      title: "安装 Git 守卫",
      message: `为「${name}」安装 pre-commit + pre-push 守卫？\n安装后该仓库的 git push 只能在 Log Trace 中执行。`,
      confirmText: "安装",
    });
    if (!ok) return;
    try {
      const r = await api.installGuard(projectId);
      notify("ok", r.message);
      await refresh();
    } catch (e) {
      notify("error", errText(e));
    }
  };

  const uninstallGuard = async (projectId: string, name: string) => {
    const ok = await dialog.confirm({
      title: "移除 Git 守卫",
      message: `移除「${name}」的 Log Trace Git 守卫？原有 hook 会恢复。`,
      confirmText: "移除",
      danger: true,
    });
    if (!ok) return;
    try {
      const r = await api.uninstallGuard(projectId);
      notify("ok", r.message);
      await refresh();
    } catch (e) {
      notify("error", errText(e));
    }
  };

  const saveGithub = async (withToken: boolean) => {
    setGhBusy("save");
    try {
      const cfg = await api.githubSave(
        withToken && token.trim() ? token.trim() : undefined,
        syncRepo.trim(),
      );
      setGh(cfg);
      setToken("");
      notify("ok", "GitHub 配置已保存");
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setGhBusy("");
    }
  };

  const testGithub = async () => {
    setGhBusy("test");
    try {
      const login = await api.githubTest();
      notify("ok", `GitHub 连接成功：@${login}`);
      await loadGithub();
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setGhBusy("");
    }
  };

  const useGh = async () => {
    setGhBusy("gh");
    try {
      const cfg = await api.githubUseGh();
      setGh(cfg);
      notify("ok", `已切换到 gh 登录${cfg.ghLogin ? `：@${cfg.ghLogin}` : ""}`);
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setGhBusy("");
    }
  };

  const saveKey = async (clear = false) => {
    setKeyBusy(true);
    try {
      if (clear) {
        const status = await api.assistantSetKey(null);
        setAssistant(status);
        await refreshAssistantStatus();
        notify("ok", "已清除内存中的 API Key");
        return;
      }
      // Save the model/endpoint and enable the assistant in the same click.
      const saved = await api.updateConfig({ ...draft, assistantEnabled: true });
      setDraft(saved);
      let status = await api.assistantStatus();
      if (apiKey.trim()) {
        status = await api.assistantSetKey(apiKey.trim());
        setApiKey("");
      }
      setAssistant(status);
      await refreshAssistantStatus();
      notify(
        "ok",
        status.keyPresent
          ? "AI 助理已启用；API Key 只保存在本次运行内存"
          : "模型已保存；还没有 API Key，请在下方填入",
      );
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setKeyBusy(false);
    }
  };

  const testAssistant = async () => {
    setKeyBusy(true);
    try {
      const reply = await api.assistantChat([
        { role: "user", content: "只回复一句：连接正常" },
      ]);
      notify("ok", `API 连接成功：${reply.slice(0, 60)}`);
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setKeyBusy(false);
    }
  };

  const syncLedger = async () => {
    setGhBusy("sync");
    try {
      const url = await api.githubSync();
      notify("ok", `账本已同步：${url}`);
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setGhBusy("");
    }
  };

  const pullLedger = async () => {
    setGhBusy("pull");
    try {
      const added = await api.githubPull();
      notify("ok", added > 0 ? `已合并 ${added} 条远程账本记录` : "远程账本没有新记录");
      await refresh();
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setGhBusy("");
    }
  };

  const checkUpdate = async () => {
    setGhBusy("update");
    try {
      notify("info", await api.githubCheckUpdate());
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setGhBusy("");
    }
  };

  const hardenAcl = async () => {
    const ok = await dialog.confirm({
      title: "加固数据目录 ACL",
      message:
        "加固数据目录 ACL？会禁用 ~/.agent-ledger 的权限继承，并确保当前用户拥有完全控制。不会删除任何数据。",
      confirmText: "加固",
    });
    if (!ok) return;
    setAclBusy(true);
    try {
      notify("ok", await api.hardenDataAcl());
      setAcl(await api.aclStatus());
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setAclBusy(false);
    }
  };

  const relaxAcl = async () => {
    const ok = await dialog.confirm({
      title: "解除数据目录 ACL 加固",
      message:
        "解除后 ~/.agent-ledger 会恢复从父目录继承权限，并移除显式授权。不会删除任何数据，但同一台电脑上的其他 Windows 账号可能重新看到账本。",
      confirmText: "解除加固",
      danger: true,
    });
    if (!ok) return;
    setAclBusy(true);
    try {
      notify("ok", await api.relaxDataAcl());
      setAcl(await api.aclStatus());
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setAclBusy(false);
    }
  };

  const gitProjects = snapshot.projects.filter((p) => p.isGit);

  return (
    <div>
      <div className="settings-grid">
        <div className="panel">
          <div className="panel-head">
            <div className="panel-title">
              <Cpu size={14} /> 应用信息
            </div>
            <span className="chip accent">v{info?.version ?? "0.1.0"}</span>
          </div>
          <div className="panel-body" style={{ paddingTop: 6 }}>
            <div className="kv-row">
              <span className="k">应用版本</span>
              <span className="v">{info?.version ?? "读取中…"}</span>
            </div>
            <div className="kv-row">
              <span className="k">运行时</span>
              <span className="v">Tauri {info?.tauriVersion ?? "2"} · 系统 WebView2</span>
            </div>
            <div className="kv-row">
              <span className="k">已检测 Agent</span>
              <span className="v">{info?.agentCount ?? snapshot.stats.installedAgents} 个</span>
            </div>
            <div className="kv-row">
              <span className="k">本地数据</span>
              <span className="v">
                {fmtSize(info?.dataSize ?? 0)} · {shortPath(info?.dataDir ?? "", 44)}
              </span>
            </div>
            <div className="kv-row">
              <span className="k">注入备份</span>
              <span className="v">
                {info?.backupCount ?? 0} 个 · {fmtSize(info?.backupSize ?? 0)}
              </span>
            </div>
            <div className="row" style={{ marginTop: 12, flexWrap: "wrap" }}>
              <button className="btn sm" onClick={() => api.openPath(info?.dataDir ?? "")}>
                <FolderOpen size={12} /> 打开数据目录
              </button>
              <button className="btn sm" onClick={onCleanup}>
                <Trash2 size={12} /> 清理加速
              </button>
              <button className="btn sm" onClick={checkUpdate} disabled={ghBusy === "update"}>
                <RefreshCw size={12} className={ghBusy === "update" ? "spin" : ""} /> 检查更新
              </button>
            </div>
            <p className="muted small" style={{ lineHeight: 1.7, marginTop: 10 }}>
              检查更新使用下方「账本同步仓库」（owner/repo）的 Releases/Tags；该仓库没有 Release 时会
              回退到 Tags，不再报 404。当前版本 {info?.version ?? "—"}。
            </p>
          </div>
        </div>

        <div className="panel">
          <div className="panel-head">
            <div className="panel-title">
              <Settings2 size={14} /> 阈值与行为
            </div>
            <button className="btn primary sm" onClick={saveConfig} disabled={saving}>
              <Save size={12} /> {saving ? "保存中…" : "保存参数"}
            </button>
          </div>
          <div className="panel-body">
            <div className="config-grid">
              {(
                [
                  ["autoAllowMaxLines", "自动放行行数", draft.autoAllowMaxLines],
                  ["autoAllowMaxFiles", "自动放行文件数", draft.autoAllowMaxFiles],
                  ["splitAboveLines", "强制拆分行数", draft.splitAboveLines],
                  ["splitAboveFiles", "强制拆分文件数", draft.splitAboveFiles],
                  ["maxCommitsPerHour", "每小时提交上限", draft.maxCommitsPerHour],
                  ["backupKeep", "每文件保留备份数", draft.backupKeep],
                ] as const
              ).map(([key, label, value]) => (
                <div className="field" key={key} style={{ marginBottom: 0 }}>
                  <label>{label}</label>
                  <input
                    className="input"
                    type="number"
                    value={value}
                    onChange={(e) =>
                      setDraft({ ...draft, [key]: Number(e.target.value) || 0 })
                    }
                  />
                </div>
              ))}
            </div>
            <div className="divider" />
            <div className="switch-row">
              <div>
                <strong style={{ fontSize: 12.5 }}>工作区变更兜底记录</strong>
                <p className="muted small" style={{ marginTop: 2 }}>
                  Agent 不写账本时，Log Trace 监听项目文件变化，安静 15 秒后自动记一条
                  workspace_change（忽略契约文件与 .git / node_modules）。
                </p>
              </div>
              <label className="check">
                <input
                  type="checkbox"
                  checked={draft.watchWorkspace}
                  onChange={(e) => setDraft({ ...draft, watchWorkspace: e.target.checked })}
                />
                启用
              </label>
            </div>
            <div className="switch-row">
              <div>
                <strong style={{ fontSize: 12.5 }}>推送拦截策略</strong>
                <p className="muted small" style={{ marginTop: 2 }}>
                  记录当前偏好；实际拦截由每个项目安装的 pre-push 钩子执行。
                </p>
              </div>
              <label className="check">
                <input
                  type="checkbox"
                  checked={draft.blockPush}
                  onChange={(e) => setDraft({ ...draft, blockPush: e.target.checked })}
                />
                仅允许工作台推送
              </label>
            </div>
            <div className="switch-row">
              <div>
                <strong style={{ fontSize: 12.5 }}>无人值守自动提交</strong>
                <p className="muted small" style={{ marginTop: 2 }}>
                  仅自动执行阈值引擎判定为「自动放行」的提交建议；超过自动阈值的一律留在审批闸门。
                  后台每 30 秒检查一次，提交前仍会跑密钥扫描。
                </p>
              </div>
              <label className="check">
                <input
                  type="checkbox"
                  checked={draft.autoCommit}
                  onChange={(e) => setDraft({ ...draft, autoCommit: e.target.checked })}
                />
                启用
              </label>
            </div>
          </div>
        </div>
      </div>

      <div className="section-head">
        <h2>
          <ShieldCheck size={15} /> 安全守卫
        </h2>
        <span className="hint">Git 双钩子对所有 Agent 生效；Claude PreToolUse 只覆盖 Claude</span>
      </div>
      <div className="panel">
        <div className="panel-body" style={{ paddingTop: 10 }}>
          {gitProjects.length === 0 ? (
            <div className="muted small">还没有 Git 项目。</div>
          ) : (
            gitProjects.map((p) => (
              <div className="switch-row" key={p.id}>
                <div>
                  <strong style={{ fontSize: 12.5 }}>{p.name}</strong>
                  <p className="muted small" style={{ marginTop: 2 }}>
                    {p.guardState === "installed"
                      ? "pre-commit + pre-push 已安装"
                      : p.guardState === "partial"
                        ? "只安装了一部分，建议重装或卸载"
                        : "未安装守卫"}
                    {p.remote ? ` · ${shortPath(p.remote, 40)}` : ""}
                  </p>
                </div>
                <div className="row">
                  <button
                    className="btn sm"
                    onClick={() => installGuard(p.id, p.name)}
                  >
                    安装 / 修复
                  </button>
                  <button
                    className="btn ghost sm"
                    onClick={() => uninstallGuard(p.id, p.name)}
                  >
                    卸载
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      <div className="panel" style={{ marginTop: 12 }}>
        <div className="panel-body row" style={{ gap: 16, flexWrap: "wrap" }}>
          <div style={{ flex: 1, minWidth: 280 }}>
            <div className="row" style={{ marginBottom: 4 }}>
              <strong style={{ fontSize: 12.5 }}>OS ACL（可选加固）</strong>
              <span className={`chip ${acl?.protected ? "ok" : "muted"}`}>
                {acl?.protected ? "已独立" : "继承父目录权限"}
              </span>
            </div>
            <p className="muted small" style={{ lineHeight: 1.7 }}>
              OS ACL 加固＝给 <span className="mono">~/.agent-ledger</span>{" "}
              单独设置 Windows 文件夹权限：断开从父目录继承的权限，只保留当前用户的完全控制。
              它防的是「同一台电脑上的其他 Windows 账号」偷看或改写账本、待办与 Git 守卫；
              不加密文件，也不会影响项目目录、Git 或 Agent。单人自用电脑可以不加固；共用电脑、
              多人共用账号或放在公共机器上时建议开启。底层使用系统的 icacls，失败时会原样保留权限；
              需要还原时点「解除加固」，会恢复继承并移除显式授权。
            </p>
            <p className="mono small muted" style={{ lineHeight: 1.6, wordBreak: "break-all" }}>
              {acl?.detail}
            </p>
          </div>
          <div className="row" style={{ gap: 8 }}>
            <button className="btn" onClick={hardenAcl} disabled={aclBusy}>
              <Lock size={12} /> {aclBusy ? "处理中…" : "加固数据目录 ACL"}
            </button>
            <button className="btn ghost" onClick={relaxAcl} disabled={aclBusy}>
              <Unlock size={12} /> 解除加固
            </button>
          </div>
        </div>
      </div>

      <div className="section-head">
        <h2>
          <HardDrive size={15} /> 备份与存储
        </h2>
      </div>
      <div className="panel">
        <div className="panel-body row" style={{ gap: 16, flexWrap: "wrap" }}>
          <div style={{ flex: 1, minWidth: 260 }}>
            <div className="kv-row">
              <span className="k">注入备份</span>
              <span className="v">
                {info?.backupCount ?? 0} 个 · {fmtSize(info?.backupSize ?? 0)}
              </span>
            </div>
            <p className="muted small" style={{ lineHeight: 1.7 }}>
              契约升级只保留一份新内容；旧版本在 backups 中按「每文件最近 N 份」自动清理。
              也可以在这里手动清理旧备份。
            </p>
          </div>
          <div className="row">
            <button className="btn" onClick={() => api.openPath(info?.dataDir ?? "")}>
              <FolderOpen size={12} /> 数据目录
            </button>
            <button className="btn danger" onClick={cleanup} disabled={cleanupBusy}>
              <Trash2 size={12} /> {cleanupBusy ? "清理中…" : "按配置清理旧备份"}
            </button>
          </div>
        </div>
      </div>

      <div className="section-head">
        <h2>
          <Cloud size={15} /> GitHub
        </h2>
        <span className={`chip ${gh?.mode ? "ok" : "muted"}`}>
          {gh?.mode === "gh"
            ? `gh 登录${gh.ghLogin ? ` @${gh.ghLogin}` : ""}`
            : gh?.mode === "token"
              ? `Token ${gh.tokenHint}`
              : "未配置"}
        </span>
      </div>
      <div className="panel">
        <div className="panel-body">
          <p className="muted small" style={{ lineHeight: 1.8, marginBottom: 14 }}>
            这里的「同步仓库」只保存你的 Log Trace 账本数据（ledger/设备名.jsonl），用于多设备合并；
            它<b>不是</b>项目代码仓库。项目代码推送在「项目与注入」页的「受控推送」里，推送到各项目自己的
            Git remote。Token 只保存在本机 <span className="mono">~/.agent-ledger/github.json</span>，
            不会写入项目、契约或交给 Agent。
          </p>

          <div className="switch-row">
            <div style={{ flex: 1, minWidth: 260 }}>
              <strong style={{ fontSize: 12.5 }}>复用本机 GitHub CLI（推荐）</strong>
              <p className="muted small" style={{ marginTop: 2, lineHeight: 1.7 }}>
                Log Trace 直接调用 <span className="mono">gh api</span>，不读取、不保存你的
                Token——和别的 Agent 用 MCP 连 GitHub 是同一思路。没装就先安装，然后在终端执行一次
                <span className="mono"> gh auth login</span>。
                {gh?.ghLogin ? ` 当前已登录 @${gh.ghLogin}。` : gh?.ghAvailable ? " 已安装 gh，但还没登录。" : " 当前未检测到 gh。"}
              </p>
              <div className="row" style={{ marginTop: 6 }}>
                <span className="hint">
                  {gh?.ghAvailable ? "命令：gh auth login" : "下载：https://cli.github.com/"}
                </span>
              </div>
            </div>
            <div className="row">
              <button className="btn sm" onClick={useGh} disabled={ghBusy === "gh"}>
                <CheckCircle2 size={12} /> {ghBusy === "gh" ? "检测中…" : "使用 gh 登录"}
              </button>
              {!gh?.ghAvailable && (
                <button
                  className="btn ghost sm"
                  onClick={() => api.openUrl("https://cli.github.com/")}
                >
                  安装 gh
                </button>
              )}
            </div>
          </div>

          <div className="divider" />

          <p className="muted small" style={{ lineHeight: 1.8, marginBottom: 10 }}>
            也可以手动使用 Personal Access Token：打开下方「创建 Token」，勾选
            <span className="mono"> repo </span>（fine-grained 则给 Contents 读写），生成后复制
            <span className="mono"> github_pat_…</span> 粘贴到输入框。PAT 适合没有 gh 的机器，
            但需要自己管理过期时间。
          </p>
          <div className="row" style={{ flexWrap: "wrap", marginBottom: 12 }}>
            <button
              className="btn sm"
              onClick={() =>
                api.openUrl(
                  "https://github.com/settings/tokens/new?scopes=repo&description=LogTrace",
                )
              }
            >
              创建 Token
            </button>
            <button
              className="btn sm"
              onClick={() =>
                api.openUrl("https://github.com/new?name=logtrace-ledger&visibility=private")
              }
            >
              创建私有同步仓库
            </button>
            <span className="hint">令牌生成后复制粘贴到下方，只保存在本机</span>
          </div>
          <div className="field">
            <label>
              Personal Access Token{" "}
              {gh?.login && <span className="muted">已连接 @{gh.login}</span>}
            </label>
            <input
              className="input"
              type="password"
              placeholder={gh?.tokenSet ? `已保存 ${gh.tokenHint}，留空则不修改` : "github_pat_..."}
              value={token}
              onChange={(e) => setToken(e.target.value)}
            />
          </div>
          <div className="field">
            <label>账本同步 / 检查更新仓库（owner/repo，建议私有仓库）</label>
            <input
              className="input"
              placeholder="your-name/logtrace-ledger"
              value={syncRepo}
              onChange={(e) => setSyncRepo(e.target.value)}
            />
          </div>
          <div className="panel" style={{ marginTop: 4, background: "rgba(255,255,255,0.02)" }}>
            <div className="panel-body" style={{ paddingTop: 10 }}>
              <strong style={{ fontSize: 12.5 }}>私人仓库 → 邀请合作者 → 成品后转公开</strong>
              <ol className="muted small" style={{ lineHeight: 1.8, margin: "6px 0 8px 18px" }}>
                <li>在 GitHub 创建仓库时选「Private」，先不要勾选许可证，方便之后决定。</li>
                <li>邀请合作者：仓库 Settings → Collaborators → Add people，输入对方 GitHub 用户名。</li>
                <li>成品后转公开：Settings → General → 最下方 Danger Zone → Change repository visibility → Public。</li>
                <li>
                  想「开源但不许商用」要注意：MIT / Apache / GPL 都允许商用，属于 OSI 开源；
                  禁止商用要用 PolyForm Noncommercial 1.0.0 或 CC BY-NC 4.0 这类 source-available
                  许可证，并在仓库里放 LICENSE 文件。
                </li>
              </ol>
              <div className="row" style={{ flexWrap: "wrap" }}>
                <button
                  className="btn sm"
                  onClick={() => api.openUrl("https://github.com/new")}
                >
                  新建仓库
                </button>
                {syncRepo.trim().split("/").length === 2 && (
                  <>
                    <button
                      className="btn sm"
                      onClick={() =>
                        api.openUrl(
                          `https://github.com/${syncRepo.trim()}/settings/access`,
                        )
                      }
                    >
                      合作者设置
                    </button>
                    <button
                      className="btn sm"
                      onClick={() =>
                        api.openUrl(`https://github.com/${syncRepo.trim()}/settings`)
                      }
                    >
                      修改可见性
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
          <div className="row" style={{ flexWrap: "wrap", marginTop: 10 }}>
            <button className="btn primary" onClick={() => saveGithub(true)} disabled={ghBusy === "save"}>
              <Lock size={12} /> 保存配置
            </button>
            <button className="btn" onClick={testGithub} disabled={ghBusy === "test"}>
              <CheckCircle2 size={12} /> {ghBusy === "test" ? "测试中…" : "测试连接"}
            </button>
            <button className="btn" onClick={syncLedger} disabled={ghBusy === "sync"}>
              <Cloud size={12} /> {ghBusy === "sync" ? "同步中…" : "推送账本快照"}
            </button>
            <button className="btn" onClick={pullLedger} disabled={ghBusy === "pull"}>
              <Cloud size={12} /> {ghBusy === "pull" ? "拉取中…" : "拉取并合并账本"}
            </button>
          </div>
          <p className="muted small" style={{ lineHeight: 1.7, marginTop: 12 }}>
            项目级 GitHub 数据（commits / PR / issues）在「进度折线」页按项目同步；
            这里负责全局 Token 与账本跨设备同步。GitHub 写权限不交给任何 Agent。
          </p>
        </div>
      </div>

      <div className="section-head">
        <h2>
          <Cpu size={15} /> API 助理模型
        </h2>
        <span className={`chip ${assistant?.keyPresent ? "ok" : "muted"}`}>
          {assistant?.detail ?? "读取中…"}
        </span>
      </div>
      <div className="panel">
        <div className="panel-body">
          <p className="muted small" style={{ lineHeight: 1.8, marginBottom: 12 }}>
            支持任意 OpenAI 兼容接口，不限于预设。API Key 可以直接填在下面：
            <b>只保存在本次运行的内存里</b>，不写入磁盘、账本或项目，退出应用即消失；
            也仍然兼容环境变量 <span className="mono">LOGTRACE_API_KEY</span>。AI 助理工作区在左侧
            「AI 助理」页。
          </p>
          <div className="assistant-presets">
            {MODEL_PRESETS.map((preset) => (
              <button
                key={preset.name}
                className="chip"
                onClick={() =>
                  setDraft({
                    ...draft,
                    assistantBaseUrl: preset.base,
                    assistantModel: preset.model,
                  })
                }
              >
                {preset.name}
              </button>
            ))}
            <span className="hint">点一下填入预设，也可以直接手填任意兼容地址</span>
          </div>
          <div className="switch-row">
            <div>
              <strong style={{ fontSize: 12.5 }}>启用 API 助理</strong>
              <p className="muted small" style={{ marginTop: 2 }}>
                不启用时，审批闸门仍可手动填写提交信息，不影响其他功能。
              </p>
            </div>
            <label className="check">
              <input
                type="checkbox"
                checked={draft.assistantEnabled}
                onChange={(e) => setDraft({ ...draft, assistantEnabled: e.target.checked })}
              />
              启用
            </label>
          </div>
          <div className="config-grid">
            <div className="field" style={{ marginBottom: 0 }}>
              <label>Base URL</label>
              <input
                className="input"
                placeholder="https://api.openai.com/v1"
                value={draft.assistantBaseUrl}
                onChange={(e) => setDraft({ ...draft, assistantBaseUrl: e.target.value })}
              />
            </div>
            <div className="field" style={{ marginBottom: 0 }}>
              <label>模型名</label>
              <input
                className="input"
                placeholder="gpt-4o-mini / deepseek-chat / …"
                value={draft.assistantModel}
                onChange={(e) => setDraft({ ...draft, assistantModel: e.target.value })}
              />
            </div>
          </div>
          <div className="field" style={{ marginTop: 12 }}>
            <label>
              API Key{" "}
              <span className="muted">
                {assistant?.keySource === "memory"
                  ? "已保存在本次运行内存"
                  : assistant?.keySource === "env"
                    ? "正在使用环境变量 LOGTRACE_API_KEY"
                    : assistant?.keySource === "local"
                      ? "本地端点无需 Key"
                      : "未配置"}
              </span>
            </label>
            <div className="row" style={{ gap: 8 }}>
              <input
                className="input"
                type="password"
                placeholder="sk-...（仅内存，不落盘）"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") saveKey();
                }}
              />
              <button className="btn primary" onClick={() => saveKey()} disabled={keyBusy}>
                <Lock size={12} /> {keyBusy ? "保存中…" : "保存并启用"}
              </button>
              <button className="btn" onClick={testAssistant} disabled={keyBusy}>
                测试连接
              </button>
              <button className="btn ghost" onClick={() => saveKey(true)} disabled={keyBusy}>
                清除
              </button>
            </div>
          </div>
          <p className="muted small" style={{ marginTop: 10 }}>
            「保存并启用」会同时保存 Base URL / 模型并打开 API 助理。密钥只在内存中，重启应用后需要重新输入；
            当前状态：{assistant?.detail ?? "读取中…"}
          </p>
        </div>
      </div>
    </div>
  );
}
