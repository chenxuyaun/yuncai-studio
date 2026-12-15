/**
 * BM25 检索内核（零依赖，Node ≥22 标准库）。
 *
 * 为什么不用现成库：语料只有 ~30KB（6 raw + 5 wiki），BM25 几十行就够，
 * 引依赖反而给 1.9G 内存的服务器添负担（AKOS 方案 §5：不上向量库）。
 *
 * 分词策略（方案 D3）：CJK 取 bigram（单字成串时取单字），
 * 拉丁串按连字符/驼峰切词后小写（`sceneSpecSchema` → scene/spec/schema，
 * `deepseek-v4-pro-0813` → deepseek/v4/pro/0813）。
 */

/** 分词：返回 token 数组（含重复）。 */
export function tokenize(text) {
  const out = [];
  const source = String(text ?? "");
  for (const m of source.matchAll(/[\u4e00-\u9fff\u3400-\u4dbf]+|[A-Za-z0-9][A-Za-z0-9_+#./-]*/g)) {
    const run = m[0];
    if (/[\u4e00-\u9fff\u3400-\u4dbf]/.test(run)) {
      if (run.length === 1) out.push(run);
      else for (let i = 0; i < run.length - 1; i++) out.push(run.slice(i, i + 2));
      continue;
    }
    for (const part of run.split(/[^A-Za-z0-9]+/)) {
      if (!part) continue;
      // 驼峰切分：小写→大写边界，或连续大写后接「大写+小写」（如 SceneSpec 的 S|pec 不切、Sce|neSpec 切在 e|S）。
      for (const piece of part.split(/(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/)) {
        if (piece) out.push(piece.toLowerCase());
      }
    }
  }
  return out;
}

/**
 * 建 BM25 索引。
 * @param blocks [{id, docId, file, title, heading, line, anchor, text}]
 * 标题/小节标题权重靠重复计 token 实现：title ×3、heading ×2、正文 ×1。
 */
export function buildIndex(blocks) {
  const docs = blocks.map((block) => ({
    ...block,
    tokens: tokenize(`${block.title} ${block.title} ${block.title} ${block.heading} ${block.heading} ${block.text}`),
  }));
  const df = new Map();
  for (const doc of docs) {
    for (const token of new Set(doc.tokens)) df.set(token, (df.get(token) ?? 0) + 1);
  }
  const avgLen = docs.reduce((sum, doc) => sum + doc.tokens.length, 0) / Math.max(1, docs.length);
  return { docs, df, avgLen, N: docs.length, builtAt: Date.now() };
}

/**
 * 查询扩展词表（小语料 + 中英混排的现实：raw 是英文、wiki 是中文）。
 * 查询侧双向展开：命中任一语言形态都算相关。只收录语料里真实出现的对应关系，
 * 不做开放同义词典——6 篇语料的词表是可枚举的。
 */
const SYNONYMS = new Map(
  Object.entries({
    demo: ["演示", "录屏", "示范"],
    演示: ["demo", "录屏"],
    录屏: ["demo", "演示"],
    示范: ["demo"],
    browser: ["浏览器", "网页"],
    浏览器: ["browser", "chromium"],
    chromium: ["浏览器"],
    pdf: ["文档"],
    文档: ["pdf"],
    prompt: ["提示词"],
    提示词: ["prompt"],
    docker: ["容器", "container"],
    容器: ["docker", "container"],
    avatar: ["头像", "吉祥物", "水豚"],
    头像: ["avatar", "吉祥物"],
    吉祥物: ["avatar", "水豚"],
    scene: ["场景", "小镇"],
    场景: ["scene"],
    小镇: ["scene", "场景"],
    stardust: ["星尘", "粒子"],
    星尘: ["stardust", "粒子"],
    send: ["发送"],
    发送: ["send"],
    stop: ["停止", "打断"],
    停止: ["stop", "打断"],
    draft: ["草稿"],
    草稿: ["draft"],
    openbot: ["机器人适配器"],
    queue: ["队列"],
    队列: ["queue"],
    wiki: ["知识库"],
    知识库: ["wiki"],
    // 中文口语「怎么跑起来/启动」≈ run（corpus 里 Run the agent browser demo 等标题）
    跑起: ["run"],
    起来: ["run"],
    么跑: ["run"],
    启动: ["run"],
    安装: ["install", "run"],
    install: ["安装"],
  }).filter(([, v]) => v.length > 0),
);

/** BM25 查询。返回 [{block, score}] 按 score 降序，最多 limit 条（score>0 才返回）。 */
export function search(index, query, limit = 10) {
  const k1 = 1.5;
  const b = 0.75;
  const queryTokens = tokenize(query).flatMap((token) => [token, ...(SYNONYMS.get(token) ?? [])]);
  if (queryTokens.length === 0) return [];
  const scored = [];
  for (const doc of index.docs) {
    const tf = new Map();
    for (const token of doc.tokens) tf.set(token, (tf.get(token) ?? 0) + 1);
    let score = 0;
    for (const token of queryTokens) {
      const freq = tf.get(token);
      if (!freq) continue;
      const n = index.df.get(token) ?? 0;
      const idf = Math.log(1 + (index.N - n + 0.5) / (n + 0.5));
      score +=
        (idf * (freq * (k1 + 1))) /
        (freq + k1 * (1 - b + (b * doc.tokens.length) / index.avgLen));
    }
    if (score > 0) scored.push({ block: doc, score: Math.round(score * 1000) / 1000 });
  }
  scored.sort((a, z) => z.score - a.score || a.block.id.localeCompare(z.block.id));
  return scored.slice(0, limit);
}

/** 摘要：块文本压成 ≤200 字（方案 D3 要求带 200 字上下文摘要）。 */
export function snippet(text, max = 200) {
  const flat = String(text ?? "").replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}
