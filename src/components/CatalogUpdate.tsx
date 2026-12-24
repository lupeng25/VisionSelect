import { useRef, useState, useEffect } from "react";
import { Database } from "lucide-react";
import { errorText, request } from "../api";
import { Modal } from "./Modal";

type Status = { version: number; previous: number | null; count: number };
type Preview = Status & {
  digest: string;
  counts: number[];
  added: number;
  removed: number;
};

function encode(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("无法读取资料包"));
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.readAsDataURL(file);
  });
}

export function CatalogUpdate({
  onChanged,
}: {
  onChanged: (message: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<Status>();
  const [next, setNext] = useState<Preview>();
  const [rollback, setRollback] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!open || !next) return;
    return () => {
      void request("catalog_cancel", { digest: next.digest }).catch(() => {});
    };
  }, [open, next]);
  const input = useRef<HTMLInputElement>(null);
  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  function show() {
    setOpen(true);
    setStatus(undefined);
    setNext(undefined);
    setRollback(false);
    void run(async () => setStatus(await request<Status>("catalog_status")));
  }
  function preview(file: File) {
    setNext(undefined);
    setRollback(false);
    void run(async () => {
      if (file.size > 40 * 1024 * 1024) throw new Error("资料包超过 40 MB");
      const data = await request<Preview>("catalog_preview", {
        content: await encode(file),
      });
      if (data.previous !== status?.version)
        throw new Error("资料库已变更，请重新打开");
      setNext(data);
    });
  }
  function apply() {
    void run(async () => {
      const result = await request<Status>(
        rollback ? "catalog_rollback" : "catalog_install",
        {
          version: status?.version,
          previous: status?.previous,
          digest: next?.digest,
        },
      );
      setOpen(false);
      onChanged(
        "官方资料库已切换至 " +
          result.version +
          "，共 " +
          result.count +
          " 条。",
      );
    });
  }
  return (
    <>
      <button className="secondary" onClick={show}>
        <Database size={15} />
        官方资料更新
      </button>
      {open && (
        <Modal
          title="官方资料更新"
          onClose={() => {
            if (!busy) setOpen(false);
          }}
        >
          <div className="about-body">
            {status && (
              <>
                <strong>
                  当前版本 {status.version} · {status.count.toLocaleString()} 条
                </strong>
                <p>
                  仅替换官方资料。自定义硬件优先显示，已保存的方案保留原参数。请只使用可信来源的完整资料包。
                </p>
                <input
                  ref={input}
                  hidden
                  type="file"
                  aria-label="官方资料包"
                  accept=".sqlite"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = "";
                    if (file) preview(file);
                  }}
                />
                {next && (
                  <div>
                    <h3>
                      待安装版本 {next.version} · {next.count.toLocaleString()}{" "}
                      条
                    </h3>
                    <p>
                      {["面阵相机", "镜头", "光源", "三维设备"]
                        .map((name, i) => name + " " + next.counts[i])
                        .join(" · ")}
                    </p>
                    <p>
                      新增 {next.added} 款，移除 {next.removed}{" "}
                      款。安装后可回滚至当前版本，原有回滚版本将被替换。
                    </p>
                  </div>
                )}
                {rollback && (
                  <p>
                    确认将官方资料从 {status.version} 切换到 {status.previous}？
                  </p>
                )}
                <div className="catalog-update-actions">
                  {next || rollback ? (
                    <>
                      <button
                        className="secondary"
                        disabled={busy}
                        onClick={() => {
                          setNext(undefined);
                          setRollback(false);
                          setError("");
                        }}
                      >
                        取消
                      </button>
                      <button
                        className="primary"
                        disabled={busy}
                        onClick={apply}
                      >
                        {rollback ? "确认切换" : "确认更新"}
                      </button>
                    </>
                  ) : (
                    <>
                      {status.previous != null && (
                        <button
                          className="secondary"
                          disabled={busy}
                          onClick={() => {
                            setRollback(true);
                            setError("");
                          }}
                        >
                          {status.previous < status.version
                            ? "回滚至 "
                            : "恢复至 "}
                          {status.previous}
                        </button>
                      )}
                      <button
                        className="primary"
                        disabled={busy}
                        onClick={() => input.current?.click()}
                      >
                        选择离线资料包
                      </button>
                    </>
                  )}
                </div>
              </>
            )}
            {busy && <p role="status">正在处理资料，请稍候…</p>}
            {error && <p role="alert">{error}</p>}
          </div>
        </Modal>
      )}
    </>
  );
}
