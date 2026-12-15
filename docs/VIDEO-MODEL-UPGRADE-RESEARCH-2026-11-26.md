# 视频模型升级调研：Wan2.2 图生视频

日期：2026-11-26  
目标：用真实 Hygon 图生视频能力替代当前只做弱运动的 SVD-XT 质量路线，并沿用云章现有视频工程回填。

## 用户结果与验收

- 输入：同一张首帧、中文动作描述和镜头运动指令。
- 输出：有可辨识主体动作的提示词驱动视频；对照样片至少达到 720p、24 fps，并能通过现有 SCNet 桥回填到视频工程。
- 真实模型验收要记录 Slurm 作业、分辨率、帧率、时长、耗时、峰值设备内存、MP4 可解码性；必须实际看片后再决定是否作为默认路线。
- 当前 SVD-XT 路径保留作快速预览。样片使用已生成 job `1225959` 的同一首帧，以便直接比较。

## 外部资料结论

### 公开产品与模型资料

- Wan2.2 官方模型卡说明 TI2V-5B 支持“图片 + 文本提示词”的图生视频，最高 720p/24 fps，并给出单卡 24 GB 显存推理方案；权重标为 Apache-2.0。来源：[Wan2.2-TI2V-5B 模型卡](https://huggingface.co/Wan-AI/Wan2.2-TI2V-5B)。
- SVD-XT 官方模型说明写明不能用文字控制视频，可能没有动作或只有缓慢摇镜；与用户描述的“像放大图片”吻合。来源：[SVD-XT 模型卡](https://huggingface.co/stabilityai/stable-video-diffusion-img2vid-xt-1-1)。
- 补查的可选高质量路线：Tencent HunyuanVideo-1.5 是 8.3B 参数模型，官方发布 480p/720p I2V，并建议较长、具体的提示词；官方 I2V 权重要求额外 MLLM、byT5 和 SigLIP 图像编码器，其中 SigLIP 要求获批访问 FLUX.1 Redux。来源：[HunyuanVideo-1.5 官方仓库](https://github.com/Tencent-Hunyuan/HunyuanVideo-1.5)、[权重与编码器清单](https://github.com/Tencent-Hunyuan/HunyuanVideo-1.5/blob/main/checkpoints-download.md)。LightX2V 当前仓库支持 HunyuanVideo-1.5，并记录 Hygon DCU 后端；但本机这条推理链尚未针对该模型跑通。来源：[LightX2V](https://github.com/ModelTC/LightX2V)；[HunyuanVideo-1.5 的 LightX2V 配置](https://github.com/ModelTC/LightX2V/tree/main/scripts/hunyuan_video_15)。
- 另一条更大但尚未实测的路线是 Wan2.2-I2V-A14B 4-step 720p high/low。LightX2V 的模型卡称该 720p 版本改善细节和纹理；FP8 high/low DIT 权重各约 15 GB，此外仍需 T5、CLIP vision、VAE 和 tokenizer。现有 5B 目录包含 T5 与 VAE，但 14B 配套文件及其 Hygon FP8 内核路径尚未核对/验证。来源：[LightX2V Wan2.2 Distill 模型卡](https://huggingface.co/lightx2v/Wan2.2-Distill-Models)、[A14B 4-step 发布记录](https://github.com/ModelTC/LightX2V)。

### GitHub 实现与风险

- 检索词：`Wan2.2-TI2V-5B Hygon DCU LightX2V`、`Wan2.2 image-to-video LightX2V configuration issue`。
- [ModelTC/LightX2V](https://github.com/ModelTC/LightX2V) 采用 Apache-2.0，提供 Wan2.2 I2V 启动脚本，并列出 Hygon DCU 设备后端；其 Wan2.2 脚本从图片和 prompt 调用 `wan2.2` I2V。
- 已发现未关闭的 [LightX2V #1170](https://github.com/ModelTC/LightX2V/issues/1170)：报告 TI2V-5B I2V 输出色块，状态为 Todo。该问题不证明所有配置都会失败，但说明必须先做真实样片验证，不能只凭模型名称或 API 成功切换默认。
- 资源镜像核验：ModelScope 仓库文件 API 返回文件大小与 SHA-256，最新仓库 revision 为 `d85a629fe7c710f90851baa4b7a53c1b5c4d7f69`。SCNet 登录节点直连官方 ModelScope 文件 URL 的 4 MiB Range 实测约 12.7 MB/s；经 124 的 SSH 文件流是瓶颈，所以改为在 SCNet 登录节点直拉，并对每个文件做 SHA-256 校验。API：[模型文件清单](https://www.modelscope.cn/api/v1/models/Wan-AI/Wan2.2-TI2V-5B/repo/files?Revision=master&Root=)。

## 云章现有底座与决定

- 当前 SCNet worker 仅支持 `sd15_image`、`svd_xt_video`、`handraw_inference`；现有视频请求通过媒体桥 `/v1/videos/generations` 进入 SVD-XT。SVD runner 固定 14 帧、7 fps，不使用 prompt。
- 视频页已有 `cameraMotion` 字段和外部任务恢复/回填；`buildShotImagePrompt` 当前只包含景别、画面内容和角色锚点，没有把相机运动转换成视频动作提示词。
- 复用 LightX2V 的 Wan2.2 推理实现与 Hygon 适配；在独立 SCNet 共享模型目录安装，不把上游仓库或权重并入应用源码。对云章只新增窄的模型路由与动作 prompt 适配，复用现有 Slurm job ID、作品视频目录及恢复流程。
- 首轮选择 Wan2.2-TI2V-5B 是部署可行性决定：其 I2V、720p/24fps 能力直接覆盖当前需求，完整模型和图像文本编码器可放在 Hygon 单卡 64 GiB 运行时上；HunyuanVideo-1.5 和 Wan2.2-I2V-A14B 暂列下一轮画质候选，需分别解决额外编码器/模型路径和更高显存/量化验证后再做同图对照。
- 模型仓库固定 ModelScope revision `d85a629fe7c710f90851baa4b7a53c1b5c4d7f69`。必要权重约 34.2 GB；`/public/home` 私有卷只剩 17 GB，故放在账户可写的 SCNet share 目录 `/public/share/acu34xik95/models/wan22-ti2v-5b/`。只在共享区存开放模型权重；输入帧、prompt manifest 和生成结果仍放私有卷。
- 计算节点不能解析 Hugging Face；由 124 直连 ModelScope，再经 SSH 流式传输至 SCNet share，不在 124 本地暂存完整模型。下载器支持断点续传、并发限制 4，并在原子改名之前验证 API 提供的完整 SHA-256。只在模型和运行时校验通过后接入云章按钮。

## 失败恢复与质量对照

- 下载按文件临时名写入，完成后原子改名；记录模型 revision、文件字节数与 SHA-256。
- 新建 Wan 任务类型，不覆盖现有 SVD-XT worker；失败仍由现有 Slurm job status/cancel 路径管理，不创建并行任务账本。
- 用固定图像、seed 和中文动作 prompt 做单次真实 Hygon smoke test；检查 MP4 `ftyp`、解码帧数、尺寸、帧率、非静止程度与提示词对应动作。色块、空视频或 Hygon 不兼容时保留 SVD-XT 和 Muse 路线，记录故障日志后再决定换 LTX-2.5 或官方 Wan inference。
- 无界面验证通过后再提供云章真实窗口集中验收；未获“可以控制电脑”等授权前不做 UI 点击、CDP 或 Playwright。

## 首轮样片结果与后续模型

- 2026-11-27 Hygon 样片使用 Wan2.2 TI2V-5B、49 帧、24 fps、固定镜头动作提示词；真实推理与导出耗时约 350 秒，输出 MP4 为 H.264、1248×704、49 帧。联系表显示镜头稳定且有局部动作，但小物件运动偏轻，蒸汽/纸张动作不够自然；本次只能证明链路可推理，画质还达不到作为高质量默认路线的要求。
- 第一轮作业曾被验证器误报：代码只接受 1280×704，而该 Hygon LightX2V 运行时实际编码为 1248×704。验证器已改为接受这两种宽度；作业状态与本次样片另行恢复/记录，不将尺寸差异误当成模型失败。
- 下一步画质候选为 HunyuanVideo-1.5 720p I2V FP8；LightX2V 已有 Hygon DCU 后端和该 I2V 配置。官方工作流还需要原模型权重、Qwen2.5-VL、byT5 与 SigLIP 图像编码器；其中 SigLIP 权重需先获批 FLUX.1 Redux 访问。本机 Hygon 环境尚未跑通过该完整模型，因此列为待验证候选，不宣称已部署。
- 比较样片应保持同一首帧与明确可见的单一主体动作，同时记录真实镜头、动作幅度、主体稳定性、画面细节、推理耗时和资源占用。若用户未在 Hugging Face 获批所需编码器，优先继续调优现有 Wan2.2 路线，或再评估需多卡/更大显存的 Wan2.2-A14B。

## 2026-11-27 更高质量模型复查

- 用户反馈视频像对原图做缩放。视频页的 `SVD 快速预览` 是 Hygon SVD-XT，提示词不参与生成；若点了这条路线，弱动作/镜头漂移符合模型限制。正式比较必须用 `SCNet Wan2.2` 或 Muse I2V，并记录实际 provider。
- 最新公开资料确认 `lightx2v/Wan2.2-Distill-Models` 有 Wan2.2-I2V-A14B 高/低噪声双专家 4-step 权重；模型卡列出的标准 FP8 文件各 15,007,794,120 字节，SHA-256 分别为 high `9a1094bf57aaff9e735af253a5c3d8ef5a2b5d531feefcc7badf4d30f66a2dc1`、low `b24fa5327d1ee40510ffdb91b76abf2952d1bf3532363b91a2745913bbcf0166`，固定版本 `715f592b12e99e398923d255ee6a4dae85543cee`。来源：[模型文件与哈希](https://huggingface.co/lightx2v/Wan2.2-Distill-Models/commit/715f592b12e99e398923d255ee6a4dae85543cee)。
- 同一模型卡另有 2026-04 发布的 720p 高/低噪声版本，训练数据着重细节和纹理，但两份都是约 57.2 GB BF16；受本次 Slurm 单作业最多 16 CPU 核和约 59 GB 内存限制，不能直接在现有单卡任务中装下。立即候选先选标准 FP8 双专家，输出继续按 720p 档请求，但不宣称与 720p 专训权重等价。来源：[720p 变体和配置说明](https://huggingface.co/lightx2v/Wan2.2-Distill-Models/blob/main/README.md)。
- 现有 LightX2V checkout（commit `d9b1099`）含 `fp8-triton` DiT、T5 路由和 Hygon 平台；真实 Hygon 上已通过 FP8 Triton 矩阵乘小型预检，完整 Wan A14B 加载和视频输出尚未验证。原 4090 配置用到当前 Hygon 缺失的 Q8F kernel，因此 A14B 试验改用 `fp8-triton`、PyTorch SDPA；T5 不量化并复用本机已有文件，该文件 SHA 与官方 A14B 文件一致。
- LTX-2.5 虽是更大的 22B I2V/T2V 模型，但官方训练/推理文档建议 80 GB+ GPU；本机已尝试的 Hygon 作业请求 59 GB 主机内存后在约 39–40 GB RSS 时 OOM。再申请 128 GB 被 Slurm 按账户上限 16 CPU 核拒绝，故当前配额下不把它作为本轮部署目标。来源：[LTX-2.5 官方仓库及硬件要求](https://github.com/Lightricks/LTX-2)。
- 公开资料、GitHub 仓库与云章现有实现核对后的决定：保留 SVD-XT 作快速预览；不把 Wan2.2 TI2V-5B 样片当成画质验收；独立下载并试跑 Wan2.2-I2V-A14B FP8 四步双专家。高/低权重按官方 SHA 校验，继续复用现有媒体桥、Slurm 作业状态和视频作品回填。样片通过解码和人工看画面前，不改视频页默认路由，也不标记画质通过。
- 2026-11-27 A14B 高、低噪声 FP8 权重已下载至 SCNet share 并分别通过官方 SHA-256 校验；复用的 T5 文件 SHA 与官方一致，VAE 也通过官方校验。节点 16 的 Hygon/DTK 运行时完成模型加载与推理，job `1246502` 生成 81 帧、720p 档、24fps 样片，峰值 RSS 约 50.6GiB。冷启动加推理共约 24 分钟；画面基本锁定，但杯上卷曲线条被改形，首版不通过画质验收。
- 第二次 A14B 对照 job `1247204` 使用更明确的局部动作提示词，生成 49 帧、1280×704、24fps，峰值 RSS 约 50.3GiB，总作业约 17 分 30 秒。镜头没有明显缩放，笔记本屏幕有轻微亮度变化；连接点运动很弱，局部线稿仍会变形，不能作为这类信息图的默认视频方案。样片已下载到工作站供对比。
- 同一输入另制一条静帧叠加动画对照：保留原图构图与线稿，只在已有连接虚线上移动小光点，并给笔记本屏幕加局部微光。对此类扁平信息图，确定性的 SVG/FFmpeg 图层动画比 I2V 重新合成更能满足“指定元素动、其他像素不漂移”的要求。该样片是效果对照，不代表云章工作流已接入；下一步若继续开发，应先调研已有视频镜头/叠加产物的复用入口。

## 2026-11-27 当前最新候选复核：LTX-2.5 多 DCU

- 用户问题：当前视频看起来像静图放大；目标是用现有 Hygon 资源获得明确可见的主体动作，首帧与其余构图尽量稳定，并最终能由云章视频工程恢复与继续编辑。
- 外部调研关键词：`LTX-2.5 official image-to-video DFR distilled`、`LTX-2.5 Hygon LightX2V 8 GPU`、`HunyuanVideo-1.5 720p I2V Hygon distilled`。LTX 官方仓库说明 2026-08-11 发布的 LTX-2.5 是当前 LTX 系列建议新项目采用的版本；包含快速蒸馏 I2V 与慢速高质量 DFR 流程，模型及组件约 66 GiB BF16。来源：[LTX-2 官方仓库](https://github.com/Lightricks/LTX-2)、[LTX-2.5 上游说明](https://github.com/Lightricks/LTX-Video)。LightX2V 仓库已支持 LTX-2.5 distilled，并提供 `ltx2_5_distilled_8gpu.json` 和 `torchrun --nproc_per_node=8` 的多卡 I2AV 样例；LightX2V 同时列出 Hygon DCU 后端。来源：[ModelTC/LightX2V](https://github.com/ModelTC/LightX2V)、[LTX-2.5 8 卡配置](https://github.com/ModelTC/LightX2V/blob/main/configs/ltx2/ltx2_5_distilled_8gpu.json)、[LTX-2.5 多卡推理脚本](https://github.com/ModelTC/LightX2V/blob/main/scripts/ltx2/ltx2_5/run_ltx2_5_i2av_distilled.sh)。
- 可比路线：HunyuanVideo-1.5 有 720p I2V 和 480p 步数蒸馏，模型较小且 LightX2V 有 Hygon 后端；但官方图生视频需要多个文本/图像编码器，SigLIP 下载关联到 FLUX.1 Redux 的 HF 访问审批，且基模型采用 Tencent Hunyuan Community License。来源：[Tencent HunyuanVideo-1.5 权重清单](https://github.com/Tencent-Hunyuan/HunyuanVideo-1.5/blob/main/checkpoints-download.md)、[LightX2V 量化与 I2V 示例](https://huggingface.co/lightx2v/Hy1.5-Quantized-Models)。LTX-2.5 权重已在本 SCNet share 环境，无需再下载受限的 I2V 编码器，因此先检查多 DCU 是否能申请。
- GitHub 与本地实现核对：SCNet share 的 LightX2V checkout 固定为 `d9b1099d4f586c68de3c745b2d966f2f5c966255`，包含 LTX-2.5 8 卡配置和可运行的 Hygon Flash Attention；共享模型目录已有约 67 GiB LTX-2.5 权重/组件。单卡样片作业 `1240303`、`1241565` 在视频生成阶段被 Slurm OOM 结束。
- 云章入口现状：视频页已区分 Muse、SCNet Wan2.2、SVD-XT；`scnet_video.rs` 统一处理桥接提交、轮询、下载与本地 MP4 导入，镜头任务绑定已有恢复机制。SCNet worker/bridge 尚不支持 LTX-2.5；不得在模型真实样片和桥接 API 无界面闭环通过前加入口或改默认。
- 决定：Slurm `sbatch --test-only` 拒绝 `--gres=dcu:Hygon:8`，因为账号 `acu34xik95` 的 `GrpTRES` 上限是 1；`--mem=200G` 也超过当前每核内存配额。关闭 LTX-2.5 latent upsampler、降到 49 帧的单卡作业 `1248440` 仍在约 54.8 GiB RSS 时被 OOM 结束。当前额度下无法执行 LTX-2.5 的高质量 DFR 或多卡路径，转用已实测的 Cosmos3 Nano 作为可选运动路线，同时明确其画质仍未通过验收。
- 后续闭环：当前 Cosmos3 入口只作为可选实验路由，沿用既有 job ID、状态/取消/下载、镜头绑定、项目恢复和作品存储；加入固定 480p/24 fps/约 5 秒视频的格式检查，静帧和解码错误明确失败。线稿和信息图是否可接受必须通过用户真实窗口对照样片验收。对手绘图/信息图，高保真路线应保留原始底图，并只对用户指定主体做遮罩/图层动画；现有 `drawing_anim` 是笔触重放，不能代替对象级动效。
- 自动提示词方向：LTX 官方推荐按时间顺序写动作、主体外观、构图、光照和镜头语言，并提供提示词增强能力；云章现有 `buildShotVideoPrompt` 只把景别、人物锚点与镜头动作转成静态文字，目前并非基于图片理解的自动动作规划。后续应使用现有配置的视觉模型从首帧抽取可动主体，再由用户选择要动的对象/幅度，生成受约束 prompt，并把原图保护要求、可动目标和镜头锁定分开表达。
- 状态：LTX-2.5 单卡低内存重试 OOM，八卡请求被账号 GRES 上限拒绝。最近一条原有视频任务 `wan22_i2v` 确认使用 SCNet Hygon Wan2.2。Cosmos3 Nano 的 focused 样片 job `1247912` 在 Hygon 单卡跑通 121 帧/832×480/24 fps，蒸汽动作可见但线条和纸纹漂移。现已接入 Cosmos3 bridge/Studio 可选入口并启用对应 allowlist；真实桥接 API → Slurm → MP4 下载 job `1248841` 通过，耗时 5:10、MaxRSS 6.1 GiB。前端生产构建与 Rust adapter 单测通过；真实窗口验收尚未做，仍不得默认或宣称生产画质通过。

## 外部调研证据摘要：静图图生视频的运动与保真

- 检索词：`Cosmos 3 image to video prompt motion control official`、`LightX2V Cosmos3 Hygon DCU`、`LTX-2.5 DFR image to video official`、`LTX-2.5 Hygon LightX2V 8 GPU`。
- 应该怎么做：先用动作脚本明确“谁在何时如何动”和固定镜头约束，再以首帧控制主体/构图；按用途区分真实图生视频（画面允许生成变化）与信息图局部动效（底图需保持像素稳定）。模型成功返回不能代替首尾帧可读性和动作检查。
- 如何做：NVIDIA Cosmos3 I2V 支持 480p/720p、24fps 和 5–300 帧，建议 world-generation prompt 少于 300 词；但 NVIDIA 官方硬件矩阵列的是 NVIDIA GPU，Hygon 兼容只由本项目 LightX2V 实跑验证。LTX-2.5 官方将 Distilled 作为快速迭代路径、DFR 作为更慢更耗显存的生产画质路线；两者都无法绕过当前账号单卡 OOM / 8 卡配额约束。来源：[Cosmos3 模型规格](https://docs.nvidia.com/cosmos/latest/cosmos3/model_reference.html)、[Cosmos3 硬件矩阵](https://docs.nvidia.com/cosmos/latest/cosmos3/model_matrix.html)、[LightX2V](https://github.com/ModelTC/LightX2V)、[LTX-2 官方 DFR 说明](https://github.com/Lightricks/LTX-2)。
- 如何做好：提示词限定镜头和可动目标、避免用整体缩放代替动作；结果自动检查 MP4、帧数、分辨率、帧率及静帧，作品与输入帧版本绑定并可恢复；对需要精确线条/文字保真的素材，把对象拆为透明动画层，原始图作为不变底图，生成失败时保留静图结果并清晰返回原因。本轮 Cosmos3 只满足“可辨识单目标动作 + 文件可用”的实验标准，线稿漂移仍需用户视觉验收。
- GitHub 查询词：`LightX2V Cosmos3 Hygon image2video runner`、`LightX2V LTX-2.5 DFR multi GPU`。候选查看了 [ModelTC/LightX2V](https://github.com/ModelTC/LightX2V) 的 Cosmos3/Hygon runner 和 LTX 多卡配置，以及 [Lightricks/LTX-2](https://github.com/Lightricks/LTX-2) 的 Distilled/DFR 文档；优先复用 SCNet 已固定的 LightX2V commit，不把上游运行时或权重拷入云章代码。

## Cosmos3 Nano 候选验证（2026-11-27）

- 外部调研：检索词 `Cosmos3-Nano image2video model reference`、`NVIDIA Cosmos3 I2V prompt temporal caption`、`LightX2V Cosmos3 Hygon`。NVIDIA 官方模型规格列出 Nano 的 image2video，支持 480p/720p、24fps 及 5–300 帧；官方硬件矩阵推荐 H100、RTX PRO 6000 等 NVIDIA GPU。I2V 官方样例使用按时间点描述动作的 prompt。模型材料受 NVIDIA OpenMDW-1.1 许可约束；LightX2V 仓库为 Apache-2.0。来源：[Cosmos 3 模型规格](https://docs.nvidia.com/cosmos/latest/cosmos3/model_reference.html)、[官方模型矩阵](https://docs.nvidia.com/cosmos/latest/cosmos3/model_matrix.html)、[Cosmos3 Nano 模型卡与许可](https://huggingface.co/nvidia/Cosmos3-Nano)、[NVIDIA GitHub I2V 示例](https://github.com/NVIDIA/cosmos-framework)、[LightX2V](https://github.com/ModelTC/LightX2V)。
- GitHub/实现核对：LightX2V 有 Cosmos3 runner 与 Hygon 运行时；不复制其代码，只调用共享 checkout。NVIDIA 推荐硬件未覆盖 Hygon，因此仅把真实 Hygon 作业当作本地兼容实测，不表述为上游认证支持。
- 云章既有能力：SCNet 媒体桥已固定图片上传、受限 Slurm manifest、异步状态/下载；`scnet_video.rs` 与 `SaiosVideoPage` 已提供远端任务恢复、镜头绑定冲突核对、视频作品回填。`drawing_anim` 重放的是重建图像的笔触，不具备以完整原图为底的对象运动层，暂不复用为信息图动效引擎。
- 真实样片：job `1235221` 的 49 帧、832×480 Cosmos3 Nano 样片总作业 4:34、MaxRSS 5,091,832 KiB；画面变化极弱，不通过动作验收。聚焦单一蒸汽动作、延长到 121 帧后的 job `1247912` 总作业 5:16、MaxRSS 5,093,680 KiB，去噪约 91 秒；蒸汽出现可见上升动作，整体构图基本固定，但细线与纸纹仍有重绘/漂移。该样片表明模型比短片多动作提示更能表现单一连续动作，仍未达到逐像素保真标准。
- 决定：将 Cosmos3 Nano 作为可选的 SCNet I2V 路由接入现有媒体桥与视频工作室；固定 5 秒、480p 档、24fps，保留 SVD-XT、Wan2.2 TI2V-5B 和 Muse 入口，不设为默认，不另建任务账本。先完成真实桥接 API → Slurm → MP4 下载的无界面验收；画质与真实窗口流程通过用户验收后，才考虑默认路由或更高分辨率。
- 验收范围：本地单动作样片真实运行通过；桥接路由、Rust 上传/轮询/下载适配、视频工程恢复/重开仍待实现和无界面验证；真实窗口验收未做。Cosmos3 不作为生产质量通过项。

## 2026-11-27 用户画质反馈与模型选择

- 视频页四个按钮走不同路径：`SCNet Wan2.2` 调用媒体桥 Wan2.2 TI2V-5B，任务在 SCNet Hygon 执行；`Cosmos3 试验` 也走 Hygon；`SVD 快速预览` 走 Hygon SVD-XT，官方模型不接受动作文本提示，弱动作/相机漂移属于预期能力边界；`Muse I2V` 则读取模型中心配置的视频服务，不保证使用 SCNet。媒体桥最近记录的实际 Slurm 任务包括 Wan2.2 job `1242594` 和 Cosmos3 API 烟测 job `1248841`；后者是本项目桥接验收，不能据此断定用户本人的某条视频使用了 Cosmos3。
- 同一输入上的 Hygon 对照表明，Wan2.2-I2V-A14B FP8 比小模型更能锁住镜头，但两次样片仍只有弱局部动作并有线稿形变；Cosmos3 Nano 能生成蒸汽上升等可辨动作，但细线和纸纹漂移。若用户要的是保留手绘信息图原像素、只让指定对象动，换更大生成模型仍不能保证这一点。当前 `drawing_anim` 只是从绘制笔迹重放，不等于对象级分层动画；已有本机 FFmpeg 时间线可以承接未来的透明动画层合成。
- 新查的可执行候选：Tencent 官方 HunyuanVideo-1.5 发布 480p I2V step-distilled 8/12 步模型，称质量与基模相近并缩短推理；ModelTC/LightX2V 当前支持 HunyuanVideo-1.5、量化模型，并列出 Hygon DCU 后端。公开源：[HunyuanVideo-1.5 官方仓库](https://github.com/Tencent-Hunyuan/HunyuanVideo-1.5)、[LightX2V 官方仓库](https://github.com/ModelTC/LightX2V)。本 SCNet NFS 模型目录尚无 Hunyuan 权重；完整 I2V 还要准备额外图文编码器与模型文件，Hygon 运行和输出画质均未经本项目实测，因此列为下一候选而非已可用模型。
- 资源判断：LTX-2.5 DFR 是更高画质候选，但本账号 8 DCU 请求被 Slurm 拒绝、单卡生成作业 OOM，当前配额不能部署生产路径。现阶段可供用户选择的最稳妥实验路线是 SCNet Wan2.2 TI2V-5B 或 Cosmos3，而不应把 SVD 预览当正式 I2V；若要严格保真，优先实现对象层动效。
- 本次查阅的公开关键词：`HunyuanVideo-1.5 480p I2V step distilled official`、`LightX2V HunyuanVideo-1.5 Hygon DCU`、`LTX-2.5 DFR image-to-video official`；GitHub 候选为 Tencent HunyuanVideo-1.5 与 ModelTC LightX2V。外部做法是先以首帧、明确主体动作和固定镜头约束生成短镜，再以同一输入检查动作是否出现、主体与文字是否漂移；本地复用媒体桥 Slurm job 状态、视频工程回填与 FFmpeg 合成，不新增任务账本。具体来源：[HunyuanVideo-1.5 step-distilled 与 prompt 指引](https://github.com/Tencent-Hunyuan/HunyuanVideo-1.5)、[LightX2V 模型/Hygon 支持](https://github.com/ModelTC/LightX2V)、[LTX-2.5 DFR 路线](https://github.com/Lightricks/LTX-2)。

## 2026-11-27 HunyuanVideo-1.5 可部署性复核

- GitHub 与固定运行时核对：SCNet LightX2V checkout 为 `d9b1099d4f586c68de3c745b2d966f2f5c966255`（2026-11-26）；有 480p I2V 基础配置（50 步）和 720p I2V FP8 配置，但没有官方 480p I2V step-distill 的 LightX2V 配置。官方 8/12 步路线不能直接当成当前 Hygon runner 已支持。LightX2V 的 I2V 还依赖 Qwen2.5-VL、Glyph/ByT5 和 SigLIP 图像编码器；Tencent 下载说明要求为 `black-forest-labs/FLUX.1-Redux-dev` 申请访问后才能取 SigLIP。来源：[Tencent checkpoints-download](https://github.com/Tencent-Hunyuan/HunyuanVideo-1.5/blob/main/checkpoints-download.md)、[LightX2V HunyuanVideo-1.5 配置](https://github.com/ModelTC/LightX2V)。
- 权重与许可：LightX2V 官方量化仓库中的 480p I2V FP8 DiT 为 8.86 GB，Qwen2.5-VL FP8 编码器为 8.71 GB；还需 VAE、Glyph/ByT5 和 SigLIP。Tencent Hunyuan Community License 允许受限使用，但含地区、可接受使用政策与第三方服务披露条款；部署时需保留许可通知并向用户说明实际服务提供者及与 Tencent 无关联。来源：[量化权重清单](https://huggingface.co/lightx2v/Hy1.5-Quantized-Models/tree/main)、[Tencent Hunyuan License](https://github.com/Tencent-Hunyuan/HunyuanVideo-1.5/blob/main/LICENSE)。
- 本机资源核对：当前 LightX2V 与既有模型仍放在 `/public/share/acu34xik95`，其用户模型配额显示无空余；`/work1/share/acu34xik95` 是已存在、可写的私有 NFS 目录，空余容量充足，可用来承载新候选，不清理既有模型。SCNet 账号未发现 Hugging Face token 文件，因此暂时不能假定 SigLIP gated 权重可访问。
- 决定：HunyuanVideo-1.5 是下一条高质量 I2V 候选；先以当前 LightX2V 版本、480p/50 步、单 DCU 做运行预检，不启用官方 8/12 步蒸馏，不加云章正式入口，也不把 720p/超分设为默认。只有 gated 图像编码器可合法下载、单卡样片完整通过运行与动作/主体稳定性检查后，才接媒体桥。若 SigLIP 权限不可用，继续用已部署且可重复运行的 Wan2.2/Cosmos3 实验路线，并明确其质量边界。

## 2026-11-27 高质量候选硬件复核

- LightX2V 上游发布 Wan2.2-I2V-A14B 720p 高低噪声新版，并称其改善纹理细节；BF16 高、低噪声专家各约 57.2 GB，不能直接替换当前 FP8 配置而不验证 offload/量化是否能满足 SCNet 单作业约 59 GB 内存额度。现有 A14B FP8 四步模型已在 Hygon 实测，镜头较稳但局部动作较弱、线稿仍变形。来源：[LightX2V 发布说明](https://github.com/ModelTC/LightX2V)、[高噪声权重大小及哈希](https://huggingface.co/lightx2v/Wan2.2-Distill-Models/blob/main/wan2.2_i2v_A14b_high_noise_lightx2v_4step_720p_260412.safetensors)、[低噪声权重大小及哈希](https://huggingface.co/lightx2v/Wan2.2-Distill-Models/blob/main/wan2.2_i2v_A14b_low_noise_lightx2v_4step_720p_260412.safetensors)。
- Cosmos3 Super-I2V 4-step 的 NVIDIA 官方样例以 32B checkpoint 和 4 GPU 数据并行为前提；当前账户 Slurm GRES 上限为 1 张 DCU，不能据此规划为近期可用模型。来源：[NVIDIA Cosmos3 Super 4-step GitHub 样例](https://github.com/NVIDIA/cosmos-framework/blob/main/.agents/skills/cosmos3-generate-media/references/cosmos-framework.md)。
- MiniMax-H3 的 LightX2V 上游支持首帧图生视频和 4-step LoRA，但当前固定 SCNet checkout 和 Hygon 单卡/内存组合没有通过验证，暂不作为部署决定。来源：[LightX2V MiniMax-H3 指南](https://github.com/ModelTC/LightX2V/blob/main/scripts/minimax_h3/README.md)、[MiniMax H3 本地部署说明](https://huggingface.co/MiniMaxAI/MiniMax-H3)。
- 当前可行升级仍是 HunyuanVideo-1.5 480p FP8 I2V；SCNet 固定 LightX2V checkout 缺少 Hygon I2V 专用配置，官方 8/12 步蒸馏不是现成可运行路径，且 SigLIP 权重需要 HF gated 访问。先解决授权与 Hygon 运行时适配，再做真实同图样片；此前保留 Wan2.2/Cosmos3 实验入口。对需保留原像素的手绘素材，优先使用原图底层加局部动画层。
- 静态图片从其他工作台交接到视频工作台时，`hydrateVideoWorkspaceFromHandoff` 曾默认设置 `cameraMotion: "in"` 和「中景推进」；`buildShotVideoPrompt` 会将其扩写为推近镜头，因此模型可能用全图推近代替主体动作。Wan2.2 的海光配方示例明确将镜头运动写入动作提示词；SVD-XT 路线本身忽略动作提示词。决定：静态图片交接的默认镜头改为固定，用户仍可在镜头设置中显式选择运镜。来源：[HYGON Wan2.2 I2V 配方](https://github.com/HYGON-AI/inference-cookbook-das/blob/main/docs/model-deployment/vllm/wan2.2-i2v.md)、[SCNet 媒体桥 SVD 路线说明](../services/scnet-media-bridge/README.md)。

## 2026-11-27 Wan2.2 用户画质复查与下一候选

- 真实 Hygon bridge 作业 `1255274` 使用同一首帧、固定镜头和明确单主体动作提示词完成 49 帧推理与视频导出，耗时约 5 分 11 秒；输出为 960×928、24 fps、约 2.04 秒。实际首/中/尾帧近似静止，用户反馈“像把图片放大”与当前样片问题一致：Wan2.2 TI2V-5B 本次没有给出足够明显的主体动作。
- 该 bridge 作业最后被旧格式验证器误报失败；旧校验只接受两个横屏尺寸，实际 LightX2V 按接近方形的输入帧输出 960×928。已改为按输入长宽比、目标像素面积与帧率验证，并确认更新后的 worker 已部署到 SCNet（SHA-256 `446ac5024962d46bbd33f75ef2026cbac9e0252cfe4d4dcb51353091b78ac869`）。新校验部署后尚未再跑一次完整 API 作业，故桥接修复仍待复验。
- 2026-11-27 对照选择：Cosmos3 Nano 的同类单动作样片能看见蒸汽上升，动作比本次 Wan2.2 清楚，但手绘细线/纸纹发生重绘；可作为当前更容易看到动作的试验路由，不满足逐像素保真。严格保留原图时应采用静态原图底层加局部透明动画层。
- 更强的候选为 Tencent HunyuanVideo-1.5 480p I2V；官方公开 8/12 步 step-distilled 版本，并称质量接近基模。但固定 SCNet LightX2V checkout 没有这条蒸馏配置，标准 Hygon I2V 仍需实测；官方所需 SigLIP 权重依赖获批的 `FLUX.1-Redux-dev` 访问，而当前 SCNet 上没有 Hugging Face token。不得将其写成已可用或保证优于现有模型。来源：[HunyuanVideo-1.5 I2V 与 step-distill](https://github.com/Tencent-Hunyuan/HunyuanVideo-1.5)、[权重/编码器下载要求](https://github.com/Tencent-Hunyuan/HunyuanVideo-1.5/blob/main/checkpoints-download.md)、[LightX2V Hunyuan 配置](https://github.com/ModelTC/LightX2V/tree/main/scripts/hunyuan_video_15)。
- 2026-11-27 生成的云章安装包含“静态图交接默认固定镜头”修复，但尚未安装或真实窗口验收。若当前运行的仍是旧版本，导入静态图片时可能仍默认“中景推进”；`SVD 快速预览` 也不读取动作提示词。用户应先在新包中选择 `Cosmos3 试验` 或 `SCNet Wan2.2`，避免把 SVD 预览误当成提示词驱动的正式 I2V。
- 2026-11-27 13:18 工程补齐与新包落地：
  - 上述“静态原图底层加局部透明动画层”已产品化接入云章：新增 `apps/studio/src-tauri/src/local_motion.rs`（本机 FFmpeg `-loop 1` 像素锁底图 + 6 种羽化局部运动层）、对话 L1 受控工具 `create_local_motion_project`，以及视频工作室独立「局部动效」工作台（`LocalMotionWorkbench.tsx`，可框选区域、一键套用预设、离线渲染 MP4 并以 `kind: "local_motion"` 持久化重开编辑）；像素级单测验证背景 MAD < 1.5、目标运动区 MAD > 12.0，真实可见 Edge 窗口已使用手绘咖啡杯插画实测渲染并从「作品」重开通过。
  - 对话视频入口 `dialogue_video.rs` 已打通 SCNet Wan2.2 / Cosmos3 / SVD-XT 直连与 `DELETE /api/jobs/{id}` 取消，同时补齐所选视频 `model` ID 透传与运行中切服务防串线绑定。
  - 最新 Windows Release 安装包已于 2026-11-27 13:18 重新打包（`云章工作室_0.1.0_x64_zh-CN.msi` 与 `云章工作室_0.1.0_x64-setup.exe`）。**需要继续如实区分**：像素锁底图「局部动效」已实现严格零漂移可用；远端 SCNet 海光扩散路线（Wan2.2 TI2V-5B / Cosmos3 Nano）受权重与单卡配额限制，仍维持「实验路线」定位，未宣称已达到生产级扩散画质。
