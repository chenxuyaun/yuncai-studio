/**
 * 截图脚本：用系统 Edge 无头渲染，精确控制视口尺寸与 DPR。
 *
 * 为什么不用 `msedge --screenshot --window-size=390,844`：
 * Windows 系统 DPI 不是 100% 时，那个参数给出的 CSS 视口并不是 390
 * （实测请求 390 得到 492，截图右边被裁掉，看起来像布局溢出）。
 *
 * 用法：node scripts/shot.mjs <url> <out.png> <width> <height> [dpr]
 */
import puppeteer from "puppeteer-core";
import { existsSync } from "node:fs";

const EDGE_CANDIDATES = [
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
];

const [url, out, width = "1440", height = "900", dpr = "2"] = process.argv.slice(2);
if (!url || !out) {
  console.error("用法: node scripts/shot.mjs <url> <out.png> [width] [height] [dpr]");
  process.exit(1);
}
const executablePath = EDGE_CANDIDATES.find((path) => existsSync(path));
if (!executablePath) {
  console.error("没找到 Edge");
  process.exit(1);
}

const browser = await puppeteer.launch({
  executablePath,
  headless: true,
  args: ["--hide-scrollbars", "--disable-gpu"],
});
try {
  const page = await browser.newPage();
  await page.setViewport({
    width: Number(width),
    height: Number(height),
    deviceScaleFactor: Number(dpr),
  });
  await page.goto(url, { waitUntil: "networkidle0" });
  // 等字体与图片落位，避免截到半张图
  await new Promise((resolve) => setTimeout(resolve, 600));
  await page.screenshot({ path: out });
  const metrics = await page.evaluate(() => ({
    vw: window.innerWidth,
    sw: document.documentElement.scrollWidth,
  }));
  console.log(`${out}  viewport=${metrics.vw}  scrollWidth=${metrics.sw}`);
  if (metrics.sw > metrics.vw + 1) {
    console.warn(`⚠ 横向溢出 ${metrics.sw - metrics.vw}px`);
  }
} finally {
  await browser.close();
}
