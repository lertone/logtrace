# 本地网关

## 职责

监听 `127.0.0.1:8787`，代理各 CLI 的 LLM 请求到上游，并记录每次调用的用量。

实现：`agent-workbench/src-tauri/src/gateway.rs`。

## 路由

| 路径 | 作用 |
|---|---|
| `/logtrace/health` | 健康检查 |
| `/logtrace/report` | 客户端上报用量（需要 `gateway.token`） |
| `/p/<project-slug>/...` | 带项目前缀的代理，归属到该项目 |
| 其余 | 代理到默认上游，归属「未归属」 |

## 用量记录

每次请求结束写一条 `LlmCall` 到 `~/.agent-ledger/llm-calls.jsonl`：

- `source = "gateway"`
- `agent` 由 `User-Agent` 推断
- `project` 由 `/p/<project>` 前缀决定
- `provider_request_id` / `run_id` 用于关联

## 项目归属（0.14.1 修复 B06）

网关本身拿不到进程的 cwd。当请求没有 `/p/<project>` 前缀时：

1. 网关先记为「未归属」；
2. 账本聚合阶段（`usage.rs`）用同一笔调用在本地会话日志里的项目名回填（见 USAGE_LEDGER.md）；
3. 仍无法证明的保持「未归属」。

## 监听地址

网关只监听 `127.0.0.1`，不对局域网暴露。需要手机访问的是伴侣服务（见 COMPANION.md）。

## 失败模式

| 情况 | 处理 |
|---|---|
| 端口被占用 | 尝试下一个端口并记录实际端口 |
| 上游超时 | 返回 502，不写用量 |
| 客户端断开 | 记一次未计量调用（`observed = false`） |

## 设计取舍

- 归属放在聚合阶段而不是网关：网关无法知道请求来自哪个项目，只有本地日志能证明。
- 只监听回环：避免把 LLM 代理暴露到局域网。
