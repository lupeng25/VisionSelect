import { useCallback, useRef, type FormEvent } from "react";
// 仅合并连续输入。按钮、切换选项、翻页及初始化立即请求。
export function useInputDelay() {
  const delay = useRef(0);
  const captureInput = useCallback((event: FormEvent<HTMLElement>) => {
    const el = event.target;
    delay.current =
      el instanceof HTMLInputElement && el.value
        ? el.type === "number"
          ? 25
          : ["text", "search"].includes(el.type)
            ? 90
            : 0
        : 0;
  }, []);
  const takeDelay = useCallback(() => {
    const ms = delay.current;
    delay.current = 0;
    return ms;
  }, []);
  return { captureInput, takeDelay };
}
