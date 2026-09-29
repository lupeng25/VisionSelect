import { useEffect, useRef, useState } from "react";
import { Download, LoaderCircle } from "lucide-react";
import { downloadHardwareTemplate, errorText } from "../api";
import type { Kind } from "../types";

export function TemplateDownload({
  kind,
  fields,
  disabled = false,
  label = "下载模板",
  className = "secondary small",
}: {
  kind: Kind;
  fields: readonly { key: string }[];
  disabled?: boolean;
  label?: string;
  className?: string;
}) {
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(
    null,
  );
  const version = useRef(0);
  useEffect(() => {
    version.current++;
    setSaving(false);
    setNotice(null);
    return () => {
      version.current++;
    };
  }, [kind]);
  async function download() {
    if (saving) return;
    const current = ++version.current;
    setSaving(true);
    setNotice({ text: "正在准备模板…", error: false });
    try {
      const text = await downloadHardwareTemplate(kind, fields);
      if (current === version.current) setNotice({ text, error: false });
    } catch (e) {
      if (current === version.current)
        setNotice({
          text:
            "模板保存失败：" + errorText(e) + "。请重试或选择其他保存位置。",
          error: true,
        });
    } finally {
      if (current === version.current) setSaving(false);
    }
  }
  return (
    <div className="template-download">
      <button
        type="button"
        className={className}
        disabled={disabled || saving || !fields.length}
        aria-busy={saving}
        onClick={() => void download()}
      >
        {saving ? (
          <LoaderCircle size={14} className="spin" />
        ) : (
          <Download size={14} />
        )}
        {saving ? "正在保存…" : label}
      </button>
      {notice && (
        <p
          className={"template-feedback" + (notice.error ? " error" : "")}
          role={notice.error ? "alert" : "status"}
        >
          {notice.text}
        </p>
      )}
    </div>
  );
}
