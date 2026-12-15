import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { isTauriEnv, saiosRpc, type KnowledgeDoc } from "../../../saios/saios-api";
import { reviewNleRenderedVideo } from "../../../redesign/nle/nle-api";
import type {
  DailyThinkingThread,
  LinkedKnowledgeRef,
  VideoBriefAttachment,
} from "../types/roundtable";

/** 从云章持久知识库读取已有文档，供每日圆桌按需挂载为组织长期记忆。 */
export async function listOrganizationKnowledgeDocs(): Promise<LinkedKnowledgeRef[]> {
  if (!isTauriEnv()) return [];
  try {
    const res = await saiosRpc<{ docs?: KnowledgeDoc[] }>("saios_knowledge_list");
    return (res.docs ?? []).map((doc) => ({
      id: doc.id,
      title: doc.title,
      excerpt: doc.content.replace(/\s+/g, " ").trim().slice(0, 160),
      source: "knowledge_base",
    }));
  } catch {
    return [];
  }
}

/** 格式化今日组织探讨为标准 Markdown 思维复利文档。 */
export function formatThreadAsMarkdown(thread: DailyThinkingThread): string {
  const syn = thread.synthesis;
  const starred = thread.messages.filter((m) => m.starred);
  const lines: string[] = [
    `# ${thread.title}`,
    "",
    `- 日期：${thread.dateKey}`,
    `- 讨论模式：${thread.discussionMode}`,
    thread.sourceUrl ? `- 来源链接：${thread.sourceUrl}` : "",
    "",
    "## 一、今日案头拆解",
    thread.observedFacts ? `- **看到的画面/事实**：${thread.observedFacts}` : "",
    thread.commentHighlights ? `- **评论区/原文高频声音**：${thread.commentHighlights}` : "",
    thread.personalTrigger ? `- **我的直觉触动**：${thread.personalTrigger}` : "",
    thread.videoBrief?.vlmSummary
      ? `- **视频视觉简报 (${thread.videoBrief.vlmModel ?? "VLM"})**：${thread.videoBrief.vlmSummary}`
      : "",
    "",
    "## 二、组织圆桌交锋记录",
    ...(thread.messages.length > 0
      ? thread.messages.map((m) => {
          const head =
            m.roleType === "user"
              ? `### 第 ${m.round} 轮 · 主持人（我）`
              : `### 第 ${m.round} 轮 · ${m.authorName}（${m.authorTitle}${m.moveKind ? ` · ${m.moveKind}` : ""}${m.replyTo ? ` → 回应 ${m.replyTo}` : ""}）`;
          const claim = m.coreClaim ? `> **核心判断**：${m.coreClaim}\n\n` : "";
          const starMark = m.starred ? " ⭐[金句]" : "";
          return `${head}${starMark}\n${claim}${m.content}`;
        })
      : ["（尚无发言）"]),
  ];

  if (starred.length > 0) {
    lines.push(
      "",
      "## 三、主持人标星金句",
      ...starred.map((s) => `- **${s.authorName}**：${s.content}`),
    );
  }

  if (syn) {
    lines.push(
      "",
      "## 四、组织收敛与创作出发点",
      `- **开篇钩子**：${syn.hook}`,
      `- **候选标题**：${syn.titleCandidates.join(" / ")}`,
      "",
      "### 组织共识",
      ...syn.consensus.map((c) => `- ${c}`),
      "",
      "### 对峙分歧",
      ...(syn.clashes.length > 0
        ? syn.clashes.map((cl) => `- **${cl.topic}**：${cl.sideA} **vs** ${cl.sideB}`)
        : syn.tensions.map((t) => `- ${t}`)),
      "",
      "### 图文骨架",
      ...syn.editorialOutline.map((o, i) => `${i + 1}. ${o}`),
      "",
      "### 短视频分镜初稿",
      `- **立意核心**：${syn.videoAngle}`,
      ...(syn.videoSceneDrafts.length > 0
        ? syn.videoSceneDrafts.map(
            (sc, idx) =>
              `${idx + 1}. **${sc.title}**（${sc.durationSec}s）\n   - 画面：${sc.visual}\n   - 口播：${sc.narration}`,
          )
        : syn.videoVisualNotes.map((v, idx) => `${idx + 1}. ${v}`)),
    );
  }

  return lines.filter((line) => line !== undefined).join("\n").replace(/\n{3,}/g, "\n\n");
}

/** 一键把探讨记录真正写入云章持久知识库并同步导出 .md。 */
export async function archiveThreadToKnowledgeBase(thread: DailyThinkingThread): Promise<{
  title: string;
  docCount: number;
}> {
  if (!isTauriEnv()) {
    throw new Error("沉淀到云章本地知识库需要在云章桌面端运行；当前可使用「导出 .md」保存笔记");
  }
  const title = `[每日思考 ${thread.dateKey}] ${thread.title}`.slice(0, 80);
  const markdown = formatThreadAsMarkdown(thread);
  const res = await saiosRpc<{ docs?: KnowledgeDoc[] }>("saios_knowledge_add_doc", {
    title,
    category: "每日思考",
    content: markdown,
    tags: ["每日探讨", thread.dateKey, thread.sourceKind === "video" ? "视频思考" : "思考沉淀"],
  });
  return {
    title,
    docCount: res.docs?.length ?? 0,
  };
}

/** 读取并抽 4 帧实看指定本地视频文件，作为圆桌讨论的视觉案头简报。 */
export async function analyzeVideoFileForBrief(
  filePath: string,
  goalHint: string,
): Promise<VideoBriefAttachment> {
  if (!isTauriEnv()) {
    throw new Error("读取并识帧本地视频需要在云章桌面端运行");
  }
  const cleanPath = filePath.trim();
  if (!cleanPath) {
    throw new Error("请提供有效的本地视频文件路径");
  }
  const review = await reviewNleRenderedVideo({
    outputPath: cleanPath,
    goal:
      goalHint ||
      "客观描述视频画面内容、人物神态动作、场景氛围与叙事反差，用于团队探讨案头简报",
    clipSummaries: [],
    maxFrames: 4,
  });

  const fileName = cleanPath.split(/[\\/]/).pop() || cleanPath;
  return {
    path: cleanPath,
    fileName,
    frames: review.inspectedFrames ?? [],
    vlmSummary:
      review.source === "vision" && review.summary
        ? review.summary
        : review.note || "已抽取关键帧（未检测到云端视觉模型，已保留 4 帧缩略图供人工对照）",
    vlmModel: review.model ?? undefined,
    analyzedAt: Date.now(),
  };
}

/** 选择本地视频并调用 VLM 实看抽 4 帧，作为圆桌讨论的真实视觉案头简报。 */
export async function pickAndAnalyzeVideoForBrief(goalHint: string): Promise<VideoBriefAttachment | null> {
  if (!isTauriEnv()) {
    throw new Error("读取并识帧本地视频需要在云章桌面端运行");
  }
  const picked = await openDialog({
    title: "选择今日探讨的参考视频（将抽取 4 帧送视觉模型整理案头简报）",
    multiple: false,
    filters: [{ name: "视频文件", extensions: ["mp4", "mov", "mkv", "webm", "m4v"] }],
  });
  const filePath = Array.isArray(picked) ? picked[0] : picked;
  if (!filePath) return null;
  return analyzeVideoFileForBrief(filePath, goalHint);
}
