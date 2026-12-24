import { ImportProgress } from "./ImportProgress";
import { useEffect, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  FileSpreadsheet,
  LoaderCircle,
} from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { request, errorText, nativeTables, saveHardwareData } from "../api";
import { kinds, titles, type Kind } from "../types";
import { Modal } from "./Modal";
import { TemplateDownload } from "./TemplateDownload";

interface Inspection {
  size?: number;
  encoding?: string;
  session: string;
  headers: string[];
  sample: { row: number; values: string[] }[];
  total: number;
  sheets: string[];
  sheet: string;
  fields: { key: string; label: string; numeric: boolean }[];
  mapping: (string | null)[];
}
interface Preview {
  report: string;
  matched: number;
  token: string | null;
  added: number;
  updated: number;
  skipped: number;
  unchanged: number;
  total: number;
  invalid: number;
  errors: { row: number; message: string }[];
  rows: {
    row: number;
    model: string;
    manufacturer: string;
    action: string;
    changes: { key: string; before: unknown; after: unknown }[];
  }[];
}
export interface ImportResult {
  imported: number;
  backup: string;
}
const actionNames: Record<string, string> = {
  added: "新增",
  updated: "更新",
  skipped: "跳过",
  unchanged: "无变化",
};
const display = (value: unknown) =>
  value == null || value === ""
    ? "空"
    : typeof value === "boolean"
      ? value
        ? "是"
        : "否"
      : String(value);
export function HardwareImport({
  file: initialFile,
  kind: initialKind,
  onClose,
  onImported,
}: {
  file: File;
  kind: Kind;
  onClose: () => void;
  onImported: (result: ImportResult, kind: Kind) => void;
}) {
  const [file, setFile] = useState(initialFile);
  const [kind, setKind] = useState(initialKind);
  const [encoding, setEncoding] = useState("auto");
  const [decodedAs, setDecodedAs] = useState("");
  const [content, setContent] = useState<string | null>(null);
  const [sheet, setSheet] = useState("");
  const [headerRow, setHeaderRow] = useState(1);
  const [delimiter, setDelimiter] = useState(
    initialFile.name.endsWith(".tsv.csv") ? "\t" : ",",
  );
  const [inspection, setInspection] = useState<Inspection | null>(null);
  const [mapping, setMapping] = useState<(string | null)[]>([]);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [patches, patch] = useState<Record<number, string[]>>({});
  const [excluded, exclude] = useState<number[]>([]);
  const [keep, retain] = useState<Record<number, string[]>>({});
  const [fix, correct] = useState<{ row: number; cells: string[] } | null>(
    null,
  );
  const [search, find] = useState("");
  const [filter, filterBy] = useState("");
  const [offset, seek] = useState(0);
  const [errorOffset, seekError] = useState(0);
  const [remember, rememberMapping] = useState(false);
  const mappingKey = (headers: string[]) =>
    "hardware.map.v1." + JSON.stringify([kind, headers]);
  const [policy, setPolicy] = useState("fill");
  const [skipInvalid, setSkipInvalid] = useState(false);
  const [busy, setBusy] = useState(false);
  const [inspecting, setInspecting] = useState(true);
  const [error, setError] = useState("");
  const path = nativeTables.get(file);
  const excel = /\.(xlsx|xls)$/i.test(file.name);
  const [readError, setReadError] = useState("");
  useEffect(() => {
    let current = true;
    setContent(null);
    setReadError("");
    setPreview(null);
    setInspection(null);
    patch({});
    exclude([]);
    retain({});
    correct(null);
    rememberMapping(false);
    void (async () => {
      if (file.size > 32 * 1024 * 1024)
        throw new Error("文件超过 32 MB 限制。");
      if (!/\.(xlsx|xls|csv)$/i.test(file.name))
        throw new Error("请选择 XLSX、XLS 或 CSV 文件。");
      if (path) {
        if (current) setContent("");
        return;
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      let result: string,
        label = "Excel";
      if (excel) {
        let binary = "";
        for (let i = 0; i < bytes.length; i += 16384)
          binary += String.fromCharCode(...bytes.subarray(i, i + 16384));
        result = btoa(binary);
      } else {
        label = encoding === "auto" ? "utf-8" : encoding;
        try {
          result = new TextDecoder(label, { fatal: true }).decode(bytes);
        } catch (e) {
          if (encoding !== "auto")
            throw new Error("所选编码无法读取文件，请切换编码。");
          label = "gb18030";
          result = new TextDecoder(label, { fatal: true }).decode(bytes);
        }
      }
      if (current) {
        setContent(result);
        setDecodedAs(label);
      }
    })().catch((e) => {
      if (current) setReadError(errorText(e));
    });
    return () => {
      current = false;
    };
  }, [file, encoding, excel, path]);
  useEffect(() => {
    let current = true;
    setPreview(null);
    setInspection(null);
    patch({});
    exclude([]);
    retain({});
    correct(null);
    rememberMapping(false);
    setError("");
    if (content == null) {
      setInspecting(false);
      return;
    }
    if (!Number.isInteger(headerRow) || headerRow < 1 || headerRow > 1000) {
      setInspecting(false);
      setError("表头行应为 1–1000 之间的整数。");
      return;
    }
    setInspecting(true);
    const timer = setTimeout(() => {
      const input = {
        encoding,
        kind,
        format: excel ? "excel" : "csv",
        content,
        sheet,
        header_row: headerRow,
        delimiter,
      };
      (path
        ? invoke<Inspection>("inspect_hardware_path", { path, payload: input })
        : request<Inspection>("table_session", input)
      )
        .then((result) => {
          if (!current) {
            void request("table_release", { session: result.session }).catch(
              () => {},
            );
            return;
          }
          if (result.encoding) setDecodedAs(result.encoding);
          if (current) {
            if (
              !sheet &&
              result.sheets.includes(titles[kind]) &&
              result.sheet !== titles[kind]
            ) {
              setSheet(titles[kind]);
              return;
            }
            setInspection(result);
            let next = result.mapping;
            try {
              const saved = JSON.parse(
                localStorage.getItem(mappingKey(result.headers)) ?? "null",
              );
              if (
                Array.isArray(saved) &&
                saved.length === next.length &&
                saved.every(
                  (k) => k === null || result.fields.some((f) => f.key === k),
                )
              ) {
                next = saved;
                rememberMapping(true);
              }
            } catch {
              /* 本地存储不可用时按表头识别 */
            }
            setMapping(next);
          }
        })
        .catch((e) => {
          if (current) setError(errorText(e));
        })
        .finally(() => {
          if (current) setInspecting(false);
        });
    }, 0);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [content, kind, excel, sheet, headerRow, delimiter, path, encoding]);
  useEffect(
    () => () => {
      if (inspection)
        void request("table_release", { session: inspection.session }).catch(
          () => {},
        );
    },
    [inspection],
  );
  const payload = {
    kind,
    session: inspection?.session,
    patches,
    excluded,
    keep,
    sheet,
    header_row: headerRow,
    delimiter,
    mapping,
    policy,
    skip_invalid: skipInvalid,
  };
  const ready =
    inspection &&
    inspection.total > 0 &&
    mapping.includes("model") &&
    mapping.includes("manufacturer") &&
    mapping.filter(Boolean).length === new Set(mapping.filter(Boolean)).size;
  async function page(next = 0, errors = 0, action = filter, query = search) {
    if (!preview) return;
    setBusy(true);
    try {
      const data = await request<Pick<Preview, "rows" | "errors" | "matched">>(
        "import_page",
        {
          report: preview.report,
          offset: next,
          error_offset: errors,
          filter: action,
          search: query,
        },
      );
      setPreview({ ...preview, ...data });
      seek(next);
      seekError(errors);
      filterBy(action);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  async function editRow(row: number) {
    setBusy(true);
    try {
      correct({
        row,
        cells:
          patches[row] ??
          (await request<string[]>("table_row", {
            session: inspection?.session,
            row,
          })),
      });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  async function exportErrors() {
    setBusy(true);
    try {
      const errors = await request<Preview["errors"]>("import_page", {
        report: preview?.report,
        all_errors: true,
      });
      const quote = (v: string) =>
        '"' + (/^[=+@-]/.test(v) ? "'" : "") + v.replaceAll('"', '""') + '"';
      await saveHardwareData(
        "导入错误.csv",
        "\ufeff原表行,错误原因\r\n" +
          errors.map((e) => e.row + "," + quote(e.message)).join("\r\n"),
      );
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  async function inspectChanges(overrides: Partial<typeof payload> = {}) {
    setBusy(true);
    setError("");
    setPreview(null);
    try {
      seek(0);
      seekError(0);
      find("");
      filterBy("");
      correct(null);
      const result = await request<Preview>("table_import_preview", {
        ...payload,
        ...overrides,
      });
      setPreview(result);
      if (inspection)
        try {
          const key = mappingKey(inspection.headers);
          if (remember) localStorage.setItem(key, JSON.stringify(mapping));
          else localStorage.removeItem(key);
        } catch {
          setError("无法在本机记住字段对应，本次预览仍可使用。");
        }
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  async function commit() {
    if (!preview?.token) return;
    setBusy(true);
    setError("");
    try {
      onImported(
        await request<ImportResult>("import_commit", {
          token: preview.token,
          name: file.name,
        }),
        kind,
      );
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title="导入硬件参数表"
      subtitle="对应字段、核对差异，再写入产品库。"
      wide
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <fieldset className="hardware-import" disabled={busy}>
        <ol className="import-steps" aria-label="导入步骤">
          <li className={!preview ? "active" : ""}>1 · 文件与字段</li>
          <li className={preview ? "active" : ""}>2 · 差异与校验</li>
          <li>3 · 确认导入</li>
        </ol>
        {(readError || error) && (
          <div className="notice error" role="alert">
            {readError || error}
          </div>
        )}
        {!preview ? (
          <>
            <div className="import-file-heading">
              <FileSpreadsheet size={23} />
              <div>
                <strong>{file.name}</strong>
                <small>
                  {((inspection?.size ?? file.size) / 1024).toFixed(1)} KB
                  {decodedAs ? ` · ${decodedAs.toUpperCase()}` : ""}
                </small>
              </div>
              <label className="secondary small">
                更换文件
                <input
                  className="hidden"
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  aria-label="更换参数表"
                  disabled={busy}
                  onChange={(event) => {
                    const next = event.target.files?.[0];
                    if (next) {
                      setFile(next);
                      setDelimiter(",");
                      setSheet("");
                      setHeaderRow(1);
                    }
                    event.target.value = "";
                  }}
                />
              </label>
            </div>
            <div className="import-options">
              <label>
                硬件分类
                <select
                  aria-label="导入硬件分类"
                  value={kind}
                  disabled={busy}
                  onChange={(e) => setKind(e.target.value as Kind)}
                >
                  {kinds.map((k) => (
                    <option key={k} value={k}>
                      {titles[k]}
                    </option>
                  ))}
                </select>
              </label>
              {excel ? (
                <label>
                  工作表
                  <select
                    aria-label="工作表"
                    value={sheet || inspection?.sheet || ""}
                    disabled={busy || !inspection}
                    onChange={(e) => {
                      const name = e.target.value;
                      setSheet(name);
                      const target = kinds.find((k) => titles[k] === name);
                      if (target) setKind(target);
                    }}
                  >
                    {inspection?.sheets.map((name) => (
                      <option key={name}>{name}</option>
                    ))}
                  </select>
                </label>
              ) : (
                <>
                  <label>
                    文件编码
                    <select
                      aria-label="CSV 编码"
                      value={encoding}
                      onChange={(e) => setEncoding(e.target.value)}
                    >
                      <option value="auto">自动识别</option>
                      <option value="utf-8">UTF-8</option>
                      <option value="gb18030">GB18030 / GBK</option>
                    </select>
                  </label>
                  <label>
                    分隔符
                    <select
                      aria-label="CSV 分隔符"
                      value={delimiter}
                      onChange={(e) => setDelimiter(e.target.value)}
                    >
                      <option value=",">逗号</option>
                      <option value=";">分号</option>
                      <option value={"\t"}>制表符</option>
                    </select>
                  </label>
                </>
              )}
              <label>
                表头所在行
                <input
                  aria-label="表头所在行"
                  type="number"
                  min="1"
                  max="1000"
                  step="1"
                  value={Number.isFinite(headerRow) ? headerRow : ""}
                  onChange={(e) => setHeaderRow(e.target.valueAsNumber)}
                />
              </label>
            </div>
            {inspecting ? (
              <p role="status">
                <LoaderCircle size={14} className="spin" /> 正在读取参数表…
              </p>
            ) : (
              inspection && (
                <>
                  <div className="import-section-heading">
                    <h3>
                      字段对应{" "}
                      <small>
                        {inspection.headers.length} 列 · {inspection.total}{" "}
                        条记录
                      </small>
                    </h3>
                    <TemplateDownload
                      kind={kind}
                      fields={inspection.fields.filter(
                        (f) => !["resolution", "working_range"].includes(f.key),
                      )}
                      disabled={busy}
                      label="下载 CSV 表头模板"
                      className="text-button"
                    />
                  </div>
                  <p className="import-help">
                    请依据对应型号规格表补录三维曝光上下限、编码器频率及外触发能力。相机额定带宽需同时标明带宽来源为“原厂规格”。未知值留空。型号和厂家为必填项。未识别列可手动对应或忽略；无单位数值按目标单位读取，支持
                    mm、μm、fps 等明确单位。Excel 公式读取文件中已保存的结果。
                  </p>
                  {!inspection.headers.length || !inspection.total ? (
                    <p className="notice error">
                      表头或数据为空，请选择其他工作表或调整表头行。
                    </p>
                  ) : (
                    <div className="import-table-scroll">
                      <table className="import-table">
                        <thead>
                          <tr>
                            <th>原始表头</th>
                            <th>样例数据</th>
                            <th>导入到字段</th>
                          </tr>
                        </thead>
                        <tbody>
                          {inspection.headers.map((header, index) => (
                            <tr key={index}>
                              <td>
                                {header || `第 ${index + 1} 列（无表头）`}
                              </td>
                              <td
                                title={inspection.sample
                                  .map((s) => s.values[index] || "空")
                                  .join(" / ")}
                              >
                                {inspection.sample
                                  .slice(0, 2)
                                  .map((s) => s.values[index] || "空")
                                  .join(" / ")}
                              </td>
                              <td>
                                <select
                                  aria-label={`第 ${index + 1} 列字段对应`}
                                  value={mapping[index] || ""}
                                  onChange={(e) =>
                                    setMapping((values) =>
                                      values.map((v, i) =>
                                        i === index
                                          ? e.target.value || null
                                          : v,
                                      ),
                                    )
                                  }
                                >
                                  <option value="">忽略此列</option>
                                  {inspection.fields.map((f) => (
                                    <option key={f.key} value={f.key}>
                                      {f.label}
                                      {["model", "manufacturer"].includes(f.key)
                                        ? "（必填）"
                                        : ""}
                                    </option>
                                  ))}
                                </select>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                  {!ready && (
                    <p className="import-help">
                      请保证型号与厂家已对应，且每个目标字段只对应一列。
                    </p>
                  )}
                </>
              )
            )}
            <label className="import-skip">
              <input
                type="checkbox"
                checked={remember}
                onChange={(e) => rememberMapping(e.target.checked)}
              />
              在本机记住此分类和表头的字段对应
            </label>
            <div className="import-policy">
              <label>
                同厂家、同型号记录
                <select
                  aria-label="重复型号处理"
                  value={policy}
                  onChange={(e) => setPolicy(e.target.value)}
                >
                  <option value="fill">仅补充空参数（推荐）</option>
                  <option value="skip">跳过已有型号</option>
                  <option value="replace">覆盖表中提供的参数</option>
                </select>
              </label>
              <p>空单元格不清除已有参数；当前文件内的重复型号会标为错误。</p>
            </div>
            <label className="import-skip">
              <input
                type="checkbox"
                checked={skipInvalid}
                onChange={(e) => setSkipInvalid(e.target.checked)}
              />
              跳过错误行，仅导入通过校验的记录
            </label>
          </>
        ) : (
          <>
            <div className="import-summary" aria-label="合并预览">
              <div>
                <strong>{preview.added}</strong>新增
              </div>
              <div>
                <strong>{preview.updated}</strong>更新
              </div>
              <div>
                <strong>{preview.skipped + preview.unchanged}</strong>保留原记录
              </div>
              <div>
                <strong>{preview.invalid}</strong>错误行
              </div>
            </div>
            <p className="import-help">
              处理方式：
              {policy === "fill"
                ? "仅补充空参数"
                : policy === "skip"
                  ? "跳过已有型号"
                  : "覆盖表中提供的参数"}
              。
              {skipInvalid
                ? "已选择跳过错误行。"
                : "存在错误行时整批不写入，请返回修改或选择跳过。"}
              共 {preview.total} 条记录，已排除 {excluded.length} 行。
            </p>
            {!!preview.errors.length && (
              <div className="import-errors" role="alert">
                <strong>需要处理的行</strong>
                <button className="text-button" onClick={exportErrors}>
                  导出全部错误
                </button>
                <ul>
                  {preview.errors.map((e, i) => (
                    <li key={i}>
                      第 {e.row} 行：{e.message}
                      <button
                        className="text-button"
                        onClick={() => editRow(e.row)}
                      >
                        修正
                      </button>
                      <button
                        className="text-button"
                        onClick={() => {
                          const next = [...excluded, e.row];
                          exclude(next);
                          void inspectChanges({ excluded: next });
                        }}
                      >
                        排除此行
                      </button>
                      {fix?.row === e.row && (
                        <div className="import-correction">
                          {Array.from(
                            {
                              length: Math.max(
                                fix.cells.length,
                                inspection?.headers.length ?? 0,
                              ),
                            },
                            (_, i) => (
                              <label key={i}>
                                {inspection?.headers[i] || "多余列（请清空）"}
                                <input
                                  value={fix.cells[i] ?? ""}
                                  onChange={(event) => {
                                    const cells = Array.from(
                                      {
                                        length: Math.max(
                                          fix.cells.length,
                                          i + 1,
                                        ),
                                      },
                                      (_, j) =>
                                        j === i
                                          ? event.target.value
                                          : (fix.cells[j] ?? ""),
                                    );
                                    correct({ ...fix, cells });
                                  }}
                                />
                              </label>
                            ),
                          )}
                          <button
                            className="secondary small"
                            onClick={() => {
                              const next = { ...patches, [fix.row]: fix.cells };
                              patch(next);
                              void inspectChanges({ patches: next });
                            }}
                          >
                            应用并重新检查
                          </button>
                          <button onClick={() => correct(null)}>
                            取消修改
                          </button>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
                {preview.invalid > preview.errors.length && (
                  <div className="hardware-actions">
                    <button
                      disabled={!errorOffset}
                      onClick={() => page(offset, errorOffset - 100)}
                    >
                      上一页错误
                    </button>
                    {errorOffset + 1}–{errorOffset + preview.errors.length} /{" "}
                    {preview.invalid}
                    <button
                      disabled={errorOffset + 100 >= preview.invalid}
                      onClick={() => page(offset, errorOffset + 100)}
                    >
                      下一页错误
                    </button>
                  </div>
                )}
              </div>
            )}
            <div className="hardware-actions">
              <input
                type="search"
                aria-label="搜索差异"
                placeholder="厂家或型号"
                value={search}
                onChange={(e) => find(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void page();
                }}
              />
              <button className="secondary small" onClick={() => page()}>
                查找
              </button>
              <select
                aria-label="按处理方式筛选"
                value={filter}
                onChange={(e) => page(0, 0, e.target.value)}
              >
                <option value="">全部处理方式</option>
                {Object.entries(actionNames).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
              <button
                disabled={!offset}
                onClick={() => page(offset - 100, errorOffset)}
              >
                上一页
              </button>
              {preview.matched ? offset + 1 : 0}–{offset + preview.rows.length}{" "}
              / {preview.matched}
              <button
                disabled={offset + 100 >= preview.matched}
                onClick={() => page(offset + 100, errorOffset)}
              >
                下一页
              </button>
              {(excluded.length > 0 || Object.keys(keep).length > 0) && (
                <button
                  onClick={() => {
                    exclude([]);
                    retain({});
                    void inspectChanges({ excluded: [], keep: {} });
                  }}
                >
                  重置排除与保留
                </button>
              )}
            </div>
            <div className="import-table-scroll">
              <table className="import-table import-diff">
                <thead>
                  <tr>
                    <th>原表行 / 型号</th>
                    <th>处理</th>
                    <th>参数变化</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.rows.map((row) => (
                    <tr key={row.row}>
                      <td>
                        <small>
                          第 {row.row} 行 · {row.manufacturer}
                        </small>
                        <strong>{row.model}</strong>
                      </td>
                      <td>
                        {actionNames[row.action]}
                        <button
                          className="text-button"
                          onClick={() => {
                            const next = [...excluded, row.row];
                            exclude(next);
                            void inspectChanges({ excluded: next });
                          }}
                        >
                          排除
                        </button>
                      </td>
                      <td>
                        {row.changes.length ? (
                          <details>
                            <summary>{row.changes.length} 项参数变化</summary>
                            <dl>
                              {row.changes.map((c) => (
                                <div key={c.key}>
                                  <dt>
                                    {inspection?.fields.find(
                                      (f) => f.key === c.key,
                                    )?.label || c.key}
                                  </dt>
                                  <dd>
                                    <del>{display(c.before)}</del>
                                    <ArrowRight size={12} />
                                    <span>{display(c.after)}</span>
                                    {row.action === "updated" && (
                                      <button
                                        className="text-button"
                                        onClick={() => {
                                          const next = {
                                            ...keep,
                                            [row.row]: [
                                              ...(keep[row.row] ?? []),
                                              c.key,
                                            ],
                                          };
                                          retain(next);
                                          void inspectChanges({ keep: next });
                                        }}
                                      >
                                        保留原值
                                      </button>
                                    )}
                                  </dd>
                                </div>
                              ))}
                            </dl>
                          </details>
                        ) : (
                          "保留现有参数"
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!preview.token && !preview.invalid && (
              <p className="import-help">没有需要写入的变化。</p>
            )}
          </>
        )}
      </fieldset>
      <footer className="import-footer">
        <p>提交前自动备份。已有方案的设备快照保持不变。</p>
        <div>
          {preview ? (
            <>
              <button
                className="secondary"
                disabled={busy}
                onClick={() => {
                  setPreview(null);
                  setError("");
                }}
              >
                <ArrowLeft size={14} />
                返回调整
              </button>
              <button
                className="primary"
                disabled={busy || !preview.token || !!fix}
                onClick={() => void commit()}
              >
                {busy ? (
                  <ImportProgress />
                ) : (
                  `确认导入 ${preview.added + preview.updated} 条`
                )}
              </button>
            </>
          ) : (
            <>
              <button className="secondary" disabled={busy} onClick={onClose}>
                取消
              </button>
              <button
                className="primary"
                disabled={busy || inspecting || !ready || !!readError}
                onClick={() => void inspectChanges()}
              >
                {busy ? "正在校验…" : "检查导入差异"}
                <ArrowRight size={14} />
              </button>
            </>
          )}
        </div>
      </footer>
    </Modal>
  );
}
