import { test, expect, type Page } from "@playwright/test";
const field = (page: Page, name: string) =>
  page.getByRole("spinbutton", { name, exact: true });
const pick = (page: Page, name: string, value: string) =>
  page.getByRole("combobox", { name, exact: true }).selectOption(value);
const tab = (page: Page, name: string) =>
  page.getByRole("tab", { name: new RegExp(name) }).click();
const calc = (page: Page, key: string) => page.getByTestId("calc-" + key);
test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "2D 选型计算", exact: true }).click();
  await expect(calc(page, "sampling")).toBeVisible();
});
test("缺陷预算、两轴预筛、镜头安装限制和曝光串联", async ({ page }) => {
  await pick(page, "需求类型", "defect");
  await field(page, "工件宽度").fill("100");
  await field(page, "工件高度").fill("60");
  await field(page, "单边余量").fill("5");
  await expect(calc(page, "minimum_resolution")).toHaveText("4,400 × 2,800");
  await expect(calc(page, "pixel_budget")).toHaveText("25");
  const request = page.waitForRequest((r) => r.url().endsWith("/api/catalog"));
  await page.getByRole("button", { name: "查看候选相机" }).click();
  expect((await request).postDataJSON().filters.ranges).toMatchObject({
    resolution_x: { min: 4400 },
    resolution_y: { min: 2800 },
  });
  const dialog = page.getByRole("dialog");
  await expect(dialog.locator(".model-link").first()).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "用这个视场继续算镜头" }).click();
  await page.getByText(/安装空间与光学校核/).click();
  await field(page, "可用最大距离").fill("200");
  await field(page, "镜头有效像圈").fill("5");
  await expect(page.locator(".calculation-verdict")).toContainText("像圈不足");
  await page.screenshot({ path: ".codex_tmp/rust-ui/镜头扩展.png" });
  const req = page.waitForRequest((r) => r.url().endsWith("/api/catalog"));
  await page.getByRole("button", { name: "查看候选镜头" }).click();
  const ranges = (await req).postDataJSON().filters.ranges;
  expect(ranges.focal_length_mm.max).toBeCloseTo(23.03, 1);
  expect(ranges.usable_diagonal_mm.min).toBeGreaterThan(10);
  await expect(dialog.locator(".model-link").first()).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "用此像素当量计算曝光" }).click();
  await expect(field(page, "物方像素当量")).toHaveValue(/^44\.93/);
});
test("按产能推算帧率、频闪与联动，验证草稿和隐藏空值", async ({ page }) => {
  await tab(page, "运动与曝光");
  await field(page, "目标帧率").clear();
  await pick(page, "节拍输入", "per_minute");
  await field(page, "每件拍摄次数").fill("3");
  await field(page, "物方像素当量").fill("20");
  await field(page, "曝光时间").fill("20");
  await expect(calc(page, "speed")).toHaveText("1,000");
  await expect(calc(page, "min_fps")).toHaveText("30");
  await page.getByText(/相机限制与同步频闪/).click();
  await field(page, "频闪脉宽").fill("5");
  await field(page, "相机最短曝光").fill("21");
  await expect(calc(page, "flash_blur")).toHaveText("0.25");
  await expect(page.locator(".calculation-verdict")).toContainText("短于");
  await page.getByRole("button", { name: "用此帧率计算带宽" }).click();
  await expect(field(page, "目标帧率")).toHaveValue("30");
  await pick(page, "记录周期", "daily");
  await pick(page, "存图策略", "ng");
  await field(page, "水平有效像素").fill("1000");
  await field(page, "垂直有效像素").fill("1000");
  await field(page, "相机数量").fill("4");
  await expect(calc(page, "payload")).toHaveText("120");
  await expect(calc(page, "storage")).toHaveText("34.56");
  await pick(page, "链路连接", "independent");
  await page.getByRole("button", { name: "添加另一组相机" }).click();
  await field(page, "第 2 组目标帧率").fill("10");
  await expect(calc(page, "payload")).toHaveText("130");
  await expect(calc(page, "link_load")).toHaveText("30");
  await field(page, "第 2 组相机数量").clear();
  await expect(calc(page, "payload")).toHaveCount(0);
  await field(page, "第 2 组相机数量").fill("2");
  await expect(calc(page, "payload")).toHaveText("140");
  await page.reload();
  await page.getByRole("button", { name: "2D 选型计算", exact: true }).click();
  await expect(calc(page, "payload")).toHaveText("140");
  await expect(calc(page, "storage")).toHaveText("40.32");
  await page.screenshot({ path: ".codex_tmp/rust-ui/多组相机.png" });
  await page.getByRole("button", { name: "移除第 2 组相机" }).click();
  await expect(calc(page, "payload")).toHaveText("120");
});
test("手机端多相机、每日存图与抽样没有横向溢出", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await tab(page, "传输与存储");
  await pick(page, "接口类型", "gige25");
  await pick(page, "记录周期", "daily");
  await pick(page, "存图策略", "sample");
  await page.getByRole("button", { name: "添加另一组相机" }).click();
  await field(page, "第 2 组平均每张存图大小").fill("0.35");
  const checkWidth = async () =>
    expect(
      await page
        .locator(".calculator-page")
        .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    ).toBeTruthy();
  await checkWidth();
  await page.screenshot({ path: ".codex_tmp/rust-ui/多组相机手机.png" });
  await page.getByRole("button", { name: "查看计算结果", exact: true }).click();
  await expect(calc(page, "usable_bandwidth")).toHaveText("250");
  await checkWidth();
});
