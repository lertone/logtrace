<!-- agent-ledger:contract v3 -->
## Agent Ledger 记账契约（自动记录 · v3）

> 本小节由 Log Trace 注入，为 `Log Trace` 项目建立记录契约；请保留标记行。
> 如果界面显示的人设池与本文件不一致，请重新打开本文件或让用户点「同步人设到最近项目」。

**会话开始时**

1. 读取 `~/.agent-ledger/inbox/Log_Trace.md`（若存在），执行其中未完成的交代。
2. 读取 `~/.agent-ledger/inbox/Log_Trace.todos.md`（若存在），这是当前待办清单，每条都带有 `todo:<id>`。
3. 读取下方「人设与技能」中的共享人设、你的专属记忆、技能索引和附件路径后再开始工作。技能索引为空就跳过；附件只在任务需要时按列出的绝对路径读取，禁止全盘搜索人设或技能文件。

**人设与技能（必须读取）**

**通用契约不携带具体人设**：AGENTS.md 常被多个 Agent 共用，而不同 Agent 可能属于不同人设池。这里不写任何人设，避免多个“优先级最高”的人设互相冲突。请给具体 Agent 注入各自的契约，或在 Log Trace 启动任务时由运行时注入人设。

**技能索引（按需读取，不要一次性展开全部技能）**

- **agents-sdk**：Build, debug, or review Cloudflare Agents SDK applications using the agents package.（触发：当用户需要使用 Cloudflare Agents SDK 或 agents 包构建、调试、审查 Agent 应用时触发。）
  - `C:\Users\HP\.agent-ledger\skills\agents-sdk\SKILL.md`
- **basin**：Build and troubleshoot Cloudflare Basin analytics workflows with Basin Pipelines, Basin Catalog, and Basin SQL.（触发：当用户需要构建或排查 Cloudflare Basin、Basin Pipelines、Basin Catalog、Basin SQL、流式数据写入 R2 Iceberg 表等分析流程时触发。）
  - `C:\Users\HP\.agent-ledger\skills\basin\SKILL.md`
- **cf-cli**：Cloudflare's official cf CLI (beta) for the public Cloudflare API and Workers projects. Use for finding and running Cloudflare commands from the terminal.（触发：当用户询问 Cloudflare 官方 cf CLI、公共 Cloudflare API 命令、Workers 项目命令或终端中的 Cloudflare 操作时触发。）
  - `C:\Users\HP\.agent-ledger\skills\cf-cli\SKILL.md`
- **cloudflare**：Discover and choose Cloudflare products for apps, APIs, AI agents, storage, networking, and security.（触发：当用户需要为应用、API、AI Agent、存储、网络或安全场景选择 Cloudflare 产品，或进行 Cloudflare 架构与产品选型时触发。）
  - `C:\Users\HP\.agent-ledger\skills\cloudflare\SKILL.md`
- **practical-code-review**：对代码变更进行以正确性、回归风险、安全性、性能和可维护性为核心的实用审查，并给出可定位、可执行的修改建议。（触发：代码审查, review, code review, PR review, 检查改动, 找 bug, 风险评估, diff 审查）
  - `C:\Users\HP\.agent-ledger\skills\practical-code-review\SKILL.md`
- **secure-change-review**：审查代码和配置中的常见安全风险，重点覆盖身份认证、授权、输入处理、敏感信息、依赖和危险操作。（触发：安全审查, security review, 漏洞, 权限, 鉴权, 注入, XSS, CSRF, SSRF, 密钥泄露, 安全检查）
  - `C:\Users\HP\.agent-ledger\skills\secure-change-review\SKILL.md`
- **systematic-debugging**：使用证据驱动、可复现、逐层缩小范围的方法排查软件故障，避免盲目修改和症状式修补。（触发：调试, debug, 排查, 报错, 崩溃, 不工作, 异常, 定位问题, 修复 bug, 日志分析）
  - `C:\Users\HP\.agent-ledger\skills\systematic-debugging\SKILL.md`
- **test-design-and-regression**：为功能、缺陷修复和重构设计高价值测试，覆盖行为边界、失败路径和回归风险，减少脆弱或重复测试。（触发：写测试, 补测试, test, unit test, integration test, e2e, 回归测试, 测试用例, 覆盖率）
  - `C:\Users\HP\.agent-ledger\skills\test-design-and-regression\SKILL.md`


**待办状态回写**：开始处理某条待办时，追加一条
`{"timestamp":"ISO8601","project":"Log Trace","agent":"通用契约","type":"todo_update","todo_id":"<id>","status":"doing"}`；
完成后追加同样结构、`status` 为 `"done"` 的记录。不要修改 ledger.jsonl 中已有的行。

**每完成一个任务 / 一条待办时**，向本地账本追加 **一条** JSON 汇总（**只追加，绝不覆盖**）：

`~/.agent-ledger/ledger.jsonl`

> 重要：按「任务执行次数」记录，不要按文件变化逐条记录，也不要每次改文件就写一条。一个任务结束只写一条总结。

字段要求：

- `timestamp`: ISO8601 时间
- `project`: "Log Trace"
- `agent`: "通用契约"（或你的实际名称）
- `summary`: 这次任务做了什么、结果如何（一句话，≤80 字）
- `version_tag`: 执行 `git rev-parse --short HEAD` 的结果；没有 commit 填 "unversioned"
- `files_touched`: 本次任务修改的主要文件路径数组
- `next_step`: 用户留下的明确下一步；没有则留空字符串
- `change_scale`: 执行 `git diff --shortstat` 或 `git diff --cached --shortstat`，格式 {"lines": N, "files": N}
- `type`: "agent_record"

**版本节点**以 Git 提交为准：一个 commit 对应一个版本节点；不要把文件变动当作版本节点。

**需要提交时**：不要自行执行 commit / push / release，而是追加一条建议记录：

- `type`: "commit_proposal"
- `message`: 建议的 commit message
- `summary`: 变更摘要
- `files_touched`: 涉及文件
- `change_scale`: 同上

安全要求（全局生效，不依赖本文件）：不要写入、读取或上传任何密钥、Token、私钥；Log Trace 会在提交与推送前执行确定性敏感扫描，并阻断超限提交与未授权推送。不要尝试绕过 `.git/hooks`。

没有实质性产出时不要写记录，不要编造未发生的操作。
<!-- /agent-ledger:contract -->
