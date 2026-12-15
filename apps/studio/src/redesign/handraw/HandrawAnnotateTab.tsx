import { useMemo, useRef, useState } from "react";
import {
  Columns2,
  History,
  ImagePlus,
  LoaderCircle,
  MapPin,
  Search,
  Star,
  Trash2,
  Wand2,
  X,
} from "lucide-react";
import { saiosAssetUrl } from "../../saios/saios-api";
import { generateHandrawImage, uploadLocalImageForHandraw } from "./handraw-api";
import { buildAnnotationEditPrompt, describePinRegion } from "./handraw-engine";
import { defaultRecipeConfig } from "./handraw-store";
import type { HandrawAnnotationPin, HandrawWork } from "./handraw-types";

interface Props {
  works: HandrawWork[];
  selectedWorkId: string | null;
  onSelectWork: (id: string | null) => void;
  onCreateWork: (input: {
    title: string;
    theme: string;
    sourceTab: HandrawWork["sourceTab"];
    recipe: HandrawWork["recipe"];
    tags: string;
    jobId: string;
    imagePath: string;
    prompt: string;
  }) => HandrawWork;
  onAppendVersion: (
    workId: string,
    versionInput: {
      jobId: string;
      imagePath: string;
      prompt: string;
      note: string;
      annotations?: HandrawAnnotationPin[];
    },
  ) => void;
  onToggleStar: (workId: string) => void;
  onDeleteWork: (workId: string) => void;
}

export function HandrawAnnotateTab({
  works,
  selectedWorkId,
  onSelectWork,
  onCreateWork,
  onAppendVersion,
  onToggleStar,
  onDeleteWork,
}: Props) {
  const [searchQ, setSearchQ] = useState("");
  const [starOnly, setStarOnly] = useState(false);
  const [activeVersionNum, setActiveVersionNum] = useState<number | null>(null);
  const [pins, setPins] = useState<HandrawAnnotationPin[]>([]);
  const [extraNote, setExtraNote] = useState("");
  const [compareSideBySide, setCompareSideBySide] = useState(false);
  const [runningEdit, setRunningEdit] = useState(false);
  const [statusText, setStatusText] = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const [uploading, setUploading] = useState(false);

  const uploadRef = useRef<HTMLInputElement>(null);

  const filteredWorks = useMemo(() => {
    const q = searchQ.trim().toLowerCase();
    return works.filter((w) => {
      if (starOnly && !w.starred) return false;
      if (!q) return true;
      return `${w.title} ${w.theme} ${w.tags}`.toLowerCase().includes(q);
    });
  }, [works, searchQ, starOnly]);

  const currentWork = useMemo(
    () => works.find((w) => w.id === selectedWorkId) ?? filteredWorks[0] ?? null,
    [works, selectedWorkId, filteredWorks],
  );

  const currentVersion = useMemo(() => {
    if (!currentWork) return null;
    if (activeVersionNum !== null) {
      const hit = currentWork.versions.find((v) => v.version === activeVersionNum);
      if (hit) return hit;
    }
    return currentWork.versions[currentWork.versions.length - 1] ?? null;
  }, [currentWork, activeVersionNum]);

  const firstVersion = currentWork?.versions[0] ?? null;

  const compiledEditPrompt = useMemo(() => {
    const styleHint = currentWork?.tags || "";
    const base = buildAnnotationEditPrompt(styleHint, pins);
    return extraNote.trim() ? `${base}\n补充说明：${extraNote.trim()}` : base;
  }, [currentWork?.tags, pins, extraNote]);

  const handleImageClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const xPct = Math.max(0, Math.min(100, ((e.clientX - rect.left) / rect.width) * 100));
    const yPct = Math.max(0, Math.min(100, ((e.clientY - rect.top) / rect.height) * 100));
    setPins((prev) => [
      ...prev,
      {
        id: `pin-${Date.now().toString(36)}-${prev.length + 1}`,
        index: prev.length + 1,
        xPct,
        yPct,
        note: "",
      },
    ]);
  };

  const handleUploadLocal = async (file: File | undefined) => {
    if (!file) return;
    setUploading(true);
    setErrorMsg("");
    try {
      const uploaded = await uploadLocalImageForHandraw(file);
      const created = onCreateWork({
        title: file.name.replace(/\.[^.]+$/, "") || "本地上传图片",
        theme: "本地上传底图批注",
        sourceTab: "annotate",
        recipe: defaultRecipeConfig(),
        tags: "【本地原图】",
        jobId: `upload-${Date.now().toString(36)}`,
        imagePath: uploaded.filePath,
        prompt: "用户本地上传图片",
      });
      onSelectWork(created.id);
      setActiveVersionNum(1);
      setPins([]);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setUploading(false);
    }
  };

  const handleExecuteEdit = async () => {
    if (!currentWork || !currentVersion || runningEdit) return;
    const hasPinNotes = pins.some((p) => p.note.trim());
    if (!hasPinNotes && !extraNote.trim()) {
      setErrorMsg("请先点击图片落点填写批注，或输入整体微调说明");
      return;
    }
    setRunningEdit(true);
    setErrorMsg("");
    setStatusText("正在基于当前版本执行图生图局部修改…");
    try {
      const asset = await generateHandrawImage({
        prompt: compiledEditPrompt,
        ratio: currentWork.recipe.ratio,
        sourceImage: currentVersion.imagePath,
        onStatus: setStatusText,
      });
      const summaryNote = pins
        .filter((p) => p.note.trim())
        .map((p) => `#${p.index} ${p.note.trim()}`)
        .join("；") || extraNote.trim();
      onAppendVersion(currentWork.id, {
        jobId: asset.jobId,
        imagePath: asset.imagePath,
        prompt: compiledEditPrompt,
        note: summaryNote.slice(0, 60),
        annotations: pins.filter((p) => p.note.trim()),
      });
      setActiveVersionNum(null); // 自动切到最新版
      setPins([]);
      setExtraNote("");
      setStatusText("");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setStatusText("");
    } finally {
      setRunningEdit(false);
    }
  };

  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
      {/* 左栏：作品库与版本入口 */}
      <aside className="flex flex-col rounded-2xl border border-line bg-paper p-3.5 xl:col-span-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-[13.5px] font-semibold text-ink">画册作品 ({works.length})</h3>
          <button
            type="button"
            disabled={uploading}
            onClick={() => uploadRef.current?.click()}
            className="inline-flex items-center gap-1 rounded-lg border border-cinnabar/35 bg-cinnabar/8 px-2.5 py-1 text-[11.5px] font-medium text-cinnabar hover:bg-cinnabar/15"
          >
            {uploading ? <LoaderCircle className="h-3 w-3 animate-spin" /> : <ImagePlus className="h-3 w-3" />}
            传本地图
          </button>
          <input
            ref={uploadRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              void handleUploadLocal(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
        </div>

        <div className="mt-2.5 flex items-center gap-1.5">
          <label className="relative flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-ink-3" />
            <input
              value={searchQ}
              onChange={(e) => setSearchQ(e.target.value)}
              placeholder="搜作品或画风编号…"
              className="w-full rounded-lg border border-line bg-paper-2/50 py-1.5 pr-2 pl-7 text-[12px] outline-none"
            />
          </label>
          <button
            type="button"
            onClick={() => setStarOnly((v) => !v)}
            className={`rounded-lg border p-1.5 ${
              starOnly ? "border-cinnabar bg-cinnabar/10 text-cinnabar" : "border-line text-ink-3"
            }`}
            title="仅看星标"
          >
            <Star className={`h-3.5 w-3.5 ${starOnly ? "fill-current" : ""}`} />
          </button>
        </div>

        <div className="mt-3 max-h-[540px] space-y-2 overflow-y-auto pr-0.5">
          {filteredWorks.length === 0 && (
            <div className="rounded-xl border border-dashed border-line p-6 text-center text-[12px] text-ink-3">
              暂无画册作品。可先在「配方创作」生图，或点右上角「传本地图」直接开始批注改图。
            </div>
          )}
          {filteredWorks.map((w) => {
            const latest = w.versions[w.versions.length - 1];
            const active = currentWork?.id === w.id;
            return (
              <div
                key={w.id}
                onClick={() => {
                  onSelectWork(w.id);
                  setActiveVersionNum(null);
                  setPins([]);
                }}
                className={`group flex cursor-pointer items-center gap-2.5 rounded-xl border p-2 transition ${
                  active
                    ? "border-cinnabar bg-cinnabar/8"
                    : "border-line bg-paper-2/40 hover:border-ink/30"
                }`}
              >
                <img
                  src={saiosAssetUrl(latest.imagePath)}
                  alt={w.title}
                  className="h-14 w-14 shrink-0 rounded-lg border border-line object-cover"
                />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[12.5px] font-medium text-ink">{w.title}</div>
                  <div className="mono mt-0.5 text-[10px] text-ink-3">
                    v{latest.version} · 共 {w.versions.length} 版
                  </div>
                </div>
                <div className="flex flex-col gap-1">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleStar(w.id);
                    }}
                    className={w.starred ? "text-cinnabar" : "text-ink-3 hover:text-cinnabar"}
                  >
                    <Star className={`h-3.5 w-3.5 ${w.starred ? "fill-current" : ""}`} />
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onDeleteWork(w.id);
                    }}
                    className="text-ink-3 opacity-0 hover:text-cinnabar group-hover:opacity-100"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </aside>

      {/* 中栏：交互式点击落点批注画布 + 版本对比 */}
      <section className="flex flex-col rounded-2xl border border-line bg-paper p-4 xl:col-span-5">
        {!currentWork || !currentVersion ? (
          <div className="grid flex-1 place-items-center py-16 text-center text-[13px] text-ink-3">
            选择左侧作品，或上传一张本地图片开始画布点选批注
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
              <div>
                <div className="text-[14px] font-semibold text-ink">
                  {currentWork.title} · <span className="mono text-cinnabar">v{currentVersion.version}</span>
                </div>
                <div className="text-[11.5px] text-ink-3">
                  直接点击图片任意位置插下编号图钉（#1、#2…），写下局部修改意见
                </div>
              </div>
              {currentWork.versions.length >= 2 && (
                <button
                  type="button"
                  onClick={() => setCompareSideBySide((v) => !v)}
                  className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11.5px] ${
                    compareSideBySide
                      ? "border-indigo-ink bg-indigo-ink/10 text-indigo-ink"
                      : "border-line text-ink-2 hover:bg-paper-2"
                  }`}
                >
                  <Columns2 className="h-3.5 w-3.5" />
                  {compareSideBySide ? "退出 v1 对比" : "并排对比 v1"}
                </button>
              )}
            </div>

            {compareSideBySide && firstVersion ? (
              <div className="grid grid-cols-2 gap-2.5">
                <div className="overflow-hidden rounded-xl border border-line bg-paper-2">
                  <div className="border-b border-line bg-paper px-2.5 py-1 text-[11px] text-ink-3">
                    初版 v1
                  </div>
                  <img
                    src={saiosAssetUrl(firstVersion.imagePath)}
                    alt="v1"
                    className="max-h-[420px] w-full object-contain"
                  />
                </div>
                <div className="overflow-hidden rounded-xl border border-cinnabar/40 bg-paper-2">
                  <div className="border-b border-line bg-paper px-2.5 py-1 text-[11px] font-medium text-cinnabar">
                    当前 v{currentVersion.version}
                  </div>
                  <img
                    src={saiosAssetUrl(currentVersion.imagePath)}
                    alt={`v${currentVersion.version}`}
                    className="max-h-[420px] w-full object-contain"
                  />
                </div>
              </div>
            ) : (
              <div
                onClick={handleImageClick}
                className="relative mx-auto w-full cursor-crosshair overflow-hidden rounded-xl border border-line bg-paper-2 select-none"
              >
                <img
                  src={saiosAssetUrl(currentVersion.imagePath)}
                  alt={currentWork.title}
                  draggable={false}
                  className="max-h-[460px] w-full object-contain"
                />
                {pins.map((pin) => (
                  <div
                    key={pin.id}
                    onClick={(e) => e.stopPropagation()}
                    style={{ left: `${pin.xPct}%`, top: `${pin.yPct}%` }}
                    className="absolute -translate-x-1/2 -translate-y-1/2"
                  >
                    <span className="mono grid h-7 w-7 place-items-center rounded-full border-2 border-paper bg-cinnabar text-[11px] font-bold text-paper shadow-md">
                      {pin.index}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {/* 版本时间线 */}
            <div className="mt-3 border-t border-line pt-3">
              <div className="mb-2 flex items-center gap-1.5 text-[12px] font-medium text-ink-2">
                <History className="h-3.5 w-3.5" />
                版本时间线（点选任意版本查看或从此分叉继续改图）
              </div>
              <div className="flex gap-2 overflow-x-auto pb-1">
                {currentWork.versions.map((ver) => {
                  const selected = ver.version === currentVersion.version;
                  return (
                    <button
                      key={ver.version}
                      type="button"
                      onClick={() => {
                        setActiveVersionNum(ver.version);
                        setPins([]);
                      }}
                      className={`flex shrink-0 items-center gap-2 rounded-xl border px-2.5 py-1.5 text-left transition ${
                        selected
                          ? "border-cinnabar bg-cinnabar/10"
                          : "border-line bg-paper-2/50 hover:border-ink/30"
                      }`}
                    >
                      <img
                        src={saiosAssetUrl(ver.imagePath)}
                        alt={`v${ver.version}`}
                        className="h-10 w-10 rounded-md object-cover"
                      />
                      <div>
                        <div className="mono text-[11.5px] font-semibold text-ink">v{ver.version}</div>
                        <div className="max-w-[110px] truncate text-[10.5px] text-ink-3">{ver.note}</div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </>
        )}
      </section>

      {/* 右栏：批注列表 + 编译指令 + 执行图生图新版本 */}
      <section className="flex flex-col gap-3 rounded-2xl border border-line bg-paper p-4 xl:col-span-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-[13.5px] font-semibold text-ink">
            <MapPin className="h-4 w-4 text-cinnabar" />
            批注清单 ({pins.length})
          </div>
          {pins.length > 0 && (
            <button
              type="button"
              onClick={() => setPins([])}
              className="text-[11.5px] text-ink-3 hover:text-cinnabar"
            >
              清空图钉
            </button>
          )}
        </div>

        <div className="max-h-[220px] space-y-2 overflow-y-auto">
          {pins.length === 0 ? (
            <div className="rounded-xl border border-dashed border-line p-4 text-[12px] text-ink-3">
              在中间图片上点击落点即可添加图钉，例如「#1 把窗外天色改暖」「#2 桌角加一只白瓷杯」。
            </div>
          ) : (
            pins.map((pin) => (
              <div key={pin.id} className="rounded-xl border border-line bg-paper-2/45 p-2.5">
                <div className="flex items-center justify-between gap-2 text-[11px] text-ink-3">
                  <span className="font-semibold text-cinnabar">
                    #{pin.index} · {describePinRegion(pin.xPct, pin.yPct)} ({Math.round(pin.xPct)}%,{" "}
                    {Math.round(pin.yPct)}%)
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setPins((prev) =>
                        prev
                          .filter((p) => p.id !== pin.id)
                          .map((p, idx) => ({ ...p, index: idx + 1 })),
                      )
                    }
                    className="text-ink-3 hover:text-cinnabar"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                <input
                  value={pin.note}
                  onChange={(e) =>
                    setPins((prev) =>
                      prev.map((p) => (p.id === pin.id ? { ...p, note: e.target.value } : p)),
                    )
                  }
                  placeholder="写明这个位置要怎么修改…"
                  className="mt-1.5 w-full rounded-lg border border-line bg-paper px-2.5 py-1.5 text-[12.5px] outline-none focus:border-cinnabar/50"
                />
              </div>
            ))
          )}
        </div>

        <div>
          <label className="text-[12px] font-medium text-ink-2">整体补充修改（可选）</label>
          <textarea
            rows={2}
            value={extraNote}
            onChange={(e) => setExtraNote(e.target.value)}
            placeholder="例如：整体纸张纹理略微加深，光线更偏黄昏暖调"
            className="mt-1 w-full rounded-xl border border-line bg-paper-2/45 p-2.5 text-[12.5px] outline-none"
          />
        </div>

        <div>
          <label className="text-[11.5px] text-ink-3">发送给图生图的精准改图指令</label>
          <pre className="mt-1 max-h-[120px] overflow-y-auto whitespace-pre-wrap rounded-xl border border-line bg-paper-2/60 p-2.5 font-mono text-[11px] leading-relaxed text-ink-2">
            {compiledEditPrompt}
          </pre>
        </div>

        {errorMsg && (
          <div className="rounded-lg border border-cinnabar/40 bg-cinnabar/10 px-2.5 py-1.5 text-[12px] text-cinnabar">
            {errorMsg}
          </div>
        )}

        <button
          type="button"
          disabled={!currentVersion || runningEdit}
          onClick={handleExecuteEdit}
          className="mt-auto inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-cinnabar px-4 py-2.5 text-[13px] font-semibold text-paper shadow-xs transition hover:bg-cinnabar/90 disabled:opacity-50"
        >
          {runningEdit ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Wand2 className="h-4 w-4" />}
          {runningEdit
            ? statusText || "局部重绘中…"
            : `基于 v${currentVersion?.version ?? 1} 执行批注改图（生成新版本）`}
        </button>
      </section>
    </div>
  );
}
