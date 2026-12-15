export type Module =
  | "studio"
  | "history"
  /** R5b 我的作品：历史+资产的展示层合并（works-query 适配，底层存储不动） */
  | "works"
  | "assets"
  | "gallery"
  | "docs"
  | "harness"
  | "canvas"
  | "video"
  | "lapian"
  | "logs"
  | "models"
  | "prompts"
  | "collab"
  | "settings"
  /** R1 图片工作区交互原型：有深链但不占主导航，供用户走查八种状态 */
  | "workspace-proto"
  /** R2 真实图片工作区：走现有后端的生成→修改→导出完整路径（默认入口切换在 R5） */
  | "workspace";

export type RecordStatus = "生成" | "修改";

export interface HistoryRecord {
  id: string;
  title: string;
  prompt: string;
  status: RecordStatus;
  ratio: string;
  size: string;
  createdAt: string;
  image: string;
  /** 真实数据才有：磁盘路径（用于「打开图片」） */
  assetPath?: string;
  /** 卡片在瀑布流里的视觉高度档位，纯展示用 */
  span: "short" | "tall";
}

const images = [
  "/mock/preview-main.png",
  "/mock/recent-01.png",
  "/mock/recent-02.png",
  "/mock/recent-03.png",
];

const prompts = [
  "现代东方庭院，暖光穿过格栅落在水面上，石阶与枯山水，清晨薄雾",
  "一座被藤本月季包围的白色廊架，午后阳光，花瓣落在石板上，浅景深",
  "水岸边的红枫与玻璃盒子住宅，黄昏，倒影，极简构图",
  "白色极简展馆室内，混凝土与暖木，天光从高侧窗落下，无人",
  "庭院一角：青苔石钵与绣球，细雨后的湿润质感，低饱和",
  "仿宋式窗棂特写，磨砂玻璃后的绿影，朱红点色，克制",
];

export const historyRecords: HistoryRecord[] = Array.from({ length: 11 }, (_, index) => {
  const status: RecordStatus = index % 3 === 2 ? "修改" : "生成";
  return {
    id: `rec-${index + 1}`,
    title: prompts[index % prompts.length].slice(0, 12),
    prompt: prompts[index % prompts.length],
    status,
    ratio: index % 3 === 0 ? "1:1" : index % 3 === 1 ? "3:2" : "2:3",
    size: index % 3 === 0 ? "1024 × 1024" : index % 3 === 1 ? "1536 × 1024" : "1024 × 1536",
    createdAt: `2026-11-0${(index % 5) + 1} ${String(9 + (index % 9)).padStart(2, "0")}:${String(10 + index).padStart(2, "0")}`,
    image: images[index % images.length],
    span: index % 5 === 1 || index % 5 === 3 ? "tall" : "short",
  };
});

export const recentThumbs = ["/mock/recent-01.png", "/mock/recent-02.png", "/mock/recent-03.png"];

export const statusTone: Record<RecordStatus, string> = {
  生成: "bg-status-doing text-[#c2556a] border-[#f3d6dc]",
  修改: "bg-status-review text-[#9a7a3d] border-[#efe4cc]",
};



