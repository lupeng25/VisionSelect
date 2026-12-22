import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";

test("方案按页读取，搜索跨页，删除末条回到有效页", async ({
  page,
  request,
}) => {
  const prefix = "分页验证-" + randomUUID().slice(0, 8);
  const call = async (operation: string, data: unknown) => {
    const res = await request.post("/api/" + operation, { data });
    expect(res.ok()).toBeTruthy();
    return res.json();
  };
  const { default_project } = await call("bootstrap", { compact: true });
  const ids = new Set<string>();
  try {
    for (let i = 0; i < 37; i++) {
      const id = randomUUID();
      await call("save_project", {
        compact: true,
        project: { ...default_project, id, name: prefix + "-" + i },
      });
      ids.add(id);
    }
    await page.goto("/");
    await page.getByRole("button", { name: "我的方案" }).click();
    const search = page.getByLabel("搜索方案");
    await search.fill(prefix);
    await expect(page.locator(".project-pagination")).toContainText(
      "共 37 个方案",
    );
    await expect(page.locator(".project-card")).toHaveCount(36);
    await page.getByRole("button", { name: "下一页", exact: true }).click();
    await expect(page.locator(".project-card")).toHaveCount(1);
    const last = await page.locator(".project-card h3").innerText();
    await page.setViewportSize({ width: 360, height: 740 });
    await expect(page.locator(".project-pagination")).toBeInViewport();
    expect(
      await page
        .locator(".projects-page")
        .evaluate((e) => e.scrollWidth <= e.clientWidth + 1),
    ).toBe(true);
    await page.screenshot({ path: ".codex_tmp/rust-ui/方案分页手机.png" });
    await page
      .getByRole("button", { name: "删除方案 " + last, exact: true })
      .click();
    await page.getByRole("button", { name: "确认删除", exact: true }).click();
    await expect(page.locator(".project-card")).toHaveCount(36);
    await expect(page.locator(".project-pagination")).toHaveCount(0);
    await page.setViewportSize({ width: 1520, height: 960 });
    await page.screenshot({ path: ".codex_tmp/rust-ui/方案分页桌面.png" });
    await search.fill(prefix + "-36");
    await expect(page.locator(".project-card")).toHaveCount(1);
    await expect(page.locator(".project-card h3")).toHaveText(prefix + "-36");
  } finally {
    const { items } = await call("project_page", {
      search: prefix,
      limit: 100,
    });
    for (const p of items)
      if (ids.has(p.id))
        await call("delete_project", {
          compact: true,
          id: p.id,
          revision: p.updated_at,
        });
  }
});
test("连续编辑后立即刷新保留最新草稿，恢复与改名不重复校核", async ({
  page,
}) => {
  await page.goto("/");
  const width = page.getByLabel("工件宽度", { exact: true });
  await width.fill("55");
  await width.fill("56");
  await width.fill("57");
  let calls = 0;
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) calls = 0;
  });
  page.on("request", (r) => {
    if (r.url().endsWith("/api/evaluate")) calls++;
  });
  page.on("dialog", (dialog) => dialog.accept());
  await page.reload();
  await expect(width).toHaveValue("57");
  await page.getByRole("textbox", { name: "方案名称" }).fill("新名称");
  await page.getByRole("button", { name: "2D 选型计算", exact: true }).click();
  await expect(page.getByTestId("calc-sampling")).toBeVisible();
  expect(calls).toBe(1);
});

test("全新方案随初始化返回校核结果，恢复草稿只校核一次", async ({ page }) => {
  let evaluations = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/api/evaluate")) evaluations++;
  });
  await page.goto("/");
  const checks = page
    .locator(".inspection-column:not(.pending) [data-testid^=check-]")
    .first();
  await expect(checks).toBeVisible();
  await expect(page.getByLabel("方案名称", { exact: true })).toBeEditable();
  expect(evaluations).toBe(0);
  await page.reload();
  await expect(checks).toBeVisible();
  expect(evaluations).toBe(1);
});
