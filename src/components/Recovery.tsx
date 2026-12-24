import { useEffect, useState } from "react";
import { request, errorText } from "../api";
import { historyEntries } from "../drafts";
import { Modal } from "./Modal";
interface Backup {
  name: string;
  size: number;
}
export function Recovery({
  close,
  restoreDraft,
  refresh,
}: {
  close: () => void;
  restoreDraft: (body: string) => Promise<void>;
  refresh: () => Promise<void>;
}) {
  const [backups, set] = useState<Backup[]>([]),
    [error, fail] = useState(""),
    [busy, lock] = useState(false),
    [action, ask] = useState(""),
    [keep, count] = useState(10);
  const [entries] = useState(historyEntries);
  useEffect(() => {
    request<Backup[]>("list_backups")
      .then(set)
      .catch((e) => fail(errorText(e)));
  }, []);
  async function run() {
    lock(true);
    fail("");
    try {
      if (action === "prune")
        set(
          await request<Backup[]>("prune_backups", {
            keep,
            names: backups.slice(keep).map((b) => b.name),
          }),
        );
      else if (action.startsWith("draft:")) {
        await restoreDraft(entries[Number(action.slice(6))].body);
        close();
      } else {
        await request("restore_backup", { name: action });
        await refresh();
        close();
      }
    } catch (e) {
      fail(errorText(e));
    } finally {
      lock(false);
      ask("");
    }
  }
  return (
    <Modal
      title="备份与恢复"
      onClose={() => {
        if (!busy) close();
      }}
    >
      <div className="recovery-body">
        {error && <p role="alert">{error}</p>}
        {action ? (
          <>
            <p>
              {action === "prune"
                ? "将永久删除较早的 " +
                  (backups.length - keep) +
                  " 份备份，保留最近 " +
                  keep +
                  " 份。"
                : action.startsWith("draft:")
                  ? "将用历史草稿替换工作台，恢复为独立副本。"
                  : "确认用 " +
                    action +
                    " 替换自定义硬件和已保存方案？恢复前会自动备份。官方资料版本不变，当前工作台保留为独立草稿。"}
            </p>
            <button
              disabled={busy}
              className="secondary"
              onClick={() => ask("")}
            >
              取消
            </button>{" "}
            <button
              disabled={busy}
              className="primary"
              onClick={() => void run()}
            >
              {busy ? "处理中…" : "确认操作"}
            </button>
          </>
        ) : (
          <>
            <h3>本地草稿历史</h3>
            <p>仅本机保留最近 5 个检查点。恢复不会覆盖已保存方案。</p>
            {!entries.length && <p>暂无历史草稿</p>}
            {entries.map((entry, i) => (
              <button
                className="secondary"
                key={i}
                onClick={() => ask("draft:" + i)}
              >
                恢复草稿 · {new Date(entry.at).toLocaleString("zh-CN")}
              </button>
            ))}
            <h3>数据库备份（{backups.length}）</h3>
            <p>文件名时间为 UTC。恢复会替换硬件和方案库。</p>
            <label>
              保留最近{" "}
              <input
                type="number"
                min={1}
                max={1000}
                value={keep || ""}
                onChange={(e) => count(Number(e.target.value))}
              />{" "}
              份
            </label>
            <button
              className="secondary"
              disabled={
                !Number.isInteger(keep) ||
                keep < 1 ||
                keep > 1000 ||
                keep >= backups.length
              }
              onClick={() => ask("prune")}
            >
              清理更早备份
            </button>
            {backups.map((b) => (
              <button
                className="secondary"
                key={b.name}
                onClick={() => ask(b.name)}
              >
                恢复 {b.name} · {(b.size / 1048576).toFixed(1)} MB
              </button>
            ))}
          </>
        )}
      </div>
    </Modal>
  );
}
