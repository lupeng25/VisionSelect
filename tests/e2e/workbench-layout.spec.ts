import { expect, test, type Page } from "@playwright/test";

async function checkFrame(page: Page) {
  const frame = page.locator(".workbench");
  expect(
    await frame.evaluate((el) => [
      el.scrollHeight - el.clientHeight,
      el.scrollWidth - el.clientWidth,
      el.scrollTop,
    ]),
  ).toEqual([0, 0, 0]);
  await expect(
    page.getByRole("heading", { name: "方案工作台" }),
  ).toBeInViewport();
  await expect(page.locator(".check-list")).toBeInViewport({ ratio: 1 });
}

test("桌面工作台按剩余高度排版，校核列表和长参数独立滚动", async ({
  page,
  request,
}) => {
  const get = async (operation: string, data: object = {}) => {
    const res = await request.post("/api/" + operation, { data });
    expect(res.ok()).toBeTruthy();
    return res.json();
  };
  const { default_project: project } = await get("bootstrap", {
    compact: true,
  });
  for (const [index, [kind, search]] of [
    ["camera", "MV-CU050-30GM V2"],
    ["lens", "MFA230-S25"],
    ["light", "CST-COS50-W"],
  ].entries()) {
    const { items } = await get("catalog", { kind, search });
    project.hardware[index] = items.find(
      (item: { model: string }) => item.model === search,
    );
    expect(project.hardware[index]).toBeDefined();
  }
  Object.assign(project.parameters, {
    width: 30,
    height: 15,
    margin: 2,
    pixel: 10,
    distance: 130,
  });
  await page.addInitScript((p) => {
    localStorage.setItem(
      "visionselect.rust-workbench.draft.v1",
      JSON.stringify(p),
    );
    localStorage.setItem("visionselect.appearance.theme.v1", "porcelain");
  }, project);
  await page.goto("/");
  await expect(page.locator(".live-indicator")).toHaveText("即时联动");
  await checkFrame(page);
  await page.getByRole("button", { name: "关闭提示" }).click();
  for (const [width, height] of [
    [1520, 960],
    [1320, 960],
    [1366, 768],
    [1280, 720],
    [1000, 720],
    [1920, 1080],
  ]) {
    await page.setViewportSize({ width, height });
    await checkFrame(page);
    await expect(page.locator(".parameter-field").first()).toBeInViewport();

    await expect(page.getByRole("button", { name: "设为参考" })).toBeInViewport(
      { ratio: 1 },
    );
    await expect(page.locator(".parameter-footnote")).toBeInViewport({
      ratio: 1,
    });
  }
  await page.setViewportSize({ width: 1280, height: 720 });
  const list = page.locator(".check-list");
  await list.locator("summary").first().hover();
  await page.mouse.wheel(0, 600);
  await expect
    .poll(() => list.evaluate((el) => el.scrollTop))
    .toBeGreaterThan(0);
  await checkFrame(page);
  await page.getByRole("button", { name: "安装主视图", exact: true }).click();
  await page.getByRole("button", { name: "采集与校准", exact: true }).click();
  await page.getByLabel("使用实测视场覆盖估算").check();
  await page.locator(".parameter-footnote").scrollIntoViewIfNeeded();
  await expect(page.locator(".parameter-footnote")).toBeInViewport();
  expect(
    await page.locator(".design-column").evaluate((el) => el.scrollTop),
  ).toBeGreaterThan(0);
  await checkFrame(page);
  await page.getByRole("button", { name: "三维采样", exact: true }).click();
  await expect(page.getByRole("button", { name: "触发与曝光" })).toBeVisible();
  await checkFrame(page);
});
