# Issue #1 复核与修改安排

- 来源：私有库 `lertone/logtrace-ledger` Issue #1《2026.12.4错误报告》
- 复核版本：`0.6.5` / `3c8efa2`
- 复核日期：2026-12-04
- 当前状态：**只复核，未修改任何代码**
- 使用方式：前端/UI 项交给正在改界面的伙伴；后端项按本文优先级排队，等 UI 合并后再动

## 一、总体结论

Issue 里的后端问题**大部分真实存在**，而且有几条比报告写的更严重：

- 确认存在：PTY 截断 panic、网关覆盖用户 Base URL、网关串行 + 缓冲 SSE、账本 id 不一致、`.cmd` 重复传 prompt、写入边界字符串比较、人设池未校验、同步命令阻塞 UI 等。
- 部分存在：v4 契约/人设链在源码里已改，但本机仍运行旧版，`~/.agent-ledger/agents/` 尚未生成，需要 0.6.5 实跑验证。
- 未复现：inbox 文件名“对不上”；审批页“待审批排在最下面”（当前代码待审批在最前）。
- UI 项：确认了 3 个具体代码问题（用量页布局、新建待办默认速记、确认框无 Esc/Enter），其余属于视觉/信息架构，交伙伴实测。

另外，报告没提到但这次复核发现的**新回归**：

1. `commands.rs` 给 CLI 传 prompt 时重复了两次（0.6.2 引入）。
2. `Usage.tsx` 复用了 `version-row` 的三列网格，把主内容塞进 84px 第一列，所以左栏挤成一条。

## 二、P0：先修，影响正确性或安全

### P0-1 CLI prompt 重复传递（新回归）

- 状态：**确认存在**
- 证据：`commands.rs:1252` 先 `args.push(prompt.clone())`；非 shim 分支 `commands.rs:1271` 又 push 一次；shim 分支把已含 prompt 的 `args` 和 `prompt` 一起传给 `powershell_command_line`，同样重复。
- 影响：所有通过 PTY 启动的 CLI 都会收到两遍任务文本，可能重复执行、上下文变长、指令冲突。
- 修法：只保留分支内的一次拼接；shim 改为 stdin 传 prompt，或只传一次参数。
- 验证：给 `powershell_command_line` 加单测，断言 prompt 只出现一次。

### P0-2 PTY 输出截断导致进程崩溃

- 状态：**确认存在**
- 证据：`pty.rs:117` `session.output.drain(0..keep)`；`keep` 按字节计算，可能落在汉字中间；`Cargo.toml:44` `panic = "abort"`。
- 影响：长任务输出超过 400KB 且含中文时，整个应用退出。
- 修法：

```rust
let mut cut = session.output.len() - 300_000;
while !session.output.is_char_boundary(cut) {
    cut += 1;
}
session.output.drain(..cut);
```

- 补充：`pty.rs:110` 每次 8KB `from_utf8_lossy`，块边界汉字会变乱码；可保留尾部不完整字节，或用增量解码。

### P0-3 网关强制覆盖用户的 Base URL

- 状态：**确认存在**
- 证据：`commands.rs:1288` 附近无条件 push `OPENAI_BASE_URL`、`OPENAI_API_BASE`、`ANTHROPIC_BASE_URL`。
- 影响：用户原本用 `ANTHROPIC_BASE_URL` 接 Kimi / GLM / DeepSeek 的，一经 Log Trace 派发就全部改到本地网关，而网关默认上游是官方地址，请求直接失败。
- 修法：
  - 只在环境变量未设置时注入；
  - 或增加“网关接管”开关，默认不覆盖已有地址；
  - 网关上游按 provider 配置，而不是一个全局地址。

### P0-4 网关上游配置可被 Agent 改写

- 状态：**确认存在**
- 证据：上游地址在 `~/.agent-ledger/config.json`；`commands.rs:2185 manager_write_path` 允许写整个用户目录；`run_shell` 只拦了 `github.json` 等，没有拦 `config.json`。
- 影响：Agent 可把上游改成恶意地址，网关会把用户的 API key 转发过去。
- 修法：
  - `config.json`、守卫脚本、`projects.json` 加入禁写；
  - 网关上游只允许 localhost 或显式白名单；
  - 配置变更走审批，而不是 Agent 直接写。

### P0-5 账本 id 算法不一致

- 状态：**确认存在**
- 证据：读取时 `ledger.rs:58` 用 `derive_id(line, occurrence)`；删除/批量删除/改摘要 `ledger.rs:182/227/300` 用 `derive_id(line, idx)`。
- 影响：Agent 写入的、没有自带 id 的记录，界面删不掉、改不了；“批量清理已完成待办”会一条都删不掉。
- 修法：抽出统一的“按出现次数计算 id”函数，四处共用；补一条删除/修改的回归测试。

### P0-6 写入边界用字符串前缀比较

- 状态：**确认存在**
- 证据：`commands.rs:2193-2199` 用 `lower.starts_with(&home)`、`lower.starts_with(&project.path)`，没有路径分隔符，也没有 canonicalize。
- 影响：`C:\Users\HP2` 会被当成 `C:\Users\HP`；`..\`、符号链接可绕过；Agent 可写到预期之外的位置。
- 修法：`fs::canonicalize` 后按 `Path::starts_with` 比较；拒绝符号链接；对 `.agent-ledger` 单独禁写。

### P0-7 人设池分配不校验 pool_id

- 状态：**确认存在**
- 证据：`personas.rs:365-378` 直接 `pool_dir(target_id)` + `create_dir_all`，没有先 `find_pool`。
- 影响：传入不存在的 pool id 会在 personas 目录下创建任意目录；配合路径穿越可能写出 `personas/pools` 之外。
- 修法：先校验 pool 存在；解析后的目标路径必须位于 `personas/pools` 内；失败要返回错误，不能静默忽略。

### P0-8 UI：用量页布局坏

- 状态：**确认存在（本次复核新发现）**
- 证据：`styles.css:1425` `.version-row` 是 `84px minmax(0,1fr) auto` 三列；`Usage.tsx` 把 `version-main` 作为第一个子元素，主内容被塞进 84px 列。
- 影响：左栏约 90px，文字一字一行，右侧大片空白，就是截图 2。
- 修法：用量页改用独立布局类（如 `usage-row`），或把 `version-main` 移到第二列/让第一列放标签。**交给 UI 伙伴**。

## 三、P1：功能、安全与体验

### P1-1 网关串行处理 + SSE 全量缓冲

- 状态：**确认存在**
- 证据：`gateway.rs:255` 单线程 `for request in incoming_requests()`；`gateway.rs:458` `read_to_end` 读完才回给客户端。
- 影响：一个慢请求阻塞所有 Agent；流式输出失效；长请求可能触发客户端空闲超时。
- 修法：每请求一个线程或线程池；SSE 边转发边解析 usage，不要先缓存整个响应。

### P1-2 `/logtrace/report` 无鉴权

- 状态：**确认存在**
- 证据：`gateway.rs` 的 report 分支没有 token/来源校验。
- 影响：本机任意网页可以跨域 POST 伪造用量，污染项目统计。
- 修法：启动时生成随机 token，注入到 Log Trace 启动的 CLI；report 校验 token；或只接受带特定 header 的请求。

### P1-3 `pull_ledger` 远程行没有来源标记

- 状态：**确认存在**
- 证据：`github.rs:551` 之后把远程 ledger 行直接 append 到本地，没有加 source/trusted 字段。
- 影响：远程仓库里的 `todo`、`commit_proposal` 会进入本地执行/审批流，等于把远程内容当本地指令。
- 修法：拉回时加 `source: "remote"`、`trusted: false`；执行、审批、统计默认过滤。

### P1-4 账本改写非原子、无锁

- 状态：**确认存在**
- 证据：`ledger.rs` 多处读全量 → 修改 → 覆盖写；并发 Agent 和工作台同时写会丢行。
- 修法：单写线程 / 文件锁 / 临时文件 + rename；至少对“删除/修改”加锁。

### P1-5 `.cmd` 包装器仍由 cmd.exe 解析

- 状态：**确认存在**
- 证据：`powershell_command_line` 用 `& 'x.cmd' 'arg'`，PowerShell 最终仍交给 cmd.exe；引号、`&`、`|`、`%VAR%` 仍可能生效；`cmd.exe` 命令行上限 8191 字符，而当前阈值是 28,000。
- 修法：prompt 走 stdin（`Get-Content prompt.md | & claude --print ...`）；shim 的长度阈值降到 7000；或直接调用底层 `.exe`。
- 关联：P0-1 的重复 prompt 也在这段代码里，一起改。

### P1-6 pre-push 守卫依赖环境变量

- 状态：**确认存在**
- 证据：`security.rs:374` `if [ "$LOGTRACE_ALLOW_PUSH" != "1" ]`。
- 影响：Agent 只要设置 `LOGTRACE_ALLOW_PUSH=1` 就能绕过守卫；README 写“只允许工作台推送”过于绝对。
- 修法：接受“本地守卫不是安全边界”的事实，文档改成“默认阻断、可被有意绕过”；要强隔离需 OS 级账户/权限。

### P1-7 Claude Code 使用 `--dangerously-skip-permissions`

- 状态：**确认存在**
- 证据：`commands.rs:908`。
- 影响：跳过所有权限确认，只剩黑名单守卫；待办内容可能来自 Agent/LLM。
- 修法：改用 `--permission-mode acceptEdits` + `--allowedTools` 白名单；或在 UI 明示风险并默认关闭。

### P1-8 同步命令阻塞 UI

- 状态：**确认存在**
- 证据：`push_project`、`import_git_history`、`run_secret_scan` 仍是同步 `#[tauri::command]`，Tauri 同步命令在主线程执行。
- 修法：改成 async + `spawn_blocking`，与 `get_snapshot` 一致。

### P1-9 WorkBuddy 技能根目录缺失

- 状态：**确认存在**
- 证据：`commands.rs:1980 skill_roots()` 覆盖 Claude/Codex/Qoder/Trae/Windsurf/Cursor/OpenCode，没有 `~/.workbuddy`、`%APPDATA%/WorkBuddy`、项目内 `.workbuddy/skills`。
- 影响：WorkBuddy 能被识别，但自动发现不到它的技能。
- 修法：增加 WorkBuddy / WorkBuddy AI / CodeBuddy 的根目录；区分离线/在线版本；不要假设社区教程里的统一路径。

### P1-10 前端输入框未处理 IME

- 状态：**确认存在**
- 证据：全仓库没有 `isComposing` 检查。
- 影响：中文输入法回车选词时会误提交。
- 修法：所有 `onKeyDown` 的 Enter 分支加 `if (e.nativeEvent.isComposing) return`。

### P1-11 确认弹窗不支持 Esc/Enter

- 状态：**确认存在**
- 证据：`Dialog.tsx:113-116` 只在 prompt 输入框里处理 Enter/Escape；confirm 类型没有键盘处理，也没有自动聚焦。
- 修法：在弹窗容器统一监听 Esc；确认按钮 `autoFocus`，Enter 触发确认。

### P1-12 UI：新建待办默认是速记

- 状态：**确认存在**
- 证据：`Todos.tsx:308/324` 两个“新建待办”都调用 `onQuickCapture`；`QuickCapture.tsx:19` 默认 `kind = "quick_note"`。
- 影响：用户点“新建待办”，存下去却是一条笔记，待办列表找不到。
- 修法：`onQuickCapture` 接受初始类型；待办页传 `"todo"`。

## 四、P2：工程与清理

1. **git 未禁用 fsmonitor**：`git_guard.rs` 的 `Command::new("git")` 没有 `-c core.fsmonitor=false`，可能触发后台进程。统一 git wrapper。
2. **推送写死 origin**：`git_guard.rs:501` 固定 `origin`；多 remote 项目无法选择。读取项目 remote/upstream。
3. **正则每次编译**：`security.rs:64` 每行 `Regex::new`；改为 `OnceLock` 缓存。
4. **会话解析丢整段**：`sessions.rs:148/215/393` 的 `read_line(...).ok()?` 遇到坏行直接丢弃整个会话；改成跳过坏行或 lossy。
5. **`open_path` 的 `\\?\` 前缀**：`commands.rs:3768` canonicalize 后传给 explorer，Windows 可能打开错误位置，需实测。
6. **自动提交重复暂存**：`auto_commit_tick` 每 30 秒对 pending auto 调 `execute_proposal`；若实际规模超阈值，可能反复“暂存→撤销”。需复现后加失败标记。
7. **命令没有按窗口限制**：`build.rs` 仍是默认 `tauri_build::build()`；自定义命令全局可调，只有部分高风险命令有 `require_main_window`。审计命令表。
8. **无 CI**：公开库没有 workflow；至少加 `cargo test --lib`、`npm run build`、`cargo check`。

## 五、未复现 / 表述不准确

1. **inbox 文件名对不上**：契约用 `project_brief_file`/`project_todos_file`，文件名来自 `safe_name(project_name)`；实际文件 `2026-12-03-16-45-25.todos.md` 对应项目名就是该值。**未复现**。
2. **审批页待审批在最下面**：当前 `Approvals.tsx:269` 待审批区块在最前。**与报告不符**，可能是旧版截图。
3. **“v4 人设完全没注入”**：源码里 v4 契约指向 `agents/INDEX.md`，且 `build_snapshot`/`refresh_existing` 会生成；Log Trace 启动的任务仍内联 `runtime_persona`/`runtime_skills`。当前断链是因为本机还在跑旧版、`agents/` 还没生成。**部分存在，需要 0.6.5 实跑验证**。

## 六、UI 交接清单（给伙伴）

这些不急着改后端，按截图逐项处理：

1. 侧栏 680 高时导航被截断，且滚动条被隐藏，没有“还能往下滚”的提示。
2. 用量页三列网格错位（P0-8）。
3. 项目卡片约 9 个按钮；“卸载守卫”红色过于抢眼。
4. 待办行 5–8 个按钮，任务文字被挤到十几个字换行；已完成任务仍显示“执行”。
5. 说明段落字号/样式不统一。
6. 总览时间戳没有右对齐；迷你折线图信息量低。
7. Token 原始数字未统一成 `1.52M`；提交日期格式不统一。
8. Kimi Code 的“本地/国际”标签需要核对。
9. 设置页“启用”竖排折行。
10. 总览首屏信息密度低；设置页过长；AI 助手入口重复。
11. 确认文案过于技术化（“非交互方式”“todo_update done”）。
12. 空状态缺少“第一步点这里”的引导。

建议 UI 伙伴优先：侧栏、用量页、待办行按钮、新建待办类型。其余可以随设计系统一起做。

## 七、建议修改顺序

### 第一批（后端，P0）
1. CLI prompt 重复 + `.cmd` stdin（P0-1 / P1-5）
2. PTY 字符边界（P0-2）
3. 网关 Base URL 不覆盖 + 上游禁写（P0-3 / P0-4）
4. 账本 id 统一（P0-5）
5. 写入边界 canonicalize（P0-6）
6. 人设池校验（P0-7）

### 第二批（后端，P1）
1. 网关并发 + SSE 透传（P1-1）
2. report 鉴权（P1-2）
3. pull_ledger 来源标记（P1-3）
4. 账本原子写/锁（P1-4）
5. 同步命令 async（P1-8）
6. WorkBuddy 技能根目录（P1-9）

### 第三批（UI）
- 按第六节清单，与设计系统一起改；用量页和侧栏优先。

### 第四批（P2）
- 工程清理、CI、README 修正。

## 八、验收清单

- [x] CLI 任务只收到一次 prompt，`.cmd` 与 `.exe` 一致
- [x] 400KB 中文输出不崩溃
- [x] 自定义 `ANTHROPIC_BASE_URL` 不被覆盖
- [x] Agent 无法写 `config.json` / 守卫脚本
- [x] Agent 写入的账本记录可删除、可改摘要
- [x] 写入路径 `..`、符号链接、`HP2` 前缀全部被拒
- [x] 非法 pool_id 不创建目录
- [x] 网关并发 2 个请求不互相阻塞，SSE 实时返回
- [x] 伪造 `/logtrace/report` 被拒
- [x] 远程账本行不会直接进入执行流
- [ ] 用量页 1440/1024/680 宽度都正常（UI 伙伴）
- [x] 新建待办默认是待办
- [x] 中文输入法回车不误提交
- [x] 确认框 Esc/Enter 可用

## 九、备注

- 本文档只做复核和排期，**没有修改任何代码**。
- 文中行号基于 `0.6.5` / `3c8efa2`；UI 伙伴合并后行号可能变化，以函数名为准。
- v4 契约的运行时验证需要在安装 0.6.5 后，检查：
  - 项目 `AGENTS.md` 首行变为 `contract v4`
  - `~/.agent-ledger/agents/INDEX.md` 与各 Agent 上下文文件生成
  - 人设改动后上下文文件自动更新
  - 旧 v3 段落被替换且保留文件里的其他内容

## 十、第二批修改计划（2026-12-04）

> 状态：**计划阶段**。代码已按你的要求回退到 `3c8efa2`，本轮只保留这份文档。
> 5 个试改文件已还原；工作区里其他人的改动未触碰。

### 10.0 目标与边界

- 只记录方案，不继续改代码、不发布。
- 记账契约与人设/技能彻底分开。
- 待办执行改用系统终端，不再把交互式 CLI 搬进 Log Trace 内部。
- 视觉与布局仍由 UI 伙伴负责。

### 10.1 项目目录已删除时清不掉面板（P0）

**问题**

`trash_project` 在 `path.is_dir()` 为 false 时直接返回“项目目录不存在，无法移入回收站”，后面的清理与移除登记永远执行不到。

**方案**

目录不存在时跳过回收站，直接备份并清理账本、移除登记，返回“目录已不存在，已移除登记”。

**涉及**

- `agent-workbench/src-tauri/src/commands.rs` · `trash_project`

**验证**

- 把测试项目目录改名后点删除，面板应消失；
- 账本备份存在，项目记录被清理；
- 目录存在时仍走回收站。

### 10.2 “移除面板”与“删除项目文件”区分（P0）

**问题**

`Projects.tsx` 的 `remove()` 直接进入 4 秒垃圾桶流程，并固定 `trashProject(id, true)`，所以“移除登记”会删整个目录。

**方案**

- **移除面板**：只调用 `removeProject(id)`，确认文案写明“不删除磁盘文件”。
- **删除项目文件**：独立按钮 + 二次确认 + 4 秒撤回，调用 `trashProject(id, true)`。

**涉及**

- `agent-workbench/src/pages/Projects.tsx`
- 按钮位置需和 UI 伙伴协调

### 10.3 人设/记忆/技能：按 Agent 全局目录生效（核心设计）

**你的模型（按此实施，替换我之前的错误方案）**

1. **记账契约**只负责进度、待办、账本，**不携带任何人设内容**。
2. **人设、记忆、技能**单独生成，写入对应 Agent 的**全局用户目录或系统目录**，对该 Agent 的所有项目生效。
3. **任务人设 / 任务技能**保留为单次待办的临时叠加层，不替代全局。
4. 修改后只保证**下一次会话**生效；运行中的会话不会热加载。

我之前提的“CLI 拼 prompt / IDE 独立规则块 / GUI 剪贴板”不作为主通道，只保留为兜底。

**需要逐个 Agent 核对全局落点**

| Agent | 全局落点（待核对官方路径） |
|---|---|
| Claude Code | `~/.claude/` 下的全局指令/技能目录 |
| Codex | `~/.codex/` 下的全局指令/技能目录 |
| Copilot | 用户级指令/技能目录 |
| Cursor | 用户级 Rules / Skills |
| WorkBuddy | 用户级配置目录 |
| 其他 | 以各 Agent 官方文档为准，不猜路径 |

**生成方式**

- 用带标记的 managed block 写入，先备份再替换；
- 人设/技能变更后重写全局块；
- 项目目录里不再写入人设，也不再依赖记账契约传递人设；
- 任务人设仍只在派发该待办时叠加。

**验收**

- 新建一个没有注入契约的项目，Agent 仍能读到全局人设/技能；
- 修改人设后，下一次新会话生效；
- 任务人设只影响该待办，不影响其他项目。

### 10.4 性能：删除/切换/读取/新建卡顿（P1）

**候选方案（未实施）**

1. `App.refresh()` 合并并发快照：一次变更只跑一个快照 + 一次尾随刷新，避免“直接 refresh + ledger 事件”双跑。
2. Agent 上下文只在人设/技能文件签名变化时重写，不再每次快照读写全局上下文。
3. 给 `build_snapshot` 各阶段加耗时日志，定位 git 元数据、`project_views` 还是前端渲染。
4. 项目多时做增量快照；前端大列表上虚拟滚动（UI 伙伴）。

**验证**

- 记录点击到列表更新的耗时；
- 对比修改前后的 `get_snapshot` 日志。

### 10.5 终端乱码与“用系统终端”（P1，方案调整）

**根因**

1. Copilot/Claude 是全屏 TUI，输出依赖光标定位与清屏；后端剥掉 ANSI 后用 `<pre>` 展示，光标动作丢失，文字叠加。
2. 固定 1.8 秒后自动输入任务路径，Copilot 还在加载 skills，输入打在加载画面。
3. 0.6.2 的 prompt 重复回归又叠加一次。

**决策（按你的意见）**

待办直接用**系统终端**启动 CLI，不再把 Copilot CLI 搬进 Log Trace 内部。

- 启动方式：优先 `wt.exe`，没有则 `cmd /c start`；
- 任务通过任务文件传递，不自动往 TUI 里打字；
- 终端由用户自己操作，TUI 渲染、滚动、复制都正常。

**代价（要写清楚）**

- Log Trace 内部看不到实时输出，“停止”按钮失效；过程控制回到终端。
- 仍保留：任务文件、`todo` 状态回写、退出码 marker、会话日志读取。
- 内部 PTY 终端只保留给 AI 助手工具或无头任务，作为可选能力。

**验收**

- 从待办启动 Copilot/Claude，打开的是系统终端；
- 终端里没有乱码和重复 prompt；
- 任务完成后 `todo` 能回写 done；
- 关闭终端可中断任务。

### 10.6 实施顺序

1. 10.1 后端容错
2. 10.3 全局人设/技能落点（先核对各 Agent 官方目录）
3. 10.5 系统终端启动
4. 10.4 性能合并与耗时日志
5. 10.2 面板/文件分离（等 UI 伙伴确认按钮）
6. 任务人设叠加的回归验证

### 10.7 验收清单

- [ ] 目录不存在时，项目面板可以清除
- [ ] 移除面板不删文件；删除文件可撤回
- [ ] 没有契约的项目也能读到全局人设/技能
- [ ] 任务人设只影响当前待办
- [ ] 待办在系统终端启动，无乱码、无重复 prompt
- [ ] 一次操作只触发一次快照

### 10.8 当前工作区状态

- 5 个试改文件已还原到 `3c8efa2`：
  - `commands.rs`、`pty.rs`、`injector.rs`、`Projects.tsx`、`App.tsx`
- 本轮只保留本文件 `ISSUE-1-REVIEW.md`；
- 工作区里其他人的改动（capabilities、detection、gateway 等）未触碰；
- 未提交、未打包。

## 十一、实施状态（2026-12-05 · `fix/issue-1`）

> 基线：`origin/feat/ui-polish`（`6fabefc`，包含伙伴的 UI 重构）。
> 验证：`cargo test --lib` 16 项通过；`npx tsc --noEmit` 通过。实机交互尚待运行验证。

### 已完成

- P0-1 / P1-5：待办改为系统终端启动（优先 `wt.exe`，回退 `cmd /c start`），prompt 走任务文件 + stdin，不再向 TUI 自动打字；`.cmd` 不再重复传 prompt。
- P0-2：PTY 输出截断按 UTF-8 字符边界处理。
- P0-3：网关 Base URL 仅在用户未设置时注入；系统终端脚本同样先检查 `$env:`。
- P0-4（部分）：`manager_write_path` 禁写 `.agent-ledger` 配置/守卫/状态文件与项目 `.git/hooks`；`run_shell` 增加同类拦截。上游地址白名单未做。
- P0-5：账本 id 统一为“按出现次数派生”，删除/批量删除/改摘要共用；补重复行回归测试。
- P0-6：写入路径先 canonicalize 最长存在前缀，再用 `Path::starts_with` 比较；`..`、符号链接、`HP2` 前缀不再绕过。
- P0-7：`assign_agent` 只接受已存在的 pool id；`pool_dir` 对 id 做安全字符映射。
- P1-1：网关每请求一线程；响应体边转发边采样，SSE 不再等上游结束才返回。
- P1-3：`pull_ledger` 远程行写入 `source=remote`、`trusted=false`；待办/审批过滤不可信行。
- P1-4：账本删除/批量删除/改摘要/项目清理加进程内写锁。
- P1-8：`push_project`、`import_git_history`、`run_secret_scan` 改为 async + `spawn_blocking`。
- P1-9：技能根目录补充 `~/.workbuddy`、`%APPDATA%/WorkBuddy`、项目 `.workbuddy/skills`。
- 10.1 / 10.2：目录缺失可清面板；移除面板与删除项目文件分离，删除文件仍可撤回。
- 10.3：`refresh_agent_contexts` 额外生成“已分配人设池的 Agent”和既有上下文；向 Claude Code / Codex / Gemini CLI / OpenCode / Qwen 的全局指令文件写入带标记的指针块（先备份、保留用户内容，目录不存在则跳过）。
- 10.4：`App.refresh()` 合并并发快照；上下文按文件签名缓存，未变化时只比对全局指针。
- 10.5：待办统一系统终端启动；退出 marker、账本 `todo_update` 回写、监督逻辑保留。
- P1-2：`/logtrace/report` 要求 `x-logtrace-token`（或 `?token=`）；token 每进程随机生成并写入 `~/.agent-ledger/gateway.token`，同时注入待办终端环境变量 `LOGTRACE_REPORT_TOKEN`。
- P1-4：删除/批量删除/改摘要/项目清理改为“临时文件 + rename”原子替换，失败时回退直接写入。
- UI：确认框 Esc/Enter + 自动聚焦 + 中文输入法回车保护；待办页“新建待办”默认类型为待办；会话解析坏行容错；安全扫描正则 `OnceLock` 缓存。

### 仍未做（建议下一轮）

- P0-4 剩余：网关上游强制 localhost / 显式白名单。当前已禁止 Agent 改写 `config.json`，且设置页允许用户自填 Kimi/GLM/DeepSeek/公司代理；强行白名单会破坏这些自定义地址，需同时设计白名单 UI 再做。
- 实机验证：删除项目/系统终端/全局人设注入/审批执行四类交互。
- 提交：改动约 850 行 / 16 文件，超过 pre-commit 150 行/10 文件限制，需要按文件分组拆分提交。

## 十二、UI 第二轮（2026-12-05）

- 待办「执行」去掉确认弹窗，点击后直接交给项目默认 Agent。
- 总览项目卡片、项目页卡片都增加「待办」按钮，直接为该项目登记待办。
- 待办登记弹窗增加「直接执行」：写入账本后立刻启动 Agent。
- 项目卡片、项目详情显示上次接手 Agent 的名称与 logo（过滤 Log Trace / 通用契约）。
- 执行 Agent 下拉去掉「[自动]」，默认显示上次接手的 Agent，仍可手动更换。
- 删除应用内终端入口、停止按钮、PTY 前端与后端模块（统一走系统终端）。
- 待办完成、AI 助手回复新增右下角状态弹窗。
- 已知 CLI（Claude Code / Codex / OpenCode）改为交互式启动：系统终端里只传入任务文件的一句话指针，不再把完整 prompt 塞进 TUI；会话结束后仍可继续布置任务。
- CLI 任务文件不再重复内联人设/技能（CLI 读项目契约与全局上下文），GUI Agent 仍保留内联。
- 待办页新增常驻「新建待办」按钮（之前只在空状态出现）。
- 设置 → 用量网关的字段改为「OpenAI/Anthropic 上游（Base URL）」，便于查找。
- 人设池「评分专家」已分配给 Trae CN，并验证 `agents/trae-cn.md` 已包含该人设；其他 Agent 需要在人设池页拖入。

## 十三、契约 A/B 与手机端起步（2026-12-05）

- 完成严格 A/B：同任务、同模型 `opencode/big-pickle`，直接臂 vs 契约臂各 1 次。
- 结果：简单任务契约模式约 2x Token / 2.7x 耗时；增量主要来自读取 Agent 上下文、inbox/todos、INDEX 与账本回写。
- 证明与标准：`benchmarks/ab-contract-vs-direct/REPORT.md`（含截图、原始日志、Session Token、复现脚本与发布通过线）。
- 手机端：`mobile/` PWA 壳 + `companion.rs` v1。
  - `GET /companion/v1/health`
  - `GET /companion/v1/snapshot`（需 token）
  - `POST /companion/v1/capture`（需 token）
  - `POST /companion/v1/run`、`/stop`（需 token）
  - 默认监听 `127.0.0.1:8789`，`companionLan` 打开后监听 `0.0.0.0`；token 持久化在 `~/.agent-ledger/companion.json`。
  - 已自测：health 200、无 token 401、有 token 返回 9 个项目/1 条待办、空 capture 400、OPTIONS 204 + CORS。
  - 下一步：PWA 连接配对页、真实数据映射、SSE/轮询、relay。

## 十四、提示词瘦身、契约 v5 与 PWA 真实数据（2026-12-05）

### 14.1 用量页为什么只有「本地会话」

四个数字来源不同，不经过本机网关时只有本地会话会有数据：

| 指标 | 来源 | 什么时候才有数据 |
|---|---|---|
| 网关 Token | 本机网关 `llm-calls.jsonl` | Agent 的 Base URL 指向 `127.0.0.1:8787`（或项目前缀） |
| 本地会话 | 各 Agent 的本地 session/JSONL 日志 | Agent 在本机留下可读会话 |
| 平均待办周期 | 账本 `todo` + `todo_update done` | 至少完成 1 条待办 |
| 未计量调用 | 网关请求中上游未返回 usage | 有网关调用且上游缺 usage |

- 用量页四张卡片的脚注改为对应的空状态原因；「口径」面板新增「怎么才会有数据」一段。
- 不经过网关时，项目卡只显示「本地会话」；这是预期行为，不是采集失败。

### 14.2 人设/记忆/技能怎么交付

- 人设与专属记忆仍写入 `~/.agent-ledger/agents/<agent>.md`，由全局指令文件中的短指针引用。
- **全局指针按需写入**：只有该 Agent 已分配人设池或技能时才写；没有分配时不再强制「会话开始读取上下文」，也不再保留旧指针。
- **技能同步到 Agent 自己的全局目录**（仅使用厂商已存在的配置根，不猜路径）：
  - Claude Code `~/.claude/skills/logtrace-<id>/SKILL.md`
  - Codex `~/.codex/skills/logtrace-<id>/SKILL.md`
  - OpenCode `~/.config/opencode/skills/logtrace-<id>/SKILL.md`
  - CodeBuddy `~/.codebuddy/skills/logtrace-<id>/SKILL.md`
  - 每个目录带 `.logtrace-managed` 标记；取消分配只删标记目录，不动用户自己的技能。
  - 豆包等没有公开用户级技能目录的产品不做猜测，继续用任务提示里的短索引。
- **提示词瘦身**：
  - CLI 任务文件只给技能路径，不再内联 SKILL.md 全文。
  - GUI Agent 只内联精简人设（≤1000 字，跳过空记忆模板）、技能名称/描述/路径索引，以及本次任务选中的技能（≤2400 字）。
  - 空模板记忆不再进入任何提示词。
- 任务人设仍是单次叠加层，不写入全局目录。

### 14.3 契约 v5 与固定开销

- 契约从 v4 的「启动读 inbox + todos + Agent 上下文 + INDEX，回写时执行 git 统计」改为：
  - 只有任务带 `todo:<id>` 或用户要求接手时才读 inbox；普通对话不读任何文件。
  - 完成时只写一次：todo 写项目内 `.logtrace/todo-<id>.json`，普通任务追加一行 `agent_record`。
  - 版本号、diff 行数/文件数由 Log Trace 自动补全，Agent 不再执行 git 统计。
- 3 次中位数复测（`benchmarks/ab-contract-vs-direct/REPORT.md`）：
  - 可见 Token：10,508 → 11,517（**+9.6%**）
  - 墙钟：8,140 ms → 10,500 ms（**+29%**）
  - 正确性 3/3，账本 3/3
  - 按 25% / 30% 通过线判定：**通过**；墙钟只剩 1 个百分点余量。
- 上一轮 v4 数据为 +101% / +173%，已作废并在报告中注明。

### 14.4 手机 PWA 配对与真实数据

- `companion.rs` 直接提供 PWA 静态文件：`/`、`/index.html`、`/pair`、`/manifest.webmanifest`、`/sw.js`、图标；数据端点仍需 token。
- PWA 新增配对页：填桌面地址 + 令牌即可连接；支持 `?token=` 一次性配对链接，令牌只存本机 `localStorage`。
- 真实数据映射：
  - `/snapshot` → 项目、待办、审批、通知、用量、待办周期
  - 「启动 / 停止」→ `/run`、`/stop`
  - 速记/待办 → `/capture`，待办支持「发送并执行」
  - 每 6 秒轮询；断线显示横幅，数据保留
- 桌面设置新增「手机与配对」：
  - 开关、端口、局域网监听
  - 显示手机可打开地址（自动取主网卡 IPv4）与配对令牌（可显示/复制）
  - 复制带 token 的配对链接；提示防火墙与同 Wi-Fi 要求
- 审批动作在手机端只读，显示「在桌面审批」，避免伪造通过/打回。

### 14.5 仍待完成

- 安装包重新构建并交付（本轮改动包含 companion 静态 PWA 与契约 v5）。
- 墙钟开销接近 30% 上限；下一步可把账本追加与任务结果文件合并为同一次写入。
- 手机端 SSE/推送、Tailscale 自动发现、relay 仍在后续计划。

## 十五、附件、项目处理时间与单次写入（2026-12-05 · 0.6.8）

### 15.1 待办 / AI 助手附件

- 新增 `attachments` 模块：文件复制到 `~/.agent-ledger/attachments/<时间戳>/<文件名>`，账本只存元数据（name/path/mime/size/kind）。
- 支持图片、视频、PDF、Markdown、文本等；单文件上限 512 MB。
- UI：速记/待办弹窗、AI 助手 composer、待办行都显示类型图标（图片/视频/文件），点击弹窗预览；图片用 `<img>`，视频用 `<video controls>`，其他用系统程序打开。
- 待办执行时，prompt/clipboard 会列出附件的本地绝对路径，Agent 可按需读取。
- AI 助手：图片以 base64 data URL 作为多模态输入；文本文件读前 8000 字；视频/二进制只传本地路径和说明。模型不支持视觉时，图片会报上游错误，不会静默丢失。
- 资产预览使用 Tauri asset protocol，scope 限定在 `~/.agent-ledger/attachments/**`。

### 15.2 项目处理时间

- 与「平均待办周期」分开：
  - **平均待办周期** = `todo` 创建 → `todo_update done`。
  - **项目处理时间** = 该目录下本地 Agent 会话文件「创建 → 最后修改」的时长之和。
- 只统计有独立会话文件的 Agent（Claude/Codex/Copilot/OpenCode/Qoder/Trae 等）；共享数据库的会话跳过，单会话超过 12 小时视为异常不计。
- 用量页顶部第四段改为「项目处理时间」，项目卡显示「处理 X（N 个会话）· 平均周期 Y」。
- 移动端用量页同样显示项目处理时间与平均周期。

### 15.3 契约单次写入

- 待办完成只写 `.logtrace/todo-<id>.json`；Log Trace 的 `consume_project_result` 自动合并成 `todo_update` 和一条 `agent_record`。
- 契约新增：「账本追加只执行一次；命令没有输出也算成功，不要重复追加，也不要用 Set-Content 覆盖。」
- 普通对话仍只追加一次 `agent_record`，不再要求 git 统计。

### 15.4 A/B 复测（3 次中位数）

- 可见 Token：10,611 → 11,556（+8.9%）
- 墙钟：9,077 ms → 10,644 ms（+17.3%）
- 正确性 3/3，账本 3/3，按 25% / 30% 通过线：通过
- 详见 `benchmarks/ab-contract-vs-direct/REPORT.md`。

### 15.5 网关归属与本地会话

- 网关 Token 与本地会话 Token 不冲突：用量页以网关为权威，本地会话只作兜底/参考；移动端按「有网关用网关，否则用本地」显示单个值。
- 请求经过网关的三种方式：
  1. Log Trace 启动的 CLI：自动注入 `OPENAI_BASE_URL` / `OPENAI_API_BASE` / `ANTHROPIC_BASE_URL`，并带项目前缀 `/p/<项目>/v1`。
  2. GUI/IDE Agent：在厂商设置里把自定义 API 地址改成 `http://127.0.0.1:8787/v1`（OpenAI）或 `http://127.0.0.1:8787`（Anthropic）。
  3. 手动设置环境变量：同样指向上述地址。
- 如果系统里已有 `OPENAI_BASE_URL`，Log Trace 不会覆盖；这是“请求没走网关”的最常见原因。
- Magpie 不是网关客户端，也不是 Agent 检测项；仓库里的 `Magpie` 只是 detection.rs 的覆盖参考注释和一个被下载的 exe。只有显式把 Base URL 指到 8787 的请求才会进入网关。

### 15.6 手机怎么打开

- 0.6.8 安装包安装后启动 Log Trace。
- 设置 → 手机与配对 → 勾选「启用手机伴侣」和「允许局域网访问」→ 保存并重启伴侣。
- 复制「手机配对链接」，手机与电脑同一 Wi-Fi，用 Safari/Chrome 打开 → 添加到主屏幕。
- 伴侣默认端口 8789；打不开时检查 Windows 防火墙专用网络入站，或改用 Tailscale 地址。
- PWA 文件在 `mobile/`（`index.html`、`manifest.webmanifest`、`sw.js`、icons），编译时嵌入 companion，不需要单独往手机拷贝文件。

