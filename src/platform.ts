import { isTauri } from "@tauri-apps/api/core";

export function isAndroidApp(): boolean {
  return (
    isTauri() &&
    typeof navigator !== "undefined" &&
    /Android/i.test(navigator.userAgent)
  );
}

export function isDesktopApp(): boolean {
  return isTauri() && !isAndroidApp();
}
