# 安全策略

## 报告漏洞

请通过 GitHub 的私密漏洞报告功能联系维护者：

1. 打开仓库的 **Security** 页面。
2. 选择 **Report a vulnerability**。
3. 描述影响范围、复现步骤和可能的修复方向。

不要在公开 Issue 中粘贴 API Key、配对 token、私钥、服务器 IP 或完整账本。

## 安全边界

- Log Trace 默认只把数据保存在本机 `~/.agent-ledger`。
- 手机配对使用 Bearer token；token 存在 Android SecureStore。
- 公网中转是可选功能：桌面主动发起 SSH 反向隧道，服务器只转发。
- 如果 TLS 在第三方服务器终止，该服务器的运营者理论上可以读取明文；对隐私要求高的场景请自建中转。
- 本地网关是明文 HTTP，Log Trace.exe 能看到经过它的对话内容，这是本地计量的前提。

## 不在范围内

- 用户自己安装的 Agent、插件或第三方 provider 的漏洞。
- 用户主动把配对 token、私钥或账本分享给他人导致的问题。
- 未签名安装包触发的系统警告（属于发布流程，不是漏洞）。
