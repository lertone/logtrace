# Log Trace · Agent 账本工作台

本地优先的 Agent 工作记录中间件 + 个人 AI 项目工作台（v0.10.0，当前仅交付 Windows x64）。

不替代任何 Agent：向已登记项目的根目录注入一条记账契约，让 Agent 在每次有实质产出的会话结束时，把「做了什么、版本走到哪、下一步是什么」追加到本地账本；工作台读取账本，呈现累积进度折线、版本节点、待办与速记，并用确定性闸门治理 commit / push / release。

应用是标准 Windows 本机 exe（Tauri 2 + Rust + React），界面由系统 WebView2 渲染，不使用 Electron，也不内置 Chromium。

## 核心能力（v0.10.0）

- **手机遥控器（Android）**：桌面设置页生成配对二维码，手机扫码后即可查看项目、待办、审批、用量与速记，并直接启动/停止待办。每台手机独立密钥，请求经 HMAC-SHA256 签名、AES-256-GCM 加密；支持 30 天过期、滑动续期、单独吊销与密钥轮换。同一时间只允许一台手机在线：新设备首次认证成功会让旧设备失效，旧手机需重新扫码。中转服务器只转发密文。
- **速记**：手机或桌面顶部速记会写入账本；桌面首页展示最近速记，可删除并撤销，手机端同样支持。
- **纯读取快照**：Agent 上下文刷新与待办文件同步移到后台 60 秒任务，手机轮询不会触发文件写入，减少界面卡顿。
- **Agent 检测注册表**：内置 70 个国内外 Agent 的配置路径、PATH 命令与项目指令文件映射；同时动态扫描开始菜单快捷方式、注册表卸载项、`%LOCALAPPDATA%/Programs`、`%APPDATA%`、用户 dot 目录与运行进程，把未内置的 Agent 以「本机发现」条目并入列表。PATH 探测改为一次索引，首次刷新不再逐命令扫描。
- **Agent 会话**：只读解析 Claude Code、Codex、WorkBuddy / WorkBuddy AI / CodeBuddy、ZCode、OpenCode、DeepSeek Harness、Cindy、Cursor、Antigravity 的本地会话，按 Agent 分组展示任务标题、工作目录、消息数与更新时间，可直接登记项目或创建待办。30 秒缓存，本机实测 220+ 会话约 0.3–0.5 秒。
- **CLI Agent 工作台**：支持 19 种 CLI（Claude Code / Codex / OpenCode / Copilot / Gemini / Qwen / Cursor / Kimi / iFlow / 豆包 / MiniMax Code / Qoder / CodeBuddy / Trae CLI / Cline / Kilo Code / Auggie / Goose / OpenHands）新建与续聊会话，左侧按项目分组；右上角「发现 CLI」可搜索、一键安装并在顶部查看各 CLI 登录状态。打开工作台不启动任何 CLI，模型、思考强度、子 Agent、权限模式（Claude 手动批准/自动接受编辑/自动模式/计划只读等、Codex 审批策略与沙盒权限）以及 ACP 原生模式/权限都在当前对话输入框上方内联切换并按会话持久化，工具审批统一在对话内弹窗确认。会话改名与删除写入电脑端共享元数据并随快照同步到手机，两端列表和未读徽标即时一致；手机端长对话打开会自动贴到底部并缓存最近消息。Agent 对话与待办任务结束时电脑端弹系统通知并写入共享通知队列，手机端按事件 id 补发系统通知，安卓退到后台有前台保活服务；技能附件在电脑端和手机端都支持在新建/编辑时添加文件。会话缓存用 `agentId:sessionId` 复合键，不同 Agent 或项目的同名会话不会串台；模型与选项列表从 ACP 配置读取，iFlow 走 `session/set_model`，Codex / Gemini 在没有 ACP 模型列表时用本地缓存兜底。内置终端已移除，登录仍在系统终端完成。
- **全局界面**：所有确认 / 输入弹窗都改为应用内深色弹窗，不再调用 Windows 原生对话框；人设、项目、待办、GitHub、ACL 等操作风格统一。
- **自动发现项目**：聚合 Claude Code、WorkBuddy 最近会话 + Trae / Trae CN / Cursor / Qoder / CodeBuddy / VS Code 最近工作区，并扫描 Desktop / Documents / 常见代码目录；带标记的目录才出现在发现列表。
- **容器目录拦截**：用户根目录、系统目录、Desktop/Documents/Downloads 直接拒绝；已登记的容器目录（`new-chat`、`Trae-CN` 等）检测到 3+ 子项目后暂停记账/注入/扫描/导入/推送/工作区兜底，必须显式「仍然保留」或移除。新增项目会自动安装 Git 双钩子。
- **记账契约注入**：按项目、按 Agent 注入 `CLAUDE.md` / `AGENTS.md` / `.cursor/rules/*.mdc` 等目标，只追加不覆盖，带标记去重，写前备份。支持通用契约、默认勾选项目实际使用的 Agent、旧版契约一键升级、按文件撤销。
- **账本、折线与垃圾桶**：账本实时刷新；时间线、版本节点、待办都可删除，删除前先备份 ledger.jsonl；备份按文件保留最近 N 份并可手动清理。
- **Git 映射与受控推送**：节点关联 short hash，可查看提交并复制恢复命令；推送前扫描待推送提交，由工作台执行 `git push`。
- **三层安全治理**：
  1. Claude Code PreToolUse hooks（仅覆盖 Claude）；
  2. Git 双钩子（跨 Agent）：`pre-commit` diff budget + 敏感扫描，`pre-push` 只允许工作台受控推送；新增 Git 项目自动安装；
  3. OS ACL（可选）：设置页可禁用 `~/.agent-ledger` 权限继承并确保当前用户完全控制。
- **阈值引擎与审批闸门**：≤30 行且 ≤3 文件自动放行；31–150 行或 4–10 文件人工确认；>150 行或 >10 文件强制拆分。设置页可开启「无人值守自动提交」，后台每 30 秒只执行判定为自动放行的建议，提交前仍跑密钥扫描。
- **待办**：三态、编辑、删除、`inbox/<项目>.todos.md` 同步；「立即执行」优先使用项目原有的 Agent（项目标记 → 正在运行的 IDE → 最近会话 → 已注入 Agent），CLI 在新终端执行并在退出码 0 时自动写 `todo_update done`，IDE 则打开项目并把任务复制到剪贴板，按契约回写后自动结束。
- **公共人设记忆池**：顶部「无人设记忆状态」区域用按泳道游动的 Agent Logo 展示未分配 Agent；活跃度越高游得越快，支持按住拖动。下方是人设池，拖入即分配并自动创建 `agent-<id>.md` 人格记忆文件，池间拖动会转移/合并该文件，拖回顶部则移动到 `backups/persona-unassigned-*`。每池独立目录；保存时若检测到 Agent 外部写入，会保留双方内容并插入合并标记。编辑区始终有保存键，新建后可立即保存。删除池/文件会移动到 backups。
- **Git 历史导入**：一键把 `git log` 导入账本，幂等。
- **工作区变更兜底**：Agent 不写账本时，文件变化安静 15 秒后自动记 `workspace_change`，忽略契约、`.git`、node_modules、构建目录与容器项目。
- **清理加速**：导航栏左下角火箭按钮可清理 `src-tauri/target/debug`（Debug 版运行时跳过）、`node_modules/.vite`、`dist`，带点火动画；结果会逐项列出路径、体积和是否删除，并解释 Debug 缓存为什么会反复涨到几 GB。
- **灵动岛**：贴附屏幕顶部的 200×10 银白细条，有未完成速记时变为强调色；点击展开为速记面板，可新增、勾选与查看详情。勾选即完成并立即删除对应速记与面板条目。贴顶窗口不抢焦点、不进入任务栏。
- **自动更新**：设置 → 关于检查最新 Release；发现新版本后可一键下载安装。安装包只允许来自本仓库 Release，下载后与 `latest.json` 的 SHA-256 比对，校验通过才静默安装并自动重启。
- **设置页**：版本、数据与备份体积、阈值、工作区兜底、推送策略、自动提交、OS ACL 解释、备份清理、GitHub 接入向导（支持直接复用本机 `gh` 登录，不读取 Token）、API 助理模型（OpenAI / DeepSeek / Kimi / 通义 / 智谱 / OpenRouter / 硅基流动 / Gemini / 火山方舟 / 混元 / 千帆 / MiniMax / Groq / Mistral / Ollama / LM Studio 等预设，也可手填任意兼容地址；API Key 只保存在内存）。
- **GitHub**：本地 Token；按项目 remote 只读聚合 commits / PR / Issue；账本可推送到私有同步仓库并拉取合并；项目代码推送在项目页「受控推送」中走各自 remote。GitHub 写权限不交给 Agent。
- **AI 助理工作区**：左侧「AI 助理」页可直接对话，回答基于本地项目、未完成待办与最近账本记录；密钥只从环境变量 `LOGTRACE_API_KEY` 读取，不落盘；本地 Ollama 地址可免密钥。审批闸门也可用同一模型生成提交信息。

## 手机遥控安全模型

- 配对二维码由桌面设置页生成，包含每台手机独立的 32 字节密钥，30 分钟内有效；不再使用全局令牌或 URL 查询参数。设备首次认证成功后二维码即作废。
- 每个请求携带设备 id、时间戳、随机 nonce 与 HMAC-SHA256 签名；请求体和响应体都用 AES-256-GCM 加密，密钥由设备密钥经 HKDF 派生。
- 公网 relay / nginx 只终止 TLS 并转发密文，能看到设备 id、时间和包大小，但看不到项目、待办、审批内容，也无法伪造或篡改请求。
- 设备默认 30 天滑动过期；设置页可查看最近使用时间，单独吊销或轮换某台手机。
- 伴侣限制请求体大小、并发处理数与失败认证频率，并拒绝重放 nonce 和过期时间戳。
- 手机「执行待办」仍由桌面上的 CLI Agent 完成：项目需配置可启动的 Agent，且该 Agent 会以自身的权限执行任务；GUI Agent 无法被通用自动化，仍可能需要人工粘贴。

## 开发

前置：Node 18+、Rust stable (MSVC)、WebView2 运行时、Git。

```bash
npm install
npm run tauri dev     # 开发
npm run tauri build   # 打包（Windows 安装包 / exe）
```

仅前端构建：`npm run build`；仅后端检查：`cd src-tauri && cargo check`。

## 本地数据

```
~/.agent-ledger/
├── ledger.jsonl        # Agent 追加写入的账本（JSONL，只追加）
├── projects.json       # 工作台登记的项目白名单
├── config.json         # 阈值 / 开关配置
├── todos.json          # 待办状态（用户编辑过时优先）
├── github.json         # 本地 GitHub Token 与同步仓库
├── companion.json      # 手机配对设备（每台独立密钥、过期与吊销状态）
├── proposals/state.json# 提交建议的审批状态
├── injected/           # 注入记录与备份
├── inbox/              # 每个项目的「给 Agent 的指令」与待办清单
├── hooks/              # Claude PreToolUse 守卫脚本
├── personas/           # 公共人设（兼容旧版）
│   ├── pools.json      # 人设池与 Agent 分配关系
│   └── pools/<池>/     # 每个池独立的人设与 assets/
├── scripts/            # 待办立即执行生成的 PowerShell 脚本
├── backups/            # 注入/账本/人设删除的备份
└── security/           # 安全扫描相关
```

## 注入契约摘要

注入的契约（v3）要求 Agent：

1. 会话开始时读取 `~/.agent-ledger/inbox/<项目>.md` 的交代；
2. 读取 `~/.agent-ledger/inbox/<项目>.todos.md` 的待办（每条带 `todo:<id>`）；
3. 参考 `~/.agent-ledger/personas/` 的人设与长期记忆；
4. 开始处理待办时追加 `type: "todo_update", status: "doing"`，完成时追加 `status: "done"`；
5. 有实质产出时，向 `~/.agent-ledger/ledger.jsonl` 追加一行 JSON：

```json
{"timestamp":"ISO8601","project":"项目名","agent":"Agent 名称","summary":"一句话摘要","version_tag":"git short hash 或 unversioned","files_touched":["src/a.ts"],"next_step":"","change_scale":{"lines":42,"files":3},"type":"agent_record"}
```

需要提交时追加 `type: "commit_proposal"`，不得自行执行 commit / push / release。安全扫描与守卫是全局确定性要求，不依赖本文件；Agent 不得读取、写入或上传密钥。

## v0.3 完成度对照

| 文档能力 | 状态 |
|---|---|
| 多 Agent 自动检测 / 项目注入 / 备份 / 去重 | 已完成（70 个注册 Agent） |
| 本地 JSONL 账本 + fs-watch + 折线 / 版本节点 | 已完成 |
| Agent 会话自动检索（Claude / Codex / WorkBuddy / ZCode / OpenCode / DeepSeek / Cindy / Cursor / Antigravity） | 已完成，只读 |
| 容器目录拦截 / 垃圾桶 / 备份找回 | 已完成 |
| 全局应用内弹窗（替换 Windows 原生确认框） | 已完成 |
| Git 映射 / 历史导入 / 恢复命令 | 已完成；不执行破坏性回滚 |
| 三层权限：Claude PreToolUse | 已完成（仅 Claude） |
| 三层权限：pre-commit + pre-push（跨 Agent） | 已完成，新增 Git 项目自动安装 |
| 三层权限：OS ACL | 已完成（可选加固，设置页手动开启） |
| 阈值引擎 + 审批闸门 + 受控 push | 已完成 |
| 无人值守自动提交 | 已完成（默认关闭，仅自动放行档） |
| 敏感信息扫描（提交 / 推送前） | 已完成（exe + hook 双重） |
| GitHub 只读聚合（commits / PR / Issue） | 已完成（REST，非 MCP） |
| 账本跨设备同步 / 项目代码受控推送 | 已完成（同步仓库与项目 remote 分离） |
| 公共人设池 / 拖拽分配 / 游动 Logo / 双向合并 | 已完成 |
| 待办立即执行 / 速记 / 统计 | 已完成 |
| 全高桌面组件 / 固定穿透 / 透明度 / 折线图 | 已完成 |
| AI 助理工作区（本地账本上下文对话） | 已完成 |

## 明确不做

- 不做通用项目管理 / Notion 替代品。
- 不读取 Agent 运行时内部状态，不自己实现版本控制。
- 不把 commit / push / release 的自主权交给 Agent。
- GitHub 写权限不交给 Agent；人设池由用户维护，Agent 只读。

