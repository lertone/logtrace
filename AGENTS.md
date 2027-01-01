# AGENTS.md · Log Trace 交接说明

给接手这个仓库的 Agent（无论模型/账号）看的项目级说明。功能与架构细节见
`README.md`、`CHANGELOG.md`、`agent-workbench/README.md`，手机端规则见
`mobile-app/AGENTS.md`；这里只写**代码里读不到、但会踩坑的部分**。

## 1. 速览

| 部分 | 位置 | 技术栈 |
|---|---|---|
| 桌面 | `agent-workbench/` | Tauri 2 + Rust（`src-tauri/src`）+ React 19/Vite |
| 手机 | `mobile-app/` | Expo Router + React Native 0.88（arm64） |
| 打包 | `scripts/` | 版本同步、Android APK（复制到 `C:\lt-mobile` 短路径编译） |

- 账本：`~/.agent-ledger/ledger.jsonl`（append-only JSONL，只记待办/速记/事件，**不存对话正文**）
- 网关：`127.0.0.1:8787`（只转发 + 计量）
- 手机通道 companion：默认 `127.0.0.1:8789`，被占用时自动顺延，实际端口以 `~/.agent-ledger/config.json` 为准
- 桌面前端 dev：`localhost:1420`

## 2. 常用命令

```bash
# 桌面
cd agent-workbench
npm install
npm run tauri dev                     # 开发（同时起 vite:1420 与 Rust）
npm run build                         # 类型检查 + 生产构建
npm test                              # Vitest 单元测试
npm run e2e                           # Playwright 浏览器冒烟（需 1420 空闲，会自己起 VITE_E2E 服务）
cd src-tauri && cargo check           # Rust 编译检查
cd src-tauri && cargo test --lib      # Rust 单测（61 项，含会话尾部读取、派单阶段与守卫开关）
npm run tauri build                   # 构建桌面端（NSIS + MSI）
npm run install:local                 # 把刚构建的 NSIS 静默覆盖安装到本机并重启（改完桌面端必跑）

# 手机
cd mobile-app
npx tsc --noEmit
npm run apk                           # 输出 dist/LogTrace-<版本>-arm64.apk（约 5-10 分钟）
```

真机（用户机器固定流程）：`adb` 不在 PATH，路径
`C:\Users\HP\AppData\Local\Android\Sdk\platform-tools\adb.exe`；设备
`AAHBVB5516013845` 用 USB 连接。

```powershell
& "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe" install -r "mobile-app\dist\LogTrace-0.12.0-arm64.apk"
& "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe" shell am start -n com.agentledger.logtrace/.MainActivity
```

## 3. 当前进度（截至 2027-01-01，0.13.8）

- **统一用量账本与体验升级（0.13.8）**：`usage.rs` 新增 `ledger()`（本地 CLI 日志实测 + 网关实测 + 文本粗估 + 未计量会话），桌面用量页重做、手机端新增「我的 → Token 与耗时」；Copilot 新版 `~/.copilot/session-state/<id>/events.jsonl` 扫描与历史解析；ACP 历史内存+磁盘缓存与异步模型命令；桌面/手机终端皮肤支持明暗主题、Ctrl+滚轮缩放、撤回/重发/重试/重启与时间；手机端参数单行、双指外扩/内缩显隐底部导航、长按跨段选择、修复跳回上次会话；整体排版与黑白对比度升级；版本 0.13.8。

已完成：
- **P2 手机端**：扫码配对、概览、项目、待办启停、通知、速记、主屏小组件；会话扫描 +
  续聊（claude-code / codex / opencode / copilot-cli）、token 与速率、键盘避让、返回键
  先退回会话列表。
- **网关**：接管只改写已有 baseURL，不再往 `opencode.json` 插 provider；上游返回
  「HTTP 200 + error body」会按失败记账。
- **IDE 派单**：`ide_dispatch` 找聊天输入框 → 真实粘贴 → 回车/点发送，并回报阶段
  （已定位窗口 / 已写入 / 已发送 / 已确认接收 / 视觉确认 / 回退）。Qoder CN、
  CodeBuddy CN 先走 UI Automation，UIA 读不到输入框或失败时所有 GUI Agent 都走视觉模型兜底
  （`vision_dispatch.ps1`：截窗口 → 视觉模型定位输入框/发送按钮 → 点击粘贴 → 视觉复核
  → 点击发送或 Enter 兜底 → 复核输入框清空）；Trae CN、Trae、豆包、WorkBuddy、Cursor、
  Windsurf 等先视觉定位，视觉不可用再退回 UIA，仍失败才回退「打开项目 + 复制到剪贴板」。
- **会话阅读**：长 JSONL 只从文件尾部读 4MB，打开会话看到的是最近 400 条消息；
  同一轮里连续的助手片段（OpenCode 多步 text part、Claude/Codex 工具步骤、Kimi wire
  步骤等）会合并成一条连续回复；电脑端会话默认贴底，用户上翻后暂停跟随。
- **跨端会话同步**：手机和电脑共用同一份 run 注册表与事件缓冲区（所有 run 都保留），
  两端都按 runId 拉完整事件流（桌面 `poll_session_chat`、手机 `chat/poll`），不再依赖
  快照里截断的 200 字预览；快照带 `chatRevision` 兜底，run 在两次快照之间开始又结束时
  也重读会话文件；回读落盘历史带重试，手机回到前台会重扫列表并重读当前会话。
  `chat-activity` 仍按节流推送，关闭对话面板不再杀掉 CLI。
- **对话附件**：对话面板是 rawPaths 拖放区，拖进来的文件保留原路径、只作为待发送附件，
  不会落到 `drop_paths` 被记成账本附件或新项目。
- **进度图口径**：没有 diff 行数的项目按天记录条数绘制，Y 轴自动放大，图下写明口径。
- **常驻会话进程（0.13.0，0.13.5 扩展）**：Claude 用 `--input-format stream-json`、Codex 用
  `app-server`；其余走 ACP 协议（握手后 `session/load` 恢复、`session/new` 新建、
  `session/prompt` 多轮复用同一进程）。ACP CLI 登记在 `session_chat.rs` 的 `ACP_AGENTS`：
  opencode `opencode acp`、copilot-cli `copilot --acp`、gemini-cli `gemini --acp`、
  qwen-code `qwen --acp`、kimi-cli `kimi acp`、iflow `iflow --experimental-acp`、
  cursor `cursor-agent acp`。同一会话复用进程；空闲 15 分钟回收，停止按钮会杀进程、
  下次按会话 id 恢复。新接入的 ACP CLI 没有一次性进程解析器，`session/load` 失败时
  直接报错而不是默默新开会话。桌面与手机对话入口为 claude-code / codex / opencode /
  copilot-cli / gemini-cli / qwen-code / cursor / kimi-cli / iflow 九个；对应会话扫描在
  `sessions/{agents.rs,mod.rs}`，历史解析在 `sessions/messages.rs`。
- **会话内切换模型（0.13.5）**：对话输入框上方可选模型，桌面与手机共用 companion 的
  `/companion/v1/chat/models`（读）与 `/companion/v1/chat/model`（切）。Claude 走
  `set_model` 控制请求 / `--model`，Codex 走 `model/list` + `turn/start.model`，OpenCode /
  Copilot 走 ACP `session/set_config_option`；偏好存 `~/.agent-ledger/session-models.json`。
  OpenCode 的 `opencode/*` 免费模型会返回 `Free usage limit reached` 且 ACP 不报错，
  后端通过 OpenCode 日志在几秒内失败并自动清掉失效偏好（见 `opencode_new_stream_error`）。
- **公共中继（0.13.0）**：`relay-worker/` 是 Cloudflare Worker + Durable Object；桌面端
  WebSocket 连出，手机把中继地址当普通 companion 地址用。请求/响应本来就是端到端加密，
  中继只转发密文。**0.13.1 起默认公共中继改走自有服务器的多租户 Node 中继**
  （协议等价，路径 `/relay/v1/room/<room>/<token>`），桌面端构建时用
  `LOGTRACE_RELAY_BASE` + `LOGTRACE_RELAY_CA_B64` 注入地址与私有 CA；手机端沿用已内置的
  CA/pin。`relay-worker/` 保留为自建备选方案。
- **离线备忘录与体验修复（0.13.6）**：手机断网也能新增 / 勾选 / 删除 / 编辑速记与待办、桌面组件离线同步，联网后按队列回放并自动清理孤儿或永久失败动作；通知栏胶囊点击直达对应会话；刚聊过的项目排前；切换会话不再串位；手机 Agent 图标改为官方 Logo（浅色主题自动反色）；顶部未读角标移到对话列表按钮；手机上报系统真实设备名；电脑顶部显示已连接手机胶囊并可一键断开。
- **官网下载托管（0.13.6）**：`website/index.html` 的 Windows / Android 安装包链接指向本站 `app/…`（服务器 `/opt/1panel/apps/openresty/openresty/www/sites/logtrace/app/`），不再走 GitHub Release 下载；发布时把 exe / msi / apk / `SHA256SUMS.txt` / `mobile-latest.json` 放到该目录。
- **性能与稳定性（0.13.7）**：长会话历史窗口化（默认 80 条，每次多展开 120 条并锚定滚动位置）、Markdown 块级缓存、流式 48ms 节流 + rAF、ResizeObserver 合批；`stabilizeSnapshot` 稳定快照引用、`chat-activity` 1200ms 防抖；watcher 先过滤再节流、聊天 ping 1500ms 且仅 tool/final/done/error 唤醒手机、手机快照共享 3 秒缓存并去掉 `skills`、JSONL/rollout 32 条 mtime+size 消息缓存与 Codex 路径 20s 缓存；手机快照无变化不 setState/不写盘、首次立即落盘后续 1200ms 防抖；Agents 120 条 / Todos 80 条分页；未读基线 `workspace-seen-baseline.v1` 修复首次 `99+`。
- **技能附件（0.13.0）**：技能目录里的文件会列在编辑器和技能索引里。

未完成 / 下一步：
- **P3 飞书**：通知 + 待办执行；**P4 飞书**：问答 + 多维表格镜像（需要 App ID/Secret）。
- **IDE 派单定位项目/会话**：只会往目标程序当前那一个输入框发，不会切工作区、不会点开
  历史会话。计划走 CDP（IDE 以 `--remote-debugging-port` 启动后用 `Runtime.evaluate`
  操作 DOM），**尚未验证**。
- `xiaoye` / `openrouter` 两把 API Key 已失效；opencode 目前靠新增的 `dashscope`
  provider（复用 Claude Code 的 Key）可用。

## 4. 坑与约束（别重犯）

1. **不要往 `opencode.json` 插 provider**：一旦插入固定 baseURL，opencode 会起不来。
   网关接管只允许改写客户端自己写过的 baseURL。
2. **opencode 数据库**：`~/.local/share/opencode/opencode.db` 缺 `project_id` 列会让
   `opencode` 直接报 `no such column`（desktop 2.3.0 与 npm 1.19.x 共用同一个 DB）。
   已手工补列并升级到 1.19.6；升级 opencode 时要留意 schema 是否再次错位。
3. **Claude `-p` 不支持权限回调**，只分「只读 `--permission-mode plan`」和
   「可改文件 `acceptEdits`」两档，命令仍会被拒。
4. **Codex 只从环境变量取 Key**：桌面从 `~/.codex/auth.json` 读出后只注入子进程。
5. **Copilot 是 winget 安装**（PATH 里的 `copilot.exe`，不在 npm 目录），因此 CLI 解析
   要先用 `resolve_npm_cli` 再回退 PATH；它的 token 只能从 `--usage-output-file` 的
   `lastCallInputTokens/lastCallOutputTokens` 读。
6. **opencode 续聊**：`run --format json --session <id>`，正文在 `text` 事件的
   `part.text`，token 在 `step_finish.part.tokens`；只读档用 `--agent plan`。
7. **Trae CN / 豆包不向 UI Automation 暴露任何 Edit**（按 Ctrl+U 打开 Chat 后仍是 0 个），
   自动派单对它们视觉优先（`vision_dispatch.ps1`：截图 → 视觉模型定位聊天输入框/发送按钮 →
   点击粘贴 → 视觉复核 → 发送或 Enter → 复核清空）；其余 GUI Agent 在 UIA 读不到输入框或
   执行失败时也走同一套视觉兜底。视觉需要「设置 → API 助理」启用并配置支持图片的模型；
   视觉也不可用才回退「打开项目 + 复制到剪贴板」。**不要**改成在代码编辑器里盲贴（会污染源码文件）。
8. **守卫开关要尊重用户选择**：`uninstall_guard` 会写 `project.guard_disabled = true`，
   启动时的自动安装必须跳过这类项目；新增任何「自动修复守卫」路径也要检查这个标记，
   否则用户关了守卫、重启又被装回来。
9. **不要从文件开头读会话历史**：`sessions/messages.rs` 的 `tail_lines` 只读尾部 4MB，
   并保留最近 `limit` 条。改回 `limit` 条从开头读会让长会话显示过期内容。
10. **端口冲突**：8787 / 8789+ / 1420 被残留进程占用时先释放；E2E 必须让 1420 空闲，
    否则会复用普通 dev server（没有 mock，测试必挂）。
11. **拖放区有两种**：普通输入用默认导入（会得到附件元数据），对话面板用 `rawPaths`
    只拿原路径。新增拖放区时别把对话面板注册成默认导入，否则拖进对话的文件又会复制进
    附件库；也不要把对话面板从拖放区里去掉，否则全局 `drop_paths` 会把它记成项目。
12. **对话事件要同时喂两端**：CLI 对话没有账本写入，`ledger-changed` 不会触发；
    改对话链路时必须保留 `chat-activity` 的节流推送，否则手机端发起的回复在电脑上
    看不到「思考中」。
13. **常驻进程不要再套一层子进程**：`cli_command` 是一次性进程和常驻进程共用的解析入口；
    改 CLI 参数时两边都要看。Codex 的 `app-server` 必须先 `initialize` 再 `initialized`，
    否则 `turn/start` 会被拒。
14. **快照写入必须合并离线队列**：`applySnapshot` 会先跑 `applyPendingToSnapshot`，
    否则服务端快照一回就把没同步的速记抹掉，看起来像丢失。
15. **中继只转发密文**：`relay-worker` 不要加任何解密/落盘逻辑；房间口令放 URL 里是因为
    手机只能配一个 baseURL，真正的安全来自 companion 的签名 + 加密。
16. **本机构建桌面端必须注入公共中继配置**：`LOGTRACE_RELAY_BASE` 与 `LOGTRACE_RELAY_CA_B64`
    只在构建时注入（与 CI secrets 一致；本机 CA 可从
    `mobile-app/android/app/src/main/res/raw/logtrace_ca.pem` 取 base64）。
    `LOGTRACE_RELAY_BASE` 必须带完整中继路径前缀（自有服务器形如 `https://<host>:8443/relay`，
    代码会再拼 `/v1/room/<room>/<token>`）；只写主机名会请求 `/v1/room/...` 被 nginx 返回 404，
    中继永远连不上、二维码里的公网地址也失效。漏注入时 `DEFAULT_RELAY_BASE` 会回退到已废弃的
    `workers.dev`，还会把配置里已有的正确房间地址反向迁移回 workers.dev。
    构建后可用 `Log Trace.exe` 是否含 `workers.dev` 以及是否含 `/relay/v1/room` 自查。
17. **本机新版要真的装进 `%LOCALAPPDATA%\Log Trace`**：桌面与开始菜单快捷方式都指向
    `C:\Users\HP\AppData\Local\Log Trace\Log Trace.exe`；只跑 `npm run tauri build` 只会更新
    `src-tauri\target\release\Log Trace.exe` 和 `bundle\`，用户点快捷方式看到的还是旧版。
    每次改完桌面端并构建后必须执行 `agent-workbench` 下的 `npm run install:local`
    （会关闭运行中的 Log Trace、静默安装最新 NSIS 包、校验版本并重启安装版）。
    若运行的 Log Trace 是以管理员身份启动的，安装器会报
    「Insufficient permissions to close Log Trace」，需要提权结束进程或让用户先从托盘退出；
    所以也不要用管理员终端长期运行它。

## 5. 协作约定

- 注释、提交说明、界面文案用中文。
- 提交 / 推送按用户指令执行；本仓库的 pre-commit 守卫限制 150 行 / 10 文件，大改动需拆成小提交，推送需 `LOGTRACE_ALLOW_PUSH=1`（或走工作台受控推送）。
- 手机端改动一律真机验证（USB + adb），测试完把输入法切回用户原来的（百度输入法）。
- 收尾必须跑：`cargo test --lib`、`npm run build`、`npm test`、`npx playwright test`、
  `cd mobile-app && npx tsc --noEmit`。
- 会话内容不落盘：Log Trace 只读各家 CLI 的原始会话文件，不复制对话正文到账本。

## 6. 关键文件索引

| 主题 | 文件 |
|---|---|
| 会话扫描 / 历史解析 | `src-tauri/src/sessions/{mod.rs,agents.rs,messages.rs}` |
| 续聊（桌面 + 远程） | `src-tauri/src/commands/session_chat.rs`、`src/components/SessionChat.tsx`、`mobile-app/src/app/chat.tsx` |
| 手机通道 | `src-tauri/src/companion.rs`、`mobile-app/src/lib/api.ts`（加密 + 签名） |
| 网关 / 接管 | `src-tauri/src/gateway.rs`、`src-tauri/src/gateway_hijack.rs` |
| 派单 | `src-tauri/src/commands/mod.rs`（`run_todo_inner`）、`platform.rs`、`ide_dispatch.rs` + `ide_dispatch.ps1` + `vision_dispatch.ps1` |
| 派单阶段落库 | `todos::record_dispatch`、`TodoView.dispatchStage` |
| 会话尾部读取 | `src-tauri/src/sessions/messages.rs`（`tail_lines`） |
| 模型识别 / 引导 | `src-tauri/src/detection.rs`、`agent_profiles.rs`、`injector.rs` |

## 7. 执行可靠性

后续所有 Agent 会话（含 AI 自动执行待办）必须遵守以下三条：

1. **长脚本必须拆步，禁止单次超长写入**：批量文件操作（收集图标、生成清单/画廊、打包等）必须拆成多步短命令，每步一条 `run_shell`；禁止用 `write_file` 写入超长脚本，避免单次写入被截断导致执行不完整。
2. **先验证落盘，再汇报完成**：任何写文件、复制、打包动作，必须在 `run_shell` 返回成功并验证产物真实存在（`ls` / `stat` / 校验和）之后，才可向用户汇报完成；禁止在动作未落盘时下结论或声称完成。
3. **权限被拦截时如实提示，不要误报工具未启用**：当 `run_shell`、`write_file` 等执行权限工具被拦截时，应明确提示用户点击输入框底部切换到「执行」权限后重试，而不是声称当前对话未启用工具或无法执行。

<!-- agent-ledger:contract v6 -->
## Agent Ledger 记账契约（自动记录 · v6）

> 本段由 Log Trace 维护，为 `Log Trace` 建立记录契约；请保留标记行。

**会话开始时**

- 任务含 `todo:<id>`、用户明确要求接手，或上下文已指向某条 Log Trace 待办时，才读取 `~/.agent-ledger/inbox/Log_Trace.md` 与 `~/.agent-ledger/inbox/Log_Trace.todos.md` 各一次；普通对话不读任何文件。
- 人设、记忆和技能由 Log Trace 常驻写入全局指令或项目规则，拖拽分配后立即生效，与是否执行 Log Trace 任务无关；不要为找它们搜索用户目录。

**进度与完成（不是 Log Trace 派发的任务也要登记）**

- 在本项目内开始或完成实质工作（即使用户直接在终端/IDE 对话，不是 Log Trace 派发）：开始时向 `~/.agent-ledger/ledger.jsonl` 追加一行 `{"type":"agent_record","timestamp":"ISO8601","project":"Log Trace","agent":"通用契约","summary":"开始：…"}`，完成时再追加最终结果；没有实质产出不写，不要编造。
- 有 `todo:<id>`，或你正在推进某条已登记待办：开始时在项目根目录写 `.logtrace/todo-<id>.json`，内容 `{"status":"doing","summary":"当前步骤","agent":"通用契约"}`；完成时改写为 `{"status":"done","summary":"一句话结果"}`（失败写 failed）。Log Trace 会自动合并进度与完成，不需要从 Log Trace 派发。
- 普通任务完成后同样要写上面的 `agent_record`，让项目进度可见。
- 账本与结果文件只写一次；命令没有输出也算成功，不要重复追加，也不要用 Set-Content 覆盖 `ledger.jsonl`。
- 版本号、改动行数和文件数由 Log Trace 自动补全；不要为此执行 git 统计命令。
- 不要自行 commit / push / release；不要写入、读取或上传任何密钥。
<!-- /agent-ledger:contract -->
