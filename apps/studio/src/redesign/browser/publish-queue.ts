/**
 * 云章内置浏览器 · 发版排期队列引擎（支持批量存草稿 / 官方定时发布 / 错峰排期 / 频控冷却 / 发前预检）。
 * 零新增外部依赖，完全复用云章原生 WebView2 进程内 CDP 与人工安全门禁。
 */
import { browserApi } from "./browser-api";
import type { BrowserPageSnapshot } from "./browser-types";

export type PublishQueuePlatform =
  | "xiaohongshu"
  | "wechat"
  | "douyin"
  | "bilibili"
  | "zhihu"
  | "custom";

export type PublishQueueMode = "draft" | "scheduled" | "review_only";

export type PublishQueueStatus =
  | "queued"
  | "running"
  | "awaiting_approval"
  | "drafted"
  | "done"
  | "paused"
  | "failed";

export interface PublishQueueItem {
  id: string;
  platform: PublishQueuePlatform;
  targetUrl: string;
  title: string;
  body: string;
  files: string[];
  mode: PublishQueueMode;
  /** 本地时间格式 "YYYY-MM-DD HH:mm"，用于官方定时发布或排期记录 */
  scheduledAt?: string;
  status: PublishQueueStatus;
  sourceLabel?: string;
  lastStepSummary?: string;
  error?: string;
  screenshotUrl?: string;
  createdAt: number;
  updatedAt: number;
}

export interface PublishQueueSettings {
  /** 每日建议上限（1~6 篇，默认 3 篇，防止高频触发平台风控） */
  dailyCap: number;
  /** 队列连续执行两条任务间的最小冷却秒数（默认 45s） */
  cooldownMinSec: number;
  /** 队列连续执行两条任务间的最大冷却秒数（默认 90s） */
  cooldownMaxSec: number;
  /** 新入队默认动作：优先存草稿箱，最安全 */
  defaultMode: PublishQueueMode;
  /** 排期避开凌晨 02:00~06:00 */
  avoidNightHours: boolean;
  /** 排期避开整点拥堵（选择 :15 / :25 / :38 等错峰分钟） */
  staggerOffHour: boolean;
}

export interface PublishValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

export interface QueueItemExecResult {
  status: "drafted" | "awaiting_approval" | "done" | "paused" | "failed";
  pauseReason?: "approval" | "captcha_or_verify" | "login";
  summary: string;
  detail: string;
  screenshotUrl?: string;
  snapshot?: BrowserPageSnapshot;
}

const QUEUE_ITEMS_KEY = "yuncai.browser.publish-queue.v1";
const QUEUE_SETTINGS_KEY = "yuncai.browser.publish-queue-settings.v1";

export const PLATFORM_META: Record<
  PublishQueuePlatform,
  { name: string; defaultUrl: string; titleMax: number; bodyMax: number; maxImages: number }
> = {
  xiaohongshu: {
    name: "小红书",
    defaultUrl: "https://creator.xiaohongshu.com/publish/publish",
    titleMax: 20,
    bodyMax: 1000,
    maxImages: 18,
  },
  wechat: {
    name: "微信公众号",
    defaultUrl: "https://mp.weixin.qq.com/",
    titleMax: 64,
    bodyMax: 20000,
    maxImages: 20,
  },
  douyin: {
    name: "抖音",
    defaultUrl: "https://creator.douyin.com/creator-micro/content/upload",
    titleMax: 30,
    bodyMax: 1000,
    maxImages: 35,
  },
  bilibili: {
    name: "B站",
    defaultUrl: "https://member.bilibili.com/platform/upload/video/frame",
    titleMax: 80,
    bodyMax: 2000,
    maxImages: 9,
  },
  zhihu: {
    name: "知乎",
    defaultUrl: "https://www.zhihu.com/creator",
    titleMax: 100,
    bodyMax: 20000,
    maxImages: 30,
  },
  custom: {
    name: "自定义站点",
    defaultUrl: "https://creator.xiaohongshu.com/publish/publish",
    titleMax: 60,
    bodyMax: 5000,
    maxImages: 18,
  },
};

export const DEFAULT_QUEUE_SETTINGS: PublishQueueSettings = {
  dailyCap: 3,
  cooldownMinSec: 45,
  cooldownMaxSec: 90,
  defaultMode: "draft",
  avoidNightHours: true,
  staggerOffHour: true,
};

function safeReadJson<T>(key: string, fallback: T): T {
  if (typeof localStorage === "undefined") return fallback;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function safeWriteJson(key: string, value: unknown): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore quota error
  }
}

export function readPublishQueue(): PublishQueueItem[] {
  const list = safeReadJson<PublishQueueItem[]>(QUEUE_ITEMS_KEY, []);
  if (!Array.isArray(list)) return [];
  return list.filter((it) => it && typeof it.id === "string" && typeof it.title === "string");
}

export function savePublishQueue(items: PublishQueueItem[]): PublishQueueItem[] {
  const clamped = items.slice(0, 200);
  safeWriteJson(QUEUE_ITEMS_KEY, clamped);
  return clamped;
}

export function readQueueSettings(): PublishQueueSettings {
  const raw = safeReadJson<Partial<PublishQueueSettings>>(QUEUE_SETTINGS_KEY, {});
  const dailyCap = Math.max(1, Math.min(6, Math.round(Number(raw.dailyCap) || DEFAULT_QUEUE_SETTINGS.dailyCap)));
  const cooldownMinSec = Math.max(
    20,
    Math.min(300, Math.round(Number(raw.cooldownMinSec) || DEFAULT_QUEUE_SETTINGS.cooldownMinSec)),
  );
  const cooldownMaxSec = Math.max(
    cooldownMinSec + 5,
    Math.min(600, Math.round(Number(raw.cooldownMaxSec) || DEFAULT_QUEUE_SETTINGS.cooldownMaxSec)),
  );
  const mode: PublishQueueMode =
    raw.defaultMode === "scheduled" || raw.defaultMode === "review_only" ? raw.defaultMode : "draft";
  return {
    dailyCap,
    cooldownMinSec,
    cooldownMaxSec,
    defaultMode: mode,
    avoidNightHours: raw.avoidNightHours ?? true,
    staggerOffHour: raw.staggerOffHour ?? true,
  };
}

export function saveQueueSettings(settings: PublishQueueSettings): PublishQueueSettings {
  const normalized: PublishQueueSettings = {
    dailyCap: Math.max(1, Math.min(6, Math.round(settings.dailyCap || 3))),
    cooldownMinSec: Math.max(20, Math.min(300, Math.round(settings.cooldownMinSec || 45))),
    cooldownMaxSec: Math.max(
      Math.max(20, Math.round(settings.cooldownMinSec || 45)) + 5,
      Math.min(600, Math.round(settings.cooldownMaxSec || 90)),
    ),
    defaultMode: settings.defaultMode,
    avoidNightHours: Boolean(settings.avoidNightHours),
    staggerOffHour: Boolean(settings.staggerOffHour),
  };
  safeWriteJson(QUEUE_SETTINGS_KEY, normalized);
  return normalized;
}

/** 按 Unicode 码点安全裁切并清除孤立 UTF-16 代理项，避免 Emoji 被 .slice() 劈成半个字符导致 Rust serde_json 报错。 */
export function sliceUnicodeSafe(text: string, maxChars: number): string {
  const cleaned = text
    .trim()
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "");
  const chars = Array.from(cleaned);
  return chars.length <= maxChars ? cleaned : chars.slice(0, maxChars).join("");
}

/** 构造一条标准入队作品（安全按码点清理孤立代理项）。 */
export function createPublishQueueItem(input: {
  title: string;
  body?: string;
  files: string[];
  platform?: PublishQueuePlatform;
  targetUrl?: string;
  mode?: PublishQueueMode;
  scheduledAt?: string;
  sourceLabel?: string;
}): PublishQueueItem {
  const platform = input.platform ?? "xiaohongshu";
  const now = Date.now();
  return {
    id: `pq-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    platform,
    targetUrl: (input.targetUrl || PLATFORM_META[platform].defaultUrl).trim(),
    title: sliceUnicodeSafe(input.title, 120),
    body: sliceUnicodeSafe(input.body || "", 20000),
    files: input.files.filter(Boolean),
    mode: input.mode ?? "draft",
    scheduledAt: input.scheduledAt?.trim() || undefined,
    status: "queued",
    sourceLabel: input.sourceLabel?.trim() || undefined,
    createdAt: now,
    updatedAt: now,
  };
}

/** 批量追加至本地队列并持久化（按首图路径去重同标题项，避免重复刷入）。 */
export function enqueuePublishItems(newItems: PublishQueueItem[]): PublishQueueItem[] {
  const existing = readPublishQueue();
  const sigs = new Set(existing.map((it) => `${it.platform}::${it.title}::${it.files[0] ?? ""}`));
  const deduped = newItems.filter((it) => {
    const sig = `${it.platform}::${it.title}::${it.files[0] ?? ""}`;
    if (sigs.has(sig)) return false;
    sigs.add(sig);
    return true;
  });
  return savePublishQueue([...existing, ...deduped]);
}

// ── 发前规范预检（提前拦截超字数、无图、定时窗口越界） ─────────────────────

export function parseLocalDateTime(str?: string): Date | null {
  if (!str) return null;
  const m = str.trim().match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/);
  if (!m) return null;
  const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), 0, 0);
  return Number.isNaN(dt.getTime()) ? null : dt;
}

export function formatLocalDateTime(dt: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())} ${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
}

export function validatePublishItem(
  item: PublishQueueItem,
  now = new Date(),
): PublishValidationResult {
  const meta = PLATFORM_META[item.platform] ?? PLATFORM_META.xiaohongshu;
  const errors: string[] = [];
  const warnings: string[] = [];

  const titleChars = Array.from(item.title.trim()).length;
  const bodyChars = Array.from(item.body.trim()).length;

  if (titleChars === 0) {
    errors.push("标题不能为空");
  } else if (titleChars > meta.titleMax) {
    warnings.push(`标题 ${titleChars} 字，超过${meta.name} ${meta.titleMax} 字上限（发前会自动截断或建议先精简）`);
  }

  if (bodyChars > meta.bodyMax) {
    warnings.push(`正文 ${bodyChars} 字，超过${meta.name} ${meta.bodyMax} 字上限`);
  }

  if (item.files.length === 0) {
    errors.push("请至少挂载 1 个本地图片或视频素材");
  } else if (item.files.length > meta.maxImages) {
    warnings.push(`已挂载 ${item.files.length} 个文件，超过${meta.name}单篇 ${meta.maxImages} 张上限`);
  }

  if (item.mode === "scheduled") {
    const dt = parseLocalDateTime(item.scheduledAt);
    if (!dt) {
      errors.push("定时发布需设置有效排期时间（格式 YYYY-MM-DD HH:mm）");
    } else {
      const diffMs = dt.getTime() - now.getTime();
      const hour = dt.getHours();
      if (diffMs < 65 * 60 * 1000) {
        errors.push("定时发布时间需至少在当前时间 1 小时之后");
      } else if (item.platform === "xiaohongshu" && diffMs > 14 * 24 * 60 * 60 * 1000) {
        warnings.push("小红书官方定时发布一般仅支持未来 14 天内，超出部分建议先存草稿箱");
      }
      if (hour >= 2 && hour < 6) {
        warnings.push("排期落在凌晨 02:00~06:00，建议改到白天活跃时段");
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
  };
}

// ── 智能错峰排期生成器（防凌晨、防整点、按 dailyCap 分散到未来多天） ───────

const GOLDEN_SLOTS: { hour: number; minute: number }[] = [
  { hour: 9, minute: 16 },
  { hour: 12, minute: 22 },
  { hour: 18, minute: 26 },
  { hour: 20, minute: 38 },
  { hour: 15, minute: 14 },
  { hour: 21, minute: 44 },
];

/**
 * 为待发条数生成错峰排期时间表：
 * - 每日不超过 `dailyCap`（1~6 篇）；
 * - 自动跳过已过去或距离当前不足 75 分钟的槽位；
 * - 强制避开凌晨 02:00~06:00 与整点 `:00`，并加入轻微错峰分钟偏移。
 */
export function generateSmartSchedule(
  count: number,
  options?: {
    dailyCap?: number;
    now?: Date;
    staggerOffHour?: boolean;
    seedOffset?: number;
  },
): string[] {
  if (count <= 0) return [];
  const cap = Math.max(1, Math.min(6, Math.round(options?.dailyCap ?? 3)));
  const now = options?.now ? new Date(options.now.getTime()) : new Date();
  const minTs = now.getTime() + 75 * 60 * 1000; // 至少 75 分钟后，确保满足小红书 ≥1 小时定时要求
  const stagger = options?.staggerOffHour ?? true;
  const seed = options?.seedOffset ?? 0;

  const dailySlots = GOLDEN_SLOTS.slice(0, cap).sort((a, b) => a.hour - b.hour || a.minute - b.minute);
  const out: string[] = [];

  for (let dayOffset = 0; dayOffset < 60 && out.length < count; dayOffset++) {
    for (let slotIdx = 0; slotIdx < dailySlots.length && out.length < count; slotIdx++) {
      const slot = dailySlots[slotIdx];
      // 确定性轻微错峰（-5..+6 分钟，永不落在 :00）
      const jitter = stagger ? (((dayOffset * 7 + slotIdx * 5 + seed) % 11) - 5) : 0;
      let minute = Math.max(3, Math.min(57, slot.minute + jitter));
      if (stagger && minute === 0) minute = 12;

      const dt = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() + dayOffset,
        slot.hour,
        minute,
        0,
        0,
      );
      if (dt.getTime() < minTs) continue;
      out.push(formatLocalDateTime(dt));
    }
  }
  return out;
}

export function pickCooldownSeconds(settings: PublishQueueSettings, rand = Math.random()): number {
  const min = Math.max(20, settings.cooldownMinSec);
  const max = Math.max(min + 5, settings.cooldownMaxSec);
  return Math.round(min + (max - min) * Math.max(0, Math.min(1, rand)));
}

// ── 小红书原生 WebView2 CDP 队列执行器（支持「存草稿箱」与「定时发布确认门禁」） ─

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("队列已手动停止"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("队列已手动停止"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function jitterMs(minMs: number, maxMs: number): number {
  return Math.round(minMs + Math.random() * (maxMs - minMs));
}

function trimByChars(text: string, maxChars: number): string {
  return sliceUnicodeSafe(text, maxChars);
}

/**
 * 使用云章原生进程内 WebView2 CDP 安全执行单条小红书发版队列项：
 * - `draft` 模式：切换上传图文 → 免弹窗直传素材 → 填标题正文 → 自动点击「暂存离开」存入小红书草稿箱；
 * - `scheduled` 模式：上传并填表 → 勾选「定时发布」并写入排期时间 → **在最终点击发布按钮前停下弹出人工确认卡**；
 * - `review_only` 模式：上传并填表后直接停在编辑页，交由人工审阅。
 * 全程遇登录页或人机验证/滑块立即暂停，绝不绕过。
 */
export async function executeXiaohongshuQueueItem(params: {
  item: PublishQueueItem;
  onProgress?: (msg: string) => void;
  signal?: AbortSignal;
}): Promise<QueueItemExecResult> {
  const { item, onProgress, signal } = params;
  const checkAbort = () => {
    if (signal?.aborted) throw new Error("队列已手动停止");
  };

  const wantImage = item.files.some((f) => /\.(png|jpe?g|webp|gif)$/i.test(f));
  const safeTitle = trimByChars(item.title, PLATFORM_META.xiaohongshu.titleMax);
  const safeBody = trimByChars(item.body, PLATFORM_META.xiaohongshu.bodyMax);

  try {
    checkAbort();
    onProgress?.("正在打开小红书创作发布页…");
    await browserApi.navigate(
      wantImage
        ? "https://creator.xiaohongshu.com/publish/publish?from=tab_switch&target=image"
        : item.targetUrl || PLATFORM_META.xiaohongshu.defaultUrl,
    );
    await sleep(jitterMs(2600, 3600), signal);

    // 1. 感知页面，检查登录与人机验证门禁
    let snap = await browserApi.snapshot();
    if (snap.hasCaptchaOrVerify) {
      return {
        status: "paused",
        pauseReason: "captcha_or_verify",
        summary: "检测到验证码 / 人机验证，队列已自动暂停",
        detail: "请在左侧内置浏览器中亲自完成验证后继续队列。",
        snapshot: snap,
      };
    }
    if (snap.hasLoginPrompt) {
      return {
        status: "paused",
        pauseReason: "login",
        summary: "检测到登录页面，队列已自动暂停",
        detail: "请在左侧内置浏览器中登录账号后继续队列。",
        snapshot: snap,
      };
    }

    // 2. 若上传图片但当前页仍在「上传视频」，自动点击「上传图文」Tab
    if (wantImage) {
      const hasImgInput = snap.elements.some(
        (e) => e.isFileInput && /png|jpg|jpeg|webp|image/i.test(`${e.label} ${e.placeholder}`),
      );
      if (!hasImgInput) {
        const imgTab = snap.elements.find((e) => e.label === "上传图文");
        if (imgTab) {
          onProgress?.("正在切换到「上传图文」标签…");
          await browserApi.click({ refId: imgTab.refId });
          await sleep(jitterMs(1500, 2200), signal);
          snap = await browserApi.snapshot();
        }
      }
    }

    // 3. 零系统弹窗直传素材
    checkAbort();
    onProgress?.(`正在免弹窗直传 ${item.files.length} 个本地素材…`);
    await browserApi.uploadFiles({ files: item.files.slice(0, PLATFORM_META.xiaohongshu.maxImages) });

    // 轮询等待小红书上传完毕且标题/正文编辑框挂载（最长 35 秒）
    let editorSnap = snap;
    let editorReady = false;
    for (let i = 0; i < 24; i++) {
      checkAbort();
      await sleep(1400, signal);
      editorSnap = await browserApi.snapshot();
      if (editorSnap.hasCaptchaOrVerify) {
        return {
          status: "paused",
          pauseReason: "captcha_or_verify",
          summary: "上传阶段检测到验证码，队列已自动暂停",
          detail: "请在左侧完成验证后继续。",
          snapshot: editorSnap,
        };
      }
      const hasTitle = editorSnap.elements.some(
        (e) => e.tag === "input" && /标题/.test(`${e.placeholder} ${e.label}`),
      );
      const hasBody = editorSnap.elements.some(
        (e) => e.label.includes("正文富文本编辑框") || e.role === "textbox",
      );
      const uploading = /上传中|正在上传/.test(editorSnap.textSummary);
      if (hasTitle && hasBody && !uploading) {
        editorReady = true;
        break;
      }
    }
    if (!editorReady) {
      const shot = await browserApi.screenshot(undefined, 76).catch(() => null);
      return {
        status: "failed",
        summary: "等待图文编辑页超时",
        detail: "素材可能仍在上传中或页面结构变化，请查看左侧内置浏览器确认。",
        screenshotUrl: shot?.dataUrl,
        snapshot: editorSnap,
      };
    }

    // 4. 关闭可能遮挡的新手引导气泡「我知道了」
    const guideBtn = editorSnap.elements.find((e) => e.label === "我知道了");
    if (guideBtn) {
      await browserApi.click({ refId: guideBtn.refId }).catch(() => {});
      await sleep(400, signal);
      editorSnap = await browserApi.snapshot();
    }

    // 5. 填入标题与正文（拟人微停顿）
    const titleElem = editorSnap.elements.find(
      (e) => e.tag === "input" && /标题/.test(`${e.placeholder} ${e.label}`),
    );
    const bodyElem = editorSnap.elements.find(
      (e) => e.label.includes("正文富文本编辑框") || e.role === "textbox",
    );
    if (!titleElem || !bodyElem) {
      return {
        status: "failed",
        summary: "未定位到标题框或正文编辑框",
        detail: "请刷新快照检查页面状态。",
        snapshot: editorSnap,
      };
    }

    checkAbort();
    onProgress?.(`正在填入标题（${Array.from(safeTitle).length} 字）…`);
    await browserApi.type({ refId: titleElem.refId, text: safeTitle, clear: true, pressEnter: false });
    await sleep(jitterMs(900, 1500), signal);

    if (safeBody) {
      checkAbort();
      onProgress?.(`正在填入正文（${Array.from(safeBody).length} 字）…`);
      await browserApi.type({ refId: bodyElem.refId, text: safeBody, clear: true, pressEnter: false });
      await sleep(jitterMs(1100, 1800), signal);
    }

    // 轻点标题框（真实 CDP 点击）以收起 TipTap # 话题推荐浮层，避免遮挡底部「暂存离开」按钮
    await browserApi.click({ refId: titleElem.refId }).catch(() => {});
    await sleep(450, signal);

    // 6. 按模式收尾：draft（安全存入草稿箱）/ scheduled（设好定时并停在人工确认卡）/ review_only（停在编辑页）
    if (item.mode === "draft") {
      onProgress?.("正在点击「暂存离开」存入小红书草稿箱…");
      const freshSnap = await browserApi.snapshot();
      const draftBtn = freshSnap.elements.find((e) =>
        /暂存离开|存草稿|保存草稿|draft|cancel|save/i.test(e.label),
      );
      let clickedDraft = false;
      if (draftBtn) {
        await browserApi.click({ refId: draftBtn.refId });
        clickedDraft = true;
      } else {
        // 小红书底部 <xhs-publish-btn> 为 680x90 关闭 Shadow DOM 容器，内部居中对称排布「暂存离开」(cx-72) 与「发布」(cx+72)
        const fallbackPos = await browserApi.evalJs<{ found?: boolean; x?: number; y?: number }>(`(() => {
          for (const el of document.querySelectorAll('button, div, span')) {
            const t = (el.textContent || '').replace(/\\s+/g, '').trim();
            if (t === '暂存离开' || t === '存草稿' || t === '保存草稿') {
              const r = el.getBoundingClientRect();
              if (r.width >= 48 && r.height >= 24 && r.top > 180) {
                return { found: true, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
              }
            }
          }
          const pub = document.querySelector('xhs-publish-btn');
          if (pub) {
            const pr = pub.getBoundingClientRect();
            if (pr.width >= 260 && pr.height >= 40) {
              const cx = pr.left + pr.width / 2;
              const cy = pr.top + pr.height / 2;
              return { found: true, x: Math.round(cx - 72), y: Math.round(cy) };
            }
          }
          return { found: false };
        })()`);
        if (fallbackPos?.found && typeof fallbackPos.x === "number" && typeof fallbackPos.y === "number") {
          await browserApi.click({ x: fallbackPos.x, y: fallbackPos.y });
          clickedDraft = true;
        }
      }
      if (!clickedDraft) {
        const shot = await browserApi.screenshot(undefined, 80).catch(() => null);
        return {
          status: "awaiting_approval",
          pauseReason: "approval",
          summary: "已上传填好，但未自动定位到「暂存离开」按钮",
          detail: "内容已在左侧编辑页就绪，请直接在页面手动点「暂存离开」或「发布」。",
          screenshotUrl: shot?.dataUrl,
          snapshot: freshSnap,
        };
      }
      await sleep(2200, signal);
      const afterShot = await browserApi.screenshot(undefined, 78).catch(() => null);
      const afterSnap = await browserApi.snapshot().catch(() => freshSnap);
      return {
        status: "drafted",
        summary: `已安全存入小红书草稿箱：「${safeTitle}」`,
        detail: `已直传 ${item.files.length} 张素材并填好正文，可随时在小红书草稿箱复核发布。`,
        screenshotUrl: afterShot?.dataUrl,
        snapshot: afterSnap,
      };
    }

    if (item.mode === "scheduled" && item.scheduledAt) {
      onProgress?.(`正在设置小红书官方定时发布（${item.scheduledAt}）…`);
      // 滚到底部展开「定时发布」控件并尝试填写时间
      await browserApi.scroll(600).catch(() => {});
      await sleep(500, signal);
      const schedInfo = await browserApi.evalJs<{ toggled?: boolean; filled?: boolean }>(`(() => {
        let toggled = false;
        let filled = false;
        for (const el of document.querySelectorAll('label, span, div, input[type="radio"]')) {
          const t = (el.textContent || '').trim();
          if (t === '定时发布') {
            const r = el.getBoundingClientRect();
            if (r.width > 20 && r.height > 10) {
              el.click();
              toggled = true;
              break;
            }
          }
        }
        return { toggled, filled };
      })()`).catch(() => ({ toggled: false, filled: false }));

      if (schedInfo?.toggled) {
        await sleep(700, signal);
        await browserApi
          .evalJs(`(() => {
            const target = ${JSON.stringify(item.scheduledAt)};
            const inputs = Array.from(document.querySelectorAll('input[placeholder*="时间"], input[placeholder*="日期"], .d-datepicker input, input[readonly]'));
            const inp = inputs.find(el => {
              const r = el.getBoundingClientRect();
              return r.width > 80 && r.height > 18;
            });
            if (!inp) return false;
            inp.removeAttribute('readonly');
            inp.focus();
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
            if (setter) setter.call(inp, target);
            else inp.value = target;
            inp.dispatchEvent(new Event('input', { bubbles: true }));
            inp.dispatchEvent(new Event('change', { bubbles: true }));
            return true;
          })()`)
          .catch(() => {});
        await sleep(500, signal);
      }

      const readySnap = await browserApi.snapshot();
      const shot = await browserApi.screenshot(undefined, 84).catch(() => null);
      return {
        status: "awaiting_approval",
        pauseReason: "approval",
        summary: `定时发布稿已就绪（目标排期 ${item.scheduledAt}），等待你确认放行`,
        detail: `已在左侧完成上传、标题正文填写并尝试设置定时时间「${item.scheduledAt}」。请核对日期时间与画面后点击「批准执行此步」完成定时提交，或先点「暂存离开」。`,
        screenshotUrl: shot?.dataUrl,
        snapshot: readySnap,
      };
    }

    // review_only：仅填表预览
    const finalSnap = await browserApi.snapshot();
    const shot = await browserApi.screenshot(undefined, 84).catch(() => null);
    return {
      status: "awaiting_approval",
      pauseReason: "approval",
      summary: `已填好图文预览：「${safeTitle}」`,
      detail: "已按「仅填表预览」模式停在编辑页，请核对后决定发布或存草稿。",
      screenshotUrl: shot?.dataUrl,
      snapshot: finalSnap,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      status: msg.includes("手动停止") ? "paused" : "failed",
      summary: msg.includes("手动停止") ? "队列已暂停" : "队列执行异常",
      detail: msg,
    };
  }
}

/** 用户在「定时发布/人工确认卡」点击批准后，通过原生 CDP 点击底部发布按钮。 */
export async function approveAndClickXiaohongshuPublish(): Promise<{
  ok: boolean;
  message: string;
  screenshotUrl?: string;
}> {
  const snap = await browserApi.snapshot();
  if (snap.hasCaptchaOrVerify) {
    return { ok: false, message: "当前页面存在人机验证 / 验证码，请先亲自完成验证。" };
  }
  const pubBtn = snap.elements.find(
    (e) => e.tag === "xhs-publish-btn" || e.label.includes("xhs-publish-btn") || /^(定时)?发布$/.test(e.label),
  );
  if (!pubBtn) {
    return { ok: false, message: "未在当前页找到发布按钮，请在左侧内置浏览器手动点击发布。" };
  }
  if (pubBtn.tag === "xhs-publish-btn" && pubBtn.width >= 260) {
    // <xhs-publish-btn> 底部栏内部居中对称排布「暂存离开」(cx-72) 与红色「发布」(cx+72)
    await browserApi.click({ x: Math.round(pubBtn.x + 72), y: Math.round(pubBtn.y) });
  } else {
    await browserApi.click({ refId: pubBtn.refId });
  }
  await new Promise((r) => setTimeout(r, 3200));
  const afterSnap = await browserApi.snapshot().catch(() => null);
  const shot = await browserApi.screenshot(undefined, 80).catch(() => null);
  if (afterSnap?.hasCaptchaOrVerify) {
    return {
      ok: false,
      message: "点击发布后触发了人机验证，请在左侧内置浏览器亲自完成验证。",
      screenshotUrl: shot?.dataUrl,
    };
  }
  const ok = Boolean(
    afterSnap &&
      (/publish\/success/.test(afterSnap.url) || /发布成功|定时发布成功|已发布|再发一篇/.test(afterSnap.textSummary)),
  );
  return {
    ok,
    message: ok ? "已提交发布 / 定时发布成功" : "已点击发布按钮，请在左侧页面确认最终状态",
    screenshotUrl: shot?.dataUrl,
  };
}
