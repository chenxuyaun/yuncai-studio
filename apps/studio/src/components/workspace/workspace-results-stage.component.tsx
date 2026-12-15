import { useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Columns2,
  Download,
  Expand,
  ImageOff,
  LayoutGrid,
  Pencil,
  RefreshCw,
  Scan,
  TextCursorInput,
} from "lucide-react";

import { assetUrl } from "../../lib/api-files";
import "./workspace-results-stage.css";

export type WorkspaceResult = {
  key: string;
  revisionId: string;
  jobId: string;
  path: string;
  prompt: string;
  ts: number;
  ratio: string;
};

export type WorkspaceView = "gallery" | "single" | "compare";

type Props = {
  items: WorkspaceResult[];
  selectedKey: string | null;
  compareKeys: string[];
  view: WorkspaceView;
  onSelect: (key: string) => void;
  onToggleCompare: (key: string) => void;
  onContinueEdit: (item: WorkspaceResult) => void;
  onExport: (item: WorkspaceResult) => void;
  onReusePrompt: (item: WorkspaceResult) => void;
  onViewChange: (view: WorkspaceView) => void;
};

/** A failed local preview remains actionable without replacing the original file. */
function ResultImage({
  item,
  label,
  onOpen,
  thumbnail = false,
}: {
  item: WorkspaceResult;
  label: string;
  onOpen?: () => void;
  thumbnail?: boolean;
}) {
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [attempt, setAttempt] = useState(0);

  return (
    <div className={`creative-result-image ${thumbnail ? "is-thumbnail" : ""}`}>
      {!loaded && !failed && <span className="creative-image-loading" aria-hidden="true" />}
      {!failed && (
        <img
          key={attempt}
          src={assetUrl(item.path)}
          alt={thumbnail ? "" : label}
          loading={thumbnail ? "lazy" : "eager"}
          decoding="async"
          draggable={false}
          className={loaded ? "is-loaded" : ""}
          onLoad={() => setLoaded(true)}
          onError={() => setFailed(true)}
        />
      )}
      {failed ? (
        <div className="creative-image-error" role="status">
          <ImageOff size={thumbnail ? 17 : 26} strokeWidth={1.5} aria-hidden="true" />
          <span>{thumbnail ? "预览不可用" : "图片暂时无法显示"}</span>
          {!thumbnail && (
            <>
              <span className="creative-image-error-hint">文件可能已移动，也可能还未加载完成。</span>
              <button
                type="button"
                className="creative-result-button"
                onClick={() => {
                  setLoaded(false);
                  setFailed(false);
                  setAttempt((current) => current + 1);
                }}
              >
                <RefreshCw size={16} aria-hidden="true" /> 重试加载
              </button>
            </>
          )}
        </div>
      ) : onOpen ? (
        <button type="button" className="creative-image-open" onClick={onOpen} aria-label={label}>
          <span><Expand size={16} aria-hidden="true" /> 查看大图</span>
        </button>
      ) : null}
    </div>
  );
}

function ResultActions({
  item,
  compared,
  compareFull,
  onToggleCompare,
  onContinueEdit,
  onExport,
  onReusePrompt,
}: Pick<Props, "onToggleCompare" | "onContinueEdit" | "onExport" | "onReusePrompt"> & {
  item: WorkspaceResult;
  compared: boolean;
  compareFull: boolean;
}) {
  return (
    <div className="creative-result-actions" role="group" aria-label="图片操作">
      <button type="button" className="creative-result-button is-primary" onClick={() => onContinueEdit(item)}>
        <Pencil size={16} aria-hidden="true" /> 继续修改
      </button>
      <button type="button" className="creative-result-button" onClick={() => onExport(item)}>
        <Download size={16} aria-hidden="true" /> 导出图片
      </button>
      <button type="button" className="creative-result-button" onClick={() => onReusePrompt(item)}>
        <TextCursorInput size={16} aria-hidden="true" /> 复用描述
      </button>
      <button
        type="button"
        className={`creative-result-button ${compared ? "is-selected" : ""}`}
        aria-pressed={compared}
        disabled={compareFull && !compared}
        title={compareFull && !compared ? "一次最多对比 4 张，请先移除一张" : undefined}
        onClick={() => onToggleCompare(item.key)}
      >
        {compared ? <Check size={16} aria-hidden="true" /> : <Columns2 size={16} aria-hidden="true" />}
        {compared ? "移出对比" : "加入对比"}
      </button>
    </div>
  );
}

const VIEW_OPTIONS: { id: WorkspaceView; label: string; Icon: typeof LayoutGrid }[] = [
  { id: "gallery", label: "全部结果", Icon: LayoutGrid },
  { id: "single", label: "大图预览", Icon: Scan },
  { id: "compare", label: "并排对比", Icon: Columns2 },
];

/** Completed images only. The workspace owns generation, errors and the first-use state. */
export function WorkspaceResultsStage(props: Props) {
  const { items, selectedKey, compareKeys, view, onSelect, onViewChange } = props;
  if (items.length === 0) return null;

  const selected = items.find((item) => item.key === selectedKey) ?? items[0];
  const selectedIndex = items.findIndex((item) => item.key === selected.key);
  const comparedItems = items.filter((item) => compareKeys.includes(item.key)).slice(0, 4);
  const compared = new Set(comparedItems.map((item) => item.key));
  const openImage = (item: WorkspaceResult) => {
    onSelect(item.key);
    onViewChange("single");
  };
  const actions = (item: WorkspaceResult) => (
    <ResultActions
      item={item}
      compared={compared.has(item.key)}
      compareFull={comparedItems.length >= 4}
      onToggleCompare={props.onToggleCompare}
      onContinueEdit={props.onContinueEdit}
      onExport={props.onExport}
      onReusePrompt={props.onReusePrompt}
    />
  );
  const thumbnails = (forCompare: boolean) => (
    <div className="creative-result-filmstrip" role="group" aria-label={forCompare ? "选择对比图片，最多 4 张" : "切换预览图片"}>
      {items.map((item, index) => {
        const active = forCompare ? compared.has(item.key) : selected.key === item.key;
        return (
          <button
            type="button"
            key={item.key}
            className={`creative-result-thumb ${active ? "is-active" : ""}`}
            aria-label={`${forCompare ? (active ? "移出对比" : "加入对比") : "预览"}：第 ${index + 1} 张图片`}
            aria-pressed={active}
            disabled={forCompare && comparedItems.length >= 4 && !active}
            onClick={() => forCompare ? props.onToggleCompare(item.key) : onSelect(item.key)}
          >
            <ResultImage key={`${item.key}:${item.path}`} item={item} label={`第 ${index + 1} 张图片`} thumbnail />
            <span className="creative-thumb-index">{active && forCompare ? <Check size={12} aria-hidden="true" /> : index + 1}</span>
          </button>
        );
      })}
    </div>
  );

  return (
    <section className="creative-results-stage" aria-label="创作结果" data-workspace-results data-view={view}>
      <header className="creative-results-header">
        <div><h2>最近作品</h2><span>{items.length} 张结果，最新作品优先</span></div>
        <div className="creative-result-view-switch" role="group" aria-label="结果显示方式">
          {VIEW_OPTIONS.map(({ id, label, Icon }) => (
            <button type="button" key={id} aria-pressed={view === id} onClick={() => onViewChange(id)}>
              <Icon size={16} aria-hidden="true" /><span>{label}</span>
              {id === "compare" && comparedItems.length > 0 && <small>{comparedItems.length}</small>}
            </button>
          ))}
        </div>
      </header>

      {view === "gallery" && (
        <div className="creative-result-gallery">
          {items.map((item, index) => (
            <article className={`creative-result-card ${selected.key === item.key ? "is-active" : ""}`} key={item.key}>
              <div className="creative-result-meta"><span>作品 {String(index + 1).padStart(2, "0")}</span><span>{item.ratio || "原始比例"}</span></div>
              <ResultImage key={`${item.key}:${item.path}`} item={item} label={`查看第 ${index + 1} 张图片大图`} onOpen={() => openImage(item)} />
              <div className="creative-result-card-body"><p className="creative-result-prompt" title={item.prompt}>{item.prompt || "未附画面描述"}</p>{actions(item)}</div>
            </article>
          ))}
        </div>
      )}

      {view === "single" && (
        <div className="creative-result-single">
          <div className="creative-single-heading">
            <span>作品 {String(selectedIndex + 1).padStart(2, "0")} <span className="creative-result-muted">/ {items.length}</span></span>
            <div className="creative-single-navigation">
              <button type="button" className="creative-result-button" aria-label="上一张图片" disabled={selectedIndex === 0} onClick={() => onSelect(items[selectedIndex - 1].key)}><ArrowLeft size={17} aria-hidden="true" /></button>
              <button type="button" className="creative-result-button" aria-label="下一张图片" disabled={selectedIndex === items.length - 1} onClick={() => onSelect(items[selectedIndex + 1].key)}><ArrowRight size={17} aria-hidden="true" /></button>
            </div>
          </div>
          <div className="creative-single-preview"><ResultImage key={`${selected.key}:${selected.path}`} item={selected} label={`第 ${selectedIndex + 1} 张作品：${selected.prompt || "创作图片"}`} /></div>
          <div className="creative-single-footer"><p className="creative-result-prompt">{selected.prompt || "未附画面描述"}</p>{actions(selected)}</div>
          {items.length > 1 && thumbnails(false)}
        </div>
      )}

      {view === "compare" && (
        <div className="creative-result-comparison">
          <div className="creative-comparison-guide" role="status">
            <Columns2 size={19} strokeWidth={1.6} aria-hidden="true" />
            <p><strong>{comparedItems.length < 2 ? "选择 2–4 张图片，放在一起比较" : `正在对比 ${comparedItems.length} 张图片`}</strong><span>点击下方缩略图加入或移出。图片按原比例完整显示，可直接选中满意的一张继续修改。</span></p>
            <span className="creative-comparison-count">{comparedItems.length} / 4</span>
          </div>
          {thumbnails(true)}
          {comparedItems.length > 0 && (
            <div className="creative-comparison-grid" data-count={comparedItems.length}>
              {comparedItems.map((item) => {
                const index = items.findIndex((candidate) => candidate.key === item.key);
                return (
                  <article className={`creative-result-card ${selected.key === item.key ? "is-active" : ""}`} key={item.key}>
                    <div className="creative-result-meta"><span>作品 {String(index + 1).padStart(2, "0")}</span><button type="button" className="creative-compare-select" aria-pressed={selected.key === item.key} onClick={() => onSelect(item.key)}>{selected.key === item.key && <Check size={14} aria-hidden="true" />}{selected.key === item.key ? "当前选择" : "选中这张"}</button></div>
                    <ResultImage key={`${item.key}:${item.path}`} item={item} label={`查看对比作品 ${index + 1} 大图`} onOpen={() => openImage(item)} />
                    <div className="creative-result-card-body">{actions(item)}</div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
