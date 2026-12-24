import type { Hardware, Parameters, Evaluation } from "./types";
export const SCAN_KEY = "visionselect.scan.v1";
export const scenes = [
  "视场与量程",
  "采样与精度",
  "速度与轮廓频率",
  "编码器与触发",
  "曝光与运动",
  "数据与节拍",
];
export const initialScan = {
  width: 100,
  side: 5,
  height: 30,
  top: 5,
  bottom: 5,
  tolerance: 0,
  distance: 150 as number | null,
  features: true,
  dx: 0.2,
  dy: 0.3,
  dz: 0.05,
  nx: 4,
  ny: 3,
  x_um: 50,
  interval: 0.1,
  z_repeat: 5,
  z_resolution: null as number | null,
  linearity: null as number | null,
  repeat_factor: null as number | null,
  solve: "rate",
  speed: 500,
  hz: 5000,
  operating_hz: null as number | null,
  length: 300,
  time_ms: 600,
  safety: 0.8,
  trigger: "free",
  mechanical: false,
  travel: 100,
  pulses: 10000,
  ppr: 2500,
  multiplier: 4,
  diameter: 50,
  ratio: 1,
  divider: null as number | null,
  pulse_hz: null as number | null,
  exposure: 40,
  readout: 10,
  motion: 0.02,
  points: 3200,
  output: "both",
  bytes: 3,
  aux_ms: 200,
  hours: 8,
  save_percent: 100,
  storage_gb: 1000,
  link_mbps: 1000,
};
export type Scan = typeof initialScan;
export type ScanKey = keyof Scan;
export interface Plan {
  width: number;
  range: number;
  near: number | null;
  far: number | null;
  above: number;
  below: number;
  x_um: number;
  interval: number;
  z_repeat: number;
  required_points: number;
  pitch: number;
  speed: number;
  min_hz: number;
  recommended: number;
  hz: number;
  lines: number;
  required: number;
  suggested_lines: number;
  scan_ms: number;
  step: number;
  suggested_divider: number;
  divider: number;
  pulse_hz: number;
  expected_pulse: number;
  period: number;
  budget: number;
  motion_budget: number;
  max_exposure: number;
  displacement: number;
  line_bytes: number;
  mbps: number;
  part_mb: number;
  load: number;
  cycle: number;
  per_min: number;
  hourly: number;
  daily: number;
  days: number;
  patch: Partial<Parameters>;
  evaluation?: Evaluation;
  camera_speed?: number | null;
  notes: string[];
  issues: string[];
}
export function fromProject(p: Parameters, camera: Hardware | null): Scan {
  const l = p.scan_limits;
  const known =
    l?.above != null &&
    l.below != null &&
    Math.abs(l.above + l.below - p.z_range) < 1e-6;
  const points = Number(camera?.specs.profilePoints);
  return {
    ...initialScan,
    width: p.scan_width,
    side: 0,
    height: known ? l.above! : p.z_range,
    top: 0,
    bottom: known ? l.below! : 0,
    distance: p.scan_distance,
    features: false,
    x_um: l?.x_um ?? initialScan.x_um,
    interval: p.interval,
    z_repeat: p.z_repeat,
    z_resolution: l?.z_resolution ?? null,
    linearity: l?.linearity ?? null,
    speed: p.scan_speed,
    length: p.scan_length,
    hz: p.rate,
    operating_hz: p.trigger === "encoder" ? null : p.rate,
    safety: p.safety,
    trigger: p.trigger,
    travel: p.travel,
    pulses: p.pulses,
    divider: p.trigger === "encoder" ? p.per_profile : null,
    pulse_hz: p.trigger === "encoder" ? p.pulse_rate : null,
    motion: l?.motion ?? initialScan.motion,
    exposure: p.scan_exposure,
    readout: p.readout,
    points: points > 0 ? points : initialScan.points,
  };
}
export const speedUnits: Record<string, number> = {
  "mm/s": 1,
  "m/s": 1000,
  "m/min": 1000 / 60,
};
export function restoreScan(text: string | null) {
  const defaults = {
    input: initialScan,
    scene: 0,
    unit: "mm/s",
    frequency: "Hz",
  };
  try {
    const v = JSON.parse(text ?? "null");
    if (!v || !v.input || !Number.isInteger(v.scene) || !scenes[v.scene])
      return defaults;
    const input = { ...initialScan };
    for (const k of Object.keys(input) as ScanKey[]) {
      const val = v.input[k];
      if (
        input[k] === null
          ? val === null || Number.isFinite(val)
          : typeof val === typeof input[k]
      )
        Object.assign(input, { [k]: val });
    }
    if (
      !["rate", "time", "pitch", "speed"].includes(input.solve) ||
      !["free", "external", "encoder"].includes(input.trigger) ||
      !["height", "intensity", "both", "xyz", "xyzi", "custom"].includes(
        input.output,
      )
    )
      return defaults;
    return {
      input,
      scene: Number(v.scene),
      unit: Object.hasOwn(speedUnits, v.unit) ? String(v.unit) : "mm/s",
      frequency: v.frequency === "kHz" ? "kHz" : "Hz",
    };
  } catch {
    return defaults;
  }
}
export const num = (v: number | null | undefined, d = 3) =>
  v == null || !Number.isFinite(v)
    ? "待确认"
    : Math.abs(v) > 0 && Math.abs(v) < 10 ** -d
      ? v.toExponential(2)
      : String(+v.toFixed(d));
export function scanSource(camera: Pick<Hardware, "specs">, field?: string) {
  const link = String(
    field
      ? (camera.specs[field] ?? "")
      : (camera.specs.profileSpecSource ??
          camera.specs.sourceUrl ??
          camera.specs.source_url ??
          ""),
  );
  try {
    const url = new URL(link);
    return ["https:", "http:"].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}
export function scanFields(i: Scan): ScanKey[][] {
  return [
    ["width", "side", "height", "top", "bottom", "tolerance", "distance"],
    [
      ...(i.features
        ? ["dx", "nx", "dy", "ny", "dz", "repeat_factor"]
        : ["x_um", "interval"]),
      ...(!i.features || i.repeat_factor == null ? ["z_repeat"] : []),
      "z_resolution",
      "linearity",
    ],
    [
      ...(i.solve === "time"
        ? ["time_ms"]
        : i.solve !== "speed"
          ? ["speed"]
          : []),
      ...(["speed", "pitch"].includes(i.solve)
        ? ["hz"]
        : ["interval", ...(i.trigger !== "encoder" ? ["operating_hz"] : [])]),
      ...(i.solve === "speed" ? ["interval"] : []),
      "length",
      "safety",
    ],
    i.trigger === "encoder"
      ? [
          ...(i.mechanical
            ? ["ppr", "multiplier", "diameter", "ratio"]
            : ["travel", "pulses"]),
          "divider",
          "pulse_hz",
        ]
      : [],
    ["exposure", "readout", "motion"],
    [
      "points",
      ...(i.output === "custom" ? ["bytes"] : []),
      "aux_ms",
      "link_mbps",
      "hours",
      "save_percent",
      "storage_gb",
    ],
  ] as ScanKey[][];
}
export const labels: Partial<Record<ScanKey, [string, string]>> = {
  width: ["工件宽度", "mm"],
  side: ["单边余量", "mm"],
  height: ["工件高度差", "mm"],
  top: ["上方余量", "mm"],
  bottom: ["下方余量", "mm"],
  tolerance: ["安装公差 ±", "mm"],
  distance: ["基准面工作距离", "mm"],
  dx: ["最小特征宽度 X", "mm"],
  nx: ["横向采样点数", "点"],
  dy: ["最小特征长度 Y", "mm"],
  ny: ["纵向采样条数", "条"],
  dz: ["最小高度差 Z", "mm"],
  repeat_factor: ["重复精度估算系数", "倍"],
  x_um: ["X 数据间隔上限", "μm"],
  interval: ["Y 间距上限", "mm"],
  z_repeat: ["Z 重复精度上限", "μm"],
  z_resolution: ["Z 分辨率上限", "μm"],
  linearity: ["Z 线性度上限", "% MR"],
  speed: ["运动速度", "mm/s"],
  hz: ["轮廓频率", "Hz"],
  operating_hz: ["设定运行频率", "Hz"],
  length: ["扫描长度", "mm"],
  time_ms: ["目标扫描时间", "ms"],
  safety: ["采样裕量系数", ""],
  travel: ["标定移动距离", "mm"],
  pulses: ["标定脉冲数", "脉冲"],
  ppr: ["编码器每转脉冲", "PPR"],
  multiplier: ["倍频方式", ""],
  diameter: ["测量轮直径", "mm"],
  ratio: ["传动比", ""],
  divider: ["每轮廓脉冲数", "脉冲"],
  pulse_hz: ["实测脉冲频率", "Hz"],
  exposure: ["曝光时间", "μs"],
  readout: ["读出与复位余量", "μs"],
  motion: ["允许运动位移", "mm"],
  points: ["单轮廓点数", "点"],
  bytes: ["每点字节数", "B"],
  aux_ms: ["单件辅助时间", "ms"],
  link_mbps: ["链路带宽", "Mb/s"],
  hours: ["每天工作时长", "h"],
  save_percent: ["保存比例", "%"],
  storage_gb: ["可用存储", "GB"],
};
export const statusNames = {
  passed: "通过",
  unknown: "待确认",
  failed: "冲突",
  not_applicable: "不适用",
};
export type Metric = [string, number | null | undefined, string];
export function metrics(s: number, r: Plan, i: Scan): Metric[] {
  switch (s) {
    case 0:
      return [
        ["最小 X 视场", r.width, "mm"],
        ["最小 Z 量程", r.range, "mm"],
        ["最近测量面", r.near, "mm"],
        ["最远测量面", r.far, "mm"],
        [
          "安装距离下限",
          i.distance == null ? null : i.distance - i.tolerance,
          "mm",
        ],
        [
          "安装距离上限",
          i.distance == null ? null : i.distance + i.tolerance,
          "mm",
        ],
      ];
    case 1:
      return [
        ["X 数据间隔上限", r.x_um, "μm"],
        ["Y 间距上限", r.interval, "mm"],
        ["理论轮廓点数", r.required_points, "点"],
        ["Z 重复精度上限", r.z_repeat, "μm"],
        ["Z 分辨率上限", i.z_resolution, "μm"],
        ["Z 线性度上限", i.linearity, "% MR"],
      ];
    case 2:
      return [
        ["最低轮廓频率", r.min_hz, "Hz"],
        ["建议轮廓频率", r.recommended, "Hz"],
        ["运行频率", r.hz, "Hz"],
        ["运动速度", r.speed, "mm/s"],
        ["实际 Y 间距", r.pitch, "mm"],
        ["最低轮廓数", r.required, "条"],
        ["建议轮廓数", r.suggested_lines, "条"],
        ["扫描时间", r.scan_ms, "ms"],
        ...(r.evaluation
          ? [["标称频率下速度上限", r.camera_speed, "mm/s"] as Metric]
          : []),
      ];
    case 3:
      return i.trigger !== "encoder"
        ? [
            ["运行轮廓频率", r.hz, "Hz"],
            ["实际 Y 间距", r.pitch, "mm"],
            ["运动速度", r.speed, "mm/s"],
            ["轮廓周期", r.period, "μs"],
          ]
        : [
            ["每脉冲移动", r.step, "mm"],
            ["允许最大分频", r.suggested_divider, "脉冲"],
            ["实际每轮廓脉冲", r.divider, "脉冲"],
            ["实际 Y 间距", r.pitch, "mm"],
            ["理论输入频率", r.expected_pulse, "Hz"],
            ["使用输入频率", r.pulse_hz, "Hz"],
            ["相机触发频率", r.hz, "Hz"],
          ];
    case 4:
      return [
        ["建议曝光上限", r.max_exposure, "μs"],
        ["曝光运动位移", r.displacement, "mm"],
        ["轮廓周期", r.period, "μs"],
        ["串行曝光预算", r.budget, "μs"],
        ["运动约束上限", r.motion_budget, "μs"],
        ["周期剩余", r.budget - i.exposure, "μs"],
      ];
    default:
      return [
        ["峰值数据流", r.mbps, "MB/s"],
        ["单件数据量", r.part_mb, "MB"],
        ["单轮廓数据", r.line_bytes / 1000, "KB"],
        ["链路负载", r.load, "%"],
        ["轮廓数", r.lines, "条"],
        ["扫描时间", r.scan_ms, "ms"],
        ["总节拍", r.cycle, "ms"],
        ["理论产能", r.per_min, "件/min"],
        ["每小时保存", r.hourly, "GB"],
        ["每日保存", r.daily, "GB"],
        ["可保存", r.days, "天"],
      ];
  }
}
