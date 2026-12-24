import { errorText, request } from "./api";
import { DRAFT_KEY } from "./drafts";
import { inputError } from "./format";
import { projectSignature } from "./projectState";
import type { Bootstrap, Evaluation, Project } from "./types";

function readDraft() {
  let parsed: (Project & { _revision?: string | null }) | null = null;
  try {
    const text = localStorage.getItem(DRAFT_KEY);
    if (text) parsed = JSON.parse(text);
  } catch {
    // 读取失败或损坏的草稿仍由 writeDraft 的历史保护逻辑处理。
  }
  if (
    !parsed?.parameters ||
    !Array.isArray(parsed.hardware) ||
    parsed.hardware.length !== 4 ||
    typeof parsed.name !== "string" ||
    inputError(parsed.parameters)
  )
    return null;
  const { _revision, ...project } = parsed;
  return { project, revision: _revision ?? null };
}

// 在挂载 React 前发起请求。只在所有读取成功后交给工作台，失败时不写草稿。
export async function loadWorkspace() {
  try {
    const draft = readDraft();
    const [data, evaluation, loaded] = await Promise.all([
      request<Bootstrap>("bootstrap", {
        compact: true,
        evaluate_default: !draft,
      }),
      draft && request<Evaluation>("evaluate", { project: draft.project }),
      draft &&
        request<{ project: Project; revision: string } | null>(
          "load_versioned",
          { id: draft.project.id, optional: true },
        ),
    ]);
    const project = draft?.project ?? data.default_project;
    const saved = projectSignature(
      loaded?.project ?? { ...data.default_project, id: project.id },
    );
    return {
      data,
      project,
      saved,
      revision:
        loaded && saved === projectSignature(project)
          ? loaded.revision
          : (draft?.revision ?? null),
      evaluation: evaluation ?? data.default_evaluation,
      restored: !!draft,
    };
  } catch (error) {
    return { error: errorText(error) };
  }
}
