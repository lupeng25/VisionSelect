import { useDraftQueue } from "../useDraftQueue";
import { useInputDelay } from "../useInputDelay";
import { calculationInput, candidateRanges, lensValues } from "../calculation";
import {
  sensorFields,
  valid,
  Choices,
  ExtraStreams,
  NumericFields,
  streamError,
  motionGroups,
  dataGroups,
  opticalReview,
  type Field,
  type Group,
} from "./CalculationFields";
import { useEffect, useMemo, useRef, useState } from "react";
import { useCompactLayout } from "../useCompactLayout";
import {
  ArrowDownToLine,
  ArrowRight,
  Calculator,
  CheckCircle2,
  CircleHelp,
  CircleDot,
  Database,
  Focus,
  Gauge,
  LoaderCircle,
  Ruler,
  TriangleAlert,
} from "lucide-react";
import { request, errorText } from "../api";
import { format, spec, specNumber } from "../format";
import type { Evaluation, Project } from "../types";
import {
  CALCULATION_KEY,
  calculationKinds,
  opticalMethods,
  pixelFormats,
  restoreCalculation,
  formatCalculation,
  calculationApplyError,
  type CalculationDraft,
  type CalculationGeometry,
  type CalculationKind,
  type CalculationPatch,
  type CalculationResult,
} from "../calculation";

const tools = {
  resolution: {
    title: "视场与分辨率",
    subtitle: "从缺陷、公差或定位要求推算像素",
    icon: Ruler,
  },
  optics: {
    title: "镜头与工作距离",
    subtitle: "推算焦距与倍率，校核景深和像圈",
    icon: Focus,
  },
  motion: {
    title: "运动与曝光",
    subtitle: "从产能与带速推算帧率和曝光",
    icon: Gauge,
  },
  data: {
    title: "传输与存储",
    subtitle: "多相机带宽、写盘与留存容量",
    icon: Database,
  },
};
const fovFields: Field[] = [
  { key: "fov_width", title: "目标视场宽度", unit: "mm" },
  { key: "fov_height", title: "目标视场高度", unit: "mm" },
];
function groups(draft: CalculationDraft): Group[] {
  const { goal } = draft.resolution;
  const budget: Field[] =
    goal === "direct"
      ? [{ key: "pixel_limit", title: "像素当量上限", unit: "μm/px" }]
      : [
          {
            key: "size_mm",
            title:
              goal === "defect"
                ? "最小缺陷尺寸"
                : goal === "measurement"
                  ? "公差全宽"
                  : "允许定位误差",
            unit: "mm",
          },
          { key: "pixels", title: "期望覆盖像素数", unit: "px" },
        ];
  switch (draft.active) {
    case "resolution":
      return [
        {
          title: "现场需求",
          choices: ["goal"],
          note:
            goal === "measurement"
              ? "±0.02 mm 请填写全宽 0.04 mm。覆盖像素数为采样预算，精度需实测。"
              : goal === "position"
                ? "按允许的单侧位置偏差分配像素数，另需核对标定与重复性。"
                : goal === "defect"
                  ? "输入需辨认的最小尺寸（如划痕宽度）。所需像素数依据对比度和算法试验确定。"
                  : undefined,
          fields: [
            { key: "object_width", title: "工件宽度", unit: "mm" },
            { key: "object_height", title: "工件高度", unit: "mm" },
            { key: "margin", title: "单边余量", unit: "mm", min: 0 },
            ...budget,
          ],
        },
        { title: "待评估相机", fields: sensorFields },
      ];
    case "optics": {
      const method = draft.optics.method;
      const opticalFields: Field[] = [];
      if (["focal", "distance", "magnification"].includes(method))
        opticalFields.push(...fovFields);
      if (["fov", "distance"].includes(method))
        opticalFields.push({ key: "focal_mm", title: "镜头焦距", unit: "mm" });
      if (["fov", "focal"].includes(method))
        opticalFields.push({
          key: "distance_mm",
          title: "工作距离",
          unit: "mm",
        });
      if (method === "telecentric_fov")
        opticalFields.push({
          key: "magnification",
          title: "远心倍率",
          unit: "×",
        });
      return [
        { title: "已知光学条件", fields: opticalFields },
        { title: "相机传感器", fields: sensorFields },
        opticalReview(["magnification", "telecentric_fov"].includes(method)),
      ];
    }
    case "motion":
      return motionGroups(draft.motion);
    case "data":
      return dataGroups(draft.data);
  }
}
function Geometry({ geometry }: { geometry: CalculationGeometry }) {
  const maxWidth = Math.max(geometry.width, geometry.required_width ?? 0);
  const maxHeight = Math.max(geometry.height, geometry.required_height ?? 0);
  const scale = Math.min(250 / maxWidth, 94 / maxHeight);
  const w = geometry.width * scale,
    h = geometry.height * scale;
  return (
    <div className="calculation-geometry">
      <svg
        viewBox="0 0 480 144"
        role="img"
        aria-label="计算视场与所需覆盖范围示意"
      >
        <path
          d="M240 10v110M42 64h396"
          stroke="var(--diagram-axis)"
          strokeDasharray="3 5"
        />
        <rect
          x={240 - w / 2}
          y={62 - h / 2}
          width={w}
          height={h}
          rx="3"
          fill="var(--diagram-fov)"
          stroke="var(--accent)"
          strokeWidth="1.5"
        />
        {geometry.required_width !== null &&
          geometry.required_height !== null && (
            <rect
              x={240 - (geometry.required_width * scale) / 2}
              y={62 - (geometry.required_height * scale) / 2}
              width={geometry.required_width * scale}
              height={geometry.required_height * scale}
              fill="var(--diagram-object)"
              fillOpacity=".55"
              stroke="var(--diagram-object-line)"
              strokeDasharray="4 3"
            />
          )}
        <text
          x="240"
          y="138"
          textAnchor="middle"
          fill="var(--ink)"
          fontSize="12"
        >
          {format(geometry.width, 3)} × {format(geometry.height, 3)} mm
        </text>
      </svg>
      <div className="calculation-legend">
        <span>
          <i />
          计算覆盖视场
        </span>
        {geometry.required_width !== null && (
          <span>
            <i className="required" />
            所需覆盖范围
          </span>
        )}
        <span>按比例绘制</span>
      </div>
    </div>
  );
}

export function Calculator2D({
  project,
  onApply,
  onFind,
}: {
  onFind: (
    kind: "camera" | "lens",
    ranges: Record<string, { min: string; max: string }>,
  ) => void;
  project: Project;
  onApply: (patch: CalculationPatch) => void;
}) {
  const queueDraft = useDraftQueue();
  const { captureInput, takeDelay } = useInputDelay();
  const [draft, setDraft] = useState(() => {
    try {
      return restoreCalculation(localStorage.getItem(CALCULATION_KEY));
    } catch {
      return restoreCalculation(null);
    }
  });
  const [answer, setAnswer] = useState<{
    input: string;
    result: CalculationResult;
  } | null>(null);
  const [failure, setFailure] = useState<{
    input: string;
    message: string;
  } | null>(null);
  const [source, setSource] = useState(
    "参数可手动输入；计算草稿与工程方案分别保存。",
  );
  const [reading, setReading] = useState(false);
  const compact = useCompactLayout();
  const pageRef = useRef<HTMLDivElement>(null);
  const [mobileView, setMobileView] = useState("inputs");
  const [storageError, setStorageError] = useState(false);
  const active = draft.active;
  const groupList = useMemo(() => groups(draft), [draft]);
  const values = draft[active] as unknown as Record<
    string,
    number | string | null
  >;
  const invalid = groupList
    .flatMap((g) => g.fields)
    .find((f) => !valid(values[f.key], f));
  const input = JSON.stringify(calculationInput(draft));
  const extraError = active === "data" ? streamError(draft.data.extra) : "";
  const error =
    extraError ||
    (invalid
      ? `请填写有效的${invalid.title}${invalid.integer ? "（正整数）" : ""}。`
      : failure?.input === input
        ? failure.message
        : "");
  const result = !error && answer?.input === input ? answer.result : null;
  const pending = !error && !result;
  const applicationError = result ? calculationApplyError(result.apply) : null;
  useEffect(() => {
    if (compact) pageRef.current?.scrollTo({ top: 0 });
  }, [active, mobileView, compact]);
  useEffect(() => {
    if (!compact || mobileView !== "results") return;
    const back = (event: Event) => {
      event.preventDefault();
      setMobileView("inputs");
    };
    window.addEventListener("visionselect-back", back);
    return () => window.removeEventListener("visionselect-back", back);
  }, [compact, mobileView]);

  useEffect(() => {
    queueDraft(
      CALCULATION_KEY,
      () => {
        try {
          localStorage.setItem(CALCULATION_KEY, JSON.stringify(draft));
          setStorageError(false);
        } catch {
          setStorageError(true);
        }
      },
      true,
    );
  }, [draft, queueDraft]);
  useEffect(() => {
    const delay = takeDelay();
    if (invalid || extraError) return;
    let current = true;
    const timeout = setTimeout(() => {
      request<CalculationResult>("calculate_2d", { input: JSON.parse(input) })
        .then((result) => {
          if (current) {
            setAnswer({ input, result });
            setFailure(null);
          }
        })
        .catch((e) => {
          if (current) setFailure({ input, message: errorText(e) });
        });
    }, delay);
    return () => {
      current = false;
      clearTimeout(timeout);
    };
  }, [input, invalid, extraError]);

  function update(key: string, value: number | string | null) {
    if (
      active === "optics" &&
      draft.optics.dof_mm != null &&
      [
        "method",
        "f_number",
        "distance_mm",
        "focal_mm",
        "magnification",
        "nominal_wd",
        "fov_width",
        "fov_height",
        "resolution_x",
        "resolution_y",
        "pixel_size_um",
        "wd_min",
      ].includes(key)
    ) {
      setDraft((d) => ({
        ...d,
        optics: { ...d.optics, [key]: value, dof_mm: null },
      }));
      setSource("光学条件已改变，已清除原条件下的景深，请重新核实。");
      return;
    }
    setDraft((d) => ({ ...d, [active]: { ...d[active], [key]: value } }));
    setSource("手动调整中；计算结果不会自动改写当前方案。");
  }
  function select(kind: CalculationKind) {
    setMobileView("inputs");
    setDraft((d) => ({ ...d, active: kind }));
  }
  async function readProject() {
    setMobileView("inputs");
    setReading(true);
    const p = project.parameters,
      camera = project.hardware[0],
      lens = project.hardware[1];
    let evaluation: Evaluation | null = null;
    try {
      if (project.mode === "imaging")
        evaluation = await request<Evaluation>("evaluate", { project });
    } catch {
      /* 无法获得成像值时保留手动输入并说明。 */
    }
    const rx = specNumber(camera, "resolution_x"),
      ry = specNumber(camera, "resolution_y");
    const pitch = specNumber(camera, "pixel_size_um"),
      focal = specNumber(lens, "focal_length_mm"),
      mag = specNumber(lens, "pmag");
    const tele =
      spec(lens, "lens_type").toLowerCase().includes("telecentric") ||
      spec(lens, "lens_type").includes("远心");
    const rawSampling =
      evaluation?.fov_x && evaluation?.fov_y && rx && ry
        ? Math.min(evaluation.fov_x / rx, evaluation.fov_y / ry) * 1000
        : null;
    const sampling =
      rawSampling === null ? null : Number(rawSampling.toPrecision(12));
    const keep = (
      value: number | null,
      previous: number | null,
      zero = false,
    ) =>
      value !== null && Number.isFinite(value) && value >= (zero ? 0 : 0.000001)
        ? value
        : previous;
    const formatValue = pixelFormats.find(
      (f) =>
        f.toLowerCase() ===
        (p.pixel_format || spec(camera, "pixel_format")).toLowerCase(),
    );
    setDraft((d) => {
      const sensor = {
        resolution_x: keep(rx, d.resolution.resolution_x),
        resolution_y: keep(ry, d.resolution.resolution_y),
        pixel_size_um: keep(pitch, d.resolution.pixel_size_um),
      };
      return {
        ...d,
        resolution: {
          ...d.resolution,
          ...sensor,
          object_width: keep(p.width, d.resolution.object_width),
          object_height: keep(p.height, d.resolution.object_height),
          margin: keep(p.margin, d.resolution.margin, true),
          pixel_limit: keep(p.pixel, d.resolution.pixel_limit),
          goal: "direct",
        },
        optics: {
          ...d.optics,
          ...(lens ? lensValues(lens) : {}),
          height_range: keep(p.variation, d.optics.height_range, true),
          resolution_x: keep(rx, d.optics.resolution_x),
          resolution_y: keep(ry, d.optics.resolution_y),
          pixel_size_um: keep(pitch, d.optics.pixel_size_um),
          focal_mm: keep(focal, d.optics.focal_mm),
          distance_mm: keep(p.distance, d.optics.distance_mm),
          fov_width: keep(p.width + 2 * p.margin, d.optics.fov_width),
          fov_height: keep(p.height + 2 * p.margin, d.optics.fov_height),
          magnification: keep(mag, d.optics.magnification),
          method: lens ? (tele ? "telecentric_fov" : "fov") : d.optics.method,
        },
        motion: {
          ...d.motion,
          sampling_um: keep(sampling, d.motion.sampling_um),
          speed: keep(p.speed, d.motion.speed, true),
          rateMode: "manual",
          max_fps: specNumber(camera, "max_fps"),
          min_exposure: specNumber(camera, "exposureTimeMinUs"),
          exposure: keep(p.exposure, d.motion.exposure),
          blur: keep(p.blur, d.motion.blur),
          fps: keep(p.fps, d.motion.fps),
        },
        data: {
          ...d.data,
          resolution_x: keep(rx, d.data.resolution_x),
          resolution_y: keep(ry, d.data.resolution_y),
          fps: keep(p.fps, d.data.fps),
          pixel_format: formatValue ?? d.data.pixel_format,
        },
      };
    });
    const missing = [
      !camera ? "未选相机" : !rx || !ry || !pitch ? "相机规格不全" : "",
      !lens ? "未选镜头" : !(tele ? mag : focal) ? "镜头光学规格不全" : "",
      !sampling ? "无法读取实际像素当量" : "",
      !formatValue ? "像素格式未指定或不在本页支持范围" : "",
    ].filter(Boolean);
    setSource(
      `已读取「${project.name}」的可用参数。${missing.length ? missing.join("、") + "，对应项保留原手动值。" : "其余独立计算参数保留原值。"}`,
    );
    setReading(false);
  }
  function continueOptics() {
    const fov = result?.metrics.find((m) => m.key === "required_fov");
    if (!fov?.value || !fov.other) return;
    setMobileView("inputs");
    setDraft((d) => ({
      ...d,
      active: "optics",
      optics: {
        ...d.optics,
        resolution_x: d.resolution.resolution_x,
        resolution_y: d.resolution.resolution_y,
        pixel_size_um: d.resolution.pixel_size_um,
        dof_mm: null,
        fov_width: fov.value,
        fov_height: fov.other,
        method: "focal",
      },
    }));
    setSource("已带入所需视场与相机参数；输入工作距离后继续计算焦距。");
  }
  const candidates = result ? candidateRanges(draft, result) : null;
  const StatusIcon =
    result?.status === "passed"
      ? CheckCircle2
      : result?.status === "neutral"
        ? CircleHelp
        : TriangleAlert;
  const activeTool = tools[active];
  return (
    <div
      ref={pageRef}
      className="page calculator-page"
      onInputCapture={captureInput}
      data-mobile-view={mobileView}
    >
      <div className="page-title">
        <div>
          <span className="eyebrow">2D VISION CALCULATOR</span>
          <h1>
            2D 选型计算
            <span className="title-dot" />
          </h1>
          <p>把现场条件转成相机与镜头参数，先计算，再选型。</p>
        </div>
        <button
          className="secondary"
          onClick={() => void readProject()}
          disabled={reading}
        >
          {reading ? (
            <LoaderCircle size={16} className="spin" />
          ) : (
            <ArrowDownToLine size={16} />
          )}
          读取当前方案
        </button>
      </div>
      <div className="calculation-tabs" role="tablist" aria-label="计算类型">
        {calculationKinds.map((kind, index) => {
          const tool = tools[kind];
          return (
            <button
              key={kind}
              id={`calculator-tab-${kind}`}
              type="button"
              role="tab"
              aria-selected={kind === active}
              aria-controls="calculator-panel"
              tabIndex={kind === active ? 0 : -1}
              className={kind === active ? "active" : ""}
              onClick={() => select(kind)}
              onKeyDown={(e) => {
                const next =
                  e.key === "ArrowRight"
                    ? (index + 1) % 4
                    : e.key === "ArrowLeft"
                      ? (index + 3) % 4
                      : e.key === "Home"
                        ? 0
                        : e.key === "End"
                          ? 3
                          : -1;
                if (next >= 0) {
                  e.preventDefault();
                  select(calculationKinds[next]);
                  e.currentTarget.parentElement
                    ?.querySelectorAll<HTMLButtonElement>("[role=tab]")
                    [next]?.focus();
                }
              }}
            >
              <tool.icon size={19} />
              <span>
                <strong>{tool.title}</strong>
                <small>{tool.subtitle}</small>
              </span>
            </button>
          );
        })}
      </div>
      <div className="calculation-source" role="status">
        <CircleDot size={14} />
        <span>
          {storageError
            ? "计算草稿无法写入本地，请在关闭前记录重要参数。"
            : source}
        </span>
      </div>
      <nav className="mobile-calculation-nav" aria-label="计算步骤">
        {[
          ["inputs", "填写条件"],
          ["results", "查看结果"],
        ].map(([key, title]) => (
          <button
            key={key}
            aria-pressed={mobileView === key}
            onClick={() => setMobileView(key)}
          >
            {title}
            {key === "results" && (
              <small>{pending ? "计算中" : error ? "待修正" : "已更新"}</small>
            )}
          </button>
        ))}
      </nav>
      {error && (
        <p className="mobile-calculation-error" role="alert">
          {error}
        </p>
      )}
      <div
        className="calculation-layout"
        key={active}
        id="calculator-panel"
        role="tabpanel"
        aria-labelledby={`calculator-tab-${active}`}
      >
        <section className="calculation-inputs" aria-label="计算条件">
          <header>
            <div>
              <span className="eyebrow">INPUT</span>
              <h2>已知条件</h2>
            </div>
            <span className="calculation-state">{activeTool.title}</span>
          </header>
          {active === "optics" && (
            <label className="select-field calculation-select">
              <span>计算目标</span>
              <select
                aria-label="计算目标"
                value={draft.optics.method}
                onChange={(e) => update("method", e.target.value)}
              >
                {opticalMethods.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          {active === "data" && (
            <label className="select-field calculation-select">
              <span>传输像素格式</span>
              <select
                aria-label="传输像素格式"
                value={draft.data.pixel_format}
                onChange={(e) => update("pixel_format", e.target.value)}
              >
                {pixelFormats.map((f) => (
                  <option key={f}>{f}</option>
                ))}
              </select>
            </label>
          )}
          {groupList.map((group, index) => {
            const content = (
              <>
                <div className="planning-selects">
                  {group.choices?.map((name) => (
                    <Choices
                      key={name}
                      name={name}
                      value={String(values[name])}
                      update={update}
                    />
                  ))}
                </div>
                <NumericFields
                  values={values}
                  fields={group.fields}
                  update={update}
                />
                {group.note && <p className="planning-help">{group.note}</p>}
              </>
            );
            return group.optional ? (
              <details className="planning-extra" key={group.title}>
                <summary>
                  {group.title} · 选填
                  {group.fields.some((f) => values[f.key] != null)
                    ? "（已带入）"
                    : ""}
                </summary>
                {content}
              </details>
            ) : (
              <fieldset key={group.title}>
                <legend>{group.title}</legend>
                {content}
                {active === "data" && index === 0 && (
                  <ExtraStreams
                    data={draft.data}
                    change={(extra) => {
                      setDraft((d) => ({ ...d, data: { ...d.data, extra } }));
                      setSource(
                        "多组相机仅用于系统估算，应用时只带入首组采集参数。",
                      );
                    }}
                  />
                )}
              </fieldset>
            );
          })}
          <p className="calculation-input-note">
            <CircleHelp size={14} />
            {active === "motion"
              ? "请使用实际成像的物方像素当量，不能用传感器像元尺寸直接替代。"
              : active === "data"
                ? "按所填有效图像尺寸估算；链路带宽的单位为 MB/s（每秒兆字节）。"
                : "相机输入使用有效像素；像元尺寸为传感器单个像元的物理尺寸。"}
          </p>
          <button
            className="primary mobile-calculation-next"
            onClick={() => setMobileView("results")}
          >
            查看计算结果
            <ArrowRight size={16} />
          </button>
        </section>
        <section
          className="calculation-results"
          aria-label="计算结果"
          aria-busy={pending}
        >
          <header>
            <div>
              <span className="eyebrow">RESULT</span>
              <h2>即时结果</h2>
            </div>
            <span className="live-indicator">
              <i />
              {pending ? "计算中" : error ? "待修正" : "已更新"}
            </span>
          </header>
          {error ? (
            <div className="calculation-empty" role="alert">
              <TriangleAlert size={26} />
              <h3>请检查计算条件</h3>
              <p>{error}</p>
            </div>
          ) : !result ? (
            <div className="calculation-empty" role="status">
              <LoaderCircle size={25} className="spin" />
              <p>正在计算…</p>
            </div>
          ) : (
            <>
              <div className={`calculation-verdict ${result.status}`}>
                <StatusIcon size={17} />
                <span>{result.summary}</span>
              </div>
              <div className="calculation-metrics">
                {result.metrics.map((metric, index) => (
                  <div className={index < 2 ? "featured" : ""} key={metric.key}>
                    <span>{metric.label}</span>
                    <div>
                      <strong data-testid={`calc-${metric.key}`}>
                        {formatCalculation(metric.value, metric.digits)}
                        {metric.other !== null
                          ? " × " +
                            formatCalculation(metric.other, metric.digits)
                          : ""}
                      </strong>
                      <small>{metric.unit}</small>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
          <footer className="calculation-actions">
            <div>
              <strong>用于当前二维方案</strong>
              <p>
                {applicationError ||
                  result?.apply_description ||
                  (error || pending
                    ? "有效结果生成后可应用参数。"
                    : "远心倍率需在硬件资料库中选择对应镜头。")}
              </p>
            </div>
            <button
              className="primary"
              disabled={
                !result ||
                !Object.keys(result.apply).length ||
                reading ||
                !!applicationError
              }
              onClick={() => {
                if (result && !applicationError) onApply(result.apply);
              }}
            >
              应用参数
              <ArrowRight size={15} />
            </button>
          </footer>
          {active === "resolution" && (
            <button
              className="calculation-next"
              disabled={!result}
              onClick={continueOptics}
            >
              用这个视场继续算镜头
              <ArrowRight size={15} />
            </button>
          )}
          {candidates && (
            <button
              className="calculation-next"
              onClick={() =>
                onFind(active === "resolution" ? "camera" : "lens", candidates)
              }
            >
              {active === "resolution" ? "查看候选相机" : "查看候选镜头"}
              <ArrowRight size={15} />
            </button>
          )}
          {result && active === "optics" && (
            <button
              className="calculation-next"
              onClick={() => {
                const sampling = result.metrics.find(
                  (m) => m.key === "sampling",
                )?.value;
                if (!sampling) return;
                setDraft((d) => ({
                  ...d,
                  active: "motion",
                  motion: { ...d.motion, sampling_um: sampling },
                }));
                setMobileView("inputs");
                setSource("已带入计算像素当量，请核实实际成像与运动方向。");
              }}
            >
              用此像素当量计算曝光
              <ArrowRight size={15} />
            </button>
          )}
          {result && active === "motion" && (
            <button
              className="calculation-next"
              onClick={() => {
                setDraft((d) => ({
                  ...d,
                  active: "data",
                  data: { ...d.data, fps: result.apply.fps ?? null },
                }));
                setMobileView("inputs");
                setSource("已带入首组单台帧率，请核对相机分辨率与传输格式。");
              }}
            >
              用此帧率计算带宽
              <ArrowRight size={15} />
            </button>
          )}
          {result && (
            <>
              {result.geometry && <Geometry geometry={result.geometry} />}
              <div className="calculation-notes">
                {result.notes.map((note) => (
                  <p key={note}>{note}</p>
                ))}
              </div>
              <details className="calculation-formulas">
                <summary>
                  <Calculator size={14} />
                  计算依据与公式
                </summary>
                {result.formulas.map((formula) => (
                  <p key={formula}>{formula}</p>
                ))}
              </details>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
