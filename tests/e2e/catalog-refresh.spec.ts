import { test, expect } from "@playwright/test";

test("官网增量资料与来源说明进入真实 Rust 资料库", async ({
  page,
  request,
}) => {
  const bootstrap = await request
    .post("http://127.0.0.1:4318/api/bootstrap", { data: {} })
    .then((response) => response.json());
  expect(bootstrap.counts.camera).toBeGreaterThanOrEqual(1553);
  expect(bootstrap.counts.lens).toBeGreaterThanOrEqual(1809);
  expect(bootstrap.counts.light).toBeGreaterThanOrEqual(2180);
  expect(bootstrap.counts.three_d).toBeGreaterThanOrEqual(268);

  await page.goto("/");
  await page.getByRole("button", { name: "硬件资料库", exact: true }).click();
  const search = page.getByRole("textbox", { name: "搜索硬件" });
  const details = page.getByLabel("设备详细规格");

  await search.fill("MV-CH1050-10YM-M58S-NL");
  await page
    .getByRole("button", { name: /MV-CH1050-10YM-M58S-NL 海康机器人/ })
    .click();
  await expect(details).toContainText("来源链接");
  await expect(details).toContainText("hikrobotics.com");
  await expect(details).toContainText("原厂帧率条件");
  await expect(page.getByRole("combobox", { name: "筛选厂家" })).toContainText(
    "海康机器人（Hikrobot）",
  );
  await page.screenshot({ path: ".codex_tmp/catalog-refresh-wide.png" });

  await page.getByRole("tab", { name: "3D 相机" }).click();
  await search.fill("SRI9022");
  await page.getByRole("button", { name: /SRI9022 深视智能/ }).click();
  await expect(details).toContainText("5.2");
  await expect(details).toContainText("规格冲突说明");
  await expect(details).toContainText("3200 点");
  await expect(details).not.toContainText("轮廓点数3200");

  await page.getByRole("tab", { name: "照明光源" }).click();
  await search.fill("ML-AOI212-RGBW");
  await page.getByRole("button", { name: /ML-AOI212-RGBW 慕藤光/ }).click();
  await expect(details).toContainText("波长说明");
  await expect(details).toContainText("多色配置");
  await expect(details).toContainText("mvotem.com/list_100/423.html");
  await page.setViewportSize({ width: 1000, height: 720 });
  expect(
    await page
      .locator(".hardware-detail-scroll")
      .evaluate((element) => element.scrollWidth <= element.clientWidth),
  ).toBeTruthy();
  await page.screenshot({ path: ".codex_tmp/catalog-refresh-narrow.png" });

  await page.getByRole("tab", { name: "面阵相机" }).click();
  await search.fill("COE-013-M-USB-040-IR-C");
  await page
    .getByRole("button", { name: /COE-013-M-USB-040-IR-C Opto Engineering/ })
    .click();
  await expect(page.locator(".detail-heading")).toContainText(
    "Opto Engineering（COE）",
  );
  await expect(details).toContainText("在售状态待核");
  expect(
    await page
      .locator(".hardware-detail-scroll")
      .evaluate((element) => element.scrollWidth <= element.clientWidth),
  ).toBeTruthy();
  await page.screenshot({ path: ".codex_tmp/catalog-refresh-coe-narrow.png" });
  await search.fill("MARS-033-262GM-P-TN-SWIR F02");
  await page
    .getByRole("button", {
      name: /MARS-033-262GM-P-TN-SWIR F02 Daheng Imaging/,
    })
    .click();
  await expect(details).toContainText("640");
  await expect(details).toContainText(
    "en.daheng-imaging.com/show-114-3215-1.html",
  );
  expect(
    await page
      .locator(".hardware-detail-scroll")
      .evaluate((element) => element.scrollWidth <= element.clientWidth),
  ).toBeTruthy();
  await page.screenshot({
    path: ".codex_tmp/catalog-refresh-daheng-narrow.png",
  });
});
