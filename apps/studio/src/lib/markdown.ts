/**
 * 极简 Markdown → HTML（够用于项目文档：标题、粗体/斜体、行内代码、代码块、列表、引用、链接、分隔线）。
 *
 * 为什么自己写：仓库里没有 markdown 依赖，而文档只有 6 篇、结构简单；
 * 引一个库要动 lockfile 与构建，成本大于收益。
 *
 * 安全：**先转义 HTML**，再生成我们自己认识的标签；不解析原始 HTML，
 * 所以文档里的 `<script>` 只会显示成文字。
 */

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/** 转义 HTML，防止文档内容注入标签。 */
export function escapeHtml(text: string): string {
  return String(text ?? "").replace(/[&<>"']/g, (ch) => ESCAPES[ch] ?? ch);
}

/** 行内元素：代码 → 粗体 → 斜体 → 链接。输入必须已经转义。 */
function inline(escaped: string): string {
  let out = escaped.replace(/`([^`]+)`/g, '<code class="md-code">$1</code>');
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/(^|[^*])\*([^*]+)\*/g, "$1<em>$2</em>");
  out = out.replace(
    /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
    '<a class="md-link" href="$2" target="_blank" rel="noreferrer">$1</a>',
  );
  return out;
}

/**
 * 渲染 Markdown。返回值是**可信 HTML**（内容已转义，只含我们生成的标签），
 * 调用方可以直接 `dangerouslySetInnerHTML`。
 *
 * `lineAnchors`（AKOS 一期，知识库搜索跳锚点用）：给每个渲染出的块元素盖
 * `data-l="<源行号>"` 属性（1-based，指该块在原文里的起始行）；属性值是我们
 * 自己算的数字，不引入注入面。文档页用 `querySelector('[data-l="N"]')`
 * 定位检索命中的段落。
 */
export function renderMarkdown(source: string, options: { lineAnchors?: boolean } = {}): string {
  const anchors = options.lineAnchors === true;
  const attr = (line: number) => (anchors ? ` data-l="${line}"` : "");
  const lines = String(source ?? "").replace(/\r\n/g, "\n").split("\n");
  const html: string[] = [];
  let inCode = false;
  let listType: "ul" | "ol" | null = null;

  const closeList = () => {
    if (listType) {
      html.push(`</${listType}>`);
      listType = null;
    }
  };

  for (let index = 0; index < lines.length; index++) {
    const raw = lines[index];
    const lineNo = index + 1;
    const line = raw.replace(/\s+$/, "");

    if (line.trimStart().startsWith("```")) {
      closeList();
      if (inCode) {
        html.push("</code></pre>");
        inCode = false;
      } else {
        html.push(`<pre class="md-pre"${attr(lineNo)}><code>`);
        inCode = true;
      }
      continue;
    }
    if (inCode) {
      html.push(escapeHtml(raw));
      continue;
    }

    if (!line.trim()) {
      closeList();
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      closeList();
      const level = heading[1].length;
      html.push(
        `<h${level} class="md-h${level}"${attr(lineNo)}>${inline(escapeHtml(heading[2]))}</h${level}>`,
      );
      continue;
    }

    if (/^([-*_])\1{2,}$/.test(line.trim())) {
      closeList();
      html.push(`<hr class="md-hr"${attr(lineNo)} />`);
      continue;
    }

    const quote = /^>\s?(.*)$/.exec(line);
    if (quote) {
      closeList();
      html.push(`<blockquote class="md-quote"${attr(lineNo)}>${inline(escapeHtml(quote[1]))}</blockquote>`);
      continue;
    }

    const ordered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (ordered) {
      if (listType !== "ol") {
        closeList();
        html.push(`<ol class="md-list"${attr(lineNo)}>`);
        listType = "ol";
      }
      html.push(`<li${attr(lineNo)}>${inline(escapeHtml(ordered[1]))}</li>`);
      continue;
    }

    const bullet = /^\s*[-*+]\s+(.*)$/.exec(line);
    if (bullet) {
      if (listType !== "ul") {
        closeList();
        html.push(`<ul class="md-list"${attr(lineNo)}>`);
        listType = "ul";
      }
      html.push(`<li${attr(lineNo)}>${inline(escapeHtml(bullet[1]))}</li>`);
      continue;
    }

    closeList();
    html.push(`<p class="md-p"${attr(lineNo)}>${inline(escapeHtml(line))}</p>`);
  }

  closeList();
  if (inCode) html.push("</code></pre>");
  return html.join("\n");
}
