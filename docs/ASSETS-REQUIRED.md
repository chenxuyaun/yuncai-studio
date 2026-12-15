# 云章 Windows — 美术资源需求清单

本文件是切图交付的唯一清单。**代码中不允许把临时图写死在模块里**；
所有资源由桌面程序统一从 `assets/` 按 ID 加载。当前代码引用统一资源 ID，
缺资源时界面显示简洁空态。

## 目录约定

| 目录 | 用途 |
| --- | --- |
| `assets/branding/` | Logo、应用图标（窗口/任务栏） |
| `assets/modules/<module-id>/` | 模块图标（nav 栏用小图标） |
| `assets/illustrations/` | 空状态插画 |
| `assets/images/yunzhang_slices/` | 设计稿切图（品牌标识、示例预览图） |

命名：小写英文 + 短横线，例如 `app-icon-512.png`、`nav-icon.png`、`empty-history.png`。

**格式**：运行时解码走 `image` crate（png/jpeg/webp），**不支持 SVG**。
图标请按 24×24（可交 48×48 / 72×72 便于高 DPI）交付 PNG。

## 交付清单

### branding

| 文件 | 尺寸 | 说明 |
| --- | --- | --- |
| `app-icon-256.png` | 256×256 | 应用图标（窗口标题栏/任务栏），带圆角透明背景 |
| `app-logo-horizontal.png` | 宽 320 × 高 96（可等比） | 横向 Logo（图形 + 「云章」字标），当前界面**未使用**（左栏改用竖向品牌块） |

### images/yunzhang_slices（设计稿切图）

| 文件 | 尺寸 | 说明 |
| --- | --- | --- |
| `brand-mark.png` | 74×72（建议 148×144） | 左栏顶部品牌标识，透明底 |
| `preview-main.png` | 873×472（建议宽 1600+） | 生成页初始「示例预览」大图；生成后会被真实结果替换 |

### modules

| 文件 | 尺寸 | 说明 |
| --- | --- | --- |
| `modules/generate/nav-icon.png` | 24×24（建议 72×72） | 「生成」导航图标：**白色线条 + 透明底**，运行时按状态着色 |
| `modules/edit/nav-icon.png` | 24×24 | 「修改」导航图标（铅笔） |
| `modules/history/nav-icon.png` | 24×24 | 「历史」导航图标（时钟） |

> 当前三枚由 `pwsh -File scripts/gen-nav-icons.ps1` 程序化生成（96×96 绘制后降到 24×24），
> 属于占位图。美术交付时**替换同名文件即可**，代码不用动。

### illustrations

| 文件 | 尺寸 | 说明 |
| --- | --- | --- |
| `illustrations/empty-canvas.png` | 480×360 | 生成页空态（当前由示例图承担，暂未使用） |
| `illustrations/empty-edit.png` | 480×360 | 修改页未导入图片空态（当前用矢量虚线区，暂未使用） |
| `illustrations/empty-history.png` | 480×360 | 历史页无记录空态（同上） |

> 说明：空态目前改用矢量虚线区（`ui_kit::show_empty_zone`）—— 现有的程序化占位插画
> 放大到整块画布会显得像渲染坏了。正式插画到位后，把调用换成
> `show_empty_canvas_opt(ui, Some("illustrations/xxx.png"), ...)` 即可，代码路径已保留。

## 视觉规范

- 主背景暖纸灰 `#E6E3DC`；导航石墨黑 `#171B1F`；强调朱橙 `#F05A36`。
- 图标单色线条（stroke 1.5，透明底），由界面着色；禁用渐变与霓虹。
- 插画与界面和谐：不要蓝紫渐变、荧光绿、厚重阴影。
- 不依赖外部字体文件。
