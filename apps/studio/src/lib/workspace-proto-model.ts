/**
 * R1 图片工作区交互原型的**状态契约**（2026-11-17）。
 *
 * 这里只定义"有哪些状态、每个状态该给用户什么、主操作是什么"，
 * 不含任何真实数据或后端调用。R2 会用同一套状态名接真实 GenerationService。
 *
 * 八态来自 REFACTOR-IMAGE-WORKFLOW-2026-11-17.md §7 R1：
 * 空态、带参考草稿、生成中、候选图、对比、版本、导出、失败/恢复。
 */

export type ProtoState =
  | "empty" // 空态
  | "withRef" // 带参考的草稿
  | "generating" // 生成中
  | "candidates" // 候选图
  | "compare" // 对比
  | "versions" // 版本记录
  | "export" // 导出
  | "failure"; // 失败 / 恢复

export const PROTO_STATES: ProtoState[] = [
  "empty",
  "withRef",
  "generating",
  "candidates",
  "compare",
  "versions",
  "export",
  "failure",
];

export type StateSpec = {
  id: ProtoState;
  /** 状态切换条上的短名 */
  label: string;
  /** 这一态要回答的用户问题 */
  question: string;
  /** 该态的常驻主操作（原型里都可点） */
  primary: string;
  /** 验收要点（对应方案 §8 的场景） */
  contract: string;
};

/** 组件规范：每态对应的视图职责与交互契约，原型页里可展开查看。 */
export const STATE_SPECS: Record<ProtoState, StateSpec> = {
  empty: {
    id: "empty",
    label: "空态",
    question: "从哪开始？",
    primary: "描述生成",
    contract: "三个直接入口（描述生成/上传图片修改/找个灵感）+ 继续最近项目；不先弹新建项目表单",
  },
  withRef: {
    id: "withRef",
    label: "带参考草稿",
    question: "正在修改哪张图？",
    primary: "生成",
    contract: "可见参考缩略图与「修改」状态；提示词写入即自动保存；移除参考即回生成模式",
  },
  generating: {
    id: "generating",
    label: "生成中",
    question: "这次会调用什么服务？",
    primary: "查看队列",
    contract: "占位卡占据未来结果位置；显示排队/运行与真实模型；无百分比时不编造进度",
  },
  candidates: {
    id: "candidates",
    label: "候选图",
    question: "结果保存在哪里？",
    primary: "继续修改",
    contract: "2–4 张候选就地替换占位；常驻「继续修改/对比/导出」；自动进我的作品",
  },
  compare: {
    id: "compare",
    label: "对比",
    question: "哪张更接近想要？",
    primary: "选中继续修改",
    contract: "并排/切换对比；比例不同用适配显示，裁切需显式；选中只改查看对象不改提交引用",
  },
  versions: {
    id: "versions",
    label: "版本",
    question: "原图还在吗？",
    primary: "回到任一版本",
    contract: "修改产生子版本，原图可访问；父版本与所用意图一起记录",
  },
  export: {
    id: "export",
    label: "导出",
    question: "要存成什么、放哪里？",
    primary: "选择位置导出",
    contract: "内部保存独立于导出；最后一步才选外部路径；失败保留作品与全部状态",
  },
  failure: {
    id: "failure",
    label: "失败 / 恢复",
    question: "刚才那单到底成没成？",
    primary: "继续跟踪",
    contract: "超时按任务 ID 查询，不推断已停止；「重试下载/继续跟踪/重新生成」区分，只有重新生成会新下单",
  },
};

/** 三个走查任务（方案 §7 R1 的退出条件）。 */
export const WALKTHROUGH_TASKS = [
  { label: "文生两张图", states: ["empty", "withRef", "generating", "candidates"] as ProtoState[] },
  { label: "用原图修改", states: ["candidates", "withRef", "generating", "versions"] as ProtoState[] },
  { label: "找模板继续创作", states: ["empty", "withRef", "compare", "export"] as ProtoState[] },
] as const;

/** 原型里代表作品的假数据（纯展示，不读任何真实文件）。 */
export type ProtoWork = {
  id: string;
  label: string;
  /** 用 CSS 渐变当占位图，避免引用外部图片/版权资源 */
  tone: string;
  ratio: string;
  /** 版本链上的父 id */
  parent?: string;
};

export const PROTO_WORKS: ProtoWork[] = [
  { id: "w1", label: "候选 A · 庭院暖光", tone: "from-amber-200 to-orange-300", ratio: "3:2" },
  { id: "w2", label: "候选 B · 薄雾远山", tone: "from-sky-200 to-emerald-300", ratio: "3:2" },
  { id: "w3", label: "候选 C · 午后静水", tone: "from-rose-200 to-violet-300", ratio: "3:2" },
  { id: "w4", label: "候选 D · 青石近景", tone: "from-stone-200 to-teal-300", ratio: "3:2" },
];

/** 版本链示例：原图 → 修改版 → 再修改，父指针可回溯。 */
export const PROTO_VERSIONS: ProtoWork[] = [
  { id: "v1", label: "原图 · 庭院", tone: "from-amber-200 to-orange-300", ratio: "3:2" },
  { id: "v2", label: "改：加一池浅水", tone: "from-sky-200 to-emerald-300", ratio: "3:2", parent: "v1" },
  { id: "v3", label: "改：远山薄雾", tone: "from-rose-200 to-violet-300", ratio: "3:2", parent: "v2" },
];
