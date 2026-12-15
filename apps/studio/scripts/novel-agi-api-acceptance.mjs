/**
 * 云章 · 小说 AGI 全面升级无界面端到端验收脚本（P0 + P1-A + P1-B + P2 + 守卫）
 *
 * 严格约束：
 * - 独立临时数据目录（YZ_DATA_DIR），不触碰用户真实小说与对话数据；
 * - 本地 127.0.0.1 确定性模拟 OpenAI LLM（YC_CHAT_BASE_URL）+ 生图演练模式（YZ_FORCE_MOCK=1），
 *   绝不消耗真实付费模型或外部媒体服务；
 * - 不启动浏览器、不运行 Playwright/Puppeteer/CDP 或桌面键鼠控制。
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const WORKSPACE_ROOT = "d:/software/code/ideas/yuncai";
const SERVER_BIN = path.join(WORKSPACE_ROOT, "target", "debug", "saios_server.exe");

function pickFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}

/**
 * 本地 127.0.0.1 确定性 OpenAI /v1/chat/completions 模拟上游：
 * 记录所有收到的 prompt（用于断言场景正史精准召回），并按 system prompt 返回严格合规的 JSON/正文。
 */
async function startDeterministicLlmUpstream() {
  const port = await pickFreePort();
  const captured = [];

  const server = http.createServer((req, res) => {
    const url = req.url || "/";
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      if (req.method !== "POST" || !url.endsWith("/chat/completions")) {
        res.writeHead(404);
        res.end("not found");
        return;
      }
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      const messages = Array.isArray(body.messages) ? body.messages : [];
      const sys = messages.find((m) => m.role === "system")?.content || "";
      const user = messages.find((m) => m.role === "user")?.content || "";
      captured.push({ sys, user, model: body.model });

      let replyContent = "";
      if (sys.includes("结构拆解师")) {
        replyContent = JSON.stringify({
          name: "赛博悬疑 · 逆转开篇骨架",
          genre: "都市科幻 / 悬疑",
          coreHook: "开篇即抛高危异常事件与主角反差底牌，首章即触发正面交锋。",
          pacingCurve: "强悬念开场 → 压力叠加 → 尾声反制留钩子",
          characterArchetypes: ["外冷内韧的技术破局者", "亦敌亦友的体制调查员"],
          worldRulesPattern: ["严苛审计铁律与地下越权技术的对抗"],
          chapterBeatTemplate: ["异常信号触发危机", "封锁与信息差博弈", "反手截胡并揭露更大黑幕"],
          styleFingerprint: ["短句凌厉，少用抽象心理形容词", "用环境光影和动作细节传递情绪"],
          chapterBreakdown: [
            { stage: "开篇", title: "异变触发", function: "建立危机", beatSummary: "打破日常秩序" },
            { stage: "中段", title: "压迫升级", function: "拉高赌注", beatSummary: "退路被封锁" },
            { stage: "高潮", title: "底牌反击", function: "兑现爽点", beatSummary: "反转局势并留悬念" },
          ],
        });
      } else if (sys.includes("按此骨架") || sys.includes("给定骨架模板")) {
        replyContent = JSON.stringify({
          title: "霓虹问道录",
          genre: "赛博修仙",
          summary: "失忆的算力剑修在九重霓虹塔底醒来，用漏洞符箓反噬宗门主脑。",
          worldRules: [
            { category: "法则", title: "灵网因果审计", content: "每次施展越权符箓都会留下灵能日志，三息内未抹除即招致天劫巡查。" },
          ],
          characters: [
            {
              name: "沈青锋",
              role: "主角 · 失忆剑修黑客",
              desire: "找回被宗门主脑删除的三年记忆",
              fear: "自己本身就是一段被植入的清除程序",
              belief: "只要存在漏洞，天道也能重写",
              secret: "眉心藏着上一代剑尊的离线根密钥",
              currentState: "在贫民窟维修铺苏醒，灵力仅剩三成",
              knowledgeBoundary: "尚不知追杀自己的执法长老曾是旧日挚友",
            },
          ],
          styleRules: ["冷峻克制，动作干脆", "对话有潜台词，拒绝说教"],
          chapters: [
            {
              title: "第 1 章 霓虹断剑",
              pov: "沈青锋",
              outline: "沈青锋在维修铺醒来，以一枚报废芯片逼退讨债傀儡，意外截获宗门悬赏令。",
              sceneBeats: ["雨夜苏醒与记忆断层", "灵网傀儡闯门逼债", "反手重写傀儡指令并看到自己的悬赏头像"],
            },
            {
              title: "第 2 章 漏洞符箓",
              pov: "沈青锋",
              outline: "沈青锋潜入黑市数据坊换取灵石，遭遇执法堂暗探拦截。",
              sceneBeats: ["进入地下数据坊", "识破假符箓陷阱", "一剑斩断追踪信标"],
            },
            {
              title: "第 3 章 根密钥回响",
              pov: "沈青锋",
              outline: "离线根密钥首次共鸣，指向三年前坠毁的凌霄服务器。",
              sceneBeats: ["密钥发热预警", "旧日残影浮现", "定下潜入外城塔的计划"],
            },
          ],
        });
      } else if (sys.includes("通过对话开一本新书")) {
        replyContent = JSON.stringify({
          title: "赛博剑骨",
          genre: "赛博玄幻",
          summary: "失忆的修仙黑客在雨夜废城醒来，靠改写灵网协议对抗九大仙企财团。",
          worldRules: [
            { category: "规则", title: "灵脉带宽税", content: "未缴纳灵网认证的修士施法会立刻触发仙企天眼锁定。" },
          ],
          characters: [
            {
              name: "顾辞",
              role: "主角 · 失忆修仙黑客",
              desire: "撕碎仙企灵网垄断，找回真实身份",
              fear: "体内残剑协议失控吞噬神识",
              belief: "源码之下，无神不可斩",
              secret: "左腕刻着初代开源剑诀的校验码",
              currentState: "刚从旧城废墟苏醒，身上只有半截断剑",
              knowledgeBoundary: "尚不知道仙企首席架构师正在暗中观察自己",
            },
          ],
          styleRules: ["去 AI 味，多动作细节少抒情", "节奏利落，章节末尾必留钩子"],
          chapters: [
            {
              title: "第 1 章 雨夜破协议",
              pov: "顾辞",
              outline: "顾辞在暴雨废巷苏醒，反杀仙企清道夫并截获一条指向自己的加密悬赏。",
              sceneBeats: ["暴雨醒来与断剑共鸣", "清道夫堵巷口", "改写对方护盾协议完成反杀"],
            },
            {
              title: "第 2 章 地下灵网坊",
              pov: "顾辞",
              outline: "顾辞潜入地下坊市销赃，结识情报贩子白霜。",
              sceneBeats: ["步入地下坊市", "识别伪装执法者", "达成高危交易"],
            },
            {
              title: "第 3 章 残剑告警",
              pov: "顾辞",
              outline: "仙企天眼封锁下城区，顾辞决定反向入侵中继塔。",
              sceneBeats: ["全城警报拉响", "残剑自行亮起", "踏入禁区中继塔"],
            },
          ],
        });
      } else if (sys.includes("漫剧与短剧分镜编剧")) {
        replyContent = JSON.stringify({
          title: "赛博剑骨 · 雨夜破协议",
          targetDurationSecs: 15,
          scenes: [
            {
              sceneNo: 1,
              location: "雨夜赛博废巷",
              timeOfDay: "暴雨深夜",
              characters: ["顾辞"],
              action: "霓虹倒映在积水中，顾辞单手按住嗡鸣的断剑，抬头直视巷口红光。",
              dialogue: [{ speaker: "顾辞", line: "把我的名字从悬赏库里删掉，或者连你们服务器一起斩了。", emotion: "冷冽" }],
              narration: "新历九十年，灵网覆盖九洲，无人能逃脱仙企天眼。",
              cameraShot: "特写缓慢推进",
              durationSecs: 5,
              imagePrompt: "赛博玄幻国漫电影海报，暴雨深夜霓虹废巷，黑衣青年手握发光断剑，冷蓝与品红霓虹倒影，高细节",
              videoPrompt: "特写缓慢推进，暴雨雨丝斜落，断剑蓝光脉冲闪烁，衣角微扬",
            },
            {
              sceneNo: 2,
              location: "废巷高墙顶端",
              timeOfDay: "暴雨深夜",
              characters: ["顾辞", "清道夫"],
              action: "三名机械护法跃下封死退路，顾辞指尖划出金色代码剑气击碎能量盾。",
              dialogue: [{ speaker: "清道夫", line: "检测到未授权灵力溢出，立即清除！", emotion: "冰冷" }],
              narration: "",
              cameraShot: "低角度甩镜跟拍",
              durationSecs: 12, // 故意超 10 秒，验证 Rust 层自动 clamp 到 10s
              imagePrompt: "赛博仙侠动作镜头，雨夜巷战金色符文剑气劈碎机械护盾，电影光影",
              videoPrompt: "低角度动态跟拍，剑气爆裂火花四溅，慢动作切入",
            },
          ],
        });
      } else if (sys.includes("剧情分支策划与主笔")) {
        replyContent = JSON.stringify({
          branches: [
            {
              id: "b1",
              tag: "爽点推进",
              hook: "当场反控护法机甲",
              summary: "顾辞直接注入越权剑诀，让三台清道夫反过来轰开封锁线。",
              prose: "顾辞反手将断剑插进积水，蓝白电弧顺着雨线炸向巷口。三台清道夫面罩上的红灯骤然转绿，枪口齐齐调转，轰碎了身后封路的铁门。",
            },
            {
              id: "b2",
              tag: "意外反转",
              hook: "悬赏发信人竟是自己",
              summary: "解码加密悬赏包后，顾辞发现签发密钥与自己左腕编码完全一致。",
              prose: "断剑映出一行跳动的签名校验码。顾辞瞳孔微缩——那串悬赏追杀令的最高签发密钥，竟然和自己左腕皮肤下的初代剑诀完全吻合。",
            },
            {
              id: "b3",
              tag: "暗线深化",
              hook: "屋檐暗影里的目击者",
              summary: "一名戴青铜面具的女子在屋顶录下全过程，悄然留下黑市信物。",
              prose: "巷尾屋檐落下一枚沾着雨水的铜片，刻着地下灵网坊的暗纹。顾辞抬头时，雨幕中只剩一截迅速消失的素白衣摆。",
            },
          ],
        });
      } else if (sys.includes("去 AI 味")) {
        replyContent =
          "雨点砸在铁皮檐上，噼啪作响。顾辞抹掉下巴上的冷水，断剑贴着掌心发烫。\n「滚开，或者把你脖子上的中继器留下来。」他盯着巷口那个提着电弧长戟的清道夫，声音不大，却压过了雨声。";
      } else if (user.includes("墨长青")) {
        replyContent =
          "江雾尚未散尽，墨长青已按剑立在石桥中央。他没有多余废话，剑锋出鞘半寸，寒光掠过商队马车帘角。";
      } else {
        replyContent =
          "暴雨灌满废城七号巷。顾辞睁开眼时，左手正死死攥着半截泛蓝光的断剑，耳畔响起冰冷的灵网通缉广播。\n巷口红光逼近，他扯了扯嘴角：「想收我？先问问你们的防火墙扛不扛得住这一剑。」";
      }

      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          id: `chatcmpl-mock-${captured.length}`,
          object: "chat.completion",
          model: body.model || "mock-novel-llm",
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: replyContent },
              finish_reason: "stop",
            },
          ],
          usage: { prompt_tokens: 120, completion_tokens: 180, total_tokens: 300 },
        }),
      );
    });
  });

  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    captured,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function waitForHealth(baseUrl, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${baseUrl}/api/saios/health`);
      if (res.ok) return await res.json();
    } catch {
      /* waiting */
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error("saios_server health timeout");
}

async function startServer(dataDir, llmBaseUrl) {
  const port = await pickFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const env = {
    ...process.env,
    YZ_DATA_DIR: dataDir,
    YC_SAIOS_PORT: String(port),
    YZ_FORCE_MOCK: "1",
    YC_CHAT_BASE_URL: llmBaseUrl,
    YC_CHAT_KEY: "mock-test-key",
    YC_CHAT_MODEL: "mock-novel-llm",
  };
  const child = spawn(SERVER_BIN, [], {
    cwd: WORKSPACE_ROOT,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderrBuf = "";
  child.stderr.on("data", (d) => {
    stderrBuf += d.toString("utf8");
  });
  try {
    await waitForHealth(baseUrl);
  } catch (e) {
    throw new Error(`${e.message}\nstderr:\n${stderrBuf}`);
  }
  const token = fs.readFileSync(path.join(dataDir, "saios", ".rpc-token"), "utf8").trim();

  const rpc = async (cmd, args = {}) => {
    const res = await fetch(`${baseUrl}/api/saios/rpc/${cmd}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Yuncai-Token": token,
      },
      body: JSON.stringify(args),
    });
    const body = await res.json();
    if (!res.ok) {
      throw new Error(`RPC ${cmd} failed (${res.status}): ${JSON.stringify(body)}`);
    }
    return body.data !== undefined ? body.data : body;
  };

  const stop = async () => {
    if (child.exitCode === null) {
      const exited = new Promise((resolve) => child.once("exit", resolve));
      child.kill();
      await Promise.race([exited, new Promise((r) => setTimeout(r, 3000))]);
    }
    await new Promise((r) => setTimeout(r, 250));
  };

  return { baseUrl, rpc, stop };
}

async function main() {
  assert.ok(fs.existsSync(SERVER_BIN), `saios_server binary missing at ${SERVER_BIN}`);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "yuncai-novel-agi-e2e-"));
  const llm = await startDeterministicLlmUpstream();
  let srv = await startServer(dataDir, llm.baseUrl);
  const results = [];

  try {
    // ── 1. 对话直接开书 → Book Proposal Card → 一键建书并写第 1 章 ──
    const created = await srv.rpc("saios_dialogue_create", { title: "小说对话验收" });
    const threadId = created.createdId;
    assert.ok(threadId, "应创建新会话");

    const openRes = await srv.rpc("saios_dialogue_try_novel", {
      args: {
        threadId,
        content: "帮我开一本赛博玄幻小说，主角是失忆修仙黑客",
      },
    });
    assert.equal(openRes.handled, true, "开书指令必须被对话小说引擎接管");
    assert.equal(openRes.message?.novelCard?.kind, "book_proposal", "必须返回开书方案卡片");
    const proposalMsgId = openRes.message.id;

    const commitBook = await srv.rpc("saios_dialogue_novel_commit", {
      args: {
        threadId,
        messageId: proposalMsgId,
        action: "create_book_and_draft_ch1",
      },
    });
    assert.equal(commitBook.book?.title, "赛博剑骨", "应按方案在 novels.db 建书");
    assert.ok(commitBook.book?.chapters?.[0]?.content?.length > 20, "第 1 章应已落盘正文");
    assert.equal(commitBook.activeNovelTarget?.bookId, commitBook.book.id, "会话应绑定 activeNovelTarget");
    const bookId = commitBook.book.id;
    const ch1Id = commitBook.chapterId;
    results.push("1. 对话零门槛开书 + 一键建书并生成第 1 章：PASS");

    // ── 2. 简短追改（把主角对白写狠一点 / 去 AI 味）+ 采纳自动备份修订快照 ──
    const editRes = await srv.rpc("saios_dialogue_try_novel", {
      args: { threadId, content: "把主角对白写狠一点" },
    });
    assert.equal(editRes.handled, true, "有活跃小说时简短追改应直接命中");
    assert.equal(editRes.message?.novelCard?.kind, "chapter_draft");
    assert.equal(editRes.message?.novelCard?.bookId, bookId);

    const deslopRes = await srv.rpc("saios_dialogue_try_novel", {
      args: { threadId, content: "这一章去 AI 味" },
    });
    assert.equal(deslopRes.handled, true);
    assert.equal(deslopRes.message?.novelCard?.mode, "deslop");

    const adopted = await srv.rpc("saios_dialogue_novel_commit", {
      args: {
        threadId,
        messageId: deslopRes.message.id,
        action: "adopt_chapter_draft",
        applyMode: "replace",
      },
    });
    assert.equal(adopted.adopted, true);
    const updatedBook = (adopted.books || []).find((b) => b.id === bookId);
    const updatedCh1 = updatedBook?.chapters?.find((c) => c.id === ch1Id);
    assert.ok(updatedCh1.content.includes("铁皮檐"), "第 1 章正文应更新为去 AI 味版本");
    assert.ok((updatedCh1.revisions || []).length >= 1, "采纳覆盖前必须强制保留原稿快照");
    results.push("2. 简短追改 + 去 AI 味 + 采纳自动建修订快照：PASS");

    // ── 3. 进程重启持久化校验（activeNovelTarget、书库、快照完整恢复） ──
    await srv.stop();
    srv = await startServer(dataDir, llm.baseUrl);
    const afterRestartDlg = await srv.rpc("saios_dialogue_list");
    const restoredThread = (afterRestartDlg.threads || []).find((t) => t.id === threadId);
    assert.equal(restoredThread?.activeNovelTarget?.bookId, bookId, "重启后 activeNovelTarget 必须恢复");
    const afterRestartNovels = await srv.rpc("saios_novel_list");
    const restoredBook = (afterRestartNovels.books || []).find((b) => b.id === bookId);
    assert.ok(restoredBook?.chapters?.[0]?.revisions?.length >= 1, "重启后章节快照必须完整保留");
    results.push("3. 进程重启后活跃小说目标、章节与修订快照完整恢复：PASS");

    // ── 4. 三走向多分支续写 + 采纳分支追加并建备份快照 ──
    const branchRes = await srv.rpc("saios_dialogue_try_novel", {
      args: { threadId, content: "给三个后续走向" },
    });
    assert.equal(branchRes.handled, true);
    assert.equal(branchRes.message?.novelCard?.kind, "continue_branches");
    assert.equal(branchRes.message?.novelCard?.branches?.length, 3, "必须返回 3 条差异走向");

    const adoptBranch = await srv.rpc("saios_dialogue_novel_commit", {
      args: {
        threadId,
        messageId: branchRes.message.id,
        action: "adopt_branch",
        branchId: "b2",
      },
    });
    const bookAfterBranch = (adoptBranch.books || []).find((b) => b.id === bookId);
    assert.ok(bookAfterBranch.chapters[0].content.includes("签名校验码"), "所选反转分支应续写入正文");
    assert.ok(bookAfterBranch.chapters[0].revisions.length >= 2, "采纳分支前应再次留存快照");
    results.push("4. 三走向多分支续写 + 选定反转分支采纳与备份：PASS");

    // ── 5. P2 场景精准正史召回（15 角色长篇中精准召回第 14 号出场角色） ──
    const fifteenChars = Array.from({ length: 15 }, (_, idx) => ({
      id: `cs-e2e-${idx + 1}`,
      name: idx === 13 ? "墨长青" : `配角${String(idx + 1).padStart(2, "0")}`,
      role: idx === 13 ? "暗影剑客" : "配角",
      desire: "生存",
      fear: "暴露",
      belief: "剑道",
      secret: "无",
      currentState: `第${idx + 1}状态`,
      knowledgeBoundary: "未知主网",
      relationships: "",
      canonStatus: "confirmed",
    }));
    const saved15 = await srv.rpc("saios_novel_save", {
      book: {
        id: "book-canon-15",
        title: "长篇防吃设定验证书",
        genre: "玄幻",
        summary: "验证 15 人长篇中第 14 号出场角色不会被截断遗漏。",
        targetWords: 200000,
        chapters: [
          {
            id: "ch-c1",
            title: "第 1 章 引子",
            outline: "铺垫",
            content: "第一章普通内容。",
            volume: "第一卷",
            status: "draft",
            pov: "配角01",
          },
          {
            id: "ch-c2",
            title: "第 2 章 古渡剑客",
            outline: "墨长青现身古渡口拦截商队。",
            content: "江雾散开，墨长青按剑而立。",
            volume: "第一卷",
            status: "draft",
            pov: "墨长青",
          },
        ],
        characterStates: fifteenChars,
      },
    });
    assert.ok((saved15.books || []).some((b) => b.id === "book-canon-15"));
    const beforeCapLen = llm.captured.length;
    const assistRes = await srv.rpc("saios_novel_ai_assist", {
      mode: "continue",
      bookId: "book-canon-15",
      bookTitle: "长篇防吃设定验证书",
      chapterTitle: "第 2 章 古渡剑客",
      outline: "墨长青现身古渡口拦截商队。",
      currentText: "江雾散开，墨长青按剑而立。",
      instruction: "写墨长青出剑一幕",
    });
    const sentToLlm = llm.captured[beforeCapLen]?.user || "";
    assert.ok(sentToLlm.includes("墨长青"), "发给大模型的上下文必须精准召回第 14 号角色墨长青");
    assert.ok(
      (assistRes.usedContextSources || []).some((s) => s.includes("出场人物（精准命中）：墨长青")),
      "usedContextSources 必须标明精准命中墨长青",
    );
    results.push("5. P2 场景精准正史召回（15 角色精准命中第 14 号出场角色）：PASS");

    // ── 6. P1-A 智能拆书 / 拆剧本 → 模板持久化 → 按骨架开原创新书 ──
    const sampleText =
      "凌晨三点，主网审计灯突然全部转红。技术员陈默盯着监控屏，所有外接脚本在同一秒被重写成了一段匿名挑衅。不等他拔掉网线，门外已经传来安全局重靴踩过走廊的脚步声。他没有逃，反而按下回车，把整份审计日志反向推送到了全城公屏。";
    const deconRes = await srv.rpc("saios_novel_deconstruct", {
      title: "赛博悬疑爆款样本",
      sourceKind: "novel",
      rawText: sampleText,
    });
    const tplId = deconRes.template?.id;
    assert.ok(tplId, "拆书必须生成并持久化模板 ID");
    assert.ok(deconRes.template?.chapterBeatTemplate?.length >= 2, "模板必须包含章节节拍公式");

    const tplList = await srv.rpc("saios_novel_templates_list");
    assert.ok((tplList.templates || []).some((t) => t.id === tplId), "模板库列表应持久包含新模板");

    const fromTpl = await srv.rpc("saios_novel_template_create_book", {
      templateId: tplId,
      newTitle: "霓虹问道录",
      newPremise: "失忆算力剑修用漏洞符箓反噬宗门主脑",
      threadId,
    });
    assert.equal(fromTpl.book?.title, "霓虹问道录", "按骨架开新书应生成原创新书并入库");
    assert.ok((fromTpl.book?.styleMemory || []).length >= 2, "原创新书应继承模板文风指纹");
    results.push("6. P1-A 智能拆书入模板库 + 按骨架开 100% 原创新书：PASS");

    // ── 7. P1-B 小说章节转漫剧剧本分镜 → 镜头关键帧直通对话生图队列 ──
    const scriptRes = await srv.rpc("saios_novel_to_script", {
      bookId,
      chapterId: ch1Id,
      targetDurationSecs: 15,
      styleHint: "国漫赛博电影质感",
    });
    const sb = scriptRes.storyboard;
    assert.ok(sb?.scenes?.length >= 2, "转漫剧剧本应输出结构化分镜列表");
    for (const sc of sb.scenes) {
      assert.ok(sc.durationSecs >= 1 && sc.durationSecs <= 10, `单镜时长必须 <= 10s，实得 ${sc.durationSecs}`);
      assert.ok(sc.imagePrompt.length > 5 && sc.videoPrompt.length > 5, "每镜必须自带生图与动态运镜词");
    }
    // 镜 1 imagePrompt 直接送对话生图队列（YZ_FORCE_MOCK=1 演练成图，零付费调用）
    const shotImgRes = await srv.rpc("saios_dialogue_try_image", {
      args: {
        threadId,
        content: `画一张 ${sb.scenes[0].imagePrompt}`,
        count: 1,
      },
    });
    assert.equal(shotImgRes.handled, true, "漫剧镜头生图词应无缝命中对话生图");
    // 等待演练图片落盘
    let imgDone = false;
    for (let i = 0; i < 30; i += 1) {
      const synced = await srv.rpc("saios_dialogue_sync_media", { threadId });
      const th = (synced.threads || []).find((t) => t.id === threadId);
      const lastMediaMsg = [...(th?.messages || [])].reverse().find((m) => (m.media || []).length > 0);
      if (lastMediaMsg?.media?.[0]?.status === "done" && lastMediaMsg.media[0].filePath) {
        assert.ok(fs.existsSync(lastMediaMsg.media[0].filePath), "关键帧演练图片文件必须真实可读");
        imgDone = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.ok(imgDone, "漫剧镜头关键帧应在对话中成功落盘");
    results.push("7. P1-B 小说转漫剧剧本（单镜 ≤10s）+ 关键帧直通对话生图：PASS");

    // ── 8. 防误抢守卫验证：有活跃小说时，画图/视频/普通问答绝不误入小说引擎 ──
    for (const guardPrompt of [
      "画两张雨天书店的海报",
      "把这张做成 5 秒视频，镜头慢慢推进",
      "赛博朋克是什么",
      "暖色是什么",
      "再暖一点",
    ]) {
      const guardRes = await srv.rpc("saios_dialogue_try_novel", {
        args: { threadId, content: guardPrompt },
      });
      assert.equal(guardRes.handled, false, `小说引擎绝不能误抢：「${guardPrompt}」`);
    }
    results.push("8. 防误抢守卫（画图/视频/普通问答均 handled=false）：PASS");

    console.log("\n=== 云章 · 小说 AGI 无界面端到端验收全部通过 ===");
    for (const line of results) console.log(`  ✓ ${line}`);
    console.log(`  总计：${results.length}/${results.length} 项 PASS（隔离目录 + 本地确定性模拟上游，零真实付费调用）\n`);
  } finally {
    await srv.stop().catch(() => {});
    await llm.close().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("\n[NOVEL AGI ACCEPTANCE FAILED]\n", err);
  process.exit(1);
});
