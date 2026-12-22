import { test, expect } from "@playwright/test";

test.describe("安卓离线启动", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    userAgent:
      "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/130.0.0.0 Mobile Safari/537.36",
    reducedMotion: "reduce",
  });

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      let finish!: (error: string | null) => void;
      const initialized = new Promise<string | null>((resolve) => {
        finish = resolve;
      });
      if (sessionStorage.getItem("startup-ready")) finish(null);
      let callback = 0;
      Object.assign(window, {
        isTauri: true,
        __finishInitialization: finish,
        __TAURI_INTERNALS__: {
          transformCallback: () => ++callback,
          unregisterCallback: () => {},
          invoke: async (
            command: string,
            args: { operation: string; payload: unknown },
          ) => {
            if (
              command === "plugin:app|register_listener" ||
              command === "plugin:app|remove_listener"
            )
              return;
            if (command !== "request")
              throw new Error("非预期的启动命令：" + command);
            const error = await initialized;
            if (error) throw new Error(error);
            const response = await fetch("/api/" + args.operation, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(args.payload),
            });
            const data = await response.json();
            if (!response.ok) throw new Error(data.error);
            return data;
          },
        },
      });
    });
  });

  test("安卓首次初始化期间保持等待，就绪后直接进入工作台", async ({ page }) => {
    await page.goto("/");
    await expect(
      page.getByText("首次启动需要初始化本地硬件资料，请稍候，无需联网。"),
    ).toBeVisible();
    await expect(page.getByRole("alert")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "重新连接" })).toHaveCount(0);
    const card = page.getByRole("status").locator(".boot-brand");
    await expect(card).toBeInViewport();
    await expect(card.locator("img")).toHaveJSProperty("naturalWidth", 320);
    expect(
      await card.evaluate(
        (el) => getComputedStyle(el, "::after").animationName,
      ),
    ).toBe("none");
    await page.screenshot({ path: ".codex_tmp/android-ui/首次启动-等待.png" });
    await page.evaluate(() => (window as any).__finishInitialization(null));
    await expect(
      page.getByRole("heading", { name: "方案工作台", exact: true }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "选择面阵相机", exact: true })
      .click();
    await expect(
      page.getByRole("dialog").locator(".model-link").first(),
    ).toBeVisible();
    await expect(page.getByRole("alert")).toHaveCount(0);
  });

  test("安卓启动失败显示本地原因，重新连接后可以恢复", async ({ page }) => {
    await page.goto("/");
    await page.evaluate(() =>
      (window as any).__finishInitialization(
        "本地硬件库仍在初始化，请稍后点击重新连接",
      ),
    );
    await expect(page.getByRole("alert")).toContainText("仍在初始化");
    await expect(page.getByText(/浏览器开发模式|请确认桌面应用/)).toHaveCount(
      0,
    );
    await expect(
      page.getByText(/若提示初始化失败，请重新启动应用/),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "保留原草稿并新建空白方案" }),
    ).toBeInViewport();
    await expect(page.getByRole("status")).toHaveCount(0);
    await page.screenshot({ path: ".codex_tmp/android-ui/首次启动-重连.png" });
    await page.evaluate(() => sessionStorage.setItem("startup-ready", "1"));
    await page.getByRole("button", { name: "重新连接" }).click();
    await expect(
      page.getByRole("heading", { name: "方案工作台", exact: true }),
    ).toBeVisible();
  });
});
test("桌面网页等待时只显示一个品牌标志，加载条遵循系统动态效果设置", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1000, height: 720 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  let release!: () => void;
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/bootstrap", async (route) => {
    await ready;
    await route.continue();
  });
  await page.goto("/");
  const logo = page.getByRole("status").locator(".boot-brand");
  try {
    await expect(logo).toBeInViewport();
    await expect(logo.locator("img")).toHaveJSProperty("naturalWidth", 320);
    await expect(
      page.getByText("首次启动需要初始化本地硬件资料，请稍候，无需联网。"),
    ).toHaveCount(0);
    await page.screenshot({ path: ".codex_tmp/loading-desktop-web.png" });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await expect
      .poll(() =>
        logo.evaluate((el) => getComputedStyle(el, "::after").animationName),
      )
      .toBe("loading-sweep");
  } finally {
    release();
  }
  await expect(
    page.getByRole("heading", { name: "方案工作台", exact: true }),
  ).toBeVisible();
});
