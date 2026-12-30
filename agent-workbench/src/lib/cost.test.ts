import { describe, expect, it } from "vitest";
import { costSummary, estimate, money, rateKey, validPrice } from "./cost";

const group = {
  project: "demo", projectId: "first", model: "model", provider: "host", agent: "CLI",
  input: 1_000_000, output: 100_000, cacheRead: 500_000, cacheWrite: 200_000,
  cachedInput: 500_000, calls: 3, unmetered: 2,
};
const rate = { input: "2", output: "5", cacheRead: "1", cacheWrite: "2.5", includesRead: true };

describe("本地成本估算", () => {
  it("按缓存口径计价，不重复收取普通输入", () => {
    expect(estimate(group, rate)).toBe(2.5);
    expect(estimate(group, { ...rate, includesRead: false })).toBe(3.5);
  });
  it("未定价不视为免费，显式零价有效", () => {
    expect(estimate(group)).toBeNull();
    expect(estimate(group, { ...rate, cacheRead: "" })).toBeNull();
    expect(estimate(group, { ...rate, cacheRead: "0" })).toBe(2);
    expect(["", " ", "-1", "Infinity", "NaN"].some(validPrice)).toBe(false);
    expect(money(0.000001, "USD")).toBe("< $0.0001");
  });
  it("区分同名项目与不同供应商，合并相同 Agent", () => {
    const groups = [group, { ...group, projectId: "second", provider: "other" }];
    const rates = { [rateKey(group)]: rate };
    expect(costSummary(groups, rates, "project").rows).toHaveLength(2);
    expect(costSummary(groups, rates, "model").rows).toHaveLength(2);
    const summary = costSummary(groups, rates, "agent");
    expect(summary).toMatchObject({ total: 2.5, missing: 3, priced: 3, unmetered: 4 });
    expect(summary.rows).toHaveLength(1);
  });
});
