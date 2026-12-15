/**
 * 画布 UI 冒烟（无头 Chrome，不抢用户焦点）。
 *
 * 覆盖：右键空白菜单 → 新建文本节点；右键节点菜单 → 复制节点；
 *       Ctrl+A / 方向键微移；Ctrl+D 复制；localStorage 持久化；
 *       资产库选择器（打开/搜索/多选/落节点/连线）；节点设置 popover（比例/模型/提示词写回、
 *       与右侧属性面板同一份状态）。
 *
 * 用法：node scripts/canvas-ui-test.mjs [baseUrl]
 * 前置：vite preview 已启动（默认 http://127.0.0.1:5199）；本机装了 Chrome。
 */
import puppeteer from "puppeteer-core";

const BASE = process.argv[2] ?? "http://127.0.0.1:5199";
const CHROME =
  process.env.CHROME_PATH ?? "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const KEY = "canvas:boards";

let failures = 0;
function check(name, ok, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: "new",
  args: ["--no-sandbox", "--window-size=1400,900"],
});
const page = await browser.newPage();
await page.setViewport({ width: 1400, height: 900 });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => {
  if (m.type() === "error") errors.push(m.text());
});

await page.goto(`${BASE}/?module=canvas`, { waitUntil: "networkidle2" });
await page.waitForFunction(() => document.body.innerText.includes("节点"), { timeout: 15000 });

// 干净的画布：清掉 localStorage 里的索引和文档
await page.evaluate(() => {
  Object.keys(localStorage)
    .filter((k) => k.startsWith("canvas:"))
    .forEach((k) => localStorage.removeItem(k));
});
await page.reload({ waitUntil: "networkidle2" });
await page.waitForFunction(() => document.body.innerText.includes("节点"), { timeout: 15000 });
await sleep(500);

// 读画布容器（InfiniteCanvas 的那层）
const canvasBox = await page.evaluate(() => {
  const el = document.querySelector("[data-canvas-surface]");
  const r = el.getBoundingClientRect();
  return { x: r.x, y: r.y, w: r.width, h: r.height };
});
check("画布容器存在", canvasBox.w > 300 && canvasBox.h > 200, `${Math.round(canvasBox.w)}x${Math.round(canvasBox.h)}`);

// ── 1. 右键空白 → 菜单 ────────────────────────────────────────────────
const empty = { x: canvasBox.x + 120, y: canvasBox.y + canvasBox.h - 120 };
await page.mouse.click(empty.x, empty.y, { button: "right" });
await sleep(300);
const menuText = await page.evaluate(() => document.body.innerText);
check("右键空白弹出菜单", menuText.includes("新建文本节点") && menuText.includes("导入 harness 轨迹"));

// ── 2. 菜单新建文本节点 ──────────────────────────────────────────────
await page.evaluate(() => {
  const b = [...document.querySelectorAll("button")].find(
    (x) => x.textContent?.trim() === "新建文本节点",
  );
  b?.click();
});
await sleep(500);
const afterAdd = await page.evaluate(() => {
  const key = Object.keys(localStorage).find((k) => k.endsWith("默认.json"));
  return key ? JSON.parse(localStorage.getItem(key)).nodes.length : -1;
});
check("菜单新建节点落盘", afterAdd === 1, `nodes=${afterAdd}`);

// ── 3. Ctrl+A + 方向键微移 ───────────────────────────────────────────
const xBefore = await page.evaluate(() => {
  const key = Object.keys(localStorage).find((k) => k.endsWith("默认.json"));
  const b = key ? JSON.parse(localStorage.getItem(key)) : null;
  return b?.nodes?.[0]?.x ?? null;
});
await page.mouse.click(canvasBox.x + 400, canvasBox.y + 40); // 焦点落到画布区（不点节点）
await page.keyboard.down("Control");
await page.keyboard.press("KeyA");
await page.keyboard.up("Control");
await page.keyboard.press("ArrowRight");
await sleep(700);
const xAfter = await page.evaluate(() => {
  const key = Object.keys(localStorage).find((k) => k.endsWith("默认.json"));
  const b = key ? JSON.parse(localStorage.getItem(key)) : null;
  return b?.nodes?.[0]?.x ?? null;
});
check(
  "Ctrl+A + 方向键微移 +1",
  xBefore !== null && xAfter !== null && Math.abs(xAfter - xBefore - 1) < 0.001,
  `${xBefore} → ${xAfter}`,
);

// ── 4. Ctrl+D 复制 ──────────────────────────────────────────────────
await page.keyboard.down("Control");
await page.keyboard.press("KeyD");
await page.keyboard.up("Control");
await sleep(700);
const afterDup = await page.evaluate(() => {
  const key = Object.keys(localStorage).find((k) => k.endsWith("默认.json"));
  return JSON.parse(localStorage.getItem(key)).nodes.length;
});
check("Ctrl+D 复制节点", afterDup === 2, `nodes=${afterDup}`);

// ── 4.5 小地图 / 缩放 / 吸附 ────────────────────────────────────────
const readNode = (id) =>
  page.evaluate((nodeId) => {
    const key = Object.keys(localStorage).find((k) => k.endsWith("默认.json"));
    const b = key ? JSON.parse(localStorage.getItem(key)) : null;
    const list = b?.nodes ?? [];
    const n = nodeId ? list.find((x) => x.id === nodeId) : list[0];
    return n ? { id: n.id, x: n.x, y: n.y, width: n.width, height: n.height } : null;
  }, id);

const mini = await page.evaluate(() => {
  const el = document.querySelector("[data-canvas-minimap]");
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { w: Math.round(r.width), h: Math.round(r.height), rects: el.querySelectorAll("rect").length };
});
check("小地图渲染", !!mini && mini.rects >= 2, JSON.stringify(mini));

// 取最上层（DOM 里最后一个）节点：复制出来的节点会盖住原节点的手柄
const topNode = await page.evaluate(() => {
  const all = [...document.querySelectorAll("[data-node-id]")];
  const el = all[all.length - 1];
  return el ? { id: el.getAttribute("data-node-id"), rect: el.getBoundingClientRect().toJSON() } : null;
});
const beforeResize = topNode ? await readNode(topNode.id) : null;
const handle = topNode
  ? await page.$(`[data-node-id="${topNode.id}"] [data-resize-handle]`)
  : null;
const hb = handle ? await handle.boundingBox() : null;
check("缩放手柄存在", !!hb, hb ? `${Math.round(hb.width)}x${Math.round(hb.height)}` : "none");
if (hb && beforeResize) {
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
  await page.mouse.down();
  await page.mouse.move(hb.x + hb.width / 2 + 60, hb.y + hb.height / 2 + 40, { steps: 6 });
  await page.mouse.up();
  await sleep(700);
  const afterResize = await readNode(topNode.id);
  check(
    "拖拽缩放手柄",
    !!afterResize && afterResize.width > beforeResize.width + 30 && afterResize.height > beforeResize.height + 20,
    afterResize ? `${beforeResize.width}x${beforeResize.height} → ${afterResize.width}x${afterResize.height}` : "none",
  );
}

// 吸附：拖标题栏 13px，落点应对齐 20
const nb = topNode
  ? await page.evaluate((id) => {
      const el = document.querySelector(`[data-node-id="${id}"]`);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height };
    }, topNode.id)
  : null;
const beforeSnap = topNode ? await readNode(topNode.id) : null;
if (nb && beforeSnap) {
  await page.mouse.move(nb.x + 60, nb.y + 8);
  await page.mouse.down();
  await page.mouse.move(nb.x + 60 + 13, nb.y + 8 + 7, { steps: 4 });
  await page.mouse.up();
  await sleep(700);
  const afterSnap = await readNode(topNode.id);
  check(
    "网格吸附到 20px",
    !!afterSnap && afterSnap.x % 20 === 0 && afterSnap.y % 20 === 0,
    afterSnap ? `(${beforeSnap.x},${beforeSnap.y}) → (${afterSnap.x},${afterSnap.y})` : "none",
  );
}

// ── 5. 右键节点 → 节点菜单 ───────────────────────────────────────────
const nodeBox = await page.evaluate(() => {
  const el = document.querySelector("[data-node-id]");
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { x: r.x, y: r.y, w: r.width, h: r.height };
});
check("节点已渲染", !!nodeBox, nodeBox ? `${Math.round(nodeBox.w)}x${Math.round(nodeBox.h)}` : "none");
if (nodeBox) {
  await page.mouse.click(nodeBox.x + nodeBox.w / 2, nodeBox.y + 10, { button: "right" });
  await sleep(300);
  const nodeMenu = await page.evaluate(() => document.body.innerText);
  check(
    "右键节点弹出节点菜单",
    nodeMenu.includes("复制节点") && nodeMenu.includes("置顶") && nodeMenu.includes("另存为图片"),
  );
  // 点「删除」
  await page.evaluate(() => document.querySelector('[data-menu-id="del"]')?.click());
  await sleep(700);
  const afterDel = await page.evaluate(() => {
    const key = Object.keys(localStorage).find((k) => k.endsWith("默认.json"));
    return JSON.parse(localStorage.getItem(key)).nodes.length;
  });
  check("节点菜单删除", afterDel === 1, `nodes=${afterDel}`);
}

// ── 6. 多选工具条：对齐 / 等距 / 复制粘贴 ────────────────────────────
const addTextNode = async (x, y) => {
  await page.mouse.click(x, y, { button: "right" });
  await sleep(250);
  await page.evaluate(() => {
    [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "新建文本节点")?.click();
  });
  await sleep(450);
};
// 先清空，再在三个分散点各建一个节点（新节点落在右键处，点要错开）
await page.keyboard.down("Control");
await page.keyboard.press("KeyA");
await page.keyboard.up("Control");
await sleep(200);
await page.keyboard.press("Delete");
await sleep(500);
await addTextNode(canvasBox.x + 260, canvasBox.y + 120);
await addTextNode(canvasBox.x + 700, canvasBox.y + 180);
await addTextNode(canvasBox.x + 420, canvasBox.y + 420);

await page.mouse.click(canvasBox.x + 500, canvasBox.y + 30);
await page.keyboard.down("Control");
await page.keyboard.press("KeyA");
await page.keyboard.up("Control");
await sleep(400);

const toolbar = await page.evaluate(() => {
  const el = document.querySelector("[data-selection-toolbar]");
  return el ? el.textContent : null;
});
check("多选工具条出现", !!toolbar && toolbar.includes("已选 3"), toolbar ?? "none");

const readAll = () =>
  page.evaluate(() => {
    const key = Object.keys(localStorage).find((k) => k.endsWith("默认.json"));
    const b = key ? JSON.parse(localStorage.getItem(key)) : null;
    return (b?.nodes ?? []).map((n) => ({ id: n.id, x: n.x, y: n.y, w: n.width, h: n.height }));
  });

await page.evaluate(() => document.querySelector('[aria-label="上对齐"]')?.click());
await sleep(700);
const aligned = await readAll();
const ys = aligned.map((n) => n.y);
check("上对齐：所有 y 相等", new Set(ys).size === 1, JSON.stringify(ys));

const beforeDist = await readAll();
await page.evaluate(() => document.querySelector('[aria-label="水平等距"]')?.click());
await sleep(700);
const dist = (await readAll()).slice().sort((a, b) => a.x - b.x);
const gaps = [];
for (let i = 1; i < dist.length; i++) gaps.push(dist[i].x - (dist[i - 1].x + dist[i - 1].w));
check(
  "水平等距：间隙相等且非负",
  gaps.length >= 2 && Math.abs(gaps[0] - gaps[1]) <= 1 && gaps.every((g) => g >= 15),
  `gaps=${gaps.map((g) => Math.round(g)).join(",")}（前一版 x=${beforeDist.map((n) => n.x).join(",")}）`,
);

await page.keyboard.down("Control");
await page.keyboard.press("KeyC");
await page.keyboard.up("Control");
await sleep(200);
await page.keyboard.down("Control");
await page.keyboard.press("KeyV");
await page.keyboard.up("Control");
await sleep(800);
const afterPaste = await readAll();
check("Ctrl+C / Ctrl+V 复制粘贴", afterPaste.length === 6, `nodes=${afterPaste.length}`);

// ── 7. 全屏预览（右键「查看大图」）────────────────────────────────────
const anyNode = await page.evaluate(() => {
  const el = document.querySelector("[data-node-id]");
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { x: r.x, y: r.y, w: r.width, h: r.height };
});
if (anyNode) {
  await page.mouse.click(anyNode.x + anyNode.w / 2, anyNode.y + 10, { button: "right" });
}
await sleep(300);
const openedNodeMenu = await page.evaluate(() => document.body.innerText.includes("查看大图"));
check("节点菜单含「查看大图」", openedNodeMenu);
await page.evaluate(() => document.querySelector('[data-menu-id="view"]')?.click());
await sleep(400);
const preview = await page.evaluate(() => {
  const el = document.querySelector("[data-canvas-preview]");
  return el ? { text: el.innerText.slice(0, 40) } : null;
});
check("全屏预览打开", !!preview, preview ? JSON.stringify(preview) : "none");
await page.keyboard.press("Escape");
await sleep(300);
const previewClosed = await page.evaluate(() => !document.querySelector("[data-canvas-preview]"));
check("Esc 关闭预览", previewClosed);

// ── 8. 画布内搜索定位 ────────────────────────────────────────────────
const vpBefore = await page.evaluate(() => {
  const key = Object.keys(localStorage).find((k) => k.endsWith("默认.json"));
  const b = key ? JSON.parse(localStorage.getItem(key)) : null;
  return b?.viewport ?? null;
});
await page.keyboard.down("Control");
await page.keyboard.press("KeyF");
await page.keyboard.up("Control");
await sleep(400);
const search = await page.evaluate(() => {
  const el = document.querySelector("[data-canvas-search]");
  return el ? true : false;
});
check("Ctrl+F 打开搜索", search);
if (search) {
  const input = await page.$("[data-canvas-search] input");
  await input.type("文本");
  await sleep(300);
  const rows = await page.evaluate(() => {
    const el = document.querySelector("[data-canvas-search]");
    return el ? [...el.querySelectorAll("button")].length : 0;
  });
  check("搜索有结果", rows >= 2, `buttons=${rows}`);
  await page.evaluate(() => {
    const el = document.querySelector("[data-canvas-search]");
    const b = [...(el?.querySelectorAll("button") ?? [])].find(
      (x) => x.textContent && x.textContent.includes("文本") && !x.getAttribute("aria-label"),
    );
    b?.click();
  });
  await sleep(800);
  const vpAfter = await page.evaluate(() => {
    const key = Object.keys(localStorage).find((k) => k.endsWith("默认.json"));
    const b = key ? JSON.parse(localStorage.getItem(key)) : null;
    return b?.viewport ?? null;
  });
  check(
    "点结果后视口居中到节点",
    !!vpAfter && !!vpBefore && (vpAfter.x !== vpBefore.x || vpAfter.y !== vpBefore.y),
    `${JSON.stringify(vpBefore)} → ${JSON.stringify(vpAfter)}`,
  );
}

// ── 9. 成组 / 拖动 group / 解组 ──────────────────────────────────────
await page.mouse.click(canvasBox.x + 500, canvasBox.y + 30);
await page.keyboard.down("Control");
await page.keyboard.press("KeyA");
await page.keyboard.up("Control");
await page.keyboard.down("Control");
await page.keyboard.press("KeyG");
await page.keyboard.up("Control");
await sleep(800);

const grouped = await page.evaluate(() => {
  const key = Object.keys(localStorage).find((k) => k.endsWith("默认.json"));
  const b = key ? JSON.parse(localStorage.getItem(key)) : null;
  const nodes = b?.nodes ?? [];
  const g = nodes.find((n) => n.kind === "group");
  return {
    total: nodes.length,
    groups: nodes.filter((n) => n.kind === "group").length,
    children: nodes.filter((n) => n.parentId === g?.id).length,
    group: g ? { id: g.id, x: g.x, y: g.y, w: g.width, h: g.height } : null,
  };
});
check("Ctrl+G 成组", grouped.groups === 1 && grouped.children >= 2, JSON.stringify(grouped));

if (grouped.group) {
  const gb = await page.evaluate((id) => {
    const el = document.querySelector(`[data-node-id="${id}"]`);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  }, grouped.group.id);
  const before = await page.evaluate(() => {
    const key = Object.keys(localStorage).find((k) => k.endsWith("默认.json"));
    const b = key ? JSON.parse(localStorage.getItem(key)) : null;
    return (b?.nodes ?? []).filter((n) => n.parentId).map((n) => ({ id: n.id, x: n.x, y: n.y }));
  });
  if (gb) {
    await page.mouse.move(gb.x + gb.w / 2, gb.y + 10);
    await page.mouse.down();
    await page.mouse.move(gb.x + gb.w / 2 + 60, gb.y + 10 + 40, { steps: 6 });
    await page.mouse.up();
    await sleep(800);
    const after = await page.evaluate(() => {
      const key = Object.keys(localStorage).find((k) => k.endsWith("默认.json"));
      const b = key ? JSON.parse(localStorage.getItem(key)) : null;
      return (b?.nodes ?? []).filter((n) => n.parentId).map((n) => ({ id: n.id, x: n.x, y: n.y }));
    });
    const deltas = before.map((b) => {
      const a = after.find((x) => x.id === b.id);
      return a ? { dx: a.x - b.x, dy: a.y - b.y } : null;
    });
    const uniform = deltas.every((d) => d && d.dx === deltas[0].dx && d.dy === deltas[0].dy);
    check("拖动分组：子节点同步位移", uniform && deltas[0].dx > 0, JSON.stringify(deltas));
  }

  // 选中 group（点标题栏）后解组：拖动后坐标已变，重新测量
  const gb2 = await page.evaluate((id) => {
    const el = document.querySelector(`[data-node-id="${id}"]`);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  }, grouped.group.id);
  if (gb2) {
    await page.mouse.click(gb2.x + gb2.w / 2, gb2.y + 10);
    await sleep(300);
  }
  await page.keyboard.down("Control");
  await page.keyboard.down("Shift");
  await page.keyboard.press("KeyG");
  await page.keyboard.up("Shift");
  await page.keyboard.up("Control");
  await sleep(800);
  const ungrouped = await page.evaluate(() => {
    const key = Object.keys(localStorage).find((k) => k.endsWith("默认.json"));
    const b = key ? JSON.parse(localStorage.getItem(key)) : null;
    const nodes = b?.nodes ?? [];
    return { groups: nodes.filter((n) => n.kind === "group").length, orphans: nodes.filter((n) => n.parentId).length, total: nodes.length };
  });
  check("Ctrl+Shift+G 解组", ungrouped.groups === 0 && ungrouped.orphans === 0, JSON.stringify(ungrouped));
}

// ── 10. 画布内出图按钮（浏览器预览应给出明确提示，而不是静默失败）──────
// 提示词节点才会出「生成图片」（文本节点没有该按钮，这是设计）
await page.mouse.click(canvasBox.x + 900, canvasBox.y + 620, { button: "right" });
await sleep(250);
await page.evaluate(() => {
  [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "新建提示词节点")?.click();
});
await sleep(600);
// 选中它（点标题栏）
const promptNode = await page.evaluate(() => {
  const all = [...document.querySelectorAll("[data-node-id]")];
  const el = all[all.length - 1];
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { id: el.getAttribute("data-node-id"), x: r.x, y: r.y, w: r.width };
});
if (promptNode) {
  await page.mouse.click(promptNode.x + promptNode.w / 2, promptNode.y + 10);
  await sleep(400);
}
const genBtns = await page.$$('[aria-label="生成图片"]');
check("选中后出现「生成图片」按钮", genBtns.length >= 1, `count=${genBtns.length}`);
if (genBtns.length > 0) {
  await page.evaluate(() => {
    document.querySelector('[aria-label="生成图片"]')?.click();
  });
  await sleep(600);
  const notice = await page.evaluate(() => {
    const t = document.body.innerText;
    return t.includes("生成需要桌面版") || t.includes("这个节点没有提示词");
  });
  check("浏览器预览给出明确提示", notice);
}

// ── 11. 点击连线 + 自动布局 ─────────────────────────────────────────
// 清空后建两个节点
await page.mouse.click(canvasBox.x + 600, canvasBox.y + 40);
await page.keyboard.down("Control");
await page.keyboard.press("KeyA");
await page.keyboard.up("Control");
await sleep(200);
await page.keyboard.press("Delete");
await sleep(500);
await addTextNode(canvasBox.x + 300, canvasBox.y + 200);
await addTextNode(canvasBox.x + 800, canvasBox.y + 420);
await sleep(400);

const ids = await page.evaluate(() => {
  const key = Object.keys(localStorage).find((k) => k.endsWith("默认.json"));
  const b = key ? JSON.parse(localStorage.getItem(key)) : null;
  return (b?.nodes ?? []).map((n) => n.id);
});
check("两个节点就绪", ids.length === 2, `ids=${ids.length}`);

// 点第一个节点的连线按钮，再点第二个节点（真实鼠标）
const linkBtn = await page.evaluate((id) => {
  const el = document.querySelector(`[data-node-id="${id}"]`);
  const btn = el?.querySelector('[title="从此处拖出连线（也可点一下再点目标节点）"]');
  if (!btn) return null;
  const r = btn.getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
}, ids[0]);
check("连线按钮可见", !!linkBtn);
if (linkBtn) {
  await page.mouse.click(linkBtn.x, linkBtn.y);
  await sleep(400);
  const targetBox = await page.evaluate((id) => {
    const el = document.querySelector(`[data-node-id="${id}"]`);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }, ids[1]);
  if (targetBox) await page.mouse.click(targetBox.x, targetBox.y);
  await sleep(700);
}
const edgeCount = await page.evaluate(() => {
  const key = Object.keys(localStorage).find((k) => k.endsWith("默认.json"));
  const b = key ? JSON.parse(localStorage.getItem(key)) : null;
  return (b?.edges ?? []).length;
});
check("点击连线建立一条边", edgeCount === 1, `edges=${edgeCount}`);

// 自动整理：源应在目标左边
await page.evaluate(() => document.querySelector('[title="自动整理布局"]')?.click());
await sleep(800);
const laid = await page.evaluate(() => {
  const key = Object.keys(localStorage).find((k) => k.endsWith("默认.json"));
  const b = key ? JSON.parse(localStorage.getItem(key)) : null;
  const byId = new Map((b?.nodes ?? []).map((n) => [n.id, n]));
  const e = (b?.edges ?? [])[0];
  return e ? { from: byId.get(e.from), to: byId.get(e.to) } : null;
});
check(
  "自动布局：源在目标左侧且同层对齐",
  !!laid && laid.from.x < laid.to.x,
  laid ? `from=(${laid.from.x},${laid.from.y}) to=(${laid.to.x},${laid.to.y})` : "none",
);

// ── 12. 节点属性面板 ────────────────────────────────────────────────
await page.mouse.click(canvasBox.x + 600, canvasBox.y + 40);
await page.keyboard.down("Control");
await page.keyboard.press("KeyA");
await page.keyboard.up("Control");
await sleep(200);
await page.keyboard.press("Delete");
await sleep(400);
await addTextNode(canvasBox.x + 420, canvasBox.y + 300);
await sleep(300);
const onlyNode = await page.evaluate(() => {
  const el = document.querySelector("[data-node-id]");
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { id: el.getAttribute("data-node-id"), x: r.x, y: r.y, w: r.width };
});
if (onlyNode) {
  await page.mouse.click(onlyNode.x + onlyNode.w / 2, onlyNode.y + 10);
  await sleep(300);
}
await page.evaluate(() => document.querySelector('[title="节点属性（单选时可用）"]')?.click());
await sleep(400);
const inspector = await page.evaluate(() => !!document.querySelector("[data-node-inspector]"));
check("属性面板打开", inspector);

if (inspector && onlyNode) {
  const titleInput = await page.$('[data-field="title"]');
  await titleInput.click();
  await page.keyboard.down("Control");
  await page.keyboard.press("KeyA");
  await page.keyboard.up("Control");
  await page.keyboard.type("改过的标题");
  await sleep(700);
  await page.evaluate(() => document.querySelector('[data-color="brand"]')?.click());
  await sleep(700);
  const saved = await page.evaluate((id) => {
    const key = Object.keys(localStorage).find((k) => k.endsWith("默认.json"));
    const b = key ? JSON.parse(localStorage.getItem(key)) : null;
    const n = (b?.nodes ?? []).find((x) => x.id === id);
    return n ? { title: n.title, color: n.color ?? null } : null;
  }, onlyNode.id);
  check(
    "改标题即时写回",
    !!saved && saved.title === "改过的标题",
    JSON.stringify(saved),
  );
  check("选颜色即时写回", !!saved && saved.color === "brand", JSON.stringify(saved));
}

// ── 13. 连线标签 ────────────────────────────────────────────────────
// 前面的属性面板测试清过画布，这里重建两个节点并连线
await page.mouse.click(canvasBox.x + 600, canvasBox.y + 40);
await page.keyboard.down("Control");
await page.keyboard.press("KeyA");
await page.keyboard.up("Control");
await sleep(200);
await page.keyboard.press("Delete");
await sleep(400);
await addTextNode(canvasBox.x + 300, canvasBox.y + 220);
await addTextNode(canvasBox.x + 820, canvasBox.y + 460);
await sleep(400);
const pair = await page.evaluate(() => {
  const key = Object.keys(localStorage).find((k) => k.endsWith("默认.json"));
  const b = key ? JSON.parse(localStorage.getItem(key)) : null;
  return (b?.nodes ?? []).map((n) => n.id);
});
if (pair.length === 2) {
  const lb = await page.evaluate((id) => {
    const el = document.querySelector(`[data-node-id="${id}"] [data-connect-handle]`);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }, pair[0]);
  if (lb) {
    await page.mouse.click(lb.x, lb.y);
    await sleep(350);
    const tb = await page.evaluate((id) => {
      const el = document.querySelector(`[data-node-id="${id}"]`);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }, pair[1]);
    if (tb) await page.mouse.click(tb.x, tb.y);
    await sleep(600);
  }
}

const edgeMid = await page.evaluate((box) => {
  const key = Object.keys(localStorage).find((k) => k.endsWith("默认.json"));
  const b = key ? JSON.parse(localStorage.getItem(key)) : null;
  if (!b || (b.edges ?? []).length === 0) return null;
  const e = b.edges[0];
  const from = b.nodes.find((n) => n.id === e.from);
  const to = b.nodes.find((n) => n.id === e.to);
  if (!from || !to) return null;
  const vp = b.viewport;
  const wx = (from.x + from.width + to.x) / 2;
  const wy = (from.y + from.height / 2 + to.y + to.height / 2) / 2;
  return { x: box.x + wx * vp.k + vp.x, y: box.y + wy * vp.k + vp.y };
}, { x: canvasBox.x, y: canvasBox.y });
check("能算出连线中点", !!edgeMid, JSON.stringify(edgeMid));
if (edgeMid) {
  await page.mouse.click(edgeMid.x, edgeMid.y);
  await sleep(400);
  const edgeInspector = await page.evaluate(() => !!document.querySelector("[data-edge-inspector]"));
  check("点连线打开标签编辑", edgeInspector);
  if (edgeInspector) {
    const inp = await page.$('[data-field="edge-label"]');
    await inp.click();
    await page.keyboard.type("依赖");
    await sleep(700);
    const label = await page.evaluate(() => {
      const key = Object.keys(localStorage).find((k) => k.endsWith("默认.json"));
      const b = key ? JSON.parse(localStorage.getItem(key)) : null;
      return (b?.edges ?? [])[0]?.label ?? null;
    });
    check("连线标签写回", label === "依赖", `label=${label}`);
  }
}

// ── 14. 多画布面板 ──────────────────────────────────────────────────
await page.evaluate(() => document.querySelector('[title="画布列表"]')?.click());
await sleep(600);
const panelRows = await page.evaluate(() => {
  const el = document.querySelector("[data-board-list]");
  return el ? [...el.querySelectorAll("[data-board-row]")].map((r) => r.getAttribute("data-board-row")) : null;
});
check("画布面板列出画布", !!panelRows && panelRows.length >= 1, JSON.stringify(panelRows));

const newName = "测试画布" + Date.now().toString(36).slice(-4);
const newBoardInput = await page.$('[data-field="new-board"]');
await newBoardInput.click();
await page.keyboard.type(newName);
await page.evaluate(() => document.querySelector('[data-action="create-board"]')?.click());
await sleep(1200);
const switched = await page.evaluate(() => localStorage.getItem("canvas:last"));
const boardsIndex = await page.evaluate(() => JSON.parse(localStorage.getItem("canvas:boards") ?? "[]"));
check("新建画布并切换", switched === newName, `last=${switched}`);
check("画布索引含新画布", boardsIndex.includes(newName), JSON.stringify(boardsIndex));

await page.evaluate(() => document.querySelector('[title="画布列表"]')?.click());
await sleep(800);
const rows2 = await page.evaluate(() => {
  const el = document.querySelector("[data-board-list]");
  return el ? [...el.querySelectorAll("[data-board-row]")].map((r) => r.getAttribute("data-board-row")) : null;
});
check("面板显示两个画布", !!rows2 && rows2.length === 2, JSON.stringify(rows2));

// ── 15. 导出 PNG（拦截 toBlob 验证真实像素输出）─────────────────────
await page.mouse.click(canvasBox.x + 700, canvasBox.y + 300, { button: "right" });
await sleep(250);
await page.evaluate(() => {
  [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "新建文本节点")?.click();
});
await sleep(500);
await page.evaluate(() => {
  window.__png = null;
  const orig = HTMLCanvasElement.prototype.toBlob;
  HTMLCanvasElement.prototype.toBlob = function (cb, type, quality) {
    return orig.call(this, (b) => {
      window.__png = b ? { size: b.size, type: b.type, w: this.width, h: this.height } : null;
      cb(b);
    }, type, quality);
  };
});
await page.evaluate(() => document.querySelector('[title="导出 PNG"]')?.click());
await sleep(1500);
const png = await page.evaluate(() => window.__png);
check(
  "导出 PNG 生成有效位图",
  !!png && png.size > 5000 && png.type === "image/png" && png.w > 100 && png.h > 100,
  JSON.stringify(png),
);

// ── 16. 媒体桥状态指示灯 ────────────────────────────────────────────
const chip = await page.evaluate(() => {
  const el = document.querySelector("[data-bridge-chip]");
  return el ? { text: el.textContent?.trim() ?? "", title: el.getAttribute("title") ?? "" } : null;
});
check(
  "工具栏有媒体桥状态灯",
  !!chip && chip.text.startsWith("桥"),
  JSON.stringify(chip),
);
check(
  "浏览器里明确标注状态未知",
  !!chip && (chip.text.includes("?") || chip.title.includes("未知")),
  JSON.stringify(chip),
);

// ── 17. 画布列表缩略图 ──────────────────────────────────────────────
const panelAlready = await page.evaluate(() => !!document.querySelector("[data-board-list]"));
if (!panelAlready) {
  await page.evaluate(() => document.querySelector('[title="画布列表"]')?.click());
}
await sleep(700);
const thumbs = await page.evaluate(() => {
  const rows = [...document.querySelectorAll("[data-board-row]")];
  return rows.map((r) => {
    const t = r.querySelector("[data-board-thumb]");
    return {
      name: r.getAttribute("data-board-row"),
      hasThumb: !!t,
      rects: t ? t.querySelectorAll("rect").length : 0,
      svg: t ? t.querySelectorAll("svg").length : 0,
    };
  });
});
check(
  "每个画布都有缩略图",
  thumbs.length >= 1 && thumbs.every((t) => t.hasThumb),
  JSON.stringify(thumbs),
);
const withNodes = thumbs.filter((t) => t.rects > 0);
check(
  "有节点的画布缩略图画出节点",
  withNodes.length >= 1,
  JSON.stringify(withNodes.map((t) => ({ n: t.name, rects: t.rects }))),
);
await page.evaluate(() => document.querySelector('[data-board-list] [aria-label="关闭画布面板"]')?.click());
await sleep(300);

// ── 18. 撤销 / 重做 ─────────────────────────────────────────────────
const readCount = () =>
  page.evaluate(() => {
    const last = localStorage.getItem("canvas:last") ?? "默认";
    const key = Object.keys(localStorage).find((k) => k.endsWith(`${last}.json`));
    const b = key ? JSON.parse(localStorage.getItem(key)) : null;
    return (b?.nodes ?? []).length;
  });
const beforeUndo = await readCount();
await page.mouse.click(canvasBox.x + 500, canvasBox.y + 40);
await page.keyboard.down("Control");
await page.keyboard.press("KeyA");
await page.keyboard.up("Control");
await sleep(200);
await page.keyboard.press("Delete");
await sleep(700);
const afterDelete = await readCount();
check("删除后节点数减少", afterDelete < beforeUndo, `${beforeUndo} → ${afterDelete}`);

await page.keyboard.down("Control");
await page.keyboard.press("KeyZ");
await page.keyboard.up("Control");
await sleep(800);
const afterUndo = await readCount();
check("Ctrl+Z 撤销删除", afterUndo === beforeUndo, `${afterDelete} → ${afterUndo}`);

await page.keyboard.down("Control");
await page.keyboard.down("Shift");
await page.keyboard.press("KeyZ");
await page.keyboard.up("Shift");
await page.keyboard.up("Control");
await sleep(800);
const afterRedo = await readCount();
check("Ctrl+Shift+Z 重做", afterRedo === afterDelete, `${afterUndo} → ${afterRedo}`);

const undoBtn = await page.evaluate(() => {
  const b = document.querySelector('[data-action="undo"]');
  return b ? { disabled: b.disabled } : null;
});
check("撤销按钮状态随历史变化", !!undoBtn && undoBtn.disabled === false, JSON.stringify(undoBtn));

// ── 19. 画布直接下单 harness ─────────────────────────────────────────
const orderBtn = await page.evaluate(() => {
  const b = document.querySelector('[data-action="order-harness"]');
  return b ? { text: b.textContent?.trim() ?? "" } : null;
});
check("工具栏有「下单」按钮", !!orderBtn && orderBtn.text.includes("下单"), JSON.stringify(orderBtn));
await page.evaluate(() => document.querySelector('[data-action="order-harness"]')?.click());
await sleep(600);
const orderNotice = await page.evaluate(() => document.body.innerText.includes("下单需要桌面版"));
check("浏览器预览下单给出明确提示", orderNotice);

// ── 20. 节点类型图标 ────────────────────────────────────────────────
await addTextNode(canvasBox.x + 500, canvasBox.y + 320);
await sleep(400);
const kindIcons = await page.evaluate(() => {
  const nodes = [...document.querySelectorAll("[data-node-id]")];
  return nodes.map((n) => {
    const span = n.querySelector("[data-node-kind-icon]");
    return {
      svg: span ? span.querySelectorAll("svg").length : 0,
      text: span ? span.textContent?.trim() ?? "" : "",
    };
  });
});
check(
  "每个节点标题栏都有类型图标",
  kindIcons.length > 0 && kindIcons.every((k) => k.svg >= 1 && k.text.length > 0),
  JSON.stringify(kindIcons),
);

// ── 21. 图片工具入口（裁剪/旋转/拆分/放大）────────────────────────────
// 浏览器预览没有本地文件写权限，这里只验入口与弹窗；真正的像素变换在 Rust（4 项单测）。
// 用一块独立的「工具测试」画布，避免当前画布的防抖保存把注入内容覆盖掉。
const seeded = await page.evaluate(() => {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300" fill="#c9a227"/></svg>';
  const now = new Date().toISOString();
  const board = {
    yuncaiCanvas: true,
    version: 1,
    id: "board-image-tools",
    title: "工具测试",
    createdAt: now,
    updatedAt: now,
    nodes: [
      {
        id: "img-tool-test",
        kind: "image",
        title: "工具测试图",
        x: 120,
        y: 120,
        width: 280,
        height: 210,
        content: `data:image/svg+xml;base64,${btoa(svg)}`,
      },
    ],
    edges: [],
    viewport: { x: 0, y: 0, k: 1 },
  };
  localStorage.setItem("canvas:boards", JSON.stringify(["默认", "工具测试"]));
  localStorage.setItem("canvas:last", "工具测试");
  localStorage.setItem("canvas:云章\\boards\\工具测试.json", JSON.stringify(board));
  return true;
});
check("已注入图片节点（图片工具测试前置）", seeded);
await page.reload({ waitUntil: "networkidle2" });
await sleep(1400);
const imgBox = await page.evaluate(() => {
  const el = document.querySelector('[data-node-id="img-tool-test"]');
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
});
check("图片节点渲染", !!imgBox, JSON.stringify(imgBox));
if (imgBox) {
  await page.mouse.click(imgBox.x, imgBox.y, { button: "right" });
  await sleep(400);
  const toolIds = await page.evaluate(() =>
    [...document.querySelectorAll("[data-menu-id]")].map((b) => b.getAttribute("data-menu-id")),
  );
  check(
    "图片右键菜单有裁剪/旋转/拆分/放大",
    ["crop", "rotate", "split", "upscale"].every((id) => toolIds.includes(id)),
    toolIds.join(","),
  );
  await page.click('[data-menu-id="crop"]');
  await sleep(500);
  check("裁剪弹窗打开", await page.evaluate(() => document.body.innerText.includes("裁剪图片")));
  await page.evaluate(() =>
    [...document.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === "关闭")?.click(),
  );
  await sleep(300);
  await page.mouse.click(imgBox.x, imgBox.y, { button: "right" });
  await sleep(300);
  await page.click('[data-menu-id="split"]');
  await sleep(400);
  check("拆分弹窗打开", await page.evaluate(() => document.body.innerText.includes("拆分图片")));
  await page.evaluate(() =>
    [...document.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === "关闭")?.click(),
  );
}

// ── 22. 资产库选择器（从资产库加图）───────────────────────────────────
// 读当前画布文档（canvas:last 指向哪张算哪张）。
const readBoardDoc = () =>
  page.evaluate(() => {
    const last = localStorage.getItem("canvas:last") ?? "默认";
    const key = Object.keys(localStorage).find((k) => k.endsWith(`${last}.json`));
    return key ? JSON.parse(localStorage.getItem(key)) : null;
  });

const seed22 = await page.evaluate(() => {
  const now = new Date().toISOString();
  const svg = (color) =>
    `data:image/svg+xml;base64,${btoa(
      `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300" fill="${color}"/></svg>`,
    )}`;
  const assets = [
    { id: "asset-a1", kind: "image", title: "夜景A", content: svg("#22344a"), prompt: "城市夜景提示词", tags: ["夜"], createdAt: now, updatedAt: now, width: 400, height: 300 },
    { id: "asset-b2", kind: "image", title: "山水B", content: svg("#3a5a34"), tags: [], createdAt: now, updatedAt: now, width: 400, height: 300 },
    { id: "asset-c3", kind: "text", title: "设定C", content: "山间晨雾设定文本", tags: [], createdAt: now, updatedAt: now },
  ];
  const board = {
    yuncaiCanvas: true,
    version: 1,
    id: "board-picker",
    title: "选择器测试",
    createdAt: now,
    updatedAt: now,
    nodes: [],
    edges: [],
    viewport: { x: 0, y: 0, k: 1 },
  };
  localStorage.setItem("canvas:boards", JSON.stringify(["默认", "工具测试", "选择器测试"]));
  localStorage.setItem("canvas:last", "选择器测试");
  localStorage.setItem("canvas:云章\\boards\\选择器测试.json", JSON.stringify(board));
  // 与资产页同一份素材库：lib/assets.ts 的 libraryPath 在浏览器预览落 localStorage
  localStorage.setItem("canvas:云章\\assets\\library.json", JSON.stringify({ version: 1, assets }));
  return true;
});
check("资产库与测试画布已注入", seed22);
await page.reload({ waitUntil: "networkidle2" });
await page.waitForFunction(() => document.body.innerText.includes("节点"), { timeout: 15000 });
await sleep(800);

// 锚点：先建一个文本节点（addNodeAtCenter 会自动单选它）
await page.evaluate(() => document.querySelector('[title="新建文本节点"]')?.click());
await sleep(600);
const doc22a = await readBoardDoc();
const anchorId22 = (doc22a?.nodes ?? [])[0]?.id ?? null;
check("锚点文本节点就绪", !!anchorId22 && (doc22a?.nodes?.length ?? 0) === 1);

await page.evaluate(() => document.querySelector('[data-action="open-asset-picker"]')?.click());
await sleep(800);
const pickerOpen22 = await page.evaluate(() => !!document.querySelector("[data-canvas-asset-picker]"));
check("工具条能打开资产选择器", pickerOpen22);
const cardCount22 = await page.evaluate(
  () => document.querySelectorAll("[data-canvas-asset-picker] [data-asset-id]").length,
);
check("选择器列出资产库条目", cardCount22 === 3, `cards=${cardCount22}`);

// 搜索过滤（与资产页同口径 filterAssets：标题/正文/提示词/标签）
const assetSearch = await page.$('[data-canvas-asset-picker] [data-field="asset-search"]');
await assetSearch.click();
await page.keyboard.type("夜景");
await sleep(400);
const filtered22 = await page.evaluate(
  () => document.querySelectorAll("[data-canvas-asset-picker] [data-asset-id]").length,
);
check("搜索「夜景」只剩 1 条", filtered22 === 1, `cards=${filtered22}`);
await page.keyboard.down("Control");
await page.keyboard.press("KeyA");
await page.keyboard.up("Control");
await page.keyboard.press("Backspace");
await sleep(400);

// 多选三条素材
await page.evaluate(() => {
  for (const id of ["asset-a1", "asset-b2", "asset-c3"])
    document.querySelector(`[data-asset-id="${id}"]`)?.click();
});
await sleep(300);
const selectedFoot22 = await page.evaluate(
  () => document.querySelector("[data-asset-picker-count]")?.textContent?.trim() ?? "",
);
check("可多选（已选 3）", selectedFoot22.includes("3"), selectedFoot22);

await page.evaluate(() => document.querySelector('[data-action="insert-assets"]')?.click());
await sleep(1000);
const pickerGone22 = await page.evaluate(() => !document.querySelector("[data-canvas-asset-picker]"));
check("插入后选择器关闭", pickerGone22);

const doc22b = await readBoardDoc();
const nodes22 = doc22b?.nodes ?? [];
const inserted22 = nodes22.filter((n) => (n.labels ?? []).some((l) => String(l).startsWith("asset:")));
check(
  "选中后落成节点：图片→image、文本→text（共 3 个）",
  nodes22.length === 4 &&
    inserted22.length === 3 &&
    inserted22.filter((n) => n.kind === "image").length === 2 &&
    inserted22.filter((n) => n.kind === "text").length === 1,
  JSON.stringify(nodes22.map((n) => n.kind)),
);
const night22 = inserted22.find((n) => n.prompt === "城市夜景提示词");
check(
  "素材内容/提示词带入节点",
  !!night22 && night22.kind === "image" && String(night22.content).startsWith("data:image/svg"),
);
check(
  "文本素材落 text 节点并带正文",
  inserted22.some((n) => n.kind === "text" && n.content === "山间晨雾设定文本"),
);
const edges22 = doc22b?.edges ?? [];
check(
  "有锚点：自动连线（锚点→每个新节点）",
  edges22.length === 3 &&
    edges22.every(
      (e) => e.from === anchorId22 && inserted22.some((n) => n.id === e.to),
    ),
  `edges=${edges22.length}`,
);
const spots22 = new Set(inserted22.map((n) => `${Math.round(n.x)},${Math.round(n.y)}`));
check("自动定位：新节点互不重叠", spots22.size === 3, JSON.stringify([...spots22]));

// ── 23. 节点设置 popover（比例/模型/提示词，即时写回，与属性面板同一份状态）──
const settingsNodeOpen = async (nodeId) => {
  const box = await page.evaluate((id) => {
    const el = document.querySelector(`[data-node-id="${id}"]`);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x + 40, y: r.y + 10 };
  }, nodeId);
  if (!box) return false;
  await page.mouse.click(box.x, box.y); // 单选 → 悬浮工具条出现
  await sleep(400);
  const btn = await page.evaluate((id) => {
    const el = document.querySelector(`[data-node-id="${id}"] [aria-label="节点设置"]`);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }, nodeId);
  if (!btn) return false;
  await page.mouse.click(btn.x, btn.y);
  await sleep(400);
  return page.evaluate(() => !!document.querySelector("[data-node-settings]"));
};

const opened23 = await settingsNodeOpen(night22.id);
check("图片节点能就地弹出设置 popover", opened23);

// 模型 / 提示词 / 比例
const modelInput23 = await page.$('[data-node-settings] [data-field="model"]');
check("popover 有模型输入", !!modelInput23);
await modelInput23.click();
await page.keyboard.type("flux-test-1");
await sleep(600);
const promptArea23 = await page.$('[data-node-settings] [data-field="prompt"]');
await promptArea23.click();
await page.keyboard.down("Control"); // 素材带来的旧提示词先整段替换，再断言写回
await page.keyboard.press("KeyA");
await page.keyboard.up("Control");
await page.keyboard.type("改过的夜景提示词");
await sleep(600);
await page.evaluate(() => document.querySelector('[data-node-settings] [data-ratio="16:9"]')?.click());
await sleep(700);

const doc23 = await readBoardDoc();
const edited23 = (doc23?.nodes ?? []).find((n) => n.id === night22.id);
check("popover 改模型即时写回", edited23?.model === "flux-test-1", JSON.stringify(edited23?.model));
check("popover 改提示词即时写回", edited23?.prompt === "改过的夜景提示词");
check(
  "popover 改比例 → 节点画框按 16:9 重排",
  !!edited23 && Math.abs(edited23.width / edited23.height - 16 / 9) < 0.03,
  edited23 ? `${edited23.width}x${edited23.height}` : "none",
);

// 与右侧属性面板共用同一份状态
await page.evaluate(() => document.querySelector('[title="节点属性（单选时可用）"]')?.click());
await sleep(500);
const shared23 = await page.evaluate(() => {
  const insp = document.querySelector('[data-node-inspector] [data-field="prompt"]');
  const pop = document.querySelector('[data-node-settings] [data-field="prompt"]');
  return { insp: insp ? insp.value : null, pop: pop ? pop.value : null };
});
check(
  "属性面板与 popover 显示同一份提示词（不打架）",
  !!shared23.insp && shared23.insp === shared23.pop && shared23.insp.includes("改过的夜景"),
  JSON.stringify(shared23),
);
const inspTitle23 = await page.$('[data-node-inspector] [data-field="title"]');
await inspTitle23.click();
await page.keyboard.down("Control");
await page.keyboard.press("KeyA");
await page.keyboard.up("Control");
await page.keyboard.type("面板改名");
await sleep(700);
const popTitle23 = await page.evaluate(
  () => document.querySelector('[data-node-settings] [data-field="title"]')?.value ?? null,
);
check("面板改标题 → popover 跟着变（同一份状态）", popTitle23 === "面板改名", `popTitle=${popTitle23}`);
await page.evaluate(() =>
  document.querySelector('[data-node-settings] [data-action="close-node-settings"]')?.click(),
);
await sleep(300);
check("popover 可关闭", await page.evaluate(() => !document.querySelector("[data-node-settings]")));
await page.evaluate(() =>
  document.querySelector('[data-node-inspector] [aria-label="关闭属性面板"]')?.click(),
);
await sleep(300);

// 文本节点 popover：有正文编辑、没有图片才有的模型/比例
await page.keyboard.down("Control");
await page.keyboard.press("KeyF");
await page.keyboard.up("Control");
await sleep(400);
const txtSearch = await page.$("[data-canvas-search] input");
await txtSearch.type("设定C");
await sleep(400);
await page.evaluate(() => {
  const el = document.querySelector("[data-canvas-search]");
  const b = [...(el?.querySelectorAll("button") ?? [])].find((x) =>
    x.textContent?.includes("设定C"),
  );
  b?.click();
});
await sleep(600);
const textNode23 = inserted22.find((n) => n.kind === "text");
const textPopoverOpen = await settingsNodeOpen(textNode23.id);
check("文本节点也能弹出设置", textPopoverOpen);
const textFields23 = await page.evaluate(() => ({
  content: !!document.querySelector('[data-node-settings] [data-field="content"]'),
  model: !!document.querySelector('[data-node-settings] [data-field="model"]'),
}));
check(
  "文本节点：给正文编辑、不给图片专属字段",
  textFields23.content && !textFields23.model,
  JSON.stringify(textFields23),
);
const contentArea23 = await page.$('[data-node-settings] [data-field="content"]');
await contentArea23.click();
await page.keyboard.press("End");
await page.keyboard.type("·补充");
await sleep(700);
const doc23b = await readBoardDoc();
const editedText23 = (doc23b?.nodes ?? []).find((n) => n.id === textNode23.id);
check(
  "文本节点改正文即时写回",
  editedText23?.content === "山间晨雾设定文本·补充",
  JSON.stringify(editedText23?.content),
);

check("无未捕获的前端错误", errors.length === 0, errors.slice(0, 3).join(" | "));

await browser.close();
console.log(failures === 0 ? "\n全部通过" : `\n失败 ${failures} 项`);
process.exit(failures === 0 ? 0 : 1);



























