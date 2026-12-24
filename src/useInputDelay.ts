import { useCallback, useRef, type FormEvent } from "react";
export const SEARCH_DELAY_MS = 55;

// 仅合并连续输入。按钮、切换选项、翻页及初始化立即请求。
export function useInputDelay(textDelay = 90) {
  const delay = useRef(0);
  const captureInput = useCallback(
    (event: FormEvent<HTMLElement>) => {
      const el = event.target;
      delay.current =
        el instanceof HTMLInputElement && el.value
          ? el.type === "number"
            ? 25
            : ["text", "search"].includes(el.type)
              ? textDelay
              : 0
          : 0;
    },
    [textDelay],
  );
  const takeDelay = useCallback(() => {
    const ms = delay.current;
    delay.current = 0;
    return ms;
  }, []);
  return { captureInput, takeDelay };
}
