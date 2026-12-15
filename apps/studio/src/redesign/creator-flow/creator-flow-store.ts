/**
 * 「爆款工坊」本地选题草稿持久化（桌面端落盘 `<dataDir>/creator-flow-drafts.json`，浏览器预览回落 localStorage）。
 */
import { getAppInfo } from "../../lib/api-jobs";
import { readText, writeText } from "../../lib/api-files";
import { inTauri } from "../../lib/api-base";
import type { CreationStage } from "../creator-ade/contracts";
import type { ShotReferenceBinding, StoryAssetCard } from "../creator-ade/asset-bible";
import type { CreationCheckpoint } from "../creator-ade/checkpoint-store";
import type { PublishRetroRecord } from "../creator-ade/retro-model";
import type { CreationTraceEvent } from "../creator-ade/trace-log";
import type { CreatorPlatformId } from "./platform-presets";
import type { CreatorContentPlan } from "./script-planner";

export interface CreatorFlowDraftRecord {
  id: string;
  updatedAt: number;
  topic: string;
  primaryPlatform: CreatorPlatformId;
  selectedPlatforms: CreatorPlatformId[];
  stylePackId: string;
  subjectLock: string;
  anchorFirstImage: boolean;
  /** Creation ADE 显式状态机阶段（缺省时由 migrateLegacyDraftToTask 自动推断） */
  adeStage?: CreationStage;
  plan: CreatorContentPlan;
  shotImages: Record<string, string>;
  /** 已成功生成的单镜图生视频（I2V）MP4 路径，重启或后续镜头超时也不丢失 */
  shotVideos?: Record<string, string>;
  /** 最近合成的成片 MP4 路径、时长与封面路径，供「作品资产」统一展示与一键发布 */
  lastVideoPath?: string | null;
  lastVideoDuration?: number | null;
  lastCoverPath?: string | null;
  lastVoiceoverPath?: string | null;
  viralScore?: number | null;
  /** 发布后真实数据复盘记录（播放/点赞/收藏/笔记） */
  retro?: PublishRetroRecord | null;
  /** Creation ADE 版本快照（支持一键回滚） */
  checkpoints?: CreationCheckpoint[];
  /** Creation ADE 结构化执行轨迹（槽位/耗时/降级审计） */
  traceEvents?: CreationTraceEvent[];
  /** Reactions 自愈引擎熔断原因（非空时正交活动态自动派生为 blocked） */
  blockedReason?: string | null;
  /** 「连镜」角色 / 场景 / 道具资产圣经 */
  assetBible?: StoryAssetCard[];
  /** 分镜级上游连镜与资产绑定 */
  shotBindings?: Record<string, ShotReferenceBinding>;
}

const MAX_DRAFTS = 30;
const FALLBACK_KEY = "creator-flow-drafts.json";

async function resolveStorePath(): Promise<string> {
  if (!inTauri) return FALLBACK_KEY;
  const info = await getAppInfo();
  const root = info?.dataDir ?? "云章";
  return `${root}\\creator-flow-drafts.json`;
}

export async function listCreatorFlowDrafts(): Promise<CreatorFlowDraftRecord[]> {
  try {
    const path = await resolveStorePath();
    const raw = await readText(path);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return (parsed as CreatorFlowDraftRecord[]).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  } catch {
    return [];
  }
}

export async function saveCreatorFlowDraft(
  record: CreatorFlowDraftRecord,
): Promise<CreatorFlowDraftRecord[]> {
  const existing = await listCreatorFlowDrafts();
  const filtered = existing.filter((item) => item.id !== record.id);
  const next = [{ ...record, updatedAt: Date.now() }, ...filtered].slice(0, MAX_DRAFTS);
  const path = await resolveStorePath();
  await writeText(path, JSON.stringify(next, null, 2));
  return next;
}

export async function deleteCreatorFlowDraft(id: string): Promise<CreatorFlowDraftRecord[]> {
  const existing = await listCreatorFlowDrafts();
  const next = existing.filter((item) => item.id !== id);
  const path = await resolveStorePath();
  await writeText(path, JSON.stringify(next, null, 2));
  return next;
}
