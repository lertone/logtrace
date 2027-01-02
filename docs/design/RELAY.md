# 公共中继

## 职责

让手机在离开局域网时仍能访问桌面端。桌面端主动连出到中继，手机把中继地址当成普通 companion 地址。

实现：`agent-workbench/src-tauri/src/relay_remote.rs`。

## 房间地址

`https://<relay>/v1/room/<room>/<token>`。首次开启时由 `ensure_room(base)` 生成并写入配置。

## 默认不建房（0.14.1 修复 B09）

- 新增 `relay_remote_enabled` 配置项，**默认 `false`**
- 启动时（`lib.rs`）只有在 `relay_remote_enabled == true` 才 `ensure_room` 并连接
- 兼容老配置：`relay_remote_url` 非空（0.14.0 及以前启动即建房）视为已开启，
  启动时回填 `relay_remote_enabled = true` 并继续连接，避免升级后公网配对静默失效
- 保存设置（`update_config`）时若前端传来的 `relay_remote_url` 为空而磁盘上已有
  房间地址，沿用磁盘上的值，避免旧版前端保存设置时清掉公网配对地址
- 首次启动不会生成房间地址，也不会主动连接任何外部中继
- 只有用户点击「生成公网配对二维码」或在设置里开启开关后，才建房并连接

> 0.14.0 及以前启动即 `ensure_room` 并连接，首次启动后配置里已有房间地址。

## 心跳与失联判定

0.14.0 的中继失联修复（提交 21861e1）：

- 轮询间隔 `RELAY_POLL = 5s`
- 空闲上限 `RELAY_IDLE_LIMIT = 70s`（超过即判定失联并重连）
- 心跳 `RELAY_PING_EVERY = 25s`
- 读取循环用 `set_relay_read_timeout` 与 `is_timeout_error` 区分超时与错误

## 失败模式

| 情况 | 处理 |
|---|---|
| 中继返回 503 | 说明桌面端无活跃连接，重连 |
| 读超时 | 发 Ping；超过 70s 空闲则重连 |
| 房间地址失效 | 重新 `ensure_room` |
| 未开启开关 | 不连接，提示用户在设置里开启 |

## 设计取舍

- 默认关闭：不向外部中继暴露任何房间，用户显式选择后才启用。
- 心跳与空闲上限：修复「公网连不了」的半开连接问题。
