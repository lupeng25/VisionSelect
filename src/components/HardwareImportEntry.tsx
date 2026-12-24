import { useEffect, useRef, useState } from "react";
import { FileSpreadsheet, Upload, LoaderCircle } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { isAndroidApp, isDesktopApp } from "../platform";
import { request, errorText, saveHardwareData, nativeTables } from "../api";
import { kinds, titles, type Kind } from "../types";
import { Modal } from "./Modal";
import { TemplateDownload } from "./TemplateDownload";

export function HardwareImportEntry({
  kind: initialKind,
  onClose,
  onHistory,
  onAction,
  onFile,
}: {
  kind: Kind;
  onClose: () => void;
  onHistory: () => void;
  onAction: (mode: "new" | "paste" | "copy", kind: Kind) => void;
  onFile: (file: File, kind: Kind) => void;
}) {
  const [kind, setKind] = useState(initialKind);
  const [fields, setFields] = useState<{ key: string; label: string }[]>([]);
  const [xlsx, setXlsx] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [reading, setReading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const receiver = useRef(onFile);
  receiver.current = onFile;
  async function openPath(path: string) {
    const name = path.split(/[\\/]/).pop()!;
    if (/\.(xlsx|xls|csv)$/i.test(name)) {
      const file = new File([], name);
      nativeTables.set(file, path);
      return file;
    }
    const result = await invoke<{ name: string; content: string }>(
      "read_hardware_import_file",
      { path },
    );
    return new File(
      [Uint8Array.from(atob(result.content), (char) => char.charCodeAt(0))],
      result.name,
    );
  }
  async function choose() {
    if (!isDesktopApp()) {
      input.current?.click();
      return;
    }
    setReading(true);
    setError("");
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const path = await open({
        multiple: false,
        filters: [
          {
            name: "硬件参数文件",
            extensions: ["xlsx", "xls", "csv", "json", "sqlite", "db"],
          },
        ],
      });
      if (path) accept(await openPath(path));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setReading(false);
    }
  }
  function accept(file: File) {
    if (!/\.(xlsx|xls|csv|json|db|sqlite)$/i.test(file.name)) {
      setError("请选择 Excel、CSV、三维 JSON 或旧数据库文件。");
      return;
    }
    if (file.size > 32 * 1024 * 1024) {
      setError("文件超过 32 MB 限制。");
      return;
    }
    receiver.current(file, kind);
  }
  useEffect(() => {
    let current = true;
    setLoading(true);
    setFields([]);
    setXlsx("");
    setError("");
    request<{ key: string; label: string }[]>("table_import_fields", { kind })
      .then((result) => {
        if (current) setFields(result);
      })
      .catch((e) => {
        if (current) setError(errorText(e));
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [kind]);
  useEffect(() => {
    if (!isDesktopApp()) return;
    let disposed = false;
    let inFlight = false;
    let release: (() => void) | undefined;
    void import("@tauri-apps/api/webview")
      .then(async ({ getCurrentWebview }) => {
        const unlisten = await getCurrentWebview().onDragDropEvent((event) => {
          if (disposed || inFlight) return;
          if (event.payload.type !== "drop") {
            setDragging(
              event.payload.type === "enter" || event.payload.type === "over",
            );
            return;
          }
          setDragging(false);
          if (event.payload.paths.length !== 1) {
            setError("每次请选择一个文件。");
            return;
          }
          inFlight = true;
          setReading(true);
          setError("");
          void openPath(event.payload.paths[0])
            .then((file) => {
              if (!disposed) receiver.current(file, kind);
            })
            .catch((e) => {
              if (!disposed) setError(errorText(e));
            })
            .finally(() => {
              inFlight = false;
              if (!disposed) setReading(false);
            });
        });
        if (disposed) unlisten();
        else release = unlisten;
      })
      .catch((e) => {
        if (!disposed)
          setError("拖拽暂不可用，请点击选择文件。" + errorText(e));
      });
    return () => {
      disposed = true;
      release?.();
    };
  }, [kind]);
  return (
    <Modal
      title="添加硬件"
      subtitle="选择硬件分类，录入单台设备或批量导入。"
      onClose={onClose}
    >
      <div
        className="import-entry"
        onDragOver={(e) => {
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
          setDragging(true);
        }}
        onDragLeave={(e) => {
          if (
            !(e.relatedTarget instanceof Node) ||
            !e.currentTarget.contains(e.relatedTarget)
          )
            setDragging(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          if (reading) return;
          if (e.dataTransfer.files.length !== 1) {
            setError("每次请选择一个文件。");
            return;
          }
          accept(e.dataTransfer.files[0]);
        }}
      >
        {error && (
          <p className="notice error" role="alert">
            {error}
          </p>
        )}
        <label className="import-entry-kind">
          导入到分类
          <select
            aria-label="导入到分类"
            value={kind}
            disabled={reading}
            onChange={(e) => setKind(e.target.value as Kind)}
          >
            {kinds.map((k) => (
              <option key={k} value={k}>
                {titles[k]}
              </option>
            ))}
          </select>
        </label>
        <div className="hardware-actions">
          {(["new", "copy", "paste"] as const).map((mode, i) => (
            <button
              key={mode}
              disabled={reading}
              className={i === 0 ? "primary" : "secondary"}
              onClick={() => onAction(mode, kind)}
            >
              {["手动新增", "复制已有型号", "粘贴参数"][i]}
            </button>
          ))}
        </div>
        <div className={"import-drop-zone" + (dragging ? " dragging" : "")}>
          <span className="import-entry-icon">
            <FileSpreadsheet size={32} />
          </span>
          <h3>
            {reading
              ? "正在读取文件…"
              : isAndroidApp()
                ? "导入硬件参数文件"
                : "拖入硬件参数文件"}
          </h3>
          <p>批量导入与旧库迁移均先预览，确认后自动备份。</p>
          <button className="primary" disabled={reading} onClick={choose}>
            {reading ? (
              <LoaderCircle size={16} className="spin" />
            ) : (
              <Upload size={16} />
            )}
            选择文件
          </button>
          <input
            ref={input}
            type="file"
            className="hidden"
            aria-label="选择导入文件"
            accept=".xlsx,.xls,.csv,.json,.db,.sqlite"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) accept(file);
              e.target.value = "";
            }}
          />
          <small>
            支持 XLSX、XLS、CSV；也可导入用户硬件 JSON、三维 JSON 或旧 SQLite
            库。单文件不超过 32 MB。
          </small>
        </div>
        <div className="import-entry-template">
          <div>
            <strong>批量导入模板</strong>
            <p>Excel 含全部分类，CSV 仅含{titles[kind]}。</p>
          </div>
          <button
            className="secondary small"
            disabled={reading}
            onClick={async () => {
              setXlsx("");
              setReading(true);
              setError("");
              try {
                if (await saveHardwareData("硬件导入模板.xlsx"))
                  setXlsx("已生成硬件导入模板.xlsx");
              } catch (e) {
                setError(errorText(e));
              } finally {
                setReading(false);
              }
            }}
          >
            Excel 模板
          </button>
          <TemplateDownload
            kind={kind}
            fields={fields}
            disabled={loading || reading}
            label={loading ? "加载模板…" : "CSV 模板"}
          />
          {xlsx && (
            <p className="template-feedback" role="status">
              {xlsx}
            </p>
          )}
        </div>
        <button disabled={reading} className="text-button" onClick={onHistory}>
          变更历史与用户硬件导出
        </button>
      </div>
    </Modal>
  );
}
