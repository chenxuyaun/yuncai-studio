import type { Params, Project, Version } from "./types";

import cityV1Img from "./assets/city-v1.jpg";
import cityV2Img from "./assets/city-v2.jpg";
import valleyImg from "./assets/valley.jpg";
import lighthouseImg from "./assets/lighthouse.jpg";
import inkImg from "./assets/ink-peaks.jpg";
import gardenImg from "./assets/neo-garden.jpg";

const IMGS: Record<string, string> = {
  "city-v1.jpg": cityV1Img,
  "city-v2.jpg": cityV2Img,
  "valley.jpg": valleyImg,
  "lighthouse.jpg": lighthouseImg,
  "ink-peaks.jpg": inkImg,
  "neo-garden.jpg": gardenImg,
};
export const img = (name: string) => IMGS[name];

export const LOCK_OPTIONS = ["人物", "场景结构", "色彩", "构图", "光影"];

export const DEFAULT_PARAMS: Params = { variation: 32, light: 50, consistency: 88 };

const p1: Params = { variation: 24, light: 38, consistency: 92 };
const p2: Params = { variation: 32, light: 72, consistency: 90 };

export const cityV1: Version = {
  id: "v-city-1",
  no: 1,
  title: "黄昏初稿",
  note: "按设定集生成首版画面",
  src: img("city-v1.jpg"),
  saved: true,
  params: p1,
  locks: [],
  ts: "昨天 21:14",
};

export const cityV2: Version = {
  id: "v-city-2",
  no: 2,
  title: "灯光渐亮",
  note: "人物与城市结构沿用上一版",
  src: img("city-v2.jpg"),
  saved: false,
  params: p2,
  locks: ["人物", "场景结构"],
  ts: "昨天 21:32",
};

const cityCanon = {
  name: "星环城设定集",
  entries: [
    { kind: "角色", name: "拾灯少女 · 绛红兜帽" },
    { kind: "地点", name: "星环城 · 悬空环带" },
    { kind: "色板", name: "暮紫 / 琥珀 / 极光青" },
    { kind: "规则", name: "灯光由远及近点亮" },
  ],
};

export const seedProjects: Project[] = [
  {
    id: "p-city",
    title: "星环城短片",
    canon: cityCanon,
    canonOn: true,
    cover: cityV2.src,
    updated: "刚刚",
    activeVersion: cityV2.id,
    msgs: [
      { id: "m1", role: "user", text: "把黄昏的星环城画出来,人物坐在露台上,远处有极光。" },
      {
        id: "m2",
        role: "agent",
        status: "done",
        text: "按《星环城设定集》生成了首版:拾灯少女坐在露台,极光横跨星环。",
        steps: [
          "解析意图 · 识别主体「人物 + 城市」",
          "读取设定集《星环城设定集》· 载入 4 条记忆",
          "规划构图 · 三分法,人物位于左侧前景",
          "渲染候选 · 3 路并行采样",
        ],
        elapsed: "3.1s",
        version: cityV1,
      },
      { id: "m3", role: "user", text: "让这座城市慢慢亮起来,人物先不要动。" },
      {
        id: "m4",
        role: "agent",
        status: "done",
        text: "我保留了人物和城市结构,只让灯光从远处一层层亮起。",
        steps: [
          "解析意图 · 修改对象「城市灯光」",
          "锁定图层 · 人物、场景结构",
          "规划光层 · 远景 → 中景 → 近景 逐层点亮",
          "一致性校验 · 与上一版相似度 94%",
        ],
        elapsed: "2.6s",
        version: cityV2,
      },
    ],
  },
  {
    id: "p-valley",
    title: "山谷之歌",
    canon: { name: "山谷之歌 · 草稿", entries: [{ kind: "地点", name: "云间山谷" }, { kind: "色板", name: "青绿 / 晨雾" }] },
    canonOn: true,
    cover: img("valley.jpg"),
    updated: "2 天前",
    activeVersion: "v-valley-1",
    msgs: [
      { id: "v1", role: "user", text: "画一个清晨的山谷,有薄雾和小村庄。" },
      {
        id: "v2",
        role: "agent",
        status: "done",
        text: "清晨的山谷已生成,薄雾停在半山腰。",
        steps: ["解析意图 · 识别场景「山谷」", "规划光线 · 晨光斜入", "渲染候选 · 3 路并行采样"],
        elapsed: "2.2s",
        version: {
          id: "v-valley-1",
          no: 1,
          title: "晨雾初现",
          note: "首版画面",
          src: img("valley.jpg"),
          saved: true,
          params: p1,
          locks: [],
          ts: "2 天前",
        },
      },
    ],
  },
  {
    id: "p-light",
    title: "海上灯塔",
    canon: null,
    canonOn: false,
    cover: img("lighthouse.jpg"),
    updated: "上周",
    activeVersion: "v-light-1",
    msgs: [
      { id: "l1", role: "user", text: "夕阳下的海边灯塔,温暖平静。" },
      {
        id: "l2",
        role: "agent",
        status: "done",
        text: "夕阳下的灯塔已生成,灯光与天色同温。",
        steps: ["解析意图 · 识别场景「灯塔」", "规划色彩 · 橙粉渐变", "渲染候选 · 3 路并行采样"],
        elapsed: "2.0s",
        version: {
          id: "v-light-1",
          no: 1,
          title: "日落灯塔",
          note: "首版画面",
          src: img("lighthouse.jpg"),
          saved: false,
          params: p1,
          locks: [],
          ts: "上周",
        },
      },
    ],
  },
];

export interface Rule {
  test: RegExp;
  kind: "color" | "light";
  label: string;
  filter: string;
  desc: string;
}

export const RULES: Rule[] = [
  { test: /黑白|水墨|素描/, kind: "color", label: "水墨", filter: "grayscale(1) contrast(1.08)", desc: "把画面收成水墨黑白" },
  { test: /暖|金|黄昏|日落|夕阳/, kind: "color", label: "暖金", filter: "sepia(0.35) saturate(1.3) hue-rotate(-8deg)", desc: "让整体色温偏向暖金" },
  { test: /冷|蓝|月|寒/, kind: "color", label: "冷月", filter: "hue-rotate(28deg) saturate(1.1) brightness(0.88)", desc: "把色调推向冷蓝月色" },
  { test: /粉|樱|紫|绯/, kind: "color", label: "绯紫", filter: "hue-rotate(-38deg) saturate(1.25)", desc: "让天空与灯光染上绯紫" },
  { test: /亮|明|灯|光|点亮/, kind: "light", label: "渐亮", filter: "brightness(1.1) saturate(1.15)", desc: "让灯光从远处一层层亮起" },
  { test: /暗|柔|淡|雾|静/, kind: "light", label: "低调", filter: "brightness(0.9) saturate(0.85) contrast(0.96)", desc: "把光线收得更柔和低调" },
];

export const FALLBACK_RULE: Rule = {
  test: /./,
  kind: "color",
  label: "微调",
  filter: "hue-rotate(10deg) saturate(1.08) contrast(1.03)",
  desc: "做了一次细腻的整体微调",
};

export const SOURCES: { test: RegExp; src: string }[] = [
  { test: /山|谷|林|河/, src: img("valley.jpg") },
  { test: /海|灯塔|浪|日落|夕阳/, src: img("lighthouse.jpg") },
  { test: /墨|雾|峰/, src: img("ink-peaks.jpg") },
  { test: /园|花|樱|未来|庭/, src: img("neo-garden.jpg") },
];

export interface Inspiration {
  id: string;
  title: string;
  prompt: string;
  src: string;
  tags: string[];
}

export const INSPIRATIONS: Inspiration[] = [
  {
    id: "i1",
    title: "水墨与全息",
    prompt: "水墨远山之间悬浮着半透明的发光几何面板,留白,朱砂印章点缀。",
    src: img("ink-peaks.jpg"),
    tags: ["水墨", "全息", "留白"],
  },
  {
    id: "i2",
    title: "黎明新园",
    prompt: "黎明时分的未来中式庭院,白色曲线建筑,全息樱花倒映在池面。",
    src: img("neo-garden.jpg"),
    tags: ["未来", "庭院", "清晨"],
  },
  {
    id: "i3",
    title: "极光之城",
    prompt: "极光下的悬空城市,灯光层层亮起,少女在露台眺望。",
    src: img("city-v2.jpg"),
    tags: ["极光", "城市", "叙事"],
  },
  {
    id: "i4",
    title: "晚潮灯塔",
    prompt: "夕阳下的海边灯塔,橙粉天色,光束划过平静海面。",
    src: img("lighthouse.jpg"),
    tags: ["日落", "海", "温暖"],
  },
  {
    id: "i5",
    title: "云间山谷",
    prompt: "薄雾笼罩的青绿山谷,晨光斜入,小村静卧河畔。",
    src: img("valley.jpg"),
    tags: ["山谷", "晨雾", "治愈"],
  },
];

export const SUGGESTIONS = ["让极光再亮一点", "把天色调成暖金黄昏", "加入一层薄雾", "换成冷蓝月夜"];
