// 内置硬件全量静态核对：仅生成候选清单，不把缺资料或数学异常直接判作官网证实错误。
import { readFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const data = path.join(root, "resources", "data");
const output = path.join(root, ".codex_tmp", "hardware-full-audit", "report.json");
const reviewSheet = path.join(root, ".codex_tmp", "hardware-full-audit", "全库硬件核对明细.csv");

function parseCsv(text) {
  const rows = [];
  let cells = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      if (quoted && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = !quoted;
    } else if (c === "," && !quoted) {
      cells.push(cell);
      cell = "";
    } else if ((c === "\n" || c === "\r") && !quoted) {
      if (c === "\r" && text[i + 1] === "\n") i++;
      cells.push(cell);
      if (cells.some((value) => value !== "")) rows.push(cells);
      cells = [];
      cell = "";
    } else cell += c;
  }
  if (quoted) throw new Error("CSV 引号未闭合");
  cells.push(cell);
  if (cells.some((value) => value !== "")) rows.push(cells);
  const [headers, ...values] = rows;
  return values.map((row, index) => {
    if (row.length !== headers.length)
      throw new Error(`CSV 第 ${index + 2} 行列数不符`);
    return Object.fromEntries(headers.map((header, column) => [header, row[column]]));
  });
}

const readCsv = async (name) =>
  parseCsv((await readFile(path.join(data, name), "utf8")).replace(/^\uFEFF/, ""));
const datasets = [
  ["camera", "cameras.csv"],
  ["camera", "verified_cameras_20260928.csv"],
  ["camera", "hikrobot_cameras_20260928.csv"],
  ["camera", "daheng_cameras_20260928.csv"],
  ["lens", "lenses.csv"],
  ["lens", "canrill_lenses.csv"],
  ["lens", "mvotem_lenses.csv"],
  ["lens", "guiguang_lenses.csv"],
  ["light", "lights.csv"],
  ["camera", "cameras_20261223.csv"],
  ["lens", "lenses_20261223.csv"],
  ["light", "lights_20261223.csv"],
];
const devices = [];
for (const [kind, file] of datasets)
  for (const specs of await readCsv(file)) devices.push({ kind, file, specs });
for (const file of ["three_d_cameras.json", "verified_three_d_20260928.json", "three_d_20261223.json"]) {
  const document = JSON.parse(await readFile(path.join(data, file), "utf8"));
  if (document.schemaVersion !== 1 || !Array.isArray(document.cameras))
    throw new Error(`${file}：3D 数据结构不受支持`);
  for (const specs of document.cameras)
    devices.push({ kind: "three_d", file, specs });
}

const num = (value) => {
  if (value == null || String(value).trim() === "") return null;
  const result = Number(value);
  return Number.isFinite(result) ? result : null;
};
const positive = (value) => {
  const n = num(value);
  return n != null && n > 0 ? n : null;
};
const counts = { camera: 0, lens: 0, light: 0, three_d: 0 };
const names = new Map();
const byRule = new Map();
const byVendor = new Map();
const records = [];
const find = (findings, rule, field, details) => {
  findings.push({ rule, field, details });
  byRule.set(rule, (byRule.get(rule) ?? 0) + 1);
};

for (const { kind, file, specs } of devices) {
  const manufacturer = String(specs.manufacturer ?? "").trim();
  const model = String(specs.model ?? "").trim();
  const findings = [];
  counts[kind]++;
  const vendorKey = `${kind}:${manufacturer}`;
  byVendor.set(vendorKey, (byVendor.get(vendorKey) ?? 0) + 1);
  if (!manufacturer || !model) find(findings, "缺少厂家或型号", "model", "关键身份字段为空");
  const identity = `${kind}:${manufacturer.toLocaleLowerCase()}:${model.toLocaleLowerCase()}`;
  if (names.has(identity))
    find(findings, "厂家型号重复", "model", `与 ${names.get(identity)} 重复`);
  else names.set(identity, file);

  if (kind === "camera") {
    for (const field of ["resolution_x", "resolution_y", "pixel_size_um", "max_fps"])
      if (!positive(specs[field]))
        find(findings, "相机核心规格缺失", field, String(specs[field] ?? ""));
    for (const field of ["color_mode", "shutter_type", "interface", "lens_mount"])
      if (!specs[field] || /^(unknown|n\/a)$/i.test(String(specs[field]).trim()))
        find(findings, "相机枚举待核", field, String(specs[field] ?? ""));
    const x = positive(specs.resolution_x);
    const y = positive(specs.resolution_y);
    const fps = positive(specs.max_fps);
    const bandwidth = positive(specs.bandwidth_mbps);
    if (x && y && fps && bandwidth) {
      const minimum = (x * y * fps) / 1_000_000;
      if (minimum > bandwidth * 1.05)
        find(findings, "带宽口径待核", "bandwidth_mbps", `Mono8 最低 ${minimum.toFixed(1)} MB/s；目录 ${bandwidth} MB/s`);
    }
    if (manufacturer === "Daheng Imaging" && positive(specs.dynamic_range_db))
      find(findings, "大恒旧 dB 字段待核", "dynamic_range_db", String(specs.dynamic_range_db));
  } else if (kind === "lens") {
    if (!specs.lens_type || specs.lens_type === "Unclassified")
      find(findings, "镜头类型待核", "lens_type", String(specs.lens_type ?? ""));
    if (!positive(specs.focal_length_mm) && !positive(specs.pmag))
      find(findings, "镜头核心光学量缺失", "focal_length_mm/pmag", "焦距与倍率均无正值");
    const circle = positive(specs.image_circle_mm);
    const maximum = positive(specs.max_sensor_diagonal_mm);
    if (circle && maximum && circle + 0.001 < maximum)
      find(findings, "像圈与适配靶面矛盾", "image_circle_mm", `像圈 ${circle} mm < 标称适配对角线 ${maximum} mm`);
    if (specs.lens_type?.includes("Telecentric") && !positive(specs.pmag))
      find(findings, "远心倍率待核", "pmag", String(specs.pmag ?? ""));
  } else if (kind === "light") {
    const wavelength = positive(specs.wavelength_nm);
    const color = String(specs.color ?? "").toLowerCase();
    if (!wavelength)
      find(findings, "光源单值波长缺失或不适用", "wavelength_nm", String(specs.wavelength_nm ?? ""));
    if (wavelength && /white|rgb|multi|白|彩/.test(color))
      find(findings, "白光或多色光源填单值波长", "wavelength_nm", `${specs.color}: ${wavelength} nm`);
    const bands = [
      [/^red$|红/, 600, 760],
      [/^green$|绿/, 490, 580],
      [/^blue$|蓝/, 400, 510],
      [/^uv$|紫外/, 100, 420],
      [/^(ir|nir)$|红外/, 700, 2500],
    ];
    for (const [name, min, max] of bands)
      if (wavelength && name.test(color) && (wavelength < min || wavelength > max))
        find(findings, "颜色波段待核", "wavelength_nm", `${specs.color}: ${wavelength} nm；宽松参考区间 ${min}–${max} nm`);
    for (const field of ["active_width_mm", "active_height_mm"])
      if (num(specs[field]) != null && num(specs[field]) < 0)
        find(findings, "尺寸负值", field, String(specs[field]));
  } else {
    if (!specs.technology) find(findings, "3D 技术类型缺失", "technology", "");
    if (!specs.sourceUrl) find(findings, "3D 来源缺失", "sourceUrl", "");
    const nearDistance = positive(specs.workingDistanceMinMm);
    const farDistance = positive(specs.workingDistanceMaxMm);
    const referenceDistance = positive(specs.referenceDistanceMm);
    if (nearDistance && farDistance && nearDistance > farDistance)
      find(findings, "工作距离顺序矛盾", "workingDistanceMinMm", `${nearDistance} > ${farDistance} mm`);
    if (referenceDistance && nearDistance && farDistance &&
      (referenceDistance < nearDistance || referenceDistance > farDistance))
      find(findings, "参考距离超出工作区间", "referenceDistanceMm", `${referenceDistance} mm；区间 ${nearDistance}–${farDistance} mm`);
    const nearFov = positive(specs.xFovNearMm);
    const referenceFov = positive(specs.xFovReferenceMm);
    const farFov = positive(specs.xFovFarMm);
    if (nearFov && farFov && referenceFov &&
      !/specular reflection/i.test(String(specs.rawSpecs?.["Mounting conditions"] ?? "")) &&
      (referenceFov < Math.min(nearFov, farFov) || referenceFov > Math.max(nearFov, farFov)))
      find(findings, "参考视场超出近远端", "xFovReferenceMm", `${nearFov}/${referenceFov}/${farFov} mm`);
    const points = positive(specs.profilePoints);
    const spacing = positive(specs.profileDataIntervalUm);
    if (points && spacing && referenceFov && nearFov &&
      Math.abs((points * spacing) / 1000 - referenceFov) > referenceFov * 0.5 &&
      Math.abs((points * spacing) / 1000 - nearFov) > nearFov * 0.5)
      find(findings, "轮廓间距与视场待核", "profileDataIntervalUm", `${points} × ${spacing} μm；近端/参考视场 ${nearFov}/${referenceFov} mm`);
  }
  records.push({ kind, manufacturer, model, file, findings });
}

const report = {
  checked_at: new Date().toISOString(),
  scope: "内置数据静态字段核对；候选不等于官网证实错误",
  total: devices.length,
  counts,
  rule_counts: Object.fromEntries([...byRule].sort((a, b) => b[1] - a[1])),
  vendor_counts: Object.fromEntries([...byVendor].sort((a, b) => a[0].localeCompare(b[0]))),
  records,
};
await mkdir(path.dirname(output), { recursive: true });
await writeFile(output, JSON.stringify(report, null, 2), "utf8");
const csvCell = (value) => `"${String(value).replaceAll('"', '""')}"`;
const reviewRows = [
  ["类别", "厂家", "型号", "原始资料", "静态核查结论", "待核项目"],
  ...records.map(({ kind, manufacturer, model, file, findings }) => [
    kind,
    manufacturer,
    model,
    file,
    findings.length ? "有待核项目；不等于已证实错误" : "未发现结构异常；未逐项核实原厂规格",
    findings.map(({ rule, field, details }) => `${rule} [${field}] ${details}`).join("；"),
  ]),
];
await writeFile(
  reviewSheet,
  reviewRows.map((row) => row.map(csvCell).join(",")).join("\n") + "\n",
  "utf8",
);
console.log(`已检查 ${report.total} 条：${JSON.stringify(counts)}`);
for (const [rule, count] of Object.entries(report.rule_counts))
  console.log(`${rule}: ${count}`);
console.log(`明细：${path.relative(root, output)}`);
console.log(`逐型号清单：${path.relative(root, reviewSheet)}`);
