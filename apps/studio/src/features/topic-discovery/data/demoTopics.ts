import loginHero from "../../../assets/login-hero.jpg";
import style3dMiniature from "../../../assets/style-3d-miniature.jpg";
import styleKnowledgeFlat from "../../../assets/style-knowledge-flat.jpg";
import styleMinimalArch from "../../../assets/style-minimal-arch.jpg";
import styleXhsMagazine from "../../../assets/style-xhs-magazine.jpg";
import inkPeaks from "../../../redesign/assets/ink-peaks.jpg";
import type { Topic, TopicCategory, TopicPlatform } from "../types/topic";
import { calculateTopicSignals } from "../utils/calculateTopicSignals";

const DEMO_COVERS = [
  styleXhsMagazine,
  styleMinimalArch,
  loginHero,
  styleXhsMagazine,
  style3dMiniature,
  styleMinimalArch,
  styleKnowledgeFlat,
  styleKnowledgeFlat,
  style3dMiniature,
  loginHero,
  inkPeaks,
  inkPeaks,
];

interface DemoSeed {
  id: string;
  title: string;
  summary: string;
  hook: string;
  category: TopicCategory;
  platform: TopicPlatform;
  authorName: string;
  authorFollowers: number;
  likes: number;
  favorites: number;
  comments: number;
  hoursAgo: number;
  isHotspot?: boolean;
  originalUrl: string;
}

const DEMO_SEEDS: DemoSeed[] = [
  {
    id: "demo-topic-01",
    title: "普通人如何用 AI 提升工作效率？这 5 个技巧让你事半功倍",
    summary: "3 个实用工作流拆解，不讲虚概念，直接展示从早到晚省出 2 小时的真实操作。",
    hook: "每天加班到 9 点？其实你 80% 的重复活，AI 3 分钟就能干完！",
    category: "AI效率",
    platform: "douyin",
    authorName: "林默效率笔记",
    authorFollowers: 3_400,
    likes: 12_000,
    favorites: 28_000,
    comments: 860,
    hoursAgo: 4,
    isHotspot: true,
    originalUrl: "https://www.douyin.com/video/demo-01",
  },
  {
    id: "demo-topic-02",
    title: "为什么越简单的生活，越让人羡慕？",
    summary: "从桌面断舍离到情绪减负，用极简生活反差感撬动高收藏共鸣。",
    hook: "以前我以为幸福是不断拥有，直到清空房间才发现真相。",
    category: "生活美学",
    platform: "xiaohongshu",
    authorName: "素白日常",
    authorFollowers: 21_000,
    likes: 8_600,
    favorites: 20_640,
    comments: 540,
    hoursAgo: 9,
    originalUrl: "https://www.xiaohongshu.com/explore/demo-02",
  },
  {
    id: "demo-topic-03",
    title: "今年最值得去的 10 个小众旅行地，错过再等一年",
    summary: "避开人挤人网红景点，主打高出片率、低预算和周末可达。",
    hook: "别再去人挤人的热门景区了，这 3 个地方美到像电影还没人知道！",
    category: "热点观点",
    platform: "douyin",
    authorName: "阿泽在路上",
    authorFollowers: 7_800,
    likes: 34_000,
    favorites: 92_000,
    comments: 2_300,
    hoursAgo: 2,
    isHotspot: true,
    originalUrl: "https://www.douyin.com/video/demo-03",
  },
  {
    id: "demo-topic-04",
    title: "居家咖啡自由！手把手教你做出咖啡店同款拿铁",
    summary: "不用万元咖啡机，百元装备 3 步复刻绵密奶泡与拉花口感。",
    hook: "一杯 35 块的拿铁，在家成本只要 3 块钱，味道居然更香？",
    category: "生活美学",
    platform: "xiaohongshu",
    authorName: "小北咖啡角",
    authorFollowers: 1_100,
    likes: 7_600,
    favorites: 17_000,
    comments: 420,
    hoursAgo: 14,
    originalUrl: "https://www.xiaohongshu.com/explore/demo-04",
  },
  {
    id: "demo-topic-05",
    title: "当代年轻人，为什么越来越喜欢在工位养植物？",
    summary: "结合「去班味」热点情绪，盘点 5 种新手绝对养不死的治愈桌植。",
    hook: "花 19 块钱买一盆绿植放工位，居然治好了我周一到周五的焦虑。",
    category: "干货科普",
    platform: "douyin",
    authorName: "植愈实验室",
    authorFollowers: 49_000,
    likes: 51_000,
    favorites: 158_100,
    comments: 3_100,
    hoursAgo: 18,
    originalUrl: "https://www.douyin.com/video/demo-05",
  },
  {
    id: "demo-topic-06",
    title: "那些让你悄然变强的微习惯，其实都很简单",
    summary: "拒绝宏大目标，用「每天 1% 复利」讲透普通人可持续执行的 4 个小动作。",
    hook: "决定你和同龄人差距的，从来不是大决心，而是下班后这 20 分钟。",
    category: "职场成长",
    platform: "xiaohongshu",
    authorName: "清醒笔记",
    authorFollowers: 6_200,
    likes: 29_000,
    favorites: 73_000,
    comments: 1_650,
    hoursAgo: 6,
    isHotspot: true,
    originalUrl: "https://www.xiaohongshu.com/explore/demo-06",
  },
  {
    id: "demo-topic-07",
    title: "30 岁职场分水岭：千万别只会埋头苦干，这 3 件事更值钱",
    summary: "直击打工人「干得多却不涨薪」痛点，给出向上管理与结果呈现模板。",
    hook: "同样干了 5 年，为什么有人年薪翻倍，你却还在原地打转？",
    category: "职场成长",
    platform: "douyin",
    authorName: "陈总监聊职场",
    authorFollowers: 8_900,
    likes: 18_500,
    favorites: 42_000,
    comments: 1_420,
    hoursAgo: 11,
    originalUrl: "https://www.douyin.com/video/demo-07",
  },
  {
    id: "demo-topic-08",
    title: "2026 百元级蓝牙耳机盲测：这 2 款音质直接越级",
    summary: "实测降噪、延迟与佩戴舒适度，给出不同预算闭眼入清单。",
    hook: "花 1000 块买耳机真有必要吗？今天盲测 6 款百元机结果太意外！",
    category: "好物测评",
    platform: "xiaohongshu",
    authorName: "硬核阿飞测评",
    authorFollowers: 4_500,
    likes: 15_200,
    favorites: 39_500,
    comments: 980,
    hoursAgo: 20,
    originalUrl: "https://www.xiaohongshu.com/explore/demo-08",
  },
  {
    id: "demo-topic-09",
    title: "一图看懂咖啡因怎么让你不困？为什么喝完反而更累？",
    summary: "用生活化比喻讲清腺苷受体机制，给出最佳喝咖啡时间表。",
    hook: "喝完美式反而更困？不是咖啡没用，是你喝的时间完全错了！",
    category: "干货科普",
    platform: "douyin",
    authorName: "三分钟冷知识",
    authorFollowers: 12_000,
    likes: 43_000,
    favorites: 112_000,
    comments: 2_840,
    hoursAgo: 26,
    isHotspot: true,
    originalUrl: "https://www.douyin.com/video/demo-09",
  },
  {
    id: "demo-topic-10",
    title: "用 AI 做 PPT 还是像小学生？把这 3 句提示词换成这样就行",
    summary: "对比错误提问 vs 结构化提示词效果，前后视觉反差极强，极易引发收藏。",
    hook: "别再直接让 AI 帮你写 PPT 了，加上这 15 个字质感直接拉满！",
    category: "AI效率",
    platform: "xiaohongshu",
    authorName: "效率捕手",
    authorFollowers: 2_800,
    likes: 19_400,
    favorites: 58_200,
    comments: 730,
    hoursAgo: 5,
    originalUrl: "https://www.xiaohongshu.com/explore/demo-10",
  },
  {
    id: "demo-topic-11",
    title: "租房党 500 元改造出租屋实录：换掉这 3 样东西直接变民宿",
    summary: "不砸墙不刷漆，靠灯光、窗帘与地毯低成本提升幸福感，附清单。",
    hook: "月租 1800 的老破小，花 500 块改造完房东来看都惊呆了！",
    category: "好物测评",
    platform: "xiaohongshu",
    authorName: "租房改造日记",
    authorFollowers: 3_900,
    likes: 24_600,
    favorites: 68_900,
    comments: 1_190,
    hoursAgo: 30,
    originalUrl: "https://www.xiaohongshu.com/explore/demo-11",
  },
  {
    id: "demo-topic-12",
    title: "为什么现在越来越多人不再发朋友圈了？3 个扎心原因",
    summary: "切中成年人社交疲惫感与情绪边界，评论区极易引发长文共鸣互动。",
    hook: "你有多久没发过朋友圈了？不是生活无趣，而是你终于看透了这 3 点。",
    category: "热点观点",
    platform: "douyin",
    authorName: "夜话观察室",
    authorFollowers: 18_500,
    likes: 62_000,
    favorites: 84_000,
    comments: 5_400,
    hoursAgo: 3,
    isHotspot: true,
    originalUrl: "https://www.douyin.com/video/demo-12",
  },
];

export function buildDemoTopics(): Topic[] {
  const now = Date.now();
  return DEMO_SEEDS.map((seed, index) => {
    const publishedAt = now - seed.hoursAgo * 3_600_000;
    const signals = calculateTopicSignals({
      likes: seed.likes,
      favorites: seed.favorites,
      comments: seed.comments,
      authorFollowers: seed.authorFollowers,
    });
    return {
      id: seed.id,
      title: seed.title,
      summary: seed.summary,
      hook: seed.hook,
      category: seed.category,
      platform: seed.platform,
      sourceType: "demo",
      originalUrl: seed.originalUrl,
      coverUrl: DEMO_COVERS[index % DEMO_COVERS.length],
      authorName: seed.authorName,
      authorFollowers: seed.authorFollowers,
      likes: seed.likes,
      favorites: seed.favorites,
      comments: seed.comments,
      publishedAt,
      collected: false,
      isLowFollowerViral: signals.isLowFollowerViral,
      favoriteRatio: signals.favoriteRatio,
      popularityScore: signals.popularityScore,
      isHotspot: seed.isHotspot,
      analysisStatus: "idle",
      analysis: null,
      createdAt: publishedAt,
      updatedAt: publishedAt,
    };
  });
}
