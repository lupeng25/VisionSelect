import { useCallback, useLayoutEffect, useRef } from "react";

// 只合并连续编辑。切换方案或保存新版本前先保留上一份有效草稿。
export function useDraftQueue() {
  const pending = useRef<{
    key: string;
    write: () => void;
    timer: number;
  } | null>(null);
  const flush = useCallback(() => {
    const entry = pending.current;
    if (!entry) return;
    pending.current = null;
    clearTimeout(entry.timer);
    entry.write();
  }, []);
  useLayoutEffect(() => {
    const onVisibility = () => {
      if (document.hidden) flush();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", flush);
    window.addEventListener("blur", flush, true);
    window.addEventListener("visionselect-flush", flush);
    return () => {
      window.removeEventListener("visionselect-flush", flush);
      window.removeEventListener("blur", flush, true);
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onVisibility);
      flush();
    };
  }, [flush]);
  return useCallback(
    (key: string, write: () => void, defer: boolean) => {
      if (pending.current?.key !== key) flush();
      if (pending.current) clearTimeout(pending.current.timer);
      pending.current = null;
      if (!defer) {
        write();
        return;
      }
      pending.current = { key, write, timer: window.setTimeout(flush, 150) };
    },
    [flush],
  );
}
