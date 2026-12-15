// 假对话上游（对话中枢验收专用）：本机起一个 OpenAI 兼容的 /v1/chat/completions。
//
// 目的：把「对话中枢」的验收从「需要真实付费模型」变成「真实 Rust 链路 + 确定性上游」——
// 请求构造、流式解析、审批、写入、核验全都是真的，只有模型输出是固定的。
//
// 用法：
//   node scripts/fake-chat-upstream.mjs                     # 端口 8787
//   node scripts/fake-chat-upstream.mjs --port 8787 --delay-ms 120
//   node scripts/fake-chat-upstream.mjs --plan-mode keyword # 规划请求返回 execute_task（默认）
//   node scripts/fake-chat-upstream.mjs --selftest          # 起临时实例自检，退出码 0/1
//
// 在云章里把「模型中心」配成：
//   地址 http://127.0.0.1:8787/v1   模型 fake-chat   密钥 fake-key（服务不校验，只看 Bearer 存在）
//
// 端点：
//   POST /v1/chat/completions   stream=true  → SSE 增量；stream=false → 整段 JSON（规划/摘要用）
//   GET  /healthz               → {"ok":true,"requests":n}
//
// 内容全是写死的样例：中文有序列表、粗体、表格、引用、代码块，以及故意留下的未闭合标记，
// 用来核对流式渲染。不联网、不写文件。
import http from "node:http";
import process from "node:process";

const args = process.argv.slice(2);
function argValue(name, fallback) {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
}
const PORT = Number(argValue("--port", "8787"));
const DELAY_MS = Number(argValue("--delay-ms", "60"));
const SELFTEST = args.includes("--selftest");
const FAIL_STATUS = Number(argValue("--fail-status", "0"));
const TASK_DELAY_MS = Number(argValue("--task-delay-ms", "0"));

/** 固定的问答样例：覆盖中文列表、粗体、表格、引用、代码块和一个未闭合粗体。 */
function answerText(userText) {
  return [
    `这是对「${userText.slice(0, 40)}」的固定样例回答（确定性 Mock，不是真实模型）。`,
    "",
    "**要点**：",
    "",
    "1. 先确认目标项目和目标作品。",
    "2. 再决定是只查询资料，还是创建草稿。",
    "3. 写入类操作需要人工审批。",
    "",
    "| 步骤 | 动作 | 是否写入 |",
    "| --- | --- | --- |",
    "| 1 | 读取项目资料 | 否 |",
    "| 2 | 生成草稿方案 | 否 |",
    "| 3 | 写入草稿 | 是，需审批 |",
    "",
    "> 引用：以上步骤来自本项目已有工具白名单。",
    "",
    "```json",
    '{"draft":"storyboard","readOnly":false}',
    "```",
    "",
    "结尾留一个未闭合的 **粗体标记",
  ].join("\n");
}

/**
 * 结构化 JSON fixture（工坊验收用）：系统提示词包含「只输出 JSON」时按用途返回确定 JSON，
 * 让 coverPlan/大纲/推荐/翻译在 Mock 环境可走完整链路。对话线的提示词不含该标记，不受影响。
 */
function jsonFixtureFor(body) {
  const system = String(
    body?.messages?.find((message) => message.role === "system")?.content ?? "",
  );
  if (!system.includes("只输出 JSON") && !system.includes("只返回 JSON")) return null;
  let user = {};
  try {
    user = JSON.parse(String(body?.messages?.find((message) => message.role === "user")?.content ?? "{}"));
  } catch {
    /* 非法 user 载荷按空处理 */
  }
  if (system.includes("手绘封面策划")) {
    return {
      headline: "旧书交换日",
      subtitle: "社区读书会",
      scene: "两个人在窗边交换书本，暖阳与纸箱书本，画面上部留出标题空间",
      styleId: "FB-004",
      layoutId: "SC-001",
      colorId: "C-10",
      ratio: "3:4",
      usage: "titled-cover",
    };
  }
  if (system.includes("推荐资源组合")) {
    return {
      styleId: "FA-032",
      layoutId: "SC-001",
      colorId: "C-10",
      reason: "确定性推荐（Mock）：法式即兴墨线适配书换主题，社媒卡用上文下图版式。",
    };
  }
  if (system.includes("翻译成一句简洁的英文")) {
    return { en: "Used book swap day: two people exchanging books by a window in gentle morning light" };
  }
  if (system.includes("规划 PPT")) {
    const pageCount = Math.min(12, Math.max(3, Number(user?.pageCount) || 6));
    const pages = Array.from({ length: pageCount }, (_, index) => ({
      title: index === 0 ? "封面：客户提案" : `第${index + 1}节要点`,
      focus: index === 0 ? "客户痛点、方案亮点与落地计划" : `第${index + 1}部分的重点，数据待补充`,
    }));
    return { title: "客户提案（Mock 大纲）", pages };
  }
  if (system.includes("编写逐页内容")) {
    const outline = user?.confirmedOutline;
    const outlinePages = Array.isArray(outline?.pages) ? outline.pages : [];
    const pages = outlinePages.map((page, index) => ({
      page: index + 1,
      points: index === 0
        ? [String(page.title).slice(0, 90)]
        : [`${String(page.title).slice(0, 30)}：要点待补充`, String(page.focus).slice(0, 90)],
    }));
    return { pages };
  }
  return null;
}

const PLAN_BY_KEYWORD = [
  {
    test: (t) => /(渲染|导出|合成|成片)/.test(t) && /(视频|工程|成片)/.test(t),
    plan: { intent: "execute_task", clarifyQuestion: null, planSummary: "渲染当前视频工程成片", selectedTool: "render_video_project", toolArgs: {} },
  },
  {
    test: (t) => /(画幅|比例|帧率|镜头时长|转场|运镜)/.test(t),
    plan: { intent: "execute_task", clarifyQuestion: null, planSummary: "调整当前视频工程参数", selectedTool: "update_video_project_settings", toolArgs: {} },
  },
  {
    test: (t) => /(生图|图片|图像)/.test(t) && /(绘制动画|笔触)/.test(t),
    plan: { intent: "execute_task", clarifyQuestion: null, planSummary: "从生图创建绘制动画工程", selectedTool: "create_drawing_from_image", toolArgs: {} },
  },
  {
    test: (t) => /(生图|图片|图像)/.test(t) && /(设计|画布|图层|海报)/.test(t),
    plan: { intent: "execute_task", clarifyQuestion: null, planSummary: "从生图创建设计工程", selectedTool: "create_design_from_image", toolArgs: {} },
  },
  {
    test: (t) => /(角色|人物)/.test(t) && /(视频|短片|成片)/.test(t),
    plan: { intent: "execute_task", clarifyQuestion: null, planSummary: "从角色卡创建视频工程", selectedTool: "create_video_from_character", toolArgs: {} },
  },
  {
    test: (t) => /(生图|图片|图像)/.test(t) && /(视频|短片)/.test(t),
    plan: { intent: "execute_task", clarifyQuestion: null, planSummary: "从生图创建视频工程", selectedTool: "create_video_from_image", toolArgs: {} },
  },
  {
    test: (t) => /(绘制动画|绘制工程)/.test(t) && /(导出|渲染|成片)/.test(t),
    plan: { intent: "execute_task", clarifyQuestion: null, planSummary: "导出当前绘制动画工程", selectedTool: "render_drawing_animation", toolArgs: {} },
  },
  {
    test: (t) => /(导出|分镜稿|markdown)/.test(t) && /(漫画|分格)/.test(t),
    plan: { intent: "execute_task", clarifyQuestion: null, planSummary: "导出漫画分镜", selectedTool: "export_comic_storyboard", toolArgs: {} },
  },
  {
    test: (t) => /第\s*\d+\s*格|对白|台词/.test(t),
    plan: { intent: "execute_task", clarifyQuestion: null, planSummary: "修改指定漫画分格对白", selectedTool: "update_comic_panel", toolArgs: { panelIndex: 2, dialogue: "别回头。" } },
  },
  {
    test: (t) => /(漫画|分格)/.test(t) && /(草稿|补|新增|画|分格)/.test(t),
    plan: { intent: "execute_task", clarifyQuestion: null, planSummary: "为当前漫画追加分格草稿", selectedTool: "create_comic_storyboard_draft", toolArgs: {} },
  },
  {
    test: (t) => /(导出|音频|wav|WAV)/.test(t) && /(曲目|音乐|曲子)/.test(t),
    plan: { intent: "execute_task", clarifyQuestion: null, planSummary: "导出当前曲目音频", selectedTool: "export_music_wav", toolArgs: {} },
  },
  {
    test: (t) => /(音符|旋律|BPM|bpm|节拍)/.test(t),
    plan: { intent: "execute_task", clarifyQuestion: null, planSummary: "修改当前曲目的音符与速度", selectedTool: "update_music_notes", toolArgs: { notes: [60, 62, 64, 65], bpm: 100 } },
  },
  {
    test: (t) => /(音乐|曲目|编排|旋律)/.test(t) && /(草稿|编|补|写|改)/.test(t),
    plan: { intent: "execute_task", clarifyQuestion: null, planSummary: "为当前曲目追加编排草稿", selectedTool: "create_music_track_draft", toolArgs: {} },
  },
  {
    test: (t) => /(设计工程|图像工程)/.test(t) && /(形状|矩形|圆形|椭圆|线条)/.test(t),
    plan: { intent: "execute_task", clarifyQuestion: null, planSummary: "给设计工程添加形状图层", selectedTool: "add_design_shape_node", toolArgs: { shapeKind: "rect", fill: "#F05A36", width: 320, height: 180 } },
  },
  {
    test: (t) => /(设计工程|图像工程)/.test(t) && /(文字|标题|文案)/.test(t),
    plan: { intent: "execute_task", clarifyQuestion: null, planSummary: "给设计工程添加文字图层", selectedTool: "add_design_text_node", toolArgs: { text: "雨夜" } },
  },
  {
    test: (t) => /(图像工程|设计工程|快照|版本快照)/.test(t),
    plan: { intent: "execute_task", clarifyQuestion: null, planSummary: "为当前设计工程创建版本快照", selectedTool: "create_design_snapshot", toolArgs: {} },
  },
  {
    test: (t) => /(角色|人设)/.test(t) && /(补|修改|追加|完善|设定)/.test(t),
    plan: { intent: "execute_task", clarifyQuestion: null, planSummary: "为当前角色卡追加设定草稿", selectedTool: "update_character_card_draft", toolArgs: {} },
  },
  {
    test: (t) => /(新章节|新增一章|下一章|补一章)/.test(t),
    plan: { intent: "execute_task", clarifyQuestion: null, planSummary: "为当前小说新增章节草稿", selectedTool: "create_novel_chapter_draft", toolArgs: {} },
  },
  {
    // 只有「要动手做一份分镜草稿」才算写任务；问「应该包含哪些字段」是普通问答
    test: (t) =>
      /(创建|新建|做一份|做一版|写一份|生成|追加|保存).{0,16}(分镜|草稿|storyboard)/.test(t) ||
      /(分镜|草稿).{0,8}(创建|新建|写入|追加|保存)/.test(t),
    plan: {
      intent: "execute_task",
      clarifyQuestion: null,
      planSummary: "为当前视频作品追加一份分镜脚本草稿（需人工确认）",
      selectedTool: "create_video_project_draft",
      toolArgs: {},
    },
  },
  {
    test: (t) => /查|资料|几格|多少|现状|列出/.test(t),
    plan: {
      intent: "project_query",
      clarifyQuestion: null,
      planSummary: "检索当前项目资料后回答",
      selectedTool: "search_project_materials",
      toolArgs: {},
    },
  },
];

function planFor(userText) {
  for (const row of PLAN_BY_KEYWORD) {
    if (row.test(userText)) return row.plan;
  }
  return {
    intent: "direct_qa",
    clarifyQuestion: null,
    planSummary: "直接回答",
    selectedTool: null,
    toolArgs: null,
  };
}

/** 多步骤脚本任务用的确定性输出：拆镜 / 连续性检查 / 修订。 */
function scriptFromUserText(text) {
  const m = String(text).match(/原脚本：\n([\s\S]*?)(?:\n\n六镜：|\n\n修订后的六镜：|$)/);
  return (m ? m[1] : text).trim();
}

function targetShotCount(sys, user) {
  const fromSys = String(sys).match(/目标镜头数[：:]\s*(\d+)/) || String(sys).match(/恰好\s*(\d+)\s*个镜头/);
  if (fromSys) {
    const n = Number(fromSys[1]);
    if (Number.isFinite(n) && n >= 2 && n <= 12) return n;
  }
  const fromUser = String(user).match(/目标镜头数[：:]\s*(\d+)/);
  if (fromUser) {
    const n = Number(fromUser[1]);
    if (Number.isFinite(n) && n >= 2 && n <= 12) return n;
  }
  return 6;
}

function shotsForCount(script, count) {
  const evidence = script.replace(/\s+/g, "").slice(0, 13) || "原脚本";
  const rows = [
    ["长安城头", "夜", "沈砚按剑立在城头，远处更鼓声起", "远景", "缓慢推进"],
    ["城头甬道", "夜", "黑影掠过垛口，沈砚转身拔剑", "中景", "跟拍"],
    ["城头甬道", "夜", "沈砚追出三步，剑锋擦过旗杆", "近景", "手持跟拍"],
    ["城墙内侧", "夜", "黑影翻下城墙，衣角被风掀起", "全景", "俯拍下降"],
    ["城墙内侧", "夜", "沈砚停在墙边，低头看脚印", "特写", "静止"],
    ["长安街巷", "夜", "更夫提灯经过，巷口空无一人", "全景", "横移"],
  ];
  const out = [];
  for (let i = 0; i < count; i += 1) {
    const r = rows[i % rows.length];
    out.push({
      index: i + 1,
      scene: i >= rows.length ? `${r[0]}（续 ${Math.floor(i / rows.length) + 1}）` : r[0],
      time: r[1],
      action: r[2],
      shotSize: r[3],
      camera: r[4],
      scriptEvidence: evidence,
      continuityNote: i === 0 ? "开场建立地点" : "承接上一镜动作",
    });
  }
  return out;
}

function pipelineReply(body) {
  const messages = Array.isArray(body?.messages) ? body.messages : [];
  const sys = messages.filter((m) => m.role === "system").map((m) => String(m.content ?? "")).join("\n");
  const user = messages.filter((m) => m.role === "user").map((m) => String(m.content ?? "")).join("\n");
  const script = scriptFromUserText(user);
  const count = targetShotCount(sys, user);
  const shots = shotsForCount(script, count);
  if (sys.includes("小说审校员")) {
    return novelReviewReply(user, user.includes("修订后的章节"));
  }
  if (sys.includes("小说局部修订编辑") || sys.includes("小说修订编辑")) {
    return novelReviseReply(user);
  }
  if (sys.includes("影视分镜导演")) {
    if (script.includes("夹具:非法JSON")) {
      return "这不是一个 JSON 对象";
    }
    if (script.includes("夹具:数量错误")) {
      return JSON.stringify({ shots: shots.slice(0, Math.max(1, count - 1)) });
    }
    return JSON.stringify({ shots });
  }
  if (sys.includes("分镜修订编辑")) {
    // 修订第 3 镜的动作，让它明确承接上一镜的追击方向
    const revised = shots.map((s) => (s.index === 3 ? { ...s, action: "沈砚沿城墙内侧追出，剑锋擦过旗杆，方向与黑影一致" } : s));
    return JSON.stringify({ shots: revised, revisionSummary: `第 3 镜补上追击方向，保持 ${count} 个镜头` });
  }
  if (sys.includes("连续性检查员")) {
    const recheck = user.includes("修订后的") || user.includes("修订后的六镜");
    const alwaysFail = script.includes("夹具:仍失败");
    const clean = script.includes("夹具:全通过");
    if (script.includes("夹具:索引越界")) {
      return JSON.stringify({
        issues: [{ shotIndex: count + 1, kind: "action", evidence: "越界索引夹具", suggestion: "改为范围内", blocking: true }],
        summary: "索引越界夹具",
      });
    }
    if (clean) {
      return JSON.stringify({ issues: [], summary: `${count} 个镜头衔接顺畅，未发现偏离原脚本` });
    }
    if (recheck && !alwaysFail) {
      return JSON.stringify({ issues: [], summary: "修订后追击方向一致，复检通过" });
    }
    return JSON.stringify({
      issues: [
        {
          shotIndex: 3,
          kind: "action",
          evidence: "第 3 镜里沈砚「追出三步」，但没有说明追向哪里，和第 2 镜的翻身方向接不上",
          suggestion: "在第 3 镜补上「沿城墙内侧追出、方向与黑影一致」",
          blocking: true,
        },
      ],
      summary: `第 3 镜动作方向与前后镜头不一致（目标 ${count} 镜）`,
    });
  }
  return null;
}

function novelCanonEntries(user) {
  const start = user.indexOf("已确认正史");
  const end = user.indexOf("本章正文");
  const slice = start >= 0 && end > start ? user.slice(start, end) : user;
  const jsonStart = slice.indexOf("[");
  const jsonEnd = slice.lastIndexOf("]");
  if (jsonStart >= 0 && jsonEnd > jsonStart) {
    try {
      const arr = JSON.parse(slice.slice(jsonStart, jsonEnd + 1));
      if (Array.isArray(arr)) return arr;
    } catch {
      /* 降级为正则抽 id */
    }
  }
  return [...user.matchAll(/"id"\s*:\s*"([^"]+)"/g)].map((m) => ({ id: m[1] }));
}

function chapterTextFrom(user) {
  const marker = user.includes("本章正文：")
    ? "本章正文："
    : user.includes("本章原文：")
      ? "本章原文："
      : user.includes("修订后的章节：")
        ? "修订后的章节："
        : null;
  if (!marker) return "";
  const rest = user.slice(user.indexOf(marker) + marker.length);
  return rest.split("\n\n需要修复的冲突：")[0].split("\n\n本章原文：")[0];
}

function novelReviewReply(user, revised) {
  const chapter = chapterTextFrom(user);
  const entries = novelCanonEntries(user);
  const charId = entries.find((e) => e.kind === "character")?.id ?? entries[0]?.id ?? "c1";
  const timeId = entries.find((e) => e.kind === "timeline")?.id ?? entries[1]?.id ?? "t1";
  if (chapter.includes("夹具:无冲突")) {
    return JSON.stringify({ conflicts: [] });
  }
  if (chapter.includes("夹具:待确认")) {
    return JSON.stringify({
      conflicts: [
        {
          category: "character_behavior",
          excerpt: "沈砚沉默不语",
          canonIds: [charId],
          reason: "人设上可能显得过于被动，但正史没有明确禁止",
          suggestion: "可补一个主动动作",
          status: "needs_author",
        },
      ],
    });
  }
  if (chapter.includes("夹具:捏造")) {
    return JSON.stringify({
      conflicts: [
        {
          category: "character_knowledge",
          excerpt: "这句话不在正文里",
          canonIds: ["ghost-id"],
          reason: "捏造引用",
          status: "confirmed",
        },
      ],
    });
  }
  if (chapter.includes("夹具:两处冲突")) {
    if (revised) {
      if (chapter.includes("夹具:复检失败")) {
        return JSON.stringify({
          conflicts: [
            {
              category: "timeline",
              excerpt: chapter.includes("夜色仍深") ? "夜色仍深" : chapter.slice(0, 6),
              canonIds: [timeId],
              reason: "复检仍有时间线冲突",
              status: "confirmed",
            },
          ],
        });
      }
      return JSON.stringify({ conflicts: [] });
    }
    return JSON.stringify({
      conflicts: [
        {
          category: "character_knowledge",
          excerpt: "沈砚早已知道黑影就是师兄",
          canonIds: [charId],
          reason: "已确认正史里沈砚此时并不知黑影身份",
          suggestion: "改成他仍然不知道黑影身份",
          status: "confirmed",
        },
        {
          category: "timeline",
          excerpt: "三更刚过，天已经亮了",
          canonIds: [timeId],
          reason: "正史里三更仍是后半夜，不可能天亮",
          suggestion: "改成三更刚过、夜色仍深",
          status: "confirmed",
        },
      ],
    });
  }
  return JSON.stringify({ conflicts: [] });
}

function novelReviseReply(user) {
  const chapter = chapterTextFrom(user);
  const changes = [];
  if (chapter.includes("沈砚早已知道黑影就是师兄")) {
    changes.push({
      before: "沈砚早已知道黑影就是师兄",
      after: "沈砚并不知道黑影就是师兄",
      reason: "人物已知信息与正史冲突",
    });
  }
  if (chapter.includes("三更刚过，天已经亮了")) {
    changes.push({
      before: "三更刚过，天已经亮了",
      after: "三更刚过，夜色仍深",
      reason: "时间顺序与正史冲突",
    });
  }
  return JSON.stringify({ changes, summary: `局部修订 ${changes.length} 处` });
}

function isPlanningRequest(body) {
  const text = JSON.stringify(body?.messages ?? []);
  return text.includes("可用意图 intent") || text.includes("selectedTool");
}

function lastUserText(body) {
  const messages = Array.isArray(body?.messages) ? body.messages : [];
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === "user") return String(messages[i].content ?? "");
  }
  return "";
}

function sendPipeline(res, body, pipeline) {
  return sendJson(res, 200, {
    id: "fake-task-delayed",
    object: "chat.completion",
    model: body?.model ?? "fake-chat",
    choices: [{ index: 0, message: { role: "assistant", content: pipeline }, finish_reason: "stop" }],
    usage: { prompt_tokens: 60, completion_tokens: 200, total_tokens: 260 },
  });
}

function sendJson(res, status, payload) {
  const text = JSON.stringify(payload);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(text) });
  res.end(text);
}

let requestCount = 0;
/** 最近一次请求的 messages（验收用：核对模型实际收到的上下文里有没有别的项目资料）。 */
let lastRequest = null;

const server = http.createServer((req, res) => {
  if (req.method === "GET" && (req.url === "/healthz" || req.url === "/")) {
    return sendJson(res, 200, { ok: true, requests: requestCount });
  }
  if (req.method === "GET" && req.url === "/last") {
    return sendJson(res, 200, lastRequest ?? { requests: requestCount, last: null });
  }
  if (req.method !== "POST" || !req.url?.includes("/chat/completions")) {
    return sendJson(res, 404, { error: { message: "not found" } });
  }
  if (FAIL_STATUS) {
    return sendJson(res, FAIL_STATUS, { error: { message: `fake upstream failure ${FAIL_STATUS}` } });
  }
  let raw = "";
  req.on("data", (chunk) => {
    raw += chunk;
  });
  req.on("end", () => {
    requestCount += 1;
    let body = {};
    try {
      body = JSON.parse(raw || "{}");
    } catch {
      return sendJson(res, 400, { error: { message: "invalid json body" } });
    }
    const userText = lastUserText(body);
    const wantsStream = body?.stream === true;
    const planning = isPlanningRequest(body);
    // 只记非流式的正式问答请求（规划请求另有用途）
    if (!planning) {
      lastRequest = {
        stream: wantsStream,
        model: body?.model ?? "",
        messages: body?.messages ?? [],
        at: Date.now(),
      };
    }
    console.log(
      `[fake-chat] #${requestCount} stream=${wantsStream} planning=${planning} model=${body?.model ?? ""} text=${userText.slice(0, 60).replace(/\n/g, " ")}`,
    );

    const fixture = jsonFixtureFor(body);
    if (fixture && !wantsStream) {
      const content = JSON.stringify(fixture);
      return sendJson(res, 200, {
        id: `fake-json-${requestCount}`,
        object: "chat.completion",
        model: body?.model ?? "fake-chat",
        choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
        usage: { prompt_tokens: 60, completion_tokens: content.length, total_tokens: 60 + content.length },
      });
    }

    if (isPlanningRequest(body) && !wantsStream) {
      const plan = planFor(userText);
      return sendJson(res, 200, {
        id: `fake-plan-${requestCount}`,
        object: "chat.completion",
        model: body?.model ?? "fake-chat",
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: JSON.stringify(plan) },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 50, completion_tokens: 20, total_tokens: 70 },
      });
    }

    if (!wantsStream) {
      const pipeline = pipelineReply(body);
      if (pipeline && TASK_DELAY_MS > 0) {
        setTimeout(() => sendPipeline(res, body, pipeline), TASK_DELAY_MS);
        return;
      }
      if (pipeline) {
        return sendJson(res, 200, {
          id: `fake-task-${requestCount}`,
          object: "chat.completion",
          model: body?.model ?? "fake-chat",
          choices: [{ index: 0, message: { role: "assistant", content: pipeline }, finish_reason: "stop" }],
          usage: { prompt_tokens: 60, completion_tokens: 200, total_tokens: 260 },
        });
      }
      const content = answerText(userText);
      return sendJson(res, 200, {
        id: `fake-${requestCount}`,
        object: "chat.completion",
        model: body?.model ?? "fake-chat",
        choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
        usage: { prompt_tokens: 40, completion_tokens: content.length, total_tokens: 40 + content.length },
      });
    }

    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });
    const chunks = answerText(userText).match(/[\s\S]{1,12}/g) ?? [];
    let index = 0;
    const timer = setInterval(() => {
      if (index >= chunks.length) {
        clearInterval(timer);
        res.write(`data: ${JSON.stringify({ model: body?.model ?? "fake-chat", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ usage: { prompt_tokens: 40, completion_tokens: 120, total_tokens: 160 } })}\n\n`);
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }
      const delta = chunks[index];
      index += 1;
      res.write(
        `data: ${JSON.stringify({ model: body?.model ?? "fake-chat", choices: [{ index: 0, delta: { content: delta } }] })}\n\n`,
      );
    }, Math.max(0, DELAY_MS));
    // 客户端断开时才停表；req 的 close 在请求体读完后就会触发，不能用来判断断流。
    res.on("close", () => clearInterval(timer));
  });
});

if (SELFTEST) {
  const probe = http.createServer(server.listeners("request")[0]);
  probe.listen(0, "127.0.0.1", async () => {
    const { port } = probe.address();
    try {
      const health = await fetch(`http://127.0.0.1:${port}/healthz`).then((r) => r.json());
      const plan = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "fake-chat",
          stream: false,
          messages: [
            { role: "system", content: "可用意图 intent：direct_qa ..." },
            { role: "user", content: "给当前视频作品创建一个分镜草稿" },
          ],
        }),
      }).then((r) => r.json());
      const parsed = JSON.parse(plan.choices?.[0]?.message?.content ?? "{}");
      const streamed = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "fake-chat",
          stream: true,
          messages: [{ role: "user", content: "流式自检" }],
        }),
      }).then((r) => r.text());
      const streamOk = streamed.includes("chat.completion.chunk") || streamed.includes('"delta"');
      const ok =
        health.ok === true &&
        streamOk &&
        streamed.includes("[DONE]") &&
        parsed.intent === "execute_task" &&
        parsed.selectedTool === "create_video_project_draft";
      console.log(`[fake-chat] selftest ${ok ? "PASS" : "FAIL"} streamBytes=${streamed.length} intent=${parsed.intent} tool=${parsed.selectedTool}`);
      probe.close(() => process.exit(ok ? 0 : 1));
    } catch (error) {
      console.error("[fake-chat] selftest FAIL", error);
      probe.close(() => process.exit(1));
    }
  });
} else {
  server.listen(PORT, "127.0.0.1", () => {
    console.log(`[fake-chat] listening on http://127.0.0.1:${PORT}/v1 (delay ${DELAY_MS}ms)`);
  });
}
