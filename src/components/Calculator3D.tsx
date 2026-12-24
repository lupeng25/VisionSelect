import { useEffect, useState, useMemo } from "react";
import {
  Box,
  ScanLine,
  Gauge,
  Workflow,
  Timer,
  Database,
  ArrowRight,
  RotateCcw,
  Filter,
} from "lucide-react";
import { errorText, request } from "../api";
import type { Hardware, Project, Parameters } from "../types";
import { useDraftQueue } from "../useDraftQueue";
import {
  SCAN_KEY,
  initialScan,
  scenes,
  restoreScan,
  fromProject,
  labels,
  scanFields,
  num,
  metrics,
  speedUnits,
  type Scan,
  type ScanKey,
  type Plan,
} from "../scan3d";
import { ScanCandidates, ScanChecks } from "./ScanCandidates";
import { CalculatorHeader } from "./CalculatorHeader";
import { ScanPlot } from "./ScanPlot";
import "./scan.css";

const icons = [Box, ScanLine, Gauge, Workflow, Timer, Database];
const tabs = scenes.map((title, index) => ({
  id: "scene-" + index,
  title,
  icon: icons[index],
}));
const hints = [
  "基准面取工件底面。上方朝向相机，安装公差按两侧最不利值叠加。若已计入高度差，请将公差设为零。",
  "横向间隔由特征宽度和点数估算。高度差不代表测量精度。估算系数留空时直接指定重复精度，填写时按高度差除以系数估算，需现场验证。",
  "最低频率按速度除以间距计算。运行频率留空采用最低值，建议频率另计采样裕量。数量按起点触发、不重复采集终点计算。",
  "传动比为编码器转数除以测量轮转数。标定脉冲应包含实际倍频。留空时按间距上限向下取整分频，实测频率用于复核轴速度。",
  "曝光期间位移由速度和曝光时间估算，不能直接作为高度误差。请另行核对厂家允许的曝光范围。",
  "假定匀速扫描和串行工序，按单件数据量、工作时长与保存比例推算存储。容量使用十进制单位。",
];
const solutions = [
  ["rate", "速度与间距 → 最低频率"],
  ["speed", "频率与间距 → 最大速度"],
  ["pitch", "速度与频率 → 实际间距"],
  ["time", "扫描时间与长度 → 速度和频率"],
];
const outputs = [
  ["height", "高度图 · 16 bit"],
  ["intensity", "强度图 · 8 bit"],
  ["both", "高度 + 强度 · 24 bit"],
  ["xyz", "XYZ 点云 · 3 × 32 bit"],
  ["xyzi", "XYZ + 强度 · 104 bit"],
  ["custom", "自定义字节数"],
];
const triggers = [
  ["free", "自由运行"],
  ["external", "外部定频触发"],
  ["encoder", "编码器等距触发"],
];
const optional = new Set<ScanKey>([
  "distance",
  "z_resolution",
  "linearity",
  "repeat_factor",
  "divider",
  "pulse_hz",
  "operating_hz",
]);
const integers = new Set<ScanKey>([
  "pulses",
  "divider",
  "ppr",
  "nx",
  "ny",
  "points",
]);
const localKeys = new Set<ScanKey>([
  "side",
  "top",
  "bottom",
  "height",
  "tolerance",
  "readout",
  "aux_ms",
]);
export default function Calculator3D({
  project,
  onApply,
}: {
  project: Project;
  onApply: (patch: Partial<Parameters>, camera: Hardware | null) => void;
}) {
  const queue = useDraftQueue();
  const [draft, save] = useState(() => {
    try {
      return restoreScan(localStorage.getItem(SCAN_KEY));
    } catch {
      return restoreScan(null);
    }
  });
  const { input: i, scene: s, unit, frequency } = draft;
  const [camera, choose] = useState<Hardware | null>(null);
  const [matching, match] = useState(false);
  const [notice, tell] = useState("");
  const [error, fail] = useState("");
  const [calculated, setResult] = useState<{
    body: string;
    value: Plan;
  } | null>(null);
  const [storageError, warn] = useState(false);
  const [panel, view] = useState("inputs");
  const [reading, read] = useState(false);
  const groups = scanFields(i);
  const bad = groups.flat().find((k) => {
    const v = i[k];
    return (
      !(v == null && optional.has(k)) &&
      (typeof v !== "number" ||
        !Number.isFinite(v) ||
        v < 0 ||
        (!localKeys.has(k) && v === 0) ||
        (integers.has(k) && !Number.isInteger(v)))
    );
  });
  const body = useMemo(() => JSON.stringify({ input: i, camera }), [i, camera]);
  const r = calculated?.body === body ? calculated.value : null;
  const problem = bad
    ? labels[bad]?.[0] + "请填写有效" + (integers.has(bad) ? "正整数" : "数值")
    : error;
  useEffect(() => {
    if (bad) return;
    queue(
      SCAN_KEY,
      () => {
        try {
          localStorage.setItem(SCAN_KEY, JSON.stringify(draft));
          warn(false);
        } catch {
          warn(true);
        }
      },
      true,
    );
  }, [queue, draft, bad]);
  useEffect(() => {
    let live = true;
    fail("");
    if (bad) return;
    const timer = window.setTimeout(
      () =>
        request<Plan>("calculate_3d", JSON.parse(body))
          .then((value) => {
            if (live) setResult({ body, value });
          })
          .catch((e) => {
            if (live) fail(errorText(e));
          }),
      10,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [body, bad]);
  function update(patch: Partial<Scan>) {
    tell("");
    fail("");
    save((d) => {
      const input = { ...d.input, ...patch };
      const active = new Set(scanFields(input).flat());
      for (const key of Object.keys(input) as ScanKey[]) {
        const value = input[key];
        if (
          !active.has(key) &&
          typeof value === "number" &&
          (!Number.isFinite(value) ||
            value < 0 ||
            (integers.has(key) && !Number.isInteger(value)))
        )
          Object.assign(input, { [key]: initialScan[key] });
      }
      return { ...d, input };
    });
  }
  function go(n: number) {
    save((d) => ({ ...d, scene: n }));
    view("inputs");
  }
  async function load() {
    read(true);
    const selected = project.hardware[3];
    const input = fromProject(project.parameters, selected);
    try {
      if (selected) await request("calculate_3d", { input, camera: selected });
      choose(selected);
      save((d) => ({ ...d, input, scene: 0, unit: "mm/s", frequency: "Hz" }));
      view("inputs");
      tell(
        "已读取方案。宽度与高度按总需求回填，旧方案按底面基准估算。请复核未记录的采样、曝光位移及存储条件。",
      );
    } catch (e) {
      tell("未读取方案。" + errorText(e));
    } finally {
      read(false);
    }
  }
  function useCamera(h: Hardware, apply: boolean) {
    if (!r) return;
    match(false);
    if (apply) {
      onApply(r.patch, h);
      return;
    }
    choose(h);
    const points = Number(h.specs.profilePoints);
    if (Number.isInteger(points) && points > 0) update({ points });
    tell(
      h.model +
        " 已带入计算" +
        (points > 0
          ? "，按该型号的轮廓点数估算数据量。"
          : "。请核实单轮廓点数。"),
    );
    view("results");
  }
  function selectField(
    label: string,
    value: string,
    options: string[][],
    onChange: (v: string) => void,
  ) {
    return (
      <label className="scan-select">
        {label}
        <select value={value} onChange={(e) => onChange(e.target.value)}>
          {options.map(([key, name]) => (
            <option key={key} value={key}>
              {name}
            </option>
          ))}
        </select>
      </label>
    );
  }
  function field(k: ScanKey) {
    if (k === "multiplier")
      return (
        <div key={k}>
          {selectField(
            "倍频方式",
            String(i.multiplier),
            [
              ["1", "×1"],
              ["2", "×2"],
              ["4", "×4"],
            ],
            (value) => update({ multiplier: Number(value) }),
          )}
        </div>
      );
    const [title, u] = labels[k]!;
    const speed = k === "speed",
      hz = u === "Hz";
    const factor = speed
      ? speedUnits[unit]
      : hz && frequency === "kHz"
        ? 1000
        : 1;
    const val =
      k === "interval" && i.features ? i.dy / i.ny : (i[k] as number | null);
    const invalid = bad === k;
    return (
      <div className="scan-field" key={k}>
        <label htmlFor={"scan-" + k}>{title}</label>
        <div>
          <input
            id={"scan-" + k}
            name={k}
            type="number"
            step={integers.has(k) ? 1 : "any"}
            min={0}
            placeholder={
              ["operating_hz", "divider", "pulse_hz"].includes(k)
                ? "自动"
                : "选填"
            }
            aria-invalid={invalid}
            readOnly={k === "interval" && i.features}
            value={
              val == null || !Number.isFinite(val)
                ? ""
                : +(val / factor).toPrecision(13)
            }
            onChange={(e) =>
              update({
                [k]:
                  e.target.value === ""
                    ? optional.has(k)
                      ? null
                      : NaN
                    : Number(e.target.value) * factor,
              })
            }
          />
          {speed || hz ? (
            <select
              aria-label={title + "单位"}
              value={speed ? unit : frequency}
              onChange={(e) =>
                save({
                  ...draft,
                  [speed ? "unit" : "frequency"]: e.target.value,
                })
              }
            >
              {(speed ? Object.keys(speedUnits) : ["Hz", "kHz"]).map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          ) : (
            <small>{u}</small>
          )}
        </div>
      </div>
    );
  }
  function display(value: number | null | undefined, u: string) {
    const f =
      u === "Hz" && frequency === "kHz"
        ? 1000
        : u === "mm/s"
          ? speedUnits[unit]
          : 1;
    return (
      <>
        {num(value == null ? value : value / f, 5)}{" "}
        <small>
          {value == null
            ? ""
            : u === "Hz"
              ? frequency
              : u === "mm/s"
                ? unit
                : u}
        </small>
      </>
    );
  }
  const encoder = i.trigger === "encoder";
  const switchTrigger = (trigger: string) =>
    update({
      trigger,
      ...(trigger === "encoder" && !["time", "rate"].includes(i.solve)
        ? { solve: "rate" }
        : {}),
    });
  const applyDisabled = !r || !!bad || reading;
  return (
    <section className="scan-page" data-view={panel}>
      <CalculatorHeader
        title="3D 选型计算"
        scope="线激光轮廓仪"
        label="三维选型场景"
        panelId="scan-panel"
        tabs={tabs}
        active={s}
        onSelect={go}
        reading={reading}
        onRead={load}
      />
      <div className="scan-mobile">
        {[
          ["inputs", "输入"],
          ["plot", "示意图"],
          ["results", "计算结果"],
        ].map(([key, title]) => (
          <button
            key={key}
            aria-pressed={panel === key}
            onClick={() => view(key)}
          >
            {title}
          </button>
        ))}
      </div>
      {(storageError || notice || problem) && (
        <div
          className={"scan-feedback " + (problem ? "scan-failed" : "")}
          role={problem ? "alert" : "status"}
        >
          {problem || (storageError ? "本机无法保留计算草稿" : notice)}
          {bad && !groups[s].includes(bad) && (
            <button
              className="text-button"
              onClick={() => go(groups.findIndex((a) => a.includes(bad)))}
            >
              前往修正
            </button>
          )}
        </div>
      )}
      <div
        id="scan-panel"
        role="tabpanel"
        aria-labelledby={"scene-" + s}
        className="scan-body"
      >
        <div className="scan-inputs" key={s}>
          <h2>
            {
              [
                "工件与安装",
                "检测要求",
                "运动参数",
                "触发设置",
                "曝光条件",
                "输出与生产",
              ][s]
            }
          </h2>
          {s === 1 &&
            selectField(
              "输入方式",
              i.features ? "features" : "direct",
              [
                ["features", "按最小特征推算"],
                ["direct", "直接填写工程要求"],
              ],
              (v) =>
                update({
                  features: v === "features",
                  ...(v === "direct" && r
                    ? {
                        x_um: r.x_um,
                        interval: r.interval,
                        z_repeat: r.z_repeat,
                      }
                    : {}),
                }),
            )}
          {s === 2 &&
            selectField(
              "求解目标",
              i.solve,
              encoder
                ? solutions.filter(([k]) => ["rate", "time"].includes(k))
                : solutions,
              (solve) => update({ solve }),
            )}
          {s === 3 && (
            <>
              {selectField("触发方式", i.trigger, triggers, switchTrigger)}
              {encoder &&
                selectField(
                  "脉冲来源",
                  i.mechanical ? "wheel" : "calibrated",
                  [
                    ["calibrated", "现场标定"],
                    ["wheel", "测量轮与编码器"],
                  ],
                  (v) => update({ mechanical: v === "wheel" }),
                )}
            </>
          )}
          {s === 5 &&
            selectField("输出格式", i.output, outputs, (output) =>
              update({ output }),
            )}
          <div className="scan-fields">{groups[s].map(field)}</div>
          {s === 2 && i.features && i.solve !== "pitch" && (
            <button className="text-button" onClick={() => go(1)}>
              间距由最小特征推算，前往修改
            </button>
          )}
          {s === 2 && i.solve === "pitch" && (
            <p>此模式将实际间距作为新目标，替代原 Y 间距要求。</p>
          )}
          {s === 2 && r && !encoder && ["time", "rate"].includes(i.solve) && (
            <button
              className="text-button"
              onClick={() =>
                update({
                  operating_hz: Math.ceil(+r.recommended.toPrecision(14)),
                })
              }
            >
              采用建议频率
            </button>
          )}
          {s === 3 && encoder && (
            <button className="text-button" onClick={() => go(2)}>
              修改轴速度与目标间距
            </button>
          )}
          {s === 4 && r && r.max_exposure > 0 && (
            <button
              className="text-button"
              onClick={() => update({ exposure: r.max_exposure })}
            >
              采用曝光上限
            </button>
          )}
          <p>
            {s === 3 && !encoder
              ? "定频模式下，速度变化会改变相邻轮廓间距。外部触发还需确认输入能力。"
              : hints[s]}
          </p>
        </div>
        <div className="scan-middle">
          {r ? (
            <ScanPlot scene={s} input={i} result={r} camera={camera} />
          ) : (
            <p>{problem ? "请检查输入" : "正在计算…"}</p>
          )}
          <div className="scan-source">
            <div>
              <strong>{camera ? camera.model : "尚未选择相机"}</strong>
              {camera && (
                <button
                  className="text-button"
                  onClick={() => {
                    choose(null);
                    tell("已移除计算用相机，方案中原有设备保持不变。");
                  }}
                >
                  移除
                </button>
              )}
            </div>
            {camera ? (
              <p>
                {camera.manufacturer} ·{" "}
                {r?.evaluation
                  ? r.evaluation.failed +
                    " 项冲突，" +
                    r.evaluation.unknown +
                    " 项待确认"
                  : "正在核对规格"}
              </p>
            ) : (
              <p>可先按现场条件计算，再从资料库筛选型号。</p>
            )}
          </div>
        </div>
        <div
          key={"results-" + s}
          className="scan-results"
          tabIndex={0}
          role="region"
          aria-label="计算结果与设备校核"
          aria-live="polite"
        >
          <h2>计算结果</h2>
          {r && (
            <>
              <dl>
                {metrics(s, r, i).map(([name, v, u]) => (
                  <div key={name}>
                    <dt>{name}</dt>
                    <dd>{display(v, u)}</dd>
                  </div>
                ))}
              </dl>
              {s === 5 && (
                <p>
                  点阵尺寸 {i.points} × {r.lines} · 单件原始缓存至少{" "}
                  {num(r.part_mb)} MB
                </p>
              )}
              {r.issues.map((v) => (
                <p key={v} className="scan-failed">
                  {v}
                </p>
              ))}
              {r.notes.map((v) => (
                <p key={v}>{v}</p>
              ))}
              {s === 1 && (
                <p>点数仅用于初筛，优先核对厂家数据间隔与适用条件。</p>
              )}
              {r.evaluation && (
                <>
                  <h2>设备校核</h2>
                  <ScanChecks evaluation={r.evaluation} />
                </>
              )}
            </>
          )}
        </div>
      </div>
      <footer className="scan-footer">
        <button
          className="secondary"
          onClick={() => {
            save({
              input: initialScan,
              scene: 0,
              unit: "mm/s",
              frequency: "Hz",
            });
            choose(null);
            tell("");
            view("inputs");
          }}
        >
          <RotateCcw size={15} />
          重置参数
        </button>
        {s < 5 && (
          <button className="text-button" onClick={() => go(s + 1)}>
            继续计算
            <ArrowRight size={14} />
          </button>
        )}
        <button
          className="secondary"
          disabled={applyDisabled}
          onClick={() => match(true)}
        >
          <Filter size={15} />
          筛选相机
        </button>
        <button
          className="primary"
          disabled={applyDisabled}
          onClick={() => {
            if (r) onApply(r.patch, camera);
          }}
        >
          {r && (r.issues.length > 0 || !!r.evaluation?.failed)
            ? "带冲突应用"
            : "应用到方案"}
        </button>
      </footer>
      {matching && r && (
        <ScanCandidates
          input={i}
          result={r}
          onClose={() => match(false)}
          onUse={useCamera}
        />
      )}
    </section>
  );
}
