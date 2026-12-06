# Log Trace 交互设计审计

- 日期：2026-12-04（审计快照约 22:15）
- 范围：`agent-workbench/src` 全部页面、共享组件与样式
- 基线：`HANDOFF-2026-12-04.md` 描述的第四轮状态 + 审计期间并行落地的总览拖拽、设置卡片中心
- 方法：只读源码，逐页对照 hover / focus / active / 拖拽 / 空态 / loading / 错误态 / 键盘可达性；不改后端、不改数据模型
- 已确认方向：中性深色、无蓝紫；主按钮 hover 轻微放大而不是变暗；侧边栏点击有竖向指示线；项目卡长按拖拽实时让位
- 优先级：**P0** 阻断键盘使用、可造成不可逆误操作或直接违反已确认方向；**P1** 明显影响效率或一致性，下一轮应做；**P2** 打磨项
- 说明：审计期间工作区仍在更新，`styles-overview.css` / `styles-settings.css` 已加入，`Overview.tsx` / `ProjectCard.tsx` / `Settings.tsx` 有并行改动。本文已按最新源码校正；行号以该快照为准。

覆盖文件：`App.tsx`、`Sidebar.tsx`、`TopBar.tsx`、`Overview.tsx`、`ProjectCard.tsx`、`Projects.tsx`、`ProjectDetail.tsx`、`Progress.tsx`、`Todos.tsx`、`Usage.tsx`、`Approvals.tsx`、`Personas.tsx`、`Skills.tsx`、`Agents.tsx`、`Assistant.tsx`、`Settings.tsx`、`Modal.tsx`、`Dialog.tsx`、`SelectMenu.tsx`、`QuickCapture.tsx`、`Toasts.tsx`、`Timeline.tsx`、`styles.css`、`styles-overview.css`、`styles-settings.css`。

---

## 0. 结论摘要

1. **主按钮 hover 实际会变暗，而不是只放大。** `.btn:hover:not(:disabled)`（`styles.css:674`）特异性高于 `.btn.primary`（`styles.css:689`），hover 时把白底主按钮改成 `--surface-3` 深灰，而文字仍是 `#111`，对比度骤降。`.btn.ok` / `.btn.danger` / `.btn.warn` 同样会丢掉语义底色。这是全应用性问题，必须先修。
2. **没有统一的键盘焦点系统。** 全应用只有项目卡、图表、总览待审批段、设置入口/返回有自定义 `:focus-visible`（`styles.css:1129、1671`、`styles-overview.css:38`、`styles-settings.css:42、136`）；输入框焦点仍是旧的蓝色 `rgba(110,168,254,…)`（`styles.css:1496-1500`），与“无蓝紫”冲突。其余按钮依赖 WebView 默认焦点环，颜色、偏移、可见性都不可控。
3. **大量“悬停才出现”的操作对键盘不可见。** 时间线删除（`styles.css:3992`）、人设池工具（`styles.css:5854-5863`）、对话删除（`styles.css:6623-6629`）、消息复制/重新生成（`styles.css:6850-6860`）都是 `opacity: 0` + `:hover` 才显示，没有 `:focus-within`。
4. **危险操作的确认规则不统一。** 审批“批准并受控提交”、审批拒绝、AI 对话删除/清空、项目删除都没有确认；待办删除、人设/技能删除、守卫卸载、设置里的备份清理却有确认。用户无法从交互上判断哪一步不可逆。
5. **错误态普遍退化成空态。** `Agents.tsx:61-70`、`Personas.tsx:225-246`、`Skills.tsx:132-143` 的加载失败只弹 toast，页面随后显示“没有数据”，用户会误以为真的没有。加上 toast 4.8 秒自动消失（`App.tsx:64`），错误信息留不住。

已确认落地得较好的部分：侧栏一级/二级竖向指示线（`styles.css:253-280、365-381`）、总览 4 段数据条（`styles-overview.css:6-41`）、总览长按拖拽 + FLIP 实时让位（`Overview.tsx:97-510`）、设置卡片中心（`Settings.tsx:796-1890`、`styles-settings.css`）、AI 助手右栏 `inert` 收起（`Assistant.tsx:706`）、发送按钮 hover/active 缩放（`styles.css:6995-7001`）。

---

## 1. 总览

### 1.1 现状

- **hover**：4 段数据条已加统一 hover：整段抬升 1px、内描边、背景微亮（`styles-overview.css:26-32`）。但三个静态数据段也会响应 hover，视觉上像可点击，实际只有“待审批”是按钮，属于**假可供性**。
- **focus**：只有“待审批”段有 `focus-visible` 2px 环（`styles-overview.css:38-41`）；项目卡有 2px 环（`styles.css:1129-1132`）；快捷入口 `.quick-card` 与最近活动的删除按钮仍依赖默认焦点环。
- **active**：数据段没有按下态；`.quick-card` 没有 `:active`；`.project-card` 没有按下态。
- **拖拽**：**已实现**长按拖拽排序：220ms 长按或移动 8px 取消（`Overview.tsx:17-19、346-380`），拖拽克隆浮层（`Overview.tsx:227-247`），FLIP 190ms 实时让位（`Overview.tsx:128-172`），松手写 `localStorage["logtrace.overview.order"]`（`Overview.tsx:309-314`），Esc/失焦取消（`Overview.tsx:460-476`），并用 300ms 点击抑制避免拖完误进项目（`Overview.tsx:289、602-607`）。这部分方向正确。
- **拖拽的缺口**：`.project-grip` 只是 `aria-hidden` 的装饰图标（`ProjectCard.tsx:157-159`），不可聚焦、不能键盘触发；没有 `aria-live` 播报“已移动到第 N 位”；没有键盘 `Alt+方向键` 排序；长按期间无法用键盘取消（Esc 已支持）。
- **空态**：项目为空时是完整 `.empty` + 三步引导（`Overview.tsx:559-597`），质量较好；最近活动为空却退化为一行纯文本（`Timeline.tsx:25-27`），与左侧空态不统一。
- **loading**：总览没有局部骨架，首次进入由 `App.tsx:197-219` 的全屏 loading 兜底；刷新时只有顶栏图标旋转（`TopBar.tsx:26-28`），页面内容不提示“正在刷新”。
- **错误态**：依赖 `App.tsx:285-292` 的全局 `error-banner` + toast；数据条和项目区没有“加载失败、重试”的局部状态。
- **键盘**：`ProjectCard` 仍是 `article role="button" tabIndex={0}`（`ProjectCard.tsx:131-145`），内部嵌了“目录 / 注入 / 折线 / 删除”4 个 `<button>`（`ProjectCard.tsx:179-192`）。焦点落在子按钮上按 Enter/Space 时，`onKeyDown` 冒泡到卡片，**同时触发子操作和进入项目**。拖拽排序也没有键盘替代。
- **危险操作**：卡片上的“删除”直接进入 4 秒撤回条（`ProjectCard.tsx:189-191`、`Overview.tsx:632`、`App.tsx:192-195`），没有确认；误点后只能靠 4 秒窗口挽回。

### 1.2 建议

| 优先级 | 问题 | 改法 |
|---|---|---|
| P0 | 卡片嵌套交互导致键盘双触发 | 把卡片改成“非按钮容器 + 一个主点击区按钮 + 独立动作行”。例如 `<article class="project-card">` 内放 `<button class="project-card-main">`（名称/路径/摘要）和 `<div class="project-actions-row">`，删除 `article` 上的 `role/tabIndex/onKeyDown`。`ProjectCard.tsx:131-193` |
| P1 | 拖拽没有键盘/读屏支持 | `.project-grip` 改为真正的 `<button type="button" aria-label="拖动排序">`，或给卡片加 `Alt+ArrowUp/Down`：交换数组顺序、写 localStorage、`aria-live="polite"` 播报“项目 X 已移到第 N 位”。`ProjectCard.tsx:157-159`、`Overview.tsx:460-471` |
| P1 | 静态数据段假 hover | `.overview-main .stat-seg:hover` 只保留给 `.stat-seg-btn`；静态段不加抬升/描边，或仅保留 `:focus-within`。`styles-overview.css:26-36` |
| P1 | 删除过于轻率 | 项目有账本记录时用 `dialog.confirm`；无记录时保留 4 秒撤回条。把“删除”从卡片主操作行移到 `⋯` 菜单（`ProjectCard.tsx:179-192`）。 |
| P1 | 焦点不可见 | 给 `.quick-card`、`.card-action` 加统一焦点环（见 §13.1），并补 `:active { transform: scale(.99) }`。 |
| P2 | 拖拽动效偏长 | FLIP 190ms、ghost 170ms（`Overview.tsx:169、318`）与全局 140ms 不一致；建议统一 160–180ms 或集中成 token。 |
| P2 | 最近活动空态孤立 | 复用 `.empty.compact`（建议新增），文案“暂无活动记录”，保留 14px 图标与一句说明。`Timeline.tsx:25-27` |
| P2 | 刷新无页面级反馈 | 刷新时给 `.project-grid` / `.stat-strip` 加 `aria-busy` 与轻微 `opacity:.7`，不要只转顶栏图标。 |

---

## 2. 项目

### 2.1 现状

- **结构**：所有项目在当前页内联展开（`Projects.tsx:803-1110`），与规格 3.2“列表 + 详情”相反；一屏内重复出现多个完整头部，滚动距离长，键盘 Tab 需要穿过所有项目的所有按钮。
- **hover**：`.project-detail` 是静态容器，无 hover；`.btn.ghost.sm` 在 40×46 的动作格里 hover 会得到 `.btn` 的 `scale(1.02)`（`styles.css:674-677`），密集排列时视觉抖动。
- **focus**：动作行 9 个按钮无自定义焦点；项目路径是 `<span onClick>`（`Projects.tsx:820-826`），不可聚焦、不可键盘打开。
- **active**：动作按钮只有 `.btn:active` 的统一缩放；没有“安装中 / 扫描中 / 推送中”的进度状态样式，只有文字变化（`Projects.tsx:1000-1023`）。
- **拖拽**：无。
- **空态**：`.empty` + 两个 CTA（`Projects.tsx:783-801`），合格。
- **loading**：注入、改名、扫描、推送均只改按钮文字；`BriefModal` 用 `textarea value={loading ? "读取中…" : text}`（`Projects.tsx:127-129`），把加载态塞进表单值，既可能被误当正文，也无法显示骨架。
- **错误态**：全部走 toast；`BriefModal` 读取失败只弹 toast，弹窗仍显示空文本。
- **键盘**：路径 span 不可达；`AgentSelect`（`Projects.tsx:371-454`）是 `SelectMenu` 的重复实现，只有鼠标点击，没有方向键/Enter/ARIA；注入弹窗的可选项是 `<label>` + checkbox，键盘可用但焦点环只在原生 checkbox 上。
- **信息完整性**：注入记录 `slice(0, 10)`（`Projects.tsx:1044`），超出部分没有任何“还有 N 个”的提示。
- **危险操作**：删除项目走撤回条（`Projects.tsx:681-684`），卸载守卫、移除契约有确认，规则不一致。
- **窄窗**：`.detail-actions` 是 `display:flex; flex-direction:row` 且不换行（`styles.css:2457-2464`），9 个 40px 按钮 + 项目名在 980–1100px 窗口下会挤压/裁切，与交接文档记录的“右侧偶发裁切”一致。

### 2.2 建议

| 优先级 | 问题 | 改法 |
|---|---|---|
| P1 | 内联展开导致长页与焦点噪音 | 改为“项目列表（摘要卡/行）+ 点击进入 `ProjectDetail`”。当前 `ProjectDetail` 已存在，可先把 `Projects.tsx:803` 的 map 替换为列表，点击名称或整行进入；动作收进行尾 `⋯`。这是结构改动，但不涉及后端。 |
| P1 | 路径不可键盘访问 | 把 `Projects.tsx:820-826` 和 `ProjectDetail.tsx:47-54` 的 `<span className="project-head-path" onClick>` 改为 `<button type="button" className="project-head-path">`，保留 `title`，补焦点环。 |
| P1 | 动作行溢出 | `.detail-actions { flex-wrap: wrap; justify-content: flex-end; }`；或 <1180px 时把“改名 / 对话 / 扫描 / 删除”收进 `.more-menu`。`styles.css:2457-2485` |
| P1 | 删除确认不一致 | 与 §13.8 的危险操作分级统一：有记录的项目删除必须 `dialog.confirm`；无记录才用撤回条。 |
| P1 | `AgentSelect` 重复且不可键盘操作 | 删除 `Projects.tsx:371-454`，统一使用 `SelectMenu`（`width={190}`），并完成 §6 的键盘/ARIA 改造。 |
| P2 | 注入记录被静默截断 | `p.injected.slice(0,10)` 后增加“查看全部 N 个”按钮，展开剩余行。`Projects.tsx:1042-1077` |
| P2 | 加载态塞进 textarea | `BriefModal` 改为 textarea 上方覆盖 `.skeleton`，读取完成前禁用保存；不要修改 `value`。`Projects.tsx:123-130` |
| P2 | 升级文案与版本不一致 | 对话框写“升级到 v3”（`Projects.tsx:558`），成功 toast 写“升级到 v2”（`Projects.tsx:574`）；统一为 v3。 |
| P2 | 扫描结果无收起 | `scan-result` 一旦出现会一直占位（`Projects.tsx:1079-1107`），加“关闭结果”图标。 |

---

## 3. 项目二级页

### 3.1 现状

- **结构**：`ProjectDetail.tsx` 只有“返回项目”+ 项目头 + 内嵌 `Progress`（`ProjectDetail.tsx:34-120`），规格里“左侧二级导航 / 目录 / 指令 / 契约 / 守卫”尚未实现；目前是单页纵向堆叠。
- **hover**：“返回项目”是 `.btn.ghost.sm`，hover 会得到背景与缩放；`project-progress-link` 只改透明度（`styles.css:2495-2509`），没有焦点。
- **focus**：返回按钮、路径 span、图表、GitHub 按钮都没有统一焦点环。图表只有 1px 蓝色 `box-shadow`（`styles.css:1671-1673`）。
- **active**：图表可拖拽平移（`Progress.tsx:270-293`），但只有 `cursor: grabbing`，没有“正在拖动”的视觉状态。
- **拖拽**：图表支持拖拽平移和滚轮缩放；`onWheel` 无条件 `preventDefault`（`Progress.tsx:232-243`），鼠标停在图表上时页面无法滚动，这是明显的滚动劫持。
- **空态**：图表空态是 `.chart-empty` 虚线框（`styles.css:1741-1750`）；版本节点空态是 `.panel-body.muted.small` 纯文本（`Progress.tsx:547-554`）；GitHub 未同步也是纯文本面板（`Progress.tsx:683-690`）。三者样式不统一。
- **loading**：版本节点按钮文字“读取中…”，GitHub 按钮“同步中…” + 转圈；图表本身没有 loading。
- **错误态**：GitHub 同步失败只 toast；没有“重试”按钮。
- **视觉冲突**：图表仍使用旧蓝色 `#6ea8fe`、橙色 `#f0b25a` 和渐变填充（`Progress.tsx:481-525`），卡片背景也是蓝灰渐变（`styles.css:1644-1649`），与“中性深色、无蓝紫”直接冲突。
- **键盘**：图表 `tabIndex=0` 且支持 `←/→/+/-/0/Home/End`（`Progress.tsx:245-268`），这一点是好的；但操作提示只有 9.5px（`styles.css:1675-1681`），且滚轮行为无法用键盘发现。

### 3.2 建议

| 优先级 | 问题 | 改法 |
|---|---|---|
| P1 | 图表蓝色/渐变违反方向 | `Progress.tsx:481-525` 改为单一中性色：`stroke="var(--text-2)"`、`fill="rgba(237,237,237,.07)"`、`dot.fill="var(--bg)"`；网格 `var(--border)`，轴文字 `var(--text-3)`。移除 `<linearGradient>`，或改成同色透明渐变。 |
| P1 | 滚轮劫持页面滚动 | `Progress.tsx:232-243` 仅在 `event.ctrlKey || event.metaKey || event.shiftKey` 时缩放/平移并 `preventDefault`；普通滚轮放行。把提示改成 11.5px 并写明“Ctrl+滚轮缩放”。 |
| P1 | 二级页没有入口层级 | 在 `ProjectDetail.tsx` 头部下方加一条横向二级导航占位（`概览 / 进度`），当前只有“进度”时也给出层级感；返回按钮保持左上。后续接入目录/契约时直接扩展。 |
| P1 | 返回路径不可键盘访问 | 同 §2：路径 span 改 button；`ProjectDetail.tsx:47-54`。 |
| P2 | 空态不统一 | 用 `.empty.compact` 替换 `.chart-empty` 与版本/GitHub 的纯文本空态；每个空态给一个明确下一步（“去 Git 提交”“配置 GitHub”）。 |
| P2 | 拖拽缺少状态 | 图表 `.chart-interactive` 增加 `data-dragging` 与 `cursor: grabbing`、`background: rgba(255,255,255,.02)`；松开后 140ms 淡出。 |
| P2 | GitHub 错误不可重试 | 同步失败时在面板内显示 `.error-state`（文案 + “重试”按钮），不要只靠 toast。 |

---

## 4. 待办

### 4.1 现状

- **hover**：`.todo-tab:hover` 改背景/边框（`styles.css:3306-3310`）；`.todo-row` 只在 `.todo-panel` 内有 hover（`styles.css:3350-3352`）；行内按钮全部使用 `.btn` 的 hover 缩放，8–10 个按钮并排时视觉噪音大。
- **focus**：标签页 `role="tab"`（`Todos.tsx:250-269`）但没有 `tabpanel`、没有 roving tabindex、没有方向键切换；行内按钮、复选框按钮都依赖默认焦点环。
- **active**：状态切换立即发生，没有按压态或撤销；`busy` 只禁用当前行（`Todos.tsx:309-312`），其他行仍可操作。
- **拖拽**：**完全没有**。规格 3.3 的“正在进行 / 未进行 / 已完成 + 拖拽回退或完成”尚未实现，当前是标签筛选 + 单列表（`Todos.tsx:250-484`）。
- **空态**：全量为空时是完整 `.empty` + “新建待办”（`Todos.tsx:293-303`）；筛选为空时只有一行 `.muted.small`（`Todos.tsx:477-481`），没有“清除筛选”动作。
- **loading**：没有骨架；创建/更新只靠按钮禁用。
- **错误态**：全部 toast；行内没有失败原因，只有状态徽标“执行失败”。
- **键盘**：复选框是 `<button>`，Enter/Space 可用；行内编辑支持 Enter 保存、Esc 取消（`Todos.tsx:342-345`），但没有 IME composition 判断，中文输入法回车选词会误保存。
- **信息层级**：每行最多 9 个操作（执行、终端、停止、AI 拆解、任务人设、完成、重开、编辑、删除，`Todos.tsx:388-474`），不符合“行级操作放行内或更多、低频危险收进更多”（规格 2.3）。

### 4.2 建议

| 优先级 | 问题 | 改法 |
|---|---|---|
| P1 | 三区拖拽未实现 | 把 `todo-panel` 改为三块：`.todo-zone[data-status="doing|open|done"]`，每块 `panel` + 计数 + 空态。拖拽用 Pointer Events：`pointerdown` 记录 todo，移动 >5px 激活 `.todo-card.dragging`，`elementFromPoint` 找 `.todo-zone` 并加 `.drop-target`，松手调用现有 `setStatus`。键盘替代：行尾“移动到…”菜单。 |
| P1 | 行操作过多 | 主操作只留“执行”（进行中为“完成”）；“终端 / 停止 / AI 拆解 / 任务人设 / 编辑 / 删除 / 重开”收进 `⋯` 菜单。执行中可把“终端 / 停止”提升为行内两个图标按钮。`Todos.tsx:388-474` |
| P1 | Tab 键盘语义不完整 | 给 `role="tab"` 加 `tabIndex={active?0:-1}`、方向键/Home/End 切换、`aria-controls`，列表容器加 `role="tabpanel"`。`Todos.tsx:250-269` |
| P1 | IME 回车误保存 | 在 `onKeyDown` 开头加 `if (e.nativeEvent.isComposing || e.keyCode === 229) return;`。`Todos.tsx:342-345` |
| P1 | 状态切换不可撤销 | 待办拖到另一区后，保留 4 秒 `.undo-toast`（“已移到已完成 · 撤回”）；直接点复选框也一样。 |
| P2 | 筛选空态没有出口 | 在 `list.length === 0` 时显示“当前筛选下没有待办”+“查看全部”按钮，点击 `setFilter("all")`。`Todos.tsx:477-481` |
| P2 | 行内按钮缩放抖动 | 密集行内不使用 `.btn` 的 `scale(1.02)`；给 `.todo-actions .btn` 覆盖为只变背景/边框，或给行内按钮加 `.btn.row-action`。 |

---

## 5. 用量与耗时

### 5.1 现状

- **hover**：柱状图每根 3px 的 `.bar` 只有 `opacity .45 → 1`（`styles.css:1947-1963`），信息完全依赖原生 `title`（`Usage.tsx:67`），有 1 秒左右延迟；`.usage-path` hover 只把颜色从 `text-3` 提到 `text-2`（`styles.css:1891-1893`）。
- **focus**：`.usage-path` 是 `<button>`，但没有焦点样式；柱状图容器不可聚焦，无法用键盘查看某一天。
- **active**：`.usage-bars:active { cursor: grabbing }`（`styles.css:1939-1941`），没有拖动反馈。
- **拖拽**：支持按住拖动横向查看更早数据（`Usage.tsx:30-48`），但只有 `title` 提示，没有可视提示；当 `scrollWidth <= clientWidth` 时直接不响应，用户不知道为什么拖不动。
- **空态**：项目为空时 `.empty` 合格；某项目没有序列时显示 `usage-bars-empty` 的虚线基线（`Usage.tsx:24-26`、`styles.css:1965-1972`），但没有文字说明“本地会话没有时间戳”。
- **loading**：无骨架；数据来自 `snapshot.usage ?? []`（`Usage.tsx:81`），刷新时旧数据静默保留。
- **错误态**：`snapshot.usage` 缺失时直接当空数组处理，没有错误提示。
- **键盘**：图表、柱子均不可聚焦；没有数据表/列表替代。

### 5.2 建议

| 优先级 | 问题 | 改法 |
|---|---|---|
| P1 | 柱子不可键盘访问 | 给 `.usage-bars` 加 `tabIndex=0`、`role="img"` + `aria-label`（日期范围、总 Token、调用数），并支持 `←/→` 在 30 天内移动焦点；或额外提供“按天列表”折叠表。`Usage.tsx:50-70` |
| P1 | 悬浮提示延迟 | 用 `onPointerEnter` 记录 `{date,tokens,calls}`，渲染 `.tooltip-card`（复用 `styles.css:1752`），跟随柱子定位；不要只依赖 `title`。 |
| P1 | 无数据解释不足 | `UsageBars` 为空时在基线上方加 11.5px 文案“本地会话无时间戳，暂无按天序列”；不要只画一条虚线。 |
| P2 | 拖动无提示 | 图表右上角加 11.5px 提示“按住拖动查看更早”；可拖动时 `cursor: grab`，不可拖动时 `cursor: default`。 |
| P2 | 路径按钮弱 | `.usage-path` 改成下划线/图标提示的可点击样式，补焦点环；`Usage.tsx:186-193`。 |

---

## 6. 审批

### 6.1 现状

- **hover / focus**：4 张阈值卡是静态 `.threshold-card`（`styles.css:2003-2008`），无 hover 是正确的；`SelectMenu` 触发器、扫描按钮、审批动作按钮都没有自定义焦点。
- **active**：`busy` 时按钮显示“执行中…”，但 `busyId` 只禁用当前建议；其他建议仍可操作（`Approvals.tsx:299`）。
- **拖拽**：无。
- **空态**：待审批为空时 `.empty` + “闸门清空”（`Approvals.tsx:285-294`），合格；安全事件为空是 `.panel-body` 纯文本（`Approvals.tsx:479-481`）。
- **loading**：扫描、AI 建议、拆分发送只改按钮文案；没有 diff 摘要骨架。
- **错误态**：只 toast；扫描失败时报告区仍停留在上一次结果。
- **键盘**：`<details>` 说明可键盘展开；`revise` 展开后焦点仍停在“交给 Agent 拆分”按钮（`Approvals.tsx:391-395`），没有进入 textarea。
- **危险操作**：**批准并受控提交** 立即执行（`Approvals.tsx:380-387`），没有确认；**拒绝** 立即执行（`Approvals.tsx:406-408`），没有确认且无法撤销。两者都会改变建议状态，批准还会产生真实 commit。
- **表单语义**：commit message 输入框只有 `placeholder`，没有 `<label>` 或 `aria-label`（`Approvals.tsx:314-322`）；空值也可点批准。
- **历史**：`history` 硬编码 `.slice(0, 8)`（`Approvals.tsx:52`），没有“查看全部”或筛选。

### 6.2 建议

| 优先级 | 问题 | 改法 |
|---|---|---|
| P0 | 批准/拒绝不可逆且无确认 | 批准前弹 `dialog.confirm`：标题“批准并受控提交”，正文列项目、行数/文件数、commit message 首行，确认按钮用 `.btn.primary`（不要绿色语义压倒危险感）。拒绝也确认，或在列表提供 4 秒撤回。`Approvals.tsx:380-408` |
| P1 | commit message 无标签 | `<label htmlFor="commit-message">提交信息</label>` + `id`；空值时禁用批准；输入框下方显示字符数/校验。 |
| P1 | 拆分 textarea 抢焦点 | `reviseId === p.id` 时 `autoFocus` 或 `ref.focus()`；Esc 关闭并回到触发按钮。`Approvals.tsx:411-435` |
| P1 | 已处理仅 8 条 | 默认折叠“已处理”，提供“查看全部”与按项目/状态筛选；不要静默截断。`Approvals.tsx:52、442-471` |
| P2 | 扫描结果无时间/重试 | 报告区保留 `scannedAt`（已有）并提供“重新扫描”按钮；失败时在报告区显示错误，不只 toast。 |
| P2 | 动作层级 | “批准”为主按钮，“拒绝”为危险文字按钮，“AI 建议 / 交给 Agent 拆分”收进次要区或 `⋯`，避免四个同权重按钮横排。`Approvals.tsx:374-409` |

---

## 7. 人设池

### 7.1 现状

- **hover**：`.agent-float:hover` 有蓝色外发光 `rgba(110,168,254,.16)`（`styles.css:5748-5752`）；`.pool-card:hover` 中性（`styles.css:5814-5817`）；`.pool-tools` 只有 hover 才 `opacity: 1`（`styles.css:5854-5863`）。
- **focus**：`FloatAgent` 是 `<button>`，可聚焦，但 `onPointerDown` 直接 `preventDefault` 并开始拖拽（`Personas.tsx:126-137、304-306`），键盘 Enter 没有任何行为；池卡是 `<div onClick>`（`Personas.tsx:555-560`），不可聚焦。
- **active**：`.pool-card.active` 用蓝色边 `rgba(110,168,254,.5)`（`styles.css:5819-5822`）；`.drop-target` 用紫色（`styles.css:5824-5828`），与“中性深色”冲突。
- **拖拽**：实现是 Pointer Events + 全局 ghost（`Personas.tsx:304-337`），拖动时原元素 `.dragging` 透明度 0.35，落点用 `data-agent-drop`，逻辑可用；但没有键盘替代、没有 `aria-live` 播报、没有自动滚动。
- **空态**：没有池时只显示一个虚线加号（`Personas.tsx:627-629`），没有“新建人设池”的文字引导；所有 Agent 已分配时 `.float-empty` 有一段说明（`Personas.tsx:534-537`），尚可。
- **loading**：编辑区用 `textarea value={loading ? "读取中…" : content}`（`Personas.tsx:762`），与项目页同样的问题。
- **错误态**：加载池、保存、分配失败全是 toast；池加载失败时页面只剩加号。
- **未保存丢失**：`selectPool` / `pickFile` 直接覆盖 `content`（`Personas.tsx:198-223、274-277`），没有 dirty 拦截；切换池或文件会静默丢弃编辑。
- **视觉**：浮动区背景是蓝/紫径向渐变（`styles.css:5675-5687`），与已确认的中性方向冲突。

### 7.2 建议

| 优先级 | 问题 | 改法 |
|---|---|---|
| P1 | 蓝紫渐变与发光 | `.persona-float-zone` 背景改 `var(--surface)` 或 `rgba(255,255,255,.02)`；`.drop-target` 改 `border-color: var(--text)` + `background: var(--surface-3)`；`.agent-float:hover` 去掉彩色 box-shadow，只留 `background: rgba(255,255,255,.05)`。`styles.css:5675-5692、5748-5752、5819-5828` |
| P1 | 池卡不可键盘访问 | 把 `.pool-card` 改为 `<button type="button">` 或加 `role="button" tabIndex={0}` + Enter/Space；重命名/删除按钮保留在内部并 `stopPropagation`。`Personas.tsx:553-630` |
| P1 | 工具悬停才可见 | `.pool-card:hover .pool-tools, .pool-card:focus-within .pool-tools { opacity: 1 }`；`styles.css:5854-5863` |
| P1 | 拖拽没有键盘替代 | 在池卡里提供“分配 Agent”按钮，打开一个可键盘操作的勾选列表；拖拽成功后用 `aria-live="polite"` 播报“已将 X 分配到 Y”。 |
| P1 | 未保存编辑丢失 | 抽 `useUnsavedGuard(dirty)`：切换文件/池、离开页面前 `dialog.confirm`“有未保存修改，放弃？”。`Personas.tsx:274-277` |
| P2 | 加载态塞进 textarea | 编辑器上方显示 `.skeleton`，读取完成前禁用保存；不要改 `value`。`Personas.tsx:760-765` |
| P2 | 浮动动画干扰 | `.agent-float` 在 hover/focus 时暂停 rAF（组件里加 `paused` ref），并遵守 `prefers-reduced-motion`；拖拽结束前不要恢复。 |
| P2 | 首池空态 | 没有池时，加号方块下方加一行 11.5px“新建人设池”，点击同一 `newPool`。`Personas.tsx:627-629` |

---

## 8. 技能库

### 8.1 现状

- **hover**：`.skill-float` 是按钮，hover 继承 `.agent-float` 的彩色发光（`styles.css:5748-5752`）；`.skill-add:hover` 中性（`styles.css:5992-5995`）；列表项 `.persona-item:hover` 中性。
- **focus**：鱼是持续移动的 `<button>`（`Skills.tsx:100-112`），焦点环会跟着元素移动，很难稳定点击/聚焦；`skill-add` 是 28×28 纯图标，只有 `title`（`Skills.tsx:277-280`），没有 `aria-label`。
- **active**：`.skill-float.selected` 中性（`styles.css:5939-5943`），好；`.skill-pick.active` 仍是蓝色（`styles.css:6077-6081`）。
- **拖拽**：无；分配通过 chip 点击（`Skills.tsx:362-377`）。
- **空态**：技能为空时 `.float-empty` 说明文字（`Skills.tsx:250-253`）；编辑器为空时“选择一条鱼，或新建技能”（`Skills.tsx:397-399`），没有直接“新建”按钮。
- **loading**：`load()` 没有 loading 状态；保存只改按钮文字“保存中…”。
- **错误态**：`load()` 失败只 toast，列表变空。
- **未保存丢失**：点击另一条鱼或左侧列表项会直接 `setDraft({...skill})`（`Skills.tsx:262-266、286-293`），没有 dirty 拦截。

### 8.2 建议

| 优先级 | 问题 | 改法 |
|---|---|---|
| P1 | 鱼持续移动，点击困难 | hover / focus 时暂停该鱼的 rAF；`prefers-reduced-motion: reduce` 时改为静态网格（`position: static` 或用 CSS grid），保留选中态。`Skills.tsx:20-112` |
| P1 | 未保存编辑丢失 | 与 §7 共用 `useUnsavedGuard`；切换鱼/列表项前确认。`Skills.tsx:262-293` |
| P1 | 加号无无障碍名称 | `<button className="skill-add" aria-label="新建技能" title="新建技能">`；命中区至少 32×32。`Skills.tsx:277-280` |
| P2 | 空编辑器无出口 | “选择一条鱼”旁加 `.btn.primary.sm`“新建技能”，直接调用 `create`。`Skills.tsx:397-399` |
| P2 | 分配 chip 蓝色 | `.skill-pick.active` 改 `border-color: var(--border-strong); background: var(--surface-3); color: var(--text)`。`styles.css:6077-6081` |
| P2 | 加载无骨架 | 列表区首次加载显示 3 行 `.skeleton`；失败显示 `.error-state` + 重试。 |

---

## 9. Agent 检测

### 9.1 现状

- **hover**：`.rail-agent:hover` 中性（`styles.css:4213-4216`）；`.session-row:hover` 只改背景（`styles.css:4105-4107`）；`.agents-notes-toggle:hover` 中性。
- **focus**：左栏 Agent 按钮可聚焦但无自定义焦点环；会话行本身不可点击，只有右侧按钮可聚焦；搜索框没有 label，只有 placeholder（`Agents.tsx:292-299`）。
- **active**：`.rail-agent.active` 用 `surface-3` + 内描边（`styles.css:4218-4222`），中性且清晰，可作为其他页的选中态范本。
- **拖拽**：无。
- **空态**：加载中复用了 `.empty` + 旋转图标（`Agents.tsx:445-452`），视觉上和“没有会话”完全一样；真正的空态有按场景区分的文案（`Agents.tsx:453-470`），质量较好。
- **loading**：只有 `loading` 分支；重新扫描时按钮转圈，左栏不显示骨架。
- **错误态**：`load()` 的 catch 只 `notify("error")`（`Agents.tsx:61-70`），`sessions` 保持 `[]`，`loading=false` 后直接显示“还没有可读取的会话”。**错误被伪装成空态**。
- **键盘**：地区筛选使用 `SelectMenu`，见 §6；`agents-notes-toggle` 有 `aria-expanded`，合格；搜索没有清空按钮和 Esc 清空。
- **窄窗**：<1080px 左右栏上下堆叠，左栏限高 260px（交接文档），但 `agents-rail` 的 `max-height: calc(100vh - 150px)`（`styles.css:4162`）在堆叠后可能仍过高，需要实际验证。

### 9.2 建议

| 优先级 | 问题 | 改法 |
|---|---|---|
| P1 | 错误伪装成空态 | `Agents.tsx` 增加 `loadError` 状态；catch 里 `setLoadError(errText(e))`，渲染 `.error-state`（说明 + “重试”调用 `load`），只有在 `!loading && !loadError && list.length===0` 时才显示空态。 |
| P1 | 加载态与空态同形 | 用 3–5 行 `.session-skeleton`（头像圆 + 两行条）替代 `.empty` 旋转图标；`aria-busy="true"`。`Agents.tsx:445-452` |
| P1 | 搜索框无标签、无清空 | 加 `aria-label="搜索会话"`；有值时显示 `X` 清空按钮；Esc 清空并保持焦点。`Agents.tsx:292-299` |
| P2 | 左栏密度 | `rail-agent-copy span` 10px、`em` 10px（`styles.css:4248-4262`），低于 11.5px 下限；提到 11.5px，必要时减少副标题内容。 |
| P2 | 会话行不可整行打开 | 如果后续有会话详情，把标题做成按钮；当前没有详情，保持现状并在行尾提供“打开目录 / 待办 / 登记”，不要给整行加 cursor。 |
| P2 | 扫描完成无差异提示 | 重新扫描后 toast 只报“已重新扫描”；可对比前后会话数，提示“新增 2 个会话 / 减少 1 个”。 |

---

## 10. AI 助手

### 10.1 现状

- **hover**：`.assistant-new-chat`、`.assistant-conv-item`、`.assistant-suggestion`、`.assistant-open-card` 都是中性背景变化（`styles.css:6556-6559、6592-6600、6800-6804、7119-7123`），方向正确；`.assistant-send:hover` 已改为 `scale(1.06)`，`:active` 为 `scale(0.97)`（`styles.css:6995-7001`），与主按钮方向一致。
- **focus**：输入区 `.assistant-composer-card:focus-within` 只是边框变 `#565656`（`styles.css:6884-6886`），没有焦点环；`assistant-conv-item` 是 `<div onClick>`（`Assistant.tsx:395-421`），不可键盘选择；`assistant-msg-actions` 和对话删除按钮都只有 hover 才显示。
- **active**：模式切换 `.assistant-mode-seg button.active` 中性（`styles.css:6958-6961`）；上下文标签页 `.assistant-context-tabs button.active` 中性（`styles.css:7072-7075`）。
- **拖拽**：待办可拖入聊天区（`Assistant.tsx:443-470、764-777`），有 `todo-drop-active` 橙色虚线提示（`styles.css:6327-6331`）；这是全应用最完整的拖拽落点反馈，可复用。
- **空态**：`.assistant-hero` + 4 张建议卡（`Assistant.tsx:503-530`），质量好；左栏无对话时 `.assistant-rail-empty` 纯文本；右栏各 section 有空态文案。
- **loading**：发送中在消息流底部显示三点动画 + “正在思考并调用工具…”（`Assistant.tsx:603-617`），同时禁用 textarea（`Assistant.tsx:653`），用户无法继续输入；顶部“已连接”状态不变。
- **错误态**：请求失败作为一条 `error` 消息进消息流（`assistant-store.tsx:199-212`），可回看，这一点好；模型保存失败用 `assistant-test-note`（`Assistant.tsx:995`），可持久显示。
- **键盘**：Enter 发送、Shift+Enter 换行（`Assistant.tsx:645-650`），但**没有 IME composition 判断**，中文输入法回车选词会直接发送。上下文收起后 `inert` 正确（`Assistant.tsx:706`），焦点不会进入隐藏面板。
- **窄窗**：<1080px 时右栏 `display: none`（`styles.css:7344-7347`），但 composer 里的模型按钮仍然存在并执行“打开右栏模型页”（`Assistant.tsx:673-682`），点击后没有任何可见变化，是**死控件**。
- **滚动**：每次消息更新都 `scrollTo({ behavior: "smooth" })` 到底部（`Assistant.tsx:181-186`），用户向上阅读历史时会被强行拉回。

### 10.2 建议

| 优先级 | 问题 | 改法 |
|---|---|---|
| P0 | 删除/清空对话无确认 | `deleteConversation` 前 `dialog.confirm`（列出对话标题与消息数）；`clear` 前也确认。`Assistant.tsx:410-419、437-439`；`assistant-store.tsx:264-282` |
| P1 | 中文输入法回车误发送 | `if (e.nativeEvent.isComposing || e.keyCode === 229) return;` 放在 Enter 判断最前。`Assistant.tsx:645-650` |
| P1 | 对话项不可键盘选择 | `.assistant-conv-item` 改为 `<button>`，或 `role="button" tabIndex={0}` + Enter/Space；删除按钮加 `aria-label`，并在 `:focus-within` 时显示。`Assistant.tsx:395-421`；`styles.css:6623-6629` |
| P1 | 消息操作 hover-only | `.assistant-msg:focus-within .assistant-msg-actions { opacity: 1 }`；或始终显示低透明度，hover/focus 提到 1。`styles.css:6850-6860` |
| P1 | 执行模式无二次确认 | 从“只读/管理”切到“执行”时弹确认，列出“可运行命令、读写文件、联网、启动 Agent”；确认按钮用 `.btn.primary`。`Assistant.tsx:656-671` |
| P1 | 窄窗模型按钮失效 | <1080px 时模型按钮改为 `onOpenSettings()`，或打开一个包含模型表单的 Modal；不要指向 `display:none` 的面板。`Assistant.tsx:673-682` |
| P1 | 发送中不能输入 | 发送时不禁用 textarea，只禁用发送按钮；或提供“停止生成”。`Assistant.tsx:640-654` |
| P2 | 自动滚动打断阅读 | 仅当用户已在底部 80px 内才自动滚到底；否则显示“回到底部”浮按钮。`Assistant.tsx:181-186` |
| P2 | 左栏搜索无 Esc | `convSearchOpen` 时 Esc 关闭并清空；搜索输入框已有 focus，补 `aria-label`。`Assistant.tsx:370-385` |

---

## 11. 设置（已卡片化）

### 11.1 现状

- **结构**：已实现规格 3.8 的 8 组卡片入口：审批与自动化、模型与 AI 助理、记账契约、GitHub 与同步、安全与权限、数据/备份/存储、通用与外观、关于与更新（`Settings.tsx:674-795、1861-1877`）；点击进入组内二级页，`返回设置` 回首页并滚到顶部（`Settings.tsx:631-640、796-803`）。
- **hover / focus**：`.settings-entry` 有 hover 背景/边框、`:active` 背景、`:focus-visible` 外环（`styles-settings.css:33-45`）；`.settings-back` 也有焦点环（`styles-settings.css:136-139`）。但焦点环颜色是 `--text-3`（`styles-settings.css:42-44`），对比偏弱。
- **active**：入口卡有 `.settings-entry:active`（`styles-settings.css:38-40`）；组内按钮仍沿用 `.btn`。
- **拖拽**：无。
- **空态**：没有项目/没有 Git 项目时用一行 `.muted.small`（例如 `Settings.tsx:866-868`），没有统一空态。
- **loading**：应用信息、GitHub、ACL、助手、网关各自“读取中…”，没有骨架；徽标里的“读取中…”会一直占位。
- **错误态**：全部 toast；GitHub 测试失败、API Key 测试失败都没有就近错误区域（`Settings.tsx:470-486、543-560`）。`draft` 的未保存状态没有任何标记。
- **未保存丢失（仍然存在）**：`useEffect(() => setDraft(snapshot.config), [snapshot.config])`（`Settings.tsx:269-271`）会在后台 `ledger-changed` 刷新时把用户正在编辑的 draft 重置；切换组卡片/返回首页也不会保护 draft。这是很实际的编辑风险。
- **组间导航的键盘焦点**：`openGroup` 只 `setActive` + 滚到顶部（`Settings.tsx:631-640`），没有把焦点移到二级页标题或“返回设置”；`closeGroup` 也没有把焦点还给来源卡片。键盘用户会停留在已被卸载的节点上（焦点回落到 `body`）。
- **危险操作**：旧备份清理、开发缓存清理现在都有 `dialog.confirm` + `danger`（`Settings.tsx:309-357`），已修正，保留。
- **控件不一致**：多数开关用 `.check`，网关仍用 `.switch`（`Settings.tsx:1076-1084`），但 `styles.css` 中**没有 `.switch` 规则**，实际渲染为普通 checkbox + 文本。
- **键盘**：`HelpTip` 有 `role="button"` 和 Enter/Space（`Settings.tsx:93-110`），但没有 Esc 关闭；API Key 输入支持 Enter 保存（`Settings.tsx:1014-1016`），没有 IME 判断。
- **窄窗**：API Key 一行 `input + 保存并启用 + 测试连接 + 清除` 不换行（`Settings.tsx:1006-1034`），在 980px 窗口下会溢出。
- **组内 primary**：模型与 AI 助理组同时有“保存并启用”和“保存并重启网关”（`Settings.tsx:1020、1131`），严格说仍是一个页面两个主按钮；建议按面板降级其中一个。

### 11.2 建议

| 优先级 | 问题 | 改法 |
|---|---|---|
| P1 | 未保存 draft 被后台刷新重置 | `setDraft(snapshot.config)` 仅在 `!dirty` 时执行；`dirty = JSON.stringify(draft) !== JSON.stringify(snapshot.config)`。组内底部加 sticky 保存条：“有未保存修改 · 保存 / 放弃”。`Settings.tsx:269-271` |
| P1 | 打开/返回组不转移焦点 | `openGroup` 后 `requestAnimationFrame(() => detailHeadingRef.current?.focus())`，标题加 `tabIndex={-1}`；`closeGroup` 记录触发卡片 `id`，返回后 `document.getElementById(...)?.focus()`。`Settings.tsx:631-640` |
| P1 | 一级入口焦点环对比弱 | `styles-settings.css:42` 的 `outline` 改为 `2px solid var(--text)`，`offset: 2px`；返回按钮同样。 |
| P1 | `.switch` 未定义 | 要么在 `styles.css` 新增完整 switch 样式（轨道 32×18、滑块 14、选中 `--text`），要么统一改用 `.check`；不要保留两种控件。`Settings.tsx:1076-1084` |
| P1 | HelpTip 不可 Esc 关闭 | `useEffect` 里加 `keydown Escape → setPos(null)`；浮层加 `role="tooltip"`，触发器加 `aria-describedby`。`Settings.tsx:46-127` |
| P2 | 组内两个 primary | 每个二级页只保留一个 primary；网关保存降为 `.btn`，或用统一底部保存条。 |
| P2 | API Key 行溢出 | 外层 `.row { flex-wrap: wrap }`，输入框 `min-width: 220px; flex: 1 1 260px`。`Settings.tsx:1006-1034` |
| P2 | IME 回车 | `saveKey` 的 Enter 判断加 composition guard。`Settings.tsx:1014-1016` |
| P2 | 错误就近 | GitHub/API Key 测试失败时在按钮下方显示 `.field-error`，toast 只做辅助。 |
| P2 | 空态 | 没有 Git 项目、没有备份时用 `.empty.compact`，给“去项目页安装守卫 / 暂无备份”的明确说明。 |

---

## 12. 侧边栏 / 顶栏

### 12.1 现状

- **hover**：`.nav-item:hover` 中性（`styles.css:248-251`），`.nav-sub-item:hover` 用 `rgba(255,255,255,.04)`（`styles.css:360-363`），二者亮度略有差异；`.assistant-dock:hover` 中性。
- **focus**：所有导航按钮、AI 助手悬浮入口、底部“数据目录 / 清理”都无自定义焦点；侧栏 `overflow-y: auto` 可能裁掉默认焦点环。
- **active**：一级导航有 2px 竖向指示线（`styles.css:253-280`），符合已确认方向；二级导航也有指示线，但颜色是 `rgba(255,255,255,.55)`（`styles.css:365-381`），与一级的 `var(--accent)`（`#e6e6e6`）不完全一致；两者都带 0.3s `nav-line-grow`。
- **键盘**：“记忆与技能”父项有 `aria-expanded`（`Sidebar.tsx:128-136`），但没有 `aria-controls`；当前页没有 `aria-current="page"`；按钮本身可 Tab/Enter，合格。
- **空态 / loading / 错误态**：侧栏没有独立状态；数据目录按钮直接 `api.openPath`，没有 catch（`Sidebar.tsx:179-183`），失败时无任何反馈。
- **顶栏**：刷新按钮只有 `title="刷新快照"`（`TopBar.tsx:26-28`），没有 `aria-label`，刷新过程中不禁用，可重复触发；速记按钮在没有项目时禁用（`TopBar.tsx:29-31`），但没有说明原因。
- **快捷键**：`Ctrl/Cmd+K` 打开的是 `QuickCapture`（`App.tsx:132-141、374-381`），而规格 4.3 把它定义为“命令面板”；界面上没有任何快捷键提示，行为与用户预期不一致。
- **视觉**：`.sidebar-dock` 的背景渐变仍是旧蓝黑色 `rgba(10,12,16,…)`（`styles.css:148-157`），与 `--bg-sidebar: #151515` 有色差，底部会出现一条色带。

### 12.2 建议

| 优先级 | 问题 | 改法 |
|---|---|---|
| P1 | 导航无焦点环 | 全局焦点规则覆盖 `.nav-item`、`.nav-sub-item`、`.assistant-dock`、`.mini-btn`；焦点环内侧偏移 `outline-offset: -2px`，避免被侧栏裁切。 |
| P1 | 当前页语义 | 给当前 `.nav-item` / `.nav-sub-item` 加 `aria-current="page"`；父项加 `aria-controls="memory-sub"`，子容器加对应 `id`。`Sidebar.tsx:86-152` |
| P1 | 刷新可重复触发 | 刷新时 `disabled={refreshing}`，按钮加 `aria-label="刷新快照"` 与 `aria-busy`。`TopBar.tsx:26-28` |
| P2 | Ctrl+K 行为与规格不符 | 二选一：实现真正的命令面板；或把速记快捷键改成 `Ctrl+N`（规格 5 的建议），并在速记弹窗 footer 显示“Ctrl+Enter 写入 / Esc 关闭”。`App.tsx:132-141` |
| P2 | 数据目录失败静默 | 抽一个带 catch 的 `openDataDir`，失败 `notify("error", errText(e))`。`Sidebar.tsx:179-183` |
| P2 | 二级指示线颜色不一 | 统一为 `var(--accent)`，宽度 2px；一级和二级使用同一个 transition（140ms）。`styles.css:253-280、365-381` |
| P2 | 底部色带 | `.sidebar-dock` 背景改用 `linear-gradient(180deg, transparent, var(--bg-sidebar) 22px)`。`styles.css:156` |

---

## 13. 跨页面一致性规则

### 13.1 按钮

**现状问题**

- 主按钮 hover 被基础 hover 覆盖变暗（`styles.css:674-700`），已列 P0。
- `.btn` 统一 `scale(1.02)`，但 `.mini-btn`（`styles.css:441-460`）、`.card-action`（`styles.css:1185-1203`）、`.icon-btn`（`styles.css:2703-2716`）、`.quick-card` 没有一致的按压反馈。
- `.btn.ghost:hover` 会得到 `--surface-3` 实底（继承 `.btn:hover`），ghost 不再“ghost”。
- 一个页面多个 primary：设置“模型与 AI 助理”组 2 个（`Settings.tsx:1020、1131`），人设池 2 个（`Personas.tsx:508-513`），项目页 2 个（`Projects.tsx:761-766`）。
- `.btn.primary.danger` 用红色渐变（`styles.css:3779-3789`），违反“不使用渐变”。

**统一规则**

| 类型 | 默认 | hover | active | focus-visible | disabled |
|---|---|---|---|---|---|
| primary | `--accent` 底 + `#111` 字 | `transform: scale(1.04)`，**背景不变** | `scale(0.98)` | 2px 外环 | `opacity:.45` |
| secondary | `--surface-2` + 边框 | `--surface-3` + `--border-strong` + `scale(1.02)` | `scale(0.985)` | 同上 | 同上 |
| ghost | 透明 | `rgba(255,255,255,.05)`，**不缩放** | `scale(0.985)` | 同上 | 同上 |
| ok / warn / danger | 语义 soft 底 + 语义字 | 保持底色，边框/文字加深，`scale(1.02)` | `scale(0.985)` | 同上 | 同上 |

落地：把 `.btn:hover:not(:disabled)` 改成只作用于默认/次级按钮，或给 `.primary` / `.ok` / `.warn` / `.danger` 的 hover 显式写回原背景。`.btn.primary.danger` 去掉渐变，使用 `--danger` 实底 + 白字。

### 13.2 卡片

- **可交互卡**（project-card、quick-card、pool-card、assistant-suggestion、assistant-open-card）：`cursor:pointer`，hover `--border-strong` + `--surface-2`，active `scale(.995)`，focus-visible 2px 环；整卡可点击时内部不要再嵌可点击按钮，必须嵌时用“主点击区 + 动作区”两段结构。
- **静态卡**（threshold-card、usage-card、stat-strip 的静态段、panel）：不加 hover，避免暗示可点击。当前总览的三个静态数据段仍会抬升（`styles-overview.css:26-32`），应只给 `.stat-seg-btn`。
- **选中卡**（rail-agent、pool-card.active、persona-item.active）：`--surface-3` + `--border-strong`，不使用蓝/紫边；左侧指示线只用于侧栏导航，不用于卡片。

### 13.3 下拉 / 选择器

- 全应用统一使用 `SelectMenu`：禁用 `QuickCapture.tsx:74-80` 和 `Assistant.tsx:926-947` 的原生 `<select>`，删除 `Projects.tsx:371-454` 的 `AgentSelect`。
- `SelectMenu` 必须补：`aria-haspopup="listbox"`、`aria-expanded`、菜单 `role="listbox"`、选项 `role="option" aria-selected`；触发器支持 `ArrowDown/ArrowUp/Home/End/Enter/Escape/Tab`；打开时聚焦当前项，关闭时焦点回到触发器；输入首字母跳转可选。
- 菜单滚动条不要“只在滚动时出现”（`styles.css:2606-2611`），静态显示 6px 细条更容易发现。
- 禁用态：`.agent-select-trigger:disabled { opacity:.45; cursor:not-allowed }`，当前无样式。

### 13.4 输入框与表单

- 焦点：`border-color: var(--border-strong)` + `box-shadow: 0 0 0 3px var(--accent-soft)`；移除蓝色 `rgba(110,168,254,…)`（`styles.css:1496-1500`）。设置页已用 `.settings-center` 覆盖为中性（`styles-settings.css:195-201`），但全应用其余输入框仍是蓝色。
- 标签：所有输入必须有可见 `<label>` 或 `aria-label`；审批 commit message（`Approvals.tsx:314`）、Agents 搜索（`Agents.tsx:292`）、Assistant 对话搜索（`Assistant.tsx:373`）当前只有 placeholder。
- 错误：新增 `.field-error`（11.5px、`--danger`），错误显示在字段下方；不要只 toast。
- Enter 提交：所有 Enter 处理加 IME guard；`QuickCapture` 使用 `Ctrl/Cmd+Enter`，因此不受影响，可保留。
- 禁用：统一 `opacity:.45` + `cursor:not-allowed`，不要用“把 value 改成读取中…”的方式。

### 13.5 空态 / loading / 错误态

- 三级空态：
  - `.empty`：整页无数据，46px padding，图标 48px，标题 + 说明 + 一个主 CTA。
  - `.empty.compact`：面板内无数据，24px padding，图标 32px，最多两行说明 + 可选文字按钮。
  - `.empty-inline`：列表中一行，11.5px 灰字 + 行内动作（用于“当前筛选下没有待办”）。
- loading：新增 `.skeleton`（1.2s 微光，`prefers-reduced-motion` 时静态）和 `.skeleton-row`。**禁止**用 `.empty` + 旋转图标表示加载（`Agents.tsx:445`），**禁止**把“读取中…”写进 textarea/input 的 value（`Projects.tsx:127`、`Personas.tsx:762`）。
- 错误：新增 `.error-state`（图标 + 人话 + “重试” `.btn.sm`），与空态视觉区分（实线边框、`--danger` 图标）。
- toast：`ok/info` 用 `role="status" aria-live="polite"`，`error` 用 `role="alert"`；hover/focus 时暂停自动关闭；错误 toast 延长到 8 秒或常驻。当前 4.8 秒（`App.tsx:64`）对错误偏短。

### 13.6 危险操作

统一分三级：

1. **不可逆 / 涉及真实提交或删除**：应用内 `Dialog` 确认，文案写清对象与后果，确认按钮 `.btn.danger`，默认焦点在“取消”。适用：批准并提交、拒绝建议、删除/清空对话、删除有记录项目、移除契约、卸载守卫、删除池/人设/技能、批量清理待办、清理备份、解除 ACL。
2. **可撤回的轻操作**：4 秒撤销条，文案含对象名。适用：新建速记/待办、删除空项目、移动待办状态。
3. **纯展示切换**：无需确认。

现状不一致点：项目删除走第 2 级（`Projects.tsx:681`），但待办删除走第 1 级（`Todos.tsx:150-156`）；审批批准/拒绝没有级别（`Approvals.tsx:380-408`）；AI 对话删除/清空没有级别（`Assistant.tsx:410-439`）。设置里的备份清理已有确认（`Settings.tsx:309-357`），可作为正面范例。

### 13.7 动画

- 统一 token：`--dur-fast: 120ms`、`--dur-base: 140ms`、`--dur-layout: 220ms`、`--ease: cubic-bezier(.2,0,0,1)`。
- 只做 `opacity` / `transform` / 宽度（仅上下文面板）/ 边框颜色；不做弹跳。
- 当前超出规范的：导航指示线 300ms（`styles.css:268`）、审批进度条 300ms（`styles.css:2090`）、人设浮动 `transition .25s`（`styles.css:5760`）、总览 FLIP 190ms（`Overview.tsx:169`）、上下文 220ms（这是规格允许的例外）。
- 全局补：
  ```css
  @media (prefers-reduced-motion: reduce) {
    *, *::before, *::after {
      animation-duration: .01ms !important;
      animation-iteration-count: 1 !important;
      transition-duration: .01ms !important;
      scroll-behavior: auto !important;
    }
  }
  ```
  这也会覆盖 CSS 动画；人设池/技能库的 rAF 需要在组件里单独尊重该 media query。

### 13.8 悬停才出现的控件

统一补 `:focus-within`：

```css
.tl-item:focus-within .tl-del,
.pool-card:focus-within .pool-tools,
.assistant-conv-item:focus-within .icon-btn,
.assistant-msg:focus-within .assistant-msg-actions {
  opacity: 1;
}
```

同时确保这些按钮有 `aria-label`，且父容器不会因为 `overflow:hidden` 裁掉焦点环。

### 13.9 字体与圆角

- 规格要求最小 11.5px，`styles.css` 中仍有 118 处 9–10.5px。优先级最高的：`.chart-shortcut-hint`（9.5）、`.chart-range`（9.5）、`.threshold-card .k`（10）、`.approval-meta`（10.5）、`.file-chip`（10）、`.agent-opt .f`（9.5）、`.detail-actions .btn.sm`（10）、`.todo-meta`（10.5）、`.todo-status`（10）、`.persona-item span`（9.5）、`.session-time`（9.5）、`.rail-agent-copy span`（10）、`.assistant-conv-copy span`（9.5）、`.assistant-composer-note`（10）、`.assistant-setup-hint`（9.5）。
- 圆角统一：卡片 10px、控件 8px、标签 6px；`styles.css` 中 11/12/16px 的卡片和控件需要收敛（`.modal` 16、`.pool-card` 12、`.todo-row` 12）。

### 13.10 可交互容器

所有“看起来能点”的容器必须是 `<button>` 或补齐 `role="button" tabIndex={0}` + Enter/Space：

- `Personas.tsx:555-560`（pool-card，div onClick）
- `Assistant.tsx:395-421`（对话项，div onClick）
- `Projects.tsx:820-826`、`ProjectDetail.tsx:47-54`（路径 span onClick）
- `Personas.tsx:599-620`（pool-agent span pointerdown）
- `Assistant.tsx:764-813`（可拖拽待办，div draggable；至少补键盘“执行/移动”入口）

另外，导航加 `aria-current="page"`，Tab 组件加 `aria-selected` + roving tabindex（待办标签当前只有 `aria-selected`）。

---

## 14. 优先实现清单（按顺序，最多 15 条）

| # | 优先级 | 事项 | 关键文件 / 行 |
|---|---|---|---|
| 1 | P0 | 修复主按钮与语义按钮 hover 变暗：hover 不再覆盖 `.primary/.ok/.warn/.danger` 的背景；primary 只放大 | `styles.css:674-700` |
| 2 | P0 | 建立全局 `:focus-visible` 焦点系统，输入框焦点改中性；移除蓝色焦点 | `styles.css:1496-1500`，新增全局规则 |
| 3 | P0 | 重构项目卡交互：取消 article 上的 role/tabIndex/onKeyDown，拆成主点击区 + 独立动作行，消除子按钮 Enter 双触发 | `ProjectCard.tsx:131-193` |
| 4 | P0 | 统一危险操作：批准提交、拒绝建议、删除/清空对话、删除有记录项目都必须确认；可撤回操作才用撤回条 | `Approvals.tsx:380-408`、`Assistant.tsx:410-439`、`Projects.tsx:681` |
| 5 | P0 | Modal / Dialog 焦点管理：打开时聚焦第一个可操作项、Tab 循环、关闭后归还焦点、`aria-labelledby`、嵌套 Modal 的 Escape 只关最上层 | `Modal.tsx:13-43`、`Dialog.tsx:75-137` |
| 6 | P1 | SelectMenu 补键盘与 ARIA；删除 `Projects.tsx` 的重复 AgentSelect；统一 QuickCapture / Assistant 的原生 select | `SelectMenu.tsx:48-85`、`Projects.tsx:371-454`、`QuickCapture.tsx:74-80`、`Assistant.tsx:926-947` |
| 7 | P1 | 所有 Enter 提交加 IME composition guard（AI 助手、待办编辑、Dialog prompt、设置 API Key、PTY 输入） | `Assistant.tsx:645`、`Todos.tsx:342`、`Dialog.tsx:113`、`Settings.tsx:1014`、`PtyTerminal.tsx:93` |
| 8 | P1 | 总览拖拽收尾：把手改为可聚焦按钮 / `Alt+方向键` 排序、`aria-live` 播报、静态数据段去掉假 hover | `ProjectCard.tsx:157-159`、`Overview.tsx:460-471`、`styles-overview.css:26-36` |
| 9 | P1 | 待办三区 + 拖拽改状态；行内操作收进 `⋯`，主操作只留“执行/完成” | `Todos.tsx:250-484`、新增 `.todo-zone` 样式 |
| 10 | P1 | 未保存保护：人设池/技能库切换前确认；设置 draft 不被后台刷新重置；设置组间打开/返回转移焦点 | `Personas.tsx:274-277`、`Skills.tsx:262-293`、`Settings.tsx:269-271、631-640` |
| 11 | P1 | 清理蓝紫与渐变：Progress 图表、人设浮动区、池选中/拖放、stat/approval/todo 渐变、modal/toast 蓝黑底 | `Progress.tsx:481-525`、`styles.css:883-901/1644/2023/2886/3364/5675/5819` |
| 12 | P1 | hover-only 控件补 `:focus-within` 显示，并加 `aria-label` | `styles.css:3992/5854/6623/6850` |
| 13 | P1 | 空态/加载/错误分离：新增 `.skeleton`、`.error-state`、`.empty.compact`；Agents/Personas/Skills 加载失败不再显示“没有数据” | `Agents.tsx:61-70/445-470`、`Personas.tsx:225`、`Skills.tsx:132` |
| 14 | P1 | 可交互容器语义化 + 当前页语义：pool-card、Assistant 对话项、项目路径 span 改 button；导航加 `aria-current="page"` | `Personas.tsx:555`、`Assistant.tsx:395`、`Projects.tsx:820`、`Sidebar.tsx:86-152` |
| 15 | P1 | 窄窗与动效：项目动作行换行、设置 API Key 行换行、<1080 的 AI 模型按钮跳设置而非隐藏面板；补 `prefers-reduced-motion`，统一 140ms/220ms | `styles.css:2457-2485/7315-7348`、`Assistant.tsx:673-682`、`Settings.tsx:1006-1034` |

---

## 15. 建议的落地顺序（给下一轮）

1. 先做 #1–#5（P0）。这 5 条会同时改善所有页面，且不依赖结构重构。
2. 再做 #6、#7、#12、#14（键盘与焦点一致性），这些改动集中在共享组件和少量页面。
3. 然后做 #8、#9（总览拖拽收尾与待办三区），可复用同一套 Pointer Events + 落点高亮 + 键盘替代模式。
4. 最后做 #10、#11、#13、#15（编辑保护、视觉清理、状态系统、窄窗），其中设置组内的焦点转移与 draft 保护可与设置页下一轮打磨合并。

验收时建议逐页用键盘走一遍：Tab 是否能到达所有操作、Enter/Space 是否只触发一次、Esc 是否能关闭最上层浮层、错误态是否有“重试”、删除是否有明确确认或撤回。视觉上重点检查主按钮 hover 是否保持白底并放大、所有指示线/选中态是否只剩中性灰。