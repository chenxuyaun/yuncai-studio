import { describe, expect, it } from "vitest";

import {
  buildCharacterPromptFromPack,
  buildWorkspaceSeedFromStoryPack,
  loadProjectStoryPack,
  parseYuncaiStoryPack,
  saveProjectStoryPack,
} from "./story-pack-import";

describe("story-pack-import", () => {
  it("parses a valid yuncai-story-pack/v1 payload and builds workspace seed", () => {
    const raw = JSON.stringify({
      format: "yuncai-story-pack/v1",
      source: "dread-archive",
      project: {
        id: "CASE-888",
        title: "青崖外门功法试",
        genre: "cultivation",
        genreName: "修仙玄幻",
        dimension: "宗门洞天",
        style: "古典仙侠",
        place: "云海试剑台",
        logline: "弟子在青崖外门试剑台运转功法，察觉灵脉异常。",
      },
      worldRules: ["规则一：守住心神", "规则二：不可逆行周天"],
      keyChoices: ["顺势破境或暂退自保"],
      characters: [
        { name: "外门执事", appearance: "灰袍持牌", imageUrl: "https://horror.yuncai.site/media/k/entity-0" },
        { name: "地脉灵犬", appearance: "石纹灵兽", imageUrl: "https://horror.yuncai.site/media/k/entity-1" },
      ],
      chapters: [
        { chapter: 1, title: "初入云海试剑台" },
        { chapter: 2, title: "宗门戒律的边界" },
      ],
      storyboardPrompts: [
        { shot: "scene", title: "云海试剑台 · 建立镜头", prompt: "古典仙侠，宗门洞天，云海试剑台全景" },
      ],
    });

    const parsed = parseYuncaiStoryPack(raw);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const seed = buildWorkspaceSeedFromStoryPack(parsed.pack);
    expect(seed.projectName).toBe("青崖外门功法试 · 修仙玄幻");
    expect(seed.styleDirectives).toContain("古典仙侠");
    expect(seed.styleDirectives).toContain("外门执事");
    expect(seed.palette).toEqual(["#16201D", "#4F8F7D", "#D9B978"]);
    expect(seed.initialPrompt).toContain("云海试剑台全景");
    expect(seed.summary).toContain("2 章细纲");
    expect(seed.summary).toContain("2 个角色");
  });

  it("rejects invalid JSON or unsupported format cleanly", () => {
    const badJson = parseYuncaiStoryPack("{not-json");
    expect(badJson.ok).toBe(false);

    const wrongFormat = parseYuncaiStoryPack(JSON.stringify({ format: "other/v1", project: { title: "x" } }));
    expect(wrongFormat.ok).toBe(false);
    if (!wrongFormat.ok) {
      expect(wrongFormat.error).toContain("yuncai-story-pack/v1");
    }
  });

  it("persists story pack per project and builds character prompts", () => {
    const bag = new Map<string, string>();
    const fakeStorage = {
      getItem: (k: string) => bag.get(k) ?? null,
      setItem: (k: string, v: string) => {
        bag.set(k, v);
      },
    } as unknown as Storage;

    const parsed = parseYuncaiStoryPack(
      JSON.stringify({
        format: "yuncai-story-pack/v1",
        project: { title: "第七号武馆试炼", genre: "urban_martial", style: "现代武道", place: "第七号训练场" },
        worldRules: ["规则一"],
        characters: [{ name: "总教头", appearance: "玄色劲装", behavior: "抱臂观战" }],
        chapters: [{ chapter: 1, title: "入场考核" }],
        storyboardPrompts: [],
      }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    saveProjectStoryPack("proj-1", parsed.pack, fakeStorage);
    const loaded = loadProjectStoryPack("proj-1", fakeStorage);
    expect(loaded?.project.title).toBe("第七号武馆试炼");
    expect(loadProjectStoryPack("proj-other", fakeStorage)).toBeNull();

    const charPrompt = buildCharacterPromptFromPack(parsed.pack, parsed.pack.characters[0]);
    expect(charPrompt).toContain("总教头");
    expect(charPrompt).toContain("玄色劲装");
    expect(charPrompt).toContain("现代武道");
  });
});
