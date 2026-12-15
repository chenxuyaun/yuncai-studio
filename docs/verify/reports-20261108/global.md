# 评估报告 · 全部任务

生成时间：2026-11-08 10:23（UTC） · 来源：harness `/api/scorecard`（口径与 UI 一致）

## 总览

| 指标 | 值 |
| --- | --- |
| 总 run | 89 |
| 已结束 | 85 |
| 完成 | 80 |
| 失败 | 1 |
| 阻塞 | 1 |
| 已取消 | 2 |
| 解武装 | 3 |
| 完成率 | 94% |
| 平均轮数 | 1.08 |
| 平均耗时 | 84.0s |
| 中位耗时 | 11.5s |
| 90 分位耗时 | 318.2s |
| token 总量 | 6522690 |
| 首轮通过 | 75 |
| 修复后通过 | 5 |

## 按类别

| 类别 | 通过/已结束 | 通过率 | 平均轮数 | 平均耗时 | 中位耗时 | token |
| --- | --- | --- | --- | --- | --- | --- |
| 通用 | 8/8 | 100% | 1.00 | 14.6s | 13.3s | 673540 |
| 代码 | 12/12 | 100% | 1.00 | 15.5s | 13.3s | 1139788 |
| 数据 | 5/5 | 100% | 1.20 | 39.7s | 20.5s | 1055614 |
| 文档 | 2/2 | 100% | 1.00 | 12.5s | 12.5s | 176166 |
| 推理 | 21/21 | 100% | 1.00 | 25.4s | 11.1s | 2800562 |

## 按模型

| 模型 | 通过/已结束 | 通过率 | 平均轮数 | 平均耗时 | 中位耗时 | token |
| --- | --- | --- | --- | --- | --- | --- |
| (未记录) | 19/19 | 100% | 1.05 | 18.7s | 9.1s | 2220218 |
| probe-openai / deepseek-official/deepseek-flash | 24/24 | 100% | 1.00 | 21.7s | 13.8s | 3174884 |
| probe-openai / deepseek-official/deepseek-v4-pro | 5/5 | 100% | 1.00 | 36.7s | 11.1s | 450568 |

## 模型 × 类别

| 模型 | 类别 | 通过/已结束 | 通过率 | 平均轮数 | 中位耗时 | token |
| --- | --- | --- | --- | --- | --- | --- |
| (未记录) | 代码 | 5/5 | 100% | 1.00 | 10.3s | 426116 |
| (未记录) | 推理 | 8/8 | 100% | 1.00 | 6.0s | 756612 |
| (未记录) | 数据 | 2/2 | 100% | 1.50 | 66.5s | 739876 |
| (未记录) | 文档 | 1/1 | 100% | 1.00 | 12.6s | 87564 |
| (未记录) | 通用 | 3/3 | 100% | 1.00 | 8.2s | 210050 |
| probe-openai / deepseek-official/deepseek-flash | 代码 | 7/7 | 100% | 1.00 | 15.9s | 713672 |
| probe-openai / deepseek-official/deepseek-flash | 推理 | 8/8 | 100% | 1.00 | 12.9s | 1593382 |
| probe-openai / deepseek-official/deepseek-flash | 数据 | 3/3 | 100% | 1.00 | 20.5s | 315738 |
| probe-openai / deepseek-official/deepseek-flash | 文档 | 1/1 | 100% | 1.00 | 12.3s | 88602 |
| probe-openai / deepseek-official/deepseek-flash | 通用 | 5/5 | 100% | 1.00 | 13.5s | 463490 |
| probe-openai / deepseek-official/deepseek-v4-pro | 推理 | 5/5 | 100% | 1.00 | 11.1s | 450568 |

## 任务明细

| run | 任务 | 结论 | 轮数 | 耗时 | token |
| --- | --- | --- | --- | --- | --- |
| probe-autoaccept | - | (未结束) | 0 | -0.0s | 0 |
| probe-autoaccept3 | - | (未结束) | 0 | -0.0s | 0 |
| probe-blockdiff | - | complete | 1 | 6.3s | 0 |
| probe-blockdiff2 | - | complete | 2 | 23.6s | 81220 |
| probe-live | - | complete | 1 | 3.7s | 0 |
| probe-live2 | - | complete | 1 | 6.0s | 0 |
| probe-startfail2 | - | (未结束) | 0 | -0.0s | 0 |
| run-1793970578 | - | (未结束) | 0 | -0.0s | 0 |
| run-1793970655 | - | complete | 1 | 318.2s | 0 |
| run-1793971123 | - | complete | 1 | 361.6s | 0 |
| run-1793971587 | - | complete | 1 | 629.0s | 0 |
| run-1793972354 | - | complete | 1 | 523.2s | 0 |
| run-1793972953 | - | complete | 1 | 248.5s | 0 |
| run-1793973317 | - | complete | 1 | 240.8s | 0 |
| run-1793974154 | - | complete | 2 | 265.6s | 0 |
| run-1794014176 | - | complete | 2 | 837.3s | 0 |
| run-1794015510 | - | complete | 1 | 593.1s | 0 |
| run-1794016622 | - | complete | 1 | 917.6s | 0 |
| run-1794018112 | - | complete | 1 | 8.2s | 0 |
| run-1794018123 | - | complete | 1 | 8.6s | 0 |
| run-1794018190 | - | complete | 1 | 488.2s | 0 |
| run-1794023095 | - | complete | 2 | 791.3s | 0 |
| run-1794033259 | - | complete | 1 | 6.4s | 64596 |
| run-1794033299 | - | blocked | 2 | 9.3s | 64812 |
| run-1794033345899000 | - | complete | 1 | 3.8s | 47674 |
| run-1794033345917001 | - | complete | 1 | 4.3s | 47650 |
| run-1794039305972001 | - | complete | 1 | 5.7s | 64728 |
| run-1794040298068000 | - | complete | 1 | 5.0s | 47674 |
| run-1794042173261000 | - | complete | 1 | 4.8s | 47818 |
| run-1794055492248000 | - | complete | 1 | 3.9s | 47656 |
| run-1794055492273001 | - | cancelled | 0 | -0.0s | 0 |
| run-1794061213862000 | - | complete | 1 | 5.1s | 48482 |
| run-1794110630989000 | - | cancelled | 0 | -0.0s | 0 |
| run-1794113158265000 | - | budget-limited | 4 | 13.2s | 34326 |
| run-1794116601947000 | write-hello | complete | 1 | 7.8s | 49594 |
| run-1794116601985001 | three-files | complete | 1 | 15.3s | 108300 |
| run-1794116602000002 | calc-42 | complete | 1 | 9.0s | 81936 |
| run-1794116602015003 | csv-summary | complete | 2 | 122.7s | 654152 |
| run-1794116602029004 | readme | complete | 1 | 12.6s | 87564 |
| run-1794116602044005 | fix-add | complete | 1 | 7.1s | 66054 |
| run-1794118774136000 | - | complete | 1 | 5.2s | 47702 |
| run-1794118793253001 | - | failed | 1 | 8.2s | 32682 |
| run-1794119324892000 | copy | complete | 1 | 4.8s | 50298 |
| run-1794119324923001 | swap-1-2 | complete | 1 | 5.0s | 50966 |
| run-1794119324935002 | rotate-cw | complete | 1 | 5.4s | 51086 |
| run-1794119324950003 | center-fill | complete | 1 | 5.1s | 50900 |
| run-1794119324964004 | count-ones | complete | 1 | 73.0s | 322454 |
| run-1794119588549000 | fix-add | complete | 1 | 10.3s | 102634 |
| run-1794119588593001 | fix-json | complete | 1 | 10.4s | 85724 |
| run-1794119588611002 | fix-slug | complete | 1 | 14.2s | 103338 |
| run-1794119588626003 | diagnose-log | complete | 1 | 9.1s | 86808 |
| run-1794120137532000 | t1 | complete | 1 | 6.5s | 51444 |
| run-1794120435394001 | no-bom-crlf | complete | 1 | 14.3s | 72154 |
| run-1794120435429002 | exact-64 | complete | 1 | 8.2s | 52156 |
| run-1794120435440003 | square-mod | complete | 1 | 13.8s | 92656 |
| run-1794124226336000 | write-hello | complete | 1 | 28.7s | 161496 |
| run-1794124226374001 | three-files | complete | 1 | 23.6s | 111920 |
| run-1794124226388002 | calc-42 | complete | 1 | 11.2s | 82976 |
| run-1794124226403003 | csv-summary | complete | 1 | 30.8s | 118574 |
| run-1794124226418004 | readme | complete | 1 | 12.3s | 88602 |
| run-1794124226434005 | fix-add | complete | 1 | 16.5s | 86340 |
| run-1794125322955000 | fix-add | complete | 1 | 12.4s | 86462 |
| run-1794125322991001 | fix-json | complete | 1 | 13.8s | 87564 |
| run-1794125323007002 | fix-slug | complete | 1 | 11.4s | 85452 |
| run-1794125323021003 | diagnose-log | complete | 1 | 17.3s | 124842 |
| run-1794125323036004 | fix-add | complete | 1 | 42.6s | 209872 |
| run-1794125323113005 | fix-json | complete | 1 | 20.5s | 109600 |
| run-1794125323133006 | fix-slug | complete | 1 | 21.2s | 89864 |
| run-1794125323149007 | diagnose-log | complete | 1 | 41.5s | 265266 |
| run-1794126339094000 | exact-greeting | complete | 1 | 13.2s | 68570 |
| run-1794126339140001 | exact-config | complete | 1 | 6.5s | 49960 |
| run-1794131668430000 | no-bom-crlf | complete | 1 | 15.9s | 72706 |
| run-1794131668470001 | exact-64 | complete | 1 | 13.5s | 71544 |
| run-1794131668487002 | square-mod | complete | 1 | 13.8s | 69590 |
| run-1794131748568003 | copy | complete | 1 | 11.1s | 68962 |
| run-1794131748612004 | swap-1-2 | complete | 1 | 10.8s | 69516 |
| run-1794131748633005 | rotate-cw | complete | 1 | 11.8s | 69718 |
| run-1794131748653006 | center-fill | complete | 1 | 10.4s | 69388 |
| run-1794131748673007 | count-ones | complete | 1 | 139.3s | 172984 |
| run-1794133147136000 | copy | complete | 1 | 7.0s | 67982 |
| run-1794133147188001 | swap-1-2 | complete | 1 | 8.2s | 68848 |
| run-1794133147208002 | rotate-cw | complete | 1 | 12.1s | 90808 |
| run-1794133147233003 | center-fill | complete | 1 | 11.5s | 86386 |
| run-1794133147253004 | count-ones | complete | 1 | 115.1s | 819660 |
| run-external | - | complete | 1 | 7.6s | 0 |
| run-failfix | - | complete | 2 | 13.8s | 0 |
| run-failfix2 | - | complete | 2 | 20.3s | 0 |
| run-failfix3 | - | complete | 2 | 17.9s | 0 |
| run-multiround | - | complete | 2 | 10.9s | 0 |

## 最慢的 5 单

| run | 任务 | 结论 | 轮数 | 耗时 | token | 未通过的验收 |
| --- | --- | --- | --- | --- | --- | --- |
| run-1794016622 | - | complete | 1 | 917.6s | 0 | - |
| run-1794014176 | - | complete | 2 | 837.3s | 0 | A3 (第 1 轮) |
| run-1794023095 | - | complete | 2 | 791.3s | 0 | A3 (第 1 轮) |
| run-1793971587 | - | complete | 1 | 629.0s | 0 | - |
| run-1794015510 | - | complete | 1 | 593.1s | 0 | - |

## 失败分布（按验收项）

| 验收项 | 次数 |
| --- | --- |
| 无失败验收明细（最后一轮结论：(无轮次)） | 2 |
| meta | 1 |
| never | 1 |
| out-webp | 1 |
| 无失败验收明细（最后一轮结论：blocked） | 1 |

## 失败任务

| run | 结论 | 未通过的验收 |
| --- | --- | --- |
| run-1794033299 | blocked | 无失败验收明细（最后一轮结论：blocked） |
| run-1794055492273001 | cancelled | 无失败验收明细（最后一轮结论：(无轮次)） |
| run-1794110630989000 | cancelled | 无失败验收明细（最后一轮结论：(无轮次)） |
| run-1794113158265000 | budget-limited | out-webp<br>meta |
| run-1794118793253001 | failed | never |

## 历史快照（最近 5 条）

| 时间 | 完成率 | 平均耗时 | token |
| --- | --- | --- | --- |
| 2026-11-08 06:09 | 90% | 146.2s | 1644236 |
| 2026-11-08 06:30 | 100% | 18.7s | 525704 |
| 2026-11-08 06:34 | 100% | 11.0s | 378504 |
| 2026-11-08 07:52 | 100% | 24.8s | 1697508 |
| 2026-11-08 08:12 | 100% | 18.7s | 1437426 |

---

> 本报告由 harness 依据账本生成：验收结论只来自 acceptance 的真实执行，不读模型自述。
