import type { Project } from "./types";
export const DRAFT_KEY = "visionselect.rust-workbench.draft.v1";
const HISTORY = DRAFT_KEY + ".history";
type Entry = { at: string; body: string };
export function historyEntries(): Entry[] {
  try {
    const list = JSON.parse(localStorage.getItem(HISTORY) ?? "[]");
    return Array.isArray(list)
      ? list.filter(
          (x) => typeof x?.body === "string" && typeof x.at === "string",
        )
      : [];
  } catch {
    return [];
  }
}
export function writeDraft(project: Project, revision: string | null) {
  const body = JSON.stringify({ ...project, _revision: revision });
  const old = localStorage.getItem(DRAFT_KEY);
  if (old === body) return;
  if (old) {
    const list = historyEntries();
    let rotate = false;
    try {
      const prev = JSON.parse(old);
      rotate = prev?.id !== project.id || prev?._revision !== revision;
    } catch {
      rotate = true;
    }
    if (
      rotate ||
      !list.length ||
      Date.now() - Date.parse(list[0].at) >= 60000
    ) {
      const entry = { at: new Date().toISOString(), body: old };
      let saved = false;
      for (let n = 4; n >= 0; n--) {
        try {
          localStorage.setItem(
            HISTORY,
            JSON.stringify([entry, ...list.slice(0, n)]),
          );
          saved = true;
          break;
        } catch {
          /* 存储配额有限，优先保留最近草稿。 */
        }
      }
      if (!saved) throw Error("无法保存历史");
    }
  }
  localStorage.setItem(DRAFT_KEY, body);
}
