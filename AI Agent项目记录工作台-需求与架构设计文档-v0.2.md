# AI Agent 项目记录工作台（暂定名：Log Trace）
**项目需求与架构设计文档 v0.2**

---

## 一、项目概述

这是一个**本地优先的 Agent 工作记录中间件 + 个人 AI 项目工作台**。

它不替代任何 Agent，也不做通用项目管理工具。核心机制是：

> 自动检测本机已安装的 Agent / AI 编程平台，向每个 Agent 的项目根目录注入一条持续生效的记录指令，让 Agent 在每次工作结束后，把“做了什么、项目走到哪个版本、下一步是什么”简化写入本地账本。exe 读取账本后，按时间累积呈现项目进度折线、版本更迭记录、待办和临时想法，并提供 Git 映射、GitHub 数据聚合、人设记忆共享、API 助理调度等进阶能力。

一句话定位：

> **让所有 Agent 自动记账，让个人 AI 项目的版本更迭和历史进度看得见、找得回、可迁移。**

**v0.2 关键修订**：

- 明确“根目录指令”只作行为引导，**不作为安全边界**。
- 新增**三层安全与权限架构**：PreToolUse hooks → pre-commit 守卫 → OS 级兜底。
- Git 提交不再依赖 Agent 自觉，改为 **exe 侧阈值引擎 + 语义触发 + 人工审批闸门**。
- GitHub MCP 定位为 **只读感知层和同步出口**，写权限不交给 Agent。
- 敏感信息扫描（secret scanning）作为提交和推送前的**确定性前置条件**。

---

## 二、原始需求整理

### 2.1 核心需求

1. **下载 exe 后自动检测电脑内部的 Agent 平台**  
   参考喜鹊这类多 Agent 桌面统一入口的产品形态，扫描本机已安装或已配置的 Agent 平台。

2. **向每个 Agent 的根目录注入持续作用的指令**  
   要求 Agent 在每天工作或每次会话结束时，把当前项目内容简化后写入本地账本。

3. **日积月累形成工程累计表 / 折线进度表**  
   按时间呈现项目落地、版本更迭、工作内容和进度变化。

4. **统揽全部 AI 项目和 Agent 任务**  
   解决同时跑多个项目时记不住下一步、临时想法容易丢、做过什么和版本怎么更迭容易混淆的问题。

5. **基础工作台功能**  
   待办、记事本、桌面组件、统计图、工作台聚合视图。

### 2.2 进阶需求

1. **集成 Git**  
   恢复历史版本、做版本分支。不自己实现版本控制，做“账本节点 ↔ Git commit”的映射。

2. **接入 GitHub**  
   通过 GitHub MCP 或 REST API 获取 commit、PR、Issue 数据，与本地账本交叉验证；可选跨设备同步账本。

3. **个人 AI 形象记忆设定库**  
   设计单个或多个 AI 人设和记忆，做到多个 Agent 之间共享与迁移。

4. **API 助理模型**  
   在 exe 中放置一个调用 API 的助理模型，用自然语言管理和下达指令给各个 Agent 或 AI 智能体。

### 2.3 明确不做什么

- 不做通用型 Notion / Linear / Trello 替代品。
- 不直接控制 Agent 运行时，不读取 Agent 内部状态。
- 不自己造版本控制系统，Git 负责存储和回滚。
- **不把 commit / push / release 的自主权交给 Agent**。
- **不把 GitHub 写权限通过 MCP 开放给 Agent**。
- 第一版不做复杂的人设同步冲突解决和双向记忆合并。
- 第一版不把桌面组件作为核心演示，避免摊子铺太大。

---

## 三、产品定位与设计判断

### 3.1 产品定位

**本地优先的 Agent 行为观测与记录层，外加一层确定性的操作治理层。**

用户照常让 Agent 干活，Agent 根据根目录指令自动写账本。exe 负责：

- 检测 Agent；
- 注入记录契约与 hook 配置；
- 收集、聚合账本；
- 折线展示与版本回溯；
- Git / GitHub 数据关联；
- 按阈值和语义条件执行受控的 commit / push；
- 管理待办、速记、人设和助理指令。

### 3.2 核心差异化

1. **自动记账**：记录动作由 Agent 完成，不靠用户手动填表。
2. **多 Agent 统一账本**：不同 Agent 的记录进入同一时间线。
3. **版本更迭可回溯**：折线节点关联 Git commit，可看变更、可恢复。
4. **治理而非放任**：commit / push / release 由 exe 的阈值引擎和审批闸门控制，不依赖 Agent 自觉。
5. **人设记忆可迁移**：一份人设/记忆目录，多个 Agent 可读。
6. **本地优先**：数据在本地文件系统，隐私边界清晰。

### 3.3 关于“登顶感”

“一步一步登顶”可作为可选视觉表达和情绪钩子，但不是核心目的。折线图首先服务于“工程累计”和“版本更迭”，纵轴用累计记录数或版本节点序号，避免主观完成度评分。

---

## 四、核心机制

### 4.1 自动检测 Agent

扫描已知配置目录和安装路径，不要求 Agent 进程存活。

第一版优先支持：

- **Claude Code**：探测 `~/.claude/`，注入目标优先 `CLAUDE.md`，不存在则写 `AGENTS.md`。
- **Cursor**：探测 `~/.cursor/` 或项目下 `.cursor/rules/`，注入目标 `.cursor/rules/agent-ledger.mdc` 或根目录 `AGENTS.md`。

后续扩展 Codex CLI、Gemini CLI、Cline、Windsurf、Continue.dev。

### 4.2 根目录持续指令注入

向 Agent 项目根目录写入“记账契约”，要求 Agent 在会话结束前向本地账本追加一行 JSON。

注入原则：

- **只追加，不覆盖**已有内容。
- 检查是否已存在 `## Agent Ledger` 标记小节。
- 注入前备份原文件到 `~/.agent-ledger/injected/`。
- 不同 Agent 维护“注入目标文件映射表”。
- **指令中不包含“自动 commit / push / release”的授权**。

> **重要设计判断**：`AGENTS.md` / `CLAUDE.md` 是指导性文件，可靠性评级低，Agent 可能忽略。因此它们只承担“记录契约”和“行为引导”，**所有不可逆操作的安全控制放在 hooks 和 exe 闸门中**。

### 4.3 本地账本

账本文件：`~/.agent-ledger/ledger.jsonl`

```json
{
  "timestamp": "ISO8601",
  "project": "项目根目录名",
  "agent": "Claude Code",
  "summary": "本次会话做了什么，一句话不超过80字",
  "version_tag": "git rev-parse --short HEAD 或 unversioned",
  "files_touched": ["src/a.ts"],
  "next_step": "下一步可选",
  "change_scale": { "lines": 42, "files": 3 },
  "type": "agent_record"
}
```

设计要点：

- 只追加，不覆盖，降低并发写冲突。
- `version_tag` 预留 Git 映射钩子。
- `change_scale` 由 Agent 在写入前执行 `git diff --cached --shortstat` 或 `git diff --shortstat` 获得，供 exe 侧阈值引擎判断。
- 无实质产出时允许不写。
- 可扩展 `todo`、`quick_note`、`manual_instruction`、`commit_proposal`、`push_proposal` 等类型。

### 4.4 折线图与工程累计表

- 横轴：时间。
- 纵轴：累计记录数或版本节点序号。
- 每个节点：一条账本记录，可展开查看摘要、Agent、项目、Git commit、变更规模。
- 数据由 Agent 真实工作记录驱动，GitHub 数据用于交叉验证。

### 4.5 Git 映射

不自己实现版本控制。exe 调用本机 Git：

- `git show <hash> --stat` 展示变更摘要。
- `git checkout <hash>` 恢复历史版本。
- 分支操作由 Agent 写记录，exe 负责展示和跳转。

### 4.6 人设记忆共享

目录：`~/.agent-ledger/personas/`，放置 `PERSONA.md` 或 `SOUL.md`。

注入指令中增加：

> 你的人设和长期记忆参考 `~/.agent-ledger/personas/` 下的文件。

第一版只做“一份文件，多处可读”，可软链接或复制。不做复杂双向同步。

### 4.7 API 助理模型

助理是 exe 内的**指令翻译器**：

- 用户自然语言输入；
- 调用 API 输出结构化动作；
- exe 更新账本或注入文件；
- Agent 下次启动读取根目录文件时看到新指令。

第一版只做最小 API 调用 + JSON schema 校验。

---

## 五、安全与权限分层（v0.2 新增核心章节）

### 5.1 设计原则

- **指令文件是路牌，不是墙。** 安全控制必须由确定性机制承担。
- **不可逆操作（commit / push / release）必须经过 exe 闸门。**
- **敏感信息扫描是提交和推送的前置条件，不是可选项。**
- **最小权限**：Agent 拿到的 GitHub / Git 权限只够完成工作，不覆盖发布和跨仓库操作。

### 5.2 三层权限架构

```
┌─────────────────────────────────────────────┐
│ 第一层：PreToolUse Hooks（确定性闸门）        │
│ 在所有权限模式之前触发，deny 即阻断           │
│ 拦截 git push / git commit -A / 越权写入      │
└──────────────────┬──────────────────────────┘
                   ▼
┌─────────────────────────────────────────────┐
│ 第二层：Pre-commit 守卫（提交出口）           │
│ diff budget + secret scanning + 分支保护      │
│ 不依赖 Agent 运行时，所有 commit 必经         │
└──────────────────┬──────────────────────────┘
                   ▼
┌─────────────────────────────────────────────┐
│ 第三层：OS 级文件权限（兜底墙）               │
│ Windows ACL / 目录白名单，独立于 Agent 推理   │
└─────────────────────────────────────────────┘
```

**第一层：PreToolUse hooks**

- 在检测到的 Agent 的 hooks 配置中注入 exe 的校验脚本。
- 在 Bash 工具执行前拦截 `git push`、`git commit -A`、`git reset --hard` 等高危命令。
- 在 Write / Edit 前检查目标路径是否在允许范围内。
- 可靠性评级 High；即使 Agent 运行在 bypassPermissions 模式，hook 返回 deny 仍可阻止工具调用。
- 注意：仅存在工具切换绕过风险，需与第二、三层配合。

**第二层：Pre-commit 守卫**

- 挂在 `.git/hooks/pre-commit`。
- 任何路径产生的 commit 都经过它，不依赖 Agent 运行时。
- 职责：diff budget 检查、敏感信息扫描、分支保护规则。
- 推荐组合：`mcp-secret-sentinel`（工具调用入口）+ `ezco` 或自写脚本（提交出口）。两者都**不是 Agent 自带**，需要 exe 主动安装配置。

**第三层：OS 级兜底**

- Windows 上使用文件系统 ACL 限制 Agent 工作目录。
- 即使 hooks 失效，OS 权限仍能阻止越权写入。
- 第一版可作为可选配置，不阻塞 MVP。

### 5.3 敏感信息扫描

- 扫描对象：暂存区 diff、待提交文件、账本中记录的 `files_touched`。
- 检测模式：`.env`、`*.pem`、`*.key`、常见 token 前缀、私钥头、云厂商密钥格式。
- 命中策略：**阻止提交 + 告警 + 写入账本 `type: "security_event"`**。
- 位置：pre-commit 守卫 + exe 侧推送前二次扫描。

### 5.4 更高级的可选路径

- **运行时授权代理**（如 Doberman 类 MCP proxy）：对 Agent 工具调用做 allow / deny / ask 决策，适合防御提示注入。第一版不纳入，列为演进方向。
- **GitHub Access Control**：仓库白名单、角色过滤、私有仓库控制，限制 MCP token 可达范围。

---

## 六、Git 提交治理（v0.2 新增）

### 6.1 为什么不让 Agent 每步 commit

- **安全风险**：Agent 的 diff 可能混入密钥、Token、内部路径，进入 Git 历史后难以清除。
- **指令不可靠**：指导性文件不保证执行，关键安全动作不能依赖它。
- **提交噪音**：逐步 commit 产生大量 WIP 历史，破坏版本更迭的可读性。

### 6.2 分层策略

| 变更规模（暂存区） | 动作 | 控制方 |
|---|---|---|
| ≤ 30 行 且 ≤ 3 文件 | 允许轻量 checkpoint commit | exe 自动放行（可配置） |
| 31–150 行 或 4–10 文件 | 标准 commit，需关联账本记录 | exe 轻量确认（可配置自动） |
| > 150 行 或 > 10 文件 | 强制拆分，按逻辑单元提交 | exe 阻断并提示拆分 |
| push | 不按 diff 大小自动触发 | 必须经 exe 闸门 + 敏感扫描 |
| release | 不自动触发 | 必须人工确认 |

阈值依据：Agent 辅助 commit 中位数约 31 行，75 百分位约 114 行；Agent 更容易产生超大提交和混合意图提交，因此阈值应低于人类直觉。

### 6.3 语义触发

除规模阈值外，定义明确的提交时机：

- 一个功能/任务完成时；
- Agent 准备开始大范围重构前（先保存当前稳定状态）；
- 用户手动说“到这里存一下”时。

同时设置频率上限（如 `max_commits_per_hour`），防止失控循环。

### 6.4 Pre-commit diff budget 脚本骨架

```bash
#!/usr/bin/env bash
# .git/hooks/pre-commit — diff budget + secret guard
CHANGED_LINES=$(git diff --cached --shortstat | grep -oE '[0-9]+ insertion' | grep -oE '[0-9]+')
CHANGED_FILES=$(git diff --cached --name-only | wc -l)

if [ "$CHANGED_LINES" -gt 150 ] || [ "$CHANGED_FILES" -gt 10 ]; then
  echo "Commit too large (${CHANGED_LINES} lines, ${CHANGED_FILES} files). Split into smaller, single-intent commits." >&2
  exit 1
fi

# secret scanning 入口（可调用 ezco 或自定义扫描）
# ./scripts/secret-scan.sh || exit 1
```

### 6.5 提交建议机制

Agent 不直接执行 commit，而是写入一条 `commit_proposal` 记录，包含：

- 建议的 commit message；
- 变更摘要；
- 变更规模；
- 关联的账本记录 ID。

exe 的阈值引擎读取 proposal，决定自动放行、要求拆分或等待人工确认。

---

## 七、GitHub 接入（v0.2 新增）

### 7.1 定位

GitHub MCP / REST API 作为 exe 的**感知层和同步出口**，不是 Agent 的写操作通道。

### 7.2 第一阶段：只读数据聚合

- exe 使用自己的 PAT，权限最小化（只读仓库元数据）。
- 拉取 commits、PR、Issue、Actions 状态，与本地账本交叉验证。
- 折线节点自动关联 commit，减少手动填写 `version_tag`。
- 不让 Agent 持有 GitHub MCP 写权限。

### 7.3 第二阶段：账本同步

- 将 `ledger.jsonl` 推送到私有仓库，实现跨设备同步。
- 推送动作由 exe 执行，经过敏感扫描和审批闸门。

### 7.4 不做的

- 不把 GitHub MCP 写权限开放给 Agent 自主创建分支、提交文件、发布 release。
- 不允许 Agent 无范围限制地访问 token 可达的所有仓库。

### 7.5 风险

- 权限过宽：必须内置仓库白名单和角色过滤。
- 提示注入：公开仓库的 README、Issue、PR 评论可嵌入指令，诱导 Agent 泄露凭据。exe 侧需开启 secret scanning 和 push protection。

---

## 八、系统架构

```
┌──────────────────────────────────────────────────┐
│                 Tauri 前端（WebView）              │
│ 项目总览 · 折线图 · 速记 · 待办 · 审批 · 助理输入  │
└────────────────────┬─────────────────────────────┘
                     │ Tauri command / event
┌────────────────────▼─────────────────────────────┐
│                Rust 后端（exe 核心）               │
│ 检测器 · 注入器 · 账本 · Git桥 · 阈值引擎 ·        │
│ 审批闸门 · GitHub桥 · 安全扫描 · 助理调度          │
└────────────────────┬─────────────────────────────┘
                     │ 文件系统 / 子进程
┌────────────────────▼─────────────────────────────┐
│ 本地文件层                                         │
│ ~/.agent-ledger/                                  │
│ ├── ledger.jsonl        ← Agent 追加写入           │
│ ├── agents.json         ← 检测到的 Agent           │
│ ├── proposals/          ← commit/push 建议         │
│ ├── personas/           ← 人设/记忆共享            │
│ ├── injected/           ← 注入记录与备份           │
│ └── security/           ← 扫描日志与事件           │
└──────────────────────────────────────────────────┘
```

核心数据流：

> Agent 正常工作 → 按指令写账本 / 写提交建议 → exe fs-watch 感知 → 阈值引擎判定 → 安全扫描 → 审批闸门 → 受控执行 commit / push → 前端折线更新。

---

## 九、技术选型

- **桌面框架**：Tauri 2 + React + TypeScript。
- **后端**：Rust。
- **图表**：Recharts 或同类。
- **文件监听**：Tauri fs-watch 插件。
- **Git 调用**：Rust 调用本机 git 命令。
- **GitHub**：优先 REST API（`octocrab` 等 crate）；MCP 作为可选协议层。
- **权限**：Tauri capabilities 配置 fs read/watch、shell 受限执行。
- **开发工具**：Trae SOLO 分模块生成。

选 Tauri 的原因：包小（2–20 MB）、冷启动快（300–380 ms）、内存低，适合常驻后台、频繁打开看折线的工具。

---

## 十、项目目录结构

```
agent-workbench/
├── src/                          # 前端
│   ├── components/
│   │   ├── ProjectOverview.tsx
│   │   ├── ProgressChart.tsx
│   │   ├── QuickCapture.tsx
│   │   ├── AgentStatus.tsx
│   │   └── ApprovalPanel.tsx     # 审批闸门 UI
│   ├── lib/tauri-api.ts
│   └── App.tsx
├── src-tauri/
│   ├── src/
│   │   ├── main.rs
│   │   ├── detection/
│   │   │   ├── base.rs
│   │   │   ├── claude_code.rs
│   │   │   ├── cursor.rs
│   │   │   └── registry.rs
│   │   ├── injector/
│   │   │   ├── targets.rs
│   │   │   └── instruction.rs
│   │   ├── ledger/
│   │   │   └── mod.rs
│   │   ├── git_guard/
│   │   │   ├── mod.rs            # 阈值引擎
│   │   │   ├── diff_budget.rs
│   │   │   └── commit_executor.rs
│   │   ├── security/
│   │   │   ├── mod.rs
│   │   │   ├── secret_scan.rs
│   │   │   └── hooks_installer.rs
│   │   ├── github_bridge/
│   │   │   └── mod.rs            # 只读聚合 + 同步
│   │   ├── approval/
│   │   │   └── mod.rs            # 审批闸门
│   │   ├── assistant/
│   │   │   └── mod.rs
│   │   └── commands.rs
│   ├── capabilities/default.json
│   └── tauri.conf.json
├── package.json
└── README.md
```

---

## 十一、模块职责

### 11.1 检测器

统一 trait：

```rust
pub trait AgentDetector {
    fn name(&self) -> &str;
    fn probe_paths(&self) -> Vec<PathBuf>;
    fn inject_target(&self) -> PathBuf;
    fn detect(&self) -> Option<DetectedAgent>;
}
```

第一版实现 Claude Code 和 Cursor。

### 11.2 注入器

- 读取目标文件，检查 `## Agent Ledger` 标记。
- 不存在则追加记账契约；存在则跳过或更新。
- 注入前备份，记录日志。
- 同时安装 hooks 配置（第一层安全）。

### 11.3 账本

- 启动全量读取 `ledger.jsonl`。
- fs-watch 监听追加。
- 按项目分组、按时间排序。
- 输出聚合事件数组。

### 11.4 Git 治理

- 阈值引擎：读取 proposal 和 `change_scale`，判定放行 / 拆分 / 待审。
- 提交执行器：执行 `git add` / `git commit`，前置调用安全扫描。
- 不存储快照，只做映射和受控执行。

### 11.5 安全模块

- `secret_scan`：扫描暂存区和待推送内容。
- `hooks_installer`：向各 Agent 写入 PreToolUse hook 配置。
- 记录 `security_event` 到账本。

### 11.6 GitHub 桥

- 只读聚合 commits / PR / Issue。
- 可选账本同步到私有仓库。
- 仓库白名单和权限范围控制。

### 11.7 审批闸门

- 展示待审批的 commit / push proposal。
- 显示变更规模、扫描结果、关联账本。
- 用户确认后执行，或一键拆分。

### 11.8 人设记忆

- 管理 `personas/` 目录。
- 注入指令中引用。
- 第一版只做多处可读。

### 11.9 助理

- 自然语言 → 结构化动作。
- 最小 API 调用 + schema 校验。
- 不直接触发 push / release。

### 11.10 桌面组件与待办

- Tauri 多窗口、透明窗口、置顶、托盘。
- 待办作为账本记录类型或独立 JSON。
- 第一版不作为核心演示。

---

## 十二、MVP 范围与推进顺序

| 步骤 | 做什么 | 验证标准 |
|---|---|---|
| 1 | Trae SOLO 生成 Tauri 2 骨架 + 总览/折线页面 | `cargo tauri dev` 能打开窗口 |
| 2 | Claude Code detector + 注入器（手动触发） | 测试项目根目录生成带 `## Agent Ledger` 的 `AGENTS.md` |
| 3 | 让 Claude Code 做一次真实改动，观察是否追加账本 | `ledger.jsonl` 出现一行合法 JSON |
| 4 | Rust 读取 JSONL，前端折线图，fs-watch 刷新 | 新记录追加后图表自动更新 |
| 5 | 安装 pre-commit diff budget + secret scan | 超大提交被阻断，密钥命中被阻断 |
| 6 | 实现阈值引擎 + 审批面板（最小版） | proposal 可被拆分 / 放行 |
| 7 | （可选）GitHub 只读聚合 | 折线节点关联到远程 commit |

**第 3 步是心跳验证。** 如果 Agent 不写账本，后续全部不成立。先用最小测试项目验证，再考虑 UI 和安全层。

GitHub 同步、人设共享、API 助理、桌面组件放在决赛或演示视频“下一步”部分讲。

---

## 十三、注入指令模板草案

```markdown
## Agent Ledger（自动记录）

每次会话结束前，向以下路径追加一行 JSON（不要覆盖已有内容）：

~/.agent-ledger/ledger.jsonl

字段：
- timestamp: ISO8601
- project: 当前项目根目录名
- agent: 你的名称
- summary: 本次会话做了什么（一句话，不超过 80 字）
- version_tag: 如果有 commit，填 `git rev-parse --short HEAD`；否则填 "unversioned"
- files_touched: 本次修改的主要文件路径数组
- next_step: 如果用户留下了明确的下一步，填一句话；否则留空
- change_scale: 执行 `git diff --shortstat` 的结果，格式 {"lines": N, "files": N}
- type: "agent_record"

如果本次变更涉及 commit 建议，额外追加一条：
- type: "commit_proposal"
- message: 建议的 commit message
- summary: 变更摘要
- change_scale: 同上

不要自行执行 git push 或 release。
不要编造未发生的操作。没有实质性产出则不写。
```

---

## 十四、风险与边界

1. **不同 Agent 指令文件名不统一**  
   维护映射表，必要时同步多个兼容文件。

2. **指令不可靠**  
   只作引导，安全边界放在 hooks、pre-commit 和 OS 权限。

3. **hooks 可被工具切换绕过**  
   与 pre-commit、OS ACL 配合使用，不单独依赖。

4. **秘密泄露**  
   secret scanning 作为提交和推送前置条件；Git 历史是单向门，宁可阻断。

5. **GitHub 权限过宽 / 提示注入**  
   仓库白名单、只读优先、写操作由 exe 执行。

6. **账本噪音**  
   “无实质产出不写” + 摘要长度限制 + 类型过滤。

7. **并发写入**  
   JSONL 追加写，必要时加文件锁。

8. **隐私与安全**  
   本地优先，数据不默认上传；注入前备份可撤销；助理 API 密钥由用户显式配置。

9. **不要过早做全功能**  
   初赛看核心机制是否真实跑通，不是功能列表长度。

---

## 十五、Trae SOLO 使用建议

按模块给，每个会话只解决一件事。

第一轮提示词示例：

> 用 Tauri 2 + React + TypeScript 生成桌面应用骨架，应用名 agent-workbench。前端两个页面：ProjectOverview（项目卡片列表）和 ProgressChart（用 Recharts 画折线图，数据先 mock）。Rust 后端注册 `ping` command 和 fs-watch 插件。生成可运行的 `cargo tauri dev` 配置，Windows 目标。

后续逐个模块补：detector → injector → ledger → git_guard → security → approval。每个模块先跑通再进下一个。

---

## 十六、参赛叙事建议

项目说明：

> 一个本地优先的 Agent 工作记录与操作治理中间件。它不替代任何 Agent，而是向 Agent 项目根目录注入轻量记录契约，让 Agent 每次工作后自动把“做了什么、版本走到哪”写回本地账本，呈现为随时间累积的进度折线。与普通记录工具不同，它把 commit、push、release 这类不可逆操作从“依赖 Agent 自觉”改为“hooks + 阈值引擎 + 审批闸门”的确定性治理；GitHub 只读聚合让本地账本与远程仓库交叉验证；人设记忆目录让多个 Agent 共享和迁移；内置助理让人用自然语言统一下达安排。

演示视频前 15 秒直接展示“混乱 → 清晰”：左侧散落笔记和多窗口，右侧工作台展示所有 Agent 项目账本和折线；然后演示一次真实工作流：Agent 写账本 → 折线节点更新 → 提交建议出现 → 阈值引擎判定 → 用户审批 → 受控 commit。

---

**文档版本**：v0.2  
**适用阶段**：初赛方案设计与 MVP 开发  
**下一步建议**：先写 Claude Code detector + 注入器 + 账本心跳验证；跑通后再加 pre-commit 守卫和审批面板。
