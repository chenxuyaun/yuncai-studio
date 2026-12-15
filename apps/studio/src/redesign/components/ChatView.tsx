import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Icon } from "./Icon";
import { INSPIRATIONS, SUGGESTIONS } from "../data";
import type { Msg, Params, Project, Version } from "../types";
import { DialogueMarkdown } from "../../saios/pages/dialogue/DialogueMarkdown";
import { inspectImageFile } from "../../lib/asset-upload";
import { saiosAssetUrl, saiosRpc } from "../../saios/saios-api";
import type { ChatImageReference } from "../dialogue-image-input";
import { VideoActionCard } from "./VideoActionCard";
import type {
  ChatVideoOptions,
  DialogueVideoEngine,
  VideoActionCardState,
} from "../dialogue-video-input";

interface Props {
  project: Project;
  locks: string[];
  params: Params;
  busy: boolean;
  inspectorOpen: boolean;
  onToggleInspector: () => void;
  onOpenPalette: () => void;
  onOpenDrawer: () => void;
  onOpenInspirations?: () => void;
  prefill?: { id: string; text: string } | null;
  onPrefillApplied?: (id: string) => void;
  referencePrefill?: { id: string; path: string; label: string; messageId?: string; mediaId?: string } | null;
  onReferencePrefillApplied?: (id: string) => void;
  referenceSetPrefill?: { id: string; refs: ChatImageReference[] } | null;
  onReferenceSetPrefillApplied?: (id: string) => void;
  clearReferences?: { id: string } | null;
  pendingImageJobsBanner?: ReactNode;
  videoActionCard?: VideoActionCardState | null;
  onVideoCandidateSelected?: (reference: ChatImageReference) => void | boolean | Promise<void | boolean>;
  onOpenVideoSettings?: () => void;
  onOpenVideoApproval?: () => void;
  onReconcileVideo?: () => void;
  onDismissVideoCard?: () => void;
  onSend: (text: string, refs: ChatImageReference[], options?: ChatVideoOptions) => void | boolean | Promise<void | boolean>;
  onToggleSave: (vid: string) => void;
  onToggleCanon: () => void;
  onSetActive: (vid: string) => void;
  onStop?: () => void;
  error?: string;
  liveMode?: boolean;
  allowAttachments?: boolean;
  persistAttachments?: boolean;
  renderMessageExtras?: (msg: NonNullable<Msg["sourceMessage"]>) => ReactNode;
}

export function ChatView({ project, locks, params, busy, inspectorOpen, onToggleInspector, onOpenPalette, onOpenDrawer, onOpenInspirations, prefill, onPrefillApplied, referencePrefill, onReferencePrefillApplied, referenceSetPrefill, onReferenceSetPrefillApplied, clearReferences, pendingImageJobsBanner, videoActionCard, onVideoCandidateSelected, onOpenVideoSettings, onOpenVideoApproval, onReconcileVideo, onDismissVideoCard, onSend, onToggleSave, onToggleCanon, onSetActive, onStop, error = "", liveMode = false, allowAttachments = true, persistAttachments = false, renderMessageExtras }: Props) {
  const [text, setText] = useState("");
  const [refs, setRefs] = useState<ChatImageReference[]>([]);
  const [videoEngine, setVideoEngine] = useState<DialogueVideoEngine>("auto");
  const [uploadingRefs, setUploadingRefs] = useState(false);
  const [attachmentError, setAttachmentError] = useState("");
  const scroller = useRef<HTMLDivElement>(null);
  const ta = useRef<HTMLTextAreaElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const uploadLock = useRef(false);
  const refsRef = useRef(refs);
  const previousProjectId = useRef(project.id);

  useEffect(() => { refsRef.current = refs; }, [refs]);

  useEffect(() => {
    if (previousProjectId.current === project.id) return;
    previousProjectId.current = project.id;
    // Keep the first message draft when sending creates a real backend thread.
    if (busy) return;
    refsRef.current.forEach((ref) => {
      if (!ref.path && ref.url.startsWith("blob:")) URL.revokeObjectURL(ref.url);
    });
    setText("");
    setRefs([]);
    setAttachmentError("");
  }, [busy, project.id]);

  const versions = project.msgs.flatMap((m) => (m.version ? [m.version] : []));
  const activeV = versions.find((v) => v.id === project.activeVersion) ?? versions[versions.length - 1];
  const running = project.msgs.find((m) => m.status === "running");

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" });
  }, [project.msgs.length, running?.stepIdx, running?.text, project.id]);

  useEffect(() => {
    if (!prefill) return;
    // An inspiration selection is an external event that intentionally hydrates this local draft.
    // oxlint-disable-next-line react(set-state-in-effect)
    setText(prefill.text);
    window.requestAnimationFrame(() => {
      ta.current?.focus();
      const end = ta.current?.value.length ?? 0;
      ta.current?.setSelectionRange(end, end);
      onPrefillApplied?.(prefill.id);
    });
  }, [prefill, onPrefillApplied]);

  useEffect(() => {
    if (!referencePrefill) return;
    // The selected result becomes a durable reference for the next turn.
    // oxlint-disable-next-line react(set-state-in-effect)
    setRefs((current) => {
      current.forEach((ref) => {
        if (!ref.path && ref.url.startsWith("blob:")) URL.revokeObjectURL(ref.url);
      });
      return [{
        name: referencePrefill.label,
        path: referencePrefill.path,
        url: saiosAssetUrl(referencePrefill.path),
        messageId: referencePrefill.messageId,
        mediaId: referencePrefill.mediaId,
      }];
    });
    setAttachmentError("");
    window.requestAnimationFrame(() => {
      ta.current?.focus();
      onReferencePrefillApplied?.(referencePrefill.id);
    });
  }, [referencePrefill, onReferencePrefillApplied]);

  useEffect(() => {
    if (!referenceSetPrefill) return;
    // A route return can restore more than one already-persisted reference.
    // oxlint-disable-next-line react(set-state-in-effect)
    setRefs((current) => {
      current.forEach((ref) => {
        if (!ref.path && ref.url.startsWith("blob:")) URL.revokeObjectURL(ref.url);
      });
      return referenceSetPrefill.refs.slice(0, 4).map((ref) => ({
        ...ref,
        url: ref.path ? saiosAssetUrl(ref.path) : ref.url,
      }));
    });
    setAttachmentError("");
    window.requestAnimationFrame(() => onReferenceSetPrefillApplied?.(referenceSetPrefill.id));
  }, [referenceSetPrefill, onReferenceSetPrefillApplied]);

  useEffect(() => {
    if (!clearReferences) return;
    // A selected video target is not an image attachment; discard any stale image refs.
    // oxlint-disable-next-line react(set-state-in-effect)
    setRefs((current) => {
      current.forEach((ref) => {
        if (!ref.path && ref.url.startsWith("blob:")) URL.revokeObjectURL(ref.url);
      });
      return [];
    });
    setAttachmentError("");
  }, [clearReferences]);

  useEffect(() => () => {
    refsRef.current.forEach((ref) => {
      if (!ref.path && ref.url.startsWith("blob:")) URL.revokeObjectURL(ref.url);
    });
  }, []);

  const submit = async (t = text, refsToSend = refs, options?: ChatVideoOptions) => {
    const v = t.trim();
    if ((!v && refsToSend.length === 0) || busy || uploadingRefs) return;
    const mergedOptions: ChatVideoOptions | undefined =
      options || videoEngine !== "auto"
        ? {
            ...(videoEngine !== "auto" ? { videoEngine } : {}),
            ...options,
          }
        : undefined;
    const accepted = await onSend(v, refsToSend, mergedOptions);
    if (accepted === false) return;
    setText("");
    refsRef.current.forEach((ref) => {
      if (!ref.path && ref.url.startsWith("blob:")) URL.revokeObjectURL(ref.url);
    });
    setRefs([]);
    setVideoEngine("auto");
    setAttachmentError("");
  };

  const onFiles = async (files: FileList | null) => {
    if (!files || uploadLock.current) return;
    const picked = Array.from(files);
    if (!picked.length) return;
    const remaining = Math.max(0, 4 - refsRef.current.length);
    if (!remaining) {
      setAttachmentError("一次最多引用 4 张图片，请先移除一张。");
      if (file.current) file.current.value = "";
      return;
    }
    uploadLock.current = true;
    setUploadingRefs(true);
    setAttachmentError("");
    try {
      if (!persistAttachments) {
        const next = picked.slice(0, remaining).map((f) => ({ name: f.name, url: URL.createObjectURL(f) }));
        setRefs((current) => [...current, ...next].slice(0, 4));
        return;
      }
      for (const image of picked.slice(0, remaining)) {
        const inspected = await inspectImageFile(image);
        if (!inspected.ok) throw new Error(inspected.error);
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ""));
          reader.onerror = () => reject(new Error(`读取图片失败：${image.name}`));
          reader.readAsDataURL(image);
        });
        const path = await saiosRpc<string>("upload_image_base64", { dataBase64: dataUrl, prefix: "chat-ref" });
        setRefs((current) => current.some((ref) => ref.path === path)
          ? current
          : [...current, { name: image.name, path, url: saiosAssetUrl(path) }].slice(0, 4));
      }
      ta.current?.focus();
    } catch (cause) {
      setAttachmentError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      uploadLock.current = false;
      setUploadingRefs(false);
      if (file.current) file.current.value = "";
    }
  };

  const removeRef = (target: ChatImageReference) => {
    if (!target.path && target.url.startsWith("blob:")) URL.revokeObjectURL(target.url);
    setRefs((current) => current.filter((ref) => ref !== target));
    setAttachmentError("");
  };

  const empty = project.msgs.length === 0;

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col">
      {/* header */}
      <header className="flex items-end gap-3 px-6 pt-5 md:px-10">
        <button onClick={onOpenDrawer} className="mb-2 grid h-9 w-9 place-items-center rounded-full text-ink-2 hover:bg-paper-3 md:hidden">
          <Icon name="menu" />
        </button>
        <div className="flex min-w-0 flex-1 items-end gap-4 border-b border-line pb-3">
          <h1 className="truncate text-[28px] font-semibold leading-none tracking-wide md:text-[34px]">{project.title}</h1>
          <span className="mb-1 hidden h-5 w-px bg-ink-3/40 sm:block" />
          <span className="mb-0.5 hidden truncate text-[14px] text-ink-2 sm:block">
            {project.contextLabel ?? (project.canon ? `${project.canon.name} · ${project.canonOn ? "已沿用" : "未沿用"}` : "未建立设定集")}
          </span>
          <div className="mb-0.5 ml-auto flex items-center gap-2">
            <span className="mono hidden items-center gap-1.5 rounded-full border border-line bg-paper/60 px-2.5 py-1 text-[10px] text-ink-2 lg:flex">
              <span className={`h-1.5 w-1.5 rounded-full ${busy ? "bg-cinnabar" : "bg-jade"}`} />
              {busy ? (liveMode ? "生成中" : "RENDERING") : "READY"}
            </span>
            {!liveMode && <button
              onClick={onOpenPalette}
              className="mono hidden items-center gap-1.5 rounded-full border border-line bg-paper/60 px-3 py-1.5 text-[11px] text-ink-2 transition hover:border-ink-3 sm:flex"
            >
              <Icon name="cmd" className="h-3.5 w-3.5" />K
            </button>}
            <button
              onClick={onToggleInspector}
              title="控制台"
              className={`grid h-9 w-9 place-items-center rounded-full border transition ${inspectorOpen ? "border-indigo-ink/30 bg-indigo-ink/10 text-indigo-ink" : "border-line text-ink-2 hover:bg-paper-3"}`}
            >
              <Icon name="panel" />
            </button>
          </div>
        </div>
      </header>

      {/* messages */}
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto px-6 pb-6 md:px-10">
        <div className="mx-auto max-w-[1180px] space-y-7 pt-7">
          {empty && liveMode && (
            <div className="rise py-10">
              <div className="mono text-[11px] uppercase tracking-[0.18em] text-cinnabar">云章 · 创作对话</div>
              <h2 className="mt-2 font-serif text-[34px] font-medium tracking-wide">把脑海里的想法，慢慢变成作品。</h2>
              <p className="mt-2 max-w-2xl text-[15px] leading-relaxed text-ink-2">直接提问或描述你想写、想画、想修改的内容。上传图片后也可以询问画面内容，再决定继续创作或修改。</p>
              <button type="button" onClick={onOpenInspirations} className="mt-7 inline-flex items-center gap-2 rounded-full border border-line bg-paper/60 px-4 py-2.5 text-[13px] text-ink-2 transition hover:border-cinnabar/40 hover:bg-paper-3/40 hover:text-ink">
                <Icon name="sparkle" className="h-4 w-4" />浏览真实提示词库
              </button>
            </div>
          )}
          {empty && !liveMode && (
            <div className="rise py-10">
              <div className="mono text-[11px] uppercase text-ink-3">New Canvas · 新画布</div>
              <h2 className="mt-2 text-[34px] font-semibold tracking-wide">今天想让云章画些什么?</h2>
              <p className="mt-2 max-w-xl text-[15px] leading-relaxed text-ink-2">用一句话描述画面。之后每一次修改,云章都会记住设定、锁定你不想动的部分,并给出可回溯的版本。</p>
              <div className="mt-7 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                {INSPIRATIONS.slice(0, 3).map((i) => (
                  <button
                    key={i.id}
                    onClick={() => submit(i.prompt)}
                    className="group overflow-hidden rounded-2xl border border-line bg-paper/60 text-left transition hover:-translate-y-0.5 hover:shadow-lg"
                  >
                    <img src={i.src} alt="" className="h-32 w-full object-cover transition duration-500 group-hover:scale-105" />
                    <div className="p-3.5">
                      <div className="text-[15px]">{i.title}</div>
                      <div className="mt-1 line-clamp-2 text-[13px] leading-relaxed text-ink-2">{i.prompt}</div>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {project.msgs.map((m, i) => {
            const prevVersion = versions[versions.findIndex((v) => v.id === m.version?.id) - 1];
            return (
              <MessageRow
                key={m.id}
                msg={m}
                prev={prevVersion}
                active={m.version?.id === activeV?.id}
                delay={Math.min(i * 40, 200)}
                onSave={onToggleSave}
                onContinue={(v) => {
                  onSetActive(v.id);
                  ta.current?.focus();
                }}
                onSelect={(v) => onSetActive(v.id)}
                liveMode={liveMode}
                renderMessageExtras={renderMessageExtras}
              />
            );
          })}
        </div>
      </div>

      {/* composer */}
      <div className="px-6 pb-5 md:px-10">
        <div className="mx-auto max-w-[1180px]">
          {!liveMode && !busy && !empty && (
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <span className="mono mr-1 flex items-center gap-1 text-[10px] uppercase text-ink-3">
                <Icon name="sparkle" className="h-3.5 w-3.5" />
                云章建议
              </span>
              {SUGGESTIONS.map((s) => (
                <button
                  key={s}
                  onClick={() => {
                    setText(s);
                    ta.current?.focus();
                  }}
                  className="rounded-full border border-line bg-paper/60 px-3 py-1 text-[13px] text-ink-2 transition hover:border-indigo-ink/40 hover:bg-indigo-ink/5 hover:text-indigo-ink"
                >
                  {s}
                </button>
              ))}
            </div>
          )}

          {pendingImageJobsBanner && <div className="mb-3">{pendingImageJobsBanner}</div>}

          {videoActionCard && <div className="mb-3"><VideoActionCard
            card={videoActionCard}
            onChooseCandidate={(content, reference) => {
              void (async () => {
                const selected = await onVideoCandidateSelected?.(reference);
                if (selected === false) return;
                await submit(content, [reference], { forceVideo: true });
              })();
            }}
            onChooseDuration={(content, cardRefs, durationSecs) => { void submit(content, cardRefs, { forceVideo: true, durationSecs }); }}
            onChooseRatio={(content, cardRefs, ratio) => { void submit(content, cardRefs, { forceVideo: true, ratio }); }}
            onChooseEngine={(content, cardRefs, eng) => { void submit(content, cardRefs, { forceVideo: true, videoEngine: eng }); }}
            onOpenSettings={() => onOpenVideoSettings?.()}
            onOpenApproval={() => onOpenVideoApproval?.()}
            onReconcile={() => onReconcileVideo?.()}
            onDismiss={() => onDismissVideoCard?.()}
          /></div>}

          {(error || attachmentError) && <div role="alert" className="mb-3 rounded-xl border border-cinnabar/30 bg-cinnabar/5 px-4 py-2.5 text-[13px] text-cinnabar">{attachmentError || error}</div>}

          <div
            className={`aurora-border glass shadow-[0_8px_30px_-12px_rgba(80,50,20,0.25)] ${busy ? "is-busy" : ""}`}
            onDragOver={(event) => { if (allowAttachments) event.preventDefault(); }}
            onDrop={(event) => {
              if (!allowAttachments || !event.dataTransfer.files.length) return;
              event.preventDefault();
              void onFiles(event.dataTransfer.files);
            }}
          >
            <div className="relative rounded-2xl border border-line/80 px-5 pt-4 pb-3">
              <textarea
                ref={ta}
                value={text}
                rows={2}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    submit();
                  }
                }}
                placeholder={busy ? "云章正在推理…" : "告诉云章下一步怎么改…"}
                className="block w-full resize-none bg-transparent text-[17px] leading-relaxed outline-none placeholder:text-ink-3"
              />

              <div className="mt-2 flex flex-wrap items-center gap-2">
                <input ref={file} type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml" multiple hidden onChange={(e) => void onFiles(e.target.files)} />
                <button onClick={() => allowAttachments && file.current?.click()} disabled={!allowAttachments || uploadingRefs || busy} aria-label="添加参考图" title={allowAttachments ? "添加参考图（最多 4 张，单张不超过 20 MB）" : "当前不可添加参考图"} className="grid h-9 w-9 place-items-center rounded-full text-ink-2 transition hover:bg-paper-3 disabled:cursor-not-allowed disabled:opacity-40">
                  <Icon name="clip" className="h-5 w-5" />
                </button>
                {uploadingRefs && <span role="status" className="text-[12px] text-ink-2">正在安全保存图片…</span>}
                <span className="h-5 w-px bg-line" />

                {project.canon && (
                  <button
                    onClick={onToggleCanon}
                    className={`group flex items-center gap-2 rounded-lg border py-1 pr-2 pl-1 text-[14px] transition ${project.canonOn ? "border-line bg-paper-3/60" : "border-dashed border-ink-3/50 text-ink-3"}`}
                  >
                    <span className="grid h-8 w-8 place-items-center overflow-hidden rounded-md bg-paper-3">
                      <img src={project.cover} alt="" className="h-full w-full object-cover" style={{ filter: project.coverFilter }} />
                    </span>
                    <span className="max-w-[180px] truncate">{project.canonOn ? "沿用:" : "+ 沿用:"} {project.canon.name}</span>
                    {project.canonOn && <Icon name="x" className="h-3.5 w-3.5 text-ink-3 group-hover:text-cinnabar" />}
                  </button>
                )}

                {activeV && (
                  <span className="mono flex items-center gap-1.5 rounded-lg border border-indigo-ink/25 bg-indigo-ink/5 px-2.5 py-2 text-[11px] text-indigo-ink">
                    <Icon name="history" className="h-3.5 w-3.5" />基于 V{String(activeV.no).padStart(2, "0")}
                  </span>
                )}

                {locks.length > 0 && (
                  <span className="mono flex items-center gap-1.5 rounded-lg border border-line px-2.5 py-2 text-[11px] text-ink-2">
                    <Icon name="lock" className="h-3.5 w-3.5" />
                    {locks.length} 项锁定
                  </span>
                )}

                {refs.map((r) => (
                  <span key={r.path ?? r.url} className="flex items-center gap-2 rounded-lg border border-line bg-paper-3/60 py-1 pr-2 pl-1 text-[13px]">
                    <img src={r.url} alt="" className="h-8 w-8 rounded-md object-cover" />
                    <span className="max-w-[110px] truncate">{r.name}</span>
                    <button type="button" aria-label={`移除参考图 ${r.name}`} onClick={() => removeRef(r)}>
                      <Icon name="x" className="h-3.5 w-3.5 text-ink-3 hover:text-cinnabar" />
                    </button>
                  </span>
                ))}

                {liveMode && refs.length > 0 && (
                  <select
                    aria-label="图生视频引擎"
                    value={videoEngine}
                    onChange={(e) => setVideoEngine(e.target.value as DialogueVideoEngine)}
                    title="仅当本轮要求生成视频时生效：可直连 SCNet Wan2.2 / Cosmos3 或默认视频服务"
                    className="rounded-lg border border-line bg-paper/80 px-2.5 py-1.5 text-[12px] text-ink-2 outline-none transition hover:border-indigo-ink/40"
                  >
                    <option value="auto">视频引擎：自动</option>
                    <option value="scnet_wan22">SCNet Wan2.2</option>
                    <option value="scnet_cosmos3">SCNet Cosmos3（试验）</option>
                    <option value="scnet_svd">SCNet SVD-XT</option>
                    <option value="muse">Muse / OpenAI 视频</option>
                  </select>
                )}

                {!liveMode && <span className="mono ml-auto hidden text-[10px] text-ink-3 md:block">变化 {params.variation} · 一致性 {params.consistency}</span>}
                <button
                  onClick={() => busy ? onStop?.() : void submit()}
                  disabled={busy ? !onStop : (!text.trim() && refs.length === 0) || uploadingRefs}
                  title={busy ? "停止生成" : "发送"}
                  className="grid h-10 w-10 place-items-center rounded-full text-indigo-ink transition hover:bg-indigo-ink/10 disabled:text-ink-3/50 disabled:hover:bg-transparent"
                >
                  <Icon name={busy ? "stop" : "send"} className="h-6 w-6" stroke={1.9} />
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function MessageRow({
  msg,
  prev,
  active,
  delay,
  onSave,
  onContinue,
  onSelect,
  liveMode = false,
  renderMessageExtras,
}: {
  msg: Msg;
  prev?: Version;
  active: boolean;
  delay: number;
  onSave: (id: string) => void;
  onContinue: (v: Version) => void;
  onSelect: (v: Version) => void;
  liveMode?: boolean;
  renderMessageExtras?: (msg: NonNullable<Msg["sourceMessage"]>) => ReactNode;
}) {
  if (msg.role === "user") {
    const attachedImages = liveMode ? (msg.sourceMessage?.attachedImages ?? []) : [];
    return (
      <div className="rise flex justify-end" style={{ animationDelay: `${delay}ms` }}>
        <div className="max-w-[78%]">
          {attachedImages.length > 0 && (
            <div className="mb-2 flex flex-wrap justify-end gap-2" aria-label="本轮参考图片">
              {attachedImages.map((path, index) => (
                <img key={`${path}-${index}`} src={saiosAssetUrl(path)} alt={`本轮参考图 ${index + 1}`} className="max-h-44 max-w-52 rounded-xl border border-line object-cover shadow-sm" />
              ))}
            </div>
          )}
          {msg.text && <div className="rounded-2xl rounded-br-sm bg-paper-3/80 px-6 py-3.5 text-[17px] leading-relaxed shadow-[inset_0_0_0_1px_rgba(120,90,50,0.08)]">
            {msg.text}
          </div>}
        </div>
      </div>
    );
  }

  const running = msg.status === "running";
  return (
    <div className="rise" style={{ animationDelay: `${delay}ms` }}>
      <div className="flex items-start gap-3">
        <span className="mt-1.5 h-5 w-[3px] shrink-0 rounded-full bg-cinnabar" />
        <div className="min-w-0 flex-1">
          {liveMode && msg.botLabel && <div className="mono mb-1 text-[10px] uppercase text-ink-3">由 {msg.botLabel} 回复</div>}
          {liveMode ? (
            msg.text ? <DialogueMarkdown content={msg.text} isStreaming={running} variant="paper" /> : running ? <div className="text-[17px] text-ink-2">云章正在思考…</div> : null
          ) : running ? (
            <div className="text-[17px] text-ink-2">
              云章正在思考
              {[0, 1, 2].map((d) => (
                <span key={d} style={{ animation: "dots 1.2s infinite", animationDelay: `${d * 0.2}s` }}>
                  .
                </span>
              ))}
            </div>
          ) : (
            <div className="text-[18px] leading-relaxed">{msg.text}</div>
          )}
          {liveMode && msg.sourceMessage && renderMessageExtras?.(msg.sourceMessage)}
          {msg.steps && <Trace msg={msg} />}
        </div>
      </div>

      {running && !liveMode && <GeneratingCard />}
      {msg.version && <VersionCard v={msg.version} prev={prev} active={active} onSave={onSave} onContinue={onContinue} onSelect={onSelect} />}
    </div>
  );
}

function Trace({ msg }: { msg: Msg }) {
  const running = msg.status === "running";
  const [open, setOpen] = useState(false);
  const show = running || open;
  const steps = msg.steps ?? [];
  const idx = running ? msg.stepIdx ?? 0 : steps.length;
  return (
    <div className="mt-2.5">
      <button onClick={() => setOpen(!open)} disabled={running} className="mono flex items-center gap-2 text-[11px] text-ink-3 transition hover:text-ink-2">
        <Icon name="cpu" className="h-3.5 w-3.5" />
        推理轨迹 · {steps.length} 步{msg.elapsed ? ` · ${msg.elapsed}` : ""}
        {!running && <Icon name="down" className={`h-3 w-3 transition ${open ? "rotate-180" : ""}`} />}
      </button>
      {show && (
        <ol className="mt-2.5 space-y-1.5 border-l border-line pl-4">
          {steps.map((s, i) => {
            const done = i < idx;
            const cur = running && i === idx;
            return (
              <li key={i} className={`flex items-center gap-2 text-[13px] transition ${done ? "text-ink-2" : cur ? "text-ink" : "text-ink-3/60"}`}>
                <span className={`grid h-4 w-4 shrink-0 place-items-center rounded-full border ${done ? "border-jade bg-jade text-paper" : cur ? "border-cinnabar" : "border-line"}`}>
                  {done ? <Icon name="check" className="h-3 w-3" stroke={2.4} /> : cur ? <span className="orb h-1.5 w-1.5 rounded-full bg-cinnabar" /> : null}
                </span>
                <span className="mono text-[12px]">{s}</span>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

function GeneratingCard() {
  return (
    <div className="relative mt-4 ml-0 overflow-hidden rounded-xl border border-line md:ml-5">
      <div className="shimmer aspect-[21/9] w-full" />
      <div className="scanline absolute inset-x-0 top-0 h-[2px] bg-gradient-to-r from-transparent via-indigo-ink to-transparent shadow-[0_0_14px_rgba(39,74,157,0.8)]" />
      <div className="mono absolute bottom-3 left-4 text-[11px] text-ink-2">RENDERING · 多路采样中</div>
    </div>
  );
}

export function VersionCard({
  v,
  prev,
  active,
  onSave,
  onContinue,
  onSelect,
}: {
  v: Version;
  prev?: Version;
  active: boolean;
  onSave: (id: string) => void;
  onContinue: (v: Version) => void;
  onSelect: (v: Version) => void;
}) {
  const [compare, setCompare] = useState(false);
  const [pos, setPos] = useState(50);
  return (
    <div className="mt-4 md:ml-5">
      <div
        onClick={() => onSelect(v)}
        className={`group relative overflow-hidden rounded-xl border bg-paper-3 transition ${active ? "border-cinnabar/40 shadow-[0_12px_40px_-18px_rgba(60,30,10,0.55)]" : "border-line"}`}
      >
        <div className="relative aspect-[21/9] w-full">
          {compare && prev ? (
            <>
              <img src={prev.src} alt="" className="absolute inset-0 h-full w-full object-cover" style={{ filter: prev.filter }} />
              <img
                src={v.src}
                alt=""
                className="absolute inset-0 h-full w-full object-cover"
                style={{ filter: v.filter, clipPath: `inset(0 0 0 ${pos}%)` }}
              />
              <div className="absolute inset-y-0 w-px bg-paper shadow-[0_0_10px_rgba(0,0,0,0.5)]" style={{ left: `${pos}%` }}>
                <span className="absolute top-1/2 left-1/2 grid h-8 w-8 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-paper text-ink shadow-lg">
                  <Icon name="split" className="h-4 w-4" />
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                value={pos}
                onChange={(e) => setPos(Number(e.target.value))}
                onClick={(e) => e.stopPropagation()}
                className="absolute inset-0 h-full w-full cursor-ew-resize opacity-0"
              />
              <span className="mono absolute top-3 left-3 rounded bg-ink/60 px-2 py-0.5 text-[10px] text-paper">V{String(prev.no).padStart(2, "0")} · 上一版</span>
              <span className="mono absolute top-3 right-3 rounded bg-cinnabar/80 px-2 py-0.5 text-[10px] text-paper">V{String(v.no).padStart(2, "0")} · 当前</span>
            </>
          ) : (
            <img src={v.src} alt={v.title} className="h-full w-full object-cover transition duration-700 group-hover:scale-[1.02]" style={{ filter: v.filter }} />
          )}

          {/* HUD */}
          {!compare && (
            <>
              <span className="mono absolute top-3 left-3 rounded bg-ink/45 px-2 py-0.5 text-[10px] text-paper backdrop-blur">
                V{String(v.no).padStart(2, "0")} · 2048×878
              </span>
              <span className="absolute top-2 right-2 h-4 w-4 border-t border-r border-paper/70" />
              <span className="absolute bottom-2 left-2 h-4 w-4 border-b border-l border-paper/70" />
              <span className="absolute top-2 left-2 h-4 w-4 border-t border-l border-paper/70 opacity-0" />
              <span className="mono absolute right-3 bottom-3 rounded bg-ink/45 px-2 py-0.5 text-[10px] text-paper backdrop-blur">
                一致性 {v.params.consistency}%
              </span>
            </>
          )}
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-[15px]">
        <span className="flex items-center gap-2 text-indigo-ink">
          <span className="h-4 w-[3px] rounded-full bg-cinnabar" />
          版本 {String(v.no).padStart(2, "0")} · {v.title}
        </span>
        <span className="hidden h-4 w-px bg-ink-3/40 sm:block" />
        <span className="text-[14px] text-ink-2">{v.note}</span>
        {v.locks.length > 0 && (
          <span className="mono flex items-center gap-1 text-[10px] text-ink-3">
            <Icon name="lock" className="h-3 w-3" />
            {v.locks.join(" / ")}
          </span>
        )}

        <div className="ml-auto flex items-center gap-4 text-indigo-ink">
          {prev && (
            <button onClick={() => setCompare(!compare)} className={`flex items-center gap-1.5 transition hover:opacity-70 ${compare ? "text-cinnabar" : ""}`}>
              <Icon name="split" className="h-[17px] w-[17px]" />
              对比
            </button>
          )}
          <span className="hidden h-4 w-px bg-ink-3/40 sm:block" />
          <button onClick={() => onContinue(v)} className="flex items-center gap-1.5 transition hover:opacity-70">
            <Icon name="edit" className="h-[17px] w-[17px]" />
            继续修改
          </button>
          <span className="hidden h-4 w-px bg-ink-3/40 sm:block" />
          <button onClick={() => onSave(v.id)} className={`flex items-center gap-1.5 transition hover:opacity-70 ${v.saved ? "text-cinnabar" : ""}`}>
            <Icon name="check" className="h-[17px] w-[17px]" />
            {v.saved ? "已保留" : "保留此版"}
          </button>
        </div>
      </div>
    </div>
  );
}
