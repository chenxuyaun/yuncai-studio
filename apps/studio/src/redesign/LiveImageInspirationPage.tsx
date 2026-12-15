import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpRight,
  Check,
  ImagePlus,
  Link2,
  LoaderCircle,
  PencilLine,
  Search,
  Send,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../components/ui/dialog";
import {
  deleteImageInspiration,
  imageInspirationPreview,
  listImageInspirations,
  reverseImageInspirationPrompt,
  saveImageInspiration,
  saveImageInspirationAsset,
  type ImageInspiration,
} from "../lib/api-image-inspirations";
import type { ChatImageReference } from "./dialogue-image-input";

const SEED_IMAGES: ImageInspiration[] = [
  { id: "x-inspiration-01", title: "赤曜 · 黑金焰光", category: "赤焰", sourceUrl: "", notes: "暗背景中的红宝石点光、黑发与复杂金属饰件，适合提取高反差暖光与精致装饰感。", tags: ["黑金", "赤焰", "暗色幻想"], imagePath: "/home/x-inspiration-01.webp", createdAt: 0, updatedAt: 0 },
  { id: "x-inspiration-02", title: "霜蓝 · 星辉轻纱", category: "冷色", sourceUrl: "", notes: "冰蓝轮廓光、浅色长发、透明纱与珠宝细节，画面冷而明亮。", tags: ["冰蓝", "星辉", "轻纱"], imagePath: "/home/x-inspiration-02.webp", createdAt: 0, updatedAt: 0 },
  { id: "x-inspiration-03", title: "绯焰 · 炽红流光", category: "赤焰", sourceUrl: "", notes: "绯红发色与火焰色光斑形成强烈焦点，黑色背景保留空间层次。", tags: ["绯红", "火光", "强对比"], imagePath: "/home/x-inspiration-03.webp", createdAt: 0, updatedAt: 0 },
  { id: "x-inspiration-04", title: "月白 · 紫晶幻境", category: "白紫", sourceUrl: "", notes: "月白与紫晶色辉光交织，薄纱和珠饰营造梦境感。", tags: ["月白", "紫晶", "柔光"], imagePath: "/home/x-inspiration-04.webp", createdAt: 0, updatedAt: 0 },
  { id: "x-inspiration-05", title: "鎏金 · 蓝曜流苏", category: "鎏金", sourceUrl: "", notes: "暖金边缘光搭配蓝宝石点缀，繁复服饰仍保持清楚的明暗分层。", tags: ["鎏金", "蓝曜", "边缘光"], imagePath: "/home/x-inspiration-05.webp", createdAt: 0, updatedAt: 0 },
  { id: "x-inspiration-06", title: "暮紫 · 粉雾烬光", category: "白紫", sourceUrl: "", notes: "粉紫发丝与暗色背景相衬，少量暖色火星让画面更有纵深。", tags: ["暮紫", "粉雾", "火星"], imagePath: "/home/x-inspiration-06.webp", createdAt: 0, updatedAt: 0 },
];

const FILTERS = ["全部", "赤焰", "冷色", "白紫", "鎏金", "自选"];
const MAX_REFERENCES = 4;
const STYLE_REFERENCE_PROMPT =
  "请参考附图的色彩搭配、光影氛围与材质笔触，保持同等精致度，创作一张全新构图与角色的原创插画（不复刻原图人物与姿势）。\n" +
  "我想画的主体（可直接修改这句）：一位站在花窗边的东方少女，微风吹动发丝，光影通透温柔。";

function isSeed(id: string): boolean {
  return SEED_IMAGES.some((item) => item.id === id);
}

function mergeItems(saved: ImageInspiration[]): ImageInspiration[] {
  const savedById = new Map(saved.map((item) => [item.id, item]));
  const seeds = SEED_IMAGES.map((seed) => ({ ...seed, ...savedById.get(seed.id) }));
  const customs = saved.filter((item) => !isSeed(item.id));
  return [...seeds, ...customs].sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
}

export function LiveImageInspirationPage({
  onReturnToChat,
  onUseImages,
}: {
  onReturnToChat: () => void;
  onUseImages: (refs: ChatImageReference[], prompt: string) => void;
}) {
  const [savedItems, setSavedItems] = useState<ImageInspiration[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("全部");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [detailId, setDetailId] = useState("");
  const [editor, setEditor] = useState<ImageInspiration | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let active = true;
    const reload = () => {
      void listImageInspirations()
        .then((items) => { if (active) setSavedItems(items); })
        .catch((cause) => { if (active) setError(cause instanceof Error ? cause.message : String(cause)); })
        .finally(() => { if (active) setLoading(false); });
    };
    reload();
    window.addEventListener("focus", reload);
    return () => {
      active = false;
      window.removeEventListener("focus", reload);
    };
  }, []);

  const items = useMemo(() => mergeItems(savedItems), [savedItems]);
  const visibleItems = useMemo(() => {
    const term = query.trim().toLocaleLowerCase();
    return items.filter((item) => {
      const matchesFilter = filter === "全部" || (filter === "自选" ? !isSeed(item.id) : item.category === filter);
      if (!matchesFilter) return false;
      if (!term) return true;
      return [item.title, item.category, item.sourceUrl, item.notes, ...item.tags].some((value) => value.toLocaleLowerCase().includes(term));
    });
  }, [filter, items, query]);
  const detail = items.find((item) => item.id === detailId) ?? null;

  const toggleSelected = (id: string) => {
    setSelectedIds((current) => {
      if (current.includes(id)) return current.filter((item) => item !== id);
      if (current.length >= MAX_REFERENCES) {
        setError("一次最多把 4 张参考图带入对话。");
        return current;
      }
      setError("");
      return [...current, id];
    });
  };

  const saveEntry = async (entry: ImageInspiration) => {
    setBusy(true);
    setError("");
    try {
      setSavedItems(await saveImageInspiration(entry));
      setEditor(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const importFile = async (file?: File) => {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setError("请选择图片文件。");
      return;
    }
    if (file.size > 20 * 1024 * 1024) {
      setError("单张图片不能超过 20 MB。");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const uploaded = await saveImageInspirationAsset(file);
      const title = file.name.replace(/\.[^.]+$/, "").slice(0, 120) || "新收藏";
      const record: ImageInspiration = {
        id: `inspiration-${crypto.randomUUID().replaceAll("-", "")}`,
        title,
        category: "自选",
        sourceUrl: "",
        notes: "",
        tags: [],
        imagePath: uploaded.imagePath,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      setSavedItems(await saveImageInspiration(record));
      setSelectedIds((current) => current.length < MAX_REFERENCES ? [...current, record.id] : current);
      setDetailId(record.id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  };

  const sendSelectedImages = async () => {
    const selected = selectedIds.map((id) => items.find((item) => item.id === id)).filter((item): item is ImageInspiration => Boolean(item));
    if (!selected.length) return;
    setBusy(true);
    setError("");
    try {
      const refs: ChatImageReference[] = [];
      const updated = new Map(savedItems.map((item) => [item.id, item]));
      for (const item of selected) {
        let imagePath = item.imagePath;
        if (imagePath.startsWith("/home/")) {
          const response = await fetch(imagePath);
          if (!response.ok) throw new Error(`读取内置图片失败：${item.title}`);
          imagePath = (await saveImageInspirationAsset(await response.blob())).imagePath;
          const cached = await saveImageInspiration({ ...item, imagePath });
          for (const saved of cached) updated.set(saved.id, saved);
        }
        refs.push({ name: item.title, path: imagePath, url: imageInspirationPreview(imagePath) });
      }
      setSavedItems([...updated.values()]);
      onUseImages(refs, STYLE_REFERENCE_PROMPT);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const removeCustom = async (id: string) => {
    setBusy(true);
    setError("");
    try {
      setSavedItems(await deleteImageInspiration(id));
      setSelectedIds((current) => current.filter((item) => item !== id));
      setDetailId("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="flex min-w-0 flex-1 flex-col overflow-hidden bg-paper/55" aria-label="美图收藏">
      <header className="shrink-0 border-b border-line/80 px-5 py-5 md:px-8 md:py-6">
        <div className="mx-auto flex max-w-[1500px] flex-wrap items-end justify-between gap-5">
          <div>
            <div className="mono flex items-center gap-2 text-[10px] uppercase tracking-[0.18em] text-cinnabar"><Sparkles className="h-3.5 w-3.5" />Visual references · X 收藏</div>
            <h1 className="mt-2 font-serif text-[30px] leading-tight text-ink md:text-[38px]">把喜欢的画面，留成创作方向</h1>
            <p className="mt-2 max-w-2xl text-[13px] leading-relaxed text-ink-2">收好颜色、光线与材质的灵感。选中的图片可以直接带入 Harness 对话。</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={onReturnToChat} className="rounded-full border border-line px-4 py-2 text-[12px] text-ink-2 transition hover:bg-paper-3/70">返回对话</button>
            <button type="button" onClick={() => fileInput.current?.click()} disabled={busy} className="inline-flex items-center gap-2 rounded-full border border-line bg-paper/80 px-4 py-2 text-[12px] text-ink transition hover:border-cinnabar/40 hover:bg-paper disabled:opacity-50"><ImagePlus className="h-4 w-4" />添加图片</button>
            <input ref={fileInput} type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="hidden" onChange={(event) => void importFile(event.currentTarget.files?.[0])} />
          </div>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5 md:px-8 md:py-7">
        <div className="mx-auto max-w-[1500px]">
          <div className="mb-6 flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex flex-wrap gap-2" role="group" aria-label="筛选图片">
              {FILTERS.map((item) => <button key={item} type="button" onClick={() => setFilter(item)} aria-pressed={filter === item} className={`rounded-full border px-3.5 py-1.5 text-[12px] transition ${filter === item ? "border-cinnabar bg-cinnabar text-paper shadow-sm" : "border-line bg-paper/70 text-ink-2 hover:bg-paper-3/65"}`}>{item}</button>)}
            </div>
            <label className="flex h-10 w-full items-center gap-2 rounded-full border border-line bg-paper/80 px-4 text-ink-3 lg:max-w-[320px]">
              <Search className="h-4 w-4 shrink-0" />
              <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索标题、标签或笔记" aria-label="搜索美图" className="min-w-0 flex-1 bg-transparent text-[12px] text-ink outline-none placeholder:text-ink-3/70" />
              {query && <button type="button" aria-label="清除搜索" onClick={() => setQuery("")} className="grid h-6 w-6 place-items-center rounded-full hover:bg-paper-3"><X className="h-3.5 w-3.5" /></button>}
            </label>
          </div>

          {error && <div role="alert" className="mb-5 flex items-center justify-between gap-4 rounded-xl border border-cinnabar/30 bg-cinnabar/5 px-4 py-3 text-[12px] text-cinnabar">{error}<button type="button" onClick={() => setError("")} aria-label="关闭提示"><X className="h-4 w-4" /></button></div>}

          <div className="mb-4 flex items-center justify-between text-[12px] text-ink-3">
            <span>{loading ? "正在读取收藏…" : `${visibleItems.length} 张灵感图`}</span>
            <span>{loading && <LoaderCircle className="inline h-3.5 w-3.5 animate-spin" />} {selectedIds.length} / {MAX_REFERENCES} 张已选</span>
          </div>

          {visibleItems.length ? (
            <div className="columns-2 gap-4 md:columns-3 xl:columns-4 2xl:columns-5">
              {visibleItems.map((item, index) => {
                const selected = selectedIds.includes(item.id);
                return (
                  <article key={item.id} className="group mb-4 break-inside-avoid overflow-hidden rounded-2xl border border-line bg-paper shadow-[0_6px_24px_rgba(50,35,20,0.07)] transition duration-200 hover:-translate-y-0.5 hover:shadow-[0_16px_36px_rgba(50,35,20,0.13)]">
                    <button type="button" onClick={() => setDetailId(item.id)} className="relative block w-full overflow-hidden bg-[#17130f] text-left" aria-label={`查看：${item.title}`}>
                      <img src={imageInspirationPreview(item.imagePath)} alt={item.title} loading={index > 5 ? "lazy" : "eager"} decoding="async" className="h-auto w-full object-contain transition duration-500 group-hover:scale-[1.015]" />
                      <span className="absolute left-3 top-3 rounded-full border border-white/20 bg-black/45 px-2.5 py-1 text-[10px] text-white backdrop-blur">{item.category || "自选"}</span>
                      {selected && <span className="absolute right-3 top-3 grid h-7 w-7 place-items-center rounded-full bg-cinnabar text-white shadow"><Check className="h-4 w-4" /></span>}
                      <span className="absolute inset-x-0 bottom-0 translate-y-2 bg-gradient-to-t from-black/85 via-black/40 to-transparent px-3 pb-3 pt-12 text-[11px] text-white opacity-0 transition group-hover:translate-y-0 group-hover:opacity-100">打开大图与收藏信息 <ArrowUpRight className="ml-1 inline h-3.5 w-3.5" /></span>
                    </button>
                    <div className="p-3.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h2 className="truncate text-[13px] font-semibold text-ink" title={item.title}>{item.title}</h2>
                          <p className="mt-1 truncate text-[10px] text-ink-3">{item.sourceUrl ? "X 来源已记录" : "X 来源待补充"}</p>
                        </div>
                        <button type="button" onClick={() => { setEditor({ ...item }); setDetailId(""); }} aria-label={`编辑 ${item.title}`} title="编辑收藏信息" className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-ink-3 transition hover:bg-paper-3 hover:text-ink"><PencilLine className="h-3.5 w-3.5" /></button>
                      </div>
                      <div className="mt-3 flex flex-wrap gap-1.5">
                        {item.tags.slice(0, 3).map((tag) => <span key={tag} className="rounded-full bg-paper-3/75 px-2 py-0.5 text-[10px] text-ink-2">{tag}</span>)}
                      </div>
                      <button type="button" onClick={() => toggleSelected(item.id)} aria-pressed={selected} className={`mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-full border px-3 py-1.5 text-[11px] transition ${selected ? "border-cinnabar/30 bg-cinnabar/8 text-cinnabar" : "border-line text-ink-2 hover:border-cinnabar/35 hover:text-cinnabar"}`}>
                        {selected ? <Check className="h-3.5 w-3.5" /> : <Sparkles className="h-3.5 w-3.5" />}{selected ? "已选为参考" : "选为参考"}
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          ) : (
            <div className="grid min-h-64 place-items-center rounded-2xl border border-dashed border-line bg-paper/45 px-5 text-center">
              <div><span className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-paper-3/70 text-cinnabar"><ImagePlus className="h-5 w-5" /></span><p className="mt-3 text-[14px] font-medium text-ink">没有找到这组灵感</p><p className="mt-1 text-[12px] text-ink-3">换个筛选条件，或把新图片收进来。</p></div>
            </div>
          )}

          <footer className="mt-8 flex flex-wrap items-center justify-between gap-4 border-t border-line/80 py-5 text-[11px] leading-relaxed text-ink-3">
            <p className="max-w-2xl">附图会作为视觉参考进入对话。不同模型对参考图的支持程度不同；这不代表会复刻原图人物或构图。</p>
            <button type="button" onClick={onReturnToChat} className="text-cinnabar hover:underline">回到创作对话 <ArrowUpRight className="ml-1 inline h-3.5 w-3.5" /></button>
          </footer>
        </div>
      </div>

      {selectedIds.length > 0 && (
        <div className="shrink-0 border-t border-line/70 bg-paper/95 px-5 py-3 backdrop-blur md:px-8">
          <div className="mx-auto flex max-w-[1500px] flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-2 text-[12px] text-ink-2"><Sparkles className="h-4 w-4 shrink-0 text-cinnabar" /><span className="truncate">已选 {selectedIds.length} 张视觉参考</span><button type="button" onClick={() => setSelectedIds([])} className="ml-1 text-ink-3 underline decoration-line underline-offset-2">清空</button></div>
            <button type="button" onClick={() => void sendSelectedImages()} disabled={busy} className="inline-flex items-center gap-2 rounded-full bg-indigo-ink px-5 py-2.5 text-[12px] font-medium text-white shadow-sm transition hover:bg-indigo-ink/90 disabled:opacity-50">{busy ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}带入 Harness 对话</button>
          </div>
        </div>
      )}

      <Dialog open={Boolean(detail)} onOpenChange={(open) => { if (!open) setDetailId(""); }}>
        <DialogContent showCloseButton={false} className="max-h-[92vh] w-[92vw] max-w-5xl sm:max-w-5xl overflow-y-auto border-line bg-paper p-0">
          {detail && <>
            <DialogHeader className="sr-only"><DialogTitle>{detail.title}</DialogTitle><DialogDescription>灵感图详情和来源信息</DialogDescription></DialogHeader>
            <div className="grid md:grid-cols-[minmax(0,1fr)_320px]">
              <div className="grid min-h-[45vh] place-items-center bg-[#17130f] p-3 md:min-h-[72vh] md:p-5"><img src={imageInspirationPreview(detail.imagePath)} alt={detail.title} className="max-h-[76vh] max-w-full object-contain" /></div>
              <div className="flex flex-col p-5 md:p-6">
                <div className="flex items-start justify-between gap-3"><div><p className="mono text-[9px] uppercase tracking-[0.17em] text-cinnabar">Visual note · {detail.category || "自选"}</p><h2 className="mt-2 font-serif text-[24px] leading-tight text-ink">{detail.title}</h2></div><DialogClose className="grid h-8 w-8 place-items-center rounded-full text-ink-3 hover:bg-paper-3" aria-label="关闭"><X className="h-4 w-4" /></DialogClose></div>
                <p className="mt-5 text-[12px] leading-relaxed text-ink-2">{detail.notes || "还没有审美笔记。记录颜色、质感或光线，之后带入创作会更容易说明方向。"}</p>
                <div className="mt-4 flex flex-wrap gap-1.5">{detail.tags.map((tag) => <span key={tag} className="rounded-full border border-line bg-paper-3/50 px-2.5 py-1 text-[10px] text-ink-2">{tag}</span>)}</div>
                <div className="mt-6 border-t border-line pt-4">
                  <div className="flex items-center gap-2 text-[10px] uppercase tracking-wider text-ink-3"><Link2 className="h-3.5 w-3.5" />X 来源</div>
                  {detail.sourceUrl ? <a href={detail.sourceUrl} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex max-w-full items-center gap-1 truncate text-[12px] text-cinnabar hover:underline">{detail.sourceUrl}<ArrowUpRight className="h-3.5 w-3.5 shrink-0" /></a> : <p className="mt-2 text-[12px] text-ink-3">尚未记录来源链接</p>}
                </div>
                <div className="mt-auto flex flex-wrap gap-2 pt-8">
                  <button type="button" onClick={() => { setEditor({ ...detail }); setDetailId(""); }} className="inline-flex items-center gap-1.5 rounded-full border border-line px-3.5 py-2 text-[11px] text-ink-2 hover:bg-paper-3/65"><PencilLine className="h-3.5 w-3.5" />编辑信息</button>
                  {!isSeed(detail.id) && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setBusy(true);
                        setError("");
                        void reverseImageInspirationPrompt(detail.id)
                          .then((next) => setSavedItems(next))
                          .catch((cause) => setError(cause instanceof Error ? cause.message : String(cause)))
                          .finally(() => setBusy(false));
                      }}
                      className="inline-flex items-center gap-1.5 rounded-full border border-cinnabar/40 bg-cinnabar/8 px-3.5 py-2 text-[11px] text-cinnabar hover:bg-cinnabar/15 disabled:opacity-50"
                    >
                      {busy ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                      AI 反推提示词
                    </button>
                  )}
                  <button type="button" onClick={() => { toggleSelected(detail.id); setDetailId(""); }} className="inline-flex items-center gap-1.5 rounded-full bg-indigo-ink px-3.5 py-2 text-[11px] text-white hover:bg-indigo-ink/90"><Sparkles className="h-3.5 w-3.5" />选为参考</button>
                  {!isSeed(detail.id) && <button type="button" onClick={() => void removeCustom(detail.id)} disabled={busy} className="ml-auto grid h-9 w-9 place-items-center rounded-full text-ink-3 hover:bg-cinnabar/10 hover:text-cinnabar" title="从收藏移除" aria-label="从收藏移除"><Trash2 className="h-4 w-4" /></button>}
                </div>
              </div>
            </div>
          </>}
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(editor)} onOpenChange={(open) => { if (!open) setEditor(null); }}>
        <DialogContent className="max-h-[90vh] w-[92vw] max-w-xl sm:max-w-xl overflow-y-auto border-line bg-paper">
          {editor && <>
            <DialogHeader><DialogTitle className="font-serif text-[23px] text-ink">整理这张灵感</DialogTitle><DialogDescription className="text-[12px] text-ink-3">把来源和审美线索留在图片旁边。</DialogDescription></DialogHeader>
            <div className="space-y-4 py-2">
              <label className="block text-[11px] text-ink-2">标题<input value={editor.title} onChange={(event) => setEditor({ ...editor, title: event.target.value })} maxLength={120} className="mt-1.5 h-10 w-full rounded-lg border border-line bg-paper/80 px-3 text-[13px] text-ink outline-none focus:border-cinnabar/60" /></label>
              <label className="block text-[11px] text-ink-2">X 原帖链接<input type="url" value={editor.sourceUrl} onChange={(event) => setEditor({ ...editor, sourceUrl: event.target.value })} placeholder="https://x.com/..." className="mt-1.5 h-10 w-full rounded-lg border border-line bg-paper/80 px-3 text-[13px] text-ink outline-none focus:border-cinnabar/60" /><span className="mt-1 block text-[10px] text-ink-3">本次附件没有附带原帖地址，可以之后再补。</span></label>
              <label className="block text-[11px] text-ink-2">视觉分类<input value={editor.category} onChange={(event) => setEditor({ ...editor, category: event.target.value })} maxLength={40} placeholder="例如：暗色、冰蓝、柔光" className="mt-1.5 h-10 w-full rounded-lg border border-line bg-paper/80 px-3 text-[13px] text-ink outline-none focus:border-cinnabar/60" /></label>
              <label className="block text-[11px] text-ink-2">标签<input value={editor.tags.join(", ")} onChange={(event) => setEditor({ ...editor, tags: event.target.value.split(",").map((tag) => tag.trim()).filter(Boolean).slice(0, 20) })} placeholder="暗色幻想, 金属饰件, 红色辉光" className="mt-1.5 h-10 w-full rounded-lg border border-line bg-paper/80 px-3 text-[13px] text-ink outline-none focus:border-cinnabar/60" /></label>
              <label className="block text-[11px] text-ink-2">审美笔记<textarea value={editor.notes} onChange={(event) => setEditor({ ...editor, notes: event.target.value })} maxLength={4000} rows={4} placeholder="记录想保留的色彩、材质、光线或氛围…" className="mt-1.5 w-full resize-y rounded-lg border border-line bg-paper/80 px-3 py-2.5 text-[13px] leading-relaxed text-ink outline-none focus:border-cinnabar/60" /></label>
            </div>
            <div className="flex justify-end gap-2"><DialogClose className="rounded-full border border-line px-4 py-2 text-[12px] text-ink-2 hover:bg-paper-3/60">取消</DialogClose><button type="button" onClick={() => void saveEntry(editor)} disabled={busy || !editor.title.trim()} className="inline-flex items-center gap-1.5 rounded-full bg-indigo-ink px-4 py-2 text-[12px] text-white hover:bg-indigo-ink/90 disabled:opacity-50">{busy ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}保存信息</button></div>
          </>}
        </DialogContent>
      </Dialog>
    </section>
  );
}
