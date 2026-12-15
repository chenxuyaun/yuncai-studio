import { saiosRpc } from "../saios/saios-api";

export interface StoryVideoEngineStatus {
  id: string;
  label: string;
  configured: boolean;
  model: string;
  note: string;
}

export interface StoryVideoProvidersRuntime {
  mockMode: boolean;
  chatConfigured: boolean;
  chatModel?: string | null;
  imageConfigured: boolean;
  imageProviderLabel?: string | null;
  speechConfigured?: boolean;
  speechProviderLabel?: string | null;
  jevConfigured: boolean;
  videoEngines: StoryVideoEngineStatus[];
}

export interface StorySummaryItem {
  storyId: string;
  projectId: string;
  title: string;
  bibleVersion: number;
  status: string;
  createdAt: number;
  updatedAt: number;
  totalShots: number;
  committedShots: number;
  staleShots: number;
  totalAssets: number;
}

export interface StoryListResponse {
  stories: StorySummaryItem[];
  providers: StoryVideoProvidersRuntime;
}

export interface StoryAssetStateView {
  stateId: string;
  validFromDay: number;
  validFromOrder: number;
  causedByShotId?: string | null;
  statePayload: Record<string, unknown>;
  commitStatus: string;
}

export interface StoryAssetVersionView {
  versionId: string;
  versionNo: number;
  approvalStatus: string;
  specDeltaNote: string;
  previewPath?: string | null;
  isActive: boolean;
  createdAt: number;
}

export interface StoryAssetView {
  assetId: string;
  entityId?: string | null;
  assetFamily: string;
  scope: string;
  name: string;
  canonicalSpec: {
    identityLockPrompt?: string;
    immutableTraits?: string[];
    forbiddenDrift?: string[];
    gender?: string;
    voiceId?: string;
  };
  activeVersionId?: string | null;
  activeVersionNo: number;
  activeCasSha256?: string | null;
  previewPath?: string | null;
  lockStatus: string;
  versions: StoryAssetVersionView[];
  storyStates: StoryAssetStateView[];
}

export interface StoryTakeView {
  takeId: string;
  shotId: string;
  takeNo: number;
  stage: string;
  providerId: string;
  protocol: string;
  modelId: string;
  upstreamJobId?: string | null;
  lifecycleState: string;
  keyframePath?: string | null;
  videoPath?: string | null;
  audioPath?: string | null;
  observedFramePaths?: {
    first?: string | null;
    middle?: string | null;
    last?: string | null;
  };
  observation?: {
    magicValid: boolean;
    mediaKind: string;
    width: number;
    height: number;
    durationSec?: number | null;
    meanFrameL1Delta?: number | null;
    visualSummary?: string | null;
  } | null;
  errorMessage?: string | null;
  createdAt: number;
}

export interface StoryJevFindingView {
  findingId: string;
  domain: string;
  severity: "blocker" | "warn" | "info";
  code: string;
  summary: string;
  rootCauseLayer: string;
  suggestedRepairAction?: string | null;
}

export interface StoryJevReportView {
  reportId: string;
  stage: string;
  verdict: string;
  overallScore: number;
  domainScores: Record<string, number>;
  tierTrace?: {
    l1?: { status?: string; rulesEvaluated?: number };
    l2?: { status?: string; source?: string; model?: string; reason?: string; escalateToL3?: boolean };
    l3?: {
      status?: string;
      source?: string;
      model?: string;
      l3SkippedReason?: string;
      inspectedFrames?: string[];
      scores?: {
        characterConsistency?: number;
        propContinuity?: number;
        motionCompletion?: number;
      };
    };
  };
  findings: StoryJevFindingView[];
  repairPlan?: {
    action: string;
    targetEntityId: string;
    preserveKeyframe: boolean;
    patchHints: string[];
    maxAutoRetries: number;
    requiresHumanApproval: boolean;
  } | null;
  createdAt: number;
}

export interface CheckupFindingView {
  id: string;
  category: string;
  severity: "blocker" | "warn" | "info" | string;
  code: string;
  summary: string;
  startSec?: number | null;
  endSec?: number | null;
  startFrame?: number | null;
  endFrame?: number | null;
  remediation: string;
}

export interface CheckupMediaWarningView {
  code: string;
  severity: string;
  message: string;
  remediation: string;
}

export interface CheckupRepairOptionView {
  id: string;
  level: string;
  label: string;
  free: boolean;
  changesDuration: boolean;
  description: string;
}

export interface CheckupVerifyView {
  passed: boolean;
  checks: string[];
  warnings: string[];
  outputDurationSec?: number | null;
  outputLufs?: number | null;
  outputTruePeak?: number | null;
}

export interface CheckupReportView {
  reportId: string;
  target: {
    storyId?: string | null;
    shotId?: string | null;
    takeId?: string | null;
    path: string;
    durationSec: number;
    fps: number;
    width?: number;
    height?: number;
    hasVideo?: boolean;
    hasAudio?: boolean;
  };
  verdict: "PASS" | "PASS_WITH_WARNINGS" | "REPAIR_REQUIRED" | "HUMAN_REVIEW_REQUIRED" | string;
  score: number;
  findings: CheckupFindingView[];
  mediaWarnings: CheckupMediaWarningView[];
  repairOptions: CheckupRepairOptionView[];
  verify?: CheckupVerifyView | null;
  createdAt: number;
  engine: string;
  guarantee: string;
}

export interface CheckupJobView {
  jobId: string;
  storyId: string;
  shotId?: string | null;
  status: "running" | "done" | "failed" | "cancelled" | string;
  done: number;
  total: number;
  reportIds: string[];
  errors: string[];
  startedAt: number;
  finishedAt?: number | null;
}

export interface CheckupContentFindingView {
  findingId?: string | null;
  severity: string;
  code: string;
  summary: string;
}

export interface CheckupContentShotView {
  shotId: string;
  shotNo: number;
  verdict: string;
  score: number;
  findings: CheckupContentFindingView[];
}

export interface CheckupContentSummaryView {
  shots: CheckupContentShotView[];
  shotsTotal: number;
  shotsWithReports: number;
  blockers: number;
  warns: number;
}

export interface CheckupCapabilitiesView {
  ffmpeg: boolean;
  ffmpegPath?: string | null;
  ffprobe: boolean;
  ffprobePath?: string | null;
  ffmpegError?: string | null;
  ffprobeError?: string | null;
  checks: string[];
  limits: string;
}

export interface ProductionExperienceView {
  experienceId: string;
  scope: string;
  storyId?: string | null;
  providerProtocol: string;
  modelId: string;
  category: string;
  patternSummary: string;
  recommendedRule: {
    visualHint?: string | null;
    motionHint?: string | null;
    negativeHint?: string | null;
  };
  sourceReportId?: string | null;
  status: "candidate" | "confirmed" | "disabled" | string;
  authorConfirmed: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface ReferencePackOverrides {
  pinnedAssetIds?: string[];
  excludedAssetIds?: string[];
  slotBudgetOverride?: number | null;
  inheritPrevTailFrame?: boolean | null;
  prevShotId?: string | null;
}

export interface StoryReferencePackView {
  packId: string;
  stage: string;
  maxSlotsBudget: number;
  items: Array<{
    slotIndex: number;
    role: string;
    assetId: string;
    assetVersionId: string;
    stateId?: string | null;
    promptAlias: string;
    weight?: number;
    previewPath?: string | null;
  }>;
  degradedSlots: Array<{
    role: string;
    assetId?: string | null;
    reason: string;
    fallback: string;
  }>;
}

export interface StoryShotView {
  shotId: string;
  storyId: string;
  episodeId: string;
  episodeShotOrder: number;
  storyClock: { dayIndex: number; orderIndex: number; displayTime: string };
  shotPurpose: string;
  durationSec: number;
  filmDsl: {
    cast: Array<{ assetId: string; action: string; screenPosition: string; emotion: string }>;
    location: { assetId: string; viewAngle: string };
    props: Array<{ assetId: string; prominence: string }>;
    camera: { framing: string; angle: string; motion: string; motionSpeed: string };
    audio: { dialogue: Array<{ speakerAssetId: string; text: string; emotion: string }> };
    transitionOut?: {
      type?: string;
      nextShotContinuityHint?: string;
      inheritsPrevTailFrame?: boolean;
    };
    pinLocked?: boolean;
    isKeyTurningShot?: boolean;
  };
  referencePack?: StoryReferencePackView | null;
  compiledPrompts?: {
    visualPrompt: { positive: string; negative: string };
    motionPrompt: { positive: string; negative: string };
    audioPrompt: { voiceoverOrDialogue: string; sfxDirective: string; musicDirective: string };
  } | null;
  lifecycleState: "draft" | "planned" | "generated" | "observed" | "reviewed" | "committed" | "stale";
  activeTakeId?: string | null;
  staleReason?: string | null;
  takes: StoryTakeView[];
  latestJevReport?: StoryJevReportView | null;
  previewKeyframePath?: string | null;
  previewVideoPath?: string | null;
  previewAudioPath?: string | null;
}

export interface NkgEntityView {
  entityId: string;
  entityType: string;
  name: string;
  assetId?: string | null;
  canonical: Record<string, unknown>;
}

export interface NkgRelationView {
  relationId: string;
  sourceEntityId: string;
  sourceName: string;
  targetEntityId: string;
  targetName: string;
  relationType: string;
  validFromDay: number;
  validFromOrder: number;
  validToDay?: number | null;
  validToOrder?: number | null;
  activeAtClock: boolean;
  note: string;
}

export interface NkgEventView {
  eventId: string;
  episodeId: string;
  shotId?: string | null;
  dayIndex: number;
  clockOrder: number;
  eventType: string;
  summary: string;
  commitStatus: string;
  happenedByClock: boolean;
}

export interface NkgEventEdgeView {
  fromEventId: string;
  toEventId: string;
  edgeType: string;
}

export interface NkgKnowledgeView {
  knowledgeId: string;
  characterEntityId: string;
  characterName: string;
  factOrClueId: string;
  epistemicState: "unaware" | "suspects" | "knows" | "believes_false" | string;
  believedValue?: string | null;
  validFromDay: number;
  validFromOrder: number;
  learnedInShotId?: string | null;
  activeAtClock: boolean;
}

export interface NkgEpistemicCell {
  characterEntityId: string;
  characterName: string;
  clueId: string;
  clueDescription: string;
  epistemicState: "unaware" | "suspects" | "knows" | "believes_false" | string;
  learnedInShotId?: string | null;
}

export interface NkgSnapshotView {
  storyId: string;
  asOfClock?: { dayIndex: number; orderIndex: number; displayTime: string } | null;
  entities: NkgEntityView[];
  relations: NkgRelationView[];
  events: NkgEventView[];
  eventEdges: NkgEventEdgeView[];
  characterKnowledge: NkgKnowledgeView[];
  epistemicMatrix: NkgEpistemicCell[];
}

export interface StoryDetailResponse {
  story: {
    storyId: string;
    projectId: string;
    title: string;
    adaptationPolicy: {
      genre?: string;
      visualStyleSummary?: string;
      aspectRatio?: string;
      targetEpisodeDurationSec?: number;
    };
    bibleVersion: number;
    bible: Record<string, unknown>;
    status: string;
  };
  assets: StoryAssetView[];
  shots: StoryShotView[];
  clues: Array<{
    clueId: string;
    entityId?: string | null;
    description: string;
    plantedShotId?: string | null;
    payoffShotId?: string | null;
    status: string;
  }>;
  exports: Array<{
    eventId: string;
    path?: string | null;
    durationSec?: number | null;
    shotCount?: number | null;
    hasAudio?: boolean;
    bgmMood?: string | null;
    occurredAt: number;
  }>;
  experiences?: ProductionExperienceView[];
  nkgSummary: { entities: number; knowledgeRecords: number };
  providers: StoryVideoProvidersRuntime;
  generationSource?: string;
  fallbackReason?: string | null;
  takeId?: string;
  upstreamJobId?: string;
  status?: string;
  syncStatus?: string;
  rollbackEventId?: string;
  appliedRepairAction?: string;
  preservedKeyframe?: boolean;
  audioPath?: string;
  createdExperienceId?: string;
  outboxDispatch?: {
    dispatchedEvents?: number;
    hooksExecuted?: number;
    staleShotsMarked?: number;
    pinnedWarningsRecorded?: number;
  } | null;
  jevReport?: StoryJevReportView | null;
  exportResult?: {
    path: string;
    width: number;
    height: number;
    durationSec: number;
    shotCount: number;
    hasAudio?: boolean;
    voiceTrackCount?: number;
    bgmMood?: string;
  } | null;
}

export interface DraftScreenplayResponse {
  title: string;
  logline?: string;
  hookEnding?: string;
  screenplayText: string;
  characters?: Array<{ name: string; gender?: string; voiceId?: string; visual?: string }>;
  beats?: Array<{
    beatNo: number;
    sceneHeading?: string;
    shotType?: string;
    framing?: string;
    cameraAngle?: string;
    visualAction?: string;
    dialogue?: string;
    speaker?: string;
    emotion?: string;
    sfx?: string;
    durationSec?: number;
  }>;
  generationSource?: string;
  fallbackReason?: string | null;
}

export const storyVideoApi = {
  list: () => saiosRpc<StoryListResponse>("story_video_list"),
  seedGolden: () => saiosRpc<StoryDetailResponse>("story_video_seed_golden"),
  draftScreenplay: (args: {
    title: string;
    novelText: string;
    genre?: string;
    visualStyle?: string;
    targetShots?: number;
    useAi?: boolean;
  }) => saiosRpc<DraftScreenplayResponse>("story_video_draft_screenplay", args),
  createFromNovel: (args: {
    title: string;
    novelText: string;
    genre?: string;
    visualStyle?: string;
    aspectRatio?: string;
    targetShots?: number;
    useAi?: boolean;
    screenplayText?: string;
  }) => saiosRpc<StoryDetailResponse>("story_video_create_from_novel", args),
  updateAssetSpec: (args: {
    storyId: string;
    assetId: string;
    identityLockPrompt?: string;
    gender?: string;
    voiceId?: string;
  }) => saiosRpc<StoryDetailResponse>("story_video_update_asset_spec", args),
  detail: (storyId: string) => saiosRpc<StoryDetailResponse>("story_video_detail", { storyId }),
  updateShot: (args: {
    storyId: string;
    shotId: string;
    shotPurpose?: string;
    durationSec?: number;
    cameraMotion?: string;
    framing?: string;
    cameraAngle?: string;
    action?: string;
    visualPromptPositive?: string;
    motionPromptPositive?: string;
    dialogueText?: string;
    speakerAssetId?: string;
    pinLocked?: boolean;
  }) => saiosRpc<StoryDetailResponse>("story_video_update_shot", args),
  compileShot: (
    storyId: string,
    shotId: string,
    targetProtocol?: string,
    overrides?: ReferencePackOverrides,
  ) =>
    saiosRpc<StoryDetailResponse>("story_video_compile_shot", {
      storyId,
      shotId,
      targetProtocol,
      overrides,
    }),
  generateAssetVisual: (storyId: string, assetId: string, customPrompt?: string) =>
    saiosRpc<StoryDetailResponse>("story_video_generate_asset_visual", { storyId, assetId, customPrompt }),
  generateKeyframe: (storyId: string, shotId: string) =>
    saiosRpc<StoryDetailResponse>("story_video_generate_keyframe", { storyId, shotId }),
  generateVideo: (args: {
    storyId: string;
    shotId: string;
    videoEngine?: string;
    durationSec?: number;
    ratio?: string;
    generateAudio?: boolean;
    idempotencyKey?: string;
  }) => saiosRpc<StoryDetailResponse>("story_video_generate_video", args),
  syncVideoTake: (storyId: string, takeId: string) =>
    saiosRpc<StoryDetailResponse>("story_video_sync_video_take", { storyId, takeId }),
  commitShot: (storyId: string, shotId: string, takeId: string, humanOverrideReason?: string) =>
    saiosRpc<StoryDetailResponse>("story_video_commit_shot", {
      storyId,
      shotId,
      takeId,
      humanOverrideReason,
    }),
  exportEpisode: (
    storyId: string,
    allowKeyframeFallback = false,
    burnSubtitles = false,
    includeVoiceAudio = true,
    bgmMood?: string,
  ) =>
    saiosRpc<StoryDetailResponse>("story_video_export_episode", {
      storyId,
      allowKeyframeFallback,
      burnSubtitles,
      includeVoiceAudio,
      bgmMood: bgmMood && bgmMood !== "none" ? bgmMood : undefined,
    }),
  // P2：三层叙事知识图谱、资产时间态状态机、历史版本回切与单镜回滚
  nkgSnapshot: (storyId: string, dayIndex?: number, clockOrder?: number) =>
    saiosRpc<NkgSnapshotView>("story_video_nkg_snapshot", {
      storyId,
      dayIndex,
      clockOrder,
    }),
  nkgUpsertRelation: (args: {
    storyId: string;
    sourceEntityId: string;
    targetEntityId: string;
    relationType: string;
    dayIndex?: number;
    clockOrder?: number;
    note?: string;
  }) => saiosRpc<NkgSnapshotView>("story_video_nkg_upsert_relation", args),
  nkgUpsertKnowledge: (args: {
    storyId: string;
    characterEntityId: string;
    factOrClueId: string;
    epistemicState: "unaware" | "suspects" | "knows" | "believes_false";
    dayIndex?: number;
    clockOrder?: number;
    learnedInShotId?: string;
    believedValue?: string;
  }) => saiosRpc<NkgSnapshotView>("story_video_nkg_upsert_knowledge", args),
  nkgAddCausalEdge: (args: {
    storyId: string;
    fromEventId: string;
    toEventId: string;
    edgeType: "causes" | "enables" | "blocks" | "reveals" | "contradicts";
  }) => saiosRpc<NkgSnapshotView>("story_video_nkg_add_causal_edge", args),
  assetUpsertState: (args: {
    storyId: string;
    assetId: string;
    dayIndex?: number;
    clockOrder?: number;
    statePayload: Record<string, unknown>;
    causedByShotId?: string;
  }) => saiosRpc<StoryDetailResponse>("story_video_asset_upsert_state", args),
  assetActivateVersion: (storyId: string, assetId: string, versionId: string) =>
    saiosRpc<StoryDetailResponse>("story_video_asset_activate_version", {
      storyId,
      assetId,
      versionId,
    }),
  rollbackShot: (storyId: string, shotId: string) =>
    saiosRpc<StoryDetailResponse>("story_video_rollback_shot", {
      storyId,
      shotId,
    }),
  // P3：三层深度质检、靶向修复执行、单镜对白配音、生产经验记忆
  deepReviewShot: (storyId: string, shotId: string, takeId?: string, runVlm = true) =>
    saiosRpc<StoryDetailResponse>("story_video_deep_review_shot", {
      storyId,
      shotId,
      takeId,
      runVlm,
    }),
  applyRepair: (
    storyId: string,
    shotId: string,
    reportId?: string,
    preferredVideoEngine?: string,
  ) =>
    saiosRpc<StoryDetailResponse>("story_video_apply_repair", {
      storyId,
      shotId,
      reportId,
      preferredVideoEngine,
    }),
  generateShotAudio: (storyId: string, shotId: string, voice?: string, customText?: string) =>
    saiosRpc<StoryDetailResponse>("story_video_generate_shot_audio", {
      storyId,
      shotId,
      voice,
      customText,
    }),
  experienceCreate: (args: {
    storyId: string;
    scope?: string;
    providerProtocol?: string;
    modelId?: string;
    category?: string;
    patternSummary: string;
    visualHint?: string;
    motionHint?: string;
    negativeHint?: string;
    sourceReportId?: string;
  }) => saiosRpc<StoryDetailResponse>("story_video_experience_create", args),
  experienceUpdateStatus: (
    storyId: string,
    experienceId: string,
    status: "candidate" | "confirmed" | "disabled",
  ) =>
    saiosRpc<StoryDetailResponse>("story_video_experience_update_status", {
      storyId,
      experienceId,
      status,
    }),
  experienceDelete: (storyId: string, experienceId: string) =>
    saiosRpc<StoryDetailResponse>("story_video_experience_delete", {
      storyId,
      experienceId,
    }),
  // 视频技术体检：扫黑帧/冻帧/重复帧/解码/响度，免费修复后复检。
  checkupCapabilities: () =>
    saiosRpc<CheckupCapabilitiesView>("video_checkup_capabilities", {}),
  checkupStart: (storyId: string, shotId?: string, scope: "current" | "all" | "episode" = "all") =>
    saiosRpc<{ jobId: string; total: number }>("video_checkup_start", {
      storyId,
      shotId: shotId || undefined,
      scope: scope === "current" ? "shot" : scope,
    }),
  checkupContentSummary: (storyId: string) =>
    saiosRpc<CheckupContentSummaryView>("video_checkup_content_summary", { storyId }),
  checkupJob: (jobId: string) =>
    saiosRpc<CheckupJobView>("video_checkup_job", { jobId }),
  checkupCancel: (jobId: string) =>
    saiosRpc<boolean>("video_checkup_cancel", { jobId }),
  checkupApply: (reportId: string, repairId: string) =>
    saiosRpc<{
      reportId: string;
      repairId: string;
      outputPath: string;
      verify: CheckupVerifyView;
    }>("video_checkup_apply", { reportId, repairId }),

  checkupExportRedraw: (reportId: string) =>
    saiosRpc<{
      reportId: string;
      outputDir: string;
      jobPath: string;
      segmentCount: number;
    }>("video_checkup_export_redraw", { reportId }),
  checkupReports: (storyId: string, shotId?: string, limit = 20) =>
    saiosRpc<{ reports: CheckupReportView[] }>("video_checkup_reports", {
      storyId,
      shotId: shotId || undefined,
      limit,
    }),
};
