import { invoke, isTauri } from "@tauri-apps/api/core";
import { titles, type Kind, type Project } from "./types";

export const nativeTables = new WeakMap<File, string>();
export async function downloadHardwareTemplate(
  kind: Kind,
  fields: readonly { key: string }[],
): Promise<string> {
  const filename = titles[kind] + "导入模板.csv";
  if (isTauri()) {
    const { save } = await import("@tauri-apps/plugin-dialog");
    const path = await save({
      title: "保存" + titles[kind] + "导入模板",
      defaultPath: filename,
      filters: [{ name: "CSV 参数表", extensions: ["csv"] }],
    });
    if (!path) return "已取消模板保存，可再次点击下载。";
    await invoke("export_hardware_template", { path, kind });
    return path.startsWith("content://")
      ? "模板已保存：" + filename + "。请在所选位置查看。"
      : "模板已保存至：" + path;
  }
  const url = URL.createObjectURL(
    new Blob(["\ufeff" + fields.map((f) => f.key).join(",") + "\r\n"], {
      type: "text/csv;charset=utf-8",
    }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return `已发起下载：${filename}。请在浏览器下载列表中查看。`;
}
export async function request<T>(
  operation: string,
  payload: unknown = {},
): Promise<T> {
  if (isTauri()) return invoke<T>("request", { operation, payload });
  const response = await fetch("/api/" + operation, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "请求未完成");
  return result as T;
}
export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
export async function exportProject(
  project: Project,
  format: "project" | "report",
): Promise<boolean> {
  const extension = format === "project" ? "vision.json" : "html";
  const safeName = project.name
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .slice(0, 80);
  if (isTauri()) {
    const { save } = await import("@tauri-apps/plugin-dialog");
    const path = await save({
      defaultPath: safeName + "." + extension,
      filters: [
        {
          name: format === "project" ? "工程方案" : "校核记录",
          extensions: [format === "project" ? "json" : "html"],
        },
      ],
    });
    if (!path) return false;
    await invoke("export_file", { path, project, format });
  } else {
    const { content } = await request<{ content: string }>(
      format === "project" ? "export_project" : "report",
      { project },
    );
    const url = URL.createObjectURL(
      new Blob([content], {
        type:
          format === "project"
            ? "application/json;charset=utf-8"
            : "text/html;charset=utf-8",
      }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = safeName + "." + extension;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return true;
}

export async function saveHardwareData(name: string, body?: string) {
  if (isTauri()) {
    const { save } = await import("@tauri-apps/plugin-dialog");
    const path = await save({
      title: "保存硬件数据",
      defaultPath: name,
      filters: [{ name, extensions: [name.split(".").pop()!] }],
    });
    if (!path) return false;
    await invoke("export_hardware_data", { path, body: body ?? null });
    return true;
  }
  const blob =
    body === undefined
      ? new Blob([
          Uint8Array.from(
            atob(await request<string>("hardware_template_xlsx")),
            (c) => c.charCodeAt(0),
          ),
        ])
      : new Blob([body], { type: "text/plain;charset=utf-8" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  return true;
}
