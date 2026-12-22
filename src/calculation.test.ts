import { describe, expect, it } from "vitest";
import {
  defaultCalculation,
  calculationInput,
  lensValues,
  restoreCalculation,
  formatCalculation,
} from "./calculation";

describe("独立计算草稿恢复", () => {
  it("微小非零结果不会显示成零", () => {
    expect(formatCalculation(1e-8, 4)).toBe("1.00e-8");
    expect(formatCalculation(0, 4)).toBe("0");
    expect(formatCalculation(null, 4)).toBe("—");
  });
  it("损坏或未来版本草稿不会影响打开页面", () => {
    expect(restoreCalculation("{")).toEqual(defaultCalculation);
    expect(restoreCalculation('{"version":2,"active":"motion"}')).toEqual(
      defaultCalculation,
    );
  });
  it("保留静止速度、用户空值，丢弃错误类型和未知字段", () => {
    const restored = restoreCalculation(
      JSON.stringify({
        version: 1,
        active: "motion",
        motion: { speed: 0, sampling_um: null, fps: "破损值", injected: 9 },
        optics: { method: "未知模型" },
        data: { pixel_format: "未知格式" },
      }),
    );
    expect(restored.active).toBe("motion");
    expect(restored.motion.speed).toBe(0);
    expect(restored.motion.sampling_um).toBeNull();
    expect(restored.motion.fps).toBe(30);
    expect(restored.motion).not.toHaveProperty("injected");
    expect(restored.optics.method).toBe("fov");
    expect(restored.data.pixel_format).toBe("Mono8");
  });
});

describe("选型条件换算与草稿兼容", () => {
  it("旧草稿保留直接输入，畸形选项回退，新增多组相机安全恢复", () => {
    const d = restoreCalculation(
      JSON.stringify({
        version: 1,
        active: "data",
        data: {
          fps: 20,
          layout: "independent",
          policy: "unsupported",
          extra: [
            {
              count: 3,
              pixel_format: "Mono8",
              file_mb: 0.5,
              fps: 10,
              resolution_x: 1000,
              resolution_y: 500,
            },
          ],
        },
        motion: { min_exposure: 5 },
      }),
    );
    expect(d.resolution.goal).toBe("direct");
    expect(d.motion.rateMode).toBe("manual");
    expect(d.motion.min_exposure).toBe(5);
    expect(d.data.policy).toBe("all");
    expect(calculationInput(d)).toMatchObject({
      independent: true,
      fps: 20,
      extra: [{ count: 3, file_mb: 0.5 }],
    });
  });
  it("每秒和每分钟的产能输入分开保留，接口按十进制 MB/s 换算", () => {
    const d = structuredClone(defaultCalculation);
    d.active = "motion";
    d.motion.rateMode = "per_second";
    d.motion.pieces_second = 12;
    d.motion.pieces = null;
    d.motion.fps = null;
    expect(calculationInput(d)).toMatchObject({
      plan: { rate: { mode: "per_second", pieces: 12 } },
    });
    d.active = "data";
    d.data.link = "gige25";
    d.data.bandwidth_mbps = null;
    expect(calculationInput(d)).toMatchObject({ bandwidth_mbps: 312.5 });
  });
  it("切换光学模型后仅校核可用条件，未确认景深不可自动带入", () => {
    const d = structuredClone(defaultCalculation);
    d.active = "optics";
    d.optics.method = "telecentric_fov";
    d.optics.coc_px = 1;
    d.optics.f_number = 2;
    d.optics.angle = 0;
    expect(calculationInput(d)).toMatchObject({
      review: { f_number: null, coc_px: null, angle: 0 },
    });
    expect(
      lensValues({
        kind: "lens",
        id: "l",
        model: "a",
        manufacturer: "b",
        origin: "测试",
        specs: {
          image_circle_mm: 14,
          max_sensor_diagonal_mm: 11,
          dof_mm: 20,
          distortion_percent: -0.1,
        },
      }),
    ).toMatchObject({ circle_mm: 11, dof_mm: null, distortion: 0.1 });
  });
});
