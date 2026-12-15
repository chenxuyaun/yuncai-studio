/**
 * Creation ADE 轻量「画布节点指令助手」（借鉴 zaylora/video-canvas Canvas Agent）。
 * 支持通过自然语言指令或快捷按钮，对分镜节点执行批量连镜、资产绑定、顺序重排、时长节奏调节与一键重置。
 * 纯函数实现，执行前可由上层自动留存 Checkpoint，支持零风险回滚。
 */
import type { CreatorShotPlan } from "../creator-flow/script-planner";
import type { ShotReferenceBinding, StoryAssetCard } from "./asset-bible";

export interface CanvasAgentState {
  shots: CreatorShotPlan[];
  assetBible: StoryAssetCard[];
  shotBindings: Record<string, ShotReferenceBinding>;
}

export interface CanvasAgentResult {
  matched: boolean;
  summary: string;
  shots: CreatorShotPlan[];
  shotBindings: Record<string, ShotReferenceBinding>;
}

export const CANVAS_QUICK_COMMANDS: Array<{ label: string; command: string }> = [
  { label: "全片首尾连镜", command: "全片连镜" },
  { label: "人物镜绑角色卡", command: "把角色卡绑定到人物镜" },
  { label: "全片绑道具/商品卡", command: "把道具卡绑定到全部镜头" },
  { label: "节奏加快 20%", command: "节奏加快 20%" },
  { label: "清空连镜绑定", command: "清空全部连镜" },
];

function parseOneBasedShotNumbers(text: string, maxLen: number): number[] {
  const nums = Array.from(text.matchAll(/\d+/g))
    .map((m) => Number(m[0]))
    .filter((n) => Number.isFinite(n) && n >= 1 && n <= maxLen);
  return Array.from(new Set(nums));
}

export function applyCanvasAgentCommand(
  commandRaw: string,
  state: CanvasAgentState,
): CanvasAgentResult {
  const cmd = commandRaw.trim();
  const shots = state.shots.map((s) => ({ ...s }));
  const bindings: Record<string, ShotReferenceBinding> = {};
  for (const s of shots) {
    const prev = state.shotBindings[s.id];
    bindings[s.id] = {
      refShotId: prev?.refShotId ?? null,
      assetIds: [...(prev?.assetIds ?? [])],
    };
  }

  if (!cmd || shots.length === 0) {
    return { matched: false, summary: "请输入指令（如：全片连镜 / 交换第2和第4镜 / 节奏加快20%）。", shots, shotBindings: bindings };
  }

  // 1. 清空全部连镜与资产绑定
  if (/清空|重置|取消.*连镜|解除.*连镜/.test(cmd)) {
    for (const s of shots) {
      bindings[s.id] = { refShotId: null, assetIds: [] };
    }
    return {
      matched: true,
      summary: `已清空全部 ${shots.length} 个分镜的上游连镜与资产绑定。`,
      shots,
      shotBindings: bindings,
    };
  }

  // 2. 全片连镜（每镜参考上一镜）
  if (/全片连镜|全部连镜|串联上一镜|首尾连镜/.test(cmd)) {
    for (let i = 1; i < shots.length; i += 1) {
      bindings[shots[i].id] = {
        ...bindings[shots[i].id],
        refShotId: shots[i - 1].id,
      };
    }
    return {
      matched: true,
      summary: `已开启全片连镜：镜 2 至镜 ${shots.length} 依次引用上一镜画面作为参考。`,
      shots,
      shotBindings: bindings,
    };
  }

  // 3. 交换两个分镜（如「交换第2和第4镜」）
  if (/交换|对调/.test(cmd)) {
    const nums = parseOneBasedShotNumbers(cmd, shots.length);
    if (nums.length >= 2) {
      const i = nums[0] - 1;
      const j = nums[1] - 1;
      const tmp = shots[i];
      shots[i] = shots[j];
      shots[j] = tmp;
      return {
        matched: true,
        summary: `已交换第 ${nums[0]} 镜与第 ${nums[1]} 镜的位置。`,
        shots,
        shotBindings: bindings,
      };
    }
  }

  // 4. 移动分镜到指定位置（如「把第4镜移到第1镜」）
  if (/移到|提到|放到/.test(cmd)) {
    const nums = parseOneBasedShotNumbers(cmd, shots.length);
    if (nums.length >= 2) {
      const fromIdx = nums[0] - 1;
      const toIdx = nums[1] - 1;
      const [moved] = shots.splice(fromIdx, 1);
      shots.splice(toIdx, 0, moved);
      return {
        matched: true,
        summary: `已将原第 ${nums[0]} 镜移动到第 ${nums[1]} 镜位置。`,
        shots,
        shotBindings: bindings,
      };
    }
  }

  // 5. 节奏加快 / 放慢 / 统一时长
  if (/加快|紧凑|缩短/.test(cmd)) {
    const pctMatch = cmd.match(/(\d+)\s*%/);
    const factor = pctMatch ? Math.max(0.5, 1 - Number(pctMatch[1]) / 100) : 0.85;
    for (const s of shots) {
      s.durationSec = Math.max(2.0, Number((s.durationSec * factor).toFixed(1)));
    }
    return {
      matched: true,
      summary: `已将全部 ${shots.length} 镜节奏加快（系数 ${factor.toFixed(2)}x）。`,
      shots,
      shotBindings: bindings,
    };
  }

  if (/放慢|舒缓|拉长/.test(cmd)) {
    const pctMatch = cmd.match(/(\d+)\s*%/);
    const factor = pctMatch ? Math.min(1.6, 1 + Number(pctMatch[1]) / 100) : 1.15;
    for (const s of shots) {
      s.durationSec = Math.min(10.0, Number((s.durationSec * factor).toFixed(1)));
    }
    return {
      matched: true,
      summary: `已将全部 ${shots.length} 镜节奏放慢（系数 ${factor.toFixed(2)}x）。`,
      shots,
      shotBindings: bindings,
    };
  }

  if (/统一.*时长|每镜.*秒/.test(cmd)) {
    const secMatch = cmd.match(/(\d+(?:\.\d+)?)\s*秒/);
    if (secMatch) {
      const sec = Math.max(2.0, Math.min(10.0, Number(secMatch[1])));
      for (const s of shots) s.durationSec = sec;
      return {
        matched: true,
        summary: `已将全部 ${shots.length} 镜时长统一为 ${sec.toFixed(1)}s。`,
        shots,
        shotBindings: bindings,
      };
    }
  }

  // 6. 资产卡批量绑定（按类型或按名称）
  if (/绑定|关联|加上/.test(cmd) && state.assetBible.length > 0) {
    let targetAssets: StoryAssetCard[] = [];
    if (/角色/.test(cmd)) targetAssets = state.assetBible.filter((a) => a.kind === "character");
    else if (/场景/.test(cmd)) targetAssets = state.assetBible.filter((a) => a.kind === "scene");
    else if (/道具|商品|产品/.test(cmd)) targetAssets = state.assetBible.filter((a) => a.kind === "prop");
    else {
      targetAssets = state.assetBible.filter((a) => cmd.includes(a.name));
    }

    if (targetAssets.length === 0) {
      return {
        matched: false,
        summary: "未在资产库中找到匹配的角色/场景/道具卡，请先在上方「连镜资产库」添加对应卡片。",
        shots,
        shotBindings: bindings,
      };
    }

    const explicitNums = parseOneBasedShotNumbers(cmd, shots.length);
    const targetIndices: number[] =
      explicitNums.length > 0
        ? explicitNums.map((n) => n - 1)
        : /人物|近景|特写/.test(cmd)
          ? shots
              .map((s, idx) =>
                s.includeSubject !== false || s.shotScale === "character-close" || s.shotScale === "symbolic-detail"
                  ? idx
                  : -1,
              )
              .filter((idx) => idx >= 0)
          : shots.map((_, idx) => idx);

    for (const idx of targetIndices) {
      const sid = shots[idx].id;
      const merged = Array.from(new Set([...bindings[sid].assetIds, ...targetAssets.map((a) => a.id)]));
      bindings[sid] = { ...bindings[sid], assetIds: merged };
    }
    return {
      matched: true,
      summary: `已将「${targetAssets.map((a) => a.name).join("、")}」绑定到 ${targetIndices.length} 个分镜。`,
      shots,
      shotBindings: bindings,
    };
  }

  return {
    matched: false,
    summary: "暂未识别该画布指令。可试试：「全片连镜」「交换第2和第4镜」「把道具卡绑定到第2、3镜」「节奏加快20%」。",
    shots,
    shotBindings: bindings,
  };
}
