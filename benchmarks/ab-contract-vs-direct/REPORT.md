# Log Trace 契约模式 vs 直接 Agent · A/B 测试报告

- 日期：2026-12-05（3 次中位数复测）
- 目的：量化「通过 Log Trace 契约做项目」相对「直接使用 Agent」的 Token 与耗时差异，并固化为后续发布前的严格评判标准。
- 结论先行：**契约 v5 精简后，同一简单任务的可见 Token 开销从 +101% 降到 +8.9%，墙钟从 +173% 降到 +17.3%，按本报告通过线判定为通过。固定开销只剩契约正文与一次账本追加，不再读取 INDEX、inbox 或人设文件。**

## 1. 测试条件

| 项目 | 值 |
|---|---|
| Agent CLI | OpenCode `1.x`（`opencode run --auto`） |
| 模型 | `opencode/big-pickle`（provider `opencode`，免费） |
| 任务 | `在当前目录创建 answer.txt，内容为 42。完成后只输出 DONE。` |
| 工作目录 | 两个全新的空临时目录（`%TEMP%\logtrace-ab\direct`、`contract`），每轮重置 |
| 每臂运行次数 | **3 次**，报告中位数；3 次全部列入结果，不挑最好成绩 |
| 超时 | 300 秒 |
| 直接臂 | 项目中无 `AGENTS.md`；运行期间移走所有全局 Log Trace 指针（`~/.config/opencode/AGENTS.md`、`~/.claude/CLAUDE.md`、`~/.codex/AGENTS.md`） |
| 契约臂 | 项目中放入由 Log Trace 生成的 **v5 契约副本**；同样移走全局 Log Trace 指针 |
| 契约副本处理 | 项目名改为 `AB-Benchmark`、账本路径改为项目内 `.ab-ledger.jsonl`，避免污染真实账本 |

> 全局指针为何两臂都移走：OpenCode 当前没有人设或技能分配，新版 Log Trace 不会为它写全局指针；同时基准期间可能有旧版桌面进程定时刷新全局文件。两臂都移走可以排除这个变量，只比较项目契约本身。

## 2. 结果（3 次中位数）

| 指标 | 直接 Agent | 契约模式 | 差值 | 变化 |
|---|---:|---:|---:|---:|
| 墙钟耗时 | 9,077 ms | 10,644 ms | +1,567 ms | **+17.3%** |
| Session 记录耗时 | 7,928 ms | 9,500 ms | +1,572 ms | +19.8% |
| 输入 Token | 10,477 | 11,238 | +761 | +7.3% |
| 输出 Token | 78 | 187 | +109 | +140% |
| 推理 Token | 56 | 239 | +183 | +327% |
| 可见 Token 合计（输入+输出+推理） | 10,611 | 11,556 | +945 | **+8.9%** |
| 缓存读取 Token | 13,824 | 14,848 | +1,024 | +7.4% |
| 成本 | $0.00 | $0.00 | 0 | — |
| 产物正确性 | `answer.txt = 42` | `answer.txt = 42` | — | 两臂 3/3 通过 |
| 账本写入 | 0 | 每轮 1 条 | +1 | 3/3 通过 |

每次运行：

| 运行 | 墙钟 | 可见 Token | 产物 | 账本 |
|---|---:|---:|---|---:|
| direct-1 | 11,289 ms | 11,130 | 42 | 0 |
| direct-2 | 6,037 ms | 10,611 | 42 | 0 |
| direct-3 | 9,077 ms | 10,531 | 42 | 0 |
| contract-1 | 10,644 ms | 11,683 | 42 | 1 |
| contract-2 | 10,068 ms | 11,556 | 42 | 1 |
| contract-3 | 14,384 ms | 8,292 | 42 | 1 |

原始数据：
- `logs/results.json`（两臂全部运行、中位数、开销与判定）
- `logs/direct-{1..3}.txt`、`logs/direct-{1..3}-meta.json`、`logs/direct-{1..3}-session.json`
- `logs/contract-{1..3}.txt`、`logs/contract-{1..3}-meta.json`、`logs/contract-{1..3}-session.json`

## 3. 差异来自哪里

契约 v5 的固定步骤只剩：

1. OpenCode 读取项目内 `AGENTS.md`（约 1.3 KB 的契约正文）；
2. 完成任务后追加 1 条账本记录；
3. 模型多一次工具往返（写账本）。

它**不再**读取 `agents/INDEX.md`、`agents/opencode.md`、inbox brief 或 inbox todos；也不再要求执行 `git rev-parse` / `git diff --shortstat`。契约里明确写了「账本追加只执行一次，命令没有输出也算成功」，避免模型因为 `Add-Content` 没有回显而重复追加。因此相比旧契约（+101% / +173%），本轮降到 +8.9% / +17.3%。

墙钟 +17.3%，低于 30% 通过线；主要成本仍是「多一次工具调用」的模型往返。Token 侧 +8.9%，余量充足。

## 4. 发布用严格评判标准（建议）

任何版本发布前，若改动涉及契约生成、Agent 上下文、任务启动或账本回写，必须按以下标准跑 A/B：

1. **同模型、同 CLI 版本、同任务文本、同初始目录状态**；记录 `opencode --version` 与 model id。
2. **直接臂必须真正“无契约”**：移走所有全局契约/人设指针（opencode、Claude、Codex 等），项目中不得有 `AGENTS.md`/`CLAUDE.md`；否则数据作废。
3. **契约臂使用生产真实路径**：真实生成的契约、真实 Agent 上下文；若为避免污染账本而改路径，必须在报告中注明。全局指针是否属于被测变量，必须明确说明并保持两臂可比。
4. **至少 3 次有效运行**，报告墙钟中位数、Token 中位数与最大值；含失败/超时运行需单独列出，不得只挑最好成绩。
5. **指标必须同时包含**：
   - 产物正确性（0/1，必须 100%）
   - 墙钟耗时
   - Session 记录的 input/output/reasoning/cache_read Token
   - 账本写入条数与额外工具调用数
6. **通过线**：
   - 正确性：100%
   - 可见 Token 开销：≤ 25%（缓存读取单独报告，不计入新鲜 Token）
   - 墙钟开销：≤ 30%
   - 不得产生项目目录外的副作用（除账本/备份）
7. **本轮判定：通过（Token +8.9%，墙钟 +17.3%）**。发布说明应注明“简单任务的固定开销已经压到一次账本追加；复杂任务占比会更低”。若后续契约再增加启动读取，必须先重新跑本基准。
8. **已做的合并写入**：待办任务只写项目内 `.logtrace/todo-<id>.json`，由 Log Trace 异步合并成 `todo_update`，不再同时写账本。普通对话仍是一次账本追加。
9. **后续可继续压低开销的方向**：
   - 对“只读/查询类”任务提供不写账本的快速模式；
   - 用 Log Trace 启动器在进程退出后异步补账本，普通任务也只写结果文件。

## 5. 复现

```powershell
# 需要本机已配置 opencode 与 opencode/big-pickle 模型
pwsh -File benchmarks/ab-contract-vs-direct/run-ab.ps1 -Runs 3
pwsh -File benchmarks/ab-contract-vs-direct/capture-proof.ps1
```

脚本会：
1. 每轮重置两个临时目录；
2. 从仓库根 `AGENTS.md` 生成契约 v5 副本（不改真实账本）；
3. 在两臂运行期间移走全局 Log Trace 指针，结束后恢复；
4. 运行同一任务并记录墙钟、退出码与产物；
5. 从 OpenCode SQLite 读取每次 session Token；
6. 计算 3 次中位数、开销百分比与是否通过，输出 `logs/results.json`；
7. 生成 `screenshots/` 下的证据图。

## 6. 截图

![直接 Agent](screenshots/direct.png)

![契约模式](screenshots/contract.png)

![汇总](screenshots/summary.png)

> 说明：Agent 的执行 shell 运行在非交互桌面，无法直接截取控制台窗口；以上图片由 `capture-proof.ps1` 把 `logs/` 中的原始 stdout 与 OpenCode session 数据转录为终端风格页面后用 headless Edge 截图。原始证据以 `logs/*.txt`、`logs/*-session.json`、`logs/results.json` 为准。
