/**
 * 拟人助理面板（M1）：应用级挂载，悬浮在右下角，不随页面切换卸载。
 *
 * 当前能做的闭环：选图 → 选导出位置 → 生成 3 步计划 → 确认 → 执行（出图/合成/导出）
 * → 审计列表。诚实边界：还没有麦克风与自然语言理解（下一轮），所以入口是按钮不是语音；
 * 画布/Harness 技能的执行也会明确报「尚未接线」。
 */
import { useEffect, useRef, useState } from "react";

import { pickImage, pickSavePath, pathExists, dirExists, desktopPath, assetUrl, openPath, fileSize } from "../../lib/api-files";
import { inTauri } from "../../lib/api-base";
import { readText } from "../../lib/api-files";
import { describeSourceImageSize, isSourceImageTooLarge } from "../../lib/assistant/source-image";
import { chatComplete } from "../../lib/api-chat";
import { modelProviders, providerState } from "../../lib/api-models";
import { readinessOf, type AssistantReadiness } from "../../lib/assistant/readiness";
import { skillContract } from "../../lib/assistant/skills";
import { appendAudit, auditPath, parseAudit } from "../../lib/assistant/audit";
import { auditMatches } from "../../lib/assistant/audit-format";
import type { ExecutorDeps } from "../../lib/assistant/executors";
import { applyCanvasOps as applyCanvasOpsBridge } from "../../lib/assistant/canvas-bridge";
import { parseIntentWithModel } from "../../lib/assistant/intent-model";
import { effectiveSources, planCanvasOrganize, planVariantsExport, variantPrompt } from "../../lib/assistant/skills";
import { createRealDeps } from "../../lib/assistant/real-deps";
import {
  emptyPreferences,
  formatSavedAt,
  MAX_VOICE_LENGTH,
  mergePreferences,
  type AssistantPreferences,
  type AvatarStyle,
} from "../../lib/assistant/preferences";
import {
  canRetry,
  describeFailure,
  makeVoiceFailure,
  nextVoiceFailure,
  type VoiceFailure,
} from "../../lib/assistant/voice-retry";
import { loadPreferences, savePreferences } from "../../lib/assistant/preferences-store";
import { AssistantConflictBlock } from "./assistant-conflict-block.component";
import { subscribeOfferedSources } from "../../lib/assistant-bridge";
import {
  deleteTemplate,
  emptyTemplateStore,
  findTemplateMention,
  upsertTemplate,
  type FlowTemplate,
} from "../../lib/assistant/templates";
import { loadTemplates, saveTemplates } from "../../lib/assistant/templates-store";
import { parseSelectionRule, pickByRule } from "../../lib/assistant/selection-rules";
import {
  describeMic,
  micFromEnvironment,
  type MicAvailability,
} from "../../lib/assistant/voice-mime";
import { avatarMood, type AvatarMood } from "../../lib/assistant/avatar";
import type { AssistantPhase, AuditEntry } from "../../lib/assistant/session";
import { loadSessionSnapshot, saveSessionSnapshot } from "../../lib/assistant/session-store";
import {
  beginRecording,
  recordingSupported,
  speakText,
  transcribeRecording,
  type Recorder,
} from "../../lib/assistant/voice-port";
import { useAssistant } from "../../hooks/use-assistant.hook";

/** 每个形象状态一张嘴：形状不同，用户一眼能看出当前在干什么。 */
const MOUTH: Record<AvatarMood, string> = {
  idle: "M15 25 q5 3 10 0",
  listening: "M15 24 q5 4 10 0",
  busy: "M16 26 h8",
  waiting: "M15 25 q5 2 10 0",
  executing: "M16 25 h8",
  paused: "M16 26 h8",
  done: "M14 24 q6 6 12 0",
  failed: "M16 27 q4 -3 8 0",
};

const PHASE_LABEL: Record<AssistantPhase, string> = {
  idle: "待机",
  listening: "聆听中",
  transcribing: "转写中",
  understanding: "理解中",
  thinking: "思考中",
  planning: "整理计划",
  clarification: "等你补充",
  "awaiting-confirm": "等你确认",
  executing: "执行中",
  verifying: "核对产物",
  selecting: "等你挑选",
  paused: "已暂停",
  cancelling: "正在取消",
  cancelled: "已取消",
  speaking: "播报中",
  done: "已完成",
  recoverable: "可恢复",
  error: "出错了",
};

const RISK_LABEL: Record<string, string> = {
  read: "只读",
  write: "写入",
  destructive: "危险",
};

const RISK_CLASS: Record<string, string> = {
  read: "text-fg-muted border-hairline",
  write: "text-brand border-brand/40",
  destructive: "text-rose-500 border-rose-400/50",
};

/**
 * 只有这些阶段的回复才朗读。过程中的状态文案（「正在转写录音…」「正在理解…」）不念：
 * 真机踩过，开了朗读后连状态提示都会被念出来，吵而且没信息量。
 * 放在模块级：内容恒定，effect 不必把它列进依赖（否则每渲染都换新 Set，白跑一遍）。
 */
const SPEAKABLE_PHASES = new Set([
  "idle",
  "clarification",
  "awaiting-confirm",
  "done",
  "failed",
  "cancelled",
  "recoverable",
]);

export function AssistantPanel({ hideLauncher = false }: { hideLauncher?: boolean } = {}) {
  const { state, runtime } = useAssistant();
  const [open, setOpen] = useState(false);
  // The image workspace opens this existing assistant from an explicit toolbar action.
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener("yuncai:open-assistant", show);
    return () => window.removeEventListener("yuncai:open-assistant", show);
  }, []);
  const [note, setNote] = useState<string | null>(null);
  const [showAudit, setShowAudit] = useState(false);
  const [source, setSource] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [recorder, setRecorder] = useState<Recorder | null>(null);
  // 面板卸载时把麦克风放掉：否则切页/关窗后录音流还开着（指示器不灭）。
  const recorderRef = useRef<Recorder | null>(null);
  useEffect(() => {
    recorderRef.current = recorder;
  }, [recorder]);
  useEffect(() => {
    return () => {
      recorderRef.current?.cancel();
      recorderRef.current = null;
    };
  }, []);
  const [speakEnabled, setSpeakEnabled] = useState(false);
  const [listening, setListening] = useState(false);
  const [history, setHistory] = useState<AuditEntry[]>([]);
  const [pickedState, setPickedState] = useState<{ stepId: string | undefined; paths: string[] }>({
    stepId: undefined,
    paths: [],
  });
  const picked = pickedState.stepId === state.selection?.stepId ? pickedState.paths : [];
  const [prefs, setPrefs] = useState<AssistantPreferences | null>(null);
  const [voiceFailure, setVoiceFailure] = useState<VoiceFailure | null>(null);
  const [mic, setMic] = useState<MicAvailability>("unknown");
  /** 流程模板（用户起名的计划参数集；seam/E2E 也读 ref，避免闭包过期）。 */
  const [templates, setTemplates] = useState<FlowTemplate[]>([]);
  const templatesRef = useRef<FlowTemplate[]>([]);
  /** 模板列表的唯一更新口：ref 同步写（seam 注入后立刻可用），state 跟随渲染。 */
  const updateTemplates = (list: FlowTemplate[]) => {
    templatesRef.current = list;
    setTemplates(list);
  };
  const [templateId, setTemplateId] = useState("");
  const [templateName, setTemplateName] = useState("");
  /** 自动挑选规则输入（M2-3）：显式给规则才挑，规则+命中进审计。 */
  const [autoRule, setAutoRule] = useState("");
  /** 审计检索过滤词（taskId/类型/文本子串；空=全量）。 */
  const [auditFilter, setAuditFilter] = useState("");
  /** 语音服务是否已配置（只读查询；null = 还没查到/非桌面端）。 */
  const [speechReady, setSpeechReady] = useState<boolean | null>(null);
  const [imageReadiness, setImageReadiness] = useState<AssistantReadiness | null>(null);

  // 只读查询：有没有可用的语音服务。没有就提前说明「转写/朗读会失败」，别等录完才报错。
  useEffect(() => {
    let alive = true;
    void (async () => {
      const state = await modelProviders();
      if (!alive || !state) return;
      // 媒体桥本身是真实出图通道：连上了就不该提示「走演示占位图」。
      const bridge = await providerState();
      if (!alive) return;
      // 语音未配就关掉朗读；出图未配就明说「走演示占位图」（不冒充模型结果）。
      const ready = readinessOf({
        providers: state.providers,
        bridgeConnected: bridge?.connected === true,
      });
      setSpeechReady(ready.speech !== "missing");
      setImageReadiness(ready);
    })();
    return () => {
      alive = false;
    };
  }, []);

  const canSpeak = speechReady !== false;
  const effectiveSpeakEnabled = canSpeak && speakEnabled;

  // 只读探测：有没有录音接口、权限到哪一步；不触发录音、不申请权限。
  useEffect(() => {
    let alive = true;
    void (async () => {
      const media = typeof navigator !== "undefined" ? navigator.mediaDevices : undefined;
      const hasApi = !!media?.getUserMedia;
      let permission: string | undefined;
      try {
        const query = navigator.permissions?.query as unknown as
          | ((descriptor: { name: string }) => Promise<{ state: string }>)
          | undefined;
        permission = (await query?.({ name: "microphone" }))?.state;
      } catch {
        permission = undefined;
      }
      if (alive) setMic(micFromEnvironment(hasApi, permission));
    })();
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    const ctrl = new AbortController();
    void (async () => {
      const loaded = await loadPreferences();
      if (!ctrl.signal.aborted && loaded) setPrefs(loaded);
      // 模板读不到就空着用（不阻塞面板）；坏数据由 parse 层拒绝。
      const tpl = await loadTemplates();
      if (!ctrl.signal.aborted) updateTemplates(tpl?.templates ?? []);
    })();
    return () => {
      ctrl.abort();
    };
  }, []);

  /** 应用模板：按模板参数重建计划（引用图/导出路径沿用当前计划），等用户重新确认。
   *  读 runtime.getState() 而非 React state：seam/E2E 闭包里也永远拿到新鲜计划。 */
  const applyTemplateById = (id: string): boolean => {
    const template = templatesRef.current.find((item) => item.id === id);
    const plan = runtime.getState().plan;
    if (!template || !plan) return false;
    const sourceStep = plan.items.find(
      (item) => item.skill === "image.generate" || item.skill === "image.edit",
    );
    const exportStep = plan.items.find((item) => item.skill === "file.export");
    const created = runtime.planCreativeShort({
      sourceImage: String(sourceStep?.args.sourceImage ?? ""),
      exportPath: String(exportStep?.args.path ?? ""),
      seconds: template.seconds,
      variants: template.variants,
      pick: template.pick,
      title: template.title ?? "",
    });
    return created !== null;
  };

  /** 把当前计划的参数整份存成模板（同名=更新；删模板不碰历史与审计）。 */
  const saveCurrentAsTemplate = async (rawName: string) => {
    const plan = runtime.getState().plan;
    const name = rawName.trim();
    if (!plan) return "当前没有计划可存";
    if (!name) return "先填模板名（≤20 字）";
    const sourceStep = plan.items.find(
      (item) => item.skill === "image.generate" || item.skill === "image.edit",
    );
    const composeStep = plan.items.find((item) => item.skill === "video.compose");
    // 从盘上读最新再改；盘读不到（浏览器/权限）回退内存列表——不把内存态悄悄清空。
    const disk = await loadTemplates();
    const current =
      disk ?? { ...emptyTemplateStore(), templates: templatesRef.current };
    const existed = current.templates.some((item) => item.name === name);
    const result = upsertTemplate(current, {
      name,
      seconds: Number(composeStep?.args.seconds ?? 15),
      variants: Number(sourceStep?.args.count ?? 4),
      pick: Number(composeStep?.args.pick ?? 3),
      title: String(composeStep?.args.title ?? "").trim() || undefined,
    });
    if (!result.ok) return result.reason ?? "模板没能保存";
    const saved = await saveTemplates(result.store);
    updateTemplates(result.store.templates);
    setTemplateName("");
    return saved ? `模板「${name}」已保存${existed ? "（同名已更新）" : ""}` : "模板没能写盘（权限或磁盘问题），本次只在内存生效";
  };

  /** 删除模板：只删这条记忆；历史作品、审计、产物一概不碰。 */
  const deleteTemplateById = async (id: string) => {
    if (!id) return "先选要删的模板";
    const current = (await loadTemplates()) ?? emptyTemplateStore();
    const next = deleteTemplate(current, id);
    const saved = await saveTemplates(next);
    updateTemplates(next.templates);
    setTemplateId("");
    return saved
      ? "模板已删除（只删记忆，不碰历史与审计）"
      : "模板没能写盘（权限或磁盘问题），本次只在内存删除";
  };

  /** 改一项偏好：合并 → 落盘 → 更新界面（失败也保留内存值并提示）。 */
  const patchPrefs = async (patch: {
    seconds?: number | null;
    variants?: number | null;
    exportDir?: string | null;
    name?: string | null;
    voice?: string | null;
    avatar?: AvatarStyle | null;
  }) => {
    const base = prefs ?? emptyPreferences();
    const next = mergePreferences(base, patch);
    setPrefs(next);
    const saved = await savePreferences(next);
    if (!saved) setNote("偏好没能写盘（权限或磁盘问题），本次仍按新值用");
  };

  const togglePick = (path: string) => {
    const stepId = state.selection?.stepId;
    const limit = state.selection?.limit ?? 3;
    setPickedState((current) => {
      const base = current.stepId === stepId ? current.paths : [];
      if (base.includes(path)) return { stepId, paths: base.filter((item) => item !== path) };
      if (base.length >= limit) return { stepId, paths: base };
      return { stepId, paths: [...base, path] };
    });
  };

  useEffect(() => {
    // 幂等：真实依赖 + 审计落盘 + 会话快照（任务状态不因切页/重启丢）。
    runtime.configure({
      deps: createRealDeps(),
      audit: appendAudit,
      onAuditError: (message) => setNote(`审计没写进去：${message.slice(0, 80)}`),
      onPersistError: (message) => setNote(`任务快照没写进去（重启可能恢复不了）：${message.slice(0, 60)}`),
      persist: saveSessionSnapshot,
      restore: loadSessionSnapshot,
      persistDebounceMs: 400,
    });
    void runtime.activate();
  }, [runtime]);

  // 读上次运行的审计（「随时查看任务记录」）：读不到不影响使用，也不弹错。
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const path = await auditPath();
        const text = await readText(path);
        if (!alive) return;
        setHistory(parseAudit(text).slice(-40).reverse());
      } catch {
        // 审计只是辅助证据，读失败静默。
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  const templateActionsRef = useRef({
    applyTemplateById,
    saveCurrentAsTemplate,
    deleteTemplateById,
  });
  useEffect(() => {
    templateActionsRef.current = {
      applyTemplateById,
      saveCurrentAsTemplate,
      deleteTemplateById,
    };
  });

  // 回归缝（仅 ?assistant-e2e=1）：注入假依赖并直接驱动运行时，不请求任何真实服务。
  useEffect(() => {
    if (!new URLSearchParams(window.location.search).has("assistant-e2e")) return;
    const counters = { submit: 0, render: 0 };
    const makeDeps = (mode: "ok" | "fail" | "conflict"): ExecutorDeps => ({
      submitJob: async () => {
        counters.submit += 1;
        return ["job-1", "job-2"];
      },
      queryJobs: async (ids) =>
        ids.map((id) => ({
          id,
          found: true,
          job: {
            id,
            status: mode === "ok" ? "完成" : "失败",
            resultPath: mode === "ok" ? `C:\\fake\\${id}.png` : null,
            message: mode === "fail" ? "假服务失败" : null,
          },
          note: null,
        })),
      renderVideo: async () => {
        counters.render += 1;
        return { path: "C:\\fake\\short.mp4" };
      },
      // conflict 模式：导出目标「已存在」，用来验证单步覆盖确认的界面。
      saveAs: async (_source, target) => target ?? null,
      // 画布操作委托真实桥：画布页开着就真的执行（E2E 才能验证摘要/undo），没开则如实报错。
      applyCanvasOps: (board, ops) => applyCanvasOpsBridge(board, ops),
      harnessStatus: async () => ({ runs: 1 }),
      harnessRun: async () => ({}),
      sleep: async () => {},
      now: () => 0,
    });
    (window as unknown as Record<string, unknown>).__assistantE2E = {
      // conflict 模式：只在这个模式下给 pathExists（导出目标被视为已存在），
      // ok/fail 模式保持「不核验文件」，避免假路径被判成产物缺失。
      fake: (mode: "ok" | "fail" | "conflict") =>
        runtime.configure({
          deps:
            mode === "conflict"
              ? { ...makeDeps("ok"), pathExists: async (paths) => paths.map(() => true) }
              : makeDeps(mode),
        }),
      plan: (input: { sourceImage: string; exportPath: string }) => runtime.planCreativeShort(input),
      planVariantsExport: (input: { sourceImage: string; count?: number; exportPath: string }) =>
        runtime.plan(planVariantsExport(input)),
      state: () => runtime.getState(),
      confirm: () => runtime.confirm(),
      choose: (paths: string[]) => runtime.choose(paths),
      retry: () => runtime.retryFailedStep(),
      confirmOverwrite: () => runtime.confirmOverwrite(),
      rejectOverwrite: () => runtime.rejectOverwrite(),
      updateArgs: (stepId: string, patch: Record<string, unknown>) =>
        runtime.updatePlanArgs(stepId, patch),
      // 浏览器 E2E 用：模拟一次转写失败，验证「保留录音 + 重试/改用文字」界面。
      voiceFailure: (message = "模拟转写失败") =>
        setVoiceFailure(
          makeVoiceFailure({ base64: "", mime: "audio/webm" }, new Error(message)),
        ),
      reject: () => runtime.reject(),
      stats: () => ({ ...counters }),
      resetStats: () => {
        counters.submit = 0;
        counters.render = 0;
      },
      cancel: () => runtime.cancel(),
      // 流程模板 E2E：浏览器端 templates-store 走不到 Tauri，直接操作内存态。
      templates: () => templatesRef.current,
      setTemplates: (list: FlowTemplate[]) => updateTemplates(list),
      applyTemplateById: (id: string) => templateActionsRef.current.applyTemplateById(id),
      saveTemplate: (name: string) => templateActionsRef.current.saveCurrentAsTemplate(name),
      deleteTemplateById: (id: string) => templateActionsRef.current.deleteTemplateById(id),
    };
  }, [runtime]);

  /**
   * 选一张参考图并当场量大小（Q6-b）。
   * - 用户取消 → null；
   * - 超过 20MB → 返回错误文案（**不采用**这张图，避免执行到 kernel 才被拒）；
   * - 大小未知（浏览器预览 / 读不到）→ 放行，由 kernel 在执行时兜底。
   */
  const pickSourceImage = async (): Promise<{ path: string } | { error: string } | null> => {
    // 这道边界永不抛错：选图/量大小失败都折成 { error }，让 6 个调用点统一如实提示。
    // （以前某处抛错时，按钮看起来完全没反应。）
    try {
      const picked = await pickImage();
      if (!picked) return null;
      const bytes = await fileSize(picked);
      if (isSourceImageTooLarge(bytes)) {
        return { error: describeSourceImageSize(bytes) ?? "这张图太大，换一张小一点的。" };
      }
      return { path: picked };
    } catch (error) {
      return { error: `选图失败：${String(error).slice(0, 60)}` };
    }
  };

  /**
   * 改计划参数：被拒时如实说，不静默吞（例如用户正在编辑输入框，计划已经进入执行）。
   * 字段级校验问题由计划卡片自己显示，这里只在「整次改动没生效」时提示。
   */
  const patchPlanArgs = (stepId: string, patch: Record<string, unknown>) => {
    const result = runtime.updatePlanArgs(stepId, patch);
    if (!result.ok) setNote(result.reason ?? "这次改动没生效（计划状态已变）");
  };

  /** 计划步骤的参考图列表（sourceImages 数组优先、sourceImage 兜底，去重保序）。 */
  const sourcesOf = (item: { args: Record<string, unknown> }): string[] =>
    effectiveSources(item.args);

  const startShort = async () => {
    setNote(null);
    // 正在跑/暂停/取消中再开新任务会覆盖当前计划，先让用户等或取消。
    if (busy || state.phase === "cancelling") {
      setNote("当前任务还在进行：先等它跑完，或点「取消」再开新任务。");
      return;
    }
    try {
      const pickedSource = await pickSourceImage();
      if (!pickedSource) {
        setNote("没有选图片");
        return;
      }
      if ("error" in pickedSource) {
        setNote(pickedSource.error);
        return;
      }
      const source = pickedSource.path;
      // 有「默认导出目录」就按它拼（用户自己保存的偏好）；没有才弹保存框。
      const target = prefs?.exportDir
        ? `${prefs.exportDir.replace(/[\\/]+$/, "")}\\云章短片.mp4`
        : await pickSavePath("短片.mp4", ["mp4"]);
      if (!target) {
        setNote("没有选导出位置");
        return;
      }
      // 用户在保存框里选的位置顺便记成默认导出目录（长期偏好可一键清除）。
      if (!prefs?.exportDir) {
        const dir = target.replace(/[\\/][^\\/]*$/, "");
        if (dir) void patchPrefs({ exportDir: dir });
      }
      setSource(source);
      const created = runtime.planCreativeShort({
        sourceImage: source,
        exportPath: target,
        title: "云章短片",
        seconds: prefs?.seconds,
        variants: prefs?.variants,
      });
      setOpen(true);
      // 导出前预检：目录不存在 / 目标已存在都提前说（真正覆盖仍要执行到那一步再单独确认）。
      if (created && inTauri) {
        const dir = target.replace(/[\\/][^\\/]*$/, "");
        const [exists, dirOk] = await Promise.all([
          pathExists([target]),
          dir ? dirExists(dir) : Promise.resolve(true),
        ]);
        if (!dirOk) {
          setNote(`导出目录不存在：${dir}；导到那里会失败（先建目录或换个位置）。`);
        } else if (exists) {
          setNote(`目标已存在：${target}；执行到导出时会单独要求你确认覆盖。`);
        }
      }
    } catch (error) {
      setNote(String(error));
    }
  };

  /** 「生成变体挑一张」（M2-6b 第二种流程形状）：变体 → 挑选门（挑 1 张）→ 导出。 */
  const startVariantsExport = async () => {
    setNote(null);
    if (busy || state.phase === "cancelling") {
      setNote("当前任务还在进行：先等它跑完，或点「取消」再开新任务。");
      return;
    }
    try {
      const pickedSource = await pickSourceImage();
      if (!pickedSource) {
        setNote("没有选图片");
        return;
      }
      if ("error" in pickedSource) {
        setNote(pickedSource.error);
        return;
      }
      const source = pickedSource.path;
      const target = prefs?.exportDir
        ? `${prefs.exportDir.replace(/[\\/]+$/, "")}\\云章变体.png`
        : await pickSavePath("变体.png", ["png"]);
      if (!target) {
        setNote("没有选导出位置");
        return;
      }
      setSource(source);
      runtime.plan(planVariantsExport({ sourceImage: source, count: prefs?.variants, exportPath: target }));
      setOpen(true);
    } catch (error) {
      setNote(String(error));
    }
  };

  /** 一句话入口：规则解析（不是 NLU），缺什么就让用户补什么，认不出就直说。 */
  const sendText = async (override?: string) => {
    try {
      setNote(null);
      // 用户可能在「理解中」点取消：之后这条流程不能再建计划、不能改状态。
      // 注意：解析阶段相位是 understanding（不是 thinking），两个都要算「还在我这一单里」。
      const stillMine = () => {
        const phase = runtime.getState().phase;
        return phase === "thinking" || phase === "understanding";
      };
      // 导出冲突时用户可能直接打字回答（真机踩过：打了「换个位置」被当新请求解析）。
      // 先把「覆盖 / 换个位置」两类回答接回原计划；其它说法照旧走意图解析。
      if (state.phase === "clarification" && state.conflict) {
        const answer = (override ?? text).trim();
        if (/覆盖|替换/.test(answer)) {
          const ok = await runtime.confirmOverwrite();
          if (!ok) setNote("覆盖没能继续");
          setText("");
          return;
        }
        if (/换个|换一个|别处|其它|其他/.test(answer)) {
          const picked = await pickSavePath("短片.mp4", ["mp4"]);
          if (!picked) {
            setNote("没有选导出位置");
            return;
          }
          const ok = await runtime.changeConflictPath(picked);
          if (!ok) setNote("新路径不可用（检查扩展名或目录），位置没改。");
          setText("");
          return;
        }
      }
      if (busy || state.phase === "cancelling") {
        setNote("当前任务还在进行：先等它跑完，或点「取消」再发新请求。");
        return;
      }
      const trimmed = (override ?? text).trim();
      if (!trimmed) {
        setNote("先说一句，比如：用这张图做 15 秒短片，导出到桌面");
        return;
      }
      let currentSource = source;
      // 先记下用户说了什么（transcript + 审计），再让配置的对话模型理解；
      // 失败/没配置就回落规则，并如实提示「按规则理解」。
      runtime.understanding(trimmed);
      // 文字已经进入对话记录；立即清空输入框，后续澄清仍可从 transcript 查看原话。
      // 放在异步解析前，避免「已发送/正在理解」时输入框还留着上一条内容。
      setText("");
      // 文字里直接报模板名（用「名字」做）：**精确同名**才认（含糊不猜），按模板参数出计划。
      const mentioned = findTemplateMention(trimmed, templatesRef.current);
      if (mentioned) {
        if (!currentSource) {
          const pickedSource = await pickSourceImage();
          if (!pickedSource) {
            runtime.clarify("没有选图片：这一步需要一张参考图。");
            setNote("没有选图片");
            return;
          }
          if ("error" in pickedSource) {
            runtime.clarify(pickedSource.error);
            setNote(pickedSource.error);
            return;
          }
          currentSource = pickedSource.path;
          setSource(currentSource);
        }
        const picked = await pickSavePath("短片.mp4", ["mp4"]);
        if (!picked) {
          runtime.clarify("没有选导出位置：导出到哪里你来定。");
          setNote("没有选导出位置");
          return;
        }
      if (!stillMine()) return; // 期间被取消：不继续
        const created = runtime.planCreativeShort({
          sourceImage: currentSource,
          exportPath: picked,
          seconds: mentioned.seconds,
          variants: mentioned.variants,
          pick: mentioned.pick,
          title: mentioned.title ?? "",
        });
        if (!created) {
          runtime.clarify("当前任务还在进行：先等它跑完，或点「取消」再发新请求。");
          setNote("当前任务还在进行：先等它跑完，或点「取消」再发新请求。");
          return;
        }
        setNote(`已按模板「${mentioned.name}」出计划，确认后开始。`);
        setText("");
        setOpen(true);
        return;
      }
      // 「导出到桌面」要靠真实桌面路径：拿不到就让规则层如实说「稍后选保存位置」。
      const desktop = await desktopPath();
      const runIntent = async (sourceImage: string | null) =>
        parseIntentWithModel(
          { text: trimmed, sourceImage, desktopDir: desktop },
          { complete: (prompt, system) => chatComplete(prompt, system) },
        );
      if (!stillMine()) return; // 期间被取消：不继续
      let attempt = await runIntent(currentSource);
      if (attempt.note) setNote(attempt.note);
      let parsed = attempt.intent;
      if (parsed.kind === "unknown") {
        runtime.clarify(parsed.reason);
        setNote(parsed.reason);
        return;
      }
      if (parsed.kind === "incomplete" && parsed.missing.some((item) => item.includes("引用图"))) {
        const pickedSource = await pickSourceImage();
        if (!pickedSource) {
          runtime.clarify("没有选图片：这一步需要一张参考图。");
          setNote("没有选图片");
          return;
        }
        if ("error" in pickedSource) {
          runtime.clarify(pickedSource.error);
          setNote(pickedSource.error);
          return;
        }
        currentSource = pickedSource.path;
        setSource(currentSource);
      if (!stillMine()) return; // 期间被取消：不继续
        attempt = await runIntent(currentSource);
        if (attempt.note) setNote(attempt.note);
        parsed = attempt.intent;
      }
      if (parsed.kind === "unknown") {
        runtime.clarify(parsed.reason);
        setNote(parsed.reason);
        return;
      }
      if (parsed.kind === "canvas-organize") {
        // 画布整理（M2-5 可达性）：单步计划（可撤销、不需确认），当前画布开着才会真的执行。
        const plan = planCanvasOrganize(parsed.ops);
        runtime.plan(plan);
        setText("");
        setOpen(true);
        return;
      }
      let base = parsed.kind === "creative-short" ? parsed.input : null;
      let exportPath = base?.exportPath ?? "";
      if (!exportPath) {
        const picked = await pickSavePath("短片.mp4", ["mp4"]);
        if (!picked) {
          runtime.clarify("没有选导出位置：导出到哪里你来定。");
          setNote("没有选导出位置");
          return;
        }
        exportPath = picked;
      }
      const fallback = { seconds: 15, variants: 4, pick: 3, title: "", pickRule: undefined };
      const inputs = base ?? fallback;
      if (!stillMine()) return; // 期间被取消：不继续
      const created = runtime.planCreativeShort({
        sourceImage: currentSource ?? "",
        exportPath,
        seconds: inputs.seconds,
        variants: inputs.variants,
        pick: inputs.pick,
        title: inputs.title,
        pickRule: inputs.pickRule,
        // 只把原话交给「显式指代」解析（第2张/最后一张）；不用于猜审美。
        referenceHint: trimmed,
      });
      if (!created) {
        // 理解期间任务状态变了（理论上到不了，兜底不静默）。
        runtime.clarify("当前任务还在进行：先等它跑完，或点「取消」再发新请求。");
        setNote("当前任务还在进行：先等它跑完，或点「取消」再发新请求。");
        return;
      }
      setText("");
      setOpen(true);
    } catch (error) {
      // 任何一步抛错都不能让助手停在「理解中」没有出口（真机上踩到过：文件框异常关闭后卡死）。
      const reason = String(error ?? "").slice(0, 80);
      runtime.clarify(`这次没走完（${reason}）：可以再说一次，或直接用面板上的按钮。`);
      setNote(`这次没走完（${reason}）`);
    }
  };

  // 图库多选交接：拿到本地文件后按「多参考图」出计划（助手已支持 sourceImages）。
  useEffect(() => {
    return subscribeOfferedSources((paths) => {
      void (async () => {
        // 只有「真在跑」的相位才拒绝；等待确认/澄清态都能接新计划。
        // 否则用户在图库里点了「带入创作」，助手这边却一声不响（真机踩过）。
        const phase = runtime.getState().phase;
        if (phase === "executing" || phase === "paused" || phase === "cancelling") {
          setNote("当前有任务在进行：等这单跑完再从图库带入。");
          return;
        }
        const target = await pickSavePath("短片.mp4", ["mp4"]);
        if (!target) {
          setNote("没有选导出位置：这批参考图没用上。");
          return;
        }
        const created = runtime.planCreativeShort({
          sourceImage: paths[0],
          sourceImages: paths,
          exportPath: target,
          seconds: prefs?.seconds,
          variants: prefs?.variants,
        });
        if (!created) {
          setNote("没能出计划：当前有任务在进行。");
          return;
        }
        setNote(`已按 ${paths.length} 张参考图出计划，确认后开始。`);
        setOpen(true);
      })();
    });
  }, [prefs?.seconds, prefs?.variants, runtime]);
  const confirm = async () => {
    setNote(null);
    try {
      const started = await runtime.confirm();
      // 返回 false = 状态已经不在「等你确认」了：说出来，别让按钮像没反应。
      if (!started) setNote("这次确认没生效（计划状态可能已经变了）：看一眼计划卡片再试。");
    } catch (error) {
      setNote(String(error));
    }
  };

  const busy = state.phase === "executing" || state.phase === "paused";
  const mood = avatarMood(state.phase);
  const micAvailable = recordingSupported();
  // 「在录」= 有录音对象且在录；只看 listening 会在录音对象丢失后把按钮卡在「结束」。
  const recording = listening && recorder !== null;

  // 播报：reply 变化时朗读一次；失败只提示，不打断状态机。
  // 哪些阶段才念由模块级 SPEAKABLE_PHASES 决定（过程文案不念，真机踩过）。
  const lastSpoken = useRef("");
  useEffect(() => {
    if (!effectiveSpeakEnabled) return;
    if (!SPEAKABLE_PHASES.has(state.phase)) return;
    const line = state.reply.trim();
    if (!line || line === lastSpoken.current) return;
    lastSpoken.current = line;
    void speakText(line, prefs?.voice)
      .then((url) => {
        // 合成成功 ≠ 播出来了：浏览器可能拦自动播放（Electron 里也会）。
        // 这种情况不能静默——否则用户以为朗读坏了，或以为自己在静音。
        const audio = new Audio(url);
        void audio.play().catch((error) => {
          const reason = String(error ?? "").slice(0, 60);
          setNote(`朗读已生成但没能播放（${reason || "浏览器拦了自动播放"}）：点一下页面再试`);
        });
      })
      .catch((error) => setNote(`朗读不可用：${String(error).slice(0, 60)}`));
  }, [state.reply, state.phase, effectiveSpeakEnabled, prefs?.voice]);

  /** 麦克风：按一下开始录，再按一下结束并转写；不可用就如实降级为文字。 */
  const toggleMic = async () => {
    if (busy) return;
    setNote(null);
    if (recorder) {
      setListening(false);
      let clip: Awaited<ReturnType<NonNullable<typeof recorder>["stop"]>> | null = null;
      try {
        clip = await recorder.stop();
      } catch (error) {
        setNote(`录音失败：${String(error).slice(0, 80)}`);
        setRecorder(null);
        return;
      }
      setRecorder(null);
      if (clip.limited) setNote("录音达到 120 秒上限，已自动停止；这段会照常转写。");
      runtime.transcribing();
      try {
        const heard = await transcribeRecording(clip);
        setVoiceFailure(null);
        setText(heard);
        await sendText(heard);
      } catch (error) {
        // 录音保留在本地内存里：可以重试（不重新录），也可以直接打字。
        const failure = makeVoiceFailure(clip, error);
        runtime.transcribeFailed(describeFailure(failure));
        setVoiceFailure(failure);
      }
      return;
    }
    try {
      const started = await beginRecording();
      setRecorder(started);
      setListening(true);
      // 真的拿到麦克风了才把自检状态改成「已授权」——不靠猜。
      setMic(micFromEnvironment(true, "granted"));
    } catch (error) {
      setListening(false);
      setMic(micFromEnvironment(true, "denied"));
      setNote(`麦克风不可用，已降级为文字输入：${String(error).slice(0, 80)}`);
    }
  };

  /** 用保留的录音重试转写；失败就累计次数（上限见 voice-retry.ts）。 */
  const retryTranscribe = async () => {
    if (!voiceFailure || !canRetry(voiceFailure) || busy) return;
    setNote("正在重试转写…");
    runtime.transcribing();
    try {
      const heard = await transcribeRecording(voiceFailure.recording);
      setVoiceFailure(null);
      setNote(null);
      setText(heard);
      await sendText(heard);
    } catch (error) {
      const next = nextVoiceFailure(voiceFailure, error);
      runtime.transcribeFailed(describeFailure(next));
      setVoiceFailure(next);
      setNote(describeFailure(next));
    }
  };

  const discardRecording = () => {
    setVoiceFailure(null);
    setNote("已放弃这段录音，直接打字即可。");
  };

  /**
   * 收起面板时把麦克风放掉。
   * 收起只卸载内层 UI（外层组件还活着），所以卸载 effect 不会触发——不收这里，
   * 面板看着关了、录音流还开着，系统麦克风指示器也不灭。
   */
  const closePanel = () => {
    recorderRef.current?.cancel();
    recorderRef.current = null;
    setRecorder(null);
    setListening(false);
    setOpen(false);
  };

  // 自愈（渲染期推导，不写回 state）：录音对象没了就别再显示「结束」，否则按钮点了没反应。

  return (
    <>
      <button
        type="button"
        onClick={() => (open ? closePanel() : setOpen(true))}
        className="fixed bottom-20 right-4 z-40 flex h-11 items-center gap-2 rounded-full border border-hairline bg-surface px-4 text-[12px] text-fg shadow-lg hover:border-brand/50"
        data-assistant-toggle
        hidden={hideLauncher}
        style={hideLauncher ? { display: "none" } : undefined}
        title="拟人助理（M1）"
      >
        <span
          className={`inline-block h-2.5 w-2.5 rounded-full ${
            state.phase === "error"
              ? "bg-rose-500"
              : busy
                ? "bg-emerald-500"
                : state.phase === "awaiting-confirm"
                  ? "bg-amber-500"
                  : "bg-fg-muted"
          }`}
        />
        助理 · {PHASE_LABEL[state.phase]}
      </button>

      {open && (
        <aside
          className="fixed bottom-34 right-4 z-40 flex max-h-[70vh] w-[360px] flex-col rounded-xl border border-hairline bg-surface shadow-2xl"
          data-assistant-panel
        >
          <header className="flex items-center gap-2 border-b border-hairline px-3 py-2">
            <svg
              viewBox="0 0 40 40"
              className={`h-9 w-9 shrink-0 ${prefs?.avatar === "ink" ? "text-fg" : "text-brand"}`}
              aria-hidden
              data-assistant-avatar-mood={mood}
            >
              <circle
                cx="20"
                cy="20"
                r="18"
                fill="currentColor"
                className={`opacity-15 ${mood === "listening" ? "animate-pulse" : ""}`}
              />
              <circle
                cx="20"
                cy="20"
                r="18"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                className="opacity-60"
              />
              {mood === "paused" || mood === "failed" ? (
                <path
                  d="M12 17h5M23 17h5"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  fill="none"
                />
              ) : (
                <>
                  <circle cx="14.5" cy="17" r="2" fill="currentColor" />
                  <circle cx="25.5" cy="17" r="2" fill="currentColor" />
                </>
              )}
              <path
                d={MOUTH[mood]}
                stroke="currentColor"
                strokeWidth="1.6"
                fill="none"
                strokeLinecap="round"
              />
              {mood === "executing" && (
                <circle cx="34" cy="7" r="2" fill="currentColor" className="animate-ping" />
              )}
            </svg>
            <div className="min-w-0 flex-1">
              <p className="text-[13px] font-medium text-fg">{prefs?.name ?? "云章助理"}</p>
              <p className="text-[11px] text-fg-muted">{PHASE_LABEL[state.phase]} · M1</p>
            </div>
            <button type="button" className="text-[11px] text-fg-muted hover:text-fg" onClick={closePanel}>
              收起
            </button>
          </header>

          <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-3 py-2">
            {state.transcript && (
              <p className="text-[12px] text-fg">
                <span className="text-fg-muted">你说：</span>
                {state.transcript}
              </p>
            )}
            {state.reply && <p className="text-[12px] text-fg">{state.reply}</p>}
            {state.error && <p className="text-[12px] text-rose-500">{state.error}</p>}
            {note && <p className="text-[12px] text-amber-600">{note}</p>}

            {state.plan && (
              <ol className="space-y-1.5" data-assistant-plan>
                {state.plan.items.map((item) => (
                  <li key={item.id} className="rounded-lg border border-hairline px-2 py-1.5">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[11px] text-fg-muted">{item.id}</span>
                      <span className="flex-1 truncate text-[12px] text-fg">{item.title}</span>
                      <span className={`rounded border px-1 text-[10px] ${RISK_CLASS[item.risk]}`}>
                        {RISK_LABEL[item.risk]}
                      </span>
                    </div>
                    {item.summary && <p className="mt-0.5 text-[11px] text-fg-muted">{item.summary}</p>}
                    {item.estimate && (
                      <p className="mt-0.5 text-[10px] text-fg-muted">预计：{item.estimate}</p>
                    )}
                    {item.affects.length > 0 && (
                      <p className="mt-0.5 text-[10px] text-fg-muted">影响：{item.affects.join("；")}</p>
                    )}
                    {(skillContract(item.skill)?.successCriteria?.length ?? 0) > 0 && (
                      <p className="mt-0.5 text-[10px] text-fg-muted" data-assistant-criteria>
                        完成条件：{skillContract(item.skill)?.successCriteria.join("；")}
                      </p>
                    )}
                    {item.problems.length > 0 && (
                      <p className="mt-0.5 text-[10px] text-rose-500">问题：{item.problems.join("；")}</p>
                    )}
                    {(state.phase === "awaiting-confirm" || state.phase === "clarification") && (
                      <div className="mt-1 space-y-1 border-t border-hairline pt-1">
                        {(item.skill === "image.edit" || item.skill === "image.generate") && (
                          <>
                            <label className="flex items-center gap-1 text-[10px] text-fg-muted">
                              张数
                              <input
                                type="number"
                                min={1}
                                max={8}
                                defaultValue={String(item.args.count ?? 4)}
                                onBlur={(event) =>
                                  patchPlanArgs(item.id, { count: Number(event.target.value) })
                                }
                                className="w-14 rounded border border-hairline bg-transparent px-1 py-0.5 text-[11px] text-fg"
                                data-assistant-arg-count
                              />
                            </label>
                            <div className="space-y-0.5">
                              {sourcesOf(item).map((src, index) => (
                                <div
                                  key={src}
                                  className="flex items-center gap-1 text-[10px] text-fg-muted"
                                >
                                  <span className="truncate flex-1" title={src}>
                                    参考图 {index + 1}：{src.split(/[\\/]/).pop()}
                                  </span>
                                  <button
                                    type="button"
                                    {...(index === 0 ? { "data-assistant-change-source": "" } : {})}
                                    onClick={async () => {
                                      const picked = await pickSourceImage();
                                      if (!picked) {
                                        setNote("没有选图片");
                                        return;
                                      }
                                      if ("error" in picked) {
                                        setNote(picked.error);
                                        return;
                                      }
                                      // 显式换第 N 张：整表替换（updatePlanArgs 统一语义 + 版本+1）。
                                      const list = [...sourcesOf(item)];
                                      list[index] = picked.path;
                                      // 顺序变了就同步提示词：否则模型不知道「第几张是哪张」（M2-4 指代消歧）。
                                      patchPlanArgs(item.id, {
                                        sourceImages: list,
                                        // 原话里若说过「第2张」，加/换/删之后仍按它标注重点（不猜别的）。
                                        prompt: variantPrompt(list, String(item.args.referenceHint ?? "")),
                                      });
                                    }}
                                    className="shrink-0 text-brand"
                                  >
                                    换
                                  </button>
                                  {sourcesOf(item).length > 1 && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        const list = sourcesOf(item).filter((_, i) => i !== index);
                                        // 顺序变了就同步提示词：否则模型不知道「第几张是哪张」（M2-4 指代消歧）。
                                        patchPlanArgs(item.id, {
                                          sourceImages: list,
                                          // 原话里若说过「第2张」，加/换/删之后仍按它标注重点（不猜别的）。
                                          prompt: variantPrompt(list, String(item.args.referenceHint ?? "")),
                                        });
                                      }}
                                      className="shrink-0 text-fg-muted hover:text-rose-500"
                                      data-assistant-remove-source
                                    >
                                      删
                                    </button>
                                  )}
                                </div>
                              ))}
                              {sourcesOf(item).length < 4 && (
                                <button
                                  type="button"
                                  onClick={async () => {
                                    const picked = await pickSourceImage();
                                    if (!picked) {
                                      setNote("没有选图片");
                                      return;
                                    }
                                    if ("error" in picked) {
                                      setNote(picked.error);
                                      return;
                                    }
                                    const list = [...sourcesOf(item), picked.path];
                                    // 顺序变了就同步提示词：否则模型不知道「第几张是哪张」（M2-4 指代消歧）。
                                    patchPlanArgs(item.id, {
                                      sourceImages: list,
                                      // 原话里若说过「第2张」，加/换/删之后仍按它标注重点（不猜别的）。
                                      prompt: variantPrompt(list, String(item.args.referenceHint ?? "")),
                                    });
                                  }}
                                  className="shrink-0 text-brand"
                                  data-assistant-add-source
                                >
                                  再加一张（最多 4）
                                </button>
                              )}
                            </div>
                          </>
                        )}
                        {item.skill === "video.compose" && (
                          <>
                            <label className="flex items-center gap-1 text-[10px] text-fg-muted">
                              秒数
                              <input
                                type="number"
                                min={1}
                                max={60}
                                defaultValue={String(item.args.seconds ?? 15)}
                                onBlur={(event) =>
                                  patchPlanArgs(item.id, {
                                    seconds: Number(event.target.value),
                                  })
                                }
                                className="w-14 rounded border border-hairline bg-transparent px-1 py-0.5 text-[11px] text-fg"
                                data-assistant-arg-seconds
                              />
                            </label>
                            <label className="flex items-center gap-1 text-[10px] text-fg-muted">
                              标题
                              <input
                                type="text"
                                defaultValue={String(item.args.title ?? "")}
                                onBlur={(event) =>
                                  patchPlanArgs(item.id, { title: event.target.value })
                                }
                                className="min-w-0 flex-1 rounded border border-hairline bg-transparent px-1 py-0.5 text-[11px] text-fg"
                                data-assistant-arg-title
                              />
                            </label>
                          </>
                        )}
                        {item.skill === "file.export" && (
                          <label className="flex items-center gap-1 text-[10px] text-fg-muted">
                            导出到
                            <input
                              type="text"
                              defaultValue={String(item.args.path ?? "")}
                              onBlur={(event) =>
                                patchPlanArgs(item.id, { path: event.target.value })
                              }
                              className="min-w-0 flex-1 rounded border border-hairline bg-transparent px-1 py-0.5 text-[11px] text-fg"
                              data-assistant-arg-path
                            />
                          </label>
                        )}
                      </div>
                    )}
                  </li>
                ))}
              </ol>
            )}

            {(state.phase === "awaiting-confirm" || state.phase === "clarification") &&
              state.plan && (
                <div
                  className="space-y-1 rounded-lg border border-hairline p-2"
                  data-assistant-templates
                >
                  <div className="flex items-center gap-1 text-[10px] text-fg-muted">
                    <span className="shrink-0">模板</span>
                    <select
                      value={templateId}
                      onChange={(event) => setTemplateId(event.target.value)}
                      className="min-w-0 flex-1 rounded border border-hairline bg-transparent px-1 py-0.5 text-[11px] text-fg"
                      data-assistant-template-select
                    >
                      <option value="">选择模板…</option>
                      {templates.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.name}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      data-assistant-template-apply
                      onClick={() => {
                        if (!applyTemplateById(templateId)) {
                          setNote("没能应用模板（没选中，或当前任务还在进行）");
                          return;
                        }
                        setNote("已按模板重建计划，确认后开始。");
                      }}
                      className="shrink-0 text-brand"
                    >
                      应用
                    </button>
                    <button
                      type="button"
                      data-assistant-template-delete
                      onClick={() => void deleteTemplateById(templateId).then((message) => setNote(message))}
                      className="shrink-0 text-fg-muted hover:text-rose-500"
                    >
                      删除
                    </button>
                  </div>
                  <div className="flex items-center gap-1 text-[10px] text-fg-muted">
                    <input
                      type="text"
                      value={templateName}
                      onChange={(event) => setTemplateName(event.target.value)}
                      placeholder="把当前参数存为模板（≤20 字）"
                      className="min-w-0 flex-1 rounded border border-hairline bg-transparent px-1 py-0.5 text-[11px] text-fg"
                      data-assistant-template-name
                    />
                    <button
                      type="button"
                      data-assistant-template-save
                      onClick={() =>
                        void saveCurrentAsTemplate(templateName).then((message) => setNote(message))
                      }
                      className="shrink-0 text-brand"
                    >
                      存为模板
                    </button>
                  </div>
                </div>
              )}

            {state.results.length > 0 && (
              <ul className="space-y-1" data-assistant-results>
                {state.results.map((result) => (
                  <li key={result.stepId} className="text-[11px] text-fg-muted">
                    {result.ok ? "✓" : "✗"} {result.stepId} {result.detail}
                  </li>
                ))}
              </ul>
            )}

            {state.artifacts.length > 0 && (
              <div className="space-y-0.5" data-assistant-artifacts>
                <p className="text-[11px] text-fg-muted">产物（可打开核对）：</p>
                {state.artifacts
                  .slice(-3)
                  .reverse()
                  .flatMap((artifact) =>
                    artifact.paths.map((path) => (
                      <div
                        key={`${artifact.stepId}-${path}`}
                        className="flex items-center gap-1 text-[11px]"
                      >
                        {/\.(png|jpe?g|webp)$/i.test(path) && (
                          <img
                            src={assetUrl(path)}
                            alt=""
                            loading="lazy"
                            className="h-8 w-8 shrink-0 rounded border border-hairline object-cover"
                          />
                        )}
                        <span
                          className="flex-1 truncate text-fg"
                          title={`${artifact.stepId}${artifact.detail ? ` · ${artifact.detail}` : ""} · ${path}`}
                        >
                          {artifact.stepId} · {path.split(/[\\/]/).pop()}
                        </span>
                        <button
                          type="button"
                          onClick={async () => {
                            // 文件被移动/删除时「打开」会失败：要说出来，别像没点到。
                            try {
                              await openPath(path);
                            } catch (error) {
                              setNote(`打不开这个文件：${String(error).slice(0, 60)}`);
                            }
                          }}
                          className="shrink-0 text-brand"
                        >
                          打开
                        </button>
                      </div>
                    )),
                  )}
              </div>
            )}

            {state.phase === "selecting" && state.selection && (
              <div className="rounded-lg border border-hairline p-2" data-assistant-selection>
                <p className="text-[11px] text-fg-muted">
                  挑 1–{state.selection.limit} 个继续（不挑就不会往下合成）：
                </p>
                <div className="mt-1 grid grid-cols-3 gap-1">
                  {state.selection.candidates.map((path) => {
                    const active = picked.includes(path);
                    return (
                      <button
                        key={path}
                        type="button"
                        onClick={() => togglePick(path)}
                        title={path}
                        className={`relative overflow-hidden rounded border ${
                          active ? "border-brand" : "border-hairline"
                        }`}
                        data-assistant-candidate={path}
                      >
                        <img src={assetUrl(path)} alt="" className="h-16 w-full object-cover" />
                        {active && (
                          <span className="absolute right-0.5 top-0.5 rounded bg-brand px-1 text-[9px] text-white">
                            选
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
                <div className="mt-1 flex items-center gap-1">
                  <button
                    type="button"
                    disabled={picked.length === 0 || picked.length > state.selection.limit}
                    onClick={() => {
                      // 选择失败必须说出来：静默清空勾选会让人以为「点了没反应」。
                      if (!runtime.choose(picked)) {
                        setNote("这次选择没生效（计划状态可能已经变了）：请重新挑一次。");
                        return;
                      }
                      setPicked([]);
                    }}
                    className="rounded-md bg-brand px-2 py-1 text-[11px] text-white disabled:opacity-50"
                    data-assistant-use-selection
                  >
                    用这 {picked.length} 张继续
                  </button>
                  {/* 自动挑（M2-3）：用户显式给规则才挑，规则与命中进审计；认不出/没命中不硬凑。 */}
                  <div className="flex items-center gap-1 text-[10px] text-fg-muted" data-assistant-autopick>
                    <input
                      type="text"
                      value={autoRule}
                      onChange={(event) => setAutoRule(event.target.value)}
                      placeholder='自动挑规则：前2张 / 文件名含「x」'
                      className="min-w-0 flex-1 rounded border border-hairline bg-transparent px-1 py-0.5 text-[11px] text-fg"
                      data-assistant-autopick-rule
                    />
                    <button
                      type="button"
                      data-assistant-autopick-run
                      onClick={() => {
                        const selection = state.selection;
                        if (!selection) return;
                        const rule = parseSelectionRule(autoRule);
                        if (!rule) {
                          setNote("这个规则我做不了（只支持「前N张」「文件名含x」），请手挑或换个说法。");
                          return;
                        }
                        const outcome = pickByRule(
                          selection.candidates,
                          rule,
                          selection.limit,
                        );
                        if (!outcome) {
                          setNote(`规则没命中任何候选（${rule.note}），没有挑——请手挑。`);
                          return;
                        }
                        const ok = runtime.choose(outcome.picked, outcome.note);
                        if (ok) {
                          setNote(`已按规则挑好：${outcome.note}`);
                          setPicked([]);
                          setAutoRule("");
                        } else {
                          setNote("规则挑选没有生效（数量或候选不合法），请手挑。");
                        }
                      }}
                      className="shrink-0 text-brand"
                    >
                      按规则挑
                    </button>
                  </div>
                  {/* 挑图阶段也要能取消：不然只能硬着头皮挑完，或关面板把任务挂在挑选态。 */}
                  <button
                    type="button"
                    onClick={() => {
                      runtime.cancel();
                      setPicked([]);
                    }}
                    className="rounded-md border border-hairline px-2 py-1 text-[11px] text-fg hover:border-rose-400/60 hover:text-rose-500"
                    data-assistant-cancel-select
                  >
                    取消
                  </button>
                </div>
              </div>
            )}

            {state.conflict && (
              <AssistantConflictBlock
                path={state.conflict.path}
                busy={busy}
                onChangePath={async () => {
                  const picked = await pickSavePath("短片.mp4", ["mp4"]);
                  if (!picked) return;
                  const ok = await runtime.changeConflictPath(picked);
                  if (!ok) setNote("新路径不可用（检查扩展名或目录），位置没改。");
                }}
                onOverwrite={async () => {
                  const ok = await runtime.confirmOverwrite();
                  if (!ok) setNote("覆盖没能继续");
                }}
                onReject={() => runtime.rejectOverwrite()}
              />
            )}
            <details className="mt-1" data-assistant-prefs>
              <summary className="cursor-pointer text-[11px] text-fg-muted">
                默认参数（长期偏好）
              </summary>
              <div className="mt-1 space-y-1 rounded-lg border border-hairline p-2">
                <label className="flex items-center gap-1 text-[10px] text-fg-muted">
                  成片秒数
                  <input
                    type="number"
                    min={1}
                    max={60}
                    defaultValue={String(prefs?.seconds ?? 15)}
                    onBlur={(event) => void patchPrefs({ seconds: Number(event.target.value) })}
                    className="w-14 rounded border border-hairline bg-transparent px-1 py-0.5 text-[11px] text-fg"
                    data-assistant-pref-seconds
                  />
                </label>
                <label className="flex items-center gap-1 text-[10px] text-fg-muted">
                  变体张数
                  <input
                    type="number"
                    min={1}
                    max={4}
                    defaultValue={String(prefs?.variants ?? 4)}
                    onBlur={(event) => void patchPrefs({ variants: Number(event.target.value) })}
                    className="w-14 rounded border border-hairline bg-transparent px-1 py-0.5 text-[11px] text-fg"
                    data-assistant-pref-variants
                  />
                </label>
                <label className="flex items-center gap-1 text-[10px] text-fg-muted">
                  名字
                  <input
                    type="text"
                    maxLength={20}
                    defaultValue={prefs?.name ?? ""}
                    placeholder="云章助理"
                    onBlur={(event) => void patchPrefs({ name: event.target.value })}
                    className="min-w-0 flex-1 rounded border border-hairline bg-transparent px-1 py-0.5 text-[11px] text-fg"
                    data-assistant-pref-name
                  />
                </label>
                <label className="flex items-center gap-1 text-[10px] text-fg-muted">
                  音色
                  <input
                    type="text"
                    maxLength={MAX_VOICE_LENGTH}
                    defaultValue={prefs?.voice ?? ""}
                    placeholder="留空 = alloy（多数国内服务不认）"
                    title="留空会发默认音色 alloy；不少服务要求写成「模型:音色」，例如 FunAudioLLM/CosyVoice2-0.5B:bella"
                    onBlur={(event) => void patchPrefs({ voice: event.target.value })}
                    className="min-w-0 flex-1 rounded border border-hairline bg-transparent px-1 py-0.5 text-[11px] text-fg"
                    data-assistant-pref-voice
                  />
                  <span
                    className="text-[10px] text-fg-muted"
                    data-assistant-voice-hint
                  >
                    留空会用 alloy；硅基流动这类服务要填「模型:音色」，如 FunAudioLLM/CosyVoice2-0.5B:bella
                  </span>
                </label>
                <div className="flex items-center gap-1 text-[10px] text-fg-muted">
                  导出目录
                  <span
                    className="min-w-0 flex-1 truncate"
                    title={prefs?.exportDir ?? "未设置（下次选导出位置时记下）"}
                    data-assistant-pref-export-dir
                  >
                    {prefs?.exportDir ?? "未设置（下次选导出位置时记下）"}
                  </span>
                  <button
                    type="button"
                    data-assistant-pref-export-pick
                    onClick={async () => {
                      const picked = await pickSavePath("云章短片.mp4", ["mp4"]);
                      if (!picked) return;
                      const dir = picked.replace(/[\\/][^\\/]*$/, "");
                      if (dir) await patchPrefs({ exportDir: dir });
                    }}
                    className="rounded border border-hairline px-1.5 py-0.5"
                  >
                    选…
                  </button>
                  <button
                    type="button"
                    data-assistant-pref-export-clear
                    onClick={() => void patchPrefs({ exportDir: null })}
                    className="rounded border border-hairline px-1.5 py-0.5"
                  >
                    清除
                  </button>
                </div>
                <label className="flex items-center gap-1 text-[10px] text-fg-muted">
                  形象
                  <select
                    defaultValue={prefs?.avatar ?? "cloud"}
                    onChange={(event) => void patchPrefs({ avatar: event.target.value as AvatarStyle })}
                    className="rounded border border-hairline bg-transparent px-1 py-0.5 text-[11px] text-fg"
                    data-assistant-pref-avatar
                  >
                    <option value="cloud">云（品牌色）</option>
                    <option value="ink">墨（中性色）</option>
                  </select>
                </label>
                <p className="text-[10px] text-fg-muted">
                  只影响新建计划；清空偏好不会删作品或审计。
                </p>
                {prefs && (
                  <p className="text-[10px] text-fg-muted" data-assistant-pref-saved>
                    来源：你在面板里保存的默认值 · 上次保存 {formatSavedAt(prefs.updatedAt)}
                  </p>
                )}
                <button
                  type="button"
                  onClick={async () => {
                    const cleared = emptyPreferences();
                    setPrefs(cleared);
                    // 落盘失败不能假装成功：界面清了、盘上还在，重启就「复活」。
                    const saved = await savePreferences(cleared);
                    if (!saved) {
                      setNote("偏好没能写盘（权限或磁盘问题）：界面已清空，但重启后可能又回来");
                    }
                  }}
                  className="rounded-md border border-hairline px-2 py-1 text-[10px] text-fg"
                >
                  清空偏好
                </button>
              </div>
            </details>

            <button
              type="button"
              onClick={() => setShowAudit((value) => !value)}
              className="text-[11px] text-fg-muted underline-offset-2 hover:text-fg hover:underline"
            >
              {showAudit ? "隐藏审计" : `查看审计（${state.audit.length}）`}
            </button>
            {showAudit && (
              <>
                {/* 审计检索最小视图（Q5）：按 taskId/类型/文本子串过滤，本机内存态，不做智能搜索。 */}
                <input
                  type="text"
                  value={auditFilter}
                  onChange={(event) => setAuditFilter(event.target.value)}
                  placeholder="过滤：taskId / 类型 / 文本片段"
                  className="mt-1 w-full rounded border border-hairline bg-transparent px-1 py-0.5 text-[10px] text-fg"
                  data-assistant-audit-filter
                />
                <ul className="space-y-0.5" data-assistant-audit>
                  {state.audit
                    .filter((entry) => auditMatches(entry, auditFilter))
                    .slice(-12)
                    .reverse()
                    .map((entry, index) => (
                      <li key={`${entry.ts}-${index}`} className="text-[10px] text-fg-muted">
                        {new Date(entry.ts).toLocaleTimeString()} · {entry.kind} · {entry.text}
                      </li>
                    ))}
                </ul>
              </>
            )}
            {history.length > 0 && (
              <details className="mt-1">
                <summary className="cursor-pointer text-[11px] text-fg-muted">
                  历史记录（上次运行，{history.length} 条）
                </summary>
                <ul className="mt-0.5 space-y-0.5" data-assistant-history>
                  {history
                    .filter((entry) => auditMatches(entry, auditFilter))
                    .slice(0, 12)
                    .map((entry, index) => (
                      <li key={`${entry.ts}-h-${index}`} className="text-[10px] text-fg-muted">
                        {new Date(entry.ts).toLocaleString()} · {entry.kind} · {entry.text}
                      </li>
                    ))}
                </ul>
              </details>
            )}
          </div>

          {voiceFailure && (
            <div className="mx-3 mt-1 rounded-lg border border-amber-400/60 p-2" data-assistant-voice-failure>
              <p className="text-[10px] text-amber-600">{describeFailure(voiceFailure)}</p>
              <div className="mt-1 flex gap-1">
                <button
                  type="button"
                  disabled={!canRetry(voiceFailure) || busy}
                  onClick={() => void retryTranscribe()}
                  className="rounded-md bg-amber-500 px-2 py-1 text-[10px] text-white disabled:opacity-50"
                  data-assistant-retry-transcribe
                >
                  重试转写
                </button>
                <button
                  type="button"
                  onClick={discardRecording}
                  className="rounded-md border border-hairline px-2 py-1 text-[10px] text-fg"
                >
                  改用文字
                </button>
              </div>
            </div>
          )}

          <footer className="flex flex-wrap items-center gap-1.5 border-t border-hairline px-3 py-2">
            <div className="flex w-full items-center gap-1.5 pb-1">
              <input
                value={text}
                onChange={(event) => setText(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    if (!busy && text.trim()) void sendText();
                  }
                }}
                placeholder="用这张图做 15 秒短片，导出到桌面"
                className="min-w-0 flex-1 rounded-md border border-hairline bg-transparent px-2 py-1 text-[11px] text-fg outline-none focus:border-brand/60"
                data-assistant-input
              />
              <button
                type="button"
                onClick={() => void toggleMic()}
                disabled={busy || !micAvailable}
                title={micAvailable ? "按一下开始说话，再按一下结束" : "当前环境没有麦克风（已降级为文字输入）"}
                className={`rounded-md border px-2 py-1 text-[11px] disabled:opacity-50 ${
                  recording ? "border-rose-400/60 text-rose-500" : "border-hairline text-fg"
                }`}
                data-assistant-mic
              >
                {recording ? "结束" : "说话"}
              </button>
              <button
                type="button"
                onClick={() => void sendText()}
                disabled={busy || !text.trim()}
                className="rounded-md bg-brand px-2 py-1 text-[11px] text-white disabled:cursor-not-allowed disabled:opacity-50"
                data-assistant-send
              >
                发送
              </button>
            </div>
            <button
              type="button"
              onClick={startShort}
              disabled={busy}
              className="rounded-md border border-hairline px-2 py-1 text-[11px] text-fg hover:border-brand/50 disabled:opacity-50"
            >
              一张图做短片
            </button>
            <button
              type="button"
              onClick={startVariantsExport}
              disabled={busy}
              className="rounded-md border border-hairline px-2 py-1 text-[11px] text-fg hover:border-brand/50 disabled:opacity-50"
              data-assistant-variants-export
            >
              生成变体挑一张
            </button>
            {state.phase === "awaiting-confirm" && (
              <>
                <button
                  type="button"
                  onClick={confirm}
                  className="rounded-md bg-brand px-2 py-1 text-[11px] text-white"
                  data-assistant-confirm
                >
                  确认执行
                </button>
                <button
                  type="button"
                  onClick={() => runtime.reject()}
                  className="rounded-md border border-hairline px-2 py-1 text-[11px] text-fg"
                >
                  拒绝
                </button>
              </>
            )}
            {(state.phase === "thinking" || state.phase === "understanding") && (
              <button
                type="button"
                onClick={() => runtime.cancel()}
                data-assistant-cancel-thinking
                className="rounded-md border border-hairline px-2 py-1 text-[11px] text-fg-muted hover:border-rose-400/60 hover:text-rose-500"
                title="模型一直不回时，可以手动取消这一步"
              >
                取消这一步
              </button>
            )}
            {busy && (
              <>
                <button
                  type="button"
                  onClick={() => (state.phase === "paused" ? runtime.resume() : runtime.pause())}
                  className="rounded-md border border-hairline px-2 py-1 text-[11px] text-fg"
                >
                  {state.phase === "paused" ? "继续" : "暂停"}
                </button>
                <button
                  type="button"
                  onClick={() => runtime.cancel()}
                  className="rounded-md border border-rose-400/50 px-2 py-1 text-[11px] text-rose-500"
                >
                  取消
                </button>
              </>
            )}
            {(state.phase === "error" || state.phase === "recoverable") && state.plan && (
              <>
                <button
                  type="button"
                  data-assistant-retry
                onClick={async () => {
                  const result = await runtime.retryFailedStep();
                  if (!result.ok) setNote(result.reason ?? "这一步不能自动重试");
                }}
                className="rounded-md border border-amber-400/60 px-2 py-1 text-[11px] text-amber-600"
              >
                从失败步骤重试
              </button>
              <button
                type="button"
                data-assistant-track
                onClick={async () => {
                  const result = await runtime.resumeTracking();
                  setNote(result.ok ? "已接管已完成产物，继续后续步骤。" : (result.reason ?? "没有可跟踪的任务"));
                }}
                className="rounded-md border border-hairline px-2 py-1 text-[11px] text-fg"
                title="按已提交的 jobId 查真实状态；完成就接管产物，不重新下单"
              >
                继续跟踪
              </button>
              </>
            )}
            <label
              className="ml-auto flex items-center gap-1 text-[10px] text-fg-muted"
              title={speechReady === false ? "模型中心未配置语音服务，朗读不可用" : "回复变化时朗读"}
            >
              <input
                type="checkbox"
                checked={effectiveSpeakEnabled}
                disabled={speechReady === false}
                onChange={(event) => setSpeakEnabled(event.target.checked)}
              />
              朗读
            </label>
            <span
              className="text-[10px] text-fg-muted"
              data-assistant-mic-status
              title="只读检测：不触发录音、不申请权限"
            >
              {describeMic(mic)}
            </span>
            {imageReadiness?.imageIsDemo && (
              <span
                className="text-[10px] text-amber-600"
                data-assistant-image-status
                title="模型中心里没有带密钥的图片服务；出图会走演示占位图，不是模型结果"
              >
                出图服务：未配置（走演示占位图，不是模型结果）
              </span>
            )}
            {speechReady === false && (
              <span
                className="text-[10px] text-amber-600"
                data-assistant-speech-status
                title="模型中心里没有「语音」类型且带密钥的服务；转写与朗读会失败"
              >
                语音服务：未配置（转写/朗读会失败）
              </span>
            )}
          </footer>
        </aside>
      )}
    </>
  );
}








