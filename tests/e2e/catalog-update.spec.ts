import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";

test("外部官方资料包预览、更新、重载和回滚", async ({
  page,
  request,
}, info) => {
  test.setTimeout(150000);
  const status = async () =>
    (await request.post("/api/catalog_status", { data: {} })).json();
  const current = await status();
  const version = current.version + 1;
  const file = info.outputPath("catalog.sqlite");
  execFileSync(
    "cargo",
    [
      "run",
      "--locked",
      "-p",
      "vision-core",
      "--example",
      "catalog_pack",
      "--",
      file,
      String(version),
    ],
    { timeout: 100000 },
  );
  const show = async () => {
    await page.goto("/");
    await page.getByRole("button", { name: "硬件资料库", exact: true }).click();
    await page.getByRole("button", { name: "官方资料更新" }).click();
  };
  const dialog = page.getByRole("dialog", { name: "官方资料更新" });
  try {
    await show();
    await expect(dialog).toContainText(String(current.version));
    await dialog.getByLabel("官方资料包").setInputFiles({
      name: "invalid.sqlite",
      mimeType: "application/octet-stream",
      buffer: Buffer.from("no"),
    });
    await expect(dialog.getByRole("alert")).toBeVisible();
    await dialog.getByLabel("官方资料包").setInputFiles(file);
    await expect(dialog).toContainText("待安装版本 " + version, {
      timeout: 25000,
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(dialog.getByText(/请只使用可信来源/)).toBeVisible();
    await expect(dialog.getByText(/面阵相机.*三维设备/)).toBeVisible();
    await expect(dialog.getByText(/新增.*移除/)).toBeVisible();
    expect((await status()).version).toBe(current.version);
    await page.setViewportSize({ width: 1000, height: 720 });
    await expect(
      dialog.getByRole("button", { name: "确认更新" }),
    ).toBeInViewport();
    await dialog.getByRole("button", { name: "确认更新" }).click();
    await expect(dialog).toBeHidden({ timeout: 15000 });
    await show();
    await expect(dialog).toContainText("当前版本 " + version);
    await dialog
      .getByRole("button", { name: "回滚至 " + current.version })
      .click();
    await dialog.getByRole("button", { name: "确认切换" }).click();
    await expect(dialog).toBeHidden();
    expect((await status()).version).toBe(current.version);
  } finally {
    const live = await status();
    if (live.version === version && live.previous === current.version) {
      await request.post("/api/catalog_rollback", { data: live });
    }
  }
});
