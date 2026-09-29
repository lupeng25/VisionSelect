import { afterEach, expect, it, vi } from "vitest";
import { isTauri } from "@tauri-apps/api/core";
import { isAndroidApp, isDesktopApp } from "./platform";
vi.mock("@tauri-apps/api/core", () => ({ isTauri: vi.fn() }));
afterEach(() => vi.unstubAllGlobals());
it("安卓应用不调用桌面窗口能力，安卓浏览器也不当作原生应用", () => {
  vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (Linux; Android 14)" });
  vi.mocked(isTauri).mockReturnValue(true);
  expect(isAndroidApp()).toBe(true);
  expect(isDesktopApp()).toBe(false);
  vi.mocked(isTauri).mockReturnValue(false);
  expect(isAndroidApp()).toBe(false);
  expect(isDesktopApp()).toBe(false);
});
it("Windows 桌面继续使用原有窗口操作", () => {
  vi.stubGlobal("navigator", {
    userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
  });
  vi.mocked(isTauri).mockReturnValue(true);
  expect(isDesktopApp()).toBe(true);
});
