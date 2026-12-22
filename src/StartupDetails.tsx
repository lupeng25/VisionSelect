import { invoke } from "@tauri-apps/api/core";
import { isDesktopApp } from "./platform";
import { useEffect, useState } from "react";

interface Stages {
  database: number | null;
  webview: number | null;
  navigation: number | null;
  document: number | null;
  ready: number;
}
type StartupReport = Stages & { documentWait: number | null; success: boolean };

declare global {
  interface Window {
    __visionStartup?: StartupReport;
  }
}

// 仅保留本进程首次启动的数字快照，诊断失败不影响编辑或草稿恢复。
let report: Promise<StartupReport | undefined> | undefined;
export function finishStartup(success: boolean) {
  if (report || !isDesktopApp()) return;
  report = invoke<Stages>("finish_startup")
    .then((stages) => {
      const [nav] = performance.getEntriesByType(
        "navigation",
      ) as PerformanceNavigationTiming[];
      const documentWait = nav
        ? Math.round(nav.responseStart - nav.requestStart)
        : null;
      window.__visionStartup = { ...stages, documentWait, success };
      return window.__visionStartup;
    })
    .catch(() => undefined);
}

export function StartupDetails() {
  const [data, setData] = useState(window.__visionStartup);
  useEffect(() => {
    void report?.then(setData);
  }, []);
  if (!data) return null;
  const ms = (value: number | null) =>
    value == null ? "未记录" : value + " ms";
  return (
    <details>
      <summary>本次启动耗时 · {ms(data.ready)}</summary>
      <p>
        从程序入口计时，各阶段可并行。数据库初始化结束 {ms(data.database)}
        ，窗口创建 {ms(data.webview)}，页面开始导航 {ms(data.navigation)}
        ，页面加载完成 {ms(data.document)}，
        {data.success ? "首次校核完成" : "显示启动异常"} {ms(data.ready)}。
      </p>
      <p>其中页面请求等待 {ms(data.documentWait)}。</p>
    </details>
  );
}
