import { StartupDetails, finishStartup } from "./StartupDetails";
import type { loadWorkspace } from "./startup";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useDraftQueue } from "./useDraftQueue";
import { ProjectList } from "./components/ProjectList";
import { useInputDelay } from "./useInputDelay";
import { onBackButtonPress } from "@tauri-apps/api/app";
import {
  type ComponentProps,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { isAndroidApp, isDesktopApp } from "./platform";
import {
  ArrowDownToLine,
  ArrowRight,
  Calculator,
  Check,
  ChevronDown,
  CircleHelp,
  Copy,
  Database,
  FileJson,
  FolderClosed,
  ScanLine,
  LayoutDashboard,
  LoaderCircle,
  MoreHorizontal,
  Plus,
  Save,
  Settings2,
  Upload,
  X,
} from "lucide-react";
import { errorText, exportProject, request } from "./api";
import { fields, format, inputError } from "./format";
import {
  kinds,
  newProject,
  titles,
  type Bootstrap,
  type Evaluation,
  type Hardware,
  type Kind,
  type Project,
} from "./types";
import { CatalogUpdate } from "./components/CatalogUpdate";
import { HardwareLibrary } from "./components/HardwareLibrary";
import { Workbench } from "./components/Workbench";
import { Calculator2D } from "./components/Calculator2D";
import { Modal } from "./components/Modal";
import { editProject, projectSignature } from "./projectState";
import { useTheme } from "./theme";
import { ThemePicker } from "./components/ThemePicker";

import { DRAFT_KEY, writeDraft } from "./drafts";
import { Recovery } from "./components/Recovery";
type ScanComponent = typeof import("./components/Calculator3D").default;
function Calculator3D(props: ComponentProps<ScanComponent>) {
  // 仅在进入页面时请求模块。加载完成即显示，避免等待 Suspense 的延迟切换。
  const [Page, setPage] = useState<ScanComponent | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    import("./components/Calculator3D").then(
      ({ default: module }) => {
        if (active) setPage(() => module);
      },
      (reason) => {
        if (active) setError(errorText(reason));
      },
    );
    return () => {
      active = false;
    };
  }, []);
  if (error)
    return (
      <p role="alert" className="notice error">
        三维计算加载失败，返回工作台后可重试。{error}
      </p>
    );
  return Page ? (
    <Page {...props} />
  ) : (
    <p className="notice" role="status">
      正在加载三维计算…
    </p>
  );
}
function LoadingScreen() {
  // Windows 的提示在 WebView2 建立前已经显示，避免页面再叠一层。
  const [showCard, setShowCard] = useState(
    () => !isDesktopApp() || !/Windows/i.test(navigator.userAgent),
  );
  useEffect(() => {
    if (showCard) return;
    const fallback = window.setTimeout(() => setShowCard(true), 12000);
    return () => clearTimeout(fallback);
  }, [showCard]);
  return (
    <div className="boot-screen" role="status">
      <span className="visually-hidden">
        VisionSelect 正在加载机器视觉选型工作台
      </span>
      {showCard && (
        <>
          <div className="boot-brand">
            <img src="/startup.svg" alt="" width="320" height="224" />
          </div>
          {isTauri() && (
            <p className="boot-hint">
              <span>首次启动需要初始化本地硬件资料，</span>
              <span>请稍候，无需联网。</span>
            </p>
          )}
        </>
      )}
    </div>
  );
}

export default function App({
  startup,
}: {
  startup: ReturnType<typeof loadWorkspace>;
}) {
  const queueDraft = useDraftQueue();
  const requestDelay = useRef(0);
  const { captureInput, takeDelay } = useInputDelay();
  const appearance = useTheme();
  const [catalogEpoch, setCatalogEpoch] = useState(0);
  const [bootstrap, setBootstrap] = useState<Bootstrap | null>(null);
  const [project, setProject] = useState<Project | null>(null);
  const currentId = useRef(project?.id);
  currentId.current = project?.id;
  const [revision, setRevision] = useState<string | null>(null);
  const [recovery, setRecovery] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [savedBody, setSavedBody] = useState("");
  const [route, setRoute] = useState<
    "workspace" | "calculator" | "scan" | "catalog" | "projects"
  >("workspace");
  const [candidates, setCandidates] = useState<
    Record<string, { min: string; max: string }> | undefined
  >();
  const [catalogKind, setCatalogKind] = useState<Kind | null>(null);
  const [result, setResult] = useState<{
    project: Project;
    value: Evaluation;
  } | null>(null);
  const evaluation =
    result &&
    project &&
    result.project.mode === project.mode &&
    result.project.parameters === project.parameters &&
    result.project.hardware === project.hardware
      ? result.value
      : null;
  const validInputs = useRef<{
    id: string;
    parameters: Project["parameters"];
  } | null>(null);
  const [pending, setPending] = useState(false);
  const [connectionError, setConnectionError] = useState("");
  const [calculationError, setCalculationError] = useState("");
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(
    null,
  );
  const [saving, setSaving] = useState(false);
  const [exportMenu, setExportMenu] = useState(false);
  const [comparing, setComparing] = useState(false);
  const [about, setAbout] = useState(false);
  const [mobileMenu, setMobileMenu] = useState(false);
  const [confirm, setConfirm] = useState<{
    title: string;
    text: string;
    confirmLabel: string;
    action: () => void;
  } | null>(null);

  const input = useRef<HTMLInputElement>(null);
  const closeAllowed = useRef(false);
  const signature = useMemo(
    () => project && projectSignature(project),
    [project],
  );
  const dirty = signature !== null && signature !== savedBody;
  const androidBack = useRef<() => void>(() => {});
  androidBack.current = () => {
    const dialogs =
      document.querySelectorAll<HTMLDialogElement>("dialog[open]");
    const top = dialogs[dialogs.length - 1];
    if (top) {
      top.dispatchEvent(new Event("cancel", { cancelable: true }));
      return;
    }
    const event = new Event("visionselect-back", { cancelable: true });
    if (!window.dispatchEvent(event)) return;
    if (exportMenu) {
      setExportMenu(false);
      return;
    }
    if (route !== "workspace") {
      setRoute("workspace");
      return;
    }
    setConfirm({
      title: "退出 VisionSelect？",
      confirmLabel: "退出应用",
      text: dirty
        ? "当前修改尚未保存到方案库。建议先保存方案再退出。"
        : "已保存的方案保留在本机，可随时继续。",
      action: () => {
        window.dispatchEvent(new Event("visionselect-flush"));
        void invoke("close_mobile_app").catch((e) =>
          setNotice({ text: errorText(e), error: true }),
        );
      },
    });
  };
  useEffect(() => {
    if (!isAndroidApp()) return;
    let disposed = false;
    let release: (() => void) | undefined;
    void onBackButtonPress(() => androidBack.current())
      .then(async (listener) => {
        if (disposed) await listener.unregister();
        else
          release = () => {
            void listener.unregister();
          };
      })
      .catch((e) =>
        setNotice({ text: "返回键初始化失败：" + errorText(e), error: true }),
      );
    return () => {
      disposed = true;
      release?.();
    };
  }, []);
  const validation = project
    ? inputError(project.parameters) ||
      (!project.name.trim() ? "请填写方案名称。" : null)
    : null;
  const notify = useCallback(
    (text: string, error = false) => setNotice({ text, error }),
    [],
  );
  async function refresh() {
    const data = await request<Bootstrap>("bootstrap", { compact: true });
    setBootstrap(data);
    return data;
  }
  useEffect(() => {
    if (connectionError || calculationError || validation || evaluation)
      finishStartup(Boolean(evaluation));
  }, [connectionError, calculationError, validation, evaluation]);

  useEffect(() => {
    let current = true;
    void startup.then((result) => {
      if (!current) return;
      if (result.error !== undefined) {
        setConnectionError(result.error);
        return;
      }
      const { data, project, revision, saved, evaluation, restored } = result;
      if (evaluation) setResult({ project, value: evaluation });
      setRevision(revision);
      setBootstrap(data);
      setProject(project);
      setSavedBody(saved);
      if (restored)
        notify("已恢复上次的本地草稿。需要长期保留时请保存到“我的方案”。");
    });
    return () => {
      current = false;
    };
  }, [notify, startup]);
  useEffect(() => {
    const delay = takeDelay();
    requestDelay.current = delay;
    if (!project) return;
    if (!validation) {
      queueDraft(
        JSON.stringify([project.id, revision]),
        () => {
          try {
            writeDraft(project, revision);
          } catch {
            notify("本地草稿存储不可用，请及时保存方案。", true);
          }
        },
        delay > 0,
      );
    }
  }, [project, validation, revision, notify, queueDraft, takeDelay]);
  useEffect(() => {
    if (!project) return;
    let current = true;
    if (validation) {
      setResult(null);
      setPending(false);
      return;
    }
    setCalculationError("");
    if (evaluation) {
      setPending(false);
      return;
    }
    setPending(true);
    const timeout = setTimeout(() => {
      request<Evaluation>("evaluate", { project })
        .then((result) => {
          if (current) setResult({ project, value: result });
        })
        .catch((e) => {
          if (current) {
            setCalculationError(errorText(e));
            setResult(null);
          }
        })
        .finally(() => {
          if (current) setPending(false);
        });
    }, requestDelay.current);
    return () => {
      current = false;
      clearTimeout(timeout);
    };
  }, [project, validation, evaluation]);
  useEffect(() => {
    // 桌面关闭由 Tauri 统一处理，避免浏览器卸载提示再次拦截已确认的关闭。
    if (isTauri()) return;
    const warn = (e: BeforeUnloadEvent) => {
      if (dirty) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;
    void (async () => {
      if (!isDesktopApp()) return;
      const release = await getCurrentWindow().onCloseRequested(
        async (event) => {
          window.dispatchEvent(new Event("visionselect-flush"));
          if (!dirty || closeAllowed.current) return;
          event.preventDefault();
          setConfirm({
            title: "退出 VisionSelect？",
            confirmLabel: "退出应用",
            text: "当前修改尚未保存到方案库。退出后可从本地草稿恢复，建议先保存。",
            action: () => {
              closeAllowed.current = true;
              void getCurrentWindow()
                .close()
                .catch((e) => {
                  closeAllowed.current = false;
                  notify("关闭窗口失败：" + errorText(e), true);
                });
            },
          });
        },
      );
      if (disposed) release();
      else unlisten = release;
    })().catch((e) => notify("关闭事件初始化失败：" + errorText(e), true));
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [dirty, notify]);
  const guarded = (confirmLabel: string, action: () => void) =>
    saving
      ? notify("正在保存，请稍候。", true)
      : dirty
        ? setConfirm({
            title: "离开当前方案？",
            text: "当前有未保存修改，切换方案后会丢失。",
            confirmLabel,
            action,
          })
        : action();
  async function save(copy = false) {
    if (!project || validation) return;
    setSaving(true);
    const snapshot = copy ? { ...project, id: crypto.randomUUID() } : project;
    try {
      const result = await request<{
        project_count: number;
        saved_at: string;
      }>("save_project", {
        compact: true,
        project: snapshot,
        revision: copy ? null : revision,
      });
      setBootstrap((b) =>
        b ? { ...b, project_count: result.project_count } : b,
      );
      if (currentId.current !== project.id) return;
      setConflict(false);
      if (copy)
        setProject((prev) =>
          prev?.id === project.id ? { ...prev, id: snapshot.id } : prev,
        );
      setRevision(result.saved_at);
      setSavedBody(projectSignature(snapshot));
      notify("方案已保存。设备参数以快照保留。");
    } catch (e) {
      if (currentId.current === project.id && errorText(e).includes("另存副本"))
        setConflict(true);
      notify(errorText(e), true);
    } finally {
      setSaving(false);
    }
  }
  async function open(id: string) {
    try {
      const { project: loaded, revision: version } = await request<{
        project: Project;
        revision: string;
      }>("load_versioned", { id });
      setRevision(version);
      setConflict(false);
      setProject(loaded);
      setSavedBody(projectSignature(loaded));
      setRoute("workspace");
      setResult(null);
    } catch (e) {
      notify(errorText(e), true);
    }
  }
  async function importScheme(file: File) {
    try {
      if (file.size > 4 * 1024 * 1024)
        throw new Error("方案文件超过 4 MB 限制。");
      const content = await file.text();
      const result = await request<{
        project: Project;
        project_count: number;
        saved_at: string;
      }>("import_project", { content, compact: true });
      setRevision(result.saved_at);
      setConflict(false);
      setProject(result.project);
      setSavedBody(projectSignature(result.project));
      setBootstrap((b) =>
        b ? { ...b, project_count: result.project_count } : b,
      );
      setRoute("workspace");
      notify("已导入为独立方案，不覆盖已有方案。");
    } catch (e) {
      notify(errorText(e), true);
    }
  }
  function updateProject(next: Project) {
    if (!project) return false;
    const previous = !inputError(project.parameters)
      ? project.parameters
      : validInputs.current?.id === project.id
        ? validInputs.current.parameters
        : bootstrap!.default_project.parameters;
    const edit = editProject(project, next, previous);
    validInputs.current = { id: project.id, parameters: edit.valid };
    setProject(edit.project);
    if (edit.invalidated) notify("安装条件已改变，请重新确认实测视场和景深。");
    return edit.invalidated;
  }
  function choose(hardware: Hardware) {
    if (!project) return;
    const items = [...project.hardware];
    items[kinds.indexOf(hardware.kind)] = hardware;
    const reset = updateProject({
      ...project,
      mode: hardware.kind === "three_d" ? "scanning" : "imaging",
      hardware: items,
      parameters: {
        ...project.parameters,
        ...(hardware.kind === "lens" ? { dof_confirmed: false } : {}),
      },
    });
    setCandidates(undefined);
    setCatalogKind(null);
    setRoute("workspace");
    if (!reset) notify("已加入 " + hardware.model + "，正在按当前条件校核。");
  }
  async function download(type: "project" | "report") {
    if (!project || validation) return;
    setExportMenu(false);
    try {
      if (await exportProject(project, type))
        notify(
          type === "project"
            ? "方案文件已导出。"
            : "校核记录已导出，可在浏览器中打开并打印为 PDF。",
        );
    } catch (e) {
      notify(errorText(e), true);
    }
  }
  if (!bootstrap || !project) {
    if (!connectionError) return <LoadingScreen />;
    return (
      <div className="boot-screen">
        <div className="boot-recovery">
          <img src="/brand.svg" alt="" width="44" height="44" />
          <h1>工作台暂未就绪</h1>
          <p role="alert">{connectionError}</p>
          <p>
            {isTauri()
              ? "若提示初始化失败，请重新启动应用。"
              : "请确认 Rust API 已启动，然后重新连接。"}
          </p>
          <button className="primary" onClick={() => location.reload()}>
            重新连接
          </button>
          <button
            className="secondary"
            onClick={async () => {
              try {
                const b = await request<Bootstrap>("bootstrap", {
                  compact: true,
                });
                const raw = localStorage.getItem(DRAFT_KEY);
                if (raw) localStorage.setItem(DRAFT_KEY + ".rescue", raw);
                setBootstrap(b);
                setProject(b.default_project);
                setSavedBody(projectSignature(b.default_project));
              } catch (error) {
                setConnectionError(errorText(error));
              }
            }}
          >
            保留原草稿并新建空白方案
          </button>
        </div>
      </div>
    );
  }
  const total = Object.values(bootstrap.counts).reduce((a, b) => a + b, 0);

  return (
    <div className="application">
      <aside className="sidebar">
        <a
          className="brand"
          aria-label="返回方案工作台"
          title="返回方案工作台"
          href="#"
          onClick={(e) => {
            e.preventDefault();
            setRoute("workspace");
          }}
        >
          <img src="/brand.svg" alt="" />
          <span>
            VisionSelect<small>视觉选型助手</small>
          </span>
        </a>
        <div className="sidebar-label">工作空间</div>
        <nav aria-label="主导航">
          {[
            {
              route: "workspace" as const,
              title: "方案工作台",
              icon: LayoutDashboard,
            },
            {
              route: "calculator" as const,
              title: "2D 选型计算",
              icon: Calculator,
            },
            { route: "scan" as const, title: "3D 选型计算", icon: ScanLine },
            { route: "catalog" as const, title: "硬件资料库", icon: Database },
            {
              route: "projects" as const,
              title: "我的方案",
              icon: FolderClosed,
            },
          ].map((item) => (
            <button
              key={item.route}
              className={route === item.route ? "active" : ""}
              aria-current={route === item.route ? "page" : undefined}
              title={item.title}
              onClick={() => setRoute(item.route)}
            >
              <item.icon size={18} strokeWidth={1.7} />
              <span>{item.title}</span>
              {item.route === "projects" && (
                <small>{bootstrap.project_count}</small>
              )}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="catalog-status">
            <span className="online-dot" />
            <div>
              <strong>{format(total, 0)} 条硬件资料</strong>
              <small>本地数据 · 随时可用</small>
            </div>
          </div>
          <ThemePicker {...appearance} />
          <button
            className="sidebar-help"
            aria-label="工作台说明"
            title="工作台说明"
            onClick={() => setAbout(true)}
          >
            <CircleHelp size={17} />
            <span>工作台说明</span>
            <small>3.0</small>
          </button>
        </div>
      </aside>
      <main
        className="main-shell"
        onInputCapture={route === "workspace" ? captureInput : undefined}
      >
        <header className="mobile-header">
          <div>
            <strong>
              {route === "workspace"
                ? project.name
                : route === "calculator"
                  ? "2D 选型计算"
                  : route === "scan"
                    ? "3D 选型计算"
                    : route === "catalog"
                      ? "硬件资料库"
                      : "我的方案"}
            </strong>
            <small>
              {route === "calculator" || route === "scan"
                ? "计算草稿自动保留"
                : dirty
                  ? "方案有未保存修改"
                  : "本地工程方案"}
            </small>
          </div>
          {route === "workspace" && (
            <button
              className="icon-button"
              aria-label="保存方案"
              disabled={!!validation || saving}
              onClick={() => void save()}
            >
              {saving ? (
                <LoaderCircle size={19} className="spin" />
              ) : (
                <Save size={19} />
              )}
            </button>
          )}
          <button
            className="icon-button"
            aria-label="方案与外观"
            onClick={() => setMobileMenu(true)}
          >
            <MoreHorizontal size={22} />
          </button>
        </header>
        <header className="app-header">
          {route === "calculator" || route === "scan" ? (
            <div className="project-breadcrumb">
              <Calculator size={17} />
              <span>独立计算</span>
              <span>/</span>
              <strong>
                {route === "scan" ? "3D 参数推算" : "2D 参数推算"}
              </strong>
              <span className="save-state">自动保留草稿</span>
            </div>
          ) : (
            <div className="project-breadcrumb">
              <FolderClosed size={16} />
              <span>工程方案</span>
              <span>/</span>
              <input
                aria-label="方案名称"
                maxLength={100}
                value={project.name}
                onChange={(e) =>
                  setProject({ ...project, name: e.target.value })
                }
              />
              <span className={"save-state" + (dirty ? " dirty" : "")}>
                {dirty ? "未保存" : revision && !conflict ? "已保存" : "草稿"}
              </span>
            </div>
          )}
          {route === "calculator" || route === "scan" ? (
            <button className="secondary" onClick={() => setRoute("workspace")}>
              返回工作台
              <ArrowRight size={15} />
            </button>
          ) : (
            <div className="header-actions">
              <button
                className="ghost"
                title="新建方案"
                aria-label="新建方案"
                onClick={() =>
                  guarded("放弃修改并新建", () => {
                    const next = newProject();
                    setRevision(null);
                    setConflict(false);
                    setProject(next);
                    setSavedBody(projectSignature(next));
                    setRoute("workspace");
                  })
                }
              >
                <Plus size={16} />
                <span>新建</span>
              </button>
              <button
                className="secondary"
                disabled={!!validation || saving}
                onClick={() => void save()}
              >
                {saving ? (
                  <LoaderCircle size={15} className="spin" />
                ) : (
                  <Save size={15} />
                )}
                保存方案
              </button>
              <div className="export-control">
                <button
                  className="primary"
                  disabled={!!validation || pending || !!calculationError}
                  onClick={() => setExportMenu(!exportMenu)}
                >
                  <ArrowDownToLine size={15} />
                  导出
                  <ChevronDown size={13} />
                </button>
                {exportMenu && (
                  <div className="export-menu">
                    <button onClick={() => void download("project")}>
                      <FileJson size={16} />
                      工程方案 JSON
                    </button>
                    <button onClick={() => void download("report")}>
                      <ArrowDownToLine size={16} />
                      工程校核记录
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </header>
        {conflict && (
          <button
            className="secondary"
            disabled={saving || !!validation}
            onClick={() => void save(true)}
          >
            另存副本
          </button>
        )}
        {notice && (
          <div
            className={"notice " + (notice.error ? "error" : "")}
            role={notice.error ? "alert" : "status"}
          >
            <span>
              {notice.error ? <CircleHelp size={16} /> : <Check size={16} />}
              {notice.text}
            </span>
            <button
              className="icon-button"
              onClick={() => setNotice(null)}
              aria-label="关闭提示"
            >
              <X size={15} />
            </button>
          </div>
        )}
        {route === "workspace" && (
          <Workbench
            project={project}
            evaluation={evaluation}
            pending={pending}
            validation={validation || calculationError}
            onChange={updateProject}
            onChoose={setCatalogKind}
            onReference={() => {
              if (validation) {
                notify(validation, true);
                return;
              }
              const reference = {
                name: project.name,
                mode: project.mode,
                parameters: structuredClone(project.parameters),
                hardware: structuredClone(project.hardware),
              };
              setProject({ ...project, reference });
              notify("参考方案已固定，后续调整不会改变参考快照。");
            }}
            onCompare={() => setComparing(true)}
          />
        )}
        {route === "calculator" && (
          <Calculator2D
            project={project}
            onFind={(kind, ranges) => {
              setCandidates(ranges);
              setCatalogKind(kind);
            }}
            onApply={(patch) => {
              const reset = updateProject({
                ...project,
                mode: "imaging",
                parameters: { ...project.parameters, ...patch },
              });
              setRoute("workspace");
              if (!reset)
                notify(
                  "计算参数已应用到二维方案，可继续选择设备并查看校核结果。",
                );
            }}
          />
        )}
        {route === "scan" && (
          <Calculator3D
            project={project}
            onApply={(patch, camera) => {
              const hardware = [...project.hardware];
              if (camera) hardware[3] = camera;
              updateProject({
                ...project,
                hardware,
                mode: "scanning",
                parameters: { ...project.parameters, ...patch },
              });
              setRoute("workspace");
              notify(
                camera
                  ? "已应用 " + camera.model + " 和三维参数，正在校核。"
                  : "已应用三维参数，原有设备保持不变。",
              );
            }}
          />
        )}
        {route === "catalog" && (
          <div className="page catalog-page">
            <div className="page-title">
              <div>
                <span className="eyebrow">HARDWARE LIBRARY</span>
                <h1>硬件资料库</h1>
                <p>从真实规格出发，为你的方案找到合适的设备。</p>
              </div>
              <div className="catalog-update-actions">
                <span className="data-badge">
                  <Database size={15} />
                  {format(total, 0)} 条资料
                </span>
                <CatalogUpdate
                  onChanged={(message) => {
                    setCatalogEpoch((v) => v + 1);
                    notify(message);
                    void refresh().catch((e) => notify(String(e), true));
                  }}
                />
              </div>
            </div>
            <HardwareLibrary
              key={catalogEpoch}
              initialKind="camera"
              onChoose={choose}
              onNotice={notify}
              onImported={() => void refresh()}
            />
          </div>
        )}
        {route === "projects" && (
          <div className="page projects-page">
            <div className="page-title">
              <div>
                <span className="eyebrow">YOUR PROJECTS</span>
                <h1>我的方案</h1>
                <p>保留设备组合、现场参数和判断依据，随时继续。</p>
              </div>
              <button
                className="secondary"
                onClick={() =>
                  guarded("选择文件并导入", () => input.current?.click())
                }
              >
                <Upload size={15} />
                导入方案
              </button>
            </div>
            <button
              className="secondary"
              disabled={saving}
              onClick={() => setRecovery(true)}
            >
              备份与恢复
            </button>
            <ProjectList
              version={bootstrap}
              onOpen={(p) => guarded("放弃修改并打开", () => void open(p.id))}
              onWorkspace={() => setRoute("workspace")}
              onDelete={(p) =>
                setConfirm({
                  title: "删除这个已保存方案？",
                  confirmLabel: "确认删除",
                  text:
                    p.name + " 将从方案库删除。当前工作台与导出文件不受影响。",
                  action: () => {
                    void request<{ project_count: number }>("delete_project", {
                      id: p.id,
                      revision: p.updated_at,
                      compact: true,
                    })
                      .then((result) => {
                        setBootstrap((b) =>
                          b ? { ...b, project_count: result.project_count } : b,
                        );
                        if (currentId.current === p.id) setConflict(true);
                      })
                      .catch((e) => notify(errorText(e), true));
                  },
                })
              }
            />
          </div>
        )}
        <footer className="app-footer">
          <span>
            <span className="online-dot" />
            本地工作台
          </span>
          <span>
            {route === "calculator" || route === "scan" ? (
              "独立计算 · 参数按需应用"
            ) : (
              <>
                {project.mode === "imaging" ? "二维成像" : "三维采样"} ·{" "}
                {project.parameters.measured && project.mode === "imaging"
                  ? "实测视场"
                  : "目录规格校核"}
              </>
            )}
          </span>
          <span>VisionSelect 3.0</span>
        </footer>
      </main>
      <input
        ref={input}
        className="hidden"
        type="file"
        accept=".json,.vswork"
        aria-label="导入方案文件"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void importScheme(file);
          e.target.value = "";
        }}
      />
      {recovery && (
        <Recovery
          close={() => setRecovery(false)}
          restoreDraft={async (body) => {
            const { _revision, ...rest } = JSON.parse(body);
            const draft = { ...rest, id: crypto.randomUUID() } as Project;
            const value = await request<Evaluation>("evaluate", {
              project: draft,
            });
            setResult({ project: draft, value });
            setProject(draft);
            setRevision(null);
            setConflict(false);
            setSavedBody("");
            setRoute("workspace");
            notify("已恢复为独立草稿。");
          }}
          refresh={async () => {
            setProject({ ...project, id: crypto.randomUUID() });
            setRevision(null);
            setConflict(false);
            setSavedBody("");
            await refresh();
            notify("数据库已恢复，原工作台保留为独立草稿。");
          }}
        />
      )}
      {mobileMenu && (
        <Modal title="方案与外观" onClose={() => setMobileMenu(false)}>
          <div className="mobile-menu-body">
            <label>
              方案名称
              <input
                aria-label="方案名称"
                maxLength={100}
                value={project.name}
                onChange={(e) =>
                  setProject({ ...project, name: e.target.value })
                }
              />
            </label>
            <button
              className="secondary"
              onClick={() => {
                setMobileMenu(false);
                guarded("放弃修改并新建", () => {
                  const next = newProject();
                  setRevision(null);
                  setConflict(false);
                  setProject(next);
                  setSavedBody(projectSignature(next));
                  setRoute("workspace");
                });
              }}
            >
              <Plus size={17} />
              新建方案
            </button>
            <button
              className="secondary"
              disabled={!!validation || pending || !!calculationError}
              onClick={() => {
                setMobileMenu(false);
                void download("project");
              }}
            >
              <FileJson size={17} />
              导出工程方案 JSON
            </button>
            <button
              className="secondary"
              disabled={!!validation || pending || !!calculationError}
              onClick={() => {
                setMobileMenu(false);
                void download("report");
              }}
            >
              <ArrowDownToLine size={17} />
              导出工程校核记录
            </button>
            <div className="mobile-menu-appearance">
              <span>外观皮肤</span>
              <ThemePicker {...appearance} />
            </div>
            <button
              className="ghost"
              onClick={() => {
                setMobileMenu(false);
                setAbout(true);
              }}
            >
              <CircleHelp size={17} />
              工作台说明
            </button>
          </div>
        </Modal>
      )}
      {catalogKind && (
        <Modal
          title={"选择" + titles[catalogKind]}
          subtitle={
            candidates
              ? "已按计算结果初筛，可调整条件。请核对接口、实际成像与安装条件。选择设备仅更新工作台硬件，计算草稿另行应用。"
              : "查看规格后加入当前方案。替换设备不会修改原始资料。"
          }
          wide
          onClose={() => {
            setCandidates(undefined);
            setCatalogKind(null);
          }}
        >
          <HardwareLibrary
            initialKind={catalogKind}
            initialRanges={candidates}
            onChoose={choose}
            onNotice={notify}
            onImported={() => void refresh()}
          />
        </Modal>
      )}
      {confirm && (
        <Modal title={confirm.title} onClose={() => setConfirm(null)}>
          <div className="confirm-body">
            <p>{confirm.text}</p>
            <div className="dialog-actions">
              <button className="secondary" onClick={() => setConfirm(null)}>
                取消
              </button>
              <button
                className="primary"
                onClick={() => {
                  const action = confirm.action;
                  setConfirm(null);
                  action();
                }}
              >
                {confirm.confirmLabel}
              </button>
            </div>
          </div>
        </Modal>
      )}
      {comparing && project.reference && (
        <Modal
          title="方案对照"
          subtitle="参考快照固定不变。着色行标记当前方案的变化。"
          wide
          onClose={() => setComparing(false)}
        >
          <Comparison project={project} evaluation={evaluation} />
        </Modal>
      )}
      {about && (
        <Modal
          title="围绕方案，做工程判断"
          subtitle="VisionSelect · Rust 核心 / React 界面"
          onClose={() => setAbout(false)}
        >
          <div className="about-body">
            <Settings2 size={26} />
            <p>
              选择相机、镜头和光源，调整工件尺寸与现场采集条件，逐项查看通过、冲突和待确认状态。
            </p>
            <p>
              方案保存设备参数快照；硬件库更新不会悄悄改变已保存方案。固定焦距采用近轴估算，也可以输入实测视场。
            </p>
            <p>
              采样不是测量精度保证。三维的重复精度、分辨率和量程不能相互代替，照明效果需实拍确认。
            </p>
            <StartupDetails />
            <h3>本地数据目录</h3>
            <code>{bootstrap.data_directory}</code>
            <p>
              官方资料、自定义硬件和工程方案分库存储。官方资料可单独更新和回滚，导入用户硬件前会自动备份。
            </p>
          </div>
        </Modal>
      )}
    </div>
  );
}
function Comparison({
  project,
  evaluation,
}: {
  project: Project;
  evaluation: Evaluation | null;
}) {
  const ref = project.reference!;
  const [referenceEvaluation, setReferenceEvaluation] =
    useState<Evaluation | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    request<Evaluation>("evaluate", {
      project: { ...project, ...ref, reference: null },
    })
      .then((result) => {
        if (current) setReferenceEvaluation(result);
      })
      .catch((e) => {
        if (current) setError(errorText(e));
      });
    return () => {
      current = false;
    };
  }, [project, ref]);
  const groups = [...new Set([ref.mode, project.mode])].flatMap((mode) =>
    mode === "imaging"
      ? [
          "target",
          "acquisition",
          "installation",
          ...(project.parameters.measured || ref.parameters.measured
            ? ["measured"]
            : []),
        ]
      : [
          "scanning",
          "trigger",
          ...(project.parameters.trigger === "encoder" ||
          ref.parameters.trigger === "encoder"
            ? ["encoder"]
            : []),
        ],
  );
  const translated = (value: unknown) =>
    typeof value === "boolean"
      ? value
        ? "是"
        : "否"
      : ({ free: "自由运行", external: "外部触发", encoder: "编码器" }[
          String(value)
        ] ?? String(value || "未设置"));
  const pair = (
    left: number | null | undefined,
    right: number | null | undefined,
    unit: string,
  ) => {
    const a = format(left, 3),
      b = format(right, 3);
    const exact = a === b && left != null && right != null && left !== right;
    return {
      a: (exact ? String(left) : a) + " " + unit,
      b: (exact ? String(right) : b) + " " + unit,
    };
  };
  const resultRows =
    project.mode === ref.mode
      ? (evaluation?.metrics ?? []).map((m) => ({
          title: m.label,
          ...pair(
            referenceEvaluation?.metrics.find((r) => r.key === m.key)?.value,
            m.value,
            m.unit,
          ),
        }))
      : [];
  if (evaluation && referenceEvaluation)
    resultRows.unshift({
      title: "校核状态",
      a:
        referenceEvaluation.failed +
        " 冲突 / " +
        referenceEvaluation.unknown +
        " 待确认",
      b: evaluation.failed + " 冲突 / " + evaluation.unknown + " 待确认",
    });
  const rows: { title: string; a: string; b: string }[] = [
    ...resultRows,
    {
      title: "工作模式",
      a: ref.mode === "imaging" ? "二维成像" : "三维采样",
      b: project.mode === "imaging" ? "二维成像" : "三维采样",
    },
    ...kinds.map((k, i) => ({
      title: titles[k],
      a: ref.hardware[i]?.model ?? "未选择",
      b: project.hardware[i]?.model ?? "未选择",
    })),
    ...groups
      .flatMap((g) => fields[g])
      .map((f) => ({
        title: f.title,
        ...pair(
          ref.parameters[f.key] as number | null,
          project.parameters[f.key] as number | null,
          f.unit,
        ),
      })),
    ...(["pixel_format", "measured", "dof_confirmed", "trigger"] as const).map(
      (k, i) => ({
        title: ["传输格式", "实测视场", "景深条件确认", "触发方式"][i],
        a: translated(ref.parameters[k]),
        b: translated(project.parameters[k]),
      }),
    ),
  ];
  return (
    <div className="comparison-body">
      <div className="comparison-intro">
        <Copy size={18} />
        <span>参考：{ref.name}</span>
        <ArrowRight size={16} />
        <span>当前：{project.name}</span>
      </div>
      {error && <p role="alert">{error}</p>}
      <table className="comparison-table">
        <thead>
          <tr>
            <th>比较项目</th>
            <th>参考方案</th>
            <th>当前方案</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i} className={row.a !== row.b ? "changed" : ""}>
              <th>{row.title}</th>
              <td>{row.a}</td>
              <td>{row.b}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
