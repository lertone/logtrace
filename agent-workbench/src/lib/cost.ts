import type { CostGroup } from "./types";

export type Rate = {
  input: string;
  output: string;
  cacheRead: string;
  cacheWrite: string;
  includesRead: boolean;
};
export type PriceBook = Record<string, Rate>;
export type Currency = "CNY" | "USD";
export type Dimension = "project" | "agent" | "model";
export const emptyRate: Rate = { input: "", output: "", cacheRead: "", cacheWrite: "", includesRead: true };
export const rateKey = ({ provider, model }: CostGroup) => JSON.stringify([provider, model]);
export const hasModel = ({ model, provider }: CostGroup) => Boolean(provider && model && model !== "unknown");

export function validPrice(value: string) {
  return typeof value === "string" && /^\d+(\.\d+)?$/.test(value) && Number(value) <= 1e9;
}

export function estimate(group: CostGroup, rate?: Rate) {
  if (!hasModel(group) || !rate || !validPrice(rate.input) || !validPrice(rate.output)) return null;
  if (group.cacheRead && !validPrice(rate.cacheRead)) return null;
  if (group.cacheWrite && !validPrice(rate.cacheWrite)) return null;
  const input = group.input - (rate.includesRead ? group.cachedInput : 0);
  return (input * Number(rate.input) + group.output * Number(rate.output) +
    (group.cacheRead ? group.cacheRead * Number(rate.cacheRead) : 0) +
    (group.cacheWrite ? group.cacheWrite * Number(rate.cacheWrite) : 0)) / 1_000_000;
}

export function costSummary(groups: CostGroup[], rates: PriceBook, dimension: Dimension) {
  const rows = new Map<string, { key: string; label: string; calls: number; priced: number; amount: number }>();
  let total = 0;
  let priced = 0;
  let missing = 0;
  let unmetered = 0;
  for (const group of groups) {
    unmetered += group.unmetered;
    if (!group.calls) continue;
    const [key, label] = dimension === "project"
      ? [JSON.stringify([group.projectId, group.project]), group.project]
      : dimension === "model" ? [rateKey(group), `${group.model || "未知模型"} · ${group.provider}`]
        : [group.agent, group.agent || "未知 Agent"];
    const row = rows.get(key) ?? { key, label, calls: 0, priced: 0, amount: 0 };
    row.calls += group.calls;
    const amount = estimate(group, rates[rateKey(group)]);
    if (amount === null) {
      missing += group.calls;
    } else {
      row.amount += amount;
      row.priced += group.calls;
      total += amount;
      priced += group.calls;
    }
    rows.set(key, row);
  }
  return { total, priced, missing, unmetered, rows: [...rows.values()].sort((left, right) =>
    right.amount - left.amount || right.calls - left.calls || left.label.localeCompare(right.label)) };
}

export function money(amount: number, currency: Currency) {
  const symbol = currency === "CNY" ? "¥" : "$";
  if (amount > 0 && amount < 0.0001) return `< ${symbol}0.0001`;
  return symbol + amount.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 4 });
}
