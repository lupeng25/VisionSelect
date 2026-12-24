import { test, expect, type Page } from "@playwright/test";

test("安卓桥接返回键关闭浮层、返回工作台，退出需确认", async ({ browser }) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    userAgent:
      "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/130.0.0.0 Mobile Safari/537.36",
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  await page.addInitScript(() => {
    const callbacks = new Map<number, { onmessage: (data: unknown) => void }>();
    let nextId = 0;
    const calls: string[] = [];
    Object.assign(window, {
      isTauri: true,
      __nativeCalls: calls,
      __pressBack: () =>
        callbacks.forEach((handler) => handler.onmessage({ canGoBack: false })),
      __TAURI_INTERNALS__: {
        transformCallback: () => ++nextId,
        unregisterCallback: () => {},
        invoke: async (command: string, args: Record<string, any>) => {
          calls.push(command);
          if (command === "request") {
            const response = await fetch("/api/" + args.operation, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(args.payload),
            });
            const data = await response.json();
            if (!response.ok) throw new Error(data.error);
            return data;
          }
          if (command === "plugin:app|register_listener") {
            callbacks.set(args.handler.id, args.handler);
            return;
          }
          if (command === "plugin:app|remove_listener") {
            callbacks.delete(args.channelId);
            return;
          }
          if (command === "close_mobile_app") return;
          throw new Error("不应调用的桌面能力：" + command);
        },
      },
    });
  });
  const back = () => page.evaluate(() => (window as any).__pressBack());
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "方案工作台", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "方案与外观", exact: true }).click();
  await page.getByRole("button", { name: "外观皮肤", exact: true }).click();
  await back();
  await expect(page.getByRole("dialog", { name: "方案与外观" })).toBeVisible();
  await back();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page
    .getByRole("navigation")
    .getByRole("button", { name: "硬件资料库" })
    .click();
  await page.locator(".model-link").first().click();
  await back();
  await expect(page.locator(".library-results")).toBeVisible();
  await back();
  await expect(
    page.getByRole("heading", { name: "方案工作台", exact: true }),
  ).toBeVisible();
  await back();
  await expect(
    page.getByRole("dialog", { name: "退出 VisionSelect？" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "退出应用", exact: true }).click();
  expect(
    await page.evaluate(() =>
      (window as any).__nativeCalls.includes("close_mobile_app"),
    ),
  ).toBe(true);
  await expect(page.getByRole("alert")).toHaveCount(0);
  await context.close();
});

test.use({ reducedMotion: "reduce" });
test("手机横竖屏切换保留参数与筛选，三维视图和输入错误可见", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  const views = page.getByRole("navigation", { name: "工作台视图" });
  await views.getByRole("button", { name: "参数", exact: true }).click();
  const width = page.getByRole("spinbutton", { name: "工件宽度", exact: true });
  await width.fill("-1");
  await expect(page.locator(".mobile-validation")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "保存方案", exact: true }),
  ).toBeDisabled();
  await width.fill("42");
  await expect(page.locator(".mobile-validation")).toHaveCount(0);
  await page.setViewportSize({ width: 1520, height: 960 });
  await expect(views).toBeHidden();
  for (const column of ["equipment", "design", "inspection"])
    await expect(page.locator(`.${column}-column`)).toBeVisible();
  await expect(width).toHaveValue("42");
  await page.screenshot({ path: ".codex_tmp/android-ui/桌面-回归.png" });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(width).toHaveValue("42");
  await page.getByRole("button", { name: "三维采样", exact: true }).click();
  await views.getByRole("button", { name: "设备", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "选择3D 相机", exact: true }),
  ).toBeVisible();
  await views.getByRole("button", { name: "图示", exact: true }).click();
  await expect(page.locator(".imaging-card")).toBeVisible();
  await fits(page);
  await page
    .getByRole("navigation", { name: "主导航" })
    .getByRole("button", { name: "硬件资料库" })
    .click();
  await page.getByRole("button", { name: "更多筛选", exact: true }).click();
  await page
    .getByRole("combobox", { name: "筛选相机接口" })
    .selectOption({ label: "USB3" });
  await page.setViewportSize({ width: 820, height: 1180 });
  await expect(
    page.getByRole("combobox", { name: "筛选相机接口" }),
  ).toHaveCount(1);
  await expect(
    page.getByRole("combobox", { name: "筛选相机接口" }),
  ).toHaveValue("value:usb3");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(
    page.getByRole("combobox", { name: "筛选相机接口" }),
  ).toHaveCount(1);
  await expect(
    page.getByRole("combobox", { name: "筛选相机接口" }),
  ).toHaveValue("value:usb3");
  await fits(page);
});
test.beforeAll(async ({ request }) => {
  const result = await request.post("http://127.0.0.1:4318/api/bootstrap", {
    data: {},
  });
  const data = await result.json();
  for (const project of data.projects) {
    if (project.name.startsWith("移动测试-"))
      await request.post("http://127.0.0.1:4318/api/delete_project", {
        data: { id: project.id },
      });
  }
});

async function fits(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  const main = page.locator(".main-shell");
  expect(await main.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
  for (const area of await page
    .locator(".workbench, .page, dialog[open]")
    .all()) {
    expect(await area.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
  }
}

test("手机字段对应、模板下载和错误行校验可操作", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "主导航" })
    .getByRole("button", { name: "硬件资料库" })
    .click();
  await page.getByRole("button", { name: "添加硬件", exact: true }).click();
  await page
    .getByLabel("选择导入文件")
    .setInputFiles("crates/vision-core/tests/fixtures/硬件导入样例.xlsx");
  const wizard = page.getByRole("dialog", { name: "导入硬件参数表" });
  await wizard.getByLabel("工作表").selectOption("相机参数");
  await wizard.getByLabel("表头所在行").fill("2");
  await expect(wizard.getByLabel("第 1 列字段对应")).toHaveValue("model");
  const download = page.waitForEvent("download");
  await wizard.getByRole("button", { name: "下载 CSV 表头模板" }).click();
  expect((await download).suggestedFilename()).toBe("面阵相机导入模板.csv");
  await fits(page);
  await page.screenshot({ path: ".codex_tmp/android-ui/手机-字段对应.png" });
  await wizard.getByRole("button", { name: "检查导入差异" }).click();
  await expect(wizard.getByRole("alert")).toContainText("第 4 行");
  await expect(wizard.getByRole("button", { name: /确认导入/ })).toBeDisabled();
  await wizard.getByRole("button", { name: "关闭对话框" }).click();
  await expect(wizard).toBeHidden();
});

for (const [name, width, height] of [
  ["手机", 390, 844],
  ["小屏手机", 360, 740],
  ["平板", 820, 1180],
] as const) {
  test(`${name}离线工作台布局与选型流程`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.addInitScript(
      (theme) =>
        localStorage.setItem("visionselect.appearance.theme.v1", theme),
      width === 360 ? "graphite" : "porcelain",
    );
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("dialog", (dialog) => dialog.accept());
    await page.goto("/");
    await expect(
      page.getByRole("heading", { name: "方案工作台", exact: true }),
    ).toBeVisible();
    await fits(page);
    if (width < 700) {
      expect(
        (await page.locator(".mobile-header").boundingBox())!.height,
      ).toBeLessThanOrEqual(80);
      await expect(page.locator(".design-column")).toBeHidden();
      await expect(page.locator(".inspection-column")).toBeHidden();
      await expect(
        page.getByRole("button", { name: "选择照明光源", exact: true }),
      ).toBeInViewport();
      await page.screenshot({ path: `.codex_tmp/android-ui/${name}-设备.png` });
      const views = page.getByRole("navigation", { name: "工作台视图" });
      await views.getByRole("button", { name: "参数", exact: true }).click();
      await expect(page.locator(".equipment-column")).toBeHidden();
      const parameter = page.locator(".parameter-grid input").first();
      await parameter.fill("31");
      await page.screenshot({ path: `.codex_tmp/android-ui/${name}-参数.png` });
      await views.getByRole("button", { name: /校核/ }).click();
      await expect(page.locator(".inspection-column")).toBeVisible();
      await expect(page.locator(".design-column")).toBeHidden();
      await views.getByRole("button", { name: "参数", exact: true }).click();
      await expect(parameter).toHaveValue("31");
      await views.getByRole("button", { name: "设备", exact: true }).click();
    }
    await page
      .getByRole("button", { name: "选择面阵相机", exact: true })
      .click();
    const picker = page.getByRole("dialog", { name: "选择面阵相机" });
    await picker.locator(".model-link").first().click();
    await expect(
      picker.getByRole("button", { name: "加入当前方案" }),
    ).toBeVisible();
    if (width < 700) {
      await picker.getByRole("button", { name: "返回设备列表" }).click();
      await picker.locator(".model-link").first().click();
    }
    await picker.getByRole("button", { name: "加入当前方案" }).click();
    await expect(picker).toBeHidden();
    if (width < 700)
      await page.getByRole("button", { name: "方案与外观" }).click();
    await page
      .getByRole("textbox", { name: "方案名称" })
      .fill(`移动测试-${name}`);
    if (width < 700)
      await page
        .getByRole("dialog", { name: "方案与外观" })
        .getByRole("button", { name: "关闭对话框" })
        .click();
    await page.getByRole("button", { name: "保存方案", exact: true }).click();
    await expect(
      page.getByRole("status").filter({ hasText: "方案已保存" }),
    ).toBeVisible();
    if (width < 700)
      await page
        .getByRole("navigation", { name: "工作台视图" })
        .getByRole("button", { name: "图示", exact: true })
        .click();
    await page.getByRole("button", { name: "安装主视图", exact: true }).click();
    await page.locator(".installation-view").scrollIntoViewIfNeeded();
    await fits(page);
    await page.screenshot({ path: `.codex_tmp/android-ui/${name}-安装.png` });
    const nav = page.getByRole("navigation", { name: "主导航" });
    await nav.getByRole("button", { name: "2D 选型计算" }).click();
    if (width < 700) {
      await expect(
        page.getByRole("tab", { name: "视场与分辨率" }),
      ).toBeInViewport();
      await expect(
        page.getByRole("tablist", { name: "计算类型" }).getByRole("tab"),
      ).toHaveCount(4);
      await expect(page.locator(".calculation-results")).toBeHidden();
      await page.screenshot({
        path: `.codex_tmp/android-ui/${name}-计算输入.png`,
      });
      await page
        .getByRole("navigation", { name: "计算步骤" })
        .getByRole("button", { name: /查看结果/ })
        .click();
      await expect(page.locator(".calculation-inputs")).toBeHidden();
    }
    await expect(page.locator(".calculation-metrics")).toBeVisible();
    await fits(page);
    await page.screenshot({ path: `.codex_tmp/android-ui/${name}-计算.png` });
    await nav.getByRole("button", { name: "硬件资料库" }).click();
    if (width < 700) {
      await expect(page.locator(".catalog-quick-filters")).toHaveCount(0);
      await expect(page.locator(".model-link").first()).toBeInViewport();
      await page.screenshot({ path: `.codex_tmp/android-ui/${name}-列表.png` });
      await page.getByRole("button", { name: "更多筛选", exact: true }).click();
      const filters = page.getByRole("region", { name: "更多规格筛选" });
      await expect(
        filters.getByRole("combobox", { name: "筛选相机接口" }),
      ).toBeVisible();
      await filters
        .getByRole("combobox", { name: "筛选相机接口" })
        .selectOption({ label: "USB3" });
      await page.screenshot({ path: `.codex_tmp/android-ui/${name}-筛选.png` });
      await filters.getByRole("button", { name: "完成", exact: true }).click();
      await expect(
        page.getByRole("button", { name: "移除相机接口筛选" }),
      ).toBeVisible();
      await page.getByRole("button", { name: "清空全部筛选" }).click();
    }
    await page.locator(".model-link").first().click();
    await fits(page);
    await page.screenshot({ path: `.codex_tmp/android-ui/${name}-资料.png` });
    if (width < 700) {
      await expect(
        page.getByRole("button", { name: "加入当前方案" }),
      ).toBeInViewport();
      await expect(
        page.getByRole("textbox", { name: "搜索硬件" }),
      ).toBeHidden();
      await page.getByRole("button", { name: "返回设备列表" }).click();
    }
    await page.getByRole("button", { name: "添加硬件", exact: true }).click();
    const entry = page.getByRole("dialog", { name: "添加硬件", exact: true });
    await expect(entry.getByRole("button", { name: "CSV 模板" })).toBeVisible();
    await page.screenshot({ path: `.codex_tmp/android-ui/${name}-导入.png` });
    await entry.getByRole("button", { name: "关闭对话框" }).click();
    await nav.getByRole("button", { name: "我的方案" }).click();
    await expect(
      page.getByRole("heading", { name: `移动测试-${name}`, exact: true }),
    ).toBeVisible();
    await fits(page);
    await page
      .getByRole("button", { name: `删除方案 移动测试-${name}` })
      .click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "确认删除", exact: true })
      .click();
    expect(errors).toEqual([]);
  });
}
