import { num, type Scan, type Plan } from "../scan3d";
import type { Hardware } from "../types";

export function ScanPlot({
  scene: s,
  input: i,
  result: r,
  camera,
}: {
  scene: number;
  input: Scan;
  result: Plan;
  camera: Hardware | null;
}) {
  const f = (k: string) => Number(camera?.specs[k]) || 0;
  const near = f("xFovNearMm"),
    far = f("xFovFarMm"),
    min = f("workingDistanceMinMm"),
    max = f("workingDistanceMaxMm");
  const scaled = Boolean(
    min && max > min && near && far && r.near != null && r.far != null,
  );
  const from = scaled ? Math.min(min, r.near!) : 0,
    to = scaled ? Math.max(max, r.far!) : r.range;
  const y = (v: number) => 88 + (144 * (v - from)) / (to - from);
  const top = y(scaled ? r.near! : 0),
    bottom = y(scaled ? r.far! : r.range);
  const z = (bottom - top) / r.range;
  const scale = 240 / Math.max(r.width, near, far);
  const w = (i.width * scale) / 2,
    left = 200 - w;
  const wide = (r.width * scale) / 2;
  const lower = bottom - (i.bottom + i.tolerance) * z;
  const upper = lower - i.height * z;
  const outside =
    scaled &&
    (r.near! < min ||
      r.far! > max ||
      (Math.abs(r.near! - min) < 1e-6 && r.width > near));
  const color = outside ? "var(--danger)" : "var(--accent)";
  const bars =
    s === 2
      ? ([
          ["最低需要", r.min_hz],
          ["建议配置", r.recommended],
          ["当前运行", r.hz],
          ["相机标称", f("scanRateMaxHz")],
        ] as const)
      : ([
          ["采集负载", r.mbps],
          ["链路上限", i.link_mbps / 8],
          ["平均保存", r.hourly / 3.6],
        ] as const);
  const peak = Math.max(...bars.map((b) => b[1]));
  const ticks = Math.min(20, Math.max(1, Math.round(r.divider)));
  const cols = Math.min(
    14,
    Math.max(
      1,
      Math.round(((i.features ? i.dx : (r.x_um * 4) / 1000) * 1000) / r.x_um),
    ),
  );
  const rows = Math.min(
    10,
    Math.max(1, Math.round((i.features ? i.dy : r.interval * 3) / r.pitch)),
  );
  const time = 302 / Math.max(r.period, i.exposure + i.readout);
  const title = [
    "测量截面",
    "特征采样",
    "轮廓频率对比",
    "触发间距",
    "曝光时序",
    "数据流对比",
  ][s];
  const note = [
    scaled
      ? "按公开边界示意，虚线区域不用于中间截面求值。"
      : "工件基准面位于底部。选择相机后可核对测量边界。",
    "点阵展示特征局部，横向最多 14 点、纵向最多 10 行。",
    "建议频率按目标间距和采样裕量计算。标称值需核对实际模式。",
    i.trigger === "encoder"
      ? "每组脉冲触发一条轮廓，图中每组最多展示 20 个脉冲。"
      : "按匀速运动绘制，变速时定频触发的间距会变化。",
    "按串行时序估算，重叠曝光或 HDR 需使用原厂时序。",
    "按未压缩净载荷估算，不含包头、重传、对齐及额外处理开销。",
  ][s];
  return (
    <figure className="scan-plot">
      <h2>{title}</h2>
      <svg viewBox="0 0 400 286" role="img" aria-label={title + "示意图"}>
        <defs>
          <pattern
            id="profile-grid"
            width="16"
            height="16"
            patternUnits="userSpaceOnUse"
          >
            <circle
              cx="8"
              cy="8"
              r="1"
              fill="var(--line-strong)"
              opacity=".4"
            />
          </pattern>
        </defs>
        <rect width="400" height="286" rx="10" fill="url(#profile-grid)" />
        {s === 0 && (
          <>
            <path d="M200 54 V250" className="dim" />
            <rect
              x="160"
              y="17"
              width="80"
              height="36"
              rx="6"
              className="sensor"
            />
            <rect
              x="174"
              y="29"
              width="52"
              height="13"
              rx="4"
              fill="var(--surface)"
            />
            <path d="M182 36H218" stroke="var(--danger)" strokeWidth="3" />
            {scaled ? (
              <>
                <path
                  d={
                    "M" +
                    (200 - (near * scale) / 2) +
                    " " +
                    y(min) +
                    " h" +
                    near * scale +
                    " L" +
                    (200 + (far * scale) / 2) +
                    " " +
                    y(max) +
                    " h-" +
                    far * scale +
                    " Z"
                  }
                  fill="var(--accent-soft)"
                  stroke="var(--accent)"
                  strokeDasharray="5 4"
                />
                <text x="200" y={y(min) - 7}>
                  近端 {num(near)} mm
                </text>
                <text x="200" y={y(max) + 19}>
                  远端 {num(far)} mm
                </text>
              </>
            ) : (
              <text x="200" y="74">
                需求截面
              </text>
            )}
            <rect
              x={200 - wide}
              y={top}
              width={wide * 2}
              height={bottom - top}
              fill="none"
              stroke={color}
              strokeDasharray="4 3"
            />
            <path
              d={
                "M" +
                left +
                " " +
                lower +
                "V" +
                upper +
                "h" +
                2 * w +
                "V" +
                lower +
                "Z"
              }
              className="part"
              stroke={color}
            />
            <path d={"M55 " + lower + " H344"} className="dim" />
            <path
              d={
                "M49 " +
                top +
                "H61 M55 " +
                top +
                "V" +
                bottom +
                "M49 " +
                bottom +
                "H61"
              }
              stroke={color}
            />
            <text
              transform={"translate(37 " + (top + bottom) / 2 + ") rotate(-90)"}
            >
              Z {num(r.range)} mm
            </text>
            <text x="200" y="273">
              X 需求 {num(r.width)} mm
            </text>
            {lower - upper > 22 && w > 47 && (
              <text x="200" y={(upper + lower) / 2 + 4}>
                工件 {num(i.width)} mm
              </text>
            )}
          </>
        )}
        {s === 1 && (
          <>
            <rect
              x="89"
              y="54"
              width="222"
              height="169"
              rx="8"
              className="part"
            />
            <path
              d="M68 45H332l-6 -4m6 4l-6 4 M68 45V242l-4 -6m4 6l4 -6"
              className="axis"
            />
            <text x="200" y="30">
              X · {num(r.x_um)} μm
            </text>
            <text transform="translate(50 142) rotate(-90)">
              Y · {num(r.pitch)} mm
            </text>
            {Array.from({ length: rows }, (_, a) => (
              <g
                key={a}
                transform={
                  "translate(0 " + (54 + ((a + 0.5) * 169) / rows) + ")"
                }
              >
                <path d="M94 0H306" className="dim" />
                {Array.from({ length: cols }, (_, b) => (
                  <circle
                    key={b}
                    cx={89 + ((b + 0.5) * 222) / cols}
                    cy="0"
                    r="4"
                    fill="var(--accent)"
                  />
                ))}
              </g>
            ))}
            <text x="200" y="260">
              纵向按实际间距显示
            </text>
          </>
        )}
        {(s === 2 || s === 5) &&
          bars.map(([label, v], idx) => (
            <g key={label} transform={"translate(34 " + (36 + idx * 59) + ")"}>
              <text x="0" style={{ textAnchor: "start" }}>
                {label}
              </text>
              <text x="332" style={{ textAnchor: "end" }}>
                {v ? num(v) + (s === 2 ? " Hz" : " MB/s") : "待确认"}
              </text>
              <rect
                y="11"
                width="332"
                height="12"
                rx="5"
                fill="var(--line)"
                opacity=".6"
              />
              <rect
                y="11"
                width={(332 * v) / peak}
                height="12"
                rx="5"
                fill={
                  idx === 1
                    ? "var(--success)"
                    : (idx === 3 && v < r.hz) ||
                        (s === 5 && !idx && r.load > 100)
                      ? "var(--danger)"
                      : "var(--accent)"
                }
              />
            </g>
          ))}
        {s === 5 && (
          <text x="200" y="242">
            单件点阵 {i.points} × {r.lines}
          </text>
        )}
        {s === 3 && (
          <>
            <text x="200" y="42">
              {i.trigger === "encoder"
                ? "输入 " + num(r.pulse_hz) + " Hz"
                : "定频 " + num(r.hz) + " Hz"}
            </text>
            {[0, 1, 2].map((g) => (
              <g key={g} transform={"translate(" + (38 + 108 * g) + " 88)"}>
                <path d="M0 -28V135" className="dim" />
                {Array.from({ length: ticks }, (_, j) => (
                  <path
                    key={j}
                    transform={"translate(" + (108 * j) / ticks + " 0)"}
                    d={"M0 20v-37h" + 54 / ticks + "v37h" + 54 / ticks}
                    className="axis"
                  />
                ))}
                <path
                  d="M0 110v-39h17v39h91"
                  fill="none"
                  stroke="var(--accent)"
                  strokeWidth="2"
                />
              </g>
            ))}
            <text x="200" y="142">
              轮廓触发 {num(r.hz)} Hz
            </text>
            <text x="200" y="250">
              实际间距 {num(r.pitch)} mm
            </text>
          </>
        )}
        {s === 4 && (
          <>
            <text x="200" y="55">
              单周期 {num(r.period)} μs
            </text>
            <rect
              x="49"
              y="99"
              width="302"
              height="40"
              rx="5"
              fill="var(--line)"
            />
            <rect
              x="49"
              y="99"
              width={time * i.exposure}
              height="40"
              rx="4"
              fill="var(--accent)"
            />
            <rect
              x={49 + time * i.exposure}
              y="99"
              width={time * i.readout}
              height="40"
              fill="var(--warning)"
            />
            <path
              d={"M" + (49 + r.period * time) + " 77v87"}
              stroke="var(--danger)"
              strokeDasharray="4 3"
            />
            <text x="200" y="187">
              曝光 {num(i.exposure)} μs · 读出 {num(i.readout)} μs
            </text>
            <text x="200" y="221">
              {i.exposure > r.budget ? "超出" : "剩余"}{" "}
              {num(Math.abs(r.budget - i.exposure))} μs
            </text>
          </>
        )}
      </svg>
      <figcaption>{note}</figcaption>
    </figure>
  );
}
