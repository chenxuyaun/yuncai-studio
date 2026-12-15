import { afterEach, describe, expect, it, vi } from "vitest";
import { knowledgeSearch, type KnowledgeHit } from "./api-resources";

const hit: KnowledgeHit = {
  id: "hit-1",
  docId: "wiki-INDEX",
  file: "INDEX.md",
  heading: "谋篇",
  line: 12,
  anchor: "谋篇",
  snippet: "先定冲突，再定结构。",
  score: 3.2,
  url: "https://yuncai.site/knowledge/INDEX.md#谋篇",
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("knowledgeSearch", () => {
  it("Web 端走回环 HTTP RPC，而不是静默返回空数组", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ ok: true, data: [hit] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const hits = await knowledgeSearch(" 谋篇 ", 5);
    expect(hits).toHaveLength(1);
    expect(hits[0].heading).toBe("谋篇");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain("/api/saios/rpc/knowledge_search");
    expect(JSON.parse(String(init.body))).toEqual({ query: "谋篇", limit: 5 });
  });

  it("检索服务失败时抛出可展示错误，调用方保留输入", async () => {
    vi.stubGlobal("fetch", vi.fn(async () =>
      new Response(JSON.stringify({ ok: false, code: "RPC_ERROR", error: "知识库检索失败：HTTP 502" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      }),
    ));
    await expect(knowledgeSearch("谋篇")).rejects.toThrow("HTTP 502");
  });

  it("空关键词不发请求", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(await knowledgeSearch("   ")).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
