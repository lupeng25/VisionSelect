import type { Hardware, Parameters } from "./types";
// 少量固定的小数位数在工作台和整页设备列表中反复使用。
const formatters = new Map<number, Intl.NumberFormat>();
function numberFormat(digits: number) {
  let formatter = formatters.get(digits);
  if (!formatter) {
    formatter = new Intl.NumberFormat("zh-CN", {
      maximumFractionDigits: digits,
    });
    formatters.set(digits, formatter);
  }
  return formatter;
}

export const format = (n: number | null | undefined, digits = 2) =>
  n == null || !Number.isFinite(n)
    ? "—"
    : Math.abs(n) > 0 && Math.abs(n) < 10 ** -digits
      ? Number(n.toPrecision(5)).toString()
      : numberFormat(digits).format(n);
export const spec = (h: Hardware | null | undefined, key: string) => {
  const value = h?.specs[key];
  return value == null || value === ""
    ? ""
    : Array.isArray(value)
      ? value.join(" / ")
      : String(value);
};
export const displayManufacturer = (manufacturer: string) => {
  if (manufacturer === "Hikrobot" || manufacturer === "海康机器人")
    return "海康机器人（Hikrobot）";
  if (manufacturer === "COE") return "Opto Engineering（COE）";
  return manufacturer;
};
export const lensTypeDisplay: Record<string, string> = {
  BiTelecentric: "双远心镜头",
  ObjectTelecentric: "物方远心镜头",
  Telecentric: "远心镜头",
  FixedFocal: "定焦镜头",
  FixedMagnification: "定倍率镜头",
  LineScan: "线扫镜头",
  Zoom: "变倍镜头",
  MicroscopeObjective: "显微物镜",
  TubeLens: "管镜",
  OpticalAssembly: "组合光学组件",
  Unclassified: "类型待核",
};
export const specNumber = (h: Hardware | null | undefined, key: string) => {
  const value = Number(h?.specs[key]);
  const raw = h?.specs[key];
  if (
    (typeof raw !== "number" && typeof raw !== "string") ||
    String(raw).trim() === ""
  )
    return null;
  return Number.isFinite(value) &&
    (value > 0 ||
      (value === 0 && ["wd_tolerance_mm", "telecentricity_deg"].includes(key)))
    ? value
    : null;
};
export function summary(h: Hardware): string {
  if (h.kind === "camera")
    return (
      spec(h, "resolution_x") +
      " × " +
      spec(h, "resolution_y") +
      " px · " +
      spec(h, "pixel_size_um") +
      " μm"
    );
  if (h.kind === "lens") {
    const type = spec(h, "lens_type").toLowerCase();
    const magnification = spec(h, "pmag");
    const catalogMagnification = spec(h, "catalog_magnification");
    const distance = spec(h, "nominal_wd_mm");
    if (type.includes("telecentric") || type.includes("远心"))
      return `远心 ${magnification ? `${magnification}×` : "倍率待确认"} · WD ${distance ? `${distance} mm` : "待确认"}`;
    if (type === "fixedmagnification" && magnification)
      return `定倍率 ${magnification}× · WD ${distance || "待确认"} mm`;
    if (type === "zoom")
      return `变倍镜头 · ${catalogMagnification ? `${catalogMagnification}×` : "倍率范围待确认"}`;
    if (type === "microscopeobjective")
      return `显微物镜 · ${catalogMagnification ? `${catalogMagnification}×` : "倍率待确认"}`;
    if (type === "tubelens" || type === "opticalassembly")
      return `${type === "tubelens" ? "管镜" : "组合光学组件"} · 配置需核对`;
    const focal = spec(h, "focal_length_mm");
    const circle = spec(h, "image_circle_mm");
    if (type === "linescan" && magnification && !focal)
      return `线扫镜头 · ${magnification}× · WD ${distance || "待确认"} mm`;
    if (type === "linescan")
      return `线扫镜头 · ${focal ? `${focal} mm 焦距` : "焦距待确认"}`;
    return focal
      ? `${focal} mm · 像圈 ${circle || "待确认"} mm`
      : "光学规格待确认";
  }
  if (h.kind === "light")
    return (
      (spec(h, "color") || "颜色待确认") +
      " · " +
      spec(h, "active_width_mm") +
      " × " +
      spec(h, "active_height_mm") +
      " mm"
    );
  return spec(h, "technology") || "技术路线待确认";
}
export interface Field {
  key: keyof Parameters;
  title: string;
  unit: string;
  min: number;
  step: number;
  max?: number;
  optional?: boolean;
}
export const fields: Record<string, Field[]> = {
  installation: [
    {
      key: "light_distance",
      title: "光源工作距离",
      unit: "mm",
      min: 0.01,
      step: 1,
      optional: true,
    },
    {
      key: "distance_tolerance",
      title: "镜头安装公差 ±",
      unit: "mm",
      min: 0,
      step: 0.1,
      optional: true,
    },
    {
      key: "light_distance_tolerance",
      title: "光源安装公差 ±",
      unit: "mm",
      min: 0,
      step: 0.1,
      optional: true,
    },
  ],
  target: [
    { key: "width", title: "工件宽度", unit: "mm", min: 0.01, step: 1 },
    { key: "height", title: "工件高度", unit: "mm", min: 0.01, step: 1 },
    { key: "margin", title: "单边装夹余量", unit: "mm", min: 0, step: 0.5 },
    { key: "pixel", title: "像素当量上限", unit: "μm/px", min: 0.001, step: 1 },
    { key: "distance", title: "镜头工作距离", unit: "mm", min: 0.01, step: 10 },
    {
      key: "variation",
      title: "高度变化（峰峰值）",
      unit: "mm",
      min: 0,
      step: 0.5,
    },
  ],
  acquisition: [
    { key: "fps", title: "目标帧率", unit: "fps", min: 0.01, step: 1 },
    { key: "exposure", title: "曝光时间", unit: "μs", min: 0.01, step: 10 },
    { key: "speed", title: "运动速度", unit: "mm/s", min: 0, step: 10 },
    { key: "blur", title: "允许拖影", unit: "px", min: 0.01, step: 0.1 },
  ],
  measured: [
    {
      key: "measured_width",
      title: "实测视场宽度",
      unit: "mm",
      min: 0.01,
      step: 1,
    },
    {
      key: "measured_height",
      title: "实测视场高度",
      unit: "mm",
      min: 0.01,
      step: 1,
    },
  ],
  scanning: [
    { key: "scan_width", title: "所需 X 覆盖", unit: "mm", min: 0.01, step: 1 },
    { key: "z_range", title: "所需 Z 量程", unit: "mm", min: 0.01, step: 1 },
    {
      key: "z_repeat",
      title: "Z 重复精度上限",
      unit: "μm",
      min: 0.001,
      step: 0.1,
    },
    {
      key: "scan_distance",
      title: "实际工作距离（可留空）",
      unit: "mm",
      min: 0.01,
      step: 1,
    },
    {
      key: "scan_length",
      title: "运动扫描长度",
      unit: "mm",
      min: 0.01,
      step: 10,
    },
    {
      key: "interval",
      title: "目标轮廓间距上限",
      unit: "mm",
      min: 0.001,
      step: 0.01,
    },
    {
      key: "scan_speed",
      title: "目标轴速度",
      unit: "mm/s",
      min: 0.01,
      step: 10,
    },
    {
      key: "safety",
      title: "采样裕量系数",
      unit: "",
      min: 0.01,
      max: 1,
      step: 0.05,
    },
  ],
  trigger: [
    { key: "rate", title: "轮廓采样频率", unit: "Hz", min: 0.01, step: 100 },
    {
      key: "scan_exposure",
      title: "曝光时间",
      unit: "μs",
      min: 0.01,
      step: 10,
    },
    { key: "readout", title: "读出与复位余量", unit: "μs", min: 0, step: 1 },
  ],
  encoder: [
    { key: "travel", title: "标定移动距离", unit: "mm", min: 0.001, step: 1 },
    { key: "pulses", title: "标定脉冲数量", unit: "pulse", min: 1, step: 1 },
    {
      key: "per_profile",
      title: "每轮廓脉冲数",
      unit: "pulse",
      min: 1,
      step: 1,
    },
    {
      key: "pulse_rate",
      title: "编码器脉冲频率",
      unit: "Hz",
      min: 0.01,
      step: 100,
    },
  ],
};
export function fieldValid(f: Field, p: Parameters) {
  const value = p[f.key];
  if ((f.optional || f.key === "scan_distance") && value == null) return true;
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= f.min &&
    value <= (f.max ?? 1e8) &&
    (!["pulses", "per_profile"].includes(f.key) || Number.isInteger(value))
  );
}
export function inputError(p: Parameters): string | null {
  for (const f of Object.values(fields).flat()) {
    const value = p[f.key];
    if (!fieldValid(f, p)) {
      if (
        ["pulses", "per_profile"].includes(f.key) &&
        typeof value === "number" &&
        Number.isFinite(value) &&
        !Number.isInteger(value)
      )
        return f.title + "必须为整数。";
      return "请填写有效的" + f.title + "。";
    }
  }
  return null;
}
export const specificationLabels: Record<string, string> = {
  resolution_x: "水平像素 / px",
  resolution_y: "垂直像素 / px",
  pixel_size_um: "像元尺寸 / μm",
  sensor_format: "传感器规格",
  color_mode: "色彩模式",
  pixel_format: "传输像素格式",
  sensor_model: "传感器型号",
  catalog_max_frame_rate: "原厂帧率条件",
  catalog_data_interface: "原厂接口描述",
  catalog_sensor: "原厂传感器描述",
  catalog_spectrum: "原厂光谱描述",
  catalog_pixel_bit_depth: "原厂支持位深",
  shutter_type: "快门类型",
  max_fps: "标称帧率 / fps",
  interface: "数据接口",
  bandwidth_mbps: "目录带宽 / MB/s",
  bandwidth_source: "带宽来源",
  bit_depth: "位深 / bit",
  dynamic_range_db: "动态范围 / dB",
  signal_noise_ratio_db: "信噪比 / dB",
  signal_noise_ratio_condition: "信噪比测量条件",
  unverifiedLegacyDb: "历史 dB 值（含义待核）",
  lens_mount: "镜头接口",
  lens_type: "镜头类型",
  focal_length_mm: "焦距 / mm",
  min_wd_mm: "最小工作距离 / mm",
  image_circle_mm: "像圈 / mm",
  max_sensor_diagonal_mm: "适配靶面对角线 / mm",
  pmag: "远心倍率",
  nominal_wd_mm: "标称工作距离 / mm",
  wd_tolerance_mm: "距离容差 / mm",
  dof_mm: "目录景深 / mm",
  dof_conditions_confirmed: "景深适用条件已确认",
  f_number: "光圈 F 值",
  megapixel_rating: "标称分辨率 / MP",
  distortion_percent: "畸变 / %",
  telecentricity_deg: "远心度 / °",
  object_fov_mm: "物方视场 / mm",
  object_resolution_um: "物方分辨率 / μm",
  catalog_magnification: "原厂倍率原文",
  catalog_sensor_format: "原厂靶面原文",
  catalog_working_distance: "原厂工作距离原文",
  catalog_mount: "原厂接口原文",
  catalog_dof_mm: "原厂条件景深 / mm",
  catalog_resolution_um: "原厂理论分辨率 / μm",
  catalog_distortion: "原厂 TV 失真原文",
  control_interface: "控制接口",
  source_category: "原厂产品分类",
  catalog_list_url: "原厂目录页",
  catalog_list_checked_at: "目录核对日期",
  source_content_ids: "原厂资料编号",
  drawing_2d_url: "原厂 2D 图纸",
  drawing_3d_url: "原厂 3D 图纸",
  voltage_v: "电压 / V",
  power_w: "功率 / W",
  light_type: "光源类型",
  color: "颜色",
  wavelength_nm: "波长 / nm",
  wavelength_status: "波长说明",
  unverifiedCatalogWavelengthNm: "历史目录波长（待核）/ nm",
  mode: "照明模式",
  active_width_mm: "发光面宽 / mm",
  active_height_mm: "发光面高 / mm",
  best_for: "适用场景",
  xFovMinMm: "全量程最小视场 / mm",
  technology: "技术路线",
  series: "系列",
  status: "产品状态",
  referenceDistanceMm: "参考距离 / mm",
  workingDistanceMinMm: "最近工作距离 / mm",
  workingDistanceMaxMm: "最远工作距离 / mm",
  xFovReferenceMm: "参考截面 X 视场 / mm",
  xFovNearMm: "近端 X 视场 / mm",
  xFovFarMm: "远端 X 视场 / mm",
  yFovNearMm: "近端 Y 视场 / mm",
  yFovFarMm: "远端 Y 视场 / mm",
  yFovReferenceMm: "参考截面 Y 视场 / mm",
  zMeasurementRangeMm: "Z 量程 / mm",
  zResolutionUm: "Z 分辨率 / μm",
  zLinearityPercentOfRange: "Z 线性度 / % MR",
  scanRateMinHz: "最低轮廓频率 / Hz",
  zRepeatabilityUm: "Z 重复精度 / μm",
  measurementAccuracyUm: "测量精度 / μm",
  profileDataIntervalUm: "轮廓数据间隔 / μm",
  profilePoints: "轮廓点数",
  scanRateMaxHz: "最高轮廓频率 / Hz",
  frameRateHz: "快照帧率 / Hz",
  catalogRevision: "官方资料版本",
  profileSpecStatus: "线扫几何核实状态",
  profileSpecSource: "线扫规格核对来源",
  profileSpecNote: "量程与视场说明",
  encoderDirectMaxHz: "直连编码器上限（约） / Hz",
  encoderMasterMaxHz: "Master 400 及以上上限（约） / Hz",
  encoderLimitNote: "编码器接线条件",
  encoderLimitSource: "编码器规格依据",
  exposureLimitNote: "曝光范围说明",
  exposureLimitSource: "曝光规格依据",
  encoderRateMaxHz: "编码器频率上限 / Hz",
  requiresExternalMotion: "需要外部运动",
  supportsEncoder: "支持编码器",
  supportsExternalTrigger: "支持外部触发",
  exposureTimeMinUs: "最短曝光 / μs",
  exposureTimeMaxUs: "最长曝光 / μs",
  interfaces: "接口",
  accuracyCondition: "精度适用条件",
  geometryCorrectionNote: "几何规格校正说明",
  geometryCorrectionSource: "几何规格校正依据",
  dataCorrectionNote: "数据核对说明",
  dataCorrectionSource: "数据核对依据",
  laserCorrectionNote: "激光规格核对说明",
  laserCorrectionSource: "激光规格核对依据",
  sourceUrl: "来源链接",
  sourceDate: "来源日期",
  source_url: "来源链接",
  source_date: "来源日期",
  source_content_id: "原厂资料编号",
  official_product_id: "原厂产品编号",
  source_status: "资料核实状态",
  source_page_model: "来源页面实际型号",
  specConflictNote: "规格冲突说明",
  specConflictSource: "规格冲突依据",
  notes: "备注",
  ipRating: "防护等级",
  lightSource: "光源",
  wavelengthNm: "激光波长 / nm",
  materialScenarios: "材质场景",
};
