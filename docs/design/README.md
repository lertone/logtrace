# Log Trace 模块设计文档

每个核心模块一篇，写清**边界条件、协议、失败模式**，而不是罗列代码。
与 [dsh-Go 的设计文档](https://github.com/ccch1mneyyy/dsh-Go) 同一风格：先讲这个模块负责什么、
对外接口是什么、数据怎么流、在什么情况下会失败、怎么恢复。

| 文档 | 模块 | 负责的事 |
|---|---|---|
| [AGENT_ADAPTERS.md](./AGENT_ADAPTERS.md) | 外部 Agent 适配器 | 三个适配器族（Claude / Codex / ACP）与通用 ACP 接入 |
| [USAGE_LEDGER.md](./USAGE_LEDGER.md) | 用量账本 | 网关 / 本地日志 / 对话页的 Token 归并、去重、口径与金额 |
| [SESSIONS.md](./SESSIONS.md) | 会话扫描 | 扫描各 CLI 的会话文件、token 累计、列表上限与增量 |
| [GATEWAY.md](./GATEWAY.md) | 本地网关 | 代理转发、用量计量、项目归属、路由前缀 |
| [COMPANION.md](./COMPANION.md) | 手机伴侣 | 配对、局域网与公网中继、加密传输、快照与条件请求 |
| [RELAY.md](./RELAY.md) | 公共中继 | 房间、心跳、断线重连与失联判定 |
| [PROJECT_GUARD.md](./PROJECT_GUARD.md) | 项目登记与 Git 守卫 | 登记不改项目文件、守卫的显式安装与卸载、契约注入 |
| [MOBILE_SYNC.md](./MOBILE_SYNC.md) | 手机端状态与同步 | 外部 store、分区快照、条件请求、缓存 |
| [DESIGN_LANGUAGE.md](./DESIGN_LANGUAGE.md) | 视觉与交互纪律 | 主题 token、骨架、空状态、动效、文案 |
| [CONTRACTS.md](./CONTRACTS.md) | 契约与版本 | 记账契约版本、快照版本、接口契约 |

## 约定

- 文档里的「0.14.1」指本版本改动，后面标注 `（0.14.1 修复）`。
- 每个模块文档包含：职责 → 对外接口 → 数据流 → 失败模式 → 设计取舍。
- 协议字段与代码里的 `#[serde(rename_all = "camelCase")]` 一致，使用驼峰。
