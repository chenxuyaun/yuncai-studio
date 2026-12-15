import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Sidebar } from "./components/Sidebar";

describe("redesigned live sidebar", () => {
  it("shows the configured model state instead of the prototype Atlas label", () => {
    const html = renderToStaticMarkup(createElement(Sidebar, {
      view: "chat",
      setView: () => {},
      projects: [],
      currentId: "thread-a",
      onOpen: () => {},
      onNew: () => {},
      busy: false,
      worksCount: 0,
      availableViews: ["chat"],
      runtimeLabel: "GLM 5.3 Flash",
      runtimeStatus: "模型未连接",
      runtimeOnline: false,
    }));

    expect(html).toContain("模型未连接");
    expect(html).toContain("GLM 5.3 Flash");
    expect(html).not.toContain("Atlas-7");
    expect(html).not.toContain("bg-indigo-ink/35");
  });

  it("prevents switching threads or creating another while a stream is active", () => {
    const html = renderToStaticMarkup(createElement(Sidebar, {
      view: "chat",
      setView: () => {},
      projects: [{
        id: "thread-a",
        title: "正在回复",
        canon: null,
        canonOn: false,
        cover: "cover.jpg",
        msgs: [{ id: "assistant-a", role: "agent", text: "partial", status: "running" }],
        updated: "刚刚",
      }],
      currentId: "thread-a",
      onOpen: () => {},
      onNew: () => {},
      busy: true,
      worksCount: 0,
      availableViews: ["chat"],
      runtimeLabel: "GLM 5.3 Flash",
      runtimeStatus: "生成中",
      runtimeOnline: true,
    }));

    expect(html.match(/disabled=""/g)?.length).toBeGreaterThanOrEqual(2);
    expect(html).toContain("正在回复");
    expect(html).toContain("生成中");
  });

  it("uses a neutral preview for a real conversation without generated image media", () => {
    const html = renderToStaticMarkup(createElement(Sidebar, {
      view: "chat",
      setView: () => {},
      projects: [{
        id: "thread-text-only",
        title: "纯文字会话",
        canon: null,
        canonOn: false,
        msgs: [{ id: "message-1", role: "agent", text: "这是实际对话内容" }],
        updated: "刚刚",
      }],
      currentId: "thread-text-only",
      onOpen: () => {},
      onNew: () => {},
      busy: false,
      availableViews: ["chat"],
    }));

    expect(html).toContain('aria-label="暂无图片预览"');
    expect(html).not.toContain("city-v2.jpg");
    expect(html).not.toContain("src=\"undefined\"");
  });

  it("keeps the system settings entry inside the redesigned shell and marks it active", () => {
    const html = renderToStaticMarkup(createElement(Sidebar, {
      view: "settings",
      setView: () => {},
      projects: [],
      currentId: "",
      onOpen: () => {},
      onNew: () => {},
      onOpenSettings: () => {},
      busy: false,
      availableViews: ["chat", "works", "inspire"],
    }));

    expect(html).toContain('aria-current="page"');
    expect(html).toContain("系统设置");
    expect(html).toContain("brush-active");
  });

  it("renders a video badge with static poster or metadata video element for video conversations", () => {
    const html = renderToStaticMarkup(createElement(Sidebar, {
      view: "chat",
      setView: () => {},
      projects: [
        {
          id: "thread-video-poster",
          title: "图生视频会话",
          canon: null,
          canonOn: false,
          cover: "/api/saios/asset?path=poster.png",
          coverKind: "video",
          coverVideoSrc: "/api/saios/asset?path=clip.mp4",
          msgs: [{ id: "m1", role: "agent", text: "视频已完成" }],
          updated: "刚刚",
        },
        {
          id: "thread-video-only",
          title: "无源图视频会话",
          canon: null,
          canonOn: false,
          coverKind: "video",
          coverVideoSrc: "/api/saios/asset?path=direct.mp4",
          msgs: [{ id: "m2", role: "agent", text: "视频已完成" }],
          updated: "刚刚",
        },
      ],
      currentId: "thread-video-poster",
      onOpen: () => {},
      onNew: () => {},
      busy: false,
      availableViews: ["chat", "works", "inspire"],
    }));

    expect(html).toContain('src="/api/saios/asset?path=poster.png"');
    expect(html).toContain('<video src="/api/saios/asset?path=direct.mp4"');
    expect(html).toContain('preload="metadata"');
    expect(html).toContain('aria-label="视频会话"');
  });
});
