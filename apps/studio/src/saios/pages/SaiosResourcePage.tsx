import { useCallback, useState } from "react";
import { Download, Folder, FolderOpen, RefreshCw, Trash2 } from "lucide-react";
import {
  type ResourcesOverviewData,
  formatBytes,
  formatUnixTime,
  navigateSaios,
  navigateWithContext,
  saiosAssetUrl,
  saiosRpc,
  useSaiosInit,
} from "../saios-api";

const FOLDERS = [
  { key: "all", name: "全部资源" },
  { key: "image", name: "本地生成图片" },
  { key: "video", name: "渲染视频库" },
  { key: "doc", name: "知识库文档" },
  { key: "dsh-image", name: "DSH 图像缓存" },
];

export function SaiosResourcePage() {
  const [data, setData] = useState<ResourcesOverviewData | null>(null);
  const [folder, setFolder] = useState("all");
  const [selectedPath, setSelectedPath] = useState("");
  const [error, setError] = useState("");
  // 问题 14：服务端分页——窗口大小与「还有更多」由后端返回，避免 200 条截断后旧资源永远看不到。
  const [pageSize] = useState(100);
  const [loadingMore, setLoadingMore] = useState(false);

  const fetchPage = useCallback(
    async (offset: number, kind?: string) => {
      return saiosRpc<ResourcesOverviewData>("saios_resources_overview", {
        offset,
        limit: pageSize,
        ...(kind ? { kind } : {}),
      });
    },
    [pageSize],
  );

  const load = useCallback(async () => {
    try {
      const res = await fetchPage(0, folder === "all" ? undefined : folder);
      setError("");
      setData(res);
      if (res.items.length) {
        setSelectedPath((prev) => prev || res.items[0].path);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [fetchPage, folder]);

  const loading = useSaiosInit(load);

  const handleLoadMore = async () => {
    if (!data || loadingMore) return;
    setLoadingMore(true);
    try {
      const res = await fetchPage((data.offset ?? 0) + data.items.length, folder === "all" ? undefined : folder);
      setError("");
      setData((prev) =>
        prev
          ? {
              ...res,
              items: [...prev.items, ...res.items],
            }
          : res,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingMore(false);
    }
  };

  // 切目录回到第一页（服务端按 kind 过滤，比前端过滤多出的部分也能看到）。
  const pickFolder = (key: string) => {
    setFolder(key);
    setSelectedPath("");
  };

  const allItems = data?.items ?? [];
  const filtered = allItems; // 服务端已按 folder 过滤
  const selected = filtered.find((i) => i.path === selectedPath) ?? filtered[0];

  const handleDelete = async (path: string) => {
    try {
      setError("");
      const res = await saiosRpc<ResourcesOverviewData>("saios_resources_delete_item", { path });
      setData(res);
      setSelectedPath(res.items[0]?.path ?? "");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const b = data?.breakdown;
  const total = Math.max(1, data?.totalBytes ?? 1);
  const pct = (val: number) => Math.round((val / total) * 100);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14, flex: 1 }}>
      <div className="saios-page-head">
        <div>
          <h1 className="saios-page-title">资源管理中心</h1>
          <p className="saios-page-subtitle">
            真实扫描 <code>%LOCALAPPDATA%\云章</code> 下的图片、视频与知识文件，共 {loading && (data?.totalItems ?? 0) === 0 ? "…" : data?.totalItems ?? 0} 项资产
          </p>
        </div>
        <button type="button" onClick={() => void load()} className="saios-btn-ghost is-sm">
          <RefreshCw size={13} /> 刷新扫描
        </button>
      </div>

      {error && (
        <div className="saios-subcard" style={{ borderColor: "rgb(255 91 121 / 55%)", padding: "8px 12px", fontSize: 12, color: "#ffd1dc" }}>
          ⚠ {error}
        </div>
      )}

      <div className="saios-cols-3-narrow">
        <section className="saios-panel">
          <h2 className="saios-panel-title">📁 本地目录</h2>
          <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
            {FOLDERS.map((f) => {
              const cnt =
                f.key === "all"
                  ? data?.filteredTotal ?? allItems.length
                  : data?.kindCounts?.[f.key] ?? allItems.filter((i) => i.kind === f.key).length;
              return (
                <button
                  key={f.key}
                  type="button"
                  onClick={() => pickFolder(f.key)}
                  className={`saios-subcard is-clickable ${folder === f.key ? "is-active" : ""}`}
                  style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", padding: "8px 11px", fontSize: 12.5 }}
                >
                  <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <Folder size={14} style={{ color: "#7ea8ff" }} /> {f.name}
                  </span>
                  <span style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--saios-muted)" }}>{cnt}</span>
                </button>
              );
            })}
          </div>
        </section>

        <section className="saios-panel" style={{ justifyContent: "space-between" }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div className="saios-panel-head">
              <h2 className="saios-panel-title">本地资产 ({loading && filtered.length === 0 ? "…" : filtered.length})</h2>
              <span style={{ fontSize: 11.5, color: "var(--saios-muted)" }}>
                占用 {formatBytes(data?.totalBytes ?? 0)}
              </span>
            </div>
            <div className="saios-grid-4" style={{ gap: 10, maxHeight: 500, overflowY: "auto", paddingRight: 4, alignContent: "start" }}>
              {filtered.map((item) => {
                const isImage = item.kind === "image" || item.kind === "dsh-image";
                const ext = item.name.includes(".") ? item.name.split(".").pop()?.toUpperCase() : "DOC";
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSelectedPath(item.path)}
                    className={`saios-subcard is-clickable ${selected?.path === item.path ? "is-active" : ""}`}
                    style={{ padding: 7, textAlign: "center" }}
                  >
                    <div className="saios-thumb" style={{ height: 86, display: "grid", placeItems: "center" }}>
                      {isImage ? (
                        <img src={saiosAssetUrl(item.path)} alt={item.name} />
                      ) : item.kind === "video" ? (
                        <img src="/home/video-city.webp" alt={item.name} />
                      ) : (
                        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 4, color: "#93c5fd" }}>
                          <span style={{ padding: "4px 10px", borderRadius: 6, background: "rgb(59 130 246 / 22%)", border: "1px solid rgb(96 165 250 / 40%)", fontFamily: "var(--font-mono)", fontSize: 12, fontWeight: 700 }}>
                            {ext || "DOC"}
                          </span>
                          <span style={{ fontSize: 10, color: "var(--saios-muted)" }}>知识文档</span>
                        </div>
                      )}
                    </div>
                    <div style={{ fontSize: 11.5, fontWeight: 600, color: "#fff", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", width: "100%" }}>
                      {item.name}
                    </div>
                    <div><span className="saios-tag">{formatBytes(item.bytes)}</span></div>
                  </button>
                );
              })}
              {data?.hasMore && (
                <div style={{ gridColumn: "1 / -1", textAlign: "center" }}>
                  <button
                    type="button"
                    onClick={() => void handleLoadMore()}
                    disabled={loadingMore}
                    className="saios-btn-ghost is-sm"
                  >
                    {loadingMore
                      ? "加载中…"
                      : `加载更多（已显示 ${filtered.length}/${data.filteredTotal ?? "?"}）`}
                  </button>
                </div>
              )}
            </div>
          </div>

          {selected && (
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", borderTop: "1px solid var(--saios-line)", paddingTop: 12, fontSize: 12, gap: 8, flexWrap: "wrap" }}>
              <span style={{ color: "var(--saios-muted)" }}>
                已选中：{selected.name} · {formatUnixTime(selected.modifiedAt)}
              </span>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                {(selected.kind === "image" || selected.kind === "dsh-image") && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        navigateWithContext("image", { sourceImagePath: selected.path });
                        navigateSaios("image");
                      }}
                      className="saios-btn-primary is-sm"
                    >
                      送入生图参考 →
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        navigateWithContext("video", { imagePaths: [selected.path], title: selected.name });
                        navigateSaios("video");
                      }}
                      className="saios-btn-ghost is-sm"
                    >
                      送入视频分镜 →
                    </button>
                  </>
                )}
                <button type="button" onClick={() => void saiosRpc("open_path", { path: selected.path })} className="saios-btn-ghost is-sm">
                  <FolderOpen size={12} /> 定位
                </button>
                <a href={saiosAssetUrl(selected.path)} download={selected.name} className="saios-btn-ghost is-sm" style={{ textDecoration: "none" }}>
                  <Download size={12} /> 下载
                </a>
                {selected.removable && (
                  <button type="button" onClick={() => void handleDelete(selected.path)} className="saios-btn-ghost is-sm is-danger">
                    <Trash2 size={12} /> 删除
                  </button>
                )}
              </div>
            </div>
          )}
        </section>

        <aside className="saios-panel" style={{ justifyContent: "space-between" }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <h2 className="saios-panel-title">存储占用分布</h2>
            <div style={{ display: "flex", flexDirection: "column", alignItems: "center", padding: "6px 0" }}>
              <div
                style={{
                  width: 118,
                  height: 118,
                  borderRadius: "50%",
                  background: `conic-gradient(#6c5cff 0 ${pct(b?.imageBytes ?? 0)}%, #22d3ee ${pct(b?.imageBytes ?? 0)}% ${pct((b?.imageBytes ?? 0) + (b?.videoBytes ?? 0))}%, #34d399 ${pct((b?.imageBytes ?? 0) + (b?.videoBytes ?? 0))}% 100%)`,
                  display: "grid",
                  placeItems: "center",
                }}
              >
                <div
                  style={{
                    width: 82,
                    height: 82,
                    borderRadius: "50%",
                    background: "rgba(9, 17, 42, 0.96)",
                    display: "grid",
                    placeItems: "center",
                    fontSize: 14,
                    fontWeight: 750,
                  }}
                >
                  {formatBytes(data?.totalBytes ?? 0)}
                </div>
              </div>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: 12 }}>
              <div style={{ display: "flex", justifyContent: "space-between" }}><span>● 图片资产</span><strong>{formatBytes(b?.imageBytes ?? 0)}</strong></div>
              <div style={{ display: "flex", justifyContent: "space-between" }}><span>● 视频库</span><strong>{formatBytes(b?.videoBytes ?? 0)}</strong></div>
              <div style={{ display: "flex", justifyContent: "space-between" }}><span>● 知识文档 ({b?.docsCount ?? data?.items.filter((it) => it.kind === "doc").length ?? 0} 篇)</span><strong>{formatBytes(b?.docBytes ?? 0)}</strong></div>
              <div style={{ display: "flex", justifyContent: "space-between", color: "var(--saios-muted)" }}><span>● 收藏提示词</span><strong>{b?.promptsCount ?? 0} 条</strong></div>
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
