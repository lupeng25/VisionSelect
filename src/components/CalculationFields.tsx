import {
  links,
  options,
  pixelFormats,
  type CalculationDraft,
  type StreamDraft,
} from "../calculation";
export interface Field {
  key: string;
  title: string;
  unit: string;
  min?: number;
  max?: number;
  integer?: boolean;
  optional?: boolean;
}
export type UpdateField = (key: string, value: number | string | null) => void;
export interface Group {
  title: string;
  fields: Field[];
  choices?: (keyof typeof options)[];
  note?: string;
  optional?: boolean;
}
export const sensorFields: Field[] = [
  {
    key: "resolution_x",
    title: "水平有效像素",
    unit: "px",
    integer: true,
    min: 1,
    max: 1e6,
  },
  {
    key: "resolution_y",
    title: "垂直有效像素",
    unit: "px",
    integer: true,
    min: 1,
    max: 1e6,
  },
  { key: "pixel_size_um", title: "像元尺寸", unit: "μm" },
];
const count: Field = {
  key: "count",
  title: "相机数量",
  unit: "台",
  integer: true,
  min: 1,
  max: 10000,
};
const fps: Field = { key: "fps", title: "目标帧率", unit: "fps" };
const file: Field = {
  key: "file_mb",
  title: "平均每张存图大小",
  unit: "MB",
  optional: true,
};
const streamFields = [...sensorFields.slice(0, 2), fps, count, file];
const optional = (
  key: string,
  title: string,
  unit: string,
  min = 0.000001,
): Field => ({ key, title, unit, min, optional: true });
export function opticalReview(tele: boolean): Group {
  const fields = [
    optional("wd_min", "可用最小距离", "mm"),
    optional("wd_max", "可用最大距离", "mm"),
    optional("circle_mm", "镜头有效像圈", "mm"),
    optional("lp_mm", "像面解析力", "lp/mm"),
    optional("height_range", "高度变化（峰峰值）", "mm", 0),
    optional("dof_mm", "已知总景深", "mm"),
    optional("distortion", "绝对畸变", "%", 0),
    optional("distortion_max", "畸变上限", "%", 0),
  ];
  if (tele)
    fields.push(
      optional("nominal_wd", "标称工作距离", "mm"),
      optional("angle", "远心度", "°", 0),
      optional("angle_max", "远心度上限", "°", 0),
    );
  else
    fields.push(
      optional("f_number", "工作光圈 F 值", ""),
      optional("coc_px", "允许弥散圆直径", "px"),
    );
  return {
    title: "安装空间与光学校核",
    fields,
    optional: true,
    note: tele
      ? "远心镜头请使用对应倍率、光圈和工作距离下的已知景深。"
      : "优先使用相同条件下的已知景深。留空时可同时填写光圈与弥散圆，粗估定焦景深。",
  };
}
export function motionGroups(m: CalculationDraft["motion"]): Group[] {
  const manual = m.rateMode === "manual",
    belt = m.rateMode === "conveyor";
  const movement: Field[] = manual
    ? [{ key: "speed", title: "运动速度", unit: "mm/s", min: 0 }]
    : [
        belt
          ? { key: "metres_min", title: "输送带速度", unit: "m/min" }
          : {
              key: m.rateMode === "per_minute" ? "pieces" : "pieces_second",
              title: m.rateMode === "per_minute" ? "每分钟产量" : "每秒产量",
              unit: m.rateMode === "per_minute" ? "件/min" : "件/s",
            },
        { key: "pitch_mm", title: "产品中心距", unit: "mm" },
        {
          key: "shots",
          title: "每件拍摄次数",
          unit: "张",
          integer: true,
          min: 1,
        },
      ];
  return [
    {
      title: "成像与运动",
      choices: ["rateMode"],
      fields: [
        { key: "sampling_um", title: "物方像素当量", unit: "μm/px" },
        ...movement,
      ],
    },
    {
      title: "采集要求",
      fields: [
        { key: "exposure", title: "曝光时间", unit: "μs" },
        { key: "blur", title: "允许拖影", unit: "px" },
        ...(manual ? [fps] : []),
      ],
    },
    {
      title: "相机限制与同步频闪",
      optional: true,
      fields: [
        optional("min_exposure", "相机最短曝光", "μs"),
        optional("max_fps", "相机最高帧率", "fps"),
        optional("flash_us", "频闪脉宽", "μs"),
      ],
      note: "请按实际 ROI 和传输格式填写。频闪估算要求光脉冲完全落入曝光窗口。",
    },
  ];
}
export function dataGroups(d: CalculationDraft["data"]): Group[] {
  const schedule: Field[] =
    d.period === "daily"
      ? [
          { key: "hours", title: "每日运行时间", unit: "h", max: 24 },
          {
            key: "days",
            title: "保存天数",
            unit: "天",
            min: 1,
            max: 36500,
            integer: true,
          },
        ]
      : [{ key: "duration_seconds", title: "记录时长", unit: "s" }];
  if (d.policy === "ng")
    schedule.push({
      key: "percent",
      title: "预计 NG 比例",
      unit: "%",
      min: 0,
      max: 100,
    });
  if (d.policy === "sample")
    schedule.push({
      key: "every",
      title: "每 N 帧保存一张",
      unit: "帧",
      min: 1,
      integer: true,
    });
  const bandwidth: Field = {
    key: "bandwidth_mbps",
    title: "链路额定带宽",
    unit: "MB/s",
  };
  return [
    {
      title: "第 1 组相机",
      fields: streamFields,
      note: "同规格可直接增加台数。存图大小留空时使用未压缩原始图像大小。",
    },
    {
      title: "链路预算",
      choices: ["link", "layout"],
      fields: [
        ...(d.link === "custom" ? [bandwidth] : []),
        {
          key: "utilization_percent",
          title: "可用带宽比例",
          unit: "%",
          min: 1,
          max: 100,
        },
      ],
      note:
        d.link === "custom"
          ? "填写每条链路额定带宽。"
          : "理论线速 " + links[d.link] + " MB/s，需按实测吞吐调整可用比例。",
    },
    {
      title: "存图与追溯",
      choices: ["period", "policy"],
      fields: [...schedule, optional("disk_mbps", "硬盘持续写入速度", "MB/s")],
    },
  ];
}
export function valid(value: unknown, field: Field) {
  if (field.optional && value == null) return true;
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= (field.min ?? 0.000001) &&
    value <= (field.max ?? 1e8) &&
    (!field.integer || Number.isInteger(value))
  );
}
const labels = {
  goal: "需求类型",
  rateMode: "节拍输入",
  link: "接口类型",
  layout: "链路连接",
  period: "记录周期",
  policy: "存图策略",
};
export function Choices({
  name,
  value,
  update,
}: {
  name: keyof typeof options;
  value: string;
  update: UpdateField;
}) {
  return (
    <label className="select-field calculation-select">
      <span>{labels[name]}</span>
      <select
        aria-label={labels[name]}
        value={value}
        onChange={(e) => update(name, e.target.value)}
      >
        {Object.entries(options[name]).map(([v, label]) => (
          <option key={v} value={v}>
            {label}
          </option>
        ))}
      </select>
    </label>
  );
}
export function NumericFields({
  fields,
  values,
  update,
  prefix = "",
}: {
  fields: Field[];
  values: Record<string, unknown>;
  update: UpdateField;
  prefix?: string;
}) {
  return (
    <div className="parameter-grid">
      {fields.map((f) => {
        const value = values[f.key],
          ok = valid(value, f);
        return (
          <label
            key={f.key}
            className={"parameter-field" + (!ok ? " invalid" : "")}
          >
            <span>{f.title}</span>
            <div>
              <input
                type="number"
                aria-label={prefix + f.title}
                aria-invalid={!ok}
                min={f.min ?? 0.000001}
                max={f.max ?? 1e8}
                step={f.integer ? 1 : "any"}
                value={typeof value === "number" ? value : ""}
                placeholder={f.optional ? "选填" : undefined}
                onChange={(e) =>
                  update(
                    f.key,
                    Number.isFinite(e.target.valueAsNumber)
                      ? e.target.valueAsNumber
                      : null,
                  )
                }
              />
              <span className="unit">{f.unit}</span>
            </div>
          </label>
        );
      })}
    </div>
  );
}
export function streamError(extra: StreamDraft[]) {
  for (const [i, s] of extra.entries()) {
    const prefix = "第 " + (i + 2) + " 组";
    if (!pixelFormats.includes(s.pixel_format))
      return prefix + "请选择传输像素格式。";
    const invalid = streamFields.find(
      (f) => !valid(s[f.key as keyof StreamDraft], f),
    );
    if (invalid) return prefix + "请填写有效的" + invalid.title + "。";
  }
  return "";
}
export function ExtraStreams({
  data,
  change,
}: {
  data: CalculationDraft["data"];
  change: (items: StreamDraft[]) => void;
}) {
  const { extra, resolution_x, resolution_y, pixel_format, fps, file_mb } =
    data;
  return (
    <div className="stream-groups">
      {extra.map((s, i) => {
        const prefix = "第 " + (i + 2) + " 组";
        const update: UpdateField = (key, value) =>
          change(
            extra.map((row, j) => (i === j ? { ...row, [key]: value } : row)),
          );
        return (
          <fieldset key={i}>
            <legend>{prefix}相机</legend>
            <label className="select-field">
              <span>传输像素格式</span>
              <select
                value={s.pixel_format}
                aria-label={prefix + "传输像素格式"}
                onChange={(e) => update("pixel_format", e.target.value)}
              >
                {!s.pixel_format && <option value="">请选择</option>}
                {pixelFormats.map((f) => (
                  <option key={f}>{f}</option>
                ))}
              </select>
            </label>
            <NumericFields
              fields={streamFields}
              values={{ ...s }}
              update={update}
              prefix={prefix}
            />
            <button
              className="secondary small"
              onClick={() => change(extra.filter((_, j) => i !== j))}
            >
              移除{prefix}相机
            </button>
          </fieldset>
        );
      })}
      <button
        className="secondary small"
        disabled={extra.length >= 15}
        onClick={() =>
          change([
            ...extra,
            {
              count: 1,
              resolution_x,
              resolution_y,
              pixel_format,
              fps,
              file_mb,
            },
          ])
        }
      >
        添加另一组相机
      </button>
    </div>
  );
}
