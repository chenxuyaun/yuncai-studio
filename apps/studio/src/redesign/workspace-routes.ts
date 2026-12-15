import { VALID_SAIOS_PAGES, type SaiosPageId } from "../saios/saios-types";

export type RemovedStudioPage = "image" | "video" | "drawing" | "music" | "comic" | "novel" | "character";
export type EmbeddedShellPage = Exclude<SaiosPageId, "home" | "dialogue" | "settings" | RemovedStudioPage>;
export type CreativeWorkspacePage = never;

const REMOVED_STUDIO_PAGES: ReadonlySet<string> = new Set<RemovedStudioPage>([
  "image",
  "video",
  "drawing",
  "music",
  "comic",
  "novel",
  "character",
]);

export function isRemovedStudioPage(page: string): page is RemovedStudioPage {
  return REMOVED_STUDIO_PAGES.has(page);
}

export function isCreativeWorkspacePage(_page: string): _page is CreativeWorkspacePage {
  return false;
}

const SHELL_OWNED_PAGES: ReadonlySet<SaiosPageId> = new Set(["home", "dialogue", "settings"]);

export function isEmbeddedShellPage(page: string): page is EmbeddedShellPage {
  return (
    VALID_SAIOS_PAGES.has(page as SaiosPageId)
    && !SHELL_OWNED_PAGES.has(page as SaiosPageId)
    && !REMOVED_STUDIO_PAGES.has(page)
  );
}
