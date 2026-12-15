/** 自媒体创作资产（选题库 / 低粉爆文 / 爆图 / 热点）、高仁去 AI 味与公众号三节点共创 RPC 封装。 */
import { saiosRpc } from "../saios/saios-api";

export interface CreatorAssetsStatus {
  configured: boolean;
  sourceDir: string;
  topicsCount: number;
  lowfansCount: number;
  imagesCount: number;
  hotspotsCount: number;
}

export interface CreatorCategoryCount {
  name: string;
  count: number;
}

export interface PagedCreatorResult<T> {
  configured: boolean;
  sourceDir: string;
  total: number;
  categories: CreatorCategoryCount[];
  items: T[];
}

export interface CreatorTopicItem {
  id: string;
  category: string;
  track: string;
  title: string;
  tag: string;
  reason: string;
}

export interface CreatorLowfanItem {
  id: string;
  account_name: string;
  category: string;
  title: string;
  url: string;
  pub_time: string;
  read_num: number;
  like_num: number;
  boost_ratio: number;
  burst_score: number;
  region: string;
}

export interface CreatorImageItem {
  id: string;
  category: string;
  title: string;
  url: string;
  pic_url: string;
  cover_url: string;
  pub_time: string;
  read_num: number;
  like_num: number;
  excerpt: string;
}

export interface HotspotItem {
  id: string;
  platform: string;
  platform_zh: string;
  title: string;
  url: string;
  hot: string;
  rank: number;
  excerpt: string;
  total_score: number;
}

export interface HotspotPlatform {
  id: string;
  name: string;
  count: number;
}

export interface HotspotPageResult {
  configured: boolean;
  sourceDir: string;
  updatedAt: string;
  platforms: HotspotPlatform[];
  total: number;
  items: HotspotItem[];
}

export interface GaorenAuditItem {
  ruleId: string;
  kind: string;
  snippet: string;
}

export interface GaorenDeaiResult {
  content: string;
  changed: boolean;
  usedAi: boolean;
  aiError?: string;
  replacedTerms: string[];
  auditCandidates: GaorenAuditItem[];
  summary: string;
}

export interface WechatOutlineNode {
  id: string;
  title: string;
  points: string[];
}

export interface WechatArticleRevision {
  id: string;
  label: string;
  draft: string;
  wordCount: number;
  createdAt: number;
}

export interface WechatArticleRecord {
  id: string;
  title: string;
  subtitle: string;
  category: string;
  track: string;
  sourceKind: "topic" | "lowfan" | "hotspot" | "manual";
  sourceRef: string;
  sourceTitle: string;
  step: number;
  candidateTitles: string[];
  outline: WechatOutlineNode[];
  draft: string;
  wordCount: number;
  deaiApplied: boolean;
  deaiSummary: string;
  projectId?: string | null;
  revisions: WechatArticleRevision[];
  createdAt: number;
  updatedAt: number;
}

export interface WechatCoCreateSeed {
  title: string;
  category?: string;
  track?: string;
  sourceKind: "topic" | "lowfan" | "hotspot" | "manual";
  sourceRef?: string;
  sourceTitle?: string;
  notes?: string;
}

export async function creatorAssetsStatus(): Promise<CreatorAssetsStatus> {
  return saiosRpc<CreatorAssetsStatus>("creator_assets_status");
}

export async function setCreatorAssetsDir(dir: string): Promise<CreatorAssetsStatus> {
  return saiosRpc<CreatorAssetsStatus>("set_creator_assets_dir", { dir });
}

export async function searchCreatorTopics(params: {
  text: string;
  category?: string | null;
  offset: number;
  limit: number;
}): Promise<PagedCreatorResult<CreatorTopicItem>> {
  return saiosRpc("search_creator_topics", {
    text: params.text,
    category: params.category ?? null,
    offset: params.offset,
    limit: params.limit,
  });
}

export async function searchCreatorLowfans(params: {
  text: string;
  category?: string | null;
  offset: number;
  limit: number;
}): Promise<PagedCreatorResult<CreatorLowfanItem>> {
  return saiosRpc("search_creator_lowfans", {
    text: params.text,
    category: params.category ?? null,
    offset: params.offset,
    limit: params.limit,
  });
}

export async function searchCreatorImages(params: {
  text: string;
  category?: string | null;
  offset: number;
  limit: number;
}): Promise<PagedCreatorResult<CreatorImageItem>> {
  return saiosRpc("search_creator_images", {
    text: params.text,
    category: params.category ?? null,
    offset: params.offset,
    limit: params.limit,
  });
}

export async function listCreatorHotspots(params: {
  platform?: string | null;
  text: string;
  offset: number;
  limit: number;
}): Promise<HotspotPageResult> {
  return saiosRpc("list_creator_hotspots", {
    platform: params.platform ?? null,
    text: params.text,
    offset: params.offset,
    limit: params.limit,
  });
}

export async function gaorenDeaiClean(params: {
  content: string;
  useModel: boolean;
  model?: string;
}): Promise<GaorenDeaiResult> {
  return saiosRpc<GaorenDeaiResult>("gaoren_deai_clean", {
    content: params.content,
    useModel: params.useModel,
    model: params.model ?? null,
  });
}

export async function wechatArticleList(): Promise<{ articles: WechatArticleRecord[] }> {
  return saiosRpc<{ articles: WechatArticleRecord[] }>("wechat_article_list");
}

export async function wechatArticleSave(
  record: WechatArticleRecord,
  revisionLabel?: string,
): Promise<{ article: WechatArticleRecord; articles: WechatArticleRecord[] }> {
  return saiosRpc("wechat_article_save", {
    record,
    revisionLabel: revisionLabel ?? null,
  });
}

export async function wechatArticleDelete(
  id: string,
): Promise<{ deleted: string; articles: WechatArticleRecord[] }> {
  return saiosRpc("wechat_article_delete", { id });
}

export async function exportWechatMarkdown(params: {
  title: string;
  summary: string;
  body: string;
}): Promise<{ filePath: string; title: string; bytes: number }> {
  return saiosRpc("export_wechat_markdown", params);
}

export interface RefreshHotspotsResult {
  liveOk: boolean;
  refreshedPlatforms: number;
  total: number;
  updatedAt?: string;
  source: string;
  message: string;
}

export interface BaoyuWechatStatus {
  hasBrowserScript: boolean;
  hasApiScript: boolean;
  hasApiCredentials: boolean;
  maskedAppId?: string;
  credentialSource?: string;
  envPath: string;
  extendPath: string;
}

export interface WebSearchItem {
  id: string;
  title: string;
  url: string;
  snippet: string;
  source: string;
}

export interface WebSearchResult {
  ok: boolean;
  query: string;
  source: string;
  fetchedAt: string;
  items: WebSearchItem[];
  message: string;
}

export async function refreshCreatorHotspots(baseUrl?: string): Promise<RefreshHotspotsResult> {
  return saiosRpc("refresh_creator_hotspots", { baseUrl: baseUrl ?? null });
}

export async function webSearchCreator(query: string): Promise<WebSearchResult> {
  return saiosRpc("web_search_creator", { query });
}

export async function baoyuWechatStatus(): Promise<BaoyuWechatStatus> {
  return saiosRpc("baoyu_wechat_status");
}

export async function saveBaoyuWechatCredentials(params: {
  appId: string;
  appSecret: string;
}): Promise<BaoyuWechatStatus> {
  return saiosRpc("save_baoyu_wechat_credentials", params);
}

export async function pushWechatDraft(params: {
  title: string;
  summary: string;
  body: string;
  mode: "browser" | "api";
  theme?: string;
  articleType?: "news" | "newspic";
  imagePaths?: string[];
}): Promise<{ ok: boolean; mode: string; articleType?: string; filePath: string; message: string; output?: string }> {
  return saiosRpc("push_wechat_draft", {
    title: params.title,
    summary: params.summary,
    body: params.body,
    mode: params.mode,
    theme: params.theme ?? "grace",
    articleType: params.articleType ?? "news",
    imagePaths: params.imagePaths ?? [],
  });
}
