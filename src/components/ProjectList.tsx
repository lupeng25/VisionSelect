import { useEffect, useRef, useState } from "react";
import { ArrowRight, FolderClosed, Search, Trash2 } from "lucide-react";
import { request, errorText } from "../api";
import { SEARCH_DELAY_MS } from "../useInputDelay";
import type { SavedProject, Bootstrap } from "../types";

interface ProjectPage {
  items: SavedProject[];
  total: number;
  page: number;
  limit: number;
}

const date = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});
export function ProjectList({
  version,
  onOpen,
  onDelete,
  onWorkspace,
}: {
  version: Bootstrap;
  onOpen: (p: SavedProject) => void;
  onDelete: (p: SavedProject) => void;
  onWorkspace: () => void;
}) {
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [result, setResult] = useState<ProjectPage | null>(null);
  const [error, setError] = useState("");
  const previousSearch = useRef("");
  useEffect(() => {
    let current = true;
    setError("");
    setResult(null);
    const delay =
      search && search !== previousSearch.current ? SEARCH_DELAY_MS : 0;
    previousSearch.current = search;
    const timer = setTimeout(() => {
      request<ProjectPage>("project_page", { page, search, limit: 36 })
        .then((data) => {
          if (current) setResult(data);
        })
        .catch((e) => {
          if (current) setError(errorText(e));
        });
    }, delay);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [page, search, version]);
  const pages = result ? Math.ceil(result.total / result.limit) : 0;
  return (
    <>
      <label className="search-box project-search">
        <Search size={17} />
        <input
          value={search}
          onChange={(e) => {
            setPage(0);
            setSearch(e.target.value);
          }}
          placeholder="搜索方案名称…"
          aria-label="搜索方案"
        />
      </label>
      {error ? (
        <p role="alert">{error}</p>
      ) : !result ? (
        <p role="status">正在读取方案…</p>
      ) : (
        <>
          {pages > 1 && (
            <div className="project-pagination">
              <span>
                共 {result.total} 个方案 · 第 {result.page + 1} / {pages} 页
              </span>
              <button
                className="secondary"
                disabled={result.page === 0}
                onClick={() => setPage(result.page - 1)}
              >
                上一页
              </button>
              <button
                className="secondary"
                disabled={result.page + 1 >= pages}
                onClick={() => setPage(result.page + 1)}
              >
                下一页
              </button>
            </div>
          )}
          <div className="project-grid">
            {result.items.map((p) => (
              <article className="project-card" key={p.id}>
                <div>
                  <span className="project-card-icon">
                    <FolderClosed size={21} />
                  </span>
                  <button
                    className="icon-button"
                    aria-label={"删除方案 " + p.name}
                    onClick={() => onDelete(p)}
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
                <h3>{p.name}</h3>
                <p>更新于 {date.format(new Date(p.updated_at))}</p>
                <button onClick={() => onOpen(p)}>
                  继续编辑
                  <ArrowRight size={16} />
                </button>
              </article>
            ))}
          </div>
          {!result.items.length && (
            <div className="empty-state projects-empty">
              <FolderClosed size={44} strokeWidth={1} />
              <h2>
                {search ? "没有找到这个方案" : "把你的第一个方案留在这里"}
              </h2>
              <p>在工作台组合设备、调整参数，然后点击“保存方案”。</p>
              <button className="primary" onClick={onWorkspace}>
                前往工作台
                <ArrowRight size={16} />
              </button>
            </div>
          )}
        </>
      )}
    </>
  );
}
