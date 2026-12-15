// ==UserScript==
// @name         X 一键同步到云章美图
// @namespace    https://yuncai.studio/
// @version      1.0.0
// @description  在 X (Twitter) 帖子底部注入「存到美图」按钮，一键抓取原图、作者与推文链接同步到云章「美图」收藏库
// @author       Yuncai Studio
// @match        https://x.com/*
// @match        https://twitter.com/*
// @grant        GM_xmlhttpRequest
// @connect      127.0.0.1
// @connect      localhost
// @run-at       document-idle
// ==/UserScript==

(function () {
  "use strict";

  const SYNC_URL = "http://127.0.0.1:18421/sync";
  const BTN_CLASS = "yuncai-x-meitu-btn";

  function extractTweetPayload(article) {
    const imgs = Array.from(article.querySelectorAll('img[src*="pbs.twimg.com/media/"]'))
      .map((img) => img.getAttribute("src") || "")
      .filter(Boolean);
    const uniqueImages = Array.from(new Set(imgs));
    if (uniqueImages.length === 0) return null;

    const userEl = article.querySelector('[data-testid="User-Name"]');
    const author = userEl ? userEl.innerText.replace(/\s+/g, " ").trim() : "";

    const textEl = article.querySelector('[data-testid="tweetText"]');
    const tweetText = textEl ? textEl.innerText.trim() : "";

    const statusLink = article.querySelector('a[href*="/status/"]');
    let sourceUrl = "";
    if (statusLink) {
      const href = statusLink.getAttribute("href") || "";
      sourceUrl = href.startsWith("http") ? href : `https://x.com${href}`;
      sourceUrl = sourceUrl.split("?")[0];
    } else if (location.pathname.includes("/status/")) {
      sourceUrl = `https://x.com${location.pathname}`;
    }

    const cleanSnippet = tweetText.replace(/\s+/g, " ").trim();
    const title = cleanSnippet
      ? cleanSnippet.slice(0, 42)
      : author
        ? `${author.split("@")[0].trim()} 的视觉灵感`
        : "X 美图收藏";

    return {
      images: uniqueImages,
      title,
      notes: tweetText,
      author,
      sourceUrl,
      category: "自选",
      tags: ["X同步"],
    };
  }

  function postToLocalSync(payload) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: "POST",
        url: SYNC_URL,
        headers: { "Content-Type": "application/json" },
        data: JSON.stringify(payload),
        timeout: 60000,
        onload(res) {
          try {
            const json = JSON.parse(res.responseText || "{}");
            if (res.status >= 200 && res.status < 300 && json.ok) {
              resolve(json);
            } else {
              reject(new Error(json.error || `HTTP ${res.status}`));
            }
          } catch (err) {
            reject(err);
          }
        },
        onerror() {
          reject(new Error("无法连接云章本地同步端口 (127.0.0.1:18421)，请确认云章工作室桌面端已打开"));
        },
        ontimeout() {
          reject(new Error("同步超时，请检查网络或图片大小"));
        },
      });
    });
  }

  function injectButtons() {
    const tweets = document.querySelectorAll('article[data-testid="tweet"]');
    for (const article of tweets) {
      if (article.querySelector(`.${BTN_CLASS}`)) continue;
      const hasMedia = article.querySelector('img[src*="pbs.twimg.com/media/"]');
      if (!hasMedia) continue;

      const actionBar = article.querySelector('[role="group"]');
      if (!actionBar) continue;

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = BTN_CLASS;
      btn.textContent = "✨ 存到美图";
      Object.assign(btn.style, {
        marginLeft: "8px",
        padding: "2px 10px",
        borderRadius: "9999px",
        border: "1px solid rgba(201, 74, 56, 0.45)",
        background: "rgba(255, 250, 240, 0.92)",
        color: "#b84a39",
        fontSize: "12px",
        fontWeight: "600",
        cursor: "pointer",
        lineHeight: "22px",
        whiteSpace: "nowrap",
      });

      btn.addEventListener("click", async (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        if (btn.dataset.busy === "1") return;

        const payload = extractTweetPayload(article);
        if (!payload) {
          btn.textContent = "无图片";
          return;
        }
        btn.dataset.busy = "1";
        btn.textContent = `同步 ${payload.images.length} 张…`;
        btn.style.opacity = "0.75";
        try {
          const res = await postToLocalSync(payload);
          const modeLabel =
            res.promptMode === "tweet-prompt"
              ? "含原词"
              : res.promptMode === "ai-vision"
                ? "AI反推"
                : "纯图参考";
          btn.textContent = `✓ 已存美图 (${res.savedCount}·${modeLabel})`;
          btn.style.background = "#166534";
          btn.style.color = "#ffffff";
          btn.style.borderColor = "#166534";
        } catch (err) {
          btn.textContent = "⚠ 同步失败";
          btn.title = err instanceof Error ? err.message : String(err);
          btn.style.background = "#991b1b";
          btn.style.color = "#ffffff";
          alert(btn.title);
        } finally {
          btn.dataset.busy = "0";
          btn.style.opacity = "1";
        }
      });

      actionBar.appendChild(btn);
    }
  }

  injectButtons();
  const observer = new MutationObserver(() => injectButtons());
  observer.observe(document.body, { childList: true, subtree: true });
})();
