# 设计图生成提示词（Tauri + React + shadcn/ui 重构）

用途：给**图像生成模型**出 UI 设计稿，定布局与风格；真实中文文案由代码实现。
生成时把下面「总风格」原样带进每一张的提示词开头，保证 5 张稿子是一套。

---

## 0. 总风格（每张都必须包含）

```
Desktop application UI mockup, 1440×900, 16:10, flat vector UI, pixel-aligned,
editorial and architectural-drawing aesthetic: precise layout grid, 1px hairline
separators, generous whitespace, calm and technical, not playful.

Color palette (use exactly these, nothing else):
- page background: warm paper grey #E6E3DC
- panel / card surface: #F4F2ED
- canvas surface: #EDEAE7
- left navigation bar: graphite black #171B1F
- hairline borders: #D3D0C8
- primary text: #202429, secondary text: #77766F
- single accent: vermilion #F05A36 (primary button fill, active nav indicator,
  thin 2px rules, focus ring). No blue, no purple, no teal, no neon.
- navigation text: #EBEAE5, inactive nav icon/label: #9A9EA2

Typography: Chinese sans-serif (Source Han Sans / PingFang SC), English and
numerals in Inter. Page title 30px semibold, section label 13px medium,
body 13px, micro label 11px, all with comfortable line height.

Shape language: 6px corner radius on inputs/buttons/cards, 8px on modals.
Flat fills only — no glassmorphism, no blur, no drop shadows heavier than 8%
black, no gradients (a single subtle vertical tint inside the canvas is allowed).
Buttons: 38–44px tall, 1px border, primary = solid vermilion with white label,
secondary = transparent with #D3D0C8 border and dark label.
Focus ring: 1.5px vermilion inside the control edge.

Icons: thin 1.5px stroke line icons, 18px, geometric, no filled shapes.
Do not add any watermark, logo other than the one specified, or decorative illustration.
Render realistic Chinese UI text where specified; keep it short and typographically clean.
```

> 说明：模型写中文容易糊，**文案对不上不用管**，我按图实现真文案；图只用来定布局、
> 间距、层级和配色。

---

## 1. 登录页

```
[总风格]

Page: sign-in for a Windows desktop image-generation app called 云章.

Layout: full-window split, no window chrome drawn.
Left 46%: graphite black panel (#171B1F) with a very faint 32px drafting grid
(lines at 4% white), a small hexagonal brand mark in vermilion, the word 云章 in
44px white, a 40×3px vermilion rule under it, then 图像工坊 in 15px muted grey
and 描述 · 生成 · 归档 in 13px dimmer grey, all left-aligned, optically centred
vertically, 64px from the panel's left edge. Version label 标注 0.1.0 at bottom left.
Right 54%: warm paper background, a 340px-wide form column vertically centred.
Content top to bottom: 登录 in 26px semibold; 用云章账号继续 in 12px grey, 26px gap;
label 邮箱 11px grey; a 40px input filled with user@example.com;
label 密码 with a right-aligned text link 忘记密码？ on the same row;
a 40px password input showing masked dots; a full-width 44px vermilion button 登录;
below it 还没有账号？注册一个 where 注册一个 is a grey text link.
No card, no border around the form — it sits directly on the paper background.
```

## 2. 生成页（主界面）

```
[总风格]

Page: image generation workspace.

Three columns.
Left navigation 76px wide, graphite black, full height: hexagon brand mark at top,
then vertical items 生成 修改 历史 as 18px line icon above an 11px Chinese label,
active item shows a 2px vermilion bar on the left edge and white text, inactive
items are #9A9EA2. Settings gear at the very bottom with label 设置.

Centre column, paper background, 26px inner padding: title 生成图片 30px semibold,
subtitle 写下画面描述，生成一张图片 14px grey. Below, a large canvas card
(#EDEAE7, 1px border, 6px radius) containing a photo of a modern courtyard house
at sunset, with a small 示例预览 tag in its top-left corner. Under the canvas a row of
three equal secondary buttons: 放大, 适应窗口, 另存为. Below that a section 最近生成
with three 96px square thumbnails separated by hairlines, empty state text
生成后会在这里出现最近三张 if no thumbnails.

Right settings column 340px, #F4F2ED surface, separated by a 1px hairline:
small vermilion-tinted status line 图片服务 演示模式（非真实模型）;
section label 创作设置; section label 画面描述 with a 96px multiline textarea
showing placeholder 描述你想要的画面：主体、光线、材质、构图…;
two right-aligned text links 提示词库 and 清空 under the textarea;
section label 图片比例 with three 88×88 ratio cards (square outline, 3:2 landscape
outline, 2:3 portrait outline) where the 3:2 card is selected with a vermilion border
and light vermilion tint and label 3:2; labels 图片尺寸 and 生成数量 side by side,
each above a 38px select showing 标准 1024 px and 1 张 with a small chevron;
a full-width 44px vermilion button 生成图片 disabled state (grey fill, muted label);
version 标注 0.1.0 at the bottom.
```

## 3. 修改页

```
[总风格]

Page: edit an existing image.

Same shell as the generation page (same left nav, same right column width).
Centre: title 修改图片 30px, subtitle 保留原图，按文字要求生成新版本.
A canvas card showing the source photo (modern courtyard at sunset) with a small
segmented control in its top-right: 原图 | 结果 in 11px, the active one underlined
in vermilion. Under the canvas: two secondary buttons 更换图片 and 另存为…, and a
thin line of metadata showing filename and 1536 × 1024 in 11px grey.

Right column: section 修改设置; label 修改要求 with a 96px textarea placeholder
例如：把背景改成雪山，保留人物和构图…; a secondary button 选择图片;
ratio cards row 1:1 / 3:2 / 2:3; a full-width vermilion primary button 生成修改版.
```

## 4. 历史页

```
[总风格]

Page: local history gallery.

Same shell. Centre: title 历史记录 30px, subtitle 生成和修改过的图片会保存在这里.
A toolbar row: 共 12 张 on the left in 13px grey, on the right two small secondary
buttons 多选 and 刷新. Then a 5-column thumbnail grid of square images with 12px gaps,
each thumbnail 1px hairline border, one of them selected with a 2px vermilion border.
Multi-select mode variant is not needed here.
Right column: section 记录详情, a small vermilion label 生成, then 提示词 label with
two lines of prompt text in 12px, a timestamp in 11px grey, a filename in 11px grey,
then a vertical stack of four 32px secondary buttons: 打开图片, 另存为…, 复用提示词,
复制提示词, and a fifth 删除记录 in a muted red-brown treatment.
```

## 5. 设置面板

```
[总风格]

Context: a modal settings dialog centred over a dimmed generation page
(overlay 40% black), panel 520px wide, #F4F2ED, 8px radius, 1px border.
Header: 设置 16px semibold, close × on the right, hairline under it.

Sections separated by 16px spacing and 13px vermilion-tinted section labels:
数据 — a monospace path line C:\Users\…\AppData\Local\云章 in 12px, two secondary
buttons 打开目录 and 复制路径, then a stats line 本地资产 6 个 · 32 MB · 历史记录 12 条.
图片服务 — a status line 演示模式：程序化占位图，不是真实模型.
账号 — 已登录（令牌保存在 Windows 凭据管理器）, the email in 11px grey,
a secondary button 退出登录.
Footer: 标注 0.1.0 in 11px grey.
```

## 6. 补充状态（可选，挑 2 张）

```
[总风格]
State: generating. Same generation page, but the primary button reads 正在生成…
with a thin vermilion indeterminate progress line under it, the canvas shows a
skeleton block with a centred 正在生成 hint, and a small queue row at the bottom
of the right column: 任务 1/2 · 取消 in 11px.
```

```
[总风格]
State: empty. Same generation page but the canvas contains a calm centred empty
state: a 22px line icon, 写下画面，生成第一张图片 in 13px dark, 支持 1:1 / 3:2 / 2:3
in 11px grey, and the 最近生成 section shows 生成后会在这里出现最近三张.
```

---

## 生成建议

- 一次一张，**每张都带第 0 节的总风格**，5 张才是一套。
- 比例固定 16:10（1440×900）；想要更高分辨率就 2880×1800，别改比例。
- 如果模型支持 seed，五张用同一 seed 更稳。
- 中文文案糊了没关系，别为了「字对」去改提示词。
- 出图后我会按图实现；若某处你也说不准，就先出两版对比（比如登录页做「左暗右亮」和「全居中」各一张）。
