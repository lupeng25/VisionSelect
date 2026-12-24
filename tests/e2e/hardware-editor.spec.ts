import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

async function start(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "硬件资料库", exact: true }).click();
  await page.getByRole("button", { name: "添加硬件", exact: true }).click();
}
test("粘贴单台、复制、冲突确认、编辑、删除与批次撤销", async ({ page }) => {
  const model = "ED-" + Date.now();
  await start(page);
  const dialog = page.locator("dialog[open]").last();
  const button = (name: string) =>
    dialog.getByRole("button", { name, exact: true });
  await button("粘贴参数").click();
  await dialog
    .locator("textarea")
    .fill(
      "厂家：巴斯勒\n型号：" +
        model +
        "\n分辨率：2592×1944\n像元尺寸：2.2 μm\n帧率：120fps\n传输像素格式：Mono8",
    );
  await button("识别单台参数").click();
  await expect(dialog).toContainText("5.04 MP");
  await expect(dialog).toContainText("604.66 MB/s");
  await button("保存").click();
  const result = page.locator(".model-link").filter({ hasText: model });
  await result.first().click();
  await page.getByRole("button", { name: "复制为新型号" }).click();
  await expect(dialog.locator("input[name=model]")).toHaveValue("");
  await dialog.locator("input[name=model]").fill(model);
  await dialog.locator("input[name=max_fps]").fill("100fps");
  await expect(button("保存")).toBeDisabled();
  await dialog.getByLabel(/120 → 100/).check();
  await dialog.getByLabel("确认更新已有型号").check();
  await button("保存").click();
  await expect(page.locator(".hardware-editor")).toHaveCount(0);
  await result.first().click();
  await page.getByRole("button", { name: "编辑", exact: true }).click();
  await expect(dialog.locator("input[name=max_fps]")).toHaveValue("100");
  await dialog.locator("input[name=max_fps]").fill("60");
  await button("保存").click();
  await expect(page.locator(".hardware-editor")).toHaveCount(0);
  await result.first().click();
  await page.getByRole("button", { name: "删除或恢复内置" }).click();
  await button("确认删除用户硬件").click();
  await expect(result).toHaveCount(0);
  await page.getByRole("button", { name: "添加硬件", exact: true }).click();
  await button("变更历史与用户硬件导出").click();
  await button("撤销").first().click();
  await button("确认撤销整批").click();
  await expect(result).toHaveCount(1);
  await page.getByLabel("筛选来源").selectOption("builtin");
  await expect(result).toHaveCount(0);
  await page.getByLabel("筛选来源").selectOption("user");
  await expect(result).toHaveCount(1);
});
test("四类手动新增布局和保存并使用", async ({ page }) => {
  const model = "MANUAL-" + Date.now();
  await start(page);
  const dialog = page.locator("dialog[open]").last();
  for (const kind of ["lens", "three_d", "light", "camera"]) {
    await dialog.getByLabel("导入到分类").selectOption(kind);
    await dialog.getByRole("button", { name: "手动新增" }).click();
    await dialog.locator("input[name=manufacturer]").fill("测试厂家");
    await dialog.locator("input[name=model]").fill(model);
    if (kind === "lens") {
      await dialog.locator("input[name=lens_type]").fill("远心");
      await dialog.locator("input[name=pmag]").fill("0.5X");
    }
    if (kind === "three_d") {
      await dialog.locator("input[name=workingDistanceMinMm]").fill("100");
      await dialog.locator("input[name=workingDistanceMaxMm]").fill("50");
      await expect(dialog).toContainText("顺序错误");
      await dialog.locator("input[name=workingDistanceMaxMm]").fill("150");
    }
    await expect(
      dialog.getByRole("button", { name: "保存并使用" }),
    ).toBeEnabled();
    for (const [width, height] of [
      [1000, 720],
      [390, 844],
    ]) {
      await page.setViewportSize({ width, height });
      await expect
        .poll(() =>
          dialog.evaluate(
            (el) =>
              el.scrollWidth <= el.clientWidth + 1 &&
              Array.from(el.querySelectorAll(".hardware-editor-scroll")).every(
                (n) => n.scrollWidth <= n.clientWidth + 1,
              ),
          ),
        )
        .toBeTruthy();
      await page.screenshot({
        path: ".codex_tmp/import5/" + kind + width + ".png",
        animations: "disabled",
      });
    }
    await page.setViewportSize({ width: 1280, height: 880 });
    if (kind === "camera") {
      expect(
        (await new AxeBuilder({ page }).include(".hardware-editor").analyze())
          .violations,
      ).toEqual([]);
      await dialog.getByRole("button", { name: "保存并使用" }).click();
      await expect(page.locator(".hardware-editor")).toHaveCount(0);
      await expect(page.locator("body")).toContainText(model);
    } else {
      await dialog.getByRole("button", { name: "取消" }).click();
      await page.getByRole("button", { name: "添加硬件", exact: true }).click();
    }
  }
});
test("Excel 模板、粘贴多行、修正原始行、筛选差异及分页", async ({ page }) => {
  await start(page);
  const dialog = page.locator("dialog[open]").last();
  const download = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Excel 模板" }).click();
  expect((await download).suggestedFilename()).toMatch(/xlsx$/);
  await dialog.getByRole("button", { name: "粘贴参数" }).click();
  await dialog
    .locator("textarea")
    .fill(
      "型号\t厂家\t分辨率\n" +
        Array.from(
          { length: 102 },
          (_, i) =>
            "TSV-" + i + "\t设备厂家\t" + (i === 101 ? "无效" : "100x200"),
        ).join("\n"),
    );
  await dialog.getByRole("button", { name: "按表格导入" }).click();
  await dialog.getByRole("button", { name: "检查导入差异" }).click();
  await expect(dialog).toContainText("第 103 行");
  await dialog.getByRole("button", { name: "修正", exact: true }).click();
  await dialog
    .locator(".import-correction")
    .getByLabel("分辨率")
    .fill("640×480");
  await dialog.getByRole("button", { name: "应用并重新检查" }).click();
  await expect(
    dialog.getByRole("button", { name: "确认导入 102 条" }),
  ).toBeEnabled();
  await dialog.getByRole("button", { name: "下一页", exact: true }).click();
  await expect(dialog.locator(".import-diff")).toContainText("TSV-101");
  await dialog.getByLabel("搜索差异").fill("TSV-101");
  await dialog.getByRole("button", { name: "查找", exact: true }).click();
  await expect(dialog.locator(".import-diff tbody tr")).toHaveCount(1);
});

test("保存并继续、退出重进、按字段保留原值以及映射记忆", async ({ page }) => {
  await start(page);
  const dialog = page.locator("dialog[open]").last();
  const button = (name: string) =>
    dialog.getByRole("button", { name, exact: true });
  const id = "MEM-" + Date.now();
  await button("手动新增").click();
  await dialog.locator("input[name=manufacturer]").fill("测试厂");
  await dialog.locator("input[name=model]").fill(id);
  await dialog.locator("input[name=resolution_x]").fill("1280");
  await button("保存并继续").click();
  await expect(dialog.locator("input[name=model]")).toHaveValue("");
  await expect(dialog.locator("input[name=manufacturer]")).toHaveValue(
    "测试厂",
  );
  await button("取消").click();
  const file = {
    name: "参数.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      "定制型号,厂家,水平像素,垂直像素\n" + id + ",测试厂,640,480",
    ),
  };
  await page.getByLabel("导入硬件文件").setInputFiles(file);
  await dialog.getByLabel("第 1 列字段对应").selectOption("model");
  await dialog.getByLabel("在本机记住此分类和表头的字段对应").check();
  await dialog.getByLabel("重复型号处理").selectOption("replace");
  await button("检查导入差异").click();
  await dialog.locator("summary").click();
  await button("保留原值").first().click();
  await expect(dialog.locator("summary")).toContainText("1 项参数变化");
  await button("确认导入 1 条").click();
  await expect(page.locator(".hardware-import")).toHaveCount(0);
  const r = await page.request.post("/api/catalog", {
    data: { kind: "camera", search: id },
  });
  const result = await r.json();
  const hardware = (result.data ?? result).items[0];
  expect(hardware.specs.resolution_x).toBe(1280);
  expect(hardware.specs.resolution_y).toBe(480);
  await page.getByLabel("导入硬件文件").setInputFiles(file);
  await expect(dialog.getByLabel("第 1 列字段对应")).toHaveValue("model");
  await expect(
    dialog.getByLabel("在本机记住此分类和表头的字段对应"),
  ).toBeChecked();
});
