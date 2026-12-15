# 101总览-综合概况 · 还原规格

> 数据来源：蓝湖项目「项目设计规范」/ 沙河抽蓄数字化平台。
> 提取方式：lanhu-mcp（Lanhu Axure Extractor 3.4.11）→ `lanhu_get_design_overview` + `lanhu_inspect_design_region` 全区分页遍历。
> 画布 1920×1080（@1x，Photoshop 源），图层总数 1562，文本图层 171 个。

## 一、设计令牌

### 字体族（按使用次数）

| 字体 | 用途 | 出现次数 |
| --- | --- | --- |
| `AlibabaPuHuiTi-Regular` | 中文正文 | 72 |
| `D-DIN-PRO-Regular` | 数值/单位 | 37 |
| `AlibabaPuHuiTi-Medium` | 中文面板标题 | 17 |
| `D-DIN-PRO-SemiBold` | 大号数值 | 11 |
| `D-DIN-PRO-Medium` | 数值强调 | 11 |
| `AlibabaPuHuiTi-Bold` | 中文强调 | 9 |
| `SourceHanSansCN-Medium` | 备用中文标题 | 7 |
| `SourceHanSansCN-Regular` | 备用中文 | 5 |
| `SourceHanSansCN-Bold` | 备用中文强调 | 1 |
| `YouSheBiaoTiHei` | 大标题装饰字 | 1 |

### 字号阶梯

| 字号 | 出现次数 | 建议角色 |
| --- | --- | --- |
| 14px | 72 | 正文（主力） |
| 12px | 25 | 辅助说明 |
| 18px | 22 | 数值 |
| 20px | 14 | 区块数值 |
| 13px | 13 | 次级正文 |
| 16px | 13 | 列表标题 |
| 30px | 7 | 环形图中心数字 |
| 10px | 4 | 单位/角标 |
| 34px | 1 | 倒计时数字 |

### 色板

| 色值 | RGB | 用途推断 | 次数 |
| --- | --- | --- | --- |
| `#FFFFFF` | rgb(255, 255, 255) | 主文字/数值 | 43 |
| `#1C6FF9` | rgb(28, 111, 249) | 分隔线、边框 | 28 |
| `#4281FE` | rgb(66, 129, 254) | 主色强调 | 18 |
| `#61EF85` | rgb(97, 239, 133) | 正常/达标绿 | 11 |
| `#062692` | rgb(6, 38, 146) | 深底衬色 | 10 |
| `#083168` | rgb(8, 49, 104) | 深底衬色 | 10 |
| `#F4C737` | rgb(244, 199, 55) | 预警黄 | 8 |
| `#B7BACA` | rgb(183, 186, 202) | 次级文字 | 8 |
| `#2494FC` | rgb(36, 148, 252) | 高亮蓝 | 8 |
| `#D1EAFD` | rgb(209, 234, 253) | 标签文字浅蓝 | 8 |
| `#007EFF` | rgb(0, 126, 255) | 图表蓝 | 6 |
| `#FC595A` | rgb(252, 89, 90) | 异常/超标红 | 6 |
| `#FE9E5A` | rgb(254, 158, 90) | - | 6 |
| `#2DC5FB` | rgb(45, 197, 251) | - | 6 |
| `#B8EAFD` | rgb(184, 234, 253) | - | 6 |
| `#3CB5FB` | rgb(60, 181, 251) | - | 6 |
| `#0BE6FF` | rgb(11, 230, 255) | - | 6 |
| `#FD9228` | rgb(253, 146, 40) | - | 5 |
| `#3FA1FD` | rgb(63, 161, 253) | - | 5 |
| `#A1BEC2` | rgb(161, 190, 194) | - | 5 |
| `#C7F1FF` | rgb(199, 241, 255) | - | 4 |
| `#3799F4` | rgb(55, 153, 244) | - | 3 |
| `#07FCC5` | rgb(7, 252, 197) | - | 3 |
| `#FFC300` | rgb(255, 195, 0) | - | 2 |
| `#03134B` | rgb(3, 19, 75) | - | 2 |

## 二、面板网格（实测坐标）

| 区域 | 坐标 | 尺寸 | 说明 |
| --- | --- | --- | --- |
| 画布 | 0,0 | 1920×1080 | 基准分辨率 |
| 顶栏 | 0,0 | 1920×71 | 标题 + 8 项导航 + 用户区 |
| 左栏容器 | 0,71 | 430×1009 | 单列纵向堆叠 |
| 左栏面板 | 13,83 | 406×288 | 项目信息 |
| 右栏容器 | 1490,71 | 430×1009 | 单列纵向堆叠 |
| 中区 | 430,71 | 1060×1009 | 三维地图自适应 |

## 三、文本清单（按区域，含定位）

### 顶栏（10 条）

| x | y | 文案 | 字号 | 字重字体 | 颜色 |
| --- | --- | --- | --- | --- | --- |
| 115 | 16 | 陕西沙河抽蓄数字化建管平台 | 34px | YouSheBiaoTiHei | `#FFFFFF` |
| 981 | 20 | 预警决策 | 18px | 思源黑-Medium | `#FFFFFF` |
| 607 | 21 | 总览 | 18px | 思源黑-Bold | `#FFFFFF` |
| 710 | 21 | BIM中心 | 18px | 思源黑-Medium | `#FFFFFF` |
| 843 | 21 | 智慧工地 | 18px | 思源黑-Medium | `#FFFFFF` |
| 1119 | 21 | 项目管理 | 18px | 思源黑-Medium | `#FFFFFF` |
| 1258 | 21 | 碾压总览 | 18px | 思源黑-Medium | `#FFFFFF` |
| 1395 | 21 | 数字化移交 | 18px | 思源黑-Medium | `#FFFFFF` |
| 1552 | 21 | 系统管理 | 18px | 思源黑-Medium | `#FFFFFF` |
| 1859 | 22 | 管理员 | 14px | 思源黑-Regular | `#FFFFFF` |

### 左栏（73 条）

| x | y | 文案 | 字号 | 字重字体 | 颜色 |
| --- | --- | --- | --- | --- | --- |
| 44 | 102 | 项目信息 | 20px | PuHuiTi-Bold | `#F6F9FE` |
| 249 | 156 | 2 | 30px | D-DIN-Regular | `#FFFFFF` |
| 328 | 156 | 8 | 30px | D-DIN-Regular | `#FFFFFF` |
| 210 | 157 | 1 | 30px | D-DIN-Regular | `#FFFFFF` |
| 288 | 157 | 6 | 30px | D-DIN-Regular | `#FFFFFF` |
| 53 | 160 | 距项目竣工还有 | 18px | PuHuiTi-Medium | `#FFFFFF` |
| 365 | 163 | 天 | 14px | PuHuiTi-Regular | `#D1EAFD` |
| 29 | 208 | 总投资 | 18px | PuHuiTi-Medium | `#FFFFFF` |
| 240 | 208 | 年投资 | 18px | PuHuiTi-Medium | `#FFFFFF` |
| 110 | 273 | 60 % | 18px | D-DIN-SemiBold | `#FFFFFF` |
| 318 | 273 | 60 % | 18px | D-DIN-SemiBold | `#FFFFFF` |
| 69 | 300 | 0 | 10px | 思源黑-Regular | `#C6D8C8` |
| 168 | 300 | 100 | 10px | 思源黑-Regular | `#C6D8C8` |
| 277 | 300 | 0 | 10px | 思源黑-Regular | `#C6D8C8` |
| 376 | 300 | 100 | 10px | 思源黑-Regular | `#C6D8C8` |
| 102 | 304 | 结算占比 | 12px | PuHuiTi-Regular | `#D1EAFD` |
| 310 | 304 | 结算占比 | 12px | PuHuiTi-Regular | `#D1EAFD` |
| 29 | 333 | 总金额： | 14px | PuHuiTi-Regular | `#D1EAFD` |
| 84 | 333 | 9855012109.00 | 18px | D-DIN-Regular | `#FFFFFF` |
| 240 | 333 | 年投资： | 14px | PuHuiTi-Regular | `#D1EAFD` |
| 294 | 333 | 794480000.00 | 18px | D-DIN-Regular | `#FFFFFF` |
| 199 | 336 | 元 | 12px | PuHuiTi-Regular | `#D1EAFD` |
| 406 | 336 | 元 | 12px | PuHuiTi-Regular | `#D1EAFD` |
| 30 | 357 | 已结算： | 14px | PuHuiTi-Regular | `#D1EAFD` |
| 84 | 357 | 680007738.80 | 18px | D-DIN-Regular | `#FFFFFF` |
| 240 | 357 | 年结算： | 14px | PuHuiTi-Regular | `#D1EAFD` |
| 295 | 357 | 314464186.30 | 18px | D-DIN-Regular | `#FFFFFF` |
| 199 | 360 | 元 | 12px | PuHuiTi-Regular | `#D1EAFD` |
| 406 | 360 | 元 | 12px | PuHuiTi-Regular | `#D1EAFD` |
| 45 | 403 | 工程进度 | 20px | PuHuiTi-Bold | `#F6F9FE` |
| 217 | 475 | 进度按时 | 14px | PuHuiTi-Medium | `#FFFFFF` |
| 302 | 475 | 17 | 16px | D-DIN-Medium | `#FFFFFF` |
| 319 | 475 | 个 | 12px | PuHuiTi-Regular | `#FFFFFF` |
| 345 | 476 | 20.48% | 14px | D-DIN-Regular | `#D1EAFD` |
| 75 | 506 | 83 | 30px | D-DIN-SemiBold | `#FFFFFF` |
| 217 | 511 | 进度逾期 | 14px | PuHuiTi-Medium | `#FFFFFF` |
| 307 | 512 | 9 | 16px | D-DIN-Medium | `#FFFFFF` |
| 319 | 512 | 个 | 12px | PuHuiTi-Regular | `#FFFFFF` |
| 347 | 513 | 10.84% | 14px | D-DIN-Regular | `#D1EAFD` |
| 107 | 515 | 项 | 14px | PuHuiTi-Regular | `#C6D8C8` |
| 217 | 549 | 严重逾期 | 14px | PuHuiTi-Medium | `#FFFFFF` |
| 300 | 550 | 57 | 16px | D-DIN-Medium | `#FFFFFF` |
| 319 | 550 | 个 | 12px | PuHuiTi-Regular | `#FFFFFF` |
| 346 | 551 | 68.67% | 14px | D-DIN-Regular | `#D1EAFD` |
| 45 | 612 | 安全/质量检查 | 20px | PuHuiTi-Bold | `#F6F9FE` |
| 111 | 657 | 问题总数 | 13px | PuHuiTi-Regular | `#FFFFFF` |
| 207 | 657 | 已整改 | 13px | PuHuiTi-Regular | `#FFFFFF` |
| 291 | 657 | 整改率 | 13px | PuHuiTi-Regular | `#FFFFFF` |
| 392 | 663 | % | 14px | D-DIN-Regular | `#D1EAFD` |
| 25 | 664 | （个） | 12px | PuHuiTi-Regular | `#D1EAFD` |
| 28 | 687 | 12 | 14px | D-DIN-Regular | `#D1EAFD` |
| 386 | 687 | 100 | 14px | D-DIN-Regular | `#D1EAFD` |
| 33 | 717 | 8 | 14px | D-DIN-Regular | `#D1EAFD` |
| 392 | 717 | 75 | 14px | D-DIN-Regular | `#D1EAFD` |
| 33 | 749 | 4 | 14px | D-DIN-Regular | `#D1EAFD` |
| 391 | 749 | 50 | 14px | D-DIN-Regular | `#D1EAFD` |
| 33 | 779 | 0 | 14px | D-DIN-Regular | `#D1EAFD` |
| 391 | 779 | 25 | 14px | D-DIN-Regular | `#D1EAFD` |
| 101 | 796 | 安全检查 | 14px | PuHuiTi-Regular | `#FFFFFF` |
| 235 | 796 | 质量检查 | 14px | PuHuiTi-Regular | `#FFFFFF` |
| 44 | 828 | 洞室监控量测 | 20px | PuHuiTi-Bold | `#F6F9FE` |
| 100 | 877 | 红色 | 13px | PuHuiTi-Regular | `#FFFFFF` |
| 170 | 877 | 橙色 | 13px | PuHuiTi-Regular | `#FFFFFF` |
| 240 | 877 | 黄色 | 13px | PuHuiTi-Regular | `#FFFFFF` |
| 310 | 877 | 正常 | 13px | PuHuiTi-Regular | `#FFFFFF` |
| 25 | 878 | （个） | 12px | PuHuiTi-Regular | `#D1EAFD` |
| 28 | 902 | 12 | 14px | D-DIN-Regular | `#D1EAFD` |
| 33 | 936 | 8 | 14px | D-DIN-Regular | `#D1EAFD` |
| 33 | 971 | 4 | 14px | D-DIN-Regular | `#D1EAFD` |
| 33 | 1005 | 0 | 14px | D-DIN-Regular | `#D1EAFD` |
| 70 | 1022 | 应力应变 | 14px | PuHuiTi-Regular | `#FFFFFF` |
| 199 | 1022 | 变力监测 | 14px | PuHuiTi-Regular | `#FFFFFF` |
| 323 | 1022 | 渗透监测 | 14px | PuHuiTi-Regular | `#FFFFFF` |

### 中区（13 条）

| x | y | 文案 | 字号 | 字重字体 | 颜色 |
| --- | --- | --- | --- | --- | --- |
| 1388 | 812 | 摄像头 | 13px | PuHuiTi-Regular | `#FFFFFF` |
| 1388 | 844 | 扬尘环境监测 | 13px | PuHuiTi-Regular | `#FFFFFF` |
| 1388 | 877 | 施工照片 | 13px | PuHuiTi-Regular | `#FFFFFF` |
| 1388 | 910 | 环境监测设备 | 13px | PuHuiTi-Regular | `#FFFFFF` |
| 481 | 927 | BIM | 16px | PuHuiTi-Medium | `#FFFFFF` |
| 1388 | 941 | 5G基站 | 13px | PuHuiTi-Regular | `#FFFFFF` |
| 481 | 971 | GIS | 16px | PuHuiTi-Regular | `#D1EAFD` |
| 1388 | 971 | 其他 | 13px | PuHuiTi-Regular | `#FFFFFF` |
| 658 | 1008 | 综合概况 | 18px | PuHuiTi-Bold | `#FFFFFF` |
| 798 | 1008 | 项目管理 | 18px | PuHuiTi-Medium | `#D4EBFD` |
| 938 | 1008 | 智慧工地 | 18px | PuHuiTi-Medium | `#D4EBFD` |
| 1087 | 1008 | 安全监测 | 18px | PuHuiTi-Medium | `#D4EBFD` |
| 1216 | 1008 | 预警决策 | 18px | PuHuiTi-Medium | `#D4EBFD` |

### 右栏（75 条）

| x | y | 文案 | 字号 | 字重字体 | 颜色 |
| --- | --- | --- | --- | --- | --- |
| 1526 | 102 | 预警预报 | 20px | PuHuiTi-Bold | `#F6F9FE` |
| 1537 | 149 | 【环境预警】开挖项目名称名称7月工期滞后预警 | 14px | PuHuiTi-Regular | `#FC595A` |
| 1835 | 151 | 10-02  11:23 | 14px | D-DIN-Regular | `#D1EAFD` |
| 1536 | 188 | 【环境预警】开挖项目名称7月工期滞后预警 | 14px | PuHuiTi-Regular | `#FD9228` |
| 1836 | 190 | 10-02  09:11 | 14px | D-DIN-Regular | `#D1EAFD` |
| 1537 | 227 | 【环境预警】开挖项目名称7月工期滞后预警 | 14px | PuHuiTi-Regular | `#FFC300` |
| 1836 | 229 | 09-02  16:11 | 14px | D-DIN-Regular | `#D1EAFD` |
| 1537 | 266 | 【环境预警】开挖项目名称7月工期滞后预警 | 14px | PuHuiTi-Regular | `#FFC300` |
| 1830 | 268 | 08-29  08:15 | 14px | D-DIN-Regular | `#D1EAFD` |
| 1537 | 305 | 【环境预警】开挖项目名称7月工期滞后预警 | 14px | PuHuiTi-Regular | `#FFC300` |
| 1832 | 307 | 08-22  07:14 | 14px | D-DIN-Regular | `#D1EAFD` |
| 1526 | 350 | 环境监测 | 20px | PuHuiTi-Bold | `#F6F9FE` |
| 1519 | 394 | 尾闸室-环境监测 | 14px | PuHuiTi-Regular | `#FFFFFF` |
| 1557 | 438 | 甲烷 | 14px | PuHuiTi-Medium | `#FFFFFF` |
| 1762 | 438 | 硫化氢 | 14px | PuHuiTi-Medium | `#FFFFFF` |
| 1558 | 461 | 0 | 20px | D-DIN-SemiBold | `#3FA1FD` |
| 1764 | 461 | 0 | 20px | D-DIN-SemiBold | `#3FA1FD` |
| 1656 | 465 | 正常 | 14px | PuHuiTi-Regular | `#0FE477` |
| 1862 | 465 | 正常 | 14px | PuHuiTi-Regular | `#0FE477` |
| 1782 | 467 | mg/m³ | 12px | PuHuiTi-Regular | `#C8DFF2` |
| 1575 | 468 | %LEL | 12px | PuHuiTi-Regular | `#C8DFF2` |
| 1556 | 511 | 氧气 | 14px | PuHuiTi-Medium | `#FFFFFF` |
| 1762 | 511 | 一氧化碳 | 14px | PuHuiTi-Medium | `#FFFFFF` |
| 1558 | 534 | 21.9 | 20px | D-DIN-SemiBold | `#3FA1FD` |
| 1764 | 535 | 4 | 20px | D-DIN-SemiBold | `#3FA1FD` |
| 1656 | 538 | 正常 | 14px | PuHuiTi-Regular | `#0FE477` |
| 1862 | 538 | 正常 | 14px | PuHuiTi-Regular | `#0FE477` |
| 1782 | 540 | mg/m³ | 12px | PuHuiTi-Regular | `#C8DFF2` |
| 1594 | 541 | % | 12px | PuHuiTi-Regular | `#C8DFF2` |
| 1556 | 578 | 二氧化硫 | 14px | PuHuiTi-Medium | `#FFFFFF` |
| 1762 | 578 | 粉尘 | 14px | PuHuiTi-Medium | `#FFFFFF` |
| 1558 | 601 | 0 | 20px | D-DIN-SemiBold | `#3FA1FD` |
| 1764 | 601 | 4214 | 20px | D-DIN-SemiBold | `#3FA1FD` |
| 1656 | 605 | 正常 | 14px | PuHuiTi-Regular | `#0FE477` |
| 1862 | 605 | 正常 | 14px | PuHuiTi-Regular | `#0FE477` |
| 1576 | 607 | mg/m³ | 12px | PuHuiTi-Regular | `#C8DFF2` |
| 1811 | 607 | mg/m³ | 12px | PuHuiTi-Regular | `#C8DFF2` |
| 1526 | 644 | 安全风险管控 | 20px | PuHuiTi-Bold | `#F6F9FE` |
| 1719 | 690 | 一级 | 14px | PuHuiTi-Regular | `#FFFFFF` |
| 1805 | 690 | 1 | 16px | D-DIN-Medium | `#FFFFFF` |
| 1817 | 690 | 个 | 12px | PuHuiTi-Regular | `#FFFFFF` |
| 1851 | 691 | 3.45% | 14px | D-DIN-Regular | `#D1EAFD` |
| 1720 | 719 | 二级 | 14px | PuHuiTi-Regular | `#FFFFFF` |
| 1817 | 719 | 个 | 12px | PuHuiTi-Regular | `#FFFFFF` |
| 1803 | 720 | 9 | 16px | D-DIN-Medium | `#FFFFFF` |
| 1847 | 720 | 31.03% | 14px | D-DIN-Regular | `#D1EAFD` |
| 1570 | 744 | 29 | 30px | D-DIN-SemiBold | `#FFFFFF` |
| 1719 | 748 | 三级 | 14px | PuHuiTi-Regular | `#FFFFFF` |
| 1803 | 748 | 5 | 16px | D-DIN-Medium | `#FFFFFF` |
| 1817 | 748 | 个 | 12px | PuHuiTi-Regular | `#FFFFFF` |
| 1848 | 749 | 17.24% | 14px | D-DIN-Regular | `#D1EAFD` |
| 1602 | 753 | 项 | 14px | PuHuiTi-Regular | `#C6D8C8` |
| 1720 | 777 | 四级 | 14px | PuHuiTi-Regular | `#FFFFFF` |
| 1803 | 777 | 2 | 16px | D-DIN-Medium | `#FFFFFF` |
| 1817 | 777 | 个 | 12px | PuHuiTi-Regular | `#FFFFFF` |
| 1851 | 778 | 6.89% | 14px | D-DIN-Regular | `#D1EAFD` |
| 1719 | 806 | 五级 | 14px | PuHuiTi-Regular | `#FFFFFF` |
| 1797 | 806 | 12 | 16px | D-DIN-Medium | `#FFFFFF` |
| 1817 | 806 | 个 | 12px | PuHuiTi-Regular | `#FFFFFF` |
| 1848 | 807 | 41.37% | 14px | D-DIN-Regular | `#D1EAFD` |
| 1525 | 850 | 质量验评管理 | 20px | PuHuiTi-Bold | `#F6F9FE` |
| 1718 | 920 | 待验评 | 14px | PuHuiTi-Regular | `#FFFFFF` |
| 1809 | 920 | 2 | 16px | D-DIN-Medium | `#FFFFFF` |
| 1820 | 920 | 个 | 12px | PuHuiTi-Regular | `#FFFFFF` |
| 1846 | 921 | 25.00% | 14px | D-DIN-Regular | `#D1EAFD` |
| 1718 | 949 | 验评中 | 14px | PuHuiTi-Regular | `#FFFFFF` |
| 1820 | 949 | 个 | 12px | PuHuiTi-Regular | `#FFFFFF` |
| 1808 | 950 | 2 | 16px | D-DIN-Medium | `#FFFFFF` |
| 1848 | 950 | 25.00% | 14px | D-DIN-Regular | `#D1EAFD` |
| 1571 | 954 | 8 | 30px | D-DIN-SemiBold | `#FFFFFF` |
| 1596 | 963 | 项 | 14px | PuHuiTi-Regular | `#C6D8C8` |
| 1719 | 978 | 已验评 | 14px | PuHuiTi-Regular | `#FFFFFF` |
| 1807 | 978 | 4 | 16px | D-DIN-Medium | `#FFFFFF` |
| 1820 | 978 | 个 | 12px | PuHuiTi-Regular | `#FFFFFF` |
| 1848 | 979 | 50.00% | 14px | D-DIN-Regular | `#D1EAFD` |

## 四、切图结论

本稿仅定义 **1 个** 切图，且是整张背景：`overview_back`（1920x1080，png）。

- 意味着 1562 个图层里，所有卡片、图表、边框、光效都被合成为一张 1920×1080 位图，切图复用没有意义。
- 前端还原必须**全部重画**：环形图/柱状图用 ECharts，卡片边框用 CSS `border` + `linear-gradient` 描边，光效用 `box-shadow` 或半透明叠层。
- 该背景图可直接作为三维地图的底图层参考，但不要作为整页背景贴图（无法响应分辨率与主题切换）。

## 五、还原注意

1. 数值字体是 `D-DIN-PRO`，中文是 `AlibabaPuHuiTi`，混排时必须分别声明 `font-family`，否则数字会走中文字体、字宽错位。
2. 左栏面板统一 406px 宽、左边距 13px，纵向间距约 12px；右栏同构，做栅格时按 406 固定宽 + 剩余流式处理。
3. 地图区占 1060px 宽，两侧面板必须绝对定位或 `grid-template-columns: 430px 1fr 430px`，地图用 canvas/WebGL，不参与文档流重排。
4. 所有百分比与色板已按实测值列出，禁止目测取色——本稿存在 `#1C6FF9`(40% 透明) 与 `#4281FE` 两套蓝，混用会脏。
5. 预警列表 5 条为占位文案（同一句），联调前需替换；倒计时「1268 天」为静态值，需接工期接口。
