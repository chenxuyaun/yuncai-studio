/**
 * 云章内置浏览器「视觉媒体拾取台」网页音视频嗅探脚本与卡片归一化引擎。
 * 适配 Sakugabooru、Mixkit、DOVA-SYNDROME、Pixabay 及通用 HTML5 <video>/<audio>/直链页面。
 */
import type { NleAnimeClipItem } from "../nle/nle-api";
import type { BrowserDownloadEntry, BrowserSniffedMediaItem } from "./browser-types";

export const BUILD_MEDIA_SNIFFER_JS = `(() => {
  const seen = new Set();
  const items = [];
  const abs = (u) => {
    try { return new URL(u, location.href).href; } catch { return ""; }
  };
  const push = (rawUrl, kindHint, title, thumb, dur, res) => {
    const url = abs(rawUrl);
    if (!url || !url.startsWith("http") || seen.has(url)) return;
    seen.add(url);
    items.push({
      url,
      kindHint: kindHint || "",
      title: (title || "").replace(/\\s+/g, " ").trim().slice(0, 72),
      thumbUrl: thumb ? abs(thumb) : "",
      durationLabel: (dur || "").trim().slice(0, 16),
      resolutionLabel: (res || "").trim().slice(0, 24),
    });
  };

  // 1) Mixkit / HTML5 音视频试听流节点（含 data-audio-player-preview-url-value 等）
  document.querySelectorAll("[data-audio-player-preview-url-value]").forEach((card) => {
    const u = card.getAttribute("data-audio-player-preview-url-value");
    const titleEl = card.querySelector("h2, h3, .item-grid-card__title, [class*='title']");
    const durEl = card.querySelector("[class*='duration'], time");
    if (u) push(u, "audio", titleEl?.textContent || "", "", durEl?.textContent || "", "");
  });

  // 2) 原生 <video> / <audio> / <source>（自动过滤 <360px 装饰动图并优先最高清源）
  document.querySelectorAll("video").forEach((v) => {
    if (v.videoWidth > 0 && v.videoHeight > 0 && Math.min(v.videoWidth, v.videoHeight) < 360) return;
    const card = v.closest("article, [class*='card'], [class*='post'], li, div") || document.body;
    const title = v.getAttribute("title") || v.getAttribute("aria-label") || card.querySelector("h1,h2,h3,[class*='title']")?.textContent || "";
    const poster = v.getAttribute("poster") || card.querySelector("img")?.getAttribute("src") || "";
    const res = v.videoWidth && v.videoHeight ? v.videoWidth + "x" + v.videoHeight : "";
    const dur = Number.isFinite(v.duration) && v.duration > 0 ? Math.round(v.duration) + "s" : "";
    const candidates = [];
    if (v.currentSrc) candidates.push(v.currentSrc);
    if (v.getAttribute("src")) candidates.push(v.getAttribute("src"));
    v.querySelectorAll("source").forEach((s) => {
      if (s.getAttribute("src")) candidates.push(s.getAttribute("src"));
    });
    candidates.sort((a, b) => {
      const rank = (u) => /1080|2160|4k|hd|orig/i.test(u) ? 2 : /240|360|preview|sample/i.test(u) ? -1 : 0;
      return rank(b) - rank(a);
    });
    if (candidates[0]) push(candidates[0], "video", title, poster, dur, res);
  });

  document.querySelectorAll("audio").forEach((a) => {
    const card = a.closest("article, [class*='card'], [class*='track'], li, div") || document.body;
    const title = a.getAttribute("title") || a.getAttribute("aria-label") || card.querySelector("h1,h2,h3,[class*='title'],[class*='name']")?.textContent || "";
    const dur = Number.isFinite(a.duration) && a.duration > 0 ? Math.round(a.duration) + "s" : "";
    const src = a.currentSrc || a.getAttribute("src");
    if (src) push(src, "audio", title, "", dur, "");
    a.querySelectorAll("source").forEach((s) => {
      if (s.getAttribute("src")) push(s.getAttribute("src"), "audio", title, "", dur, "");
    });
  });

  // 3) Sakugabooru 等画廊/切片缩略列表与直链（自动剔除 sample/preview 低清缩略版）
  document.querySelectorAll("a[href]").forEach((a) => {
    const href = a.getAttribute("href") || "";
    const low = href.split("?")[0].toLowerCase();
    const isVid = /\\.(mp4|webm|mov|mkv|m4v)$/.test(low);
    const isAud = /\\.(mp3|wav|ogg|m4a|aac|flac)$/.test(low);
    if (!isVid && !isAud) return;
    if (isVid && /(_preview\\.|\\/sample\\/|thumbnail|240p|360p)/i.test(low)) return;
    const card = a.closest("article, li, [class*='post'], [class*='card'], div") || a;
    const img = card.querySelector("img");
    const thumb = img?.getAttribute("src") || img?.getAttribute("data-src") || "";
    const title = a.getAttribute("title") || img?.getAttribute("alt") || img?.getAttribute("title") || card.querySelector("h2,h3,[class*='title']")?.textContent || a.textContent || "";
    push(href, isVid ? "video" : "audio", title, thumb, "", "");
  });

  // 4) Sakugabooru post 列表页若只有缩略图 href=/post/show/ID，也读取 data-file_url（若页面注入）
  document.querySelectorAll("article.post-preview, li.post-preview, [data-file-url]").forEach((el) => {
    const fileUrl = el.getAttribute("data-file-url") || el.getAttribute("data-large-file-url") || "";
    if (!fileUrl) return;
    const low = fileUrl.toLowerCase();
    const kind = /\\.(mp4|webm|mov)$/.test(low) ? "video" : /\\.(mp3|wav|ogg)$/.test(low) ? "audio" : "";
    if (!kind) return;
    const img = el.querySelector("img");
    push(fileUrl, kind, img?.getAttribute("title") || img?.getAttribute("alt") || "", img?.getAttribute("src") || "", "", "");
  });

  return JSON.stringify({
    pageTitle: document.title || "",
    host: location.host || "",
    items: items.slice(0, 48),
  });
})()`;

function inferKind(url: string, kindHint?: string): "video" | "audio" | "image" {
  const low = url.split("?")[0].toLowerCase();
  if (/\.(mp3|wav|ogg|m4a|aac|flac)$/.test(low) || kindHint === "audio") return "audio";
  if (/\.(png|jpe?g|webp|gif)$/.test(low) || kindHint === "image") return "image";
  return "video";
}

function inferFormatLabel(url: string, kind: "video" | "audio" | "image"): string {
  const m = url.split("?")[0].match(/\.([a-z0-9]{2,5})$/i);
  if (m) return m[1].toUpperCase();
  return kind === "audio" ? "MP3" : kind === "image" ? "IMG" : "MP4";
}

function inferTitleFromUrl(url: string): string {
  try {
    const seg = decodeURIComponent(new URL(url).pathname.split("/").pop() || "");
    return seg.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim().slice(0, 42) || "网页媒体片段";
  } catch {
    return "网页媒体片段";
  }
}

function computeQualityFromResolution(resLabel?: string): {
  qualityTier?: "4K" | "1080P" | "720P" | "480P" | "SD";
  lowQualityWarning: boolean;
  heightNum: number;
} {
  if (!resLabel) return { lowQualityWarning: false, heightNum: 0 };
  const m = resLabel.match(/(\d{2,4})\s*[x×]\s*(\d{2,4})/i);
  if (!m) return { lowQualityWarning: false, heightNum: 0 };
  const w = Number(m[1]) || 0;
  const h = Number(m[2]) || 0;
  const minDim = Math.min(w, h);
  if (minDim <= 0) return { lowQualityWarning: false, heightNum: 0 };
  if (h >= 2160 || w >= 3840) return { qualityTier: "4K", lowQualityWarning: false, heightNum: h };
  if (minDim >= 1080) return { qualityTier: "1080P", lowQualityWarning: false, heightNum: h };
  if (minDim >= 720) return { qualityTier: "720P", lowQualityWarning: false, heightNum: h };
  if (minDim >= 480) return { qualityTier: "480P", lowQualityWarning: false, heightNum: h };
  return { qualityTier: "SD", lowQualityWarning: minDim < 480, heightNum: h };
}

export function parseSniffedMediaPayload(raw: unknown, fallbackHost = "web"): BrowserSniffedMediaItem[] {
  let obj: { host?: string; items?: unknown[] } | null = null;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw) as { host?: string; items?: unknown[] };
    } catch {
      return [];
    }
  } else if (raw && typeof raw === "object") {
    obj = raw as { host?: string; items?: unknown[] };
  }
  if (!obj || !Array.isArray(obj.items)) return [];

  const host = (obj.host || fallbackHost || "web").replace(/^www\./, "");
  const out: Array<{ item: BrowserSniffedMediaItem; rank: number }> = [];
  const seen = new Set<string>();

  for (let i = 0; i < obj.items.length; i++) {
    const row = obj.items[i] as Record<string, unknown>;
    const url = typeof row?.url === "string" ? row.url.trim() : "";
    if (!url || !url.startsWith("http") || seen.has(url)) continue;
    seen.add(url);
    const kind = inferKind(url, typeof row.kindHint === "string" ? row.kindHint : undefined);
    const rawTitle = typeof row.title === "string" ? row.title.trim() : "";
    const title = rawTitle || inferTitleFromUrl(url);
    const resolutionLabel =
      typeof row.resolutionLabel === "string" && row.resolutionLabel ? row.resolutionLabel : undefined;
    const q = computeQualityFromResolution(resolutionLabel);
    out.push({
      rank: q.heightNum,
      item: {
        id: `sniff-${i}-${url.slice(-16)}`,
        url,
        kind,
        title,
        thumbUrl: typeof row.thumbUrl === "string" && row.thumbUrl.startsWith("http") ? row.thumbUrl : undefined,
        durationLabel: typeof row.durationLabel === "string" && row.durationLabel ? row.durationLabel : undefined,
        resolutionLabel,
        qualityTier: q.qualityTier,
        lowQualityWarning: q.lowQualityWarning,
        formatLabel: inferFormatLabel(url, kind),
        sourceHost: host,
      },
    });
  }
  out.sort((a, b) => b.rank - a.rank);
  return out.map((e) => e.item);
}

export function animeClipsToCollectorItems(clips: readonly NleAnimeClipItem[]): BrowserSniffedMediaItem[] {
  return clips.map((c) => ({
    id: `anime-${c.id}`,
    url: c.videoUrl,
    kind: "video" as const,
    title: c.title,
    thumbUrl: c.previewUrl || undefined,
    resolutionLabel: `${c.width}×${c.height}`,
    qualityTier:
      c.qualityTier === "4K"
        ? "4K"
        : c.qualityTier === "1080P+"
          ? "1080P"
          : c.qualityTier === "720P"
            ? "720P"
            : c.qualityTier === "480P"
              ? "480P"
              : "SD",
    lowQualityWarning: c.height > 0 && c.height < 480,
    formatLabel: c.fileExt || "MP4",
    sourceHost: "sakugabooru.com",
    sizeBytes: c.fileSize > 0 ? c.fileSize : undefined,
  }));
}

export function downloadsToCollectorItems(downloads: readonly BrowserDownloadEntry[]): BrowserSniffedMediaItem[] {
  return downloads
    .filter((d) => d.kind === "video" || d.kind === "audio" || d.kind === "image")
    .map((d) => ({
      id: `dl-${d.path}`,
      url: d.path,
      kind: d.kind as "video" | "audio" | "image",
      title: d.fileName.replace(/\.[^.]+$/, ""),
      formatLabel: inferFormatLabel(d.fileName, d.kind as "video" | "audio" | "image"),
      sourceHost: "已下载",
      localPath: d.path,
      sizeBytes: d.sizeBytes,
    }));
}

export function formatBytesCompact(bytes?: number): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
  return `${Math.max(1, Math.round(bytes / 1024))}KB`;
}
