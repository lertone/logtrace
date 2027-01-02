import type { ProjectView, TodoView } from "./types";

export function indexByProject<Row extends { project: string; projectId: string }>(
  projects: ProjectView[], rows: Row[],
) {
  const names = new Map<string, string>();
  for (const project of projects) names.set(project.name, names.has(project.name) ? "" : project.id);
  const index = new Map<string, Row>();
  for (const row of rows) {
    const id = row.projectId || names.get(row.project);
    if (id && (row.projectId || !index.has(id))) index.set(id, row);
  }
  return index;
}

export function todoIndex(todos: TodoView[]) {
  const result = new Map<string, { pending: number; running: number; failed: number }>();
  for (const todo of todos) {
    if (todo.status === "done") continue;
    // 优先按项目 id 计数：两个项目同名时，按项目名聚合会把它们的
    // 待处理/运行中/失败数合并到同一个键上，两张卡片会显示相同数字。
    // 只有老数据没有 projectId 时才退回项目名。
    const key = todo.projectId || todo.project;
    const counts = result.get(key) ?? { pending: 0, running: 0, failed: 0 };
    counts.pending += 1;
    if (todo.status === "doing") counts.running += 1;
    if (todo.status === "failed") counts.failed += 1;
    result.set(key, counts);
  }
  return result;
}

export function usesAgent(project: ProjectView, id: string) {
  return !id || project.executorAgent === id || project.lastAgentId === id ||
    project.agents.includes(id) || project.injected.some(item => item.injected && item.agentId === id);
}
