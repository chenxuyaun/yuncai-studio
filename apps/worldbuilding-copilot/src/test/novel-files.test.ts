import { describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import { parseNovelFile } from "../novel";

const BODY =
  "潮汐历法是海港城的制度。潮汐历法规定，每次大潮为一月。守钟人每天记录潮汐历法。".repeat(8);

describe("参考小说文件解析", () => {
  it("解析 DOCX 的段落文本", async () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:body>
          <w:p><w:r><w:t>第一章 潮声</w:t></w:r></w:p>
          <w:p><w:r><w:t>${BODY}</w:t></w:r></w:p>
        </w:body>
      </w:document>`;
    const bytes = zipSync({ "word/document.xml": strToU8(xml) });
    const parsed = await parseNovelFile(new File([bytes], "测试.docx"));
    expect(parsed.format).toBe("docx");
    expect(parsed.text).toContain("第一章 潮声");
    expect(parsed.text).toContain("潮汐历法");
    expect(parsed.text).not.toContain("<w:t>");
  });

  it("解析 EPUB 的 spine 正文与标题", async () => {
    const container = `<?xml version="1.0"?>
      <container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0">
        <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
      </container>`;
    const opf = `<?xml version="1.0" encoding="UTF-8"?>
      <package xmlns="http://www.idpf.org/2007/opf" version="2.0">
        <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>测试 EPUB</dc:title></metadata>
        <manifest><item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/></manifest>
        <spine><itemref idref="ch1"/></spine>
      </package>`;
    const chapter = `<?xml version="1.0" encoding="UTF-8"?>
      <html xmlns="http://www.w3.org/1999/xhtml"><head><title>第一章</title></head>
      <body><h1>第一章 潮声</h1><p>${BODY}</p></body></html>`;
    const bytes = zipSync({
      "META-INF/container.xml": strToU8(container),
      "OEBPS/content.opf": strToU8(opf),
      "OEBPS/ch1.xhtml": strToU8(chapter),
    });
    const parsed = await parseNovelFile(new File([bytes], "test.epub"));
    expect(parsed.format).toBe("epub");
    expect(parsed.name).toBe("测试 EPUB");
    expect(parsed.text).toContain("第一章 潮声");
    expect(parsed.text).toContain("潮汐历法");
    expect(parsed.text).not.toContain("<p>");
  });

  it("解析章节 JSON（参考小说专用结构）", async () => {
    const json = {
      schemaVersion: 1,
      kind: "worldbuilding-reference-book",
      name: "测试 JSON",
      frontMatter: "作者：测试",
      chapters: [
        { index: 1, title: "第一章 潮声", content: BODY },
        { index: 2, title: "第二章 盐路", content: BODY },
      ],
    };
    const parsed = await parseNovelFile(new File([JSON.stringify(json)], "book.json"));
    expect(parsed.format).toBe("json");
    expect(parsed.name).toBe("测试 JSON");
    expect(parsed.text).toContain("第一章 潮声");
    expect(parsed.text).toContain("第二章 盐路");
    expect(parsed.text).toContain("潮汐历法");
  });

  it("拒绝过短正文", async () => {
    await expect(parseNovelFile(new File(["太短了"], "short.txt"))).rejects.toThrow(/少于 200 字/);
  });
});
