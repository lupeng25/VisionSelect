import { useEffect, useState } from "react";
import { request, errorText } from "../api";
import { titles, type Kind, type Hardware, type CatalogPage } from "../types";
import { specificationLabels } from "../format";
import { Modal } from "./Modal";
import "./hardware-editor.css";

export type EditorMode = "new" | "copy" | "edit" | "paste";
type Values = Record<string, string>;
type Field = { key: string; label: string; numeric: boolean };
type Checked = {
  item: Hardware;
  existing: Hardware | null;
  rate: number | null;
};
const choices: Record<string, string[]> = {
  color_mode: ["Mono", "Color"],
  pixel_format: ["Mono8", "Mono10", "Mono12", "BayerRG8", "RGB8"],
  shutter_type: ["Global", "Rolling"],
  interface: ["GigE", "USB3", "5GigE", "10GigE", "Camera Link", "CoaXPress"],
  lens_mount: ["C", "CS", "F", "M42", "M12"],
  lens_type: ["定焦", "远心", "物方远心", "双远心", "线扫", "Zoom"],
  light_type: ["Ring", "Bar", "Coaxial", "Dome", "Backlight"],
  color: ["White", "Red", "Blue", "Green", "IR", "UV"],
  technology: ["线激光轮廓", "结构光", "双目立体视觉", "ToF"],
  supportsEncoder: ["是", "否"],
  supportsExternalTrigger: ["是", "否"],
  status: ["在售", "停产", "待确认"],
  bandwidth_source: ["原厂规格", "估算"],
};
function primary(kind: Kind, v: Values) {
  switch (kind) {
    case "camera":
      return [
        "resolution_x",
        "resolution_y",
        "pixel_size_um",
        "max_fps",
        "interface",
        "lens_mount",
        "color_mode",
        "pixel_format",
        "shutter_type",
        "sensor_model",
      ];
    case "lens":
      return [
        "lens_type",
        "lens_mount",
        ...(/远心|telecentric|FixedMagnification/i.test(v.lens_type)
          ? ["pmag", "nominal_wd_mm", "wd_tolerance_mm", "dof_mm"]
          : ["focal_length_mm", "min_wd_mm", "f_number"]),
        "image_circle_mm",
      ];
    case "light":
      return [
        "light_type",
        "color",
        "wavelength_nm",
        "mode",
        "active_width_mm",
        ...(/ring|环形|dome|穹顶/i.test(v.light_type)
          ? []
          : ["active_height_mm"]),
        "power_w",
        "voltage_v",
      ];
    case "three_d":
      return [
        "technology",
        "referenceDistanceMm",
        "workingDistanceMinMm",
        "workingDistanceMaxMm",
        "xFovReferenceMm",
        "zRepeatabilityUm",
        ...(/激光|轮廓|laser|profile/i.test(v.technology)
          ? [
              "profilePoints",
              "scanRateMaxHz",
              "supportsEncoder",
              "supportsExternalTrigger",
            ]
          : ["xFovNearMm", "xFovFarMm", "zMeasurementRangeMm"]),
      ];
  }
}
function draft(h?: Hardware, copy = false): Values {
  const v: Values = { manufacturer: "", model: "" };
  if (h)
    for (const [key, value] of Object.entries(h.specs)) {
      if (
        value != null &&
        (!copy ||
          Number(value) !== 0 ||
          [
            "wd_tolerance_mm",
            "telecentricity_deg",
            "distortion_percent",
            "supportsEncoder",
            "supportsExternalTrigger",
          ].includes(key)) &&
        typeof value !== "object" &&
        (!copy ||
          ![
            "model",
            "source_url",
            "status",
            "notes",
            "bandwidth_source",
          ].includes(key))
      )
        v[key] = String(value);
    }
  return v;
}
function Metrics({ checked }: { checked: Checked }) {
  const s = checked.item.specs;
  const [x, y, p] = [
    Number(s.resolution_x),
    Number(s.resolution_y),
    Number(s.pixel_size_um),
  ];
  if (checked.item.kind !== "camera" || !x || !y) return null;
  return (
    <div className="hardware-metrics">
      <strong>{((x * y) / 1e6).toFixed(2)} MP</strong>
      {!!p && (
        <p>
          靶面 {((x * p) / 1000).toFixed(2)} × {((y * p) / 1000).toFixed(2)} mm
          <br />
          对角线 {((Math.hypot(x, y) * p) / 1000).toFixed(2)} mm
        </p>
      )}
      <p>
        {checked.rate != null
          ? "满帧数据量约 " + checked.rate.toFixed(2) + " MB/s（不含协议开销）"
          : "填写帧率和传输像素格式后估算数据量"}
      </p>
    </div>
  );
}
export function HardwareEditor({
  kind,
  mode,
  item,
  brands,
  onClose,
  onSaved,
  onFile,
}: {
  kind: Kind;
  mode: EditorMode;
  item?: Hardware;
  brands: string[];
  onClose: () => void;
  onSaved: (item: Hardware, use: boolean, again: boolean) => void;
  onFile: (file: File) => void;
}) {
  const [step, setStep] = useState<EditorMode>(
    item && mode === "copy" ? "new" : mode,
  );
  const [v, set] = useState(() => draft(item, mode === "copy"));
  const [fields, setFields] = useState<Field[]>([]);
  const [checked, check] = useState<Checked | null>(null);
  const [problem, setProblem] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [search, searchFor] = useState("");
  const [results, list] = useState<Hardware[]>([]);
  const [text, paste] = useState("");
  const [confirmed, confirm] = useState(false);
  const [replace, choose] = useState<string[]>([]);
  const editing = step === "edit";
  const form = editing || step === "new";
  const keys = primary(kind, v);
  const values = Object.fromEntries(
    fields
      .filter(
        (f) =>
          v[f.key] !== undefined &&
          (!editing ||
            ["manufacturer", "model"].includes(f.key) ||
            String(item?.specs[f.key]) !== v[f.key]),
      )
      .map((f) => [f.key, v[f.key]]),
  );
  const body = JSON.stringify({ kind, values });
  useEffect(() => {
    let live = true;
    request<Field[]>("table_import_fields", { kind })
      .then((data) => {
        if (live)
          setFields(
            data.filter(
              (f) => !["resolution", "working_range"].includes(f.key),
            ),
          );
      })
      .catch((e) => {
        if (live) setError(errorText(e));
      });
    return () => {
      live = false;
    };
  }, [kind]);
  useEffect(() => {
    if (step !== "copy") return;
    let live = true;
    const timer = setTimeout(
      () =>
        request<CatalogPage>("catalog", { kind, search, limit: 20 })
          .then((data) => {
            if (live) list(data.items);
          })
          .catch((e) => {
            if (live) setError(errorText(e));
          }),
      100,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [kind, step, search]);
  useEffect(() => {
    if (!form || !fields.length || !v.model?.trim() || !v.manufacturer?.trim())
      return;
    let live = true;
    const timer = setTimeout(
      () =>
        request<Checked>("hardware_check", JSON.parse(body))
          .then((data) => {
            if (live) check(data);
          })
          .catch((e) => {
            if (live) setProblem(errorText(e));
          }),
      10,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [form, fields.length, body, v.model, v.manufacturer]);
  function update(next: Values) {
    set(next);
    check(null);
    setError("");
    setProblem("");
    setNotice("");
    confirm(false);
    choose([]);
  }
  const existing = checked?.existing;
  const conflicts = Object.entries(checked?.item.specs ?? {}).filter(
    ([k, n]) =>
      !["model", "manufacturer"].includes(k) &&
      existing?.specs[k] != null &&
      String(existing.specs[k]) !== "" &&
      String(existing.specs[k]) !== String(n),
  );
  const clear = editing
    ? Object.keys(values).filter(
        (k) =>
          !values[k].trim() && item?.specs[k] != null && item.specs[k] !== "",
      )
    : [];
  const ready =
    checked && (editing ? existing?.id === item?.id : !existing || confirmed);
  async function save(use: boolean, again = false) {
    if (!ready || busy) return;
    setError("");
    setBusy(true);
    try {
      const result = await request<{
        token: string | null;
        errors: { message: string }[];
      }>("hardware_preview", {
        kind,
        values,
        expected: editing ? item : existing,
        confirmed: editing || confirmed,
        policy: "replace",
        keep: {
          1: editing
            ? []
            : conflicts.map(([k]) => k).filter((k) => !replace.includes(k)),
        },
        clear,
      });
      if (!result.token)
        throw Error(
          result.errors[0]?.message ||
            "没有可写入的变化，请修改参数或选择要更新的字段。",
        );
      const saved = await request<{ item: Hardware }>("import_commit", {
        token: result.token,
      });
      if (again) {
        update({ manufacturer: v.manufacturer, model: "" });
        setNotice(saved.item.model + " 已保存，可继续录入。");
        document
          .querySelector<HTMLInputElement>(".hardware-editor input[name=model]")
          ?.focus();
      }
      onSaved(saved.item, use, again);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  async function convert() {
    setBusy(true);
    setError("");
    try {
      const data = await request<{ values: Values; ignored: string[] }>(
        "hardware_paste",
        { kind, text },
      );
      update({ ...draft(), ...data.values });
      setStep("new");
      setNotice(
        data.ignored.length
          ? "未识别或重复的行：" + data.ignored.join("、")
          : "已识别参数，请核对数值和单位。",
      );
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  function field(key: string) {
    const f = fields.find((a) => a.key === key);
    if (!f) return null;
    const options = key === "manufacturer" ? brands : choices[key];
    const identity = key === "model" || key === "manufacturer";
    return (
      <label key={key}>
        {f.label}
        {identity ? " *" : ""}
        <input
          name={key}
          required={identity}
          disabled={editing && identity}
          list={options ? "suggest-" + key : undefined}
          value={v[key] ?? ""}
          onChange={(e) => update({ ...v, [key]: e.target.value })}
          placeholder={identity ? "必填" : f.numeric ? "可带单位" : "选填"}
        />
        {options && (
          <datalist id={"suggest-" + key}>
            {options.map((x) => (
              <option value={x} key={x} />
            ))}
          </datalist>
        )}
      </label>
    );
  }
  const extra = fields
    .map((f) => f.key)
    .filter(
      (k) =>
        !["manufacturer", "model", "source_url", "notes", ...keys].includes(k),
    );
  const missing = keys.filter((k) => !v[k]?.trim() && !existing?.specs[k]);
  const close = () => {
    if (!busy) onClose();
  };
  return (
    <Modal
      title={
        {
          new: "新增硬件",
          edit: "编辑硬件",
          copy: "复制已有型号",
          paste: "粘贴参数",
        }[step]
      }
      subtitle={
        titles[kind] +
        " · " +
        (editing
          ? "厂家和型号不可修改，如需新型号请复制。"
          : "仅厂家和型号必填，未知参数请留空。")
      }
      wide={form}
      onClose={close}
    >
      <fieldset disabled={busy} className="hardware-editor">
        <div className="hardware-editor-scroll">
          {step === "copy" && (
            <>
              <label>
                搜索厂家或型号
                <input
                  value={search}
                  onChange={(e) => searchFor(e.target.value)}
                />
              </label>
              {results.map((h) => (
                <button
                  key={h.id}
                  className="hardware-copy"
                  onClick={() => {
                    update(draft(h, true));
                    setStep("new");
                    setNotice(
                      "已复制 " + h.model + " 的参数，请填写新型号并核实规格。",
                    );
                  }}
                >
                  {h.manufacturer} · {h.model}
                </button>
              ))}
            </>
          )}
          {step === "paste" && (
            <>
              <label>
                粘贴规格参数或 Excel 区域
                <textarea
                  rows={10}
                  value={text}
                  onChange={(e) => paste(e.target.value)}
                  placeholder={
                    "厂家：Basler\n型号：示例型号\n分辨率：2592×1944\n像元尺寸：2.2 μm"
                  }
                />
              </label>
              <p>
                单台参数每行一项。批量数据第一行需包含表头，列之间用制表符分隔。
              </p>
              <div className="hardware-actions">
                <button
                  className="primary"
                  disabled={!text.trim()}
                  onClick={convert}
                >
                  识别单台参数
                </button>
                <button
                  className="secondary"
                  disabled={!text.includes("\t")}
                  onClick={() => onFile(new File([text], "剪贴板.tsv.csv"))}
                >
                  按表格导入
                </button>
              </div>
            </>
          )}
          {notice && (
            <p className="notice" role="status">
              {notice}
            </p>
          )}
          {form && (
            <div className="hardware-editor-grid">
              <div>
                <div className="hardware-fields">
                  {field("manufacturer")}
                  {field("model")}
                </div>
                <h3>选型参数</h3>
                <div className="hardware-fields">{keys.map(field)}</div>
                <details>
                  <summary>更多规格与产品信息</summary>
                  <div className="hardware-fields">{extra.map(field)}</div>
                </details>
                <div className="hardware-fields">
                  {field("source_url")}
                  {field("notes")}
                </div>
              </div>
              <aside>
                <h3>参数核对</h3>
                {checked && checked.item.manufacturer !== v.manufacturer && (
                  <p>厂家将统一为 {checked.item.manufacturer}</p>
                )}
                {checked && <Metrics checked={checked} />}
                {problem ? (
                  <p role="alert" className="notice error">
                    {problem}
                  </p>
                ) : !checked ? (
                  <p>填写厂家和型号后自动查重。</p>
                ) : existing ? (
                  <>
                    <strong>
                      {editing
                        ? "正在编辑用户资料"
                        : "已有相同型号 · " + existing.origin}
                    </strong>
                    {!editing && (
                      <>
                        <p>默认只补充空值。勾选要覆盖的参数。</p>
                        {conflicts.map(([k, n]) => (
                          <label key={k}>
                            <input
                              type="checkbox"
                              checked={replace.includes(k)}
                              onChange={(e) => {
                                choose(
                                  e.target.checked
                                    ? [...replace, k]
                                    : replace.filter((x) => x !== k),
                                );
                                confirm(false);
                              }}
                            />
                            {specificationLabels[k] ?? k} ·{" "}
                            {String(existing.specs[k])} → {String(n)}
                          </label>
                        ))}
                        <label>
                          <input
                            type="checkbox"
                            checked={confirmed}
                            onChange={(e) => confirm(e.target.checked)}
                          />
                          确认更新已有型号
                        </label>
                      </>
                    )}
                    {clear.length > 0 && (
                      <p>
                        保存将清空{" "}
                        {clear
                          .map((k) => specificationLabels[k] ?? k)
                          .join("、")}
                      </p>
                    )}
                  </>
                ) : (
                  <strong>新型号</strong>
                )}
                {kind === "camera" &&
                  missing.some((k) =>
                    ["resolution_x", "resolution_y", "pixel_size_um"].includes(
                      k,
                    ),
                  ) && (
                    <p>补齐水平像素、垂直像素和像元尺寸后可计算靶面尺寸。</p>
                  )}
                {kind === "lens" &&
                  missing.some((k) =>
                    ["pmag", "focal_length_mm"].includes(k),
                  ) && (
                    <p>
                      补齐{keys.includes("pmag") ? "倍率" : "焦距"}
                      后可估算视场。
                    </p>
                  )}
                {kind === "three_d" &&
                  missing.some((k) => k.includes("workingDistance")) && (
                    <p>需补齐最近和最远工作距离才能校核安装范围。</p>
                  )}
                {missing.length > 0 && (
                  <p>
                    待补充 ·{" "}
                    {missing
                      .slice(0, 4)
                      .map(
                        (k) =>
                          fields.find((f) => f.key === k)?.label.split(" /")[0],
                      )
                      .join("、")}
                    {missing.length > 4 ? "等 " + missing.length + " 项" : ""}
                    。未知参数可稍后编辑。
                  </p>
                )}
              </aside>
            </div>
          )}
        </div>
        {error && (
          <p className="notice error" role="alert">
            {error}
          </p>
        )}
        {form && (
          <footer className="hardware-actions">
            <button className="secondary" onClick={close}>
              取消
            </button>
            {!editing && (
              <button
                className="secondary"
                disabled={!ready}
                onClick={() => save(false, true)}
              >
                保存并继续
              </button>
            )}
            <button
              className="secondary"
              disabled={!ready}
              onClick={() => save(false)}
            >
              保存
            </button>
            <button
              className="primary"
              disabled={!ready}
              onClick={() => save(true)}
            >
              保存并使用
            </button>
          </footer>
        )}
      </fieldset>
    </Modal>
  );
}
