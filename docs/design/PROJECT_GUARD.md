# 项目登记与 Git 守卫

## 职责

把项目登记到 Log Trace 账本，并提供可选的 Git 守卫与记账契约注入。

实现：`agent-workbench/src-tauri/src/commands/project_registry.rs`、`security.rs`、`projects.rs`。

## 登记不改项目文件（0.14.1 修复 B01）

`add_project` 的参数从 `(path)` 改为 `(path, install_guard?, inject_contract?)`，**默认都为 false**。

- 只把项目写进 `~/.agent-ledger/projects.json`，**不碰项目内的任何文件**
- Git 守卫（`pre-commit` / `pre-push`）与记账契约（改写 AGENTS.md / CLAUDE.md 等）
  只有用户在登记界面显式勾选后才写入

> 0.14.0 及以前登记即静默安装钩子并注入契约，导致用户终端里的提交和推送被直接拦截。

### 前端确认

- 主界面「登记项目」→ `RegisterProjectModal`，两个复选框默认不勾
- 发现弹窗 → 工具栏上的两个复选框默认不勾
- AI 助手 `create_project` → 传 `Some(false)`，只登记不改文件

## 守卫的安装与卸载

- `security::install_precommit_hook(project)` 写入 `.git/hooks/pre-commit` / `pre-push`
- 已安装的旧钩子：登记时未勾选**不动它**（不替用户卸载，保持可预期）
- 用户可在项目页手动安装 / 卸载（`install_guard` / `uninstall_guard`）
- `guard_disabled` 标记用户手动卸载过，启动时不再自动重装

## 契约注入

`injector::inject(project, ids, force)` 写入 `<!-- agent-ledger:contract v6 -->` 段落。
默认不注入，用户可在项目页手动注入。

## 失败模式

| 情况 | 处理 |
|---|---|
| 路径是系统目录 / 用户根目录 | 拒绝，提示选具体子目录 |
| 容器目录 | 拒绝 |
| 写入失败 | 登记仍成功，返回错误详情 |
| 重复登记 | 幂等 |

## 设计取舍

- 安全优先：默认不改项目文件，把「是否写入」的决定权交给用户。
- 已装钩子不自动卸载：避免用户在不知情的情况下被移除守卫。
