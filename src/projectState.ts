import { fields, fieldValid } from "./format";
import type { Project } from "./types";

// Rust 和浏览器的对象键顺序可能不同，不将序列化顺序当作用户修改。
export function projectSignature(project: Project): string {
  return JSON.stringify(project, (_key, value: unknown) => {
    // 旧草稿未包含安装标注字段，与 Rust 补齐的空值视为同一方案。
    if (
      [
        "light_distance",
        "distance_tolerance",
        "light_distance_tolerance",
      ].includes(_key) &&
      value == null
    )
      return undefined;
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      return Object.fromEntries(
        Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
      );
    }
    return value;
  });
}

// 仅在用户编辑时失效，完整加载、导入和恢复保留各自的确认状态。
export function editProject(
  previous: Project,
  next: Project,
  lastValid: Project["parameters"],
) {
  const p = { ...next.parameters };
  const reset =
    [0, 1].some((i) => previous.hardware[i] !== next.hardware[i]) ||
    previous.parameters.distance !== p.distance;
  if (reset) {
    p.measured = false;
    p.dof_confirmed = false;
  }
  const valid = { ...lastValid };
  for (const [group, list] of Object.entries(fields)) {
    for (const field of list) {
      const key = field.key;
      const visible =
        next.mode === "imaging"
          ? ["installation", "target", "acquisition"].includes(group) ||
            (group === "measured" && p.measured)
          : group === "scanning" ||
            (group === "trigger" &&
              (key !== "rate" || p.trigger !== "encoder")) ||
            (group === "encoder" && p.trigger === "encoder");
      if (fieldValid(field, p)) Object.assign(valid, { [key]: p[key] });
      else if (!visible) Object.assign(p, { [key]: lastValid[key] });
    }
  }
  return {
    project: { ...next, parameters: p },
    valid,
    invalidated:
      reset &&
      (previous.parameters.measured || previous.parameters.dof_confirmed),
  };
}
