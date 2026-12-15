/**
 * 云章 · 作品设计工作室（Phase 1–4 · Creative Document Engine + AGI-ready 内核）。
 *
 * 三栏专业设计布局：
 * - 左栏：图层树（显隐 / 锁定 / 排序 / 复制 / 删除）+ CAS 资产库与 GC + 品牌/角色资产集 + 工程/快照；
 * - 中栏：Konva 渲染画布 + 撤销重做 / 缩放 / 尺寸预设 / 保存 / 快照 / 自主创作 / 3方案策划 / 送入视频 / 多格式导出；
 * - 右栏：图层属性面板 + 嵌入式 AI 创作助手（文案/图像修改提案、ComfyUI SAM2/ControlNet）+ 行为审美偏好。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { inspectImageFile } from "../../../lib/asset-upload";
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Copy,
  Download,
  Eye,
  EyeOff,
  Film,
  History,
  ImagePlus,
  Layers,
  Lock,
  Redo2,
  Save,
  Shapes,
  Sparkles,
  Trash2,
  Type,
  Undo2,
  Unlock,
} from "lucide-react";
import {
  addNodeCommand,
  CommandHistory,
  removeNodeCommand,
  reorderNodeCommand,
  updateNodeCommand,
  type EditorCommand,
} from "../../../core/commands/command-stack";
import { createDesignDocument, type DesignDocument } from "../../../core/document/schema/document.schema";
import type {
  DesignNode,
  ImageNode,
  ShapeNode,
  TextNode,
} from "../../../core/document/schema/node.schema";
import { exportDesignDocument, type ExportFormat } from "../../../core/export/export-engine";
import { generateThreeSchemes, type VisualScheme } from "../../../core/ai/creative-planner";
import {
  loadBehavioralPreference,
  recordPreferenceSignal,
  resetBehavioralPreference,
  type BehavioralPreference,
} from "../../../core/ai/preference-memory";
import {
  runCreativeKernel,
  type KernelStepTrace,
  type KernelTools,
} from "../../../core/kernel/creative-kernel";
import { handoffDocumentToVideo } from "../../../core/workflow/multimodal-pipeline";
import { KonvaDesignStage } from "../../../engines/canvas/adapters/konva-stage.component";
import { critiqueGeneratedImage, planVisualBrief } from "../../../lib/workspace/planner.service";
import {
  creativeRuntime,
  type AssetCollectionRecord,
  type ComfyStatus,
  type DesignAssetMeta,
  type DesignDocSummary,
  type DesignVersionRecord,
  type KernelMemoryRecord,
} from "../../../runtime/contracts/creative-runtime";
import { navigateSaios, navigateWithContext, saiosAssetUrl, saiosRpc } from "../../../saios/saios-api";
import { CanvasMaskEditor } from "../../../components/canvas/canvas-mask-editor.component";

type Props = {
  initialImagePath?: string | null;
  initialDocId?: string | null;
  initialProjectId?: string | null;
  /** 对象级定位（A）：打开工程后直接选中这一层。 */
  initialSelectedId?: string | null;
  initialTitle?: string;
  onBack?: () => void;
};

async function pollSingleImageJob(
  jobId: string,
  signal?: AbortSignal,
): Promise<string> {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (signal?.aborted) throw new Error("用户已中止执行");
    await new Promise((r) => setTimeout(r, 1200));
    const jobs = await saiosRpc<
      { id: string; status: string; resultPath?: string | null; message?: string | null }[]
    >("poll_jobs");
    const job = jobs.find((j) => j.id === jobId);
    if (!job) continue;
    if (job.status === "完成" && job.resultPath) return job.resultPath;
    if (job.status === "失败" || job.status === "已取消") {
      throw new Error(job.message || `任务${job.status}`);
    }
  }
  throw new Error("出图任务超时");
}

export function ImageStudioPage({ initialImagePath, initialDocId, initialProjectId, initialSelectedId, initialTitle, onBack }: Props) {
  const [doc, setDoc] = useState<DesignDocument>(() =>
    createDesignDocument({
      title: initialTitle || "未命名设计工程",
      projectId: initialProjectId || "default",
      width: 1024,
      height: 1024,
    }),
  );
  const historyRef = useRef(new CommandHistory());
  const [, setHistoryTick] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [maskOpen, setMaskOpen] = useState(false);
  const [maskStatus, setMaskStatus] = useState("");
  const [zoom, setZoom] = useState(0.55);
  const [assets, setAssets] = useState<Record<string, DesignAssetMeta>>({});
  const [docList, setDocList] = useState<DesignDocSummary[]>([]);
  const [versions, setVersions] = useState<DesignVersionRecord[]>([]);
  const [dirty, setDirty] = useState(false);
  const [status, setStatus] = useState("已就绪");
  const [error, setError] = useState("");
  const [exportFormat, setExportFormat] = useState<ExportFormat>("png");

  const [aiPrompt, setAiPrompt] = useState("");
  const [aiProposal, setAiProposal] = useState<string | null>(null);
  const [aiImageProposal, setAiImageProposal] = useState<{ path: string; meta: DesignAssetMeta } | null>(null);
  const [aiBusy, setAiBusy] = useState(false);

  const [collections, setCollections] = useState<AssetCollectionRecord[]>([]);
  const [activeCollection, setActiveCollection] = useState<AssetCollectionRecord | null>(null);
  const [collectionName, setCollectionName] = useState("");

  const [schemeOpen, setSchemeOpen] = useState(false);
  const [schemeGoal, setSchemeGoal] = useState("");
  const [schemes, setSchemes] = useState<VisualScheme[]>([]);
  const [schemeBusy, setSchemeBusy] = useState(false);

  const [comfyStatus, setComfyStatus] = useState<ComfyStatus | null>(null);
  const [pref, setPref] = useState<BehavioralPreference>(() => loadBehavioralPreference());

  const [kernelOpen, setKernelOpen] = useState(false);
  const [kernelGoal, setKernelGoal] = useState("");
  const [kernelTraces, setKernelTraces] = useState<KernelStepTrace[]>([]);
  const [kernelBusy, setKernelBusy] = useState(false);
  const [kernelMemories, setKernelMemories] = useState<KernelMemoryRecord[]>([]);
  const kernelAbortRef = useRef<AbortController | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const selectedNode = useMemo(
    () => doc.children.find((n) => n.id === selectedId) ?? null,
    [doc.children, selectedId],
  );
  const maskImagePath =
    selectedNode?.type === "image"
      ? (assets[selectedNode.assetId]?.filePath ?? selectedNode.src ?? null)
      : null;

  const sendMaskToDialogue = async (maskPrompt: string, maskPath: string) => {
    if (!selectedNode || selectedNode.type !== "image") return;
    try {
      const list = await saiosRpc<{
        threads: Array<{ id: string; projectId?: string | null; updatedAt: number }>;
      }>("saios_dialogue_list");
      const sameProject = (list.threads ?? [])
        .filter((t) => (t.projectId ?? null) === (doc.projectId ?? null))
        .sort((a, b) => b.updatedAt - a.updatedAt);
      let threadId = sameProject[0]?.id;
      if (!threadId) {
        const created = await saiosRpc<{ createdId: string }>("saios_dialogue_create", {
          title: "画布局部重绘",
        });
        threadId = created.createdId;
      }
      const workKey = `image-studio:${doc.id}`;
      await saiosRpc("saios_dialogue_bind_context", {
        threadId,
        projectId: doc.projectId,
        workKey,
      });
      await saiosRpc("saios_dialogue_bind_selection", {
        threadId,
        projectId: doc.projectId,
        workKey,
        layerId: selectedNode.id,
        maskPath,
        prompt: maskPrompt,
      });
      setMaskOpen(false);
      setMaskStatus("选区已交给对话，可在对话里说「只修改蒙版里这一块」");
      navigateWithContext("dialogue", { sessionId: threadId, projectId: doc.projectId });
      navigateSaios("dialogue");
    } catch (e) {
      setError(e instanceof Error ? e.message : `交给对话失败：${String(e)}`);
    }
  };

  const runCommand = useCallback((cmd: EditorCommand) => {
    setDoc((prev) => historyRef.current.execute(prev, cmd));
    setHistoryTick((t) => t + 1);
    setDirty(true);
  }, []);

  const handleUndo = useCallback(() => {
    setDoc((prev) => historyRef.current.undo(prev));
    setHistoryTick((t) => t + 1);
    setDirty(true);
  }, []);

  const handleRedo = useCallback(() => {
    setDoc((prev) => historyRef.current.redo(prev));
    setHistoryTick((t) => t + 1);
    setDirty(true);
  }, []);

  const refreshIndexes = useCallback(async () => {
    try {
      const [assetRows, docs, cols, mems] = await Promise.all([
        creativeRuntime.assets.list(),
        creativeRuntime.documents.list(),
        creativeRuntime.collections.list(),
        creativeRuntime.memory.query("image"),
      ]);
      const map: Record<string, DesignAssetMeta> = {};
      for (const a of assetRows) map[a.sha256] = a;
      setAssets(map);
      setDocList(docs);
      setCollections(cols);
      setKernelMemories(mems);
    } catch {
      /* 浏览器无后端时保持空列表 */
    }
  }, []);

  useEffect(() => {
    void refreshIndexes();
  }, [refreshIndexes]);

  useEffect(() => {
    if (!initialDocId) return;
    let cancelled = false;
    void Promise.all([
      creativeRuntime.documents.load(initialDocId),
      creativeRuntime.versions.list(initialDocId).catch(() => [] as DesignVersionRecord[]),
    ])
      .then(([loaded, vers]) => {
        if (cancelled) return;
        if (!loaded) {
          setError(`未找到图像工程：${initialDocId}`);
          return;
        }
        const targetDoc = loaded.autosaveDocument ?? loaded.document;
        setDoc(targetDoc);
        setVersions(vers);
        historyRef.current = new CommandHistory();
        setHistoryTick((t) => t + 1);
        setSelectedId(
          initialSelectedId && targetDoc.children.some((n) => n.id === initialSelectedId)
            ? initialSelectedId
            : null,
        );
        setDirty(Boolean(loaded.autosaveDocument));
        setStatus(
          loaded.autosaveDocument
            ? `已恢复自动草稿：${targetDoc.title}`
            : `已恢复图像工程：${targetDoc.title}`,
        );
      })
      .catch((e) => {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : `无法加载图像工程：${String(e)}`);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [initialDocId, initialSelectedId]);

  useEffect(() => {
    if (!selectedId) return;
    const el = document.getElementById(`design-layer-${selectedId}`);
    el?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [selectedId]);

  useEffect(() => {
    if (!initialImagePath) return;
    let cancelled = false;
    void creativeRuntime.assets
      .importFile(initialImagePath)
      .then((meta) => {
        if (cancelled) return;
        setAssets((prev) => ({ ...prev, [meta.sha256]: meta }));
        const imgNode: ImageNode = {
          id: `img-${Date.now().toString(36)}`,
          type: "image",
          name: "AI 生成底图",
          visible: true,
          locked: false,
          opacity: 1,
          blendMode: "normal",
          assetId: meta.sha256,
          src: meta.filePath,
          transform: {
            x: 0,
            y: 0,
            width: meta.width || 1024,
            height: meta.height || 1024,
            rotation: 0,
          },
        };
        setDoc(
          createDesignDocument({
            title: initialTitle || "AI 作品工程",
            width: meta.width || 1024,
            height: meta.height || 1024,
            children: [imgNode],
          }),
        );
        setSelectedId(imgNode.id);
        setDirty(true);
        setStatus("已将 AI 生图入库 CAS 并载入可编辑工程");
      })
      .catch((e) => {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [initialImagePath, initialTitle]);

  useEffect(() => {
    if (!dirty) return;
    const timer = window.setTimeout(() => {
      void creativeRuntime.documents.autosave(doc).catch(() => {});
    }, 600);
    return () => window.clearTimeout(timer);
  }, [doc, dirty]);

  const resolveAssetSrc = useCallback(
    (node: DesignNode): string => {
      if (node.type !== "image" && node.type !== "mask") return "";
      const meta = assets[node.assetId];
      if (meta?.filePath) return saiosAssetUrl(meta.filePath);
      if (node.type === "image" && node.src) return saiosAssetUrl(node.src);
      return "";
    },
    [assets],
  );

  const handleSave = useCallback(async () => {
    setError("");
    try {
      await creativeRuntime.documents.save(doc);
      setDirty(false);
      setStatus(`已保存（v${doc.metadata.revision}）`);
      await refreshIndexes();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [doc, refreshIndexes]);

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (!(ev.ctrlKey || ev.metaKey)) return;
      const tag = (ev.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      if (ev.key.toLowerCase() === "z" && !ev.shiftKey) {
        ev.preventDefault();
        handleUndo();
      } else if (ev.key.toLowerCase() === "y" || (ev.key.toLowerCase() === "z" && ev.shiftKey)) {
        ev.preventDefault();
        handleRedo();
      } else if (ev.key.toLowerCase() === "s") {
        ev.preventDefault();
        void handleSave();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [handleUndo, handleRedo, handleSave]);

  const handleSnapshot = async () => {
    try {
      await creativeRuntime.documents.save(doc);
      await creativeRuntime.versions.create(doc, `手动快照 r${doc.metadata.revision}`);
      const list = await creativeRuntime.versions.list(doc.id);
      setVersions(list);
      setDirty(false);
      setStatus("已创建版本快照");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleLoadDoc = async (id: string) => {
    try {
      const loaded = await creativeRuntime.documents.load(id);
      if (!loaded) return;
      if (loaded.autosaveDocument) {
        const recover = window.confirm(
          "检测到上次未确认保存的自动恢复草稿，是否恢复？\n点「确定」恢复草稿，点「取消」加载上次已保存版本。",
        );
        setDoc(recover ? loaded.autosaveDocument : loaded.document);
        setDirty(recover);
      } else {
        setDoc(loaded.document);
        setDirty(false);
      }
      historyRef.current.clear();
      setSelectedId(null);
      setVersions(await creativeRuntime.versions.list(id));
      setStatus(`已打开工程「${loaded.document.title}」`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleAddText = () => {
    const node: TextNode = {
      id: `txt-${Date.now().toString(36)}`,
      type: "text",
      name: `文字 ${doc.children.length + 1}`,
      visible: true,
      locked: false,
      opacity: 1,
      blendMode: "normal",
      text: "双击输入中文标题",
      transform: { x: 80, y: 80, width: 420, height: 80, rotation: 0 },
      style: {
        fontFamily: "PingFang SC, Microsoft YaHei, sans-serif",
        fontSize: 48,
        fontWeight: 700,
        color: "#171B1F",
        lineHeight: 1.35,
        letterSpacing: 0,
        textAlign: "left",
      },
    };
    runCommand(addNodeCommand(node));
    setSelectedId(node.id);
  };

  const handleAddShape = () => {
    const node: ShapeNode = {
      id: `shp-${Date.now().toString(36)}`,
      type: "shape",
      name: `矩形 ${doc.children.length + 1}`,
      visible: true,
      locked: false,
      opacity: 0.9,
      blendMode: "normal",
      shapeKind: "rect",
      fill: "#F05A36",
      strokeWidth: 0,
      cornerRadius: 16,
      transform: { x: 120, y: 180, width: 280, height: 120, rotation: 0 },
    };
    runCommand(addNodeCommand(node));
    setSelectedId(node.id);
  };

  const handleImportImageFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setError("");
    try {
      for (const file of Array.from(files)) {
        const inspection = await inspectImageFile(file);
        if (!inspection.ok) throw new Error(inspection.error);
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ""));
          reader.onerror = () => reject(new Error(`读取 ${file.name} 失败`));
          reader.readAsDataURL(file);
        });
        const meta = await creativeRuntime.assets.importBase64(dataUrl, file.name);
        setAssets((prev) => ({ ...prev, [meta.sha256]: meta }));
        const node: ImageNode = {
          id: `img-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
          type: "image",
          name: file.name,
          visible: true,
          locked: false,
          opacity: 1,
          blendMode: "normal",
          assetId: meta.sha256,
          src: meta.filePath,
          transform: {
            x: 60,
            y: 60,
            width: Math.min(doc.canvas.width, meta.width || 480),
            height: Math.min(doc.canvas.height, meta.height || 480),
            rotation: 0,
          },
        };
        runCommand(addNodeCommand(node));
        setSelectedId(node.id);
      }
      setStatus("素材已按 SHA-256 去重入库并加入画布");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleExport = async () => {
    setError("");
    try {
      const { blob, filename, width, height } = await exportDesignDocument(doc, resolveAssetSrc, {
        format: exportFormat,
        scale: exportFormat === "svg" || exportFormat === "ora" ? 1 : 2,
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
      setStatus(`已导出 ${filename}（${width}×${height}）`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleAiRewriteText = async () => {
    if (!selectedNode || selectedNode.type !== "text" || !aiPrompt.trim()) return;
    setAiBusy(true);
    setError("");
    try {
      const res = await saiosRpc<{ content: string }>("chat_complete_v2", {
        messages: [
          {
            role: "system",
            content:
              "你是资深视觉文案编辑。根据用户要求改写选中的海报/界面文案，只返回最终一条中文文案正文，不要思考过程或引号。",
          },
          { role: "user", content: `原文字：${selectedNode.text}\n修改要求：${aiPrompt}` },
        ],
        maxTokens: 300,
        temperature: 0.7,
      });
      setAiProposal(res.content?.trim() || null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setAiBusy(false);
    }
  };

  const handleAiEditImage = async () => {
    if (!selectedNode || selectedNode.type !== "image" || !aiPrompt.trim()) return;
    const srcPath = assets[selectedNode.assetId]?.filePath ?? selectedNode.src;
    if (!srcPath) {
      setError("当前图片图层缺少有效文件路径");
      return;
    }
    setAiBusy(true);
    setError("");
    setAiImageProposal(null);
    try {
      const res = await saiosRpc<{ ids: string[] }>("submit_job", {
        payload: {
          prompt: aiPrompt.trim(),
          ratio: "1:1",
          longEdge: 1024,
          count: 1,
          sourceImage: srcPath,
          sourceImages: [srcPath],
        },
      });
      const jobId = res.ids?.[0];
      if (!jobId) throw new Error("未返回任务 ID");
      const outPath = await pollSingleImageJob(jobId);
      const meta = await creativeRuntime.assets.importFile(outPath);
      setAssets((prev) => ({ ...prev, [meta.sha256]: meta }));
      setAiImageProposal({ path: meta.filePath, meta });
      setStatus("AI 图像修改提案已就绪，请预览后采纳");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setAiBusy(false);
    }
  };

  const handleApplyScheme = async (scheme: VisualScheme) => {
    setSchemeBusy(true);
    setError("");
    try {
      setPref(recordPreferenceSignal({ acceptedStyle: scheme.style, acceptedColor: scheme.palette[0] }));
      const res = await saiosRpc<{ ids: string[] }>("submit_job", {
        payload: {
          prompt: scheme.bgPrompt,
          ratio: "1:1",
          longEdge: 1024,
          count: 1,
        },
      });
      const jobId = res.ids?.[0];
      if (!jobId) throw new Error("未返回生成任务 ID");
      const bgPath = await pollSingleImageJob(jobId);
      const meta = await creativeRuntime.assets.importFile(bgPath);
      setAssets((prev) => ({ ...prev, [meta.sha256]: meta }));
      const nextDoc = createDesignDocument({
        title: scheme.name,
        width: 1024,
        height: 1024,
        children: [
          {
            id: `img-bg-${Date.now().toString(36)}`,
            type: "image",
            name: `${scheme.name}·底图`,
            visible: true,
            locked: false,
            opacity: 1,
            blendMode: "normal",
            assetId: meta.sha256,
            src: meta.filePath,
            transform: { x: 0, y: 0, width: 1024, height: 1024, rotation: 0 },
          },
          {
            id: `txt-h-${Date.now().toString(36)}`,
            type: "text",
            name: "主标题",
            visible: true,
            locked: false,
            opacity: 1,
            blendMode: "normal",
            text: scheme.headline || scheme.name,
            transform: { x: 72, y: 90, width: 880, height: 120, rotation: 0 },
            style: {
              fontFamily: "PingFang SC, Microsoft YaHei, sans-serif",
              fontSize: 64,
              fontWeight: 700,
              color: scheme.palette[0] || "#FFFFFF",
              lineHeight: 1.3,
              letterSpacing: 0,
              textAlign: "left",
            },
          },
          {
            id: `txt-sub-${Date.now().toString(36)}`,
            type: "text",
            name: "副标题",
            visible: true,
            locked: false,
            opacity: 0.9,
            blendMode: "normal",
            text: scheme.subheadline || scheme.style,
            transform: { x: 72, y: 210, width: 780, height: 80, rotation: 0 },
            style: {
              fontFamily: "PingFang SC, Microsoft YaHei, sans-serif",
              fontSize: 32,
              fontWeight: 500,
              color: scheme.palette[1] || "#E6E3DC",
              lineHeight: 1.35,
              letterSpacing: 0,
              textAlign: "left",
            },
          },
        ],
      });
      setDoc(nextDoc);
      historyRef.current.clear();
      setDirty(true);
      setSchemeOpen(false);
      setStatus(`已按「${scheme.name}」生成多图层设计工程`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSchemeBusy(false);
    }
  };

  const handleRunKernel = async () => {
    if (!kernelGoal.trim() || kernelBusy) return;
    const ac = new AbortController();
    kernelAbortRef.current = ac;
    setKernelBusy(true);
    setKernelTraces([]);
    setError("");
    const tools: KernelTools = {
      async planBrief(goal, ctx) {
        return planVisualBrief({ prompt: goal, memoryContext: ctx });
      },
      async generateImage({ prompt, negativePrompt, ratio, sourceImage }) {
        const res = await saiosRpc<{ ids: string[] }>("submit_job", {
          payload: {
            prompt,
            ratio,
            longEdge: 1024,
            count: 1,
            negativePrompt: negativePrompt ?? null,
            sourceImage: sourceImage ?? null,
            sourceImages: sourceImage ? [sourceImage] : null,
          },
        });
        const jobId = res.ids?.[0];
        if (!jobId) throw new Error("未返回出图任务 ID");
        const outPath = await pollSingleImageJob(jobId, ac.signal);
        const meta = await creativeRuntime.assets.importFile(outPath);
        setAssets((prev) => ({ ...prev, [meta.sha256]: meta }));
        return {
          assetId: meta.sha256,
          filePath: meta.filePath,
          width: meta.width || 1024,
          height: meta.height || 1024,
        };
      },
      async critiqueImage(imagePath, goal, notes) {
        const { critique } = await critiqueGeneratedImage({ imagePath, goal, briefNotes: notes });
        return critique;
      },
      async saveDocument(nextDoc, label) {
        await creativeRuntime.documents.save(nextDoc).catch(() => {});
        await creativeRuntime.versions.create(nextDoc, label).catch(() => {});
      },
    };

    try {
      const memContext = kernelMemories
        .slice(0, 5)
        .map((m) => `${m.key}:${m.value}`)
        .join("；");
      const combinedSummary = [activeCollection?.specJson, memContext].filter(Boolean).join(" | ");
      const outcome = await runCreativeKernel(
        {
          goal: kernelGoal.trim(),
          projectId: doc.projectId,
          collectionSummary: combinedSummary || undefined,
          preference: pref,
          budget: { maxImageCalls: 2 },
          signal: ac.signal,
          onTrace: setKernelTraces,
        },
        tools,
      );
      await creativeRuntime.runs
        .save({
          id: `krun-${Date.now().toString(36)}`,
          goal: kernelGoal.trim(),
          domain: "image",
          status: outcome.ok ? "done" : outcome.aborted ? "aborted" : "failed",
          stateJson: JSON.stringify({ traces: outcome.traces, calls: outcome.imageCallsUsed }),
        })
        .catch(() => {});
      if (outcome.ok && outcome.document) {
        setDoc(outcome.document);
        historyRef.current.clear();
        setDirty(false);
        setStatus(`智能内核已交付工程「${outcome.document.title}」（共调用 ${outcome.imageCallsUsed} 次生图）`);
        await creativeRuntime.memory
          .upsert({
            id: `mem-goal-${Date.now().toString(36)}`,
            domain: "image",
            kind: "lesson",
            key: "最近成功创作",
            value: `${kernelGoal.trim().slice(0, 30)}（${outcome.imageCallsUsed}次生图）`,
            confidence: 0.75,
            source: "ai_inferred",
          })
          .catch(() => {});
        void refreshIndexes();
      } else if (outcome.error && !outcome.aborted) {
        setError(outcome.error);
      }
    } finally {
      setKernelBusy(false);
      kernelAbortRef.current = null;
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 560, gap: 10 }}>
      {/* 顶部工具栏 */}
      <div className="saios-panel" style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", padding: "8px 14px", flexWrap: "wrap", gap: 8 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          {onBack && (
            <button type="button" onClick={onBack} className="saios-btn-ghost is-sm">
              <ArrowLeft size={13} /> 返回 AI 生图
            </button>
          )}
          <input
            className="saios-input"
            value={doc.title}
            onChange={(e) => {
              setDoc((p) => ({ ...p, title: e.target.value }));
              setDirty(true);
            }}
            style={{ width: 180, fontWeight: 600 }}
          />
          <span style={{ fontSize: 11.5, color: dirty ? "#ffbe7b" : "var(--saios-cyan)" }}>
            {dirty ? "未保存修改" : status}
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <button type="button" onClick={() => setKernelOpen(true)} className="saios-btn-primary is-sm">
            <Sparkles size={13} /> 自主创作
          </button>
          <button type="button" onClick={() => setSchemeOpen(true)} className="saios-btn-ghost is-sm">
            <Layers size={13} /> 3方案策划
          </button>
          <button
            type="button"
            onClick={() =>
              void handoffDocumentToVideo(doc, resolveAssetSrc)
                .then(({ savedPath }) => setStatus(`已合成为高清素材并送入 AI 视频工作台：${savedPath.split(/[\\/]/).pop()}`))
                .catch((e) => setError(e instanceof Error ? e.message : String(e)))
            }
            className="saios-btn-ghost is-sm"
          >
            <Film size={13} /> 送入视频
          </button>
          <button type="button" onClick={handleAddText} className="saios-btn-ghost is-sm">
            <Type size={13} /> 文字
          </button>
          <button type="button" onClick={handleAddShape} className="saios-btn-ghost is-sm">
            <Shapes size={13} /> 形状
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            multiple
            style={{ display: "none" }}
            onChange={(e) => {
              void handleImportImageFiles(e.target.files);
              e.target.value = "";
            }}
          />
          <button type="button" onClick={() => fileInputRef.current?.click()} className="saios-btn-ghost is-sm">
            <ImagePlus size={13} /> 导入图片
          </button>
          <button type="button" disabled={!historyRef.current.canUndo} onClick={handleUndo} className="saios-btn-ghost is-icon" title="撤销 Ctrl+Z">
            <Undo2 size={13} />
          </button>
          <button type="button" disabled={!historyRef.current.canRedo} onClick={handleRedo} className="saios-btn-ghost is-icon" title="重做 Ctrl+Y">
            <Redo2 size={13} />
          </button>
          <select
            className="saios-input"
            title="画布尺寸"
            value={`${doc.canvas.width}x${doc.canvas.height}`}
            onChange={(e) => {
              const [w, h] = e.target.value.split("x").map(Number);
              if (w && h) {
                setDoc((prev) => ({ ...prev, canvas: { ...prev.canvas, width: w, height: h } }));
                setDirty(true);
              }
            }}
            style={{ width: 104, padding: "4px 6px" }}
          >
            <option value="1024x1024">1024×1024</option>
            <option value="1080x1440">1080×1440</option>
            <option value="1920x1080">1920×1080</option>
            <option value="768x1024">768×1024</option>
          </select>
          <select
            className="saios-input"
            value={zoom}
            onChange={(e) => setZoom(Number(e.target.value))}
            style={{ width: 74, padding: "4px 6px" }}
          >
            <option value={0.35}>35%</option>
            <option value={0.55}>55%</option>
            <option value={0.75}>75%</option>
            <option value={1}>100%</option>
          </select>
          <button type="button" onClick={() => void handleSave()} className="saios-btn-ghost is-sm">
            <Save size={13} /> 保存
          </button>
          <button type="button" onClick={() => void handleSnapshot()} className="saios-btn-ghost is-sm">
            <History size={13} /> 快照
          </button>
          <select
            className="saios-input"
            value={exportFormat}
            onChange={(e) => setExportFormat(e.target.value as ExportFormat)}
            style={{ width: 88, padding: "4px 6px" }}
          >
            <option value="png">PNG</option>
            <option value="jpeg">JPEG</option>
            <option value="webp">WebP</option>
            <option value="svg">SVG</option>
            <option value="ora">ORA (分层)</option>
          </select>
          <button type="button" onClick={() => void handleExport()} className="saios-btn-primary is-sm">
            <Download size={13} /> 导出
          </button>
        </div>
      </div>

      {error && (
        <div className="saios-panel" style={{ padding: "6px 12px", borderColor: "rgb(255 95 128 / 45%)", color: "#ff9eb0", fontSize: 12 }}>
          ⚠ {error}
        </div>
      )}

      {/* 三栏主体 */}
      <div style={{ display: "grid", gridTemplateColumns: "248px minmax(0, 1fr) 268px", gap: 10, flex: 1, minHeight: 480 }}>
        {/* 左栏 */}
        <aside className="saios-panel" style={{ padding: 10, gap: 8, overflowY: "auto" }}>
          <div className="saios-panel-head">
            <h3 className="saios-panel-title" style={{ fontSize: 13 }}>图层 ({doc.children.length})</h3>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            {[...doc.children].reverse().map((node, revIdx) => {
              const realIdx = doc.children.length - 1 - revIdx;
              const active = node.id === selectedId;
              return (
                <div
                  key={node.id}
                  id={`design-layer-${node.id}`}
                  onClick={() => setSelectedId(node.id)}
                  className="saios-subcard is-clickable"
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    padding: "5px 8px",
                    borderColor: active ? "#7ca8ff" : undefined,
                  }}
                >
                  <span style={{ fontSize: 12, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1 }}>
                    {node.name}
                  </span>
                  <div style={{ display: "flex", gap: 2 }} onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      className="saios-btn-ghost is-icon"
                      style={{ width: 20, height: 20 }}
                      onClick={() => runCommand(updateNodeCommand(node.id, node, { ...node, visible: !node.visible }, "显隐图层"))}
                    >
                      {node.visible ? <Eye size={11} /> : <EyeOff size={11} />}
                    </button>
                    <button
                      type="button"
                      className="saios-btn-ghost is-icon"
                      style={{ width: 20, height: 20 }}
                      onClick={() => runCommand(updateNodeCommand(node.id, node, { ...node, locked: !node.locked }, "锁定图层"))}
                    >
                      {node.locked ? <Lock size={11} /> : <Unlock size={11} />}
                    </button>
                    <button
                      type="button"
                      className="saios-btn-ghost is-icon"
                      style={{ width: 20, height: 20 }}
                      disabled={realIdx >= doc.children.length - 1}
                      onClick={() => runCommand(reorderNodeCommand(realIdx, realIdx + 1))}
                    >
                      <ArrowUp size={11} />
                    </button>
                    <button
                      type="button"
                      className="saios-btn-ghost is-icon"
                      style={{ width: 20, height: 20 }}
                      disabled={realIdx <= 0}
                      onClick={() => runCommand(reorderNodeCommand(realIdx, realIdx - 1))}
                    >
                      <ArrowDown size={11} />
                    </button>
                    <button
                      type="button"
                      className="saios-btn-ghost is-icon"
                      style={{ width: 20, height: 20 }}
                      title="复制图层"
                      onClick={() => {
                        const copy: DesignNode = {
                          ...node,
                          id: `${node.type}-${Date.now().toString(36)}`,
                          name: `${node.name} 副本`,
                          transform: { ...node.transform, x: node.transform.x + 24, y: node.transform.y + 24 },
                        };
                        runCommand(addNodeCommand(copy));
                        setSelectedId(copy.id);
                      }}
                    >
                      <Copy size={11} />
                    </button>
                    <button
                      type="button"
                      className="saios-btn-ghost is-icon is-danger"
                      style={{ width: 20, height: 20 }}
                      onClick={() => {
                        runCommand(removeNodeCommand(node));
                        if (selectedId === node.id) setSelectedId(null);
                      }}
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {Object.keys(assets).length > 0 && (
            <div style={{ borderTop: "1px solid var(--saios-line)", paddingTop: 8, display: "flex", flexDirection: "column", gap: 6 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 11, color: "var(--saios-muted)" }}>
                <span>CAS 资产库 ({Object.keys(assets).length})</span>
                <button
                  type="button"
                  className="saios-btn-ghost is-sm"
                  onClick={() =>
                    void creativeRuntime.assets.gc().then((n) => {
                      setStatus(`已清理 ${n} 个无引用孤立资产`);
                      void refreshIndexes();
                    })
                  }
                >
                  清理未用
                </button>
              </div>
              <div className="saios-grid-3" style={{ gap: 4 }}>
                {Object.values(assets).slice(0, 6).map((a) => (
                  <button
                    key={a.sha256}
                    type="button"
                    title={`点击加入画布：${a.originalName}`}
                    onClick={() => {
                      const node: ImageNode = {
                        id: `img-${Date.now().toString(36)}`,
                        type: "image",
                        name: a.originalName,
                        visible: true,
                        locked: false,
                        opacity: 1,
                        blendMode: "normal",
                        assetId: a.sha256,
                        src: a.filePath,
                        transform: {
                          x: 40,
                          y: 40,
                          width: Math.min(doc.canvas.width, a.width || 480),
                          height: Math.min(doc.canvas.height, a.height || 480),
                          rotation: 0,
                        },
                      };
                      runCommand(addNodeCommand(node));
                      setSelectedId(node.id);
                    }}
                    className="saios-thumb"
                    style={{ height: 46, cursor: "pointer", padding: 0 }}
                  >
                    <img src={saiosAssetUrl(a.filePath)} alt={a.originalName} />
                  </button>
                ))}
              </div>
            </div>
          )}

          <div style={{ borderTop: "1px solid var(--saios-line)", paddingTop: 8, display: "flex", flexDirection: "column", gap: 6 }}>
            <div style={{ fontSize: 11, color: "var(--saios-muted)" }}>
              品牌/角色资产集 ({collections.length})
            </div>
            <div style={{ display: "flex", gap: 4 }}>
              <input
                className="saios-input"
                value={collectionName}
                onChange={(e) => setCollectionName(e.target.value)}
                placeholder="新建品牌/角色规范名"
                style={{ flex: 1, fontSize: 11 }}
              />
              <button
                type="button"
                className="saios-btn-ghost is-sm"
                disabled={!collectionName.trim()}
                onClick={() => {
                  const ids = doc.children.filter((n) => n.type === "image").map((n) => n.assetId);
                  void creativeRuntime.collections
                    .save({
                      id: `col-${Date.now().toString(36)}`,
                      kind: "brand",
                      name: collectionName.trim(),
                      specJson: JSON.stringify({ title: doc.title, style: pref.acceptedStyles[0] ?? "" }),
                      assetIds: ids,
                    })
                    .then(() => {
                      setCollectionName("");
                      void refreshIndexes();
                    });
                }}
              >
                保存
              </button>
            </div>
            {collections.slice(0, 4).map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => {
                  setActiveCollection(c);
                  setStatus(`已激活资产集「${c.name}」`);
                }}
                className="saios-subcard is-clickable"
                style={{
                  padding: "4px 8px",
                  fontSize: 11,
                  textAlign: "left",
                  borderColor: activeCollection?.id === c.id ? "#7ca8ff" : undefined,
                }}
              >
                {c.name}（{c.assetIds.length} 资产）
              </button>
            ))}
          </div>

          {docList.length > 0 && (
            <div style={{ borderTop: "1px solid var(--saios-line)", paddingTop: 8, display: "flex", flexDirection: "column", gap: 4 }}>
              <div style={{ fontSize: 11, color: "var(--saios-muted)" }}>已保存工程 ({docList.length})</div>
              {docList.slice(0, 6).map((d) => (
                <button
                  key={d.id}
                  type="button"
                  onClick={() => void handleLoadDoc(d.id)}
                  className="saios-subcard is-clickable"
                  style={{ padding: "4px 8px", fontSize: 11.5, textAlign: "left" }}
                >
                  {d.title} {d.hasAutosave ? "· 有恢复草稿" : ""}
                </button>
              ))}
            </div>
          )}

          {versions.length > 0 && (
            <div style={{ borderTop: "1px solid var(--saios-line)", paddingTop: 8, display: "flex", flexDirection: "column", gap: 4 }}>
              <div style={{ fontSize: 11, color: "var(--saios-muted)" }}>版本快照 ({versions.length})</div>
              {versions.slice(0, 5).map((v) => (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => {
                    if (dirty && !window.confirm("当前有未保存修改，确定恢复此快照？")) return;
                    setDoc(JSON.parse(v.docJson) as DesignDocument);
                    setDirty(true);
                    setStatus(`已恢复快照「${v.label}」`);
                  }}
                  className="saios-subcard is-clickable"
                  style={{ padding: "4px 8px", fontSize: 11, textAlign: "left" }}
                >
                  {v.label}
                </button>
              ))}
            </div>
          )}
        </aside>

        {/* 中栏 */}
        <section className="saios-panel" style={{ padding: 0, overflow: "hidden" }}>
          <KonvaDesignStage
            document={doc}
            selectedId={selectedId}
            zoom={zoom}
            resolveAssetSrc={resolveAssetSrc}
            onSelect={setSelectedId}
            onCommitNode={(prev, next, label) => runCommand(updateNodeCommand(prev.id, prev, next, label))}
          />
        </section>

        {/* 右栏 */}
        <aside className="saios-panel" style={{ padding: 10, gap: 10, overflowY: "auto" }}>
          <div className="saios-panel-head">
            <h3 className="saios-panel-title" style={{ fontSize: 13 }}>属性与 AI 助手</h3>
          </div>
          {selectedNode ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: 12 }}>
              <div style={{ fontWeight: 600 }}>{selectedNode.name}</div>
              <div className="saios-grid-2" style={{ gap: 6 }}>
                <label>X <input type="number" className="saios-input" value={selectedNode.transform.x} onChange={(e) => runCommand(updateNodeCommand(selectedNode.id, selectedNode, { ...selectedNode, transform: { ...selectedNode.transform, x: Number(e.target.value) } }))} /></label>
                <label>Y <input type="number" className="saios-input" value={selectedNode.transform.y} onChange={(e) => runCommand(updateNodeCommand(selectedNode.id, selectedNode, { ...selectedNode, transform: { ...selectedNode.transform, y: Number(e.target.value) } }))} /></label>
                <label>宽 <input type="number" className="saios-input" value={selectedNode.transform.width} onChange={(e) => runCommand(updateNodeCommand(selectedNode.id, selectedNode, { ...selectedNode, transform: { ...selectedNode.transform, width: Math.max(1, Number(e.target.value)) } }))} /></label>
                <label>高 <input type="number" className="saios-input" value={selectedNode.transform.height} onChange={(e) => runCommand(updateNodeCommand(selectedNode.id, selectedNode, { ...selectedNode, transform: { ...selectedNode.transform, height: Math.max(1, Number(e.target.value)) } }))} /></label>
              </div>
              <label>
                透明度 {Math.round(selectedNode.opacity * 100)}%
                <input type="range" min={0} max={1} step={0.05} value={selectedNode.opacity} onChange={(e) => runCommand(updateNodeCommand(selectedNode.id, selectedNode, { ...selectedNode, opacity: Number(e.target.value) }))} className="saios-range" />
              </label>

              {selectedNode.type === "text" && (
                <>
                  <label>
                    文字内容
                    <textarea rows={3} className="saios-textarea" value={selectedNode.text} onChange={(e) => runCommand(updateNodeCommand(selectedNode.id, selectedNode, { ...selectedNode, text: e.target.value }))} />
                  </label>
                  <div className="saios-grid-2" style={{ gap: 6 }}>
                    <label>字号 <input type="number" className="saios-input" value={selectedNode.style.fontSize} onChange={(e) => runCommand(updateNodeCommand(selectedNode.id, selectedNode, { ...selectedNode, style: { ...selectedNode.style, fontSize: Math.max(8, Number(e.target.value)) } }))} /></label>
                    <label>颜色 <input type="color" className="saios-input" value={selectedNode.style.color} onChange={(e) => runCommand(updateNodeCommand(selectedNode.id, selectedNode, { ...selectedNode, style: { ...selectedNode.style, color: e.target.value } }))} /></label>
                  </div>
                  <div style={{ borderTop: "1px solid var(--saios-line)", paddingTop: 8, display: "flex", flexDirection: "column", gap: 6 }}>
                    <div style={{ fontSize: 11.5, color: "var(--saios-cyan)" }}>
                      <Sparkles size={12} style={{ display: "inline", marginRight: 4 }} /> AI 文案改写提案
                    </div>
                    <input
                      className="saios-input"
                      value={aiPrompt}
                      onChange={(e) => setAiPrompt(e.target.value)}
                      placeholder="如：改成高端奢华风 8 字标题"
                    />
                    <button type="button" disabled={aiBusy || !aiPrompt.trim()} onClick={() => void handleAiRewriteText()} className="saios-btn-primary is-sm">
                      {aiBusy ? "生成提案中…" : "生成修改提案"}
                    </button>
                    {aiProposal && (
                      <div className="saios-subcard" style={{ padding: 8, gap: 6 }}>
                        <div style={{ fontSize: 12 }}>{aiProposal}</div>
                        <button
                          type="button"
                          className="saios-btn-primary is-sm"
                          onClick={() => {
                            runCommand(updateNodeCommand(selectedNode.id, selectedNode, { ...selectedNode, text: aiProposal }, "采纳 AI 文案"));
                            setAiProposal(null);
                          }}
                        >
                          采纳到画布
                        </button>
                      </div>
                    )}
                  </div>
                </>
              )}

              {selectedNode.type === "image" && (
                <div style={{ borderTop: "1px solid var(--saios-line)", paddingTop: 8, display: "flex", flexDirection: "column", gap: 6 }}>
                  <div style={{ fontSize: 11.5, color: "var(--saios-cyan)" }}>
                    <Sparkles size={12} style={{ display: "inline", marginRight: 4 }} /> AI 图层重绘提案
                  </div>
                  <button
                    type="button"
                    className="saios-btn-ghost is-sm"
                    disabled={!maskImagePath}
                    onClick={() => setMaskOpen(true)}
                  >
                    框选蒙版并交给对话
                  </button>
                  {maskStatus && (
                    <div style={{ fontSize: 10.5, color: "var(--saios-muted)" }}>{maskStatus}</div>
                  )}
                  {maskOpen && maskImagePath && (
                    <CanvasMaskEditor
                      open
                      imagePath={maskImagePath}
                      initialPrompt={aiPrompt}
                      resolveUrl={saiosAssetUrl}
                      saveMask={(dataUrl) =>
                        saiosRpc<string>("upload_image_base64", {
                          dataBase64: dataUrl,
                          prefix: "mask",
                        })
                      }
                      onClose={() => setMaskOpen(false)}
                      onSubmit={sendMaskToDialogue}
                    />
                  )}
                  <input
                    className="saios-input"
                    value={aiPrompt}
                    onChange={(e) => setAiPrompt(e.target.value)}
                    placeholder="如：把背景换成极简大理石展台"
                  />
                  <button type="button" disabled={aiBusy || !aiPrompt.trim()} onClick={() => void handleAiEditImage()} className="saios-btn-primary is-sm">
                    {aiBusy ? "AI 生成提案中…" : "生成图像修改提案"}
                  </button>
                  {aiImageProposal && (
                    <div className="saios-subcard" style={{ padding: 8, gap: 6 }}>
                      <img src={saiosAssetUrl(aiImageProposal.path)} alt="AI 修改提案" style={{ width: "100%", borderRadius: 6 }} />
                      <div style={{ display: "flex", gap: 6 }}>
                        <button
                          type="button"
                          className="saios-btn-primary is-sm"
                          style={{ flex: 1 }}
                          onClick={() => {
                            runCommand(
                              updateNodeCommand(
                                selectedNode.id,
                                selectedNode,
                                { ...selectedNode, assetId: aiImageProposal.meta.sha256, src: aiImageProposal.path },
                                "采纳 AI 图像替换",
                              ),
                            );
                            setAiImageProposal(null);
                          }}
                        >
                          替换当前层
                        </button>
                        <button
                          type="button"
                          className="saios-btn-ghost is-sm"
                          style={{ flex: 1 }}
                          onClick={() => {
                            const added: ImageNode = {
                              ...selectedNode,
                              id: `img-${Date.now().toString(36)}`,
                              name: `${selectedNode.name} (AI)`,
                              assetId: aiImageProposal.meta.sha256,
                              src: aiImageProposal.path,
                            };
                            runCommand(addNodeCommand(added));
                            setSelectedId(added.id);
                            setAiImageProposal(null);
                          }}
                        >
                          新增图层
                        </button>
                      </div>
                    </div>
                  )}

                  <div style={{ borderTop: "1px solid var(--saios-line)", paddingTop: 8, display: "flex", flexDirection: "column", gap: 6 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 11.5 }}>
                      <span>ComfyUI 空间控制 / SAM2</span>
                      <button
                        type="button"
                        className="saios-btn-ghost is-sm"
                        onClick={() => void creativeRuntime.comfy.health().then(setComfyStatus)}
                      >
                        探测
                      </button>
                    </div>
                    {comfyStatus && (
                      <div style={{ fontSize: 11, color: comfyStatus.reachable ? "var(--saios-cyan)" : "#ff9eb0" }}>
                        {comfyStatus.message}
                      </div>
                    )}
                    <div style={{ display: "flex", gap: 6 }}>
                      <button
                        type="button"
                        disabled={!comfyStatus?.reachable}
                        title={comfyStatus?.reachable ? "提交实验性 ComfyUI SAM2 任务（需本地已装对应节点）" : "请先点击「探测」确认本机 ComfyUI 服务在线"}
                        className="saios-btn-ghost is-sm"
                        style={{ flex: 1 }}
                        onClick={() => {
                          const p = assets[selectedNode.assetId]?.filePath ?? selectedNode.src;
                          if (!p) return;
                          void creativeRuntime.comfy
                            .runSam2({ imagePath: p, targetLabel: selectedNode.name })
                            .then((pid) => setStatus(`SAM2 分割已入队（实验性，需在 ComfyUI 查看输出）：${pid}`))
                            .catch((err) => setError(String(err)));
                        }}
                      >
                        SAM2 抠图（实验）
                      </button>
                      <button
                        type="button"
                        disabled={!comfyStatus?.reachable}
                        title={comfyStatus?.reachable ? "提交实验性 ComfyUI ControlNet 任务（需本地已装对应模型）" : "请先点击「探测」确认本机 ComfyUI 服务在线"}
                        className="saios-btn-ghost is-sm"
                        style={{ flex: 1 }}
                        onClick={() => {
                          const p = assets[selectedNode.assetId]?.filePath ?? selectedNode.src;
                          if (!p) return;
                          void creativeRuntime.comfy
                            .runControlNet({
                              prompt: aiPrompt.trim() || doc.title,
                              controlKind: "depth",
                              imagePath: p,
                            })
                            .then((pid) => setStatus(`ControlNet 已入队（实验性，需在 ComfyUI 查看输出）：${pid}`))
                            .catch((err) => setError(String(err)));
                        }}
                      >
                        ControlNet（实验）
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {selectedNode.type === "shape" && (
                <div className="saios-grid-2" style={{ gap: 6 }}>
                  <label>填充色 <input type="color" className="saios-input" value={selectedNode.fill} onChange={(e) => runCommand(updateNodeCommand(selectedNode.id, selectedNode, { ...selectedNode, fill: e.target.value }))} /></label>
                  <label>圆角 <input type="number" className="saios-input" value={selectedNode.cornerRadius} onChange={(e) => runCommand(updateNodeCommand(selectedNode.id, selectedNode, { ...selectedNode, cornerRadius: Math.max(0, Number(e.target.value)) }))} /></label>
                </div>
              )}
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 10, fontSize: 12, color: "var(--saios-muted)" }}>
              <div>在画布或左侧图层列表选择一个图层，即可编辑属性或调用 AI 助手。双击文字图层可直接用中文输入法编辑。</div>
              {(pref.acceptedStyles.length > 0 || pref.acceptedColors.length > 0) && (
                <div className="saios-subcard" style={{ padding: 8, gap: 4 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <span style={{ fontSize: 11, color: "#e5efff" }}>行为审美偏好</span>
                    <button type="button" className="saios-btn-ghost is-sm" onClick={() => setPref(resetBehavioralPreference())}>
                      重置
                    </button>
                  </div>
                  {pref.acceptedStyles.length > 0 && <div>常选风格：{pref.acceptedStyles.slice(0, 3).join("、")}</div>}
                  {pref.acceptedColors.length > 0 && <div>常选配色：{pref.acceptedColors.slice(0, 4).join("、")}</div>}
                </div>
              )}
            </div>
          )}
        </aside>
      </div>

      {kernelOpen && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={() => !kernelBusy && setKernelOpen(false)}
          style={{ position: "fixed", inset: 0, zIndex: 130, background: "rgb(2 7 18 / 78%)", display: "grid", placeItems: "center", padding: 24 }}
        >
          <div className="saios-panel" onClick={(e) => e.stopPropagation()} style={{ width: "min(620px, 100%)", gap: 12 }}>
            <div className="saios-panel-head">
              <h3 className="saios-panel-title">云章智能内核 · 自主创作闭环</h3>
              <button type="button" disabled={kernelBusy} onClick={() => setKernelOpen(false)} className="saios-btn-ghost is-sm">关闭</button>
            </div>
            <div style={{ fontSize: 12, color: "var(--saios-muted)" }}>
              输入目标后，智能内核将自动执行：上下文建模 → 自主规划 → 生图 → VLM 质量反思 → 受控修正 → 落盘可编辑工程（上限 2 次生图）。
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <input
                className="saios-input"
                style={{ flex: 1 }}
                value={kernelGoal}
                onChange={(e) => setKernelGoal(e.target.value)}
                placeholder="如：为新品东方茶韵香水设计一张高级极简海报"
              />
              {kernelBusy ? (
                <button type="button" className="saios-btn-ghost is-danger is-sm" onClick={() => kernelAbortRef.current?.abort()}>
                  停止执行
                </button>
              ) : (
                <button type="button" disabled={!kernelGoal.trim()} className="saios-btn-primary is-sm" onClick={() => void handleRunKernel()}>
                  开始自主执行
                </button>
              )}
            </div>
            {kernelTraces.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {kernelTraces.map((t) => (
                  <div key={t.id} className="saios-subcard" style={{ padding: "6px 10px", flexDirection: "row", justifyContent: "space-between", alignItems: "center", fontSize: 12 }}>
                    <div>
                      <strong>{t.label}</strong>
                      <span style={{ marginLeft: 8, color: "var(--saios-muted)" }}>{t.detail}</span>
                    </div>
                    <span style={{ color: t.status === "failed" ? "#ff9eb0" : t.status === "done" ? "var(--saios-cyan)" : "#ffbe7b" }}>
                      {t.status}{t.durationMs != null ? ` (${t.durationMs}ms)` : ""}
                    </span>
                  </div>
                ))}
              </div>
            )}
            {kernelMemories.length > 0 && (
              <div style={{ borderTop: "1px solid var(--saios-line)", paddingTop: 8, display: "flex", flexDirection: "column", gap: 4 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 11.5, color: "var(--saios-muted)" }}>
                  <span>长期记忆与经验 ({kernelMemories.length})</span>
                  <button
                    type="button"
                    className="saios-btn-ghost is-sm"
                    onClick={() => void creativeRuntime.memory.prune().then(() => void refreshIndexes())}
                  >
                    清理过期
                  </button>
                </div>
                {kernelMemories.slice(0, 4).map((m) => (
                  <div key={m.id} className="saios-subcard" style={{ padding: "4px 8px", flexDirection: "row", justifyContent: "space-between", alignItems: "center", fontSize: 11.5 }}>
                    <span>
                      [{m.source === "user_confirmed" ? "用户确认" : "AI经验"}] {m.key}：{m.value}
                    </span>
                    <button
                      type="button"
                      className="saios-btn-ghost is-sm is-danger"
                      onClick={() => void creativeRuntime.memory.forget(m.id).then(() => void refreshIndexes())}
                    >
                      遗忘
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {schemeOpen && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={() => setSchemeOpen(false)}
          style={{ position: "fixed", inset: 0, zIndex: 130, background: "rgb(2 7 18 / 78%)", display: "grid", placeItems: "center", padding: 24 }}
        >
          <div className="saios-panel" onClick={(e) => e.stopPropagation()} style={{ width: "min(680px, 100%)", gap: 12 }}>
            <div className="saios-panel-head">
              <h3 className="saios-panel-title">智能多方案视觉策划</h3>
              <button type="button" onClick={() => setSchemeOpen(false)} className="saios-btn-ghost is-sm">关闭</button>
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <input
                className="saios-input"
                style={{ flex: 1 }}
                value={schemeGoal}
                onChange={(e) => setSchemeGoal(e.target.value)}
                placeholder="输入创作目标，如：高端香水新品发布海报"
              />
              <button
                type="button"
                disabled={schemeBusy || !schemeGoal.trim()}
                className="saios-btn-primary is-sm"
                onClick={() => {
                  setSchemeBusy(true);
                  setError("");
                  void generateThreeSchemes(schemeGoal.trim(), activeCollection?.specJson)
                    .then((res) => {
                      if (res.length === 0) setError("未能解析出视觉方案，请重试");
                      setSchemes(res);
                    })
                    .catch((err) => setError(String(err)))
                    .finally(() => setSchemeBusy(false));
                }}
              >
                {schemeBusy ? "策划中…" : "生成 3 套方案"}
              </button>
            </div>
            {schemes.length > 0 && (
              <div className="saios-grid-3" style={{ gap: 10 }}>
                {schemes.map((s) => (
                  <div key={s.id} className="saios-subcard" style={{ padding: 10, gap: 6 }}>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>{s.name}</div>
                    <div style={{ fontSize: 11, color: "var(--saios-cyan)" }}>{s.style}</div>
                    <div style={{ fontSize: 11.5 }}>{s.headline}</div>
                    <div style={{ fontSize: 11, color: "var(--saios-muted)" }}>{s.subheadline}</div>
                    <button
                      type="button"
                      disabled={schemeBusy}
                      className="saios-btn-primary is-sm"
                      onClick={() => void handleApplyScheme(s)}
                    >
                      采纳并生成工程
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
