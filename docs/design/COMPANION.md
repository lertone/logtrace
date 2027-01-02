# 手机伴侣

## 职责

让手机 App 通过加密通道访问桌面端数据与能力。监听 `companion_port`（默认 8789）。

实现：`agent-workbench/src-tauri/src/companion.rs`。

## 监听地址（0.14.1 修复 B08）

- **默认只监听 `127.0.0.1:8789`**（`companion_lan = false`）
- 只有用户在「连接手机」里显式开启「允许局域网访问」后才监听 `0.0.0.0`
- 首次启动不会把伴侣服务暴露给整个局域网

> 0.14.0 及以前默认 `companion_lan = true`（`0.0.0.0`），一安装就暴露在局域网。

## 配对

- 配对二维码包含：地址 + 一次性密钥
- 密钥只用于配对，配对成功后设备令牌落盘
- 公网配对需要显式点击「生成公网配对二维码」才按需建房（见 RELAY.md）

## 加密传输

请求与响应都用配对密钥派生出的对称密钥加密；nonce 必须随响应返回，防止重放。
相关测试：`accepts_phone_encrypted_request_vector` / `phone_decrypts_our_response_vector` /
`tampered_body_or_nonce_is_rejected`。

## 快照与条件请求

- `GET /companion/v1/snapshot` 返回分区的快照；`x-lt-snap-ver` 命中时返回 204
- `GET /companion/v1/snapshot/meta` 返回各分区版本号
- `GET /companion/v1/usage` 返回用量账本；`x-lt-usage-ver` 命中时返回 204
- 局域网直连优先：1.6s 超时，失败后 45s 冷却再回退中继

## 失败模式

| 情况 | 处理 |
|---|---|
| 未配对请求 | 401 |
| nonce 缺失 / 不匹配 | 拒绝解密 |
| 局域网不可达 | 回退公网中继（如已开启） |
| 公网中继未开启 | 提示用户开启或改用局域网 |

## 设计取舍

- 默认关闭局域网监听：安全优先，用户显式开启。
- 条件请求用版本号跳过重复快照：省流量、省电量。
