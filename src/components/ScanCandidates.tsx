import { useState, useEffect } from "react";
import {
  ArrowUpRight,
  CheckCircle2,
  AlertCircle,
  HelpCircle,
} from "lucide-react";
import { request, errorText } from "../api";
import { Modal } from "./Modal";
import type { Hardware, Evaluation } from "../types";
import { num, statusNames, scanSource, type Scan, type Plan } from "../scan3d";

export function ScanChecks({ evaluation: e }: { evaluation: Evaluation }) {
  return (
    <div className="scan-checks">
      {e.checks.map((c) => (
        <details key={c.key}>
          <summary>
            <span>{c.title}</span>
            <span className={"scan-" + c.status}>{statusNames[c.status]}</span>
          </summary>
          {(c.actual != null || c.target != null) && (
            <p>
              当前 {num(c.actual)} {c.unit} · 要求 {num(c.target)} {c.unit}
            </p>
          )}
          <p>{c.detail}</p>
        </details>
      ))}
    </div>
  );
}
interface Match {
  id: string;
  manufacturer: string;
  model: string;
  group: number;
  preferred: boolean;
  failed: string[];
  unknown: string[];
  fov: number | null;
  range: number | null;
  pitch: number | null;
  repeat: number | null;
  rate: number | null;
  points: number | null;
}
const grades = ["满足已核实要求", "待确认", "存在冲突"];
const labels = ["passed", "unknown", "failed"];
const specs = [
  ["fov", "基准面覆盖", "mm"],
  ["range", "Z 量程", "mm"],
  ["pitch", "X 间隔", "μm"],
  ["repeat", "Z 重复精度", "μm"],
  ["rate", "标称频率", "Hz"],
  ["points", "轮廓点数", "点"],
] as const;
function Grade({ group }: { group: number }) {
  const Icon = [CheckCircle2, HelpCircle, AlertCircle][group];
  return (
    <span className={"scan-" + labels[group]}>
      <Icon size={14} />
      {grades[group]}
    </span>
  );
}
function Details({
  match: m,
  input,
  onUse,
}: {
  match: Match;
  input: Scan;
  onUse: (camera: Hardware, apply: boolean) => void;
}) {
  const [data, set] = useState<{ camera: Hardware; plan: Plan } | null>(null);
  const [error, fail] = useState("");
  useEffect(() => {
    let live = true;
    void (async () => {
      const camera = await request<Hardware>("scan_camera", { id: m.id });
      const points = Number(camera.specs.profilePoints);
      const plan = await request<Plan>("calculate_3d", {
        camera,
        input:
          Number.isInteger(points) && points > 0 ? { ...input, points } : input,
      });
      if (live) set({ camera, plan });
    })().catch((e) => {
      if (live) fail(errorText(e));
    });
    return () => {
      live = false;
    };
  }, [m.id, input]);
  const link = data && scanSource(data.camera);
  const [copied, copy] = useState(false);
  return (
    <article>
      <h3>{m.model}</h3>
      <p>
        {m.manufacturer} · <Grade group={m.group} />
      </p>
      {specs.map(([key, name, unit]) => (
        <div className="scan-pair" key={key}>
          <span>{name}</span>
          <strong>
            {num(m[key])} {m[key] != null ? unit : ""}
          </strong>
        </div>
      ))}
      {error ? (
        <p role="alert">{error}</p>
      ) : !data ? (
        <p>正在核对规格…</p>
      ) : (
        <>
          {[
            ["近端", "workingDistanceMinMm", "xFovNearMm"],
            ["参考", "referenceDistanceMm", "xFovReferenceMm"],
            ["远端", "workingDistanceMaxMm", "xFovFarMm"],
          ].map(([label, wd, fov]) => {
            const distance = Number(data.camera.specs[wd]),
              width = Number(data.camera.specs[fov]);
            if (!(distance > 0 || width > 0)) return null;
            return (
              <div className="scan-pair" key={wd}>
                <span>{label}距离 / 视场</span>
                <strong>
                  {distance > 0 ? num(distance) : "—"} /{" "}
                  {width > 0 ? num(width) : "—"} mm
                </strong>
              </div>
            );
          })}
          {data.plan.issues.map((v) => (
            <p key={v} className="scan-failed">
              {v}
            </p>
          ))}
          <div className="scan-choice-actions">
            <button
              className="secondary small"
              onClick={() => onUse(data.camera, false)}
            >
              带回计算
            </button>
            <button
              className="primary small"
              disabled={
                m.group === 2 ||
                !!data.plan.evaluation?.failed ||
                !!data.plan.issues.length
              }
              onClick={() => onUse(data.camera, true)}
            >
              应用到方案
            </button>
          </div>
          {link && (
            <p>
              <a href={link} target="_blank" rel="noopener noreferrer">
                资料来源
                <ArrowUpRight size={13} />
              </a>{" "}
              <button
                className="text-button"
                onClick={() =>
                  navigator.clipboard
                    .writeText(link)
                    .then(() => copy(true))
                    .catch(() => fail("请手动复制链接 " + link))
                }
              >
                {copied ? "已复制" : "复制链接"}
              </button>
            </p>
          )}
          {["profileSpecNote", "encoderLimitNote", "exposureLimitNote"].map(
            (key) =>
              data.camera.specs[key] ? (
                <p key={key}>{String(data.camera.specs[key])}</p>
              ) : null,
          )}
          {[
            ["encoderLimitSource", "编码器依据"],
            ["exposureLimitSource", "曝光依据"],
          ].map(([field, label]) => {
            const url = scanSource(data.camera, field);
            return url ? (
              <p key={field}>
                <a href={url} target="_blank" rel="noopener noreferrer">
                  {label} <ArrowUpRight size={13} />
                </a>
              </p>
            ) : null;
          })}
          {data.camera.specs.accuracyCondition != null && (
            <p>{String(data.camera.specs.accuracyCondition)}</p>
          )}
          {data.plan.evaluation && (
            <ScanChecks evaluation={data.plan.evaluation} />
          )}
        </>
      )}
    </article>
  );
}
export function ScanCandidates({
  input,
  result: r,
  onClose,
  onUse,
}: {
  input: Scan;
  result: Plan;
  onClose: () => void;
  onUse: (camera: Hardware, apply: boolean) => void;
}) {
  const [items, set] = useState<Match[] | null>(null);
  const [error, fail] = useState("");
  const [query, search] = useState("");
  const [page, seek] = useState(0);
  const [group, filter] = useState(-1);
  const [selected, select] = useState<Match[]>([]);
  const [detail, inspect] = useState<Match[]>([]);
  useEffect(() => {
    let live = true;
    request<Match[]>("match_3d", { input })
      .then((rows) => {
        if (live) set(rows);
      })
      .catch((e) => {
        if (live) fail(errorText(e));
      });
    return () => {
      live = false;
    };
  }, [input]);
  const visible = (items ?? []).filter(
    (m) =>
      (group === -1 || m.group === group) &&
      (m.manufacturer + " " + m.model)
        .toLowerCase()
        .includes(query.toLowerCase().trim()),
  );
  const per = 20;
  return (
    <Modal
      wide
      title={
        detail.length > 1
          ? "候选相机对比"
          : detail.length
            ? "匹配依据"
            : "筛选线激光轮廓仪"
      }
      subtitle={
        "视场 ≥ " +
        num(r.width) +
        " mm · 量程 ≥ " +
        num(r.range) +
        " mm · 运行 " +
        num(r.hz) +
        " Hz · X 间隔 ≤ " +
        num(r.x_um) +
        " μm"
      }
      onClose={() => (detail.length ? inspect([]) : onClose())}
    >
      <div className="scan-match">
        {r.issues.length > 0 && (
          <p className="notice error" role="alert">
            {r.issues.join("。")}。请先调整计算输入。
          </p>
        )}
        {detail.length ? (
          <>
            <button className="text-button" onClick={() => inspect([])}>
              返回候选列表
            </button>
            <div className="scan-compare">
              {detail.map((m) => (
                <Details key={m.id} match={m} input={input} onUse={onUse} />
              ))}
            </div>
          </>
        ) : error ? (
          <p role="alert">{error}</p>
        ) : !items ? (
          <p>正在核对设备…</p>
        ) : (
          <>
            <div className="scan-tools">
              <input
                type="search"
                placeholder="搜索厂家或型号"
                aria-label="搜索轮廓仪"
                value={query}
                onChange={(e) => {
                  search(e.target.value);
                  seek(0);
                }}
              />
              <select
                value={group}
                aria-label="匹配状态"
                onChange={(e) => {
                  filter(Number(e.target.value));
                  seek(0);
                }}
              >
                <option value={-1}>全部 {items.length} 款</option>
                {grades.map((name, k) => (
                  <option key={name} value={k}>
                    {name} · {items.filter((m) => m.group === k).length}
                  </option>
                ))}
              </select>
              <button
                className="secondary small"
                disabled={selected.length < 2}
                onClick={() => inspect(selected)}
              >
                对比已选 {selected.length} / 3
              </button>
              <button disabled={!selected.length} onClick={() => select([])}>
                清空
              </button>
            </div>
            <p>
              先列无硬性冲突的型号，缺失规格保留待确认。标称频率不保证当前模式可达。点击型号核对详情并带回计算。
            </p>
            <div className="scan-table">
              <table>
                <thead>
                  <tr>
                    <th>对比</th>
                    <th>厂家与型号</th>
                    {specs.slice(0, 5).map(([k, title, unit]) => (
                      <th key={k}>
                        {title}
                        <br />
                        {unit}
                      </th>
                    ))}
                    <th>选型结论</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.slice(page * per, (page + 1) * per).map((m) => (
                    <tr key={m.id}>
                      <td>
                        <input
                          type="checkbox"
                          aria-label={"对比 " + m.model}
                          checked={selected.includes(m)}
                          disabled={
                            selected.length >= 3 && !selected.includes(m)
                          }
                          onChange={(e) =>
                            select(
                              e.target.checked
                                ? [...selected, m]
                                : selected.filter((x) => x !== m),
                            )
                          }
                        />
                      </td>
                      <td>
                        <button
                          className="text-button"
                          onClick={() => inspect([m])}
                        >
                          {m.model}
                        </button>
                        <small>{m.manufacturer}</small>
                      </td>
                      {specs.slice(0, 5).map(([k]) => (
                        <td key={k}>{num(m[k])}</td>
                      ))}
                      <td>
                        <Grade group={m.group} />
                        <small>
                          {m.failed.length
                            ? m.failed.join("、")
                            : m.unknown.length
                              ? m.unknown.join("、")
                              : m.preferred
                                ? "达到建议频率"
                                : "需留意采样裕量"}
                        </small>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {!visible.length && <p>未找到匹配型号，请调整搜索或筛选条件。</p>}
            </div>
            <div className="scan-tools">
              <span>共 {visible.length} 款</span>
              <button disabled={page === 0} onClick={() => seek(page - 1)}>
                上一页
              </button>
              <span>
                {page + 1} / {Math.max(1, Math.ceil(visible.length / per))}
              </span>
              <button
                disabled={(page + 1) * per >= visible.length}
                onClick={() => seek(page + 1)}
              >
                下一页
              </button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
