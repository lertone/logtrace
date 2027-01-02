# 会话扫描

## 职责

扫描各 CLI 的本地会话文件，产出统一的 `AgentSession` 列表，并给出每个会话的 token 累计。

实现：`agent-workbench/src-tauri/src/sessions/mod.rs`、`sessions/agents.rs`。

## 对外接口

```rust
pub fn scan() -> Vec<AgentSession>       // 全量扫描（带缓存）
pub fn scan_fast() -> Vec<AgentSession>  // 账本用（复用缓存）
pub struct AgentSession {
    id, agent_id, agent, title, project, cwd,
    updated_at, message_count, source, tokens,
}
```

## 文件数量上限（0.14.1 修复 B04）

`newest_files(dir, ext, limit)` 曾经内置 `files.len() > 600` 的硬上限：目录里会话文件超过
600 个时遍历提前停止，**后面的旧文件永远读不到**，表现为「154 个会话只统计到 101 个」。

0.14.1：

- 删除 600 的遍历截断，改为 `MAX_SCAN_FILES = 20_000` 保险丝（正常机器远达不到）
- Claude 的会话文件上限从 `100` 提到 `1000`
- 最终会话列表从 `truncate(800)` 改为 `truncate(10_000)`
- Codex 用量扫描 `newest_files(..., 48)` 提到 `600`

## Codex `exec` 会话（0.14.1 修复 B02）

`scan_codex` 原来只读 `~/.codex/session_index.jsonl`（前 400 行）。`codex exec` 等非交互运行
不写索引，只把 rollout 写到 `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`，导致整条会话漏记。

0.14.1：读完索引后，扫描 `~/.codex/sessions` 的 rollout 文件，读文件头 128KB 取
`session_meta`（id / cwd / timestamp），补回索引里没有的会话，并复用 `codex_usage_map`
的 token 累计。已出现的 id 跳过。

## 失败模式

| 情况 | 处理 |
|---|---|
| 会话目录不存在 | 返回空列表 |
| 文件损坏 / 非 JSON | 跳过该行 |
| rollout 文件很大 | 只读头 128KB |
| 扫描超时 | 带缓存，避免每次全量解析 |

## 设计取舍

- 上限从「硬截断」改为「保险丝」：宁可多读一点，也不要静默丢数据。
- rollout 兜底只补索引里没有的 id，不重复计数。
