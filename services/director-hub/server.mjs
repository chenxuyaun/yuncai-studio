#!/usr/bin/env node
/**
 * director-hub —— 云章 AI 导演热更新与复盘配置中心（零第三方依赖 · 零视频落盘 · < 50 MB 磁盘）
 *
 * 职责边界：
 *   - 只存储 KB 级纯文本 JSON（AI 导演策略、去 AI 味禁用词、爆款结构与复盘记录）
 *   - 绝不存储任何图片或 MP4 视频文件（所有重资产全部留在本地桌面端或对象存储）
 *
 * 接口：
 *   GET  /api/health        健康检查
 *   GET  /api/directors     拉取最新 AI 导演列表（供云章桌面端 3 秒热更新）
 *   PUT  /api/directors     更新导演配置（需携带 Bearer DIRECTOR_ADMIN_TOKEN）
 *   POST /api/feedback      记录发布后数据复盘（播放/完播/藏赞），供导演持续进化
 */

import http from 'node:http';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 18740);
const HOST = process.env.HOST || '127.0.0.1';
const DATA_DIR = process.env.DATA_DIR || join(__dirname, 'data');
const ADMIN_TOKEN = String(process.env.DIRECTOR_ADMIN_TOKEN || '').trim();

mkdirSync(DATA_DIR, { recursive: true });
const DIRECTORS_FILE = join(DATA_DIR, 'directors.json');
const FEEDBACK_FILE = join(DATA_DIR, 'feedback.jsonl');

const DEFAULT_DIRECTORS = [
  {
    id: 'viral-rhythm',
    name: '爆款节奏导演',
    badge: '抖音高完播',
    tagline: '反常识前3秒钩子 · 1.8-2.2s 快切 · 强制口语去AI味',
    distilledFrom: ['open-montage', 'humanizer-zh', 'lieflat-less-ai-tone'],
    recommendedPlatform: 'douyin',
    defaultStylePackId: 'film-story',
    defaultSubtitlePreset: 'douyin',
    defaultTransition: 'flash',
    defaultMotion: 'punch',
    pacingSec: 2.0,
    preferFirstShotI2V: true,
    scriptSystemDirective:
      '你是抖音爆款节奏导演：第1镜必须用反常识结论或具体数字打穿前3秒（绝不寒暄）；每句口播说人话、短句断拍；严禁公文腔；建议首镜升级为 I2V 真动态。',
    bannedCliches: ['总而言之', '值得注意的是', '不仅如此', '不可否认', '赋能', '全链路'],
    visualBonusPrompt: 'high-impact close-up framing, punchy rim lighting, dynamic editorial rhythm',
  },
  {
    id: 'xhs-editorial',
    name: '杂志美学导演',
    badge: '小红书高藏赞',
    tagline: '暖白奶油光 · 呼吸感慢推 · 收藏级清单结构',
    distilledFrom: ['xhs-note-creator', 'open-design', 'huashu-design', 'baoyu-cover-image'],
    recommendedPlatform: 'xhs',
    defaultStylePackId: 'xhs-editorial',
    defaultSubtitlePreset: 'xhs',
    defaultTransition: 'dissolve',
    defaultMotion: 'kenburns',
    pacingSec: 2.6,
    preferFirstShotI2V: false,
    scriptSystemDirective:
      '你是小红书杂志美学导演：口播与图文标题克制有质感、给具体可抄作业的步骤/避坑点，拒绝浮夸震惊体与生硬推销感。',
    bannedCliches: ['家人们谁懂啊', '绝绝子', '天花板', '赶紧冲', '值得拥有'],
    visualBonusPrompt: 'warm editorial magazine photography, soft natural window light, low-saturation Morandi palette',
  },
  {
    id: 'knowledge-comic',
    name: '知识科普导演',
    badge: '干货 / AI 教程',
    tagline: '痛点→类比→3步实操→金句 · 知识插画扁平分镜',
    distilledFrom: ['baoyu-comic', 'baoyu-article-illustrator', 'open-montage'],
    recommendedPlatform: 'douyin',
    defaultStylePackId: 'knowledge-flat',
    defaultSubtitlePreset: 'douyin',
    defaultTransition: 'slide',
    defaultMotion: 'in',
    pacingSec: 2.4,
    preferFirstShotI2V: false,
    scriptSystemDirective:
      '你是知识漫画与硬核科普导演：用“生活痛点 → 极简比喻 → 3步实操 → 一句金句”四段结构讲透复杂概念。',
    bannedCliches: ['众所周知', '显而易见', '综上所述', '让我们一起来看看'],
    visualBonusPrompt: 'clean editorial knowledge illustration, crisp visual hierarchy',
  },
  {
    id: 'cinema-narrative',
    name: '电影叙事导演',
    badge: '故事 / 悬疑短剧',
    tagline: '35mm胶片冷暖光 · 三幕悬念递进 · 沉浸电影字幕',
    distilledFrom: ['story-short-write', 'story-deslop', 'generative-media-skills'],
    recommendedPlatform: 'douyin',
    defaultStylePackId: 'film-story',
    defaultSubtitlePreset: 'cinema',
    defaultTransition: 'fade',
    defaultMotion: 'kenburns',
    pacingSec: 2.8,
    preferFirstShotI2V: true,
    scriptSystemDirective:
      '你是电影级悬疑与情绪短剧导演：用具体动作、声音和物件推进三幕悬念与反转，绝不直白说情绪词；建议首镜走 I2V 真动态。',
    bannedCliches: ['头痛欲裂', '静得可怕', '脊背发凉', '空气瞬间凝固', '诡异的微笑'],
    visualBonusPrompt: '35mm Kodak Portra anamorphic film frame, moody volumetric lighting, shallow depth of field',
  },
  {
    id: 'tech-launch',
    name: '科技发布导演',
    badge: '产品 / 工具测评',
    tagline: '极简高对比科技风 · 痛点对比→3秒高光演示',
    distilledFrom: ['brag', 'hypit', 'awesome-design-md', 'open-montage'],
    recommendedPlatform: 'douyin',
    defaultStylePackId: 'minimal-arch',
    defaultSubtitlePreset: 'douyin',
    defaultTransition: 'zoom',
    defaultMotion: 'punch',
    pacingSec: 2.1,
    preferFirstShotI2V: true,
    scriptSystemDirective:
      '你是科技产品发布与 AI 工具实测导演：前3秒抛前后对比或省时数据，中段展示真实高光演示与边界，杜绝空洞吹捧。',
    bannedCliches: ['颠覆行业', '史诗级更新', '重磅来袭', '最强没有之一'],
    visualBonusPrompt: 'Apple and Linear inspired minimalist studio product photography, sharp rim light',
  },
];

function loadDirectors() {
  if (!existsSync(DIRECTORS_FILE)) return DEFAULT_DIRECTORS;
  try {
    const parsed = JSON.parse(readFileSync(DIRECTORS_FILE, 'utf8'));
    return Array.isArray(parsed) && parsed.length ? parsed : DEFAULT_DIRECTORS;
  } catch {
    return DEFAULT_DIRECTORS;
  }
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (c) => {
      raw += c;
      if (raw.length > 256 * 1024) reject(new Error('body too large'));
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('invalid json'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
  if (url.pathname === '/api/health' && req.method === 'GET') {
    const directors = loadDirectors();
    return sendJson(res, 200, { ok: true, directors: directors.length, storagePolicy: 'text-only-zero-video' });
  }
  if (url.pathname === '/api/directors' && req.method === 'GET') {
    return sendJson(res, 200, { ok: true, directors: loadDirectors() });
  }
  if (url.pathname === '/api/directors' && req.method === 'PUT') {
    const auth = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    if (!ADMIN_TOKEN || auth !== ADMIN_TOKEN) {
      return sendJson(res, 401, { ok: false, message: '未配置或无效的 DIRECTOR_ADMIN_TOKEN' });
    }
    try {
      const body = await readJsonBody(req);
      if (!Array.isArray(body?.directors) || !body.directors.length) {
        return sendJson(res, 400, { ok: false, message: 'directors 必须是非空数组' });
      }
      writeFileSync(DIRECTORS_FILE, JSON.stringify(body.directors, null, 2), 'utf8');
      return sendJson(res, 200, { ok: true, count: body.directors.length });
    } catch (err) {
      return sendJson(res, 400, { ok: false, message: String(err?.message || err) });
    }
  }
  if (url.pathname === '/api/feedback' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const entry = {
        at: new Date().toISOString(),
        directorId: String(body?.directorId || '').slice(0, 40),
        platform: String(body?.platform || '').slice(0, 20),
        views: Number(body?.views) || 0,
        likes: Number(body?.likes) || 0,
        favorites: Number(body?.favorites) || 0,
        note: String(body?.note || '').slice(0, 200),
      };
      writeFileSync(FEEDBACK_FILE, `${JSON.stringify(entry)}\n`, { flag: 'a' });
      return sendJson(res, 200, { ok: true });
    } catch (err) {
      return sendJson(res, 400, { ok: false, message: String(err?.message || err) });
    }
  }
  sendJson(res, 404, { ok: false, message: 'not found' });
});

server.listen(PORT, HOST, () => {
  console.log(`[director-hub] listening on http://${HOST}:${PORT} (zero-video-disk mode)`);
});
