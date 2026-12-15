/**
 * 歧路档案创作包（yuncai-story-pack/v1）解析与工作区映射（纯函数，无 IO）。
 *
 * 将歧路档案导出的 JSON 转化为云章工作区的：
 *   - 项目名
 *   - 项目级创作记忆（风格基调、题材色板、负向约束）
 *   - 首镜创作提示词与导入摘要
 */

export type YuncaiStoryPackCharacter = {
  id?: string;
  name: string;
  role?: string;
  appearance?: string;
  behavior?: string;
  weakness?: string;
  imageUrl?: string;
};

export type YuncaiStoryPackChapter = {
  chapter: number;
  title: string;
  goal?: string;
  conflict?: string;
  hook?: string;
};

export type YuncaiStoryPackShot = {
  shot: string;
  title: string;
  prompt: string;
  imageUrl?: string;
};

export type YuncaiStoryPack = {
  format: "yuncai-story-pack/v1";
  exportedAt?: string;
  source?: string;
  project: {
    id?: string;
    title: string;
    genre?: string;
    genreName?: string;
    dimension?: string;
    style?: string;
    difficulty?: string;
    size?: string;
    place?: string;
    logline?: string;
    task?: string;
    driver?: string;
    mechanism?: string;
    truth?: string;
    reward?: string;
    cost?: string;
    coverUrl?: string;
  };
  worldRules: string[];
  keyChoices: string[];
  characters: YuncaiStoryPackCharacter[];
  chapters: YuncaiStoryPackChapter[];
  storyboardPrompts: YuncaiStoryPackShot[];
};

export type WorkspaceSeedFromStoryPack = {
  projectName: string;
  styleDirectives: string;
  palette: string[];
  bannedElements: string;
  initialPrompt: string;
  summary: string;
};

const GENRE_PALETTES: Record<string, string[]> = {
  horror: ["#141014", "#A3393E", "#D8BDA9"],
  urban_martial: ["#181D24", "#C98A3D", "#E6DFD5"],
  cultivation: ["#16201D", "#4F8F7D", "#D9B978"],
};

export function parseYuncaiStoryPack(
  rawText: string,
): { ok: true; pack: YuncaiStoryPack } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, error: "文件不是有效的 JSON 格式。" };
  }
  if (!parsed || typeof parsed !== "object") {
    return { ok: false, error: "文件内容为空或结构无效。" };
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.format !== "yuncai-story-pack/v1") {
    return {
      ok: false,
      error: "不支持的设定包格式（需要 yuncai-story-pack/v1）。",
    };
  }
  const project = obj.project as Record<string, unknown> | undefined;
  const title = typeof project?.title === "string" ? project.title.trim() : "";
  if (!title) {
    return { ok: false, error: "设定包缺少 project.title 标题字段。" };
  }

  const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
  const strList = (v: unknown): string[] =>
    Array.isArray(v) ? v.map(str).filter(Boolean) : [];

  const characters: YuncaiStoryPackCharacter[] = Array.isArray(obj.characters)
    ? obj.characters
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
        .map((item) => ({
          id: str(item.id) || undefined,
          name: str(item.name) || "未命名角色",
          role: str(item.role) || undefined,
          appearance: str(item.appearance) || undefined,
          behavior: str(item.behavior) || undefined,
          weakness: str(item.weakness) || undefined,
          imageUrl: str(item.imageUrl) || undefined,
        }))
    : [];

  const chapters: YuncaiStoryPackChapter[] = Array.isArray(obj.chapters)
    ? obj.chapters
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
        .map((item, idx) => ({
          chapter: Number(item.chapter) || idx + 1,
          title: str(item.title) || `第 ${idx + 1} 章`,
          goal: str(item.goal) || undefined,
          conflict: str(item.conflict) || undefined,
          hook: str(item.hook) || undefined,
        }))
    : [];

  const storyboardPrompts: YuncaiStoryPackShot[] = Array.isArray(obj.storyboardPrompts)
    ? obj.storyboardPrompts
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
        .map((item, idx) => ({
          shot: str(item.shot) || `shot-${idx}`,
          title: str(item.title) || `镜头 ${idx + 1}`,
          prompt: str(item.prompt),
          imageUrl: str(item.imageUrl) || undefined,
        }))
        .filter((item) => Boolean(item.prompt))
    : [];

  return {
    ok: true,
    pack: {
      format: "yuncai-story-pack/v1",
      exportedAt: str(obj.exportedAt) || undefined,
      source: str(obj.source) || undefined,
      project: {
        id: str(project?.id) || undefined,
        title,
        genre: str(project?.genre) || "horror",
        genreName: str(project?.genreName) || undefined,
        dimension: str(project?.dimension) || undefined,
        style: str(project?.style) || undefined,
        difficulty: str(project?.difficulty) || undefined,
        size: str(project?.size) || undefined,
        place: str(project?.place) || undefined,
        logline: str(project?.logline) || undefined,
        task: str(project?.task) || undefined,
        driver: str(project?.driver) || undefined,
        mechanism: str(project?.mechanism) || undefined,
        truth: str(project?.truth) || undefined,
        reward: str(project?.reward) || undefined,
        cost: str(project?.cost) || undefined,
        coverUrl: str(project?.coverUrl) || undefined,
      },
      worldRules: strList(obj.worldRules),
      keyChoices: strList(obj.keyChoices),
      characters,
      chapters,
      storyboardPrompts,
    },
  };
}

export function buildWorkspaceSeedFromStoryPack(
  pack: YuncaiStoryPack,
): WorkspaceSeedFromStoryPack {
  const { project, characters, chapters, storyboardPrompts } = pack;
  const genreKey = project.genre || "horror";
  const rawName = project.genreName ? `${project.title} · ${project.genreName}` : project.title;
  const projectName = rawName.slice(0, 80);

  const styleParts = [
    project.genreName,
    project.style,
    project.dimension,
    project.place ? `核心舞台：${project.place}` : "",
    characters.length
      ? `关键角色：${characters
          .slice(0, 3)
          .map((c) => (c.appearance ? `${c.name}（${c.appearance.slice(0, 30)}）` : c.name))
          .join("、")}`
      : "",
  ].filter(Boolean);

  const firstShot = storyboardPrompts[0]?.prompt;
  const initialPrompt =
    firstShot ||
    [project.style, project.place, project.logline].filter(Boolean).join("，").slice(0, 240);

  const palette = GENRE_PALETTES[genreKey] ?? GENRE_PALETTES.horror;
  const summary = `已导入「${project.title}」（${chapters.length} 章细纲 · ${characters.length} 个角色 · ${storyboardPrompts.length} 条分镜提示词），已写入项目创作记忆并预填首镜提示词。`;

  return {
    projectName,
    styleDirectives: styleParts.join("；"),
    palette,
    bannedElements: "禁止画面中出现乱码文字、水印或界面边框",
    initialPrompt,
    summary,
  };
}

const STORY_PACK_KEY_PREFIX = "yuncai.workspace.storypack.";

export function saveProjectStoryPack(
  projectId: string,
  pack: YuncaiStoryPack,
  store?: Storage | null,
): void {
  const s = store ?? (typeof window !== "undefined" ? window.localStorage : null);
  if (!s || !projectId) return;
  try {
    s.setItem(`${STORY_PACK_KEY_PREFIX}${projectId}`, JSON.stringify(pack));
  } catch {
    /* quota or private mode: ignore */
  }
}

export function loadProjectStoryPack(
  projectId: string | null | undefined,
  store?: Storage | null,
): YuncaiStoryPack | null {
  const s = store ?? (typeof window !== "undefined" ? window.localStorage : null);
  if (!s || !projectId) return null;
  try {
    const raw = s.getItem(`${STORY_PACK_KEY_PREFIX}${projectId}`);
    if (!raw) return null;
    const parsed = parseYuncaiStoryPack(raw);
    return parsed.ok ? parsed.pack : null;
  } catch {
    return null;
  }
}

export function buildCharacterPromptFromPack(
  pack: YuncaiStoryPack,
  character: YuncaiStoryPackCharacter,
): string {
  const { project } = pack;
  return [
    project.style || project.genreName,
    `角色定妆概念图：${character.name}`,
    character.appearance ? `外形特征：${character.appearance}` : "",
    character.behavior ? `神态动作：${character.behavior}` : "",
    project.place ? `背景环境：${project.place}` : "",
    "单人全身立绘，构图清晰，细节丰富，无文字无水印",
  ]
    .filter(Boolean)
    .join("，");
}

