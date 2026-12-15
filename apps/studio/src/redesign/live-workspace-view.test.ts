import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { VALID_SAIOS_PAGES } from "../saios/saios-types";
import { LiveWorkspaceView } from "./LiveWorkspaceView";
import { isCreativeWorkspacePage, isEmbeddedShellPage, isRemovedStudioPage } from "./workspace-routes";

const REMOVED_STUDIOS = ["image", "video", "drawing", "music", "comic", "novel", "character"];

describe("new-shell creative workspace routes", () => {
  it.each(REMOVED_STUDIOS)(
    "marks removed standalone studio %s as removed and out of embedded shell routes",
    (page) => {
      expect(isRemovedStudioPage(page)).toBe(true);
      expect(isCreativeWorkspacePage(page)).toBe(false);
      expect(isEmbeddedShellPage(page)).toBe(false);
    },
  );

  it.each(["home", "settings", "operator", "toolbox", "unknown"])(
    "keeps non-workspace route %s out of the creative studio set",
    (page) => {
      expect(isCreativeWorkspacePage(page)).toBe(false);
    },
  );
});

describe("new-shell existing system page routes", () => {
  it.each([...VALID_SAIOS_PAGES])("applies the shell route policy to %s", (page) => {
    const excluded = ["home", "dialogue", "settings", ...REMOVED_STUDIOS];
    expect(isEmbeddedShellPage(page)).toBe(!excluded.includes(page));
  });

  it.each(["unknown", "toolbox"])("does not embed unknown route %s", (page) => {
    expect(isEmbeddedShellPage(page)).toBe(false);
  });
});

describe("embedded workspace warm-paper theme shell", () => {
  it("renders breadcrumb chrome without a duplicate h1 heading", () => {
    const html = renderToStaticMarkup(createElement(LiveWorkspaceView, {
      page: "tasks",
      returnLabel: "作品",
      onBack: () => {},
    }));

    expect(html).toContain("yuncai-live-workspace");
    expect(html).toContain("返回作品");
    expect(html).toContain("任务中心");
    expect(html).not.toContain("<h1");
  });

  it("defines warm-paper overrides that outrank high-contrast dark mode rules", () => {
    const css = readFileSync(resolve(import.meta.dirname, "workspace-paper-theme.css"), "utf8");
    expect(css).toContain("html[data-saios-mode] .yuncai-live-workspace .saios-panel");
    expect(css).toContain("html[data-saios-mode] .yuncai-live-workspace .saios-subcard");
    expect(css).toContain(".yuncai-live-workspace .saios-page-title");
    expect(css).toContain("color-scheme: light");
  });
});
