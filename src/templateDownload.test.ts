import { beforeEach, expect, it, vi } from "vitest";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { downloadHardwareTemplate } from "./api";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), isTauri: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn() }));
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(isTauri).mockReturnValue(true);
  vi.mocked(invoke).mockResolvedValue(undefined);
});
it("桌面模板先选路径，写入完成才报告成功", async () => {
  const path = "D:\\方案资料\\照明光源导入模板.csv";
  vi.mocked(save).mockResolvedValue(path);
  const notice = await downloadHardwareTemplate("light", [{ key: "model" }]);
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({
      defaultPath: "照明光源导入模板.csv",
      filters: [{ name: "CSV 参数表", extensions: ["csv"] }],
    }),
  );
  expect(invoke).toHaveBeenCalledWith("export_hardware_template", {
    path,
    kind: "light",
  });
  expect(notice).toBe("模板已保存至：" + path);
});
it("取消保存时不写入文件，返回明确提示", async () => {
  vi.mocked(save).mockResolvedValue(null);
  expect(await downloadHardwareTemplate("camera", [])).toContain("已取消");
  expect(invoke).not.toHaveBeenCalled();
});
it("原生写入失败不会被当作下载成功", async () => {
  vi.mocked(save).mockResolvedValue("D:\\模板.csv");
  vi.mocked(invoke).mockRejectedValue(new Error("磁盘只读"));
  await expect(downloadHardwareTemplate("lens", [])).rejects.toThrow(
    "磁盘只读",
  );
});
it("安卓内容 URI 交给原生写入，不向用户显示内部地址", async () => {
  const path =
    "content://com.android.providers.downloads.documents/document/123";
  vi.mocked(save).mockResolvedValue(path);
  const notice = await downloadHardwareTemplate("light", []);
  expect(invoke).toHaveBeenCalledWith("export_hardware_template", {
    path,
    kind: "light",
  });
  expect(notice).toContain("照明光源导入模板.csv");
  expect(notice).not.toContain("content://");
});
