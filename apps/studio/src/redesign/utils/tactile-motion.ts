/**
 * 云章触感微交互弹簧物理与缓动令牌（遵循 .agents/rules/tactile-interaction-standard.md）。
 * 所有参数遵循高阻尼、低回弹、零卡通晃动原则，仅驱动 GPU 合成属性（transform / opacity）。
 */

export const PANEL_EASE = [0.22, 1, 0.36, 1] as const;

/** 共享元素滑块（导航条、Tab 胶囊、主题选环、页轨高亮） */
export const TACTILE_SPRING = {
  type: "spring" as const,
  stiffness: 460,
  damping: 35,
  mass: 0.75,
};

/** 右侧详情/复盘抽屉滑入（克制阻尼、零生硬弹跳） */
export const DRAWER_SPRING = {
  type: "spring" as const,
  stiffness: 390,
  damping: 36,
  mass: 0.85,
};

/** 居中弹窗卡片缩放渐显（参考 Apple HIG / Rauno 质感） */
export const DIALOG_SPRING = {
  type: "spring" as const,
  stiffness: 430,
  damping: 32,
  mass: 0.78,
};

/** 轻量按压阻尼（用于 motion.button whileTap） */
export const TACTILE_TAP = { scale: 0.97 };

/** 顶部可折叠抽屉（新建构思 / 我的图文 / 发布与双封面）进出过渡 */
export const TOP_DRAWER_TRANSITION = {
  duration: 0.22,
  ease: PANEL_EASE,
};

/** 遮罩层呼吸渐显 */
export const BACKDROP_TRANSITION = {
  duration: 0.18,
  ease: "easeOut" as const,
};

/** 3:4 画布翻页微缩放切换（快而不飘） */
export const CANVAS_STAGE_TRANSITION = {
  duration: 0.17,
  ease: PANEL_EASE,
};

/** 图标与短状态切换（复制 → 已复制、展开 → 收起） */
export const MICRO_SWAP_TRANSITION = {
  duration: 0.15,
  ease: PANEL_EASE,
};
