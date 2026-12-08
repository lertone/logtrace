import { expect, test } from "@playwright/test";

// 浏览器模式冒烟：只验证应用能启动、主导航可用、空态正确。
test("应用启动后展示总览并能切换到待办", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "总览" })).toBeVisible();
  await expect(page.getByText("项目账本", { exact: true })).toBeVisible();
  await expect(page.getByText("今日时长", { exact: true })).toBeVisible();

  await page
    .locator("button.nav-item")
    .filter({ hasText: /^待办$/ })
    .click();
  await expect(page.getByRole("heading", { name: "待办", exact: true })).toBeVisible();
  await expect(page.getByText("还没有待办")).toBeVisible();

  expect(errors).toEqual([]);
});

test("刷新按钮保持界面可用", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "总览" })).toBeVisible();
  await page.getByTitle("刷新快照").click();
  await expect(page.getByRole("heading", { name: "总览" })).toBeVisible();
});
