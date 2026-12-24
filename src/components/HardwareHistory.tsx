import { useEffect, useState } from "react";
import { request, errorText, saveHardwareData } from "../api";
import type { Hardware } from "../types";
import { Modal } from "./Modal";

interface Batch {
  id: number;
  created: string;
  label: string;
  count: number;
  undone: boolean;
}
export function HardwareHistory({
  item,
  onClose,
  onChange,
}: {
  item?: Hardware;
  onClose: () => void;
  onChange: (notice: string) => void;
}) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [builtin, setBuiltin] = useState<boolean | null>(null);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [offset, page] = useState(0);
  const [confirm, select] = useState<Batch | null>(null);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    let live = true;
    setBusy(true);
    const result = item
      ? request<{ builtin: boolean }>("hardware_remove", { id: item.id }).then(
          (r) => {
            if (live) setBuiltin(r.builtin);
          },
        )
      : request<Batch[]>("hardware_history", { offset }).then((data) => {
          if (live) setBatches(data);
        });
    result
      .catch((e) => {
        if (live) setError(errorText(e));
      })
      .finally(() => {
        if (live) setBusy(false);
      });
    return () => {
      live = false;
    };
  }, [item, offset]);
  async function run(task: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await task();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  const action = builtin ? "恢复内置参数" : "删除用户硬件";
  const close = () => {
    if (!busy) onClose();
  };
  return (
    <Modal
      title={item ? "移除用户修改" : "硬件变更历史"}
      subtitle="操作仅影响产品库，已保存方案中的设备快照保持不变。"
      onClose={close}
    >
      <fieldset className="hardware-editor" disabled={busy}>
        <div className="hardware-editor-scroll">
          {error && (
            <p className="notice error" role="alert">
              {error}
            </p>
          )}
          {notice && <p role="status">{notice}</p>}
          {item ? (
            builtin === null ? (
              <p>正在核对内置资料…</p>
            ) : (
              <>
                <strong>
                  {item.manufacturer} · {item.model}
                </strong>
                <p>
                  {builtin
                    ? "将移除该型号的用户修改，并恢复当前版本的内置参数。"
                    : "将从本机用户库删除这台设备。"}
                </p>
                <div className="hardware-actions">
                  <button className="secondary" onClick={close}>
                    取消
                  </button>
                  <button
                    className="primary"
                    onClick={() =>
                      run(async () => {
                        await request("hardware_remove", {
                          id: item.id,
                          expected: item,
                          confirm: true,
                        });
                        onChange(action + "成功");
                      })
                    }
                  >
                    确认{action}
                  </button>
                </div>
              </>
            )
          ) : (
            <>
              <div className="hardware-actions">
                <button
                  className="secondary small"
                  onClick={() =>
                    run(async () => {
                      if (
                        await saveHardwareData(
                          "用户硬件.json",
                          await request<string>("hardware_export"),
                        )
                      )
                        setNotice(
                          "已导出全部分类的用户硬件，可通过添加硬件重新导入。",
                        );
                    })
                  }
                >
                  导出用户硬件
                </button>
                <button
                  disabled={!offset}
                  onClick={() => {
                    select(null);
                    page(offset - 50);
                  }}
                >
                  上一页
                </button>
                <button
                  disabled={batches.length < 50}
                  onClick={() => {
                    select(null);
                    page(offset + 50);
                  }}
                >
                  下一页
                </button>
              </div>
              {!batches.length && !busy && (
                <p>本页暂无变更记录。仅记录升级后的操作。</p>
              )}
              {batches.map((batch) => (
                <div className="hardware-history-row" key={batch.id}>
                  <strong>{batch.label}</strong>
                  <div className="hardware-actions">
                    <span>
                      {new Date(batch.created).toLocaleString()} · {batch.count}{" "}
                      条
                    </span>
                    {batch.undone ? (
                      <span>已撤销</span>
                    ) : confirm === batch ? (
                      <>
                        <button onClick={() => select(null)}>取消</button>
                        <button
                          className="secondary small"
                          onClick={() =>
                            run(async () => {
                              await request("hardware_undo", {
                                batch: batch.id,
                              });
                              onChange(
                                "已撤销 " +
                                  batch.label +
                                  "，共 " +
                                  batch.count +
                                  " 条。",
                              );
                            })
                          }
                        >
                          确认撤销整批
                        </button>
                      </>
                    ) : (
                      <button
                        className="text-button"
                        onClick={() => select(batch)}
                      >
                        撤销
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </>
          )}
        </div>
      </fieldset>
    </Modal>
  );
}
