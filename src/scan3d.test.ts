import { describe, it, expect } from "vitest";
import {
  fromProject,
  initialScan,
  restoreScan,
  scanFields,
  scanSource,
  num,
  speedUnits,
} from "./scan3d";
import type { Parameters } from "./types";
import fixture from "../crates/vision-core/tests/fixtures/scan-plan.json";

describe("线扫轮廓选型", () => {
  it("与 Rust、桌面基准使用相同输入", () => {
    expect(initialScan).toEqual(fixture);
    expect(500 / speedUnits["m/min"]).toBeCloseTo(30);
    expect(500 / speedUnits["m/s"]).toBe(0.5);
    expect(num(0.0001)).not.toBe("0");
    expect(num(undefined)).toBe("待确认");
  });
  it("恢复旧草稿时保留有效参数，隔离无效类型和枚举", () => {
    const input = { width: 125, height: "0", unknown: 3 };
    const saved = restoreScan(
      JSON.stringify({ input, scene: 3, unit: "m/min", frequency: "kHz" }),
    );
    expect(saved.input).toEqual({ ...initialScan, width: 125 });
    expect(saved.unit).toBe("m/min");
    expect(saved.frequency).toBe("kHz");
    for (const v of [
      "{",
      null,
      '{"input":{"solve":"bad"},"scene":3}',
      '{"input":{},"scene":6}',
    ])
      expect(restoreScan(v)).toEqual(restoreScan(null));
  });
  it("按求解目标与触发方式切换输入", () => {
    const encoder = { ...initialScan, trigger: "encoder", solve: "time" };
    expect(scanFields(encoder)[2]).toEqual([
      "time_ms",
      "interval",
      "length",
      "safety",
    ]);
    expect(scanFields(encoder)[3]).toEqual([
      "travel",
      "pulses",
      "divider",
      "pulse_hz",
    ]);
    expect(scanFields({ ...encoder, mechanical: true })[3]).toContain(
      "multiplier",
    );
    expect(scanFields({ ...encoder, features: false })[1]).toContain("x_um");
    expect(scanFields({ ...initialScan, output: "custom" })[5]).toContain(
      "bytes",
    );
  });
  it("按总宽与基准面上下范围回填，不重复加余量", () => {
    const p = {
      scan_width: 110,
      scan_distance: 150,
      z_range: 44,
      trigger: "encoder",
      per_profile: 5,
      pulse_rate: 10000,
      scan_limits: { above: 37, below: 7, x_um: 20, motion: 0.01 },
    } as Parameters;
    expect(fromProject(p, null)).toMatchObject({
      width: 110,
      side: 0,
      top: 0,
      height: 37,
      bottom: 7,
      divider: 5,
      pulse_hz: 10000,
      features: false,
      x_um: 20,
      motion: 0.01,
    });
    expect(fromProject({ ...p, z_range: 30 }, null)).toMatchObject({
      height: 30,
      bottom: 0,
    });
  });
  it("仅展示可核对的网页来源", () => {
    const source = (v: string) => scanSource({ specs: { sourceUrl: v } });
    expect(source("https://example.test/spec")).toBe(
      "https://example.test/spec",
    );
    for (const v of ["javascript:void(0)", "file:///test", "", "相机"])
      expect(source(v)).toBeNull();
  });
});
