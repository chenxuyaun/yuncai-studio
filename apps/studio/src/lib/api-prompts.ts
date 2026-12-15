/** 提示词：账号远程库搜索 + 本地收藏/自建。Tauri 与浏览器共用 SaiOS RPC。 */
import { saiosRpc } from "../saios/saios-api";

export interface PromptView {
  id: string;
  title: string;
  category: string;
  prompt: string;
  source: string;
  /** 封面图地址（服务端 coverUrl）；空字符串表示这条没有图。 */
  coverUrl?: string;
}

export interface PromptPageView {
  total: number;
  categories: { name: string; count: number }[];
  items: PromptView[];
}

export async function searchPrompts(params: {
  text: string;
  category?: string | null;
  offset: number;
  limit: number;
}): Promise<PromptPageView> {
  return saiosRpc<PromptPageView>("search_prompts", {
    text: params.text,
    category: params.category ?? null,
    offset: params.offset,
    limit: params.limit,
  });
}

// ── 本地提示词（收藏 / 自建） ──────────────────────────────────────────

export type LocalPrompt = {
  id: string;
  title: string;
  category: string;
  prompt: string;
  source: string;
  savedAt: number;
};

export type LocalPromptState = {
  favorites: LocalPrompt[];
  custom: LocalPrompt[];
};

export async function localPrompts(): Promise<LocalPromptState> {
  return saiosRpc<LocalPromptState>("local_prompts");
}

/** 收藏/取消收藏一条（同 id 再点就是取消）。 */
export async function togglePromptFavorite(entry: LocalPrompt): Promise<LocalPromptState> {
  return saiosRpc<LocalPromptState>("toggle_prompt_favorite", { entry });
}

export async function saveLocalPrompt(entry: LocalPrompt): Promise<LocalPromptState> {
  return saiosRpc<LocalPromptState>("save_local_prompt", { entry });
}

export async function deleteLocalPrompt(id: string): Promise<LocalPromptState> {
  return saiosRpc<LocalPromptState>("delete_local_prompt", { id });
}
