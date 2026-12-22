import { expect, it } from "vitest";
import { editProject, projectSignature } from "./projectState";
import { newProject, type Project } from "./types";

it("对象键重排不导致已保存方案显示未保存", () => {
  const project = newProject();
  const reordered = Object.fromEntries(
    Object.entries(project).reverse(),
  ) as Project;
  expect(projectSignature(reordered)).toBe(projectSignature(project));
  reordered.parameters = { ...project.parameters, distance: 300 };
  expect(projectSignature(reordered)).not.toBe(projectSignature(project));
});

it("移除相机或镜头取消实测和景深确认，保留输入和原快照", () => {
  for (const kind of ["camera", "lens", "light"] as const) {
    const p = newProject();
    const index = ["camera", "lens", "light"].indexOf(kind);
    p.hardware[index] = {
      id: "1",
      kind,
      manufacturer: "测试",
      model: "A",
      specs: {},
      origin: "用户导入",
    };
    Object.assign(p.parameters, {
      measured: true,
      dof_confirmed: true,
      measured_width: 42,
    });
    const { project } = editProject(
      p,
      { ...p, hardware: [null, null, null, null] },
      p.parameters,
    );
    expect(project.parameters.measured).toBe(kind === "light");
    expect(project.parameters.dof_confirmed).toBe(kind === "light");
    expect(project.parameters.measured_width).toBe(42);
    expect(p.parameters.measured).toBe(true);
  }
});
it("切换触发方式或模式后，仅恢复隐藏的错误输入", () => {
  const p = newProject();
  const { project } = editProject(
    p,
    {
      ...p,
      mode: "scanning",
      parameters: {
        ...p.parameters,
        trigger: "encoder",
        width: NaN,
        rate: NaN,
        scan_width: NaN,
      },
    },
    p.parameters,
  );
  expect(project.parameters.width).toBe(p.parameters.width);
  expect(project.parameters.rate).toBe(p.parameters.rate);
  expect(project.parameters.scan_width).toBeNaN();
});
