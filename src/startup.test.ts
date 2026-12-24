import { afterEach, expect, it, vi } from "vitest";
import { request } from "./api";
import { projectSignature } from "./projectState";
import { loadWorkspace } from "./startup";
import { newProject } from "./types";

vi.mock("./api", () => ({
  request: vi.fn(),
  errorText: (error: Error) => error.message,
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it("首次启动只请求一次，直接使用默认方案的校核", async () => {
  vi.stubGlobal("localStorage", { getItem: () => null });
  const project = newProject();
  const data = { default_project: project, default_evaluation: { ok: true } };
  vi.mocked(request).mockResolvedValue(data);
  const result = await loadWorkspace();
  expect(request).toHaveBeenCalledExactlyOnceWith("bootstrap", {
    compact: true,
    evaluate_default: true,
  });
  expect(result).toMatchObject({
    project,
    restored: false,
    evaluation: data.default_evaluation,
  });
});

it("初始请求并行发出，版本冲突时保留草稿的原始版本", async () => {
  const project = newProject();
  vi.stubGlobal("localStorage", {
    getItem: () => JSON.stringify({ ...project, _revision: "旧版" }),
  });
  const saved = { ...project, name: "已经修改" };
  vi.mocked(request)
    .mockResolvedValueOnce({ default_project: newProject() })
    .mockResolvedValueOnce({ ok: true })
    .mockResolvedValueOnce({ project: saved, revision: "新版" });
  const startup = loadWorkspace();
  expect(vi.mocked(request).mock.calls.map(([name]) => name)).toEqual([
    "bootstrap",
    "evaluate",
    "load_versioned",
  ]);
  expect(await startup).toMatchObject({
    project,
    restored: true,
    revision: "旧版",
    saved: projectSignature(saved),
  });
});

it("任何一项读取失败都不使用部分结果覆盖原草稿", async () => {
  const setItem = vi.fn();
  vi.stubGlobal("localStorage", {
    getItem: () => JSON.stringify(newProject()),
    setItem,
  });
  vi.mocked(request)
    .mockResolvedValueOnce({ default_project: newProject() })
    .mockResolvedValueOnce({ ok: true })
    .mockRejectedValueOnce(new Error("读取失败"));
  expect(await loadWorkspace()).toEqual({ error: "读取失败" });
  expect(setItem).not.toHaveBeenCalled();
});
