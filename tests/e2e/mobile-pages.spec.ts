import { test, expect } from "@playwright/test";

test.use({ viewport: { width: 360, height: 740 }, reducedMotion: "reduce" });

test("手机计算分步查看、校验与镜头推算后应用参数", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "2D 选型计算", exact: true }).click();
  const steps = page.getByRole("navigation", { name: "计算步骤" });
  for (const tab of await page
    .getByRole("tablist", { name: "计算类型" })
    .getByRole("tab")
    .all())
    await expect(tab).toBeInViewport();
  for (const [name, value] of Object.entries({
    工件宽度: "100",
    工件高度: "80",
    单边余量: "0",
    像素当量上限: "25",
    水平有效像素: "4000",
    垂直有效像素: "4000",
    像元尺寸: "5",
  }))
    await page.getByRole("spinbutton", { name, exact: true }).fill(value);
  await steps.getByRole("button", { name: /查看结果/ }).click();
  await expect(page.getByTestId("calc-minimum_resolution")).toHaveText(
    "4,000 × 3,200",
  );
  await expect(page.locator(".calculation-inputs")).toBeHidden();
  await page.evaluate(() =>
    window.dispatchEvent(new Event("visionselect-back", { cancelable: true })),
  );
  await expect(page.locator(".calculation-inputs")).toBeVisible();
  await page
    .getByRole("spinbutton", { name: "工件宽度", exact: true })
    .fill("");
  await expect(page.getByRole("alert")).toContainText("工件宽度");
  await steps.getByRole("button", { name: /查看结果/ }).click();
  await expect(page.getByTestId("calc-minimum_resolution")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "应用参数", exact: true }),
  ).toBeDisabled();
  await steps.getByRole("button", { name: "填写条件", exact: true }).click();
  await page
    .getByRole("spinbutton", { name: "工件宽度", exact: true })
    .fill("100");
  await page.getByRole("button", { name: "查看计算结果", exact: true }).click();
  await page.getByRole("button", { name: "用这个视场继续算镜头" }).click();
  await expect(page.getByRole("combobox", { name: "计算目标" })).toHaveValue(
    "focal",
  );
  await expect(
    page.getByRole("spinbutton", { name: "目标视场宽度" }),
  ).toHaveValue("100");
  await page
    .getByRole("spinbutton", { name: "工作距离", exact: true })
    .fill("400");
  await steps.getByRole("button", { name: /查看结果/ }).click();
  await expect(page.getByTestId("calc-focal")).toHaveText("80");
  await page.getByRole("button", { name: "应用参数", exact: true }).click();
  await page
    .getByRole("navigation", { name: "工作台视图" })
    .getByRole("button", { name: "参数", exact: true })
    .click();
  await expect(
    page.getByRole("spinbutton", { name: "镜头工作距离" }),
  ).toHaveValue("400");
});

test("手机设备卡片浏览、返回位置、翻页和四分类检索", async ({ page }) => {
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "主导航" })
    .getByRole("button", { name: "硬件资料库" })
    .click();
  const list = page.getByRole("region", { name: "硬件设备列表" });
  await expect(list.locator(".mobile-hardware-card")).toHaveCount(60);
  await list.locator(".mobile-hardware-card").nth(10).scrollIntoViewIfNeeded();
  const scroll = await list.evaluate((el) => el.scrollTop);
  const model = await list
    .locator(".mobile-hardware-card strong")
    .nth(10)
    .textContent();
  await list.locator(".mobile-hardware-card").nth(10).click();
  await expect(
    page.getByRole("button", { name: "加入当前方案" }),
  ).toBeInViewport();
  await expect(
    page
      .getByRole("region", { name: "设备详细信息" })
      .getByRole("heading", { name: model!, exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "返回设备列表" }).click();
  await expect
    .poll(() => list.evaluate((el) => el.scrollTop))
    .toBeCloseTo(scroll, 0);
  const firstModel = await list.locator("strong").first().textContent();
  await page.getByRole("button", { name: "下一页", exact: true }).click();
  await expect(list.locator("strong").first()).not.toHaveText(firstModel!);
  await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBe(0);
  for (const kind of ["lens", "light", "three_d", "camera"]) {
    await page
      .getByRole("combobox", { name: "硬件分类", exact: true })
      .selectOption(kind);
    await expect(list.locator(".mobile-hardware-card").first()).toBeVisible();
    await expect(
      page.getByRole("button", { name: "上一页", exact: true }),
    ).toBeDisabled();
  }
  await page
    .getByRole("textbox", { name: "搜索硬件" })
    .fill("不存在的型号-手机回归");
  await expect(
    page.getByRole("heading", { name: "没有找到匹配设备" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "显示全部设备" }).click();
  await expect(list.locator(".mobile-hardware-card")).toHaveCount(60);
});
