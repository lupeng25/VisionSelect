import { useEffect, useState } from "react";
import { request } from "../api";

interface Progress {
  phase: "backup" | "writing" | "committing";
  done: number;
  total: number;
}

export function ImportProgress() {
  const [progress, set] = useState<Progress | null>(null);
  useEffect(() => {
    let active = true;
    let timer: number;
    const poll = async () => {
      try {
        const next = await request<Progress | null>("import_progress");
        if (active) set(next);
      } catch {
        /* 提交请求独立返回最终结果，进度读取失败时保留等待提示。 */
      }
      if (active) timer = window.setTimeout(poll, 200);
    };
    timer = window.setTimeout(poll, 100);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, []);
  return (
    <span role="status">
      {!progress
        ? "正在导入…"
        : progress.phase === "backup"
          ? "正在备份…"
          : progress.phase === "committing"
            ? "正在提交…"
            : "写入 " + progress.done + " / " + progress.total}
    </span>
  );
}
