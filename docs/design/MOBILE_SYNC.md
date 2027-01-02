# 手机端状态与同步

## 职责

手机 App 通过外部 store 与桌面端同步状态，避免大对象整体重渲染。

实现：`mobile-app/src/lib/store.ts`、`mobile-app/src/lib/api.ts`、`mobile-app/src/app/`。

## 外部 store 与细粒度订阅

- 快照与账本存在模块级外部 store，组件用 `useSyncExternalStore` 订阅
- 选择器 hooks（`useSnapshot(s => ...)`）只在选中的切片变化时重渲染
- 分区版本 `sectionVersions`：只更新变化的分区

## 条件请求

- 快照：`x-lt-snap-ver` 命中返回 204
- 用量：`x-lt-usage-ver` 命中返回 204
- 局域网直连优先：1.6s 超时，失败后 45s 冷却再回退中继

## 缓存

- 用量账本按 `usageVersion` 缓存，条件请求命中时不重解析
- 人设 / 技能 / 用量有本地缓存

## 失败模式

| 情况 | 处理 |
|---|---|
| 桌面端离线 | 显示上次缓存，标注离线 |
| 局域网不可达 | 回退公网中继 |
| 快照版本过期 | 重新拉取全量快照 |

## 设计取舍

- 细粒度订阅：大快照不触发整页重渲染。
- 条件请求：省流量、省电量。
