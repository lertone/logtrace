import { expect, test } from "@playwright/test";

test("总览筛选状态、调整执行 Agent 并查看远控历程", async ({ page }) => {
  await page.goto("/?workspace");
  const cards = page.locator(".project-grid .project-card");
  await expect(cards).toHaveCount(4);
  await page.getByRole("button", { name: "执行中", exact: true }).click();
  await expect(cards).toHaveCount(1);
  const executor = page.getByLabel("Log Trace 执行 Agent");
  await executor.selectOption("codex");
  await expect(executor).toHaveValue("codex");
  await page.getByTitle("按 Agent 筛选").selectOption("claude-code");
  await page.getByText("清除筛选").click();
  await expect(cards).toHaveCount(4);
  await page.getByText(/查看历程/).click();
  await page.getByLabel("历程类型").selectOption("remote_control");
  await expect(page.getByRole("dialog").locator(".tl-item")).toHaveCount(1);
  await expect(page.getByRole("dialog")).toContainText("手机派单");
});

test("用量页输入单价后重算并保留，支持 Agent 分组", async ({ page }) => {
  await page.goto("/?workspace");
  await page.getByText(/查看成本与用量/).click();
  await expect(page.getByLabel("成本估算")).toContainText("10 次待定价");
  await page.getByRole("button", { name: "设置单价" }).click();
  await page.getByLabel("输入", { exact: true }).fill("2");
  await page.getByLabel("输出", { exact: true }).fill("5");
  await page.getByRole("button", { name: "保存单价" }).click();
  await expect(page.locator(".cost-total")).toHaveText("¥2.50");
  await page.getByLabel("成本估算").getByText("Agent", { exact: true }).click();
  await expect(page.locator(".cost-row")).toHaveCount(2);
  await page.reload();
  await page.getByText(/查看成本与用量/).click();
  await expect(page.locator(".cost-total")).toHaveText("¥2.50");
});
