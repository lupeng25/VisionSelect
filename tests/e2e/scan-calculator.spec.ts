import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
const open = async (page: Page) => {
  await page.goto("/");
  await page.getByRole("button", { name: "3D 选型计算", exact: true }).click();
  await expect(page.locator(".scan-results dl")).toBeVisible();
};
test("线扫六场景、尺寸与单位、键盘导航、草稿和无效输入", async ({ page }) => {
  await open(page);
  const result = page.locator(".scan-results");
  await expect(result).toContainText("110 mm");
  await page.locator("#scan-tolerance").fill("2");
  await expect(result).toContainText("44 mm");
  await page.getByRole("tab", { name: "视场与量程" }).press("ArrowRight");
  await expect(result).toContainText("2200 点");
  await page.locator("#scan-repeat_factor").fill("10");
  await expect(result).toContainText("5 μm");
  await page.getByRole("tab", { name: "速度与轮廓频率" }).click();
  await expect(result).toContainText("6250 Hz");
  await page.getByLabel("运动速度单位").selectOption("m/min");
  await expect(page.locator("#scan-speed")).toHaveValue("30");
  await page.getByLabel("设定运行频率单位").selectOption("kHz");
  await expect(result).toContainText("6.25 kHz");
  await page.getByRole("tab", { name: "编码器与触发" }).click();
  await page.getByLabel("触发方式").selectOption("encoder");
  await expect(result).toContainText("50 kHz");
  await page.locator("#scan-divider").fill("4.5");
  await expect(page.getByRole("button", { name: "应用到方案" })).toBeDisabled();
  await page.locator("#scan-divider").fill("10");
  await expect(result).toContainText("5 kHz");
  await page.getByRole("tab", { name: "曝光与运动" }).click();
  await page.locator("#scan-exposure").fill("50");
  await expect(result).toContainText("位移超过");
  await page.getByRole("button", { name: "采用曝光上限" }).click();
  await expect(result).not.toContainText("位移超过");
  await page.getByRole("tab", { name: "数据与节拍" }).click();
  await expect(result).toContainText("28.8 MB");
  await expect(result).toContainText("75 件/min");
  await page.reload();
  await page.getByRole("button", { name: "3D 选型计算", exact: true }).click();
  await expect(result).toContainText("28.8 MB");
  await page.getByRole("button", { name: "应用到方案" }).click();
  await expect(page.locator(".workbench")).toBeVisible();
  await expect(page.locator(".workbench")).toContainText("3D 选型要求");
  await page.getByRole("button", { name: "3D 选型计算", exact: true }).click();
  await page.getByRole("button", { name: "读取当前方案" }).click();
  await expect(page.locator("#scan-width")).toHaveValue("110");
  await expect(result).toContainText("44 mm");
});
test("全库候选、三机对比、仪器带回与工作台校核", async ({ page }) => {
  await open(page);
  const response = page.waitForResponse("**/api/match_3d");
  await page.getByRole("button", { name: "筛选相机" }).click();
  const d = page.getByRole("dialog");
  const matches = await (await response).json();
  expect(matches.length).toBeGreaterThanOrEqual(195);
  await expect(d.getByLabel("匹配状态")).toContainText(
    "全部 " + matches.length + " 款",
  );
  for (let n = 0; n < 3; n++) await d.getByRole("checkbox").nth(n).check();
  await expect(d.getByRole("checkbox").nth(3)).toBeDisabled();
  await d.getByRole("button", { name: /对比已选/ }).click();
  await expect(d.locator("article")).toHaveCount(3);
  await expect(d.locator(".scan-checks").first()).toContainText("曝光");
  await d.getByRole("button", { name: "返回候选列表" }).click();
  await d.getByLabel("搜索轮廓仪").fill("Gocator 2320");
  await d.getByRole("button", { name: "Gocator 2320", exact: true }).click();
  await expect(d.locator(".scan-checks")).toContainText("冲突");
  await expect(d.getByRole("link", { name: "编码器依据" })).toHaveAttribute(
    "href",
    /page=147/,
  );
  await expect(d.getByRole("link", { name: "曝光依据" })).toHaveAttribute(
    "href",
    /page=792/,
  );
  await expect(d.locator("article")).toContainText("300 kHz");
  await d.getByRole("button", { name: "带回计算" }).click();
  await expect(page.locator(".scan-source")).toContainText("Gocator 2320");
  await page.getByRole("button", { name: "带冲突应用" }).click();
  await expect(page.locator(".workbench")).toContainText("Gocator 2320");
  await expect(
    page.locator('[data-testid="check-scan_envelope"]'),
  ).toContainText("冲突");
});
test("三维选型明暗主题与手机布局", async ({ page }) => {
  await open(page);
  for (const [width, height] of [
    [1520, 960],
    [1000, 720],
    [390, 844],
    [320, 640],
  ]) {
    await page.setViewportSize({ width, height });
    await page.evaluate(
      (theme) => document.documentElement.setAttribute("data-theme", theme),
      width === 1000 ? "porcelain" : "graphite",
    );
    for (let s = 0; s < 6; s++) {
      await page.getByRole("tab").nth(s).click();
      await expect(page.locator(".scan-inputs")).toBeVisible();
      if (width <= 700) {
        await page.getByRole("button", { name: "示意图", exact: true }).click();
        await expect(page.locator(".scan-plot")).toBeVisible();
        await page
          .getByRole("button", { name: "计算结果", exact: true })
          .click();
      }
      await expect(page.locator(".scan-results")).toBeVisible();
      await expect
        .poll(() =>
          page.evaluate(() =>
            Array.from(
              document.querySelectorAll(
                ".scan-body,.scan-page,.scan-fields,.scan-field>div,.scan-inputs,.scan-results,.scan-footer,.sidebar nav,body",
              ),
            )
              .filter((el) => el.scrollWidth > el.clientWidth + 2)
              .map((el) => el.className),
          ),
        )
        .toEqual([]);
      await expect(
        page
          .locator(".scan-footer")
          .getByRole("button", { name: "应用到方案" }),
      ).toBeInViewport();
      if ([0, 2, 5].includes(s))
        await page.screenshot({
          path: ".codex_tmp/scan5/" + width + "-" + s + ".png",
          animations: "disabled",
        });
    }
    if (width === 1000 || width === 1520)
      expect(
        (await new AxeBuilder({ page }).include(".scan-page").analyze())
          .violations,
      ).toEqual([]);
  }
});

test("反算模式切换、隐藏字段、建议频率与外部触发", async ({ page }) => {
  await open(page);
  await page.getByRole("tab", { name: "速度与轮廓频率" }).click();
  await page.getByRole("button", { name: "采用建议频率" }).click();
  await expect(page.locator("#scan-operating_hz")).toHaveValue("6250");
  const mode = page.getByLabel("求解目标");
  await mode.selectOption("time");
  await page.locator("#scan-time_ms").fill("");
  await expect(page.getByRole("button", { name: "筛选相机" })).toBeDisabled();
  await mode.selectOption("pitch");
  await page.locator("#scan-hz").fill("4000");
  await expect(page.locator(".scan-results")).toContainText("0.125 mm");
  await mode.selectOption("speed");
  await expect(page.locator(".scan-results")).toContainText("400 mm/s");
  await page.getByRole("tab", { name: "编码器与触发" }).click();
  await page.getByLabel("触发方式").selectOption("external");
  await expect(page.locator(".scan-results")).toContainText("4000 Hz");
  await page.getByLabel("触发方式").selectOption("encoder");
  await page.getByLabel("脉冲来源").selectOption("wheel");
  await expect(page.locator("#scan-ppr")).toHaveValue("2500");
  await expect(page.locator(".scan-results")).toContainText("6 脉冲");
});
