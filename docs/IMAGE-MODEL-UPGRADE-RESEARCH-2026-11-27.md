# 云章 Hygon 生图模型升级调研

日期：2026-11-27  
范围：在 SCNet Hygon 上替换/扩展现有 SD1.5 文生图能力，并复用云章现有出图与作品记录链路。

## 现状与候选

- 现状：SCNet 媒体桥 `/v1/images/generations` 当前固定路由 `sd15_image`；工作器使用 Stable Diffusion 1.5。图像编辑接口尚未支持。云章 Rust `bridge_generate` 已能把桥接生成结果导入既有资产和历史记录，因此新模型应复用该入口，不新增独立任务账本。
- 候选：Qwen-Image-2512 的官方说明强调人物细节、材质纹理和文字布局能力提升，模型采用 Apache-2.0；LightX2V 有 2512 文生图脚本与 8 步 Lightning LoRA。来源：[Qwen-Image 官方仓库与许可](https://github.com/QwenLM/Qwen-Image)、[LightX2V Qwen Image 文档](https://github.com/ModelTC/LightX2V/blob/main/scripts/qwen_image/README.md)。
- 更新模型的比较：Qwen-Image-2.1 更新，但其 2026-09-20 发布的 Qwen Research License 仅授予非商业研究/评测用途，商业用途须另行取得许可；因此本项目不把它作为云章服务模型，除非先取得商业授权。来源：[Qwen-Image-2.1 许可](https://github.com/QwenLM/Qwen-Image-2.1/blob/main/LICENSE)。
- GitHub 对照：LightX2V 公告支持 Hygon DCU，也支持 Qwen-Image-2512；云端 SCNet checkout 固定为 `d9b1099d4f586c68de3c745b2d966f2f5c966255`。其 2512 默认配置使用 `flash_attn3`，不能直接搬到 Hygon。该 checkout 的 `configs/platforms/hygon_dcu/qwen_image_i2i_2511.json` 使用 Hygon attention，并显式选择 Torch RoPE、norm 和 modulation；因此以此作为 2512 T2I 适配基线，仍须真机验证。来源：[LightX2V 平台说明](https://github.com/ModelTC/LightX2V/blob/main/lightx2v_platform/README.md)、[LightX2V Qwen Image 文档](https://github.com/ModelTC/LightX2V/blob/main/scripts/qwen_image/README.md)。

## 权重与可复现性

- ModelScope 官方 Qwen-Image-2512 当前 revision：`05b946f4054ba58ab9871579d94bbf5236a55af8`；递归文件清单总计 `57,704,597,682` 字节。每个文件在 ModelScope API 清单提供 SHA-256，下载必须逐文件校验并原子落盘。
- LightX2V 8 步 BF16 Lightning LoRA revision：`4609161e308ce82018a42c2a0c9b107e865bb751`；文件 `Qwen-Image-2512-Lightning-8steps-V1.0-bf16.safetensors` 为 `849,608,296` 字节，SHA-256 `b48fb1a8edd939354579c1cf0b403c92f28879b32dddbaaa91b9d424bfc72081`。
- `/public/share/acu34xik95/models` 用户配额已满。新模型使用已存在、可写的私有 NFS `/work1/share/acu34xik95/models/qwen-image-2512`，避免删除现有 SD1.5、Wan、Cosmos 或 LTX 权重。

## 决定与验证门槛

- 先把 Qwen-Image-2512 + LightX2V 8 步 Lightning LoRA 作为实验生图候选，生成固定 seed 的 1024×1024 与 16:9 样片，测量模型加载时间、采样/导出时间、峰值 DCU 分配、Slurm MaxRSS，并校验 PNG 可解码、尺寸正确、文件非空。
- Hygon 配置使用该 checkout 的 Hygon attention 与 Torch 组件，启用 CPU block offload；禁止默认套用 CUDA/FlashAttention3 配置。实验需固定模型 revision、配置、seed、提示词与输入环境。
- 真机样片通过后，再新增媒体桥受限 kind 与云章可选模型路由，继续复用既有 bridge job 状态/下载、`BridgeProvider`、资产落盘和历史记录。SD1.5 留作回退；在真实样片质量和真实窗口流程验收前，不切默认、不宣称替换完成。

## 外部调研证据摘要

- 检索词：`Qwen-Image-2512 Apache-2.0 official`、`LightX2V Qwen-Image-2512 Hygon DCU`、`LightX2V Qwen Image Lightning 8 steps`、`Qwen-Image-2.1 research license commercial`。
- 应该怎么做：模型选择需同时满足目标画质、目标芯片真实后端与云章产品许可；新版模型不自动等于可商用或可在 Hygon 运行。
- 如何做：先用 Apache-2.0 的 2512 基座及 8 步 Lightning LoRA，在固定分辨率、seed 与提示词下用真实 Hygon 验证；从 Hygon 平台配置复用注意力与 Torch kernel 选项，不复制 NVIDIA 默认项。
- 如何做好：记录版本、文件哈希、提示词、参数、耗时、峰值显存、RSS 与图片解码/内容检查；同一组提示词与当前 SD1.5 对照，样片通过后再走云章既有 Works/资产链路，并把未验证项保留为可见状态。

## 下载状态更新（2026-11-27）

- 124 代理中转实测速度约 0.7 MB/s，不适合 57.7 GB 权重。已在 SCNet 登录节点验证可直连 ModelScope CDN，并用 `curl --resolve` 绕过该节点 DNS 缺失；20 MB Range 预检约 1.6 秒。
- 直连下载脚本固定两个 ModelScope revision，按逐文件 size/SHA-256 清单下载、续传、验证后原子落盘。ModelScope 文件 `Revision` 字段表示该文件最后修改提交，可能不同于请求的仓库 revision；脚本以请求 revision 的 resolve URL 和逐文件哈希校验锁定内容。
- `DIRECT_SCNET_PREFLIGHT=PASS`；Qwen 基座 31 个文件共 `57,704,578,404` 字节，已逐文件完成 SHA-256 校验并原子落盘；LightX2V 8 步 BF16 Lightning LoRA 大小 `849,608,296` 字节，SHA-256 与锁定值一致。登录节点 SSH 入口会调度到不同登录节点，排查跨会话进程时须核对 `hostname`。
- 真实 Hygon 单卡样片最初暴露了媒体桥实验环境问题：`common-runtime.sh` 会覆盖通用变量 `EXTRA`，导致 Qwen job 漏掉 LightX2V Python 包目录；使用独立变量后，补上隔离运行时里的视频图像 I/O 依赖。`loguru==0.8.0` 使用 PyPI 官方通用 wheel，SHA-256 `e0fba09d6f76ba2d2f4bd1757122942f5a670c702e988b5efaeab99dacba0069`，放在私有 `/work1` 运行时，不改产品依赖。
- 默认 Hygon CPU block-offload 实验在 55 GiB 和允许的 60 GiB Slurm 主机内存下均 OOM，峰值分别为 54,687,336 KiB 与 55,455,912 KiB；账号每用户最多 16 CPU，不能再提高作业内存。改用独立 `qwen-image-2512-gpu-resident.json`：DiT 常驻 Hygon，Qwen25VL 文本编码器留在 CPU，8 步 Lightning merge 使用 BF16。Slurm job `1254219` (`a02r3n07`) 以 1 DCU/16 CPU/60 GiB 完成，Elapsed `00:14:46`、MaxRSS `35,537,780 KiB`；DiT 8 步耗时 12.47 秒、VAE 解码 2.96 秒。`PNG_VERIFY=PASS`，产物 1328×1328、2,377,656 字节，SHA-256 `20474795e12e6c30e346ac8cc79ccb6b264b6971c785fb31dd1f2351e8088933`，本地副本：`deliverables/qwen-image-2512-smoke-2026-11-27/image.png`。
- 视觉检查：三张卡片、图标、箭头和手绘质感符合提示词；卡片标题是乱码，中文文字生成未达到可用标准。当前仍是隔离模型实验；未接媒体桥或云章生产路由，未设默认，也未做真实窗口验收。运行时未找到 Hygon Flash Attention，使用 PyTorch SDPA；本次未采集峰值 DCU 显存。
