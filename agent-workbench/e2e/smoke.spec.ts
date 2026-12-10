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

test("外观设置可切换配色、字体与字号", async ({ page }) => {
  await page.goto("/");
  await page.locator("button.nav-item").filter({ hasText: /^设置$/ }).click();
  await page
    .locator("button.settings-nav-item")
    .filter({ hasText: /通用与外观/ })
    .click();
  await expect(page.getByText("外观主题")).toBeVisible();

  await page.getByRole("button", { name: "深海" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-color", "midnight");

  await page.getByRole("button", { name: "樱雾" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-color", "rose");

  await page.getByRole("button", { name: "浅色" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

  await page.getByRole("button", { name: "Charter" }).click();
  await page.getByRole("button", { name: "特大" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-font", "charter");
  await expect(page.locator("html")).toHaveAttribute("data-size", "xl");

  // 刷新后外观仍然保留。
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-color", "rose");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(page.locator("html")).toHaveAttribute("data-font", "charter");
  await expect(page.locator("html")).toHaveAttribute("data-size", "xl");
});
