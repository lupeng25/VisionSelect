import type { Parameters, Hardware } from "./types";
import { fields, format, specNumber } from "./format";

export function formatCalculation(value: number | null, digits: number) {
  if (
    value !== null &&
    Number.isFinite(value) &&
    value !== 0 &&
    Math.abs(value) < 10 ** -digits
  )
    return value.toExponential(2);
  return format(value, digits);
}

export function calculationApplyError(patch: CalculationPatch): string | null {
  for (const [key, value] of Object.entries(patch)) {
    const field = Object.values(fields)
      .flat()
      .find((f) => f.key === key);
    if (
      field &&
      (typeof value !== "number" ||
        !Number.isFinite(value) ||
        value < field.min ||
        value > (field.max ?? 1e8))
    )
      return `工作台的${field.title}需在 ${format(field.min, 6)} 到 ${format(field.max ?? 1e8, 0)} ${field.unit} 之间；此结果仍可用于独立计算。`;
  }
  return null;
}

export type CalculationKind = "resolution" | "optics" | "motion" | "data";
export type OpticalMethod =
  "fov" | "focal" | "distance" | "telecentric_fov" | "magnification";
export const calculationKinds: CalculationKind[] = [
  "resolution",
  "optics",
  "motion",
  "data",
];
export const opticalMethods: { value: OpticalMethod; label: string }[] = [
  { value: "fov", label: "已知焦距、工作距离 → 求视场" },
  { value: "focal", label: "已知视场、工作距离 → 求焦距" },
  { value: "distance", label: "已知视场、焦距 → 求工作距离" },
  { value: "telecentric_fov", label: "已知远心倍率 → 求视场" },
  { value: "magnification", label: "已知视场 → 求远心倍率" },
];
export const pixelFormats = [
  "Mono8",
  "Mono10",
  "Mono12",
  "Mono16",
  "Mono10p",
  "Mono12p",
  "BayerRG8",
  "BayerBG8",
  "BayerGB8",
  "BayerGR8",
  "BayerRG10",
  "BayerRG12",
  "BayerBG10p",
  "BayerBG12p",
  "RGB8Packed",
  "BGR8Packed",
  "BayerRG10p",
  "BayerRG12p",
  "RGB8",
  "BGR8",
];
type Numeric = number | null;
interface SensorDraft {
  resolution_x: Numeric;
  resolution_y: Numeric;
  pixel_size_um: Numeric;
}
export const options = {
  goal: {
    direct: "直接指定像素当量",
    defect: "缺陷检测",
    measurement: "尺寸测量",
    position: "定位引导",
  },
  rateMode: {
    manual: "直接输入速度和帧率",
    conveyor: "输送带速度（m/min）",
    per_minute: "按产能（件/分钟）",
    per_second: "按产能（件/秒）",
  },
  layout: { shared: "所有相机共享链路", independent: "每台独立链路" },
  period: { duration: "连续记录", daily: "每日运行与留存天数" },
  policy: { all: "全部保存", ng: "仅保存 NG", sample: "按帧抽样" },
  link: {
    custom: "自定义带宽",
    gige: "GigE · 1 Gbit/s",
    gige25: "2.5GigE",
    gige5: "5GigE",
    gige10: "10GigE",
    usb3: "USB 3.0 · 5 Gbit/s",
  },
};
export const links: Record<
  Exclude<keyof typeof options.link, "custom">,
  number
> = { gige: 125, gige25: 312.5, gige5: 625, gige10: 1250, usb3: 625 };
export interface StreamDraft {
  resolution_x: Numeric;
  resolution_y: Numeric;
  pixel_format: string;
  fps: Numeric;
  count: Numeric;
  file_mb: Numeric;
}
export interface CalculationDraft {
  version: 1;
  active: CalculationKind;
  resolution: SensorDraft & {
    object_width: Numeric;
    object_height: Numeric;
    margin: Numeric;
    pixel_limit: Numeric;
    goal: keyof typeof options.goal;
    size_mm: Numeric;
    pixels: Numeric;
  };
  optics: SensorDraft & {
    method: OpticalMethod;
    focal_mm: Numeric;
    distance_mm: Numeric;
    fov_width: Numeric;
    fov_height: Numeric;
    magnification: Numeric;
    wd_min: Numeric;
    wd_max: Numeric;
    nominal_wd: Numeric;
    circle_mm: Numeric;
    lp_mm: Numeric;
    height_range: Numeric;
    dof_mm: Numeric;
    f_number: Numeric;
    coc_px: Numeric;
    distortion: Numeric;
    distortion_max: Numeric;
    angle: Numeric;
    angle_max: Numeric;
  };
  motion: {
    sampling_um: Numeric;
    rateMode: keyof typeof options.rateMode;
    metres_min: Numeric;
    pitch_mm: Numeric;
    pieces: Numeric;
    pieces_second: Numeric;
    shots: Numeric;
    min_exposure: Numeric;
    max_fps: Numeric;
    flash_us: Numeric;
    speed: Numeric;
    exposure: Numeric;
    blur: Numeric;
    fps: Numeric;
  };
  data: StreamDraft & {
    extra: StreamDraft[];
    link: keyof typeof options.link;
    layout: keyof typeof options.layout;
    period: keyof typeof options.period;
    policy: keyof typeof options.policy;
    hours: Numeric;
    days: Numeric;
    percent: Numeric;
    every: Numeric;
    disk_mbps: Numeric;
    duration_seconds: Numeric;
    bandwidth_mbps: Numeric;
    utilization_percent: Numeric;
  };
}
export type CalculationPatch = Partial<
  Pick<
    Parameters,
    | "width"
    | "height"
    | "margin"
    | "pixel"
    | "distance"
    | "speed"
    | "exposure"
    | "blur"
    | "fps"
    | "pixel_format"
  >
>;
export interface CalculationMetric {
  key: string;
  label: string;
  value: number | null;
  other: number | null;
  unit: string;
  digits: number;
}
export interface CalculationGeometry {
  width: number;
  height: number;
  required_width: number | null;
  required_height: number | null;
}
export interface CalculationResult {
  status: "passed" | "failed" | "unknown" | "neutral";
  summary: string;
  metrics: CalculationMetric[];
  formulas: string[];
  notes: string[];
  geometry: CalculationGeometry | null;
  apply: CalculationPatch;
  apply_description: string;
}
export const CALCULATION_KEY = "visionselect.calculator-2d.v1";
export const defaultCalculation: CalculationDraft = {
  version: 1,
  active: "resolution",
  resolution: {
    object_width: 20,
    object_height: 15,
    margin: 2,
    pixel_limit: 15,
    goal: "direct",
    size_mm: 0.1,
    pixels: 4,
    resolution_x: 2448,
    resolution_y: 2048,
    pixel_size_um: 3.45,
  },
  optics: {
    method: "fov",
    resolution_x: 2448,
    resolution_y: 2048,
    pixel_size_um: 3.45,
    focal_mm: 25,
    distance_mm: 300,
    fov_width: 100,
    fov_height: 80,
    magnification: 0.3,
    wd_min: null,
    wd_max: null,
    nominal_wd: null,
    circle_mm: null,
    lp_mm: null,
    height_range: null,
    dof_mm: null,
    f_number: null,
    coc_px: null,
    distortion: null,
    distortion_max: null,
    angle: null,
    angle_max: null,
  },
  motion: {
    rateMode: "manual",
    metres_min: 60,
    pitch_mm: 100,
    pieces: 600,
    pieces_second: 10,
    shots: 1,
    min_exposure: null,
    max_fps: null,
    flash_us: null,
    sampling_um: 10,
    speed: 100,
    exposure: 50,
    blur: 1,
    fps: 30,
  },
  data: {
    resolution_x: 2448,
    resolution_y: 2048,
    pixel_format: "Mono8",
    fps: 30,
    duration_seconds: 60,
    count: 1,
    extra: [],
    file_mb: null,
    link: "custom",
    layout: "shared",
    period: "duration",
    policy: "all",
    hours: 8,
    days: 1,
    percent: 1,
    every: 10,
    disk_mbps: null,
    bandwidth_mbps: 125,
    utilization_percent: 80,
  },
};

// 仅恢复既有字段；无效草稿不会阻止主程序启动。
export function restoreCalculation(text: string | null): CalculationDraft {
  const result = structuredClone(defaultCalculation);
  if (!text) return result;
  try {
    const parsed = JSON.parse(text);
    if (parsed?.version !== 1) return result;
    if (calculationKinds.includes(parsed.active)) result.active = parsed.active;
    for (const kind of calculationKinds) {
      const section = result[kind] as unknown as Record<
        string,
        Numeric | string
      >;
      for (const key of Object.keys(section)) {
        const value: unknown = parsed[kind]?.[key];
        if (
          (typeof section[key] === "number" || section[key] === null) &&
          (value === null ||
            (typeof value === "number" && Number.isFinite(value)))
        )
          section[key] = value;
        if (
          Object.hasOwn(options, key) &&
          typeof value === "string" &&
          Object.hasOwn(options[key as keyof typeof options], value)
        )
          section[key] = value;
      }
    }
    if (Array.isArray(parsed.data?.extra)) {
      result.data.extra = parsed.data.extra
        .slice(0, 15)
        .filter((x: unknown) => x && typeof x === "object")
        .map((x: Record<string, unknown>) => {
          const n = (key: string) =>
            typeof x[key] === "number" && Number.isFinite(x[key])
              ? x[key]
              : null;
          return {
            count: n("count"),
            file_mb: n("file_mb"),
            resolution_x: n("resolution_x"),
            resolution_y: n("resolution_y"),
            fps: n("fps"),
            pixel_format:
              typeof x.pixel_format === "string" &&
              pixelFormats.includes(x.pixel_format)
                ? x.pixel_format
                : "",
          };
        });
    }
    if (opticalMethods.some((m) => m.value === parsed.optics?.method))
      result.optics.method = parsed.optics.method;
    if (pixelFormats.includes(parsed.data?.pixel_format))
      result.data.pixel_format = parsed.data.pixel_format;
  } catch {
    /* 保留可编辑的默认参数。 */
  }
  return result;
}

// 草稿保留上次输入，发给 Rust 的请求只包含当前模式所需的条件。
export function calculationInput(draft: CalculationDraft) {
  const kind = draft.active;
  switch (kind) {
    case "resolution": {
      const { goal, size_mm, pixels, ...base } = draft.resolution;
      return {
        ...base,
        kind,
        sampling_goal:
          goal === "direct" ? null : { mode: goal, size_mm, pixels },
      };
    }
    case "optics": {
      const {
        method,
        resolution_x,
        resolution_y,
        pixel_size_um,
        focal_mm,
        distance_mm,
        fov_width,
        fov_height,
        magnification,
        ...constraints
      } = draft.optics;
      const tele = method === "telecentric_fov" || method === "magnification";
      const review = tele
        ? { ...constraints, f_number: null, coc_px: null }
        : { ...constraints, nominal_wd: null, angle: null, angle_max: null };
      return {
        kind,
        method,
        resolution_x,
        resolution_y,
        pixel_size_um,
        focal_mm,
        distance_mm,
        fov_width,
        fov_height,
        magnification,
        review: Object.values(review).some((x) => x != null) ? review : null,
      };
    }
    case "motion": {
      const {
        rateMode: mode,
        metres_min,
        pieces,
        pieces_second,
        pitch_mm,
        shots,
        min_exposure,
        max_fps,
        flash_us,
        ...base
      } = draft.motion;
      const rate =
        mode === "manual"
          ? { mode }
          : {
              mode,
              metres_min,
              pieces: mode === "per_second" ? pieces_second : pieces,
              pitch_mm,
              shots,
            };
      return {
        kind,
        ...base,
        ...(mode === "manual" ? {} : { speed: 0, fps: 0 }),
        plan: { rate, min_exposure, max_fps, flash_us },
      };
    }
    case "data": {
      const {
        link,
        period,
        policy,
        layout,
        hours,
        days,
        percent,
        every,
        ...base
      } = draft.data;
      return {
        kind,
        ...base,
        bandwidth_mbps: link === "custom" ? base.bandwidth_mbps : links[link],
        independent: layout === "independent",
        policy: { mode: policy, percent, every },
        schedule: period === "daily" ? { hours, days } : null,
      };
    }
  }
}

export function lensValues(lens: Hardware) {
  const diameters = ["image_circle_mm", "max_sensor_diagonal_mm"]
    .map((key) => specNumber(lens, key))
    .filter((v): v is number => v !== null);
  const distortion = lens.specs.distortion_percent;
  return {
    circle_mm: diameters.length ? Math.min(...diameters) : null,
    nominal_wd: specNumber(lens, "nominal_wd_mm"),
    f_number: specNumber(lens, "f_number"),
    distortion:
      (typeof distortion === "number" || typeof distortion === "string") &&
      String(distortion).trim() !== "" &&
      Number.isFinite(Number(distortion))
        ? Math.abs(Number(distortion))
        : null,
    angle: specNumber(lens, "telecentricity_deg"),
    dof_mm:
      lens.specs.dof_conditions_confirmed === true
        ? specNumber(lens, "dof_mm")
        : null,
    lp_mm: null,
  };
}

export function candidateRanges(
  draft: CalculationDraft,
  result: CalculationResult,
) {
  const metric = (key: string) => result.metrics.find((m) => m.key === key);
  const ranges: Record<string, { min: string; max: string }> = {};
  if (draft.active === "resolution") {
    const minimum = metric("minimum_resolution");
    if (!minimum?.value || !minimum.other) return null;
    ranges.resolution_x = { min: String(minimum.value), max: "" };
    ranges.resolution_y = { min: String(minimum.other), max: "" };
  } else if (draft.active === "optics") {
    const optics = draft.optics;
    const tele =
      optics.method === "magnification" || optics.method === "telecentric_fov";
    const inverse =
      optics.method === "focal" || optics.method === "magnification";
    const value = tele
      ? metric("magnification")?.value
      : inverse
        ? metric("focal")?.value
        : optics.focal_mm;
    const circle = metric("image_circle")?.value;
    if (!value || !circle) return null;
    const nominal = String(Number(value.toPrecision(12)));
    ranges[tele ? "pmag" : "focal_length_mm"] = {
      min: inverse ? "" : nominal,
      max: nominal,
    };
    ranges.usable_diagonal_mm = {
      min: String(Number(circle.toPrecision(12))),
      max: "",
    };
  } else return null;
  return ranges;
}
