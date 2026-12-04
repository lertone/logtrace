# Log Trace · Agent 账本工作台

本地优先的 Agent 工作记录中间件与项目工作台。它不替代任何 Agent，而是给项目注入一条轻量契约，让 Agent 把「做了什么、版本走到哪、下一步是什么」写进本地账本；工作台读取账本，呈现待办、进度、Token 用量、耗时与受控提交。

Windows 桌面应用：Tauri 2 + Rust + React，使用系统 WebView2，不内置 Chromium。

## 功能

- **本地账本**：`~/.agent-ledger/ledger.jsonl` 只追加，记录任务汇总、待办状态、提交建议与安全事件。
- **契约 v4**：项目里只保留稳定契约，人设、记忆、技能放在 `~/.agent-ledger/agents/`，随配置自动更新；项目文件不会残留过期的人格快照。
- **多 Agent 支持**：检测 Claude Code、Codex、Copilot、OpenCode/ZCode、WorkBuddy、Cindy、Cursor、Trae、Qoder、豆包等；读取本地会话与 Token 计数。
- **待办执行**：把待办派给项目 Agent；CLI 在 PTY 中运行，实时输出、可中途输入、可停止；没有非交互参数的 CLI 也会自动发送任务文件路径，不需要手动粘贴。
- **Token 用量**：本地网关按项目归属请求级 usage，换 Agent 继续累加；未经过网关的 Agent 用本地会话计数兜底，并明确标注来源。
- **耗时统计**：按项目统计待办从创建到 done 的周期，不依赖 Agent 自报。
- **受控提交**：提交建议、diff budget、密钥扫描；push 只允许通过工作台执行。
- **桌面组件**：右侧常驻小窗，速记、待办、任务状态与进度。

## 下载与安装

在 [Releases](https://github.com/lertone/logtrace/releases) 下载最新 `Log Trace_x.y.z_x64-setup.exe`，安装后首次启动会创建本地数据目录。

要求：Windows 10/11、WebView2 运行时（Windows 11 自带；Windows 10 安装包会引导安装）。

## 开发

前置：Node 18+、Rust stable (MSVC)、WebView2、Git。

```bash
cd agent-workbench
npm install
npm run tauri dev     # 开发
npm run tauri build   # 构建安装包
```

仅前端：`npm run build`。仅后端：`cd src-tauri && cargo test --lib`。

## 数据目录

```
~/.agent-ledger/
├── ledger.jsonl          # 账本（JSONL，只追加）
├── projects.json         # 已登记项目
├── config.json           # 阈值与开关
├── todos.json            # 待办状态
├── agents/               # 每个 Agent 的人设、记忆、技能上下文（自动生成）
├── inbox/                # 项目指令与待办清单
├── personas/             # 人设池与专属记忆
├── skills/               # 技能库
├── llm-calls.jsonl       # 网关请求级 Token 明细
├── injected/             # 契约注入记录与备份
├── proposals/            # 提交建议状态
└── backups/              # 注入、账本、人设删除的备份
```

## 契约与安全

- 项目契约只包含记录规则和指向 `~/.agent-ledger/agents/` 的路径，不嵌入人设原文。
- 人设、记忆或技能变更后，上下文文件会自动重写；契约版本升级时，启动/刷新会替换旧版本段落。
- 写入契约或生成上下文前会脱敏 `github_pat_`、`ghp_`、`sk-` 等密钥格式，避免 Token 进入项目仓库。
- pre-commit 限制单次提交规模并扫描密钥；pre-push 只允许工作台受控推送。
- 应用不会主动读取或上传你的密钥；模型密钥建议使用环境变量。

## Token 统计口径

- 网关：Log Trace 启动的 CLI 会自动指向本机网关，按项目累计请求级 usage，是权威口径。
- 本地会话：WorkBuddy、Cindy 等不经过网关的 Agent，读取其本地会话日志中的 Token 计数，仅作参考。
- 未计量：上游没有返回 usage 的请求会单独标记，不计入权威总量。

## 平台

目前只提供 Windows x64 构建。macOS / Linux 未测试，欢迎提交适配。

## License

MIT，见 [LICENSE](LICENSE)。
