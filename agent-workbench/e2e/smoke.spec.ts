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

test("工作台里「发现 CLI」弹层盖在对话页上方", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto("/");
  await page.getByRole("button", { name: /^Agent 工作台/ }).click();
  await expect(page.locator(".workspace-root")).toBeVisible();

  // 登录状态条只展示状态，不再拉起终端登录窗口。
  await expect(page.locator(".workspace-auth-strip")).toBeVisible();

  // 先打开一个会话，让对话抽屉铺开，再验证弹层在最上层。
  await page.locator(".workspace-item").first().click();
  await expect(page.locator(".workspace-main .chat-drawer")).toBeVisible();

  await page.getByRole("button", { name: "发现 / 安装 CLI Agent" }).click();
  const modal = page.locator(".cli-modal");
  await expect(modal).toBeVisible();
  await expect(page.getByText("Gemini CLI", { exact: true }).last()).toBeVisible();

  // 未登录的 CLI 必须给出可点击的登录入口（打开系统终端），不能只显示「未登录」。
  const geminiRow = page.locator(".cli-item", { hasText: "Gemini CLI" });
  await expect(geminiRow.getByRole("button", { name: /^登录$/ })).toBeVisible();
  await expect(geminiRow.getByTitle(/复制登录命令/)).toBeVisible();

  // 弹层必须能接到点击：被对话页压住时这里会失败。
  const box = await modal.boundingBox();
  expect(box?.width ?? 0).toBeGreaterThan(320);

  await page.locator('.cli-modal button[title="关闭"]').click();
  await expect(modal).toBeHidden();
  expect(errors).toEqual([]);
});

test("刷新按钮保持界面可用", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "总览" })).toBeVisible();
  await page.getByTitle("刷新快照").click();
  await expect(page.getByRole("heading", { name: "总览" })).toBeVisible();
});

test("外观设置可切换配色与字体", async ({ page }) => {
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
  await expect(page.locator("html")).toHaveAttribute("data-font", "charter");
  await expect(page.locator("html")).not.toHaveAttribute("data-size", /.+/);

  // 刷新后外观仍然保留。
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-color", "rose");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(page.locator("html")).toHaveAttribute("data-font", "charter");
});

test("会话列表可以打开对话面板并载入历史", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto("/");
  await page.locator("button.nav-item").filter({ hasText: /^检测$/ }).click();
  await expect(page.getByText("演示会话：整理构建流程")).toBeVisible();

  await page.getByRole("button", { name: "对话", exact: true }).first().click();
  await expect(page.locator(".chat-drawer")).toBeVisible();
  await expect(page.getByText("帮我看一下这个项目的构建流程")).toBeVisible();
  await expect(page.getByText(/先看 package\.json 的 scripts/)).toBeVisible();

  await page.locator(".chat-composer textarea").fill("继续说");
  await page.getByRole("button", { name: /发送$/ }).click();
  await expect(page.locator(".chat-msg.is-user").last()).toContainText("继续说");

  expect(errors).toEqual([]);
});
