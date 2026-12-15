/**
 * 对话模型统一入口（图 03 模型分级路由）：
 * 通过 `saiosRpc("chat_complete_v2")` 同时覆盖 Tauri 桌面端与 `saios_server` HTTP 桥接模式，
 * 完整接入 ModelRouterConfig 分级候选 + 故障回退 + 耗时遥测；无 window（Node 单测）默认返回 null。
 */
import { invoke, inTauri } from "./api-base";
import { saiosRpc } from "../saios/saios-api";

export type ChatTier = "fast" | "balanced" | "strong";

export interface ChatReply {
  text: string;
  model: string;
  providerLabel?: string;
  tier?: ChatTier;
}

export interface ChatCompleteOptions {
  tier?: ChatTier;
  maxTokens?: number;
  temperature?: number;
}

export async function chatComplete(
  prompt: string,
  system?: string,
  options?: ChatCompleteOptions,
): Promise<ChatReply | null> {
  if (typeof window === "undefined") return null;
  const cleanPrompt = prompt.trim();
  if (!cleanPrompt) return null;

  const messages: Array<{ role: string; content: string }> = [];
  const cleanSys = system?.trim();
  if (cleanSys) {
    messages.push({ role: "system", content: cleanSys });
  }
  messages.push({ role: "user", content: cleanPrompt });

  try {
    const v2 = await saiosRpc<{
      content?: string;
      model?: string;
      providerLabel?: string;
    }>("chat_complete_v2", {
      messages,
      providerId: null,
      model: null,
      tier: options?.tier ?? "balanced",
      maxTokens: options?.maxTokens ?? null,
      temperature: options?.temperature ?? 0,
      imageDataUrls: null,
    });
    const text = String(v2?.content ?? "").trim();
    if (text) {
      return {
        text,
        model: String(v2?.model ?? ""),
        providerLabel: v2?.providerLabel,
        tier: options?.tier ?? "balanced",
      };
    }
  } catch {
    if (!inTauri) return null;
  }

  if (!inTauri) return null;
  const legacy = await invoke<ChatReply>("chat_complete", {
    prompt: cleanPrompt,
    system: cleanSys ?? null,
  });
  return legacy ? { ...legacy, tier: options?.tier ?? "balanced" } : null;
}
