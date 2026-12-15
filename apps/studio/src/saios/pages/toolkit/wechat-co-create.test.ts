import { beforeEach, describe, expect, it } from "vitest";
import {
  buildXiaohongshuHandoffPayload,
  consumeHandrawArticleHandoff,
  formatGroundedFactsText,
  HANDRAW_ARTICLE_HANDOFF_KEY,
  handoffArticleToHandraw,
  insertIllustrationsIntoMarkdown,
} from "./wechat-co-create";

function createMemoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => store.clear(),
  };
}

describe("wechat-co-create handoff", () => {
  beforeEach(() => {
    Object.defineProperty(globalThis, "localStorage", {
      value: createMemoryStorage(),
      configurable: true,
    });
  });

  it("transfers title and article body once then clears storage", () => {
    handoffArticleToHandraw({
      title: "AI一天写100篇，为什么爆款还是少数人的",
      article: "正文第一段\n\n正文第二段",
    });

    const first = consumeHandrawArticleHandoff();
    expect(first).toEqual({
      title: "AI一天写100篇，为什么爆款还是少数人的",
      article: "正文第一段\n\n正文第二段",
    });

    expect(consumeHandrawArticleHandoff()).toBeNull();
  });

  it("returns null safely on malformed storage payload", () => {
    globalThis.localStorage.setItem(HANDRAW_ARTICLE_HANDOFF_KEY, "{bad-json");
    expect(consumeHandrawArticleHandoff()).toBeNull();
  });

  it("formats retrieved web search items into grounded prompt context", () => {
    const text = formatGroundedFactsText(
      [
        {
          id: "w1",
          title: "张朝阳谈搜狐未入局大模型",
          url: "https://example.com/1",
          snippet: "公开访谈原文摘要",
          source: "example.com",
        },
      ],
      "实时联网 2026-11-30",
    );
    expect(text).toContain("全网实时检索事实");
    expect(text).toContain("张朝阳谈搜狐未入局大模型");
    expect(text).toContain("https://example.com/1");
    expect(formatGroundedFactsText([])).toBe("");
  });

  it("inserts hand-drawn illustrations under matching markdown sections", () => {
    const md = "### 第一节\n内容一。\n\n### 第二节\n内容二。";
    const out = insertIllustrationsIntoMarkdown(md, [
      { heading: "第一节", imagePath: "C:\\tmp\\a.png" },
      { heading: "第二节", imagePath: "C:\\tmp\\b.png" },
    ]);
    expect(out).toContain("![手绘插图：第一节](C:\\tmp\\a.png)");
    expect(out).toContain("![手绘插图：第二节](C:\\tmp\\b.png)");
  });

  it("builds a <=20-char Xiaohongshu title and hashtag-ready body", () => {
    const xhs = buildXiaohongshuHandoffPayload({
      title: "他把提示词整理成一本手册，公司拿着这本手册裁了他？",
      draft: "### 小标题\n第一段扎实内容，字数足够长，用来验证小红书正文摘要提取。\n\n第二段内容同样超过二十个字。",
      topic: "AI漫剧",
    });
    expect(xhs.title.length).toBeLessThanOrEqual(20);
    expect(xhs.body).toContain("#AI漫剧");
    expect(xhs.body).toContain("第一段扎实内容");
  });
});
