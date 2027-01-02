# 用量账本

## 职责

把三个来源的 Token 消耗合并成一份可对账的账本，按 Agent / 模型 / 项目 / 会话 / 日期聚合。

来源：

| source | 含义 | 产生位置 |
|---|---|---|
| `gateway` | 经本地网关 127.0.0.1:8787 的调用 | `gateway.rs` → `llm-calls.jsonl` |
| `native` | 本地 CLI 会话日志解析出的调用 | `usage.rs` 的 `*_native_calls` |
| `chat` | 对话页里 ACP 上报的用量（写入后归入 native） | `record_chat_run` |

实现：`agent-workbench/src-tauri/src/usage.rs`。

## Token 口径（0.14.1 统一）

**总量 = 输入 + 输出 + 缓存读 + 缓存写**（与 Codex 的 `total_tokens` 一致）。

- 0.14.0 及以前 Claude 的 `claude_native_calls` 不含缓存读，导致 Claude 与 Codex 的
  总量不可比（B05）。现在统一为 `unified_tokens(input, output, cache_read, cache_write)`。
- 明细行仍保留 `inputTokens / outputTokens / cacheReadTokens / cacheWriteTokens` 四项拆分。
- OpenAI 风格的 `prompt_tokens` 本身已包含缓存命中，解析时用 `max(total_tokens, input+output)`，
  不重复叠加缓存读。

## 去重（0.14.1 修复 B03）

Claude Code 走 127.0.0.1:8787 时，同一次调用既被网关记了一笔、又被本地日志解析了一遍，
0.14.0 会出现 6 次显示成 8 次。

`ledger()` 维护一个 `gateway_seen` 集合，键为：

```
(agent 小写, 时间戳 / 10 秒取整, input_tokens, output_tokens)
```

本地日志解析出的调用命中该键则丢弃。为避免去重后又被 `session.tokens` 兜底加回来，
用 `had_native_calls && calls.is_empty()` 判断「全部被去重」。

> 近似匹配的局限：同 Agent、同 10 秒窗口、同 token 数的两次独立调用会被误合并。
> 真实场景中几乎不会出现（两次调用的 input/output 完全相同的概率极低）。

## 网关调用归属（0.14.1 修复 B06）

网关调用没有 `/p/<project>` 前缀时会被记成「未归属」。`ledger()` 在去重时记录：

- `unattributed_index`：未归属网关记录在 `all_calls` 中的下标
- `native_attribution`：被去重的本地调用能证明的项目名

循环结束后，用 `native_attribution` 把未归属网关记录回填到该项目下。
仍无法证明的保持「未归属」，不瞎猜。

## 金额（0.14.1 修复 B07）

内置模型价格表 `model_price()`（USD / 1M tokens）覆盖 Claude / GPT / o 系列 / DeepSeek /
Gemini / Qwen / Kimi / GLM 的常见型号，按最长前缀匹配（`gpt-4o-mini` 优先于 `gpt-4o`）。

- `LedgerCall.cost_usd = estimate_cost(model, input, output, cache_read, cache_write)`
- `UsageLedger.estimated_cost_usd` / `UsageModelRow` / `UsageProjectRow` 都带 `estimatedCostUsd`
- 未匹配价格的模型金额为 0，前端显示「—」，**不估算、不瞎猜**
- 文档与 UI 明确标注「估算成本（USD），仅供对比，不代表账单」

## 对外接口

```rust
pub fn ledger() -> UsageLedger              // 全量账本（15 秒缓存）
pub fn record_chat_run(...)                 // 对话页上报一次用量
pub fn unified_tokens(input, output, cache_read, cache_write) -> i64
pub fn estimate_cost(model, input, output, cache_read, cache_write) -> f64
```

## 失败模式

| 情况 | 处理 |
|---|---|
| `llm-calls.jsonl` 尾部被截断 | 跳过解析失败的行 |
| 模型无内置价格 | 金额 0，前端「—」 |
| 会话日志没有 usage | 按可见正文粗估（`estimated = true`） |
| 同一会话文件被反复扫描 | `load_calls_cached` 按文件 mtime/size 缓存 |

## 设计取舍

- 去重放在**聚合阶段**而不是写入阶段：历史 `llm-calls.jsonl` 里的重复数据也能被处理。
- 金额只做「估算」，不接实时账单 API：避免引入网络依赖与密钥管理。
