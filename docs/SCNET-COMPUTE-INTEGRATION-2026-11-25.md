# SCNet 算力接入与创作服务规划

更新日期：2026-11-25  
状态（2026-11-27）：124/SCNet 已部署 Handraw 推理、SD1.5 生图、SVD-XT、Wan2.2 和 Cosmos3 Nano 图生视频 API；Cosmos3 新增真实 Slurm→桥接状态→MP4 下载验收。视频工作台已有 SVD-XT、Wan2.2 和 Cosmos3 镜头入口，作品工程自动保存/重开逻辑通过无界面验证；MSI/NSIS 安装包已生成，真实安装与窗口验收尚未完成。Handraw 的 Qwen3-VL-4B epoch 3/4 固定 16 张留出集对照评测完成：exact layout 均为 6/16，类别匹配由 13/16 增至 14/16；epoch 4 不替换当前 adapter。LTX-2.5 单卡 OOM、8 卡受账号额度限制；Qwen3.8-27B 尚未部署或评测。

## 目标与验收

把 SCNet 的 Hygon 加速资源用于模型试训、批量生图、生视频与模型推理，并由 124 服务器承接云章访问入口和轻量调度。验收至少包括：

1. 124 可用专用 SSH 身份提交、查询和取消当前用户的 Slurm 作业。
2. 云章通过现有 Harness 展示远端任务状态和检查点；不另建任务账本。
3. 远端产物经校验后写入现有 Works/CAS 作品存储，并能重新打开和继续编辑。
4. Hygon 上固定版本的模型与工作流通过真实推理验证；生图、生视频分别记录模型、分辨率/时长、耗时、显存峰值和失败恢复结果。
5. 124 不承载生成模型权重或 GPU 推理进程；外部访问只经过已认证入口。

## 已核验的资源与运行条件

### SCNet

- AI 资源页曾显示一个 Notebook：Hygon BW，单卡 64 GB，CPU 为 2×64 核、分配内存约 59 GB、15 CPU；环境标注 DTK 26.04，到期时间为 2026-11-28。用户于 2026-11-25 指示停止 Notebook，以释放并发额度；停止后不再把它算作在线算力。
- HPC 资源页显示 Slurm 分区 `hx1hdnormal`，额度有效期 2026-11-25 至 2026-12-25；分区最多运行 3 天。登录节点 `zz-login02`，分区共 89 个节点，节点资源标记为每节点 8 张 Hygon DCU。
- 账户总览未显示模型部署或容器实例。现已下载有效期至 2026-12-25 的 SCNet SSH 密钥，并安装到 124 的 `/home/ubuntu/.ssh/scnet_slurm`（`0600`）；独立配置 `/home/ubuntu/.ssh/scnet_config` 和主机密钥文件 `/home/ubuntu/.ssh/scnet_known_hosts` 也均为 `0600`。从 124 的 `scnet` 别名登录成功，查询到登录节点 `zz-login01/zz-login02`、分区和空队列。
- HPC 策略拒绝了不申请 DCU 的 CPU 作业，提示该分区每个作业至少申请 1 个 DCU。随后提交 1 张 Hygon DCU、1 CPU、1 GiB 内存、最长 2 分钟的烟测（作业 ID `1210732`），在计算节点 `a14r3n01` 运行 1 秒，`COMPLETED`、退出码 `0:0`，`ReqTRES`/`AllocTRES` 均含 `gres/dcu=1`。脚本只运行了 `hostname`，证明 Slurm 分配成功，不证明设备节点、DTK、PyTorch 或生成工作流已就绪。
- 存储资源页显示 500 GB 免费存储配额：50 GB 私有用户目录、50 GB 公共共享目录、400 GB 工作共享目录；共享目录标为团队成员可见。Notebook 的 `private_data` 挂载到私有用户目录 NFS，且能看到 HPC 作业写入的输出文件。
- 为避免 Notebook 到期造成模型丢失，已把完整 Handraw 试训目录（约 8.5 GB，含 Qwen3-VL-4B 基座、LoRA、数据、评测与推理脚本）复制到私有 NFS：`private_data/yuncai_models/handraw_reverse_prompt_trial`。随后从该 NFS 副本加载模型并在 Notebook Hygon 上成功推理；示例 SC-001 仍误判为 SC-004，模型质量限制未改变。
- 登录节点可见 `compiler/dtk/26.04`、`apps/apptainer/1.3.4` 等模块。单卡计算节点烟测已在 `a14r3n01` 成功加载 DTK 26.04，看到 `/dev/kfd` 和 8 个 `/dev/dri/renderD*` 设备节点，`hy-smi` 识别到 1 张 HCU；节点驱动为 `6.3.31-V1.5.0a`，该镜像页要求至少 `6.3.30-V1.4.1a`。该节点系统 Python 为 3.12.6 且未安装 PyTorch。Notebook 上的 Python 3.11.9、PyTorch `2.9.0`、HIP `6.3.260903` 环境此前能看到 Hygon GPU；Notebook 现已停止，Slurm 作业不依赖其运行时环境。
- 已核对官方 Hygon DTK 26.04 运行时镜像 `harbor.baai.ac.cn/flagos-runtime/flagos-runtime-hygon-dtk26.04:2.3.0`。真实 FlagOS SIF 用户态为 Python 3.10.20、PyTorch `2.10.0`、HIP `6.3.26113`。18 个 OCI layer 曾逐个按 SHA-256 校验并归档为 6,559,646,100 字节：HPC 路径 `/public/home/acu34xik95/yuncai_containers/flagos-runtime-hygon-dtk26.04-2.3.0-oci.tar`；SIF 位于 `/public/home/acu34xik95/containers/flagos-runtime-hygon-dtk26.04-2.3.0-highmem.sif`。计算节点不能解析外部 Harbor DNS，须使用本地归档。
- Slurm 作业 `1211879` 在 `a14r3n01` 成功执行 `/dev/kfd` 打开、Torch/HIP 设备枚举及 1024×1024 矩阵乘法（`GPU_SMOKE=PASS`）。标准 Apptainer 运行时即使暴露设备节点，容器内仍无法打开 `/dev/kfd`；当前验证路径是将 SIF 解包为本节点临时 sandbox，再用镜像内动态链接器和 Python 用户态、宿主可见的 Hygon 设备及 DTK 库直接运行。该方案不是已验证的标准隔离容器部署。
- 模型、LoRA、数据、评测和原始推理脚本备份位于私有 NFS：`/public/home/acu34xik95/yuncai_models/handraw_reverse_prompt_trial`。兼容运行时依赖 wheelhouse 位于 `/public/home/acu34xik95/yuncai_handraw_runtime_20261125/wheels/`，已解包到隔离 Python 3.10 路径。作业 `1212048` 首次完整推理因 `torch.prod(grid_thw)` 的 Hygon GPU reduction JIT 报 LLVM AST/zstd 错误；随后生成兼容脚本 `/public/home/acu34xik95/yuncai_handraw_runtime_20261125/run_inference_hygon.py`，只将 `image_grid_thw` 留在 CPU。作业 `1212112` 已 `COMPLETED 0:0`：加载 Qwen3-VL-4B 和 LoRA，并从 `SC-001.webp` 生成“SC-008 · 上标题下主体信息卡”提示词；模型生成阶段 15.32 秒，GPU 峰值分配 8.5 GiB，Slurm 作业总耗时 64 秒、MaxRSS 4,386,244 KiB。原始训练数据、权重和推理脚本均未改动。该单样本输出证明工作流可执行，不证明预测准确；既有留出集编号命中率为 37.5%。
- 因此当前可用形态是已停止的 Notebook + 需按 Slurm 提交的 HPC 配额，不是两台可长期在线的专属推理服务器。

### 124

- 124 是轻量网站/控制节点。最近检查约有 787 MiB 可用内存、8.0 GiB 可用磁盘；现有 `yuncai-site` 进程由其他会话维护，应保持不动。
- 124 已通过独立的 `scnet` SSH 配置连入 SCNet 登录节点；密钥与配置在 `/home/ubuntu/.ssh/` 中，权限为 `0600`，Host key 固定在专用 known_hosts 文件中。现有全局 SSH 配置未改动。
- 124 适合 SSH/Slurm 提交、状态轮询、轻量 API 与产物中转，不适合加载数十 GB 模型、ComfyUI GPU 推理或视频模型常驻服务。

## 外部调研证据摘要

实际检索词包括：`vLLM official GPU support Hygon support ROCm 6.3 supported hardware`、`FlagOS vllm-plugin-FL Hygon Qwen3-4B repository compatibility issue`、`ComfyUI official API server /prompt /history endpoints`、`Hugging Face open video generation models memory requirements HunyuanVideo LTX Video`。

| 问题 | 结论 | 依据与适用边界 |
| --- | --- | --- |
| 应该怎么做 | 把创作流程做成可编辑、可恢复的异步工作流：选择模型/工作流，提交任务，展示进度与检查点，质检产物后由用户确认进入作品。 | ComfyUI 的 API 提供工作流提交、历史查询和产物读取的基础接口；云章仍需负责任务生命周期、质量检查和作品落盘。参见 [ComfyUI OpenAPI](https://github.com/Comfy-Org/ComfyUI/blob/master/openapi.yaml)。 |
| 如何做 | 第一阶段采用 Slurm 批处理：HPC 作业启动固定版本的生成/推理容器或环境，向 124 返回状态与产物清单；Notebook 用于兼容性验证和小规模试训。 | 上游 vLLM 的公开 GPU 支持页列出 ROCm 路径，但没有把 Hygon 列入其测试硬件；FlagOS 发布了与 Hygon DTK 26.04 对应的 Python 3.10 运行时镜像，Torch wheel 必须与 DTK/torch 小版本匹配。当前 2.3.0 Release Info 的包清单与更新记录对 Torch 次版本不一致，因此以容器实测为准。见 [vLLM GPU support](https://docs.vllm.ai/en/latest/getting_started/installation/gpu/index.html)、[FlagOS Hygon runtime](https://flagos-ai.github.io/release-info/runtime/hygon-dtk26.04/)、[FlagOS DCU installation guide](https://github.com/flagos-ai/Torch-FL/blob/main/docs/vendors/dcu/installation.md)、[Hygon PyTorch/DTK compatibility](https://github.com/HYGON-AI/pytorch-das)。 |
| 如何做好 | 固定模型、驱动、容器与工作流版本；保存 seed、提示词、参数和输入引用；按阶段检查输出；失败可重试且不重复记账；在入库前验证文件完整性、媒体可解码、尺寸/时长和任务归属。 | 视频模型显存数字随架构、精度、分辨率和帧数变化。公开基准的 HunyuanVideo、CogVideoX 与 LTX-Video 数据来自 A100 80GB，不能直接推定 Hygon 表现或显存需求。参见 [Hugging Face 视频模型基准](https://huggingface.co/blog/video_gen)。 |

视频第一阶段从较小工作流试起，优先验证 LTX-Video 类短片任务；是否可用由 Hygon 实测决定，不预先承诺生产质量或速度。ComfyUI 仓库采用 GPL-3.0；若要把其代码打包或分发，需先单独评估许可证义务。只通过其 HTTP API 调用时，也要核对实际部署和分发方式。

## GitHub 与本地实现盘点

### 已查看的开源实现

- ComfyUI OpenAPI：可作为异步图像/视频工作流执行接口参考；其 API 不替代云章的作品、任务、检查点和审批机制。
- FlagOS `vllm-plugin-FL` README 与 Issues：Hygon 是其目标支持设备之一，但版本组合和启动缺陷仍需实机验证。当前没有依据把上游原生 vLLM 直接部署为可用 Hygon 推理服务。
- GitHub 搜索与检查项：`Hygon vLLM DTK compatibility`、`ComfyUI server API prompt history`、`Slurm sbatch sacct job array`。第一阶段不新增 Python 服务框架依赖；先通过 SSH/Slurm CLI 证明端到端路径。

### 云章可复用能力与缺口

- `apps/studio/src/runtime/contracts/creative-runtime.ts` 与作品模型 `apps/studio/src/core/works/project-work.model.ts` 是运行时与作品入口；产物应归入现有 Works/CAS。
- `apps/studio/src-tauri/src/comfy.rs` 已有本机 ComfyUI 状态、ControlNet 与 SAM2 工作流适配，默认地址为 `127.0.0.1:8188`，可由 `PC_COMFY_URL` 覆盖；它不是通用远端 Slurm 执行器。
- `models.rs` 已有 OpenAI-compatible 模型提供方管理，API key 存操作系统凭据库；这适合文本/推理供应商配置，但不能代表 Hygon 上的 vLLM 适配已存在。
- `muse_video.rs` 有远端 `/videos` 视频 API 调用路径；该路径不能提交 SCNet Slurm 作业，也不应另起并行视频账本。
- `http_bridge.rs` 仅监听 loopback。不能为了远程 GPU 访问直接将其绑定到公网。
- 尚未发现 SCNet/Slurm/Hygon worker 适配器。远程 job ID、检查点、取消、重试、产物回传和 Harness 任务恢复均是新增缺口。

## 决策与部署分期

采用“124 控制面 + SCNet Slurm 计算面”的架构。首期不部署公网常驻的 ComfyUI/vLLM，也不在 124 加载生成模型。远端任务记录继续进入 Harness；SCNet 只承担执行，Works/CAS 仍是作品事实源。

### P0：认证接入与最小 Slurm 验证

- 将 SCNet SSH 身份安装到 124 的专用 `~/.ssh/` 文件，权限限为 `0600`；配置独立 `Host` 别名、固定主机指纹、连接超时与禁用 agent forwarding。
- 通过登录节点只做 `sbatch`/`squeue`/`sacct` 等 Slurm 操作；不要在登录节点运行模型推理。
- 提交一个不申请 GPU 的短作业，验证 stdout/stderr、退出码和清理；再提交一个短时单卡设备探测作业，检查实际 Hygon、DTK/驱动、可用内存和容器能力。
- 凭据安装属于远程访问权限变更；需用户对“从 SCNet 下载私钥并安装到 124”的具体操作确认后才执行。私钥不进入仓库、日志或聊天。

实施记录：用户已明确授权凭据接入。凭据已安装；主机密钥以首连 TOFU 方式记录到独立 known_hosts，后续连接使用 `StrictHostKeyChecking yes`。分区 QOS 不允许 CPU-only 作业，作业需至少申请 1 张 DCU。作业 `1210732` 验证了资源分配；`1210857` 验证 DTK 26.04 与设备可见；`1210903` 因计算节点 DNS 无法解析外部 Harbor 失败。作业 `1211128` 已从本地 OCI 归档完成 SIF 构建。标准 Apptainer 容器内无法打开 KFD；作业 `1211879` 用 SIF 用户态直接调用宿主设备，完成 Torch 2.10.0/HIP 6.3.26113 矩阵烟测。用户于 2026-11-25 指示停止 Notebook。作业 `1212048` 首次完整推理发现 GPU 网格元数据 reduction 的 LLVM AST/zstd 编译失败；`1212112` 将 `image_grid_thw` 保留在 CPU 后成功完成 Qwen3-VL-4B + LoRA 推理，产生 `SC-008 · 上标题下主体信息卡` 提示词，耗时 15.32 秒、GPU 峰值分配 8.5 GiB，退出码 `0:0`。

### P1：124 控制面与 SCNet worker

- 在 124 部署独立、低内存的媒体桥 worker；仅监听 `127.0.0.1`，由本机 SSH 隧道访问，不改 Nginx、不公开新端口。
- worker 只调用固定的 `sbatch` / `squeue` / `sacct` / `scancel` 和受控文件传输；用户提示词作为 JSON manifest 传递，不拼接进 shell 命令。
- 模型与作业产物放 SCNet 私有 NFS；124 只存作业元数据与短暂回传文件，不加载模型、不运行推理。按一张 DCU 提交，让 Slurm 在可用 Hygon 节点间调度。
- worker 适配现有 `BridgeProvider` 的图像任务契约；任务状态继续关联云章现有 `DialogueRunRecord.external_job_id`、检查点和 Works/CAS，不造第二套应用任务账本。
- 用隔离数据和确定性 fake Slurm 做无界面 API 测试；真实 GPU 任务只用于已授权的 P0/P2 媒体烟测。

### P2：模型与媒体能力验证

- 推理：固定一个小模型（优先验证 Qwen3-4B 与 FlagOS 声明的版本组合），记录镜像/驱动/DTK/插件版本，执行加载、短提示词、并发 1、超时与退出回收检查。
- 生图：固定 ComfyUI 工作流、模型哈希、seed 和提示词，验证文本生图、图生图、尺寸、输出校验和失败重试。
- 生视频：先做短时低分辨率样例，记录实际帧数、时长、峰值显存、耗时、输出解码与清理；再决定扩展分辨率或时长。
- Notebook 到期前导出环境锁定信息与小样例结果；当前模型权重、训练数据和评测已备份到私有 NFS；Notebook 不作为生产常驻节点。

### P3：云章入口与集中验收

- 将能力挂到已有 Harness/创作工作室入口；任务须能恢复、审批、重新打开作品并继续编辑。
- 运行构建、静态检查、单元测试和隔离数据无界面 API 测试；汇总按模块记录“代码已实现 / 无界面验证通过 / 真实窗口已验”，并注明真实模型、媒体服务和安装版范围。
- 真实窗口验收仅在用户明确授权控制电脑后进行。首期不把 HPC 临时分区包装为 7×24 推理服务；如果需要交互式常驻推理，再评估可长期运行的 SCNet 服务/容器资源或专用在线推理资源。

## 接入实现决定

- 124 当前可用内存约 556 MiB、根盘剩余约 4.1 GiB（模型仍在中转）；因此它只承担轻量控制面，权重和生成过程留在 SCNet。
- 复用 `crates/yz-kernel/src/provider.rs` 的 BridgeProvider 请求、异步任务轮询与文件下载契约；`apps/studio/src-tauri/src/dialogue_agent.rs` 已有外部 job ID、检查点、恢复/取消和产物对账。应用侧不再造一份任务账本。
- BridgeProvider 会拒绝把令牌发往非回环 HTTP，因此本地客户端通过 SSH 本地转发连接 124 的 loopback 服务；没有 TLS 子域名和 Nginx 改动需求。
- 媒体顺序为：先验证 SD1.5 文生图；再验证 SVD-XT 图生视频（实验性）；Handraw Qwen3-VL + LoRA 推理已有单卡成功记录。三条真实模型路径都通过后再接入云章 UI。

## 当前交付状态

### 2026-11-25 续作记录

- Handraw worker 与 runner 已上传至私有 NFS 的 `worker/` 目录，权限为 `0700`。真实 Slurm 作业 `1213346` 使用已许可样本 `SC-001.webp`，完成 Qwen3-VL-4B + LoRA 推理；作业总耗时 95 秒、MaxRSS 5,046,544 KiB、模型推理 40.07 秒、峰值 GPU 分配 8.5 GiB。`result.json` 为 348 字节，并经 worker 的状态与下载函数校验。该样本仍预测为 `SC-008`，不代表准确率改善。
- 固定 SVD-XT revision `9e43909513c6714f1bc78bcb44d96e733cd242aa` 的本地目录缺少 `vae/config.json`；已从同一 revision 补下 607 字节配置，JSON 类为 `AutoencoderKLTemporalDecoder`，Git blob OID 与 Hugging Face API 返回的 `7c27c35b4e6ab0e705d46306f60d36839b680c03` 一致。见 [固定版本 VAE 配置](https://huggingface.co/stabilityai/stable-video-diffusion-img2vid-xt/blob/9e43909513c6714f1bc78bcb44d96e733cd242aa/vae/config.json)。
- 桥接服务在提交前会刷新旧 Slurm 作业状态，释放已完成但未被客户端轮询的本地并发位；SSH 调用设置 30 秒保活。最新本地 API/worker 检查为 14 项通过。
- SD1.5 tar 在私有 NFS 完整性校验通过：SHA-256 `7733c76dada65c0f8ee520678d757dabd45d36da52f0f62c24aad1ec4726f86e`；权重已解包到 `yuncai_media_models_20261125/sd15/`。Slurm 作业 `1218568` 使用 512×512、8 步、seed `20261126` 完成生图：推理 23.6 秒、峰值 GPU 分配 3.15 GiB、总耗时 1 分 32 秒、MaxRSS 4,511,720 KiB，输出 PNG 423,189 字节且尺寸有效。媒体桥图像 API 作业 `1218638` 返回 `done`，经文件下载路由取回 512×512 PNG（460,497 字节），SHA-256 `1f0d63faef19f8b5947b58ec0d799a8130999bd3ecdd24f102e8a07156d8f049`。
- `common-runtime.sh` 使用官方 Hygon DTK26.04 / Torch 2.10 对应 Triton 3.6.0 DAS wheel（NFS 隔离路径），并在生图/视频任务 shim 中把不完整依赖的可选 flash-attn 版本标记为不可用，使用 Diffusers 默认 native SDPA。失败作业 `1218484` 记录了镜像 flash-attn 导入缺少 pytest；后续作业 `1218568` 已通过并验证了实际生成。
- 媒体桥已部署为 `yuncai-scnet-media-bridge.service` 并设为开机启动，仅绑定 `127.0.0.1:18792`，Token 与 env 均为 `0600`。健康检查返回 200；当前开放 `handraw_inference,sd15_image,svd_xt_video`。Handraw API 作业 `1213581` 的推理 64.49 秒、峰值 GPU 分配 8.5 GiB、Slurm MaxRSS 4,630,920 KiB。SVD-XT 三个权重均已传入私有 NFS 并通过 SHA-256 校验：UNet `9FBC02E90F37D422F5E3A4AEAEE95F6629DC8C45CA211B951626E930DAF2BDDF`，VAE `AF602CD0EB4AD6086EC94FBF1438DFB1BE5EC9AC03FD0215640854E90D6463A3`，image encoder `AE616C24393DD1854372B0639E5541666F7521CBE219669255E865CB7F89466A`。SVD-XT Slurm 作业 `1223388` 生成 14 帧、1024×576、7 fps 视频，推理及导出 52.4 秒、峰值 GPU 分配 8.88 GiB、总耗时 3 分 11 秒、MaxRSS 5,162,664 KiB；媒体桥 API 作业返回 `done`，下载路由返回 `video/mp4`（303,262 字节，SHA-256 `80101f113e10ddbeb16b6a861a9b5c3d4dc67688f5fd1286a915634b992a71ed`）。运行时不支持 SVD 专用 temporal decoder 的 VAE slicing，worker 已改用官方支持的 `decode_chunk_size=4`。
- 2026-11-26 云章接入：新增 `scnet_video.rs` 适配同一媒体桥配置，处理 `POST /v1/videos/generations` 的 HTTP 504 异步回执、SCNet 持久 job 状态、输出下载与 MP4 `ftyp` 容器头检查。视频工作台待恢复镜头绑定增加 provider 标记（旧记录默认 Muse）；SCNet 结果匹配原镜头后自动写回既有视频工程存储，Works 通过 `video-project` 入口重新打开并继续剪辑。视频文件沿用既有 `dataDir/videos/`，没有进入图像设计 CAS，也没有另建用户可见任务面板。
- 2026-11-26 入口补齐：新版 Works 只展示已保存作品，没有新建视频项目入口；新增 header 与空状态 CTA“新建视频工程”，复用既有 `openWorkspace("video")` 和视频工作室。前端构建、lint 与 270 项单测通过；实际窗口、桥令牌连通和用户工作流仍待验。
- 2026-11-26 旧底座试训：Slurm 作业 `1224923` 对 Qwen3-VL-4B 的 epoch 3 LoRA 做了 epoch 4 低学习率续训，完成 154 步并写入独立候选目录；作业在留出评测 5/16 样本时取消，候选未验证且未替换原模型。另查到 Qwen3.8-27B 及 Hygon BW1000/BW1100 推理配方；卡型尚未识别，未开始新底座部署。
- 2026-11-27 训练候选核对：私有 NFS 的 `handraw_epoch4_lr1e5` 目录内存在 38 MiB Qwen3-VL-4B epoch 4 LoRA；`training_progress.jsonl` 记录 154/154 步完成，但没有该候选的完整评测文件。现有 `validation_all16.json` 为 16 张分层留出样本，基线 epoch 3 命中 6/16（37.5%）、大类命中 13/16（81.25%）。此前状态摘要将 job `1224923` 的基座误写为 Qwen3-VL-2B；Slurm job 名 `yz-handraw-lora-e4`、训练日志和基座目录 README 一致指向 Qwen3-VL-4B，以当前私有 NFS 与 Slurm 记录为准。
- 2026-11-27 追加只读评测：新增 `evaluate_handraw_lora_hygon.py` 与 `handraw-candidate-eval.sbatch`，Slurm 作业 `1249266` 在同一 Hygon 单卡顺序加载 epoch 3/4 adapter，完整评测相同 16 张 holdout，结果写入私有 NFS `worker/experiments/handraw_epoch4_lr1e5/comparison_all16.json`。Epoch 3 exact layout 6/16（37.5%）、category 13/16（81.25%）；epoch 4 exact layout 6/16（37.5%）、category 14/16（87.5%），无 exact-layout 提升，暂不替换当前 adapter。两次推理峰值 GPU 分配均为 8.58 GiB，作业 5:31、MaxRSS 5,084,732 KiB。
- 2026-11-27 画质/额度验证：Cosmos3 bridge route 真实 Slurm 作业 `1248841` 通过，121 帧、832×480、24 fps、5:10、MaxRSS 6,430,076 KiB。最新 Wan2.2 job 由 SCNet Hygon 完成。LTX-2.5 低内存作业 `1248440` 在 54,806.50 MiB MaxRSS 时被 OOM；账号拒绝 8 DCU 请求，当前不具备运行 LTX-2.5 生产路径的配额。
- 2026-11-27 视频静态图交接修复与安装包：`hydrateVideoWorkspaceFromHandoff` 将默认运镜从 `in` 改为 `none`，默认镜头类型从「中景推进」改为「中景固定」，避免 Wan2.2 从导入静态图时被提示整幅推近。前端构建通过；Tauri release build 成功并生成 MSI（53,436,416 字节）与 NSIS（47,075,122 字节）。安装包未安装，真实窗口验收仍待用户操作。
- 适配无界面验证：Rust 假桥按确定性 HTTP 顺序返回 HTTP 504 job receipt、`done` 状态与 MP4 数据，验证提交、状态轮询、文件下载和本地落盘；视频导演单测覆盖既有镜头冲突处理。云章真实窗口和真实 Slurm 生成由集中验收继续验证。

| 模块 | 代码已实现 | 无界面验证 | 真实窗口已验 | 备注 |
| --- | --- | --- | --- | --- |
| 资源盘点与网络可达性 | 已完成（只读盘点） | 已完成 | 已完成（SCNet 控制台与资源页） | 账户页面未见模型部署或容器实例 |
| 124 远端 Slurm 接入 | 访问凭据与独立 SSH 配置已完成 | SSH 登录、sinfo/squeue/sacct、DTK/Hygon 设备探测、Torch/HIP 单卡矩阵烟测和 Handraw 完整推理通过 | SCNet 控制台已验；远程调用经终端验 | 作业 `1210732`、`1210857`、`1211128`、`1211879`、`1212112`、`1213346`、`1213581` 完成；`1212048` 记录了 GPU reduction 编译限制；标准 Apptainer KFD 访问受限 |
| Harness/Slurm 媒体适配 | 媒体桥已部署；Handraw、SD1.5、SVD-XT、Wan2.2、Cosmos3 API 已开放；云章视频路由已实现 | fake-Slurm、Handraw/SD1.5/SVD-XT/Wan2.2/Cosmos3 真实模型链路及 Rust 假桥通过 | 待用户完成窗口验收 | 124 本机隧道健康检查 200；桥接只维护远端 Slurm 传输元数据，应用任务账本仍待全面核对 |
| Hygon 推理、生图、生视频 | Handraw、SD1.5、SVD-XT、Wan2.2、Cosmos3 worker 已实现并启用 | Qwen3-VL + LoRA 推理、SD1.5 生图、SVD-XT 14 帧、Wan2.2、Cosmos3 单卡任务及 Handraw epoch3/4 16 项对照通过 Slurm/桥接验证 | 真实模型用户流程未验；Notebook 已停止 | Wan2.2 和 Cosmos3 画质有限；LTX-2.5 受 OOM/配额限制；Handraw epoch4 exact-layout 未提升 |
| Works 视频工程回传与重新编辑 | I2V 自动保存到现有视频工程；Works 页“新建视频工程”入口已实现 | 构建、lint、270 项单测及确定性假桥验证通过 | 待用户完成窗口验收 | 视频沿用 `videos/` 文件库及 `video_projects.json`，不写图像设计 CAS；还需确认 SCNet 按钮、MP4 回填、Works 重开和继续编辑 |

## 已知试训证据与限制

先前 Notebook 上做过 Handraw 版式反推提示词小样：170 张带署名许可的图像/提示词样本，154/16 训练与留出切分，3 个 epoch，loss 约 0.225，峰值约 47.91 GB、约 310 秒；留出集版式 ID 命中 6/16（37.5%），类别前缀命中 13/16（81.25%）。这能证明训练脚本曾在 Notebook 上跑通，不足以证明模型质量、泛化能力或 ComfyUI/vLLM/视频推理栈可用。Notebook 到期日为 2026-11-28，当前已停止；模型、训练数据和评测已备份到私有 NFS。后续仍需重新验证数据许可及训练/发布范围。

## 暂不执行的事项

- 不变更 `/var/www/yuncai-site`、Nginx 或现有 `yuncai-site` 进程。
- 不把 SCNet SSH 私钥放进仓库、服务配置或应用日志。
- 不把 ComfyUI、推理服务或 HTTP bridge 暴露到公网。
- 不把未验证的 Hygon/vLLM 兼容性、A100 视频显存数字或一次小样训练结果表述为生产能力。
