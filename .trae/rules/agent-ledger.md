<!-- agent-ledger:contract v3 -->
## Agent Ledger 记账契约（自动记录 · v3）

> 本小节由 Log Trace 注入，为 `Log Trace` 项目建立记录契约；请保留标记行。

**会话开始时**

1. 读取 `~/.agent-ledger/inbox/Log_Trace.md`（若存在），执行其中未完成的交代。
2. 读取 `~/.agent-ledger/inbox/Log_Trace.todos.md`（若存在），这是当前待办清单，每条都带有 `todo:<id>`。
3. 读取下方「人设池」中属于你的全部文件后再开始工作；不要修改其他池。

**人设池（必须读取）**

- 暂无分配的人设池；如 `~/.agent-ledger/personas/` 下存在文件，按需读取。

**待办状态回写**：开始处理某条待办时，追加一条
`{"timestamp":"ISO8601","project":"Log Trace","agent":"Trae CN","type":"todo_update","todo_id":"<id>","status":"doing"}`；
完成后追加同样结构、`status` 为 `"done"` 的记录。不要修改 ledger.jsonl 中已有的行。

**会话结束且有实质性产出时**，向本地账本追加一行 JSON（**只追加，绝不覆盖**）：

`~/.agent-ledger/ledger.jsonl`

字段要求：

- `timestamp`: ISO8601 时间
- `project`: "Log Trace"
- `agent`: "Trae CN"（或你的实际名称）
- `summary`: 本次会话做了什么（一句话，≤80 字）
- `version_tag`: 执行 `git rev-parse --short HEAD` 的结果；没有 commit 填 "unversioned"
- `files_touched`: 本次修改的主要文件路径数组
- `next_step`: 用户留下的明确下一步；没有则留空字符串
- `change_scale`: 执行 `git diff --shortstat` 或 `git diff --cached --shortstat`，格式 {"lines": N, "files": N}
- `type`: "agent_record"

**需要提交时**：不要自行执行 commit / push / release，而是追加一条建议记录：

- `type`: "commit_proposal"
- `message`: 建议的 commit message
- `summary`: 变更摘要
- `files_touched`: 涉及文件
- `change_scale`: 同上

安全要求（全局生效，不依赖本文件）：不要写入、读取或上传任何密钥、Token、私钥；Log Trace 会在提交与推送前执行确定性敏感扫描，并阻断超限提交与未授权推送。不要尝试绕过 `.git/hooks`。

没有实质性产出时不要写记录，不要编造未发生的操作。
