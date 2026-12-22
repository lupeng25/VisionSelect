import { test, expect } from "@playwright/test";
const draftKey = "visionselect.rust-workbench.draft.v1";
test("草稿校核暂时失败时不覆盖本地内容，重连后可继续编辑", async ({ page }) => {
  await page.goto("/");
  const width = page.getByLabel("工件宽度", { exact: true });
  await expect(page.locator(".save-state")).toHaveText("草稿");
  await page.reload();
  await expect(page.locator(".save-state")).toHaveText("草稿");
  await width.fill("71.25");
  await expect
    .poll(() =>
      page.evaluate(
        (key) => JSON.parse(localStorage.getItem(key)!).parameters.width,
        draftKey,
      ),
    )
    .toBe(71.25);
  const previous = await page.evaluate(
    (key) => localStorage.getItem(key),
    draftKey,
  );
  await page.route("**/api/evaluate", (route) =>
    route.fulfill({ status: 503, json: { error: "校核暂时不可用" } }),
  );
  await page.reload();
  await expect(page.getByRole("alert")).toContainText("校核暂时不可用");
  expect(
    await page.evaluate((key) => localStorage.getItem(key), draftKey),
  ).toBe(previous);
  await page.unroute("**/api/evaluate");
  await page.getByRole("button", { name: "重新连接", exact: true }).click();
  await expect(width).toHaveValue("71.25");
});
test("实测输入隐藏恢复有效值，安装条件变化后需重新确认", async ({ page }) => {
  await page.goto("/");
  const width = page.getByLabel("工件宽度", { exact: true });
  await width.fill("20");
  await width.press("ArrowUp");
  await expect(width).toHaveValue("21");
  const acquisition = page.getByRole("button", { name: "采集与校准" });
  await acquisition.click();
  const measured = page.getByLabel("使用实测视场覆盖估算");
  await measured.check();
  const x = page.getByLabel("实测视场宽度");
  await x.fill("31.25");
  await x.clear();
  await measured.uncheck();
  await expect(
    page.getByRole("button", { name: "保存方案", exact: true }),
  ).toBeEnabled();
  await measured.check();
  await expect(x).toHaveValue("31.25");
  const dof = page.getByLabel(/已确认目录景深/);
  await dof.check();
  await page.getByRole("button", { name: "成像目标", exact: true }).click();
  await page.getByLabel("镜头工作距离", { exact: true }).fill("388");
  await acquisition.click();
  await expect(measured).not.toBeChecked();
  await expect(dof).not.toBeChecked();
  await measured.check();
  await expect(x).toHaveValue("31.25");
  await page.getByRole("button", { name: "我的方案" }).click();
  await page.getByRole("button", { name: "备份与恢复" }).click();
  const modal = page.getByRole("dialog", { name: "备份与恢复" });
  await expect(modal.getByText("本地草稿历史")).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(modal).toBeInViewport();
  await expect
    .poll(() =>
      modal.evaluate((node) => node.scrollWidth <= node.clientWidth + 1),
    )
    .toBeTruthy();
  await page.screenshot({ path: ".codex_tmp/rust-ui/恢复窄屏.png" });
});
test("另一窗口更新后保留修改并另存副本", async ({ page, request }) => {
  await page.goto("/");
  const name = page.getByRole("textbox", { name: "方案名称" });
  await name.fill("保存冲突测试");
  const save = page.getByRole("button", { name: "保存方案", exact: true });
  await save.click();
  await expect(page.locator(".save-state")).toHaveText("已保存");
  const { _revision, ...project } = await page.evaluate(
    (key) => JSON.parse(localStorage.getItem(key)!),
    draftKey,
  );
  const response = await request.post("/api/save_project", {
    data: { project: { ...project, name: "其他窗口" }, revision: _revision },
  });
  expect(response.ok()).toBeTruthy();
  await name.fill("本机保留");
  await save.click();
  await page.getByRole("button", { name: "另存副本", exact: true }).click();
  await expect(page.locator(".save-state")).toHaveText("已保存");
  const original = await request.post("/api/load_project", {
    data: { id: project.id },
  });
  expect((await original.json()).name).toBe("其他窗口");
});
