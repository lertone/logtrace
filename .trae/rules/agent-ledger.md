<!-- agent-ledger:contract v5 -->
## Agent Ledger 记账契约（自动记录 · v5）

> 本段由 Log Trace 维护，为 `Log Trace` 建立记录契约；请保留标记行。

**会话开始时**

- 只有任务含 `todo:<id>` 或用户明确要求接手时，才读取 `~/.agent-ledger/inbox/Log_Trace.md` 与 `~/.agent-ledger/inbox/Log_Trace.todos.md` 各一次；普通对话不读任何文件。
- 人设、记忆和技能已在全局指令或任务提示中给出，不要为找它们搜索用户目录。

**完成时（只写一次）**

- 有 `todo:<id>`：在项目根目录写 `.logtrace/todo-<id>.json`，内容 `{"status":"done","summary":"一句话结果"}`；写不了再向 `~/.agent-ledger/ledger.jsonl` 追加 `{"type":"todo_update","project":"Log Trace","agent":"Trae CN","todo_id":"<id>","status":"done"}`。
- 普通任务：向 `~/.agent-ledger/ledger.jsonl` 追加一行 `{"type":"agent_record","timestamp":"ISO8601","project":"Log Trace","agent":"Trae CN","summary":"一句话结果"}`。
- 尽量把任务结果和账本记录放在相邻的两次写入里；不要做额外检查（Test-Path、列目录、读上下文）。
- 版本号、改动行数和文件数由 Log Trace 自动补全；不要为此执行 git 统计命令。
- 不要自行 commit / push / release；不要写入、读取或上传任何密钥。

没有实质产出时不写记录，不要编造未发生的操作。
<!-- /agent-ledger:contract -->
