//! 云章 · 工作室的 Tauri 外壳。
//!
//! 这一层只做三件事：
//! 1. 把现有 `yz-kernel`（生成队列 / 服务商 / SQLite 历史）包成命令；
//! 2. 用一条通道把任务交给后台线程，再用另一条通道把结果收回来；
//! 3. 让 WebView 能直接读本地图片（asset 协议）。
//!
//! 业务逻辑一行都不在这里重写 —— 全在 kernel 里，和旧的原生壳共用同一份实现。

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, mpsc};

mod autocut;
pub mod browser_engine;
mod nle;
mod bridge_video;
mod chat;
mod close_guard;
mod comfy;
pub mod creator_assets;
pub mod desktop_agent;
mod design_db;
pub mod dialogue_agent;
pub mod dialogue_media;
pub mod dialogue_novel;
pub mod dialogue_video;
mod drawing_anim;
pub mod dsh_bridge;
mod engine;
mod executor_lease;
mod exports;
mod file_grants;
use file_grants::*;
mod harness;
pub mod hot_topics;
pub mod http_bridge;
mod image_tools;
mod jev;
mod job_store;
mod lapian_analyze;
mod local_motion;
mod local_prompts;
mod image_inspirations;
pub mod local_update;
mod models;
mod muse_video;
mod novel_db;
mod provider;
mod provider_mode;
mod resources;
mod scnet_video;
pub mod saios_store;
mod store_lock;
pub mod story_video_service;
mod video_checkup;
mod video_tools;
mod voice;

use serde::Serialize;
// `try_state` 来自 Manager trait；不导入就只剩 AppHandle 的固有方法。
use tauri::Manager;
// `emit_to` 来自 Emitter trait（关窗保护转发事件需要）。
use tauri::Emitter;
use yz_kernel::{
    AspectRatio, HistoryDb, HistoryEntry, ImageJobRequest, ImageOperation, ImageProvider,
    PromptClient, PromptConfig, PromptEntry, PromptQuery, UserData,
};

/// 前端看到的一条任务，也是持久账本（job_store）里的记录形状。
///
/// 后五个字段是「按 job ID 对账」需要的下单参数与时间：重启后前端拿旧 ID
/// 来查询时，能核对这一单当初到底提交了什么（防重复下单、诚实展示）。
#[derive(Clone, Debug, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JobView {
    pub id: String,
    pub prompt: String,
    pub status: String,
    pub message: Option<String>,
    pub result_path: Option<String>,
    /// 创建时间（本地时间，秒精度）。
    pub created_at: String,
    /// 画面比例："1:1" / "16:9" / "3:2" / "3:4" / "2:3"。
    pub ratio: String,
    /// 长边像素。
    pub long_edge: u32,
    /// 本次下单请求的张数（整批）；批内每个任务记录同一个值。
    pub count: u8,
    /// 源图引用（图生图的参考图路径；文生图为 None）。
    pub source_image: Option<String>,
}

/// 前端看到的一条历史。
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryView {
    pub id: String,
    pub operation: String,
    pub prompt: String,
    pub asset_path: String,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub created_at: String,
}

struct JobMsg {
    id: String,
    request: ImageJobRequest,
}

struct JobDone {
    id: String,
    path: Option<PathBuf>,
    error: Option<String>,
    cancelled: bool,
}

/// 工作线程 → UI 的事件：开始执行 / 结束。
enum WorkerEvent {
    Started(String),
    Done(JobDone),
}

pub struct AppState {
    data: UserData,
    history: Mutex<HistoryDb>,
    jobs: Mutex<Vec<JobView>>,
    /// 持久任务账本：跨重启按 job ID 对账。锁顺序约定：先 jobs 后 job_store。
    job_store: Mutex<job_store::JobStore>,
    /// 有界队列：满了就让提交方拿到明确错误，而不是无限堆积（P2-8）。
    submit_tx: mpsc::SyncSender<JobMsg>,
    events_rx: Mutex<mpsc::Receiver<WorkerEvent>>,
    /// 已请求取消、但还在队列里的任务 id（worker 取到后直接跳过）
    cancelled: Arc<Mutex<HashSet<String>>>,
    /// 历史库降级说明（打不开磁盘库时非空）。界面要能看见，不能静默丢历史（P2-6）。
    history_warning: Option<String>,
    /// 本进程持有的数据根执行权；拿不到时为 None（仍可只读浏览）。
    /// 退出（RunEvent::Exit / 自动更新退出）时必须主动 release，因为 Tauri 退出不会触发 managed state Drop。
    executor_lease: Mutex<Option<executor_lease::ExecutorLease>>,
    /// 另一个执行者占用同一数据根时的可读说明；有值时不得启动 Worker。
    executor_conflict: Option<String>,
}

impl AppState {
    /// 数据目录（模型服务配置等从这里取）。
    pub(crate) fn user_data(&self) -> &UserData { &self.data }
    pub(crate) fn data_root(&self) -> &std::path::Path {
        self.data.root()
    }

    /// 另一个云章执行者占用同一数据根时的说明；None 表示本进程持有执行权。
    pub(crate) fn executor_conflict(&self) -> Option<&str> {
        self.executor_conflict.as_deref()
    }

    /// 主动释放数据根执行者锁（关闭窗口或一键更新退出前调用，避免残留 `.executor.lock`）。
    pub(crate) fn release_executor_lease(&self) {
        if let Ok(mut guard) = self.executor_lease.lock() {
            guard.take();
        }
    }

    #[cfg(test)]
    pub(crate) fn new_for_test(
        root: PathBuf,
        queue_cap: usize,
    ) -> (Self, mpsc::Receiver<JobMsg>, mpsc::Sender<WorkerEvent>) {
        let data = UserData::at(root);
        let _ = data.ensure_assets_dir();
        let history = HistoryDb::open_in_memory().unwrap();
        let job_store = job_store::JobStore::open(data.root().join("jobs-ledger.json"));
        let (submit_tx, submit_rx) = mpsc::sync_channel::<JobMsg>(queue_cap);
        let (events_tx, events_rx) = mpsc::channel::<WorkerEvent>();
        let cancelled = Arc::new(Mutex::new(HashSet::new()));
        (
            Self {
                data,
                history: Mutex::new(history),
                jobs: Mutex::new(Vec::new()),
                job_store: Mutex::new(job_store),
                submit_tx,
                events_rx: Mutex::new(events_rx),
                cancelled,
                history_warning: None,
                executor_lease: Mutex::new(None),
                executor_conflict: None,
            },
            submit_rx,
            events_tx,
        )
    }

    fn new() -> Self {
        let data = UserData::new();
        let _ = data.ensure_assets_dir();
        // 历史库打不开（损坏 / 只读 / 磁盘满）时**不许 panic 把整个应用带走**：
        // 降级成内存库继续跑，并在 stderr 留清楚的原因；页面上的可见提示见 R24 后续项。
        let mut history_warning: Option<String> = None;
        let history = match HistoryDb::open(data.history_db_path()) {
            Ok(db) => db,
            Err(error) => {
                let note = format!("历史库打不开，本次运行的历史只存内存（退出就没了）：{error}");
                eprintln!("{note}");
                history_warning = Some(note);
                HistoryDb::open_in_memory().unwrap_or_else(|fatal| {
                    // 连内存库都开不了说明运行时本身有问题；这时再放弃治疗。
                    panic!("内存历史库也建不起来：{fatal}")
                })
            }
        };
        // 任务账本与历史库并列放在数据目录；打不开时降级为纯内存并如实标记。
        let job_store = job_store::JobStore::open(data.root().join("jobs-ledger.json"));

        // 容量 32：单次最多 4 张 × 连续几次提交足够用；超出就明确拒绝而不是排队到天荒地老。
        let (submit_tx, submit_rx) = mpsc::sync_channel::<JobMsg>(32);
        let (events_tx, events_rx) = mpsc::channel::<WorkerEvent>();
        let cancelled = Arc::new(Mutex::new(HashSet::new()));

        // 单执行者：在读取/改写账本、重启对账或启动 Worker 之前先拿数据根租约。
        // 拿不到就明确降级为只读，绝不能两个进程同时写任务账本。
        let (executor_lease, executor_conflict) =
            match executor_lease::ExecutorLease::acquire(data.root()) {
                Ok(lease) => (Some(lease), None),
                Err(conflict) => {
                    eprintln!("[executor] {conflict}");
                    (None, Some(conflict))
                }
            };
        if executor_conflict.is_none() {
            spawn_worker(submit_rx, events_tx, data.clone(), Arc::clone(&cancelled));
        } else {
            // 不启动 Worker：丢弃队列两端，后续提交会得到「执行者未启动」的明确错误。
            drop(submit_rx);
            drop(events_tx);
        }

        Self {
            data,
            history: Mutex::new(history),
            jobs: Mutex::new(Vec::new()),
            job_store: Mutex::new(job_store),
            submit_tx,
            events_rx: Mutex::new(events_rx),
            cancelled,
            history_warning,
            executor_lease: Mutex::new(executor_lease),
            executor_conflict,
        }
    }
}

/// 后台执行线程：一次只跑一个任务（和旧壳的 MAX_CONCURRENT_JOBS=1 一致）。
fn spawn_worker(
    rx: mpsc::Receiver<JobMsg>,
    events: mpsc::Sender<WorkerEvent>,
    data: UserData,
    cancelled: Arc<Mutex<HashSet<String>>>,
) {
    let _ = std::thread::Builder::new()
        .name("yuncai-job-worker".into())
        .stack_size(8 * 1024 * 1024)
        .spawn(move || {
        // rusqlite 的连接不能跨线程，这里自己开一个指向同一文件的连接。
        let (mut db, db_open_err) = match HistoryDb::open(data.history_db_path()) {
            Ok(db) => (Some(db), None),
            Err(error) => {
                eprintln!("[history] worker 打开历史库失败：{error}");
                (None, Some(format!("历史库连接失败：{error}")))
            }
        };

        while let Ok(job) = rx.recv() {
            // 排队期间被取消的，直接跳过（不发请求、不落盘）
            if cancelled
                .lock()
                .map(|set| set.contains(&job.id))
                .unwrap_or(false)
            {
                let _ = events.send(WorkerEvent::Done(JobDone {
                    id: job.id,
                    path: None,
                    error: None,
                    cancelled: true,
                }));
                continue;
            }
            let _ = events.send(WorkerEvent::Started(job.id.clone()));

            // **每个任务都重新解析一次 provider**：用户在设置里改完令牌/地址，
            // 不用重启应用，下一个任务就按新配置走（早先只在启动时解析一次，是 bug）。
            // 优先级：火山方舟（已配置）> 本地媒体桥（已配置）> 演示。
            let provider: Box<dyn ImageProvider> = active_image_provider_for(
                &data.root(),
                job.request.preferred_provider_id.as_deref(),
            );

            let outcome = match job.request.operation {
                ImageOperation::Generate => provider.generate(&job.request),
                ImageOperation::Edit => provider.edit(&job.request),
            };

            let message = match outcome {
                Ok(bytes) => match save_asset(&data, &bytes, &job.request) {
                    Ok((path, width, height)) => {
                        // 历史插入失败不判负这一单：图已经真实落盘了。
                        // 但也不能吞掉 —— 消息挂到 JobDone 上，UI 会显示「完成（历史未入库）」，
                        // 用户知道这张图去不了历史列表，而不是事后发现记录无声消失。
                        let mut history_note: Option<String> = None;
                        if let Some(db) = db.as_mut() {
                            let entry = HistoryEntry {
                                id: uuid::Uuid::new_v4().to_string(),
                                operation: job.request.operation,
                                prompt: job.request.prompt.clone(),
                                asset_path: path.clone(),
                                width,
                                height,
                                created_at: chrono::Local::now()
                                    .format("%Y-%m-%d %H:%M")
                                    .to_string(),
                            };
                            if let Err(error) = db.insert(&entry) {
                                eprintln!("[history] 插入失败：{error}");
                                history_note = Some(format!("历史写入失败：{error}"));
                            }
                        } else if let Some(ref open_err) = db_open_err {
                            history_note = Some(open_err.clone());
                        }
                        JobDone {
                            id: job.id,
                            path: Some(path),
                            error: history_note,
                            cancelled: false,
                        }
                    }
                    Err(error) => JobDone {
                        id: job.id,
                        path: None,
                        error: Some(error),
                        cancelled: false,
                    },
                },
                Err(error) => JobDone {
                    id: job.id,
                    path: None,
                    error: Some(error),
                    cancelled: false,
                },
            };

            if events.send(WorkerEvent::Done(message)).is_err() {
                break;
            }
        }
    });
}

fn save_asset(
    data: &UserData,
    bytes: &[u8],
    request: &ImageJobRequest,
) -> Result<(PathBuf, Option<u32>, Option<u32>), String> {
    if data.ensure_assets_dir().is_err() {
        return Err("无法创建资产目录".to_owned());
    }
    let ext = yz_kernel::detect_image_ext(bytes).unwrap_or("png");
    let path = data.allocate_asset_path(request.operation, ext);
    std::fs::write(&path, bytes).map_err(|error| format!("写入图片失败：{error}"))?;
    let dims = yz_kernel::image_dimensions(&path);
    Ok((path, dims.map(|d| d.0), dims.map(|d| d.1)))
}

// ── 命令 ─────────────────────────────────────────────────────────────

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AppInfo {
    version: String,
    data_dir: String,
    provider: String,
    provider_connected: bool,
    /// 历史库降级说明；正常时为 null。界面据此显示提示（P2-6）。
    history_warning: Option<String>,
}

/// 当前出图模式（auto = 按配置，可能付费；mock = 强制演练，只走本地假实现）。
///
/// 函数名特意叫 `get_provider_mode` 而不是 `provider_mode`：本文件里已有 `mod provider_mode;`，
/// `#[tauri::command]` 宏会为命令生成同名符号，与模块同处一个命名空间时是否冲突
/// 依赖宏展开细节。改个名字直接消除这个不确定性，不必赌编译。
#[tauri::command]
fn get_provider_mode(state: tauri::State<'_, AppState>) -> String {
    match provider_mode::get(state.data.root()) {
        provider_mode::ProviderMode::Mock => "mock".to_owned(),
        provider_mode::ProviderMode::Auto => "auto".to_owned(),
    }
}

/// 切换出图模式。写失败如实报错 —— 这是和钱有关的开关。
#[tauri::command]
fn set_provider_mode(state: tauri::State<'_, AppState>, mode: String) -> Result<String, String> {
    let parsed = match mode.as_str() {
        "mock" => provider_mode::ProviderMode::Mock,
        "auto" => provider_mode::ProviderMode::Auto,
        other => return Err(format!("只支持 auto / mock，收到 {other}")),
    };
    provider_mode::set(state.data.root(), parsed)?;
    Ok(mode)
}

pub(crate) fn app_info_of(state: &AppState) -> AppInfo {
    let active = active_image_provider(state.data.root());
    let provider = match models::image_service(state.data.root()) {
        Some((label, base_url, _, _)) => format!("{label}（{}）", host_of(&base_url)),
        None => active.name().to_owned(),
    };
    let provider_connected = active.is_connected();
    AppInfo {
        version: env!("CARGO_PKG_VERSION").to_owned(),
        data_dir: state.data.root().to_string_lossy().to_string(),
        provider,
        provider_connected,
        history_warning: state.history_warning.clone(),
    }
}

#[tauri::command]
fn app_info(state: tauri::State<'_, AppState>) -> AppInfo {
    app_info_of(&state)
}

/// 历史记录分页：`limit` 条一页，`offset` 为已加载条数（跳过多少条）。
/// 一条历史记录 → 前端视图（列表与搜索共用，避免两处映射走样）。
fn history_view(entry: HistoryEntry) -> HistoryView {
    HistoryView {
        id: entry.id,
        operation: match entry.operation {
            ImageOperation::Generate => "生成".to_owned(),
            ImageOperation::Edit => "修改".to_owned(),
        },
        prompt: entry.prompt,
        asset_path: entry.asset_path.to_string_lossy().to_string(),
        width: entry.width,
        height: entry.height,
        created_at: entry.created_at,
    }
}

pub(crate) fn list_history_of(
    state: &AppState,
    limit: usize,
    offset: usize,
) -> Result<Vec<HistoryView>, String> {
    let limit = limit.clamp(1, 200);
    let db = state
        .history
        .lock()
        .map_err(|_| "历史库被占用".to_owned())?;
    let entries = db
        .list_range(limit, offset)
        .map_err(|error| error.to_string())?;
    Ok(entries.into_iter().map(history_view).collect())
}

/// 前端 `listHistory(limit, offset)` 传 `{ limit, offset }`，Tauri 按 camelCase 映射。
#[tauri::command]
fn list_history(
    state: tauri::State<'_, AppState>,
    limit: usize,
    offset: usize,
) -> Result<Vec<HistoryView>, String> {
    list_history_of(&state, limit, offset)
}

pub(crate) fn search_history_of(
    state: &AppState,
    query: &str,
    limit: usize,
    offset: usize,
) -> Result<Vec<HistoryView>, String> {
    let limit = limit.clamp(1, 200);
    let db = state
        .history
        .lock()
        .map_err(|_| "历史库被占用".to_owned())?;
    let entries = db
        .search(query, limit, offset)
        .map_err(|error| error.to_string())?;
    Ok(entries.into_iter().map(history_view).collect())
}

/// 在库里按提示词搜索（分页）：不受「前端已加载多少条」限制。
#[tauri::command]
fn search_history(
    state: tauri::State<'_, AppState>,
    query: String,
    limit: usize,
    offset: usize,
) -> Result<Vec<HistoryView>, String> {
    search_history_of(&state, &query, limit, offset)
}

pub(crate) fn history_count_of(state: &AppState) -> Result<i64, String> {
    let db = state
        .history
        .lock()
        .map_err(|_| "历史库被占用".to_owned())?;
    db.count().map_err(|error| error.to_string())
}

#[tauri::command]
fn history_count(state: tauri::State<'_, AppState>) -> Result<i64, String> {
    history_count_of(&state)
}

/// 创作趋势的真实数据源：最近 `days` 天每天的真实成图条数。
/// 前端趋势图/时间范围筛选直接吃这份计数，不再用固定公式编造曲线。
pub(crate) fn history_trend_of(state: &AppState, days: u32) -> Result<serde_json::Value, String> {
    let db = state
        .history
        .lock()
        .map_err(|_| "历史库被占用".to_owned())?;
    let daily = db.daily_counts(days).map_err(|error| error.to_string())?;
    let total: i64 = daily.iter().map(|(_, count)| *count).sum();
    Ok(serde_json::json!({
        "days": days,
        "total": total,
        // [{"day": "2026-11-18", "count": 3}, …] 按天升序；缺天 = 当天 0 张。
        "daily": daily
            .into_iter()
            .map(|(day, count)| serde_json::json!({ "day": day, "count": count }))
            .collect::<Vec<_>>(),
    }))
}

#[tauri::command]
fn history_trend(
    state: tauri::State<'_, AppState>,
    days: Option<u32>,
) -> Result<serde_json::Value, String> {
    history_trend_of(&state, days.unwrap_or(7))
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SubmitPayload {
    pub(crate) prompt: String,
    pub(crate) ratio: String,
    pub(crate) long_edge: u32,
    pub(crate) count: u8,
    pub(crate) source_image: Option<String>,
    /// 多参考图（M2-4）：面板多选时按顺序带完整列表；缺省 = 单图旧调用。
    #[serde(default)]
    pub(crate) source_images: Option<Vec<String>>,
    /// 局部重绘遮罩图路径（白色重绘、黑色保留）。
    #[serde(default)]
    pub(crate) mask_image: Option<String>,
    /// 反向约束（负向提示词）：None = 没填；传空串也按没填处理。
    #[serde(default)]
    pub(crate) negative_prompt: Option<String>,
    /// 语义路由指定的模型服务 ID（来自模型中心）。
    #[serde(default)]
    pub(crate) provider_id: Option<String>,
}

/// 比例标签 → (枚举, 宽, 高)：按**真实比例**换算（16:9 / 3:4 是真实比例，不再是 3:2 / 2:3 的别名）。
/// `submit_job` 与 `bridge_generate` 共用这一套，保证两条出图路径行为一致；未知标签兜底 3:2。
pub(crate) fn ratio_dimensions(label: &str, long_edge: u32) -> (AspectRatio, u32, u32) {
    let long_edge = long_edge.clamp(256, 4096);
    let scale = |num: u64, den: u64| -> u32 { ((long_edge as u64 * num) / den).max(64) as u32 };
    match label {
        "1:1" => (AspectRatio::Square, long_edge, long_edge),
        "16:9" => (AspectRatio::Wide, long_edge, scale(9, 16)),
        "9:16" => (AspectRatio::Portrait, scale(9, 16), long_edge),
        "3:2" => (AspectRatio::Landscape, long_edge, scale(2, 3)),
        "3:4" => (AspectRatio::Tall, scale(3, 4), long_edge),
        "2:3" => (AspectRatio::Portrait, scale(2, 3), long_edge),
        _ => (AspectRatio::Landscape, long_edge, scale(2, 3)),
    }
}

/// 批量提交的单条结果（Q7）：成功带 id，失败带可读原因 —— 不再用「一个错掩盖整批」。
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchItemResult {
    pub ok: bool,
    /// 成功任务的 id（失败时为空串）。
    pub id: String,
    /// 失败原因（成功时为 None）。
    pub error: Option<String>,
}

/// 整批提交结果（Q7）：部分成功也要如实区分 —— 前端能对已入队任务盯进度，
/// 只重试失败部分，不再「整批报失败但后台其实还在跑」。
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchSubmitResult {
    pub items: Vec<BatchItemResult>,
    /// 成功入队的任务 id（便捷取用，= items 中 ok==true 的 id）。
    pub ids: Vec<String>,
    /// 失败条数（0 = 全部成功）。
    pub failed: u32,
    /// 汇总消息：全成、全败还是部分成功。
    pub message: String,
}

pub(crate) fn submit_job_of(
    state: &AppState,
    payload: SubmitPayload,
) -> Result<BatchSubmitResult, String> {
    if payload.prompt.trim().is_empty() {
        return Err("请先写下画面描述".to_owned());
    }
    let source_image = if let Some(raw) = payload.source_image.as_deref() {
        Some(
            check_read_source_path(&state.data.root(), raw, SourceKind::Image)?
                .to_string_lossy()
                .into_owned(),
        )
    } else {
        None
    };
    let mut verified_source_images: Vec<PathBuf> = Vec::new();
    if let Some(ref images) = payload.source_images {
        const MAX_REFS: usize = 4;
        if images.len() > MAX_REFS {
            return Err(format!(
                "参考图最多 {MAX_REFS} 张（收到 {} 张），删掉几张再试",
                images.len()
            ));
        }
        let mut total: u64 = 0;
        for image in images {
            let path = check_read_source_path(&state.data.root(), image, SourceKind::Image)?;
            total = total.saturating_add(
                std::fs::metadata(&path)
                    .map(|meta| meta.len())
                    .map_err(|error| format!("读不了参考图信息：{error}"))?,
            );
            verified_source_images.push(path);
        }
        let cap = yz_kernel::MAX_SOURCE_IMAGE_BYTES.saturating_mul(MAX_REFS as u64);
        if total > cap {
            return Err(format!(
                "参考图合计超过 {}MB，先压缩或减少张数",
                cap / 1024 / 1024
            ));
        }
    }
    // 比例映射：与 bridge_generate 共用一套真实比例换算。
    let (ratio, width, height) = ratio_dimensions(&payload.ratio, payload.long_edge);
    let negative_prompt = payload
        .negative_prompt
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    let mask_image = if let Some(raw) = payload
        .mask_image
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let mask_path = check_read_source_path(&state.data.root(), raw, SourceKind::Image)?;
        let mask_len = std::fs::metadata(&mask_path)
            .map(|m| m.len())
            .map_err(|error| format!("读不了遮罩图信息：{error}"))?;
        if mask_len > yz_kernel::MAX_SOURCE_IMAGE_BYTES {
            return Err(format!(
                "遮罩图超过 {}MB，请压缩后再试",
                yz_kernel::MAX_SOURCE_IMAGE_BYTES / 1024 / 1024
            ));
        }
        Some(mask_path)
    } else {
        None
    };
    let preferred_provider_id = payload
        .provider_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    let operation = if source_image.is_some() {
        ImageOperation::Edit
    } else {
        ImageOperation::Generate
    };

    let repeats = payload.count.clamp(1, 4);
    let ratio_label = ratio.label().to_owned();
    let created_at = chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string();
    let prompt = payload.prompt.trim().to_owned();
    let mut items: Vec<BatchItemResult> = Vec::new();
    let mut batch_ids: Vec<String> = Vec::new();
    for _ in 0..repeats {
        let id = uuid::Uuid::new_v4().to_string();
        let view = JobView {
            id: id.clone(),
            prompt: prompt.clone(),
            status: "排队中".to_owned(),
            message: None,
            result_path: None,
            created_at: created_at.clone(),
            ratio: ratio_label.clone(),
            long_edge: payload.long_edge,
            count: repeats,
            source_image: source_image.clone(),
        };
        state
            .job_store
            .lock()
            .map_err(|_| "任务账本被占用".to_owned())?
            .upsert(&view)?;
        state.jobs.lock().unwrap().insert(0, view.clone());
        let sent = state.submit_tx.try_send(JobMsg {
            id: id.clone(),
            request: ImageJobRequest {
                operation,
                prompt: prompt.clone(),
                source_image: source_image.clone().map(PathBuf::from),
                source_images: verified_source_images.clone(),
                mask_image: mask_image.clone(),
                negative_prompt: negative_prompt.clone(),
                preferred_provider_id: preferred_provider_id.clone(),
                aspect_ratio: ratio,
                width,
                height,
                count: 1,
            },
        });
        if let Err(error) = sent {
            let reason = match error {
                mpsc::TrySendError::Full(_) => "队列已满：等前面几单跑完再提交",
                mpsc::TrySendError::Disconnected(_) => "任务通道已关闭",
            };
            let mut failed = view;
            failed.status = "失败".to_owned();
            failed.message = Some(reason.to_owned());
            if let Ok(mut store) = state.job_store.lock() {
                let _ = store.upsert(&failed);
            }
            if let Ok(mut jobs) = state.jobs.lock() {
                if let Some(entry) = jobs.iter_mut().find(|job| job.id == failed.id) {
                    entry.status = failed.status.clone();
                    entry.message = failed.message.clone();
                }
            }
            // Q7：这一单失败但**前面已入队的不回滚也不掩盖**，如实记录后继续。
            items.push(BatchItemResult {
                ok: false,
                id: id.clone(),
                error: Some(reason.to_owned()),
            });
            continue;
        }
        items.push(BatchItemResult {
            ok: true,
            id: id.clone(),
            error: None,
        });
        batch_ids.push(id);
    }

    // 全部失败才报 Err；部分成功用 200 返回结构化结果，让前端盯进度、按需重试。
    let failed = items.iter().filter(|item| !item.ok).count() as u32;
    if failed as usize == items.len() {
        let first = items
            .iter()
            .find_map(|item| item.error.clone())
            .unwrap_or_else(|| "提交失败".to_owned());
        return Err(first);
    }
    let message = if failed == 0 {
        format!("已提交 {} 个生图任务至队列", items.len())
    } else {
        format!(
            "部分成功：{} 个已入队，{} 个提交失败（失败原因见 items）",
            items.len() - failed as usize,
            failed
        )
    };
    Ok(BatchSubmitResult {
        items,
        ids: batch_ids,
        failed,
        message,
    })
}

/// 将前端上传的 base64 图片（参考图或局部重绘遮罩）安全写入 `<dataDir>/assets/uploads/`，返回落盘路径。
pub(crate) fn save_uploaded_image_base64(
    root: &std::path::Path,
    data_base64: &str,
    prefix: Option<&str>,
) -> Result<String, String> {
    let raw = data_base64
        .trim()
        .split_once("base64,")
        .map(|(_, b64)| b64)
        .unwrap_or_else(|| data_base64.trim());
    if raw.is_empty() {
        return Err("图片数据为空".to_owned());
    }
    use base64::Engine as _;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(raw)
        .map_err(|error| format!("图片 base64 解码失败：{error}"))?;
    if bytes.is_empty() {
        return Err("图片内容为空".to_owned());
    }
    if bytes.len() as u64 > yz_kernel::MAX_SOURCE_IMAGE_BYTES {
        return Err(format!(
            "上传图片超过 {}MB 上限，请压缩后再试",
            yz_kernel::MAX_SOURCE_IMAGE_BYTES / 1024 / 1024
        ));
    }
    let dir = root.join("assets").join("uploads");
    std::fs::create_dir_all(&dir).map_err(|error| format!("创建上传目录失败：{error}"))?;
    // 以真实内容决定扩展名：JPEG/WebP/GIF 不再被强行命名成 .png（媒体响应带 nosniff）。
    let (ext, _mime) =
        crate::design_db::detect_image_format("upload", &bytes).ok_or_else(|| {
        "不是受支持的图片格式（仅 PNG、JPEG、WebP、GIF、SVG），请重新导出后再试".to_owned()
    })?;
    let safe_prefix = prefix
        .unwrap_or("upload")
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(24)
        .collect::<String>();
    let name_prefix = if safe_prefix.is_empty() {
        "upload".to_owned()
    } else {
        safe_prefix
    };
    let path = dir.join(format!(
        "{name_prefix}-{}.{ext}",
        uuid::Uuid::new_v4().simple()
    ));
    std::fs::write(&path, &bytes).map_err(|error| format!("保存上传图片失败：{error}"))?;
    Ok(path.to_string_lossy().into_owned())
}

#[tauri::command]
fn design_doc_list(
    state: tauri::State<'_, AppState>,
    project_id: Option<String>,
) -> Result<Vec<design_db::DesignDocSummary>, String> {
    design_db::list_documents(state.data.root(), project_id.as_deref())
}

#[tauri::command]
fn design_doc_load(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<Option<design_db::DesignDocRecord>, String> {
    design_db::load_document(state.data.root(), &id)
}

#[tauri::command]
fn design_doc_save(
    state: tauri::State<'_, AppState>,
    id: String,
    project_id: String,
    title: String,
    schema_version: i64,
    doc_json: String,
    asset_ids: Vec<String>,
) -> Result<design_db::DesignDocSummary, String> {
    design_db::save_document(
        state.data.root(),
        &id,
        &project_id,
        &title,
        schema_version,
        &doc_json,
        &asset_ids,
    )
}

#[tauri::command]
fn design_doc_autosave(
    state: tauri::State<'_, AppState>,
    id: String,
    autosave_json: String,
) -> Result<(), String> {
    design_db::autosave_document(state.data.root(), &id, &autosave_json)
}

#[tauri::command]
fn design_doc_delete(state: tauri::State<'_, AppState>, id: String) -> Result<(), String> {
    design_db::delete_document(state.data.root(), &id)
}

#[tauri::command]
fn project_work_link_list(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<design_db::ProjectWorkLinkRecord>, String> {
    design_db::list_work_links(state.data.root())
}

#[tauri::command]
fn project_work_link_set(
    state: tauri::State<'_, AppState>,
    work_key: String,
    project_id: Option<String>,
    medium: String,
) -> Result<Vec<design_db::ProjectWorkLinkRecord>, String> {
    design_db::set_work_link(state.data.root(), &work_key, project_id.as_deref(), &medium)
}

#[tauri::command]
fn design_asset_import_base64(
    state: tauri::State<'_, AppState>,
    data_base64: String,
    original_name: String,
) -> Result<design_db::DesignAssetMeta, String> {
    design_db::import_asset_base64(state.data.root(), &data_base64, &original_name)
}

#[tauri::command]
fn design_asset_import_file(
    state: tauri::State<'_, AppState>,
    path: String,
) -> Result<design_db::DesignAssetMeta, String> {
    design_db::import_asset_file(state.data.root(), std::path::Path::new(&path))
}

#[tauri::command]
fn design_asset_list(
    state: tauri::State<'_, AppState>,
    query: Option<String>,
) -> Result<Vec<design_db::DesignAssetMeta>, String> {
    design_db::list_assets(state.data.root(), query.as_deref())
}

#[tauri::command]
fn design_asset_get(
    state: tauri::State<'_, AppState>,
    sha256: String,
) -> Result<Option<design_db::DesignAssetMeta>, String> {
    design_db::get_asset(state.data.root(), &sha256)
}

#[tauri::command]
fn design_asset_gc(state: tauri::State<'_, AppState>) -> Result<u32, String> {
    design_db::gc_orphan_assets(state.data.root())
}

#[tauri::command]
fn design_collection_list(
    state: tauri::State<'_, AppState>,
    kind: Option<String>,
) -> Result<Vec<design_db::AssetCollectionRecord>, String> {
    design_db::list_collections(state.data.root(), kind.as_deref())
}

#[tauri::command]
fn design_collection_save(
    state: tauri::State<'_, AppState>,
    id: String,
    kind: String,
    name: String,
    spec_json: String,
    asset_ids: Vec<String>,
) -> Result<design_db::AssetCollectionRecord, String> {
    design_db::save_collection(state.data.root(), &id, &kind, &name, &spec_json, &asset_ids)
}

#[tauri::command]
fn design_collection_delete(state: tauri::State<'_, AppState>, id: String) -> Result<(), String> {
    design_db::delete_collection(state.data.root(), &id)
}

#[tauri::command]
fn kernel_memory_upsert(
    state: tauri::State<'_, AppState>,
    id: String,
    domain: String,
    kind: String,
    key: String,
    value: String,
    confidence: f64,
    source: String,
    expires_at: Option<i64>,
) -> Result<design_db::KernelMemoryRecord, String> {
    design_db::upsert_kernel_memory(
        state.data.root(),
        &id,
        &domain,
        &kind,
        &key,
        &value,
        confidence,
        &source,
        expires_at,
    )
}

#[tauri::command]
fn kernel_memory_query(
    state: tauri::State<'_, AppState>,
    domain: Option<String>,
    query: Option<String>,
) -> Result<Vec<design_db::KernelMemoryRecord>, String> {
    design_db::query_kernel_memories(state.data.root(), domain.as_deref(), query.as_deref())
}

#[tauri::command]
fn kernel_memory_forget(state: tauri::State<'_, AppState>, id: String) -> Result<(), String> {
    design_db::forget_kernel_memory(state.data.root(), &id)
}

#[tauri::command]
fn kernel_memory_prune(state: tauri::State<'_, AppState>) -> Result<u32, String> {
    design_db::prune_expired_memories(state.data.root())
}

#[tauri::command]
fn kernel_run_save(
    state: tauri::State<'_, AppState>,
    id: String,
    goal: String,
    domain: String,
    status: String,
    state_json: String,
) -> Result<design_db::KernelRunRecord, String> {
    design_db::save_kernel_run(state.data.root(), &id, &goal, &domain, &status, &state_json)
}

#[tauri::command]
fn kernel_run_list(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<design_db::KernelRunRecord>, String> {
    design_db::list_kernel_runs(state.data.root())
}

#[tauri::command]
fn comfy_health(url: Option<String>) -> comfy::ComfyStatus {
    let target = comfy::resolve_comfy_url(url.as_deref());
    comfy::check_health(&target)
}

#[tauri::command]
async fn comfy_run_controlnet(
    url: Option<String>,
    prompt: String,
    control_kind: String,
    image_path: String,
    width: u32,
    height: u32,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let base = comfy::resolve_comfy_url(url.as_deref());
        let uploaded = comfy::upload_image(&base, std::path::Path::new(&image_path))?;
        let graph =
            comfy::build_controlnet_prompt(&prompt, &control_kind, &uploaded, width, height);
        comfy::submit_prompt(&base, graph)
    })
    .await
    .map_err(|e| format!("ComfyUI 线程失败：{e}"))?
}

#[tauri::command]
async fn comfy_run_sam2(
    url: Option<String>,
    image_path: String,
    target_label: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let base = comfy::resolve_comfy_url(url.as_deref());
        let uploaded = comfy::upload_image(&base, std::path::Path::new(&image_path))?;
        let graph = comfy::build_sam2_segment_prompt(&uploaded, &target_label);
        comfy::submit_prompt(&base, graph)
    })
    .await
    .map_err(|e| format!("ComfyUI 线程失败：{e}"))?
}

#[tauri::command]
async fn comfy_poll_result(
    state: tauri::State<'_, AppState>,
    url: Option<String>,
    prompt_id: String,
) -> Result<Option<design_db::DesignAssetMeta>, String> {
    let root = state.data.root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        let base = comfy::resolve_comfy_url(url.as_deref());
        comfy::poll_result_to_cas(&root, &base, &prompt_id)
    })
    .await
    .map_err(|e| format!("ComfyUI 轮询线程失败：{e}"))?
}

#[tauri::command]
fn design_version_create(
    state: tauri::State<'_, AppState>,
    doc_id: String,
    label: String,
    doc_json: String,
) -> Result<design_db::DesignVersionRecord, String> {
    design_db::create_snapshot(state.data.root(), &doc_id, &label, &doc_json)
}

#[tauri::command]
fn design_version_list(
    state: tauri::State<'_, AppState>,
    doc_id: String,
) -> Result<Vec<design_db::DesignVersionRecord>, String> {
    design_db::list_snapshots(state.data.root(), &doc_id)
}

#[tauri::command]
fn upload_image_base64(
    state: tauri::State<'_, AppState>,
    data_base64: String,
    prefix: Option<String>,
) -> Result<String, String> {
    save_uploaded_image_base64(state.data.root(), &data_base64, prefix.as_deref())
}

/// 用户主动导出的成品落盘（PPTX/PDF/音频等），桌面端统一走这里，不依赖 WebView 下载。
#[tauri::command]
fn save_export_file(
    state: tauri::State<'_, AppState>,
    filename: String,
    bytes_base64: String,
) -> Result<String, String> {
    exports::save_export_file(state.data.root(), &filename, &bytes_base64)
        .map(|path| path.to_string_lossy().into_owned())
}

#[tauri::command]
fn save_export_bundle(
    state: tauri::State<'_, AppState>,
    folder_name: String,
    items: Vec<exports::ExportBundleItem>,
) -> Result<exports::ExportBundleResult, String> {
    exports::save_export_bundle(state.data.root(), &folder_name, &items)
}

#[tauri::command]
fn check_local_update(state: tauri::State<'_, AppState>) -> local_update::LocalUpdateStatus {
    local_update::check_local_update(state.data.root())
}

#[tauri::command]
fn apply_local_update(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<local_update::ApplyLocalUpdateResult, String> {
    let res = local_update::spawn_local_update(state.data.root())?;
    if res.will_exit {
        state.release_executor_lease();
        let handle = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(350));
            handle.exit(0);
        });
    }
    Ok(res)
}

#[tauri::command]
fn submit_job(
    state: tauri::State<'_, AppState>,
    payload: SubmitPayload,
) -> Result<BatchSubmitResult, String> {
    submit_job_of(&state, payload)
}

pub(crate) fn poll_jobs_of(state: &AppState) -> Vec<JobView> {
    sync_worker_events(state);
    state.jobs.lock().unwrap().clone()
}

/// 合并当前会话内存队列与持久化账本（用于对话内联媒体同步及跨重启中断对账）。
pub(crate) fn poll_all_jobs_for_sync(state: &AppState) -> Vec<JobView> {
    sync_worker_events(state);
    let mut out = state.jobs.lock().unwrap().clone();
    let seen: HashSet<String> = out.iter().map(|j| j.id.clone()).collect();
    if let Ok(store) = state.job_store.lock() {
        for rec in store.records() {
            if !seen.contains(&rec.id) {
                out.push(rec.clone());
            }
        }
    }
    out
}

#[tauri::command]
fn poll_jobs(state: tauri::State<'_, AppState>) -> Vec<JobView> {
    poll_jobs_of(&state)
}

/// 抽干 worker 事件 → 落到内存表 → 同步持久账本 → 裁剪内存表。
///
/// `poll_jobs` 与按 ID 查询（`query_job`/`query_jobs`）共用：查询也必须先消费
/// 事件，才能查到最新落定态，而不是落后一拍的旧状态。事件只会被消费一次，
/// 两个入口谁先调用都一样（apply_events 对已落定的记录是幂等的）。
fn sync_worker_events(state: &AppState) {
    let events: Vec<WorkerEvent> = {
        let rx = state.events_rx.lock().unwrap();
        let mut all = Vec::new();
        while let Ok(item) = rx.try_recv() {
            all.push(item);
        }
        all
    };
    let touched: Vec<String> = events
        .iter()
        .map(|event| match event {
            WorkerEvent::Started(id) => id.clone(),
            WorkerEvent::Done(done) => done.id.clone(),
        })
        .collect();
    let mut jobs = state.jobs.lock().unwrap();
    apply_events(&mut jobs, events);
    // 同步持久层：只写被事件触及的记录。这里落盘失败不判负本次轮询
    //（图已真实落盘，UI 照常显示），如实记日志，下一次事件会再试；
    // submit/cancel 的落盘失败则直接向调用方报错。
    if !touched.is_empty() {
        if let Ok(mut store) = state.job_store.lock() {
            for id in &touched {
                if let Some(job) = jobs.iter().find(|job| &job.id == id) {
                    if let Err(error) = store.upsert(job) {
                        eprintln!("[job-store] 任务 {} 落盘失败：{error}", job.id);
                    }
                }
            }
        }
    }
    prune_jobs(&mut jobs);
}

/// 内存表只留最近 50 个落定任务（未落定的全留）。
///
/// 不做这个的话 `jobs` 只进不出：长时间用下来每次 pollJobs 克隆整条历史，
/// 内存和轮询成本都无界。前端按 job ID 关联且都在会话内几秒到几分钟完成，
/// 50 个落定余量足够（历史列表另有 SQLite，不靠这个内存表）。
///
/// **只裁内存表，不碰持久账本**：跨重启对账靠账本（上限另定，见 job_store）。
fn prune_jobs(jobs: &mut Vec<JobView>) {
    const SETTLED_KEEP: usize = 50;
    job_store::retain_recent_settled(jobs, SETTLED_KEEP);
}

/// 把 worker 事件落到任务列表上。抽成纯函数，方便单测（不需要窗口）。
fn apply_events(jobs: &mut [JobView], events: Vec<WorkerEvent>) {
    for event in events {
        match event {
            WorkerEvent::Started(id) => {
                if let Some(job) = jobs.iter_mut().find(|job| job.id == id) {
                    job.status = "运行中".to_owned();
                }
            }
            WorkerEvent::Done(done) => {
                if let Some(job) = jobs.iter_mut().find(|job| job.id == done.id) {
                    if done.cancelled {
                        job.status = "已取消".to_owned();
                    } else {
                        match (done.path, done.error) {
                            (Some(path), note) => {
                                // note = 成功但有附加问题（比如历史没入库）：状态仍是完成，
                                // 消息原样带出去，不能吞。
                                job.status = "完成".to_owned();
                                job.result_path = Some(path.to_string_lossy().to_string());
                                job.message = note;
                            }
                            (None, Some(error)) => {
                                job.status = "失败".to_owned();
                                job.message = Some(error);
                            }
                            _ => {
                                job.status = "失败".to_owned();
                                job.message = Some("未知错误".to_owned());
                            }
                        }
                    }
                }
            }
        }
    }
}

pub(crate) fn cancel_job_of(state: &AppState, id: &str) -> Result<(), String> {
    let mut jobs = state.jobs.lock().unwrap();
    let Some(job) = jobs.iter_mut().find(|job| job.id == id) else {
        return Err("任务不存在".to_owned());
    };
    match job.status.as_str() {
        "排队中" => {
            // 先落账本再改内存：落盘失败时取消不生效，调用方拿到明确错误。
            let mut snapshot = job.clone();
            snapshot.status = "已取消".to_owned();
            state
                .job_store
                .lock()
                .map_err(|_| "任务账本被占用".to_owned())?
                .upsert(&snapshot)?;
            job.status = "已取消".to_owned();
            if let Ok(mut set) = state.cancelled.lock() {
                set.insert(id.to_owned());
            }
            Ok(())
        }
        "运行中" => Err("任务正在执行，无法取消".to_owned()),
        other => Err(format!("任务{other}，无需取消")),
    }
}

/// 取消排队中的任务。**正在执行的不支持取消** —— 服务商请求是阻塞的，
/// 这里如实返回错误，而不是假装取消成功（能力查询 `job_capabilities` 会
/// 把 `cancelRunning: false` 如实暴露给前端）。
#[tauri::command]
fn cancel_job(state: tauri::State<'_, AppState>, id: String) -> Result<(), String> {
    cancel_job_of(&state, &id)
}

/// 按 job ID 对账的单条结果。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct JobQueryResult {
    id: String,
    /// 后端（内存表或持久账本）是否还有这个 job。
    found: bool,
    job: Option<JobView>,
    /// 补充说明：记录来源 / 查不到的原因。查不到时如实说「后端已无此 job」，不编状态。
    note: Option<String>,
}

/// `query_jobs` 的可复用实现（问题 12）：Tauri 命令与 HTTP RPC 共用，
/// 浏览器端长任务也能跨重启对账回填。
/// 按真实 job ID 取一条任务（内存优先，回落到持久账本；跨重启可用）。
pub(crate) fn job_by_id_of(state: &AppState, id: &str) -> Option<JobView> {
    query_jobs_of(state, vec![id.to_owned()])
        .ok()
        .and_then(|mut list| list.pop())
        .and_then(|r| r.job)
}

pub(crate) fn query_jobs_of(
    state: &AppState,
    ids: Vec<String>,
) -> Result<Vec<JobQueryResult>, String> {
    const MAX_BATCH: usize = 256;
    if ids.len() > MAX_BATCH {
        return Err(format!("一次最多核对 {MAX_BATCH} 个任务"));
    }
    sync_worker_events(state);
    let jobs = state.jobs.lock().map_err(|_| "任务表被占用".to_owned())?;
    let store = state
        .job_store
        .lock()
        .map_err(|_| "任务账本被占用".to_owned())?;
    Ok(ids
        .into_iter()
        .map(|id| {
            if let Some(job) = jobs.iter().find(|job| job.id == id) {
                JobQueryResult {
                    id,
                    found: true,
                    job: Some(job.clone()),
                    note: None,
                }
            } else if let Some(job) = store.get(&id) {
                JobQueryResult {
                    id,
                    found: true,
                    job: Some(job.clone()),
                    note: Some("来自持久账本（跨应用重启仍可核对）".to_owned()),
                }
            } else {
                JobQueryResult {
                    id,
                    found: false,
                    job: None,
                    note: Some("后端已无此 job".to_owned()),
                }
            }
        })
        .collect())
}

/// 按 job ID 查询单个任务的真实状态（重启后仍可查到上一会话的记录）。
#[tauri::command]
fn query_job(state: tauri::State<'_, AppState>, id: String) -> Result<JobQueryResult, String> {
    let mut results = query_jobs(state, vec![id])?;
    Ok(results.pop().expect("单条查询必有一条结果"))
}

/// 按 job ID 批量对账（一次最多 256 个）。
///
/// 与 `poll_jobs` 同源：先消费 worker 事件再查，保证拿到的是最新落定态。
/// 内存表命中优先（本会话的记录）；否则查持久账本（跨重启的记录，载入时
/// 已把上一会话未落定的对账为「失败（重启中断）」）；都没有就如实返回
/// `found: false`。`poll_jobs` 的既有行为不受影响。
#[tauri::command]
fn query_jobs(
    state: tauri::State<'_, AppState>,
    ids: Vec<String>,
) -> Result<Vec<JobQueryResult>, String> {
    query_jobs_of(&state, ids)
}

/// 任务能力的如实声明：供前端展示「能不能取消运行中的任务」，不假装支持。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct JobCapabilities {
    /// 排队中的任务可取消（worker 取到时直接跳过）。
    cancel_queued: bool,
    /// 运行中的任务能否取消：当前所有 provider 都是阻塞请求，恒为 false；
    /// 将来某个 provider 真实现了异步取消，由它的 trait 覆写决定。
    cancel_running: bool,
    /// 持久账本是否可用（跨重启按 job ID 对账的前提）。
    persistent_ledger: bool,
    /// 当前生效的出图 provider 名。
    provider: String,
}

pub(crate) fn job_capabilities_of(state: &AppState) -> JobCapabilities {
    let active = active_image_provider(state.data.root());
    JobCapabilities {
        cancel_queued: true,
        cancel_running: active.supports_cancel_running(),
        persistent_ledger: state
            .job_store
            .lock()
            .map(|store| store.is_persistent())
            .unwrap_or(false),
        provider: active.name().to_owned(),
    }
}

#[tauri::command]
fn job_capabilities(state: tauri::State<'_, AppState>) -> JobCapabilities {
    job_capabilities_of(&state)
}

pub(crate) fn delete_history_of(state: &AppState, id: &str) -> Result<(), String> {
    let mut db = state
        .history
        .lock()
        .map_err(|_| "历史库被占用".to_owned())?;
    db.delete(id).map_err(|error| error.to_string())
}

#[tauri::command]
fn delete_history(state: tauri::State<'_, AppState>, id: String) -> Result<(), String> {
    delete_history_of(&state, &id)
}

/// 另存为：把资产复制到用户选的路径。**复制而不是移动** —— 历史记录还要指着原文件。
///
/// 目标路径的父目录不存在时先建：批量导出（任务页把 report/diff 复制到
/// `<目录>/<run-id>/...`）需要它，否则 `fs::copy` 会报 os error 3。
/// 复制资产到用户选的路径（不移动原件，历史记录还要指着它）。
///
/// 白名单：
/// - 源（from）必须位于「应用数据目录」或「引擎账本目录」—— 批量导出 run 的
///   源就在 `%LOCALAPPDATA%\harness\runs\…`，除此之外不接受任何路径；
///   被注入的渲染进程不能拿它把 ~/.ssh 里的文件复制出去。
/// - 目标（to）走写路径规则（系统目录拒绝；root 外限导出类型）。
/// 产物核验：批量上报路径是否存在（只读；不创建、不修改任何文件）。
pub(crate) fn path_exists_of(paths: Vec<String>) -> Vec<bool> {
    paths
        .into_iter()
        .map(|path| {
            let path = path.trim();
            !path.is_empty() && std::path::Path::new(path).exists()
        })
        .collect()
}

#[tauri::command]
fn path_exists(paths: Vec<String>) -> Vec<bool> {
    path_exists_of(paths)
}

/// 只读文件大小（字节）。Q6：选图时先量大小，超限在计划阶段就说清楚，
/// 不必等到执行时让 kernel 报「超过上限」。只返回 `metadata().len()`，不读内容。
/// 文件不存在/不是普通文件时如实报错（不返回 0 假装成功）。
#[tauri::command]
fn file_size(path: String) -> Result<u64, String> {
    let path = path.trim();
    if path.is_empty() {
        return Err("没有给路径".to_owned());
    }
    let meta = std::fs::metadata(path).map_err(|error| format!("读不到这个文件：{error}"))?;
    if !meta.is_file() {
        return Err("这不是一个文件".to_owned());
    }
    Ok(meta.len())
}

/// 导出前置检查：目标目录是否存在且确实是目录（不存在就如实失败，不替用户建目录）。
#[tauri::command]
fn dir_exists(path: String) -> bool {
    let path = path.trim();
    !path.is_empty() && std::path::Path::new(path).is_dir()
}

#[tauri::command]
fn save_as(
    state: tauri::State<'_, AppState>,
    from: String,
    to: String,
    source_grant: Option<u64>,
    to_grant: Option<u64>,
) -> Result<(), String> {
    let source = match source_grant {
        Some(id) => authorized_source_path(Some(id), &from)?,
        None => {
            check_export_source(state.data.root(), &from)?;
            std::path::PathBuf::from(&from)
        }
    };
    let target = authorized_write_path(state.data.root(), to_grant, &to)?;
    copy_to_path(&source.display().to_string(), &target)
}

/// 导出源允许的两个根：数据目录 + 引擎 runs 目录。
fn check_export_source(data_root: &std::path::Path, path: &str) -> Result<(), String> {
    let p = std::path::Path::new(path);
    if normalized_starts_with(&data_root.display().to_string(), p) {
        return Ok(());
    }
    if let Some(runs) = engine_runs_root() {
        if normalized_starts_with(&runs.display().to_string(), p) {
            return Ok(());
        }
    }
    Err("只能复制应用自己的资产或引擎 run 记录".to_owned())
}

/// 引擎账本根目录（与 engine.rs 的 default_runs_root 同一规则）。
fn engine_runs_root() -> Option<std::path::PathBuf> {
    std::env::var("LOCALAPPDATA")
        .ok()
        .map(|base| std::path::PathBuf::from(base).join("harness").join("runs"))
}

/// `save_as` 的实现（抽出来便于单测）：建父目录 + 复制，原文件不动。
fn copy_to_path(from: &str, to: &std::path::Path) -> Result<(), String> {
    if let Some(parent) = to.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent).map_err(|error| format!("创建目录失败：{error}"))?;
        }
    }
    std::fs::copy(from, to)
        .map(|_| ())
        .map_err(|error| format!("另存失败：{error}"))
}

/// 把二进制写到用户选的路径（画布导出 PNG）。父目录不存在时先建。
#[tauri::command]
fn write_bytes(
    state: tauri::State<'_, AppState>,
    path: String,
    bytes: Vec<u8>,
    grant: Option<u64>,
) -> Result<(), String> {
    let target = authorized_write_path(state.data.root(), grant, &path)?;
    if let Some(parent) = target.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent).map_err(|error| format!("创建目录失败：{error}"))?;
        }
    }
    std::fs::write(&target, &bytes).map_err(|error| format!("写入失败：{error}"))
}

/// 画布图片工具：裁剪 / 旋转 / 拆分 / 放大。
///
/// 源图只读：只接受已存在的文件路径；输出一律写进 `<dataDir>/assets/`，
/// 由 `allocate_asset_path` 生成新文件名，不覆盖原图（撤销还能回到旧节点内容）。
#[tauri::command]
fn image_transform(
    state: tauri::State<'_, AppState>,
    source: String,
    op: image_tools::ImageOp,
    source_grant: Option<u64>,
) -> Result<Vec<image_tools::ImagePiece>, String> {
    // 有句柄用句柄；没有句柄就走静态校验（扩展名/体积/敏感目录）。
    let source = match source_grant {
        Some(id) => authorized_source_path(Some(id), &source)?,
        None => check_read_source_path(state.data.root(), &source, SourceKind::Image)?,
    };
    image_tools::apply(&state.data, &source, op)
}

/// 资产库导入：把用户选中的本地图片复制进 `<dataDir>/assets/`。
///
/// `save_as` 的源只允许应用数据目录（防注入导出），用户从任意目录选图时走这里。
/// 只收图片扩展名且 ≤`MAX_SOURCE_IMAGE_BYTES`（与模型输入上限同一个常量，当前 20MB）；复制而不是移动，原文件不动。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ImportedAsset {
    path: String,
    width: Option<u32>,
    height: Option<u32>,
}

#[tauri::command]
fn import_asset(
    state: tauri::State<'_, AppState>,
    source: String,
) -> Result<ImportedAsset, String> {
    use std::path::Path;
    let from = Path::new(&source);
    if !from.is_file() {
        return Err(format!("找不到这个文件：{source}"));
    }
    let ext = from
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "webp") {
        return Err("只支持 PNG / JPG / WebP 图片".to_owned());
    }
    let size = std::fs::metadata(from)
        .map_err(|error| format!("读不了文件信息：{error}"))?
        .len();
    // 与模型输入上限**用同一个常量**：早前这里写 50MB、内核写 20MB，
    // 结果是"导入成功、出图时才被拒"，报错还说是另一回事。
    let limit = yz_kernel::MAX_SOURCE_IMAGE_BYTES;
    if size > limit {
        return Err(format!(
            "图片超过 {}MB（模型输入上限），先压缩再导入",
            limit / 1024 / 1024
        ));
    }
    let target = state.data.allocate_asset_path(ImageOperation::Edit, &ext);
    std::fs::copy(from, &target).map_err(|error| format!("复制进资产目录失败：{error}"))?;
    let dims = yz_kernel::image_dimensions(&target);
    Ok(ImportedAsset {
        path: target.to_string_lossy().to_string(),
        width: dims.map(|value| value.0),
        height: dims.map(|value| value.1),
    })
}

/// 本地视频合成：图片序列 + 推拉 + 淡入淡出 + 配乐 → mp4。
///
/// 不调用任何视频模型，也不联网；ffmpeg 用本机安装的（或 `YC_FFMPEG`）。
/// 输出写 `<dataDir>/videos/`，不覆盖素材。
#[tauri::command]
fn render_video(
    state: tauri::State<'_, AppState>,
    plan: video_tools::VideoPlan,
    render_id: Option<String>,
) -> Result<video_tools::VideoResult, String> {
    // 带 id 时注册句柄：界面可以取消、可以读真实进度（P2-12 剩余项）。
    video_tools::render_tracked(&state.data, &plan, render_id.as_deref())
}

/// 取消一次正在跑的合成（只置标志，kill 与清理在渲染循环里做）。
#[tauri::command]
fn cancel_render(render_id: String) -> bool {
    video_tools::cancel_render(&render_id)
}

/// 绘制动画：笔触时间轴逐帧渲染 + 本地 FFmpeg 编码（不联网、不调用付费服务）。
/// 放到阻塞线程池里跑，避免渲染期间窗口「未响应」。
#[tauri::command]
async fn drawing_render(
    state: tauri::State<'_, AppState>,
    request: drawing_anim::DrawingRenderRequest,
    render_id: Option<String>,
) -> Result<serde_json::Value, String> {
    let root = state.data.root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        drawing_anim::render(&root, &request, render_id.as_deref())
    })
    .await
    .map_err(|error| format!("渲染线程失败：{error}"))?
}

#[tauri::command]
fn drawing_render_progress(render_id: String) -> Option<video_tools::DrawingRenderProgress> {
    video_tools::drawing_render_progress(&render_id)
}

/// 绘制动画的导出环境探测（FFmpeg 是否可用，供界面在导出按钮旁说明）。
#[tauri::command]
fn drawing_env() -> serde_json::Value {
    drawing_anim::environment()
}

/// 列出全部绘制工程（索引缺失/落后时自动从工程文件修复）。
#[tauri::command]
fn drawing_project_list(state: tauri::State<'_, AppState>) -> Result<serde_json::Value, String> {
    drawing_anim::list_projects(state.data.root())
}

/// 保存绘制工程：工程文件是事实源；索引更新失败以 indexWarning 返回，不算保存失败。
#[tauri::command]
fn drawing_project_save(
    state: tauri::State<'_, AppState>,
    project: serde_json::Value,
) -> Result<serde_json::Value, String> {
    drawing_anim::save_project(state.data.root(), &project)
}

/// 读取绘制工程全文（schemaVersion 1）。
#[tauri::command]
fn drawing_project_load(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<serde_json::Value, String> {
    drawing_anim::load_project(state.data.root(), &id)
}

/// 读一次合成进度：返回 (已渲染毫秒, 总毫秒)；拿不到返回 null（界面显示"进行中"）。
#[tauri::command]
fn render_progress(render_id: String) -> Option<(u64, u64)> {
    video_tools::render_progress(&render_id)
}

/// 最近合成的视频列表（`<dataDir>/videos/*.mp4`，新的在前）。
#[tauri::command]
fn list_videos(state: tauri::State<'_, AppState>) -> Vec<video_tools::VideoEntry> {
    video_tools::list_videos(&state.data)
}

/// 在文件管理器里定位一个已合成的视频（Windows 上打开所在文件夹并选中它）。
#[tauri::command]
fn reveal_video(state: tauri::State<'_, AppState>, path: String) -> Result<(), String> {
    let target = video_tools::within_videos(&state.data, &path)?;
    #[cfg(windows)]
    {
        std::process::Command::new("explorer")
            .arg(format!("/select,{}", target.to_string_lossy()))
            .spawn()
            .map(|_| ())
            .map_err(|error| format!("打开文件夹失败：{error}"))
    }
    #[cfg(not(windows))]
    {
        open_in_system(&target.to_string_lossy())
    }
}

/// 删除一个已合成的视频：只允许删 `<dataDir>/videos/` 下的 mp4（素材与历史不动）。
#[tauri::command]
fn delete_video(state: tauri::State<'_, AppState>, path: String) -> Result<(), String> {
    let target = video_tools::within_videos(&state.data, &path)?;
    std::fs::remove_file(&target).map_err(|error| format!("删除失败：{error}"))
}

/// 本地媒体桥：提交一个文生视频任务（异步，立刻返回任务 id）。
///
/// 走用户自己的 worker（Muse），不是按条计费的云端模型；桥只收提示词，
/// 所以没有首帧图（图生视频这一版桥不支持）。
#[tauri::command]
fn submit_bridge_video(prompt: String, clips: u32) -> Result<bridge_video::BridgeVideoJob, String> {
    bridge_video::submit(&yz_kernel::resolve_bridge_config(), &prompt, clips)
}

/// SCNet Hygon SVD-XT：以当前镜头关键帧提交图生视频任务。
#[tauri::command]
fn submit_scnet_video(prompt: String, first_image: String) -> Result<scnet_video::ScnetVideoJob, String> {
    scnet_video::submit(
        &yz_kernel::resolve_bridge_config(),
        std::path::Path::new(&first_image),
        &prompt,
    )
}

/// SCNet Hygon Wan2.2 TI2V-5B：提交同时由首帧和动作提示词控制的视频任务。
#[tauri::command]
fn submit_scnet_wan22_video(
    prompt: String,
    negative_prompt: String,
    seed: u32,
    first_image: String,
) -> Result<scnet_video::ScnetVideoJob, String> {
    scnet_video::submit_wan22(
        &yz_kernel::resolve_bridge_config(),
        std::path::Path::new(&first_image),
        &prompt,
        &negative_prompt,
        seed,
    )
}

/// SCNet Hygon Cosmos3 Nano: experimental motion-first I2V, not yet approved for production fidelity.
#[tauri::command]
fn submit_scnet_cosmos3_video(
    prompt: String,
    negative_prompt: String,
    seed: u32,
    first_image: String,
) -> Result<scnet_video::ScnetVideoJob, String> {
    scnet_video::submit_cosmos3(
        &yz_kernel::resolve_bridge_config(),
        std::path::Path::new(&first_image),
        &prompt,
        &negative_prompt,
        seed,
    )
}

/// SCNet Hygon SVD-XT：读取远端 Slurm 状态，完成后将 MP4 落到本地视频库。
#[tauri::command]
fn poll_scnet_video(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<scnet_video::ScnetVideoStatus, String> {
    let videos = state.data.root().join("videos");
    scnet_video::poll(&yz_kernel::resolve_bridge_config(), &videos, &id)
}

/// muse2api 视频服务解析：模型中心里 kind=video 且有密钥的第一组。
/// 优先于本地媒体桥——设置里配了就用它（免费通道，费用标签在前端如实展示）。
pub(crate) fn resolve_muse_video_config(
    root: &std::path::Path,
) -> Option<muse_video::MuseVideoConfig> {
    if let (Ok(url), Ok(key)) = (
        std::env::var("YC_MUSE_VIDEO_URL"),
        std::env::var("YC_MUSE_VIDEO_KEY"),
    ) {
        let u = url.trim().to_owned();
        let k = key.trim().to_owned();
        if !u.is_empty() && !k.is_empty() {
            let label = std::env::var("YC_MUSE_VIDEO_LABEL")
                .ok()
                .map(|s| s.trim().to_owned())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "muse2api".to_owned());
            let model = std::env::var("YC_MUSE_VIDEO_MODEL")
                .ok()
                .map(|s| s.trim().to_owned())
                .unwrap_or_default();
            return Some(muse_video::MuseVideoConfig {
                provider_id: Some("env:muse".to_owned()),
                base_url: u,
                model,
                key: k,
                label,
            });
        }
    }
    models::video_service_record(root).map(|rec| muse_video::MuseVideoConfig {
        provider_id: Some(rec.id),
        base_url: rec.base_url,
        model: rec.model,
        key: rec.key,
        label: rec.label,
    })
}

/// 按原始 Provider ID 精准回查 muse/OpenAI 兼容视频配置（供运行中任务轮询/取消/断点下载，切换默认服务绝不串线）。
pub(crate) fn resolve_muse_video_config_by_id(
    root: &std::path::Path,
    provider_id: &str,
) -> Option<muse_video::MuseVideoConfig> {
    let pid = provider_id.trim();
    if pid.is_empty() {
        return None;
    }
    if pid == "env:muse" {
        if let (Ok(url), Ok(key)) = (
            std::env::var("YC_MUSE_VIDEO_URL"),
            std::env::var("YC_MUSE_VIDEO_KEY"),
        ) {
            let u = url.trim().to_owned();
            let k = key.trim().to_owned();
            if !u.is_empty() && !k.is_empty() {
                let label = std::env::var("YC_MUSE_VIDEO_LABEL")
                    .ok()
                    .map(|s| s.trim().to_owned())
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| "muse2api".to_owned());
                let model = std::env::var("YC_MUSE_VIDEO_MODEL")
                    .ok()
                    .map(|s| s.trim().to_owned())
                    .unwrap_or_default();
                return Some(muse_video::MuseVideoConfig {
                    provider_id: Some("env:muse".to_owned()),
                    base_url: u,
                    model,
                    key: k,
                    label,
                });
            }
        }
        return None;
    }
    models::video_service_by_id(root, pid).map(|rec| muse_video::MuseVideoConfig {
        provider_id: Some(rec.id),
        base_url: rec.base_url,
        model: rec.model,
        key: rec.key,
        label: rec.label,
    })
}

/// muse2api：提交文生/图生视频任务（异步，返回任务 id）。
#[tauri::command]
fn submit_muse_video(
    state: tauri::State<'_, AppState>,
    prompt: String,
    duration: u32,
    landscape: bool,
    first_image: Option<String>,
) -> Result<muse_video::MuseVideoJob, String> {
    let config = resolve_muse_video_config(&state.data.root()).ok_or_else(|| {
        "还没有配置视频服务：模型中心 → 添加一个「视频生成」类型的服务".to_owned()
    })?;
    let first = first_image.as_deref().map(std::path::Path::new);
    muse_video::submit(&config, &prompt, duration, landscape, first)
}

/// muse2api：查视频任务状态；完成时下载到 `<dataDir>/videos/`。
#[tauri::command]
fn poll_muse_video(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<muse_video::MuseVideoStatus, String> {
    let videos = state.data.root().join("videos");
    let config = resolve_muse_video_config(&state.data.root()).ok_or_else(|| {
        "还没有配置视频服务：模型中心 → 添加一个「视频生成」类型的服务".to_owned()
    })?;
    muse_video::poll(&config, &videos, &id)
}

/// 本地媒体桥：查视频任务状态；完成时把成品下载到 `<dataDir>/videos/` 并给本地路径。
#[tauri::command]
fn poll_bridge_video(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<bridge_video::BridgeVideoStatus, String> {
    let videos = state.data.root().join("videos");
    bridge_video::poll(&yz_kernel::resolve_bridge_config(), &videos, &id)
}

#[tauri::command]
fn read_document(
    state: tauri::State<'_, AppState>,
    path: Option<String>,
    grant: Option<u64>,
) -> Result<String, String> {
    read_document_with_root(&state.data.root(), path.as_deref(), grant)
}

/// 拉片：把一条真实视频变成拉片数据（本机 ffmpeg 自动切镜 + 每镜取帧）。
///
/// 只产出可测量的部分（镜号/入出点/时长/帧图），需要看图复核的字段留空——
/// 分析文案是人工看图复核的产物，这里不编。
#[tauri::command]
fn analyze_lapian_video(
    state: tauri::State<'_, AppState>,
    video: String,
    threshold: Option<f64>,
    video_grant: Option<u64>,
) -> Result<serde_json::Value, String> {
    let out_root = state.data.root().join("lapian");
    let video = match video_grant {
        Some(id) => authorized_source_path(Some(id), &video)?,
        None => check_read_source_path(state.data.root(), &video, SourceKind::Video)?,
    };
    lapian_analyze::analyze(&video, &out_root, threshold)
}

/// 读取本地文本文件（画布文档 / 创作台轮次）。不存在时返回 Ok(None)。
/// 白名单：只允许数据目录内的路径（先规范化的 path，再谈前缀）。
/// 页面里出现过的读路径全部是 `dataDir\boards\*` 与 `dataDir\studio\*`；
/// 被注入的渲染进程拿这个命令读 ~/.ssh、浏览器 Cookie 之类是不可能的了。
#[tauri::command]
fn read_text(state: tauri::State<'_, AppState>, path: String) -> Result<Option<String>, String> {
    let target = within_data_root(state.data.root(), &path)?;
    match std::fs::read_to_string(&target) {
        Ok(text) => Ok(Some(text)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!("读取失败：{error}")),
    }
}

/// 写路径允许「数据目录内」或「导出对话框选出来的用户路径」。
/// 导出目标来自原生 save dialog（用户当场点的），无法在 Rust 侧区分「刚选的」与
/// 「伪造的」，所以写成白名单 + 扩展名 + 系统目录三重收束：
/// - 规范化后比较，杜绝 `..\` 绕过；
/// - 数据目录内是本应用自己的账（画布 / 轮次 / .bak），只要求仍在 root 内；
/// - root 之外只允许本应用会导出的类型：json / md / csv / txt / png，
///   以及引擎批量导出的 html / diff（report.html、workspace.diff）；
///   且 Windows\系统目录直接拒绝。
/// 仍拦不住「导出到用户主目录一个 foo.json」这种写位；这是保留的已知边界，
/// 要彻底堵住得让对话框也走 Rust（记录在 docs/HARNESS-INTEGRATION.md）。
// 文件授权句柄与路径读写白名单已迁至 `crate::file_grants`。

/// Rust 端原生保存对话框：选出目标文件后只返回一次性授权句柄，不回传路径。
/// 返回 None = 用户取消。
#[tauri::command]
fn request_save_grant(
    app: tauri::AppHandle,
    default_name: Option<String>,
) -> Result<Option<u64>, String> {
    use tauri_plugin_dialog::DialogExt;
    let mut builder = app.dialog().file();
    if let Some(name) = default_name.filter(|v| !v.trim().is_empty()) {
        builder = builder.set_file_name(name.trim());
    }
    let picked = builder.blocking_save_file();
    Ok(picked.and_then(|file| match file.into_path() {
        Ok(path) => Some(grant_file(path)),
        Err(error) => {
            eprintln!("保存对话框路径解析失败：{error}");
            None
        }
    }))
}

/// Rust 端原生打开对话框：同上，只回授权句柄。`extensions` 为空表示不过滤。
#[tauri::command]
fn request_open_grant(
    app: tauri::AppHandle,
    extensions: Option<Vec<String>>,
) -> Result<Option<u64>, String> {
    use tauri_plugin_dialog::DialogExt;
    let mut builder = app.dialog().file();
    if let Some(list) = extensions.filter(|v| !v.is_empty()) {
        let exts: Vec<&str> = list.iter().map(|s| s.as_str()).collect();
        builder = builder.add_filter("文件", &exts);
    }
    let picked = builder.blocking_pick_file();
    Ok(picked.and_then(|file| match file.into_path() {
        Ok(path) => Some(grant_file(path)),
        Err(error) => {
            eprintln!("打开对话框路径解析失败：{error}");
            None
        }
    }))
}

/// 列出 `<dataDir>/boards/` 下的画布文档名（不含扩展名），按名字排序。
#[tauri::command]
fn list_boards(state: tauri::State<'_, AppState>) -> Result<Vec<String>, String> {
    let dir = state.data.root().join("boards");
    if !dir.is_dir() {
        return Ok(Vec::new());
    }
    let mut names: Vec<String> = std::fs::read_dir(&dir)
        .map_err(|e| format!("读 boards 目录失败：{e}"))?
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            if path.extension().and_then(|x| x.to_str()) == Some("json") {
                path.file_stem().and_then(|x| x.to_str()).map(str::to_owned)
            } else {
                None
            }
        })
        .collect();
    names.sort();
    Ok(names)
}

/// 把文本写到用户选的路径（评估报告导出 / 画布文档 / 轮次账本）。父目录不存在时先建。
#[tauri::command]
fn write_text(state: tauri::State<'_, AppState>, path: String, text: String) -> Result<(), String> {
    let target = check_write_path(state.data.root(), &path)?;
    if let Some(parent) = target.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent).map_err(|error| format!("创建目录失败：{error}"))?;
        }
    }
    write_text_atomic(&target, &text).map_err(|error| format!("写入失败：{error}"))
}

/// 原子写文本：先写同目录唯一 `.tmp` 再 rename 替换。
///
/// 直接 `fs::write` 半路崩溃/断电会留下被截断的 json（资产库、模板、设置都吃这个亏）。
/// 同目录 rename 在同一卷上是原子替换；Windows 上 `ReplaceFileW` 不存在「先删旧目标」的窗口 ——
/// 旧实现先 `remove_file(target)` 再 rename，两步之间崩溃/被杀会让目标**彻底消失**（数据丢失）。
/// 这里改为：
/// 1. tmp 文件名带 uuid，两个并发写不再互踩同一个 tmp；
/// 2. 写完 flush + sync_all，掉电时 tmp 要么完整要么不存在；
/// 3. Windows 用 `ReplaceFileW` 原子替换已存在目标，不存在则直接 rename；
/// 4. 替换失败时把完整 tmp 复制成 `<target>.recover` 兜底，再如实报错 —— 内容不丢。
pub(crate) fn write_text_atomic(target: &std::path::Path, text: &str) -> std::io::Result<()> {
    use std::io::Write;
    let ext = target
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("json");
    let tmp = target.with_extension(format!("{}.{}.tmp", ext, uuid::Uuid::new_v4().simple()));

    let write_result = (|| -> std::io::Result<()> {
        let mut file = std::fs::File::create(&tmp)?;
        file.write_all(text.as_bytes())?;
        file.flush()?;
        file.sync_all()?;
        drop(file);

        #[cfg(windows)]
        if target.exists() {
            match replace_file_windows(&tmp, target) {
                Ok(()) => return Ok(()),
                Err(replace_error) => {
                    // 部分环境（沙箱/受限令牌）会拒绝 ReplaceFileW 请求的额外访问权限，
                    // 但允许走 MoveFileEx。退回 `std::fs::rename`（Windows 上即
                    // MoveFileExW + MOVEFILE_REPLACE_EXISTING）：目标要么原样保留、
                    // 要么被完整替换，同样没有「先删后改名」的丢失窗口。
                    // rename 再失败才走外层的 .recover 兜底，如实上报最初的错误。
                    if std::fs::rename(&tmp, target).is_ok() {
                        return Ok(());
                    }
                    return Err(replace_error);
                }
            }
        }
        std::fs::rename(&tmp, target)
    })();

    match write_result {
        Ok(()) => Ok(()),
        Err(error) => {
            // 尽力抢救：把写好的 tmp 复制成 .recover，绝不静默丢内容。
            let recover = target.with_extension(format!("{ext}.recover"));
            let recovered = std::fs::copy(&tmp, &recover).is_ok();
            let _ = std::fs::remove_file(&tmp);
            if recovered {
                eprintln!(
                    "[yuncai] write_text_atomic: replace failed ({error}); full content saved to {}",
                    recover.display()
                );
            }
            Err(error)
        }
    }
}

#[cfg(windows)]
fn replace_file_windows(tmp: &std::path::Path, target: &std::path::Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{REPLACEFILE_WRITE_THROUGH, ReplaceFileW};
    let to_wide = |p: &std::path::Path| -> Vec<u16> {
        p.as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    };
    let tmp_wide = to_wide(tmp);
    let target_wide = to_wide(target);
    // WRITE_THROUGH：替换落盘才返回。不设备份文件（失败路径已有 .recover 兜底，避免 .bak 堆积）。
    let ok = unsafe {
        ReplaceFileW(
            target_wide.as_ptr(),
            tmp_wide.as_ptr(),
            std::ptr::null(),
            REPLACEFILE_WRITE_THROUGH,
            std::ptr::null(),
            std::ptr::null(),
        )
    };
    if ok != 0 {
        Ok(())
    } else {
        Err(std::io::Error::last_os_error())
    }
}
/// 列出一个目录下受支持的图片（「更换图片」用系统对话框时会走这个兜底）。
#[tauri::command]
fn app_version() -> String {
    env!("CARGO_PKG_VERSION").to_owned()
}

/// 本地提示词（收藏快照 + 自建条目）。
#[tauri::command]
fn local_prompts(state: tauri::State<'_, AppState>) -> serde_json::Value {
    local_prompts::state(state.data.root())
}

#[tauri::command]
fn toggle_prompt_favorite(
    state: tauri::State<'_, AppState>,
    entry: local_prompts::LocalPrompt,
) -> Result<serde_json::Value, String> {
    local_prompts::toggle_favorite(state.data.root(), entry)
}

#[tauri::command]
fn save_local_prompt(
    state: tauri::State<'_, AppState>,
    entry: local_prompts::LocalPrompt,
) -> Result<serde_json::Value, String> {
    local_prompts::upsert_custom(state.data.root(), entry)
}

#[tauri::command]
fn delete_local_prompt(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<serde_json::Value, String> {
    local_prompts::delete(state.data.root(), &id)
}

#[tauri::command]
fn image_inspirations(state: tauri::State<'_, AppState>) -> serde_json::Value {
    image_inspirations::list(state.data.root())
}

#[tauri::command]
fn save_image_inspiration(
    state: tauri::State<'_, AppState>,
    entry: image_inspirations::ImageInspiration,
) -> Result<serde_json::Value, String> {
    image_inspirations::upsert(state.data.root(), entry)
}

#[tauri::command]
fn delete_image_inspiration(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<serde_json::Value, String> {
    image_inspirations::delete(state.data.root(), &id)
}

#[tauri::command]
async fn reverse_image_inspiration_prompt(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<serde_json::Value, String> {
    let root = state.data.root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || image_inspirations::reverse_prompt_for_entry(&root, &id))
        .await
        .map_err(|e| format!("反推任务失败：{e}"))?
}

#[tauri::command]
fn creator_assets_status(state: tauri::State<'_, AppState>) -> serde_json::Value {
    creator_assets::assets_status(state.data.root())
}

#[tauri::command]
fn set_creator_assets_dir(
    state: tauri::State<'_, AppState>,
    dir: String,
) -> Result<serde_json::Value, String> {
    creator_assets::set_assets_dir(state.data.root(), &dir)
}

#[tauri::command]
async fn search_creator_topics(
    state: tauri::State<'_, AppState>,
    text: String,
    category: Option<String>,
    offset: usize,
    limit: usize,
) -> Result<creator_assets::PagedCreatorResult<creator_assets::CreatorTopicItem>, String> {
    let root = state.data.root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        creator_assets::search_topics(&root, &text, category.as_deref(), offset, limit)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn search_creator_lowfans(
    state: tauri::State<'_, AppState>,
    text: String,
    category: Option<String>,
    offset: usize,
    limit: usize,
) -> Result<creator_assets::PagedCreatorResult<creator_assets::CreatorLowfanItem>, String> {
    let root = state.data.root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        creator_assets::search_lowfans(&root, &text, category.as_deref(), offset, limit)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn search_creator_images(
    state: tauri::State<'_, AppState>,
    text: String,
    category: Option<String>,
    offset: usize,
    limit: usize,
) -> Result<creator_assets::PagedCreatorResult<creator_assets::CreatorImageItem>, String> {
    let root = state.data.root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        creator_assets::search_images(&root, &text, category.as_deref(), offset, limit)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn list_creator_hotspots(
    state: tauri::State<'_, AppState>,
    platform: Option<String>,
    text: String,
    offset: usize,
    limit: usize,
) -> Result<serde_json::Value, String> {
    let root = state.data.root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        creator_assets::list_hotspots(&root, platform.as_deref(), &text, offset, limit)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn gaoren_deai_clean(
    state: tauri::State<'_, AppState>,
    content: String,
    use_model: Option<bool>,
    model: Option<String>,
) -> Result<creator_assets::GaorenDeaiResult, String> {
    let root = state.data.root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        Ok::<_, String>(creator_assets::gaoren_deai_clean(
            &root,
            &content,
            use_model.unwrap_or(false),
            model.as_deref(),
        ))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn wechat_article_list(state: tauri::State<'_, AppState>) -> serde_json::Value {
    creator_assets::wechat_article_list(state.data.root())
}

#[tauri::command]
fn wechat_article_save(
    state: tauri::State<'_, AppState>,
    record: creator_assets::WechatArticleRecord,
    revision_label: Option<String>,
) -> Result<serde_json::Value, String> {
    creator_assets::wechat_article_save(state.data.root(), record, revision_label.as_deref())
}

#[tauri::command]
fn wechat_article_delete(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<serde_json::Value, String> {
    creator_assets::wechat_article_delete(state.data.root(), &id)
}

#[tauri::command]
fn export_wechat_markdown(
    state: tauri::State<'_, AppState>,
    title: String,
    summary: String,
    body: String,
) -> Result<serde_json::Value, String> {
    creator_assets::export_wechat_markdown(state.data.root(), &title, &summary, &body)
}

#[tauri::command]
async fn refresh_creator_hotspots(
    state: tauri::State<'_, AppState>,
    base_url: Option<String>,
) -> Result<serde_json::Value, String> {
    let root = state.data.root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        Ok::<_, String>(creator_assets::refresh_hotspots(&root, base_url.as_deref()))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn baoyu_wechat_status(state: tauri::State<'_, AppState>) -> serde_json::Value {
    creator_assets::baoyu_wechat_status(state.data.root())
}

#[tauri::command]
fn save_baoyu_wechat_credentials(
    state: tauri::State<'_, AppState>,
    app_id: String,
    app_secret: String,
) -> Result<serde_json::Value, String> {
    creator_assets::save_baoyu_wechat_credentials(state.data.root(), &app_id, &app_secret)
}

#[tauri::command]
async fn web_search_creator(query: String) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || Ok::<_, String>(creator_assets::web_search_creator(&query)))
        .await
        .map_err(|e| e.to_string())?
}

/// 调用本地/内网去 AI 味微调模型服务（默认 172.168.10.160:18760 ronghua 模型）对口播稿或文章进行去 AI 味精修。
#[tauri::command]
async fn creator_deslop_text(
    text: String,
    mode: Option<String>,
    endpoint: Option<String>,
) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        dsh_bridge::creator_deslop_text_blocking(&text, mode.as_deref(), endpoint.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 探活 160 去 AI 味服务状态（供 BYOS 能力槽位状态条显示）。
#[tauri::command]
async fn creator_deslop_health(endpoint: Option<String>) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        Ok::<_, String>(dsh_bridge::creator_deslop_health_blocking(endpoint.as_deref()))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 分镜级口播音频拼接 + 真实 ffprobe 时长测量（0ms 音画对齐核心命令）。
#[tauri::command]
async fn concat_voiceover_segments(
    state: tauri::State<'_, AppState>,
    segments: Vec<String>,
) -> Result<video_tools::ConcatVoiceoverResult, String> {
    let data = state.data.clone();
    tauri::async_runtime::spawn_blocking(move || video_tools::concat_voiceover_segments(&data, &segments))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn push_wechat_draft(
    state: tauri::State<'_, AppState>,
    title: String,
    summary: String,
    body: String,
    mode: String,
    theme: Option<String>,
    article_type: Option<String>,
    image_paths: Option<Vec<String>>,
) -> Result<serde_json::Value, String> {
    let root = state.data.root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        creator_assets::push_wechat_draft(
            &root,
            &title,
            &summary,
            &body,
            &mode,
            theme.as_deref().unwrap_or("grace"),
            article_type.as_deref().unwrap_or("news"),
            image_paths.as_deref().unwrap_or(&[]),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

/// SSRF-safe public article HTML fetcher for WeChat reference theme learning (`learn_theme`).
#[tauri::command]
async fn editorial_fetch_article_html(url: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || creator_assets::fetch_article_html(&url))
        .await
        .map_err(|e| format!("抓取线程异常：{}", e))?
}

/// 拉取某组服务的模型目录（表单未保存也能试）。
#[tauri::command]
fn fetch_model_catalog(base_url: String, key: String) -> Result<serde_json::Value, String> {
    models::catalog(&base_url, &key)
}

/// 模型服务列表（多组 base URL + 模型；密钥只标 hasKey）。
#[tauri::command]
fn model_providers(state: tauri::State<'_, AppState>) -> serde_json::Value {
    models::state(state.data.root())
}

/// 指定出图用哪一组模型服务（必须是图片类）。
#[tauri::command]
fn set_image_provider(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<serde_json::Value, String> {
    models::set_image_provider(state.data.root(), &id)
}

/// 指定视频生成使用的模型服务（必须是视频类）。
#[tauri::command]
fn set_video_provider(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<serde_json::Value, String> {
    models::set_video_provider(state.data.root(), &id)
}

/** 从 URL 里取 host[:port]，用于「当前出图服务」的展示（解析失败就原样返回）。 */
fn host_of(url: &str) -> String {
    url.split("://")
        .nth(1)
        .unwrap_or(url)
        .split('/')
        .next()
        .unwrap_or(url)
        .to_owned()
}
/// 出图 provider 链：模型中心的图片服务（有密钥）> 设置里的火山方舟 > 媒体桥 > 演示。
///
/// ⚠️ 零费用验证/改地址时注意：**只要模型中心有「图片」服务且有密钥，就用它**，
/// `settings.json` 的 `volcUrl` 根本不参与（2026-11-16 因此误打真上游一次，见 RISK R22）。
fn active_image_provider(root: &std::path::Path) -> Box<dyn yz_kernel::ImageProvider> {
    active_image_provider_for(root, None)
}

fn active_image_provider_for(
    root: &std::path::Path,
    preferred_id: Option<&str>,
) -> Box<dyn yz_kernel::ImageProvider> {
    // 显式演练开关优先于一切配置（含模型中心里的图片服务）：
    // 见 RISK R22 —— 之前"以为在演练"却打了真上游，扣了两次费。
    if matches!(
        std::env::var("YZ_FORCE_MOCK").as_deref(),
        Ok("1") | Ok("true")
    ) {
        return Box::new(yz_kernel::MockImageProvider);
    }
    // 设置页里勾了「演练模式」就只用本地假实现 —— 这是用户显式选择，优先级高于一切配置。
    if provider_mode::is_mock(root) {
        return Box::new(yz_kernel::MockImageProvider);
    }
    if let Some((label, base_url, model, key)) = models::image_service_for(root, preferred_id) {
        return Box::new(yz_kernel::OpenAiImageProvider::new(
            &label, &base_url, &model, &key,
        ));
    }
    yz_kernel::active_provider()
}

/// 资源图库索引（衣服 / 姿势 / 人物…）。前端只拿结构化数据，不去碰外链（CSP 也不允许）。
#[tauri::command]
async fn resource_index() -> Result<Vec<resources::ResourceEntry>, String> {
    tauri::async_runtime::spawn_blocking(|| resources::fetch_index(&yz_kernel::api_base_url()))
    .await
    .map_err(|error| format!("索引任务失败：{error}"))?
}

/// 下载一张资源图到资产目录，返回本地路径（之后走 convertFileSrc 显示）。
/// 读一份项目文档（.md）：返回原文，界面按纯文本展示。
#[tauri::command]
async fn resource_fetch_text(relative: String) -> Result<String, String> {
    let base = yz_kernel::api_base_url();
    tauri::async_runtime::spawn_blocking(move || resources::fetch_text(&base, &relative))
        .await
        .map_err(|error| format!("文档任务失败：{error}"))?
}

/// 知识库检索（AKOS 一期）：文档页搜索框与 Agent knowledgeSearch 共用这条 Rust 通道
/// （前端 CSP 的 connect-src 不含外域，搜索不能直接 fetch yuncai.site）。
#[tauri::command]
async fn knowledge_search(
    query: String,
    limit: Option<usize>,
) -> Result<Vec<resources::KnowledgeHit>, String> {
    let base = yz_kernel::api_base_url();
    tauri::async_runtime::spawn_blocking(move || {
        resources::fetch_knowledge_search(&base, &query, limit.unwrap_or(10))
    })
    .await
    .map_err(|error| format!("知识库检索任务失败：{error}"))?
}
#[tauri::command]
async fn resource_fetch_image(
    state: tauri::State<'_, AppState>,
    relative: String,
) -> Result<String, String> {
    // 先把路径取成 owned，再进 spawn_blocking（State 的借用不能跨线程）。
    let assets = state.data.root().join("assets");
    let base = yz_kernel::api_base_url();
    tauri::async_runtime::spawn_blocking(move || {
        resources::fetch_image(&base, &relative, &assets)
            .map(|path| path.to_string_lossy().to_string())
    })
    .await
    .map_err(|error| format!("下载任务失败：{error}"))?
}
#[tauri::command]
fn save_model_provider(
    state: tauri::State<'_, AppState>,
    id: Option<String>,
    name: String,
    base_url: String,
    model: String,
    kind: String,
    provider: String,
    key: Option<String>,
    make_default: bool,
    // 朗读模型（可选）：不传 = 保持原值。
    model_tts: Option<String>,
) -> Result<serde_json::Value, String> {
    models::save(
        state.data.root(),
        id,
        name,
        base_url,
        model,
        provider,
        kind,
        key,
        make_default,
        model_tts,
    )
}

#[tauri::command]
fn delete_model_provider(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<serde_json::Value, String> {
    models::delete(state.data.root(), &id)
}

#[tauri::command]
fn set_default_model_provider(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<serde_json::Value, String> {
    models::set_default(state.data.root(), &id)
}

#[tauri::command]
fn test_model_provider(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<serde_json::Value, String> {
    models::test(state.data.root(), &id)
}
/// 火山方舟（Ark）配置状态：只回是否已配置、模型、基址，**不回密钥**。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct VolcengineState {
    configured: bool,
    model: String,
    url: String,
}

#[tauri::command]
fn volcengine_state() -> VolcengineState {
    let cfg = yz_kernel::VolcengineConfig::resolve();
    VolcengineState {
        configured: cfg.is_configured(),
        model: cfg.model,
        url: cfg.url,
    }
}

/// 保存火山方舟配置：密钥进 Windows 凭据管理器，模型/基址进 settings.json。
#[tauri::command]
fn save_volcengine(key: String, model: String, url: String) -> Result<VolcengineState, String> {
    yz_kernel::save_volcengine_config(&key, &model, &url)?;
    Ok(volcengine_state())
}

#[tauri::command]
fn clear_volcengine() -> Result<VolcengineState, String> {
    yz_kernel::delete_volcengine_config()?;
    Ok(volcengine_state())
}
/// 模型网关代理状态（8402）。引擎已进程内化，不再有 harness 服务端口概念。
#[tauri::command]
fn gateway_status(service: tauri::State<'_, harness::GatewayService>) -> harness::GatewayStatus {
    service.status_now()
}

/// 需要时拉起模型网关代理（8402 已开就不动；只收自己起的）。
#[tauri::command]
fn gateway_ensure(
    service: tauri::State<'_, harness::GatewayService>,
    app: tauri::AppHandle,
) -> harness::GatewayStatus {
    // 引擎资源目录（scripts/probe/proxy_usage.py 所在）由 engine.rs 解析
    let dir = engine::engine_dir_of(&app);
    service.ensure(dir.as_deref())
}
#[tauri::command]
fn open_path(path: String) -> Result<(), String> {
    open_in_system(&path)
}

/// 打开本地路径的系统入口。
///
/// **不能**用 `cmd /c start "" <path>`：`path` 会再被 cmd.exe 解析一遍，
/// 路径里带 `&`、`|`、`^`、`%VAR%` 就能拼出第二条命令
/// （例如从压缩包解出的文件名 `报告&calc.txt`）。Rust 的 `.args()` 只防住第一层，
/// 挡不住 cmd 自己的二次解析。
///
/// 这里改用 `explorer.exe`：它是 Win32 程序，参数直接进 `CommandLineToArgvW`，
/// 没有 shell 参与，`&` 只是个普通字符。同时只放行「绝对路径 + 真实存在 + 无控制字符」。
#[cfg(windows)]
fn open_in_system(path: &str) -> Result<(), String> {
    let target = std::path::Path::new(path);
    if !target.is_absolute() {
        return Err("只能打开绝对路径".to_owned());
    }
    if path.chars().any(|ch| ch.is_control()) {
        return Err("路径里有不可见字符，已拒绝打开".to_owned());
    }
    if !target.exists() {
        return Err("这个路径不存在（可能已被移动或删除）".to_owned());
    }
    std::process::Command::new("explorer")
        .arg(path)
        .spawn()
        .map(|_| ())
        .map_err(|error| error.to_string())
}

#[cfg(not(windows))]
fn open_in_system(path: &str) -> Result<(), String> {
    let target = std::path::Path::new(path);
    if !target.is_absolute() {
        return Err("只能打开绝对路径".to_owned());
    }
    if path.chars().any(|ch| ch.is_control()) {
        return Err("路径里有不可见字符，已拒绝打开".to_owned());
    }
    if !target.exists() {
        return Err("这个路径不存在（可能已被移动或删除）".to_owned());
    }
    std::process::Command::new("xdg-open")
        .arg(path)
        .spawn()
        .map(|_| ())
        .map_err(|error| error.to_string())
}

// ── 提示词库 ──────────────────────────────────────────────────────────

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PromptView {
    id: String,
    title: String,
    category: String,
    prompt: String,
    source: String,
    /// 封面图地址（服务端 coverUrl）；空串表示这条没有图。
    cover_url: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PromptPageView {
    total: usize,
    categories: Vec<CategoryView>,
    items: Vec<PromptView>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CategoryView {
    name: String,
    count: usize,
}

/// 搜索提示词库。走 `spawn_blocking`：ureq 是阻塞请求，不能占着 WebView 线程。
#[tauri::command]
async fn search_prompts(
    text: String,
    category: Option<String>,
    offset: usize,
    limit: usize,
) -> Result<PromptPageView, String> {
    tauri::async_runtime::spawn_blocking(move || search_prompts_page(text, category, offset, limit))
        .await
        .map_err(|error| error.to_string())?
}

/// Tauri 与本机 HTTP Bridge 共用同一搜索实现，浏览器开发壳不复制提示词鉴权或数据逻辑。
pub(crate) fn search_prompts_page(
    text: String,
    category: Option<String>,
    offset: usize,
    limit: usize,
) -> Result<PromptPageView, String> {
    let config = PromptConfig::resolve();
    if !config.is_configured() {
        return Err("还没有配置提示词库令牌".to_owned());
    }
    let query = PromptQuery {
        text: text.chars().take(200).collect(),
        category: category.map(|value| value.chars().take(100).collect()),
        offset: offset.min(1_000_000),
            limit: limit.clamp(1, 100),
    };
    let page = PromptClient::new(config).fetch(&query)?;
    Ok(PromptPageView {
            total: page.total,
            categories: page
                .categories
                .into_iter()
                .map(|(name, count)| CategoryView { name, count })
                .collect(),
            items: page
                .items
                .into_iter()
                .map(|entry: PromptEntry| PromptView {
                    id: entry.id,
                    title: entry.title,
                    category: entry.category,
                    prompt: entry.prompt,
                    source: entry.source,
                    cover_url: entry.cover_url,
                })
                .collect(),
        })
}

// ── 账号 ──────────────────────────────────────────────────────────────

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AccountState {
    /// 本地有没有令牌
    configured: bool,
    /// 令牌来自哪里：env / credential / none
    origin: String,
}

#[tauri::command]
fn account_state() -> AccountState {
    let config = PromptConfig::resolve();
    AccountState {
        configured: config.is_configured(),
        origin: match config.origin() {
            yz_kernel::TokenOrigin::Env => "env",
            yz_kernel::TokenOrigin::CredentialStore => "credential",
            yz_kernel::TokenOrigin::None => "none",
        }
        .to_owned(),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AuthResult {
    email: String,
}

/// 登录 / 注册：成功后把令牌写进 Windows 凭据管理器，和旧壳共用同一份存储。
#[tauri::command]
async fn auth_authenticate(
    mode: String,
    email: String,
    password: String,
) -> Result<AuthResult, String> {
    let base = yz_kernel::api_base_url();
    let mode = if mode == "register" {
        yz_kernel::AuthMode::Register
    } else {
        yz_kernel::AuthMode::Login
    };
    let session = tauri::async_runtime::spawn_blocking(move || {
        yz_kernel::authenticate(&base, mode, &email, &password)
    })
    .await
    .map_err(|error| error.to_string())??;
    yz_kernel::save_prompt_token(&session.token)?;
    Ok(AuthResult {
        email: session.email,
    })
}

/// 忘记密码第一步：给邮箱发验证码。
#[tauri::command]
async fn auth_forgot(email: String) -> Result<(), String> {
    let base = yz_kernel::api_base_url();
    tauri::async_runtime::spawn_blocking(move || yz_kernel::request_password_code(&base, &email))
    .await
    .map_err(|error| error.to_string())?
}

/// 忘记密码第二步：验证码换新密码，成功后同样落令牌。
#[tauri::command]
async fn auth_reset(email: String, code: String, password: String) -> Result<AuthResult, String> {
    let base = yz_kernel::api_base_url();
    let session = tauri::async_runtime::spawn_blocking(move || {
        yz_kernel::reset_password(&base, &email, &code, &password)
    })
    .await
    .map_err(|error| error.to_string())??;
    yz_kernel::save_prompt_token(&session.token)?;
    Ok(AuthResult {
        email: session.email,
    })
}

// ── DSH 集成与 saiOS 工作台命令 ───────────────────────────────────────

#[tauri::command]
async fn chat_complete_v2(
    state: tauri::State<'_, AppState>,
    messages: Vec<dsh_bridge::ChatMessageInput>,
    provider_id: Option<String>,
    model: Option<String>,
    tier: Option<String>,
    max_tokens: Option<u32>,
    temperature: Option<f32>,
    image_data_urls: Option<Vec<String>>,
) -> Result<dsh_bridge::ChatV2Response, String> {
    let root = state.data.root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        let mut vision_paths: Vec<PathBuf> = Vec::new();
        if let Some(urls) = image_data_urls {
            use base64::Engine as _;
            let thumbs_dir = root.join("thumbs");
            let _ = std::fs::create_dir_all(&thumbs_dir);
            for (idx, data_url) in urls.into_iter().take(2).enumerate() {
                let trimmed = data_url.trim();
                let Some((meta, b64)) = trimmed.split_once(",") else {
                    continue;
                };
                if !meta.starts_with("data:image/") {
                    continue;
                }
                let ext = if meta.contains("png") { "png" } else { "jpg" };
                if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(b64.trim()) {
                    if !bytes.is_empty() && bytes.len() <= 6 * 1024 * 1024 {
                        let tmp = thumbs_dir.join(format!("browser-vision-{idx}.{ext}"));
                        if std::fs::write(&tmp, bytes).is_ok() {
                            vision_paths.push(tmp);
                        }
                    }
                }
            }
        }
        if vision_paths.is_empty() {
            dsh_bridge::chat_complete_v2_blocking_with_tier(
                &root,
                &messages,
                provider_id.as_deref(),
                model.as_deref(),
                tier.as_deref(),
                max_tokens,
                temperature,
            )
        } else {
            dsh_bridge::chat_complete_v2_blocking_with_images_and_tier(
                &root,
                &messages,
                provider_id.as_deref(),
                model.as_deref(),
                tier.as_deref(),
                max_tokens,
                temperature,
                &vision_paths,
            )
        }
    })
    .await
    .map_err(|e| format!("对话任务线程失败：{e}"))?
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn gemini_computer_use_step(
    state: tauri::State<'_, AppState>,
    system_prompt: String,
    user_prompt: String,
    screenshot_data_url: Option<String>,
    safety_ack: Option<dsh_bridge::GeminiSafetyAckInput>,
    provider_id: Option<String>,
    model: Option<String>,
    temperature: Option<f32>,
) -> Result<dsh_bridge::GeminiComputerUseResponse, String> {
    let root = state.data.root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        dsh_bridge::gemini_computer_use_blocking(
            &root,
            &system_prompt,
            &user_prompt,
            screenshot_data_url.as_deref(),
            safety_ack.as_ref(),
            provider_id.as_deref(),
            model.as_deref(),
            temperature,
        )
    })
    .await
    .map_err(|e| format!("Gemini Computer Use 任务线程失败：{e}"))?
}

#[tauri::command]
async fn system_metrics(state: tauri::State<'_, AppState>) -> Result<serde_json::Value, String> {
    let root = state.data.root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || dsh_bridge::collect_system_metrics(&root))
        .await
        .map_err(|e| format!("采集系统指标失败：{e}"))
}

#[tauri::command]
async fn dsh_status() -> Result<dsh_bridge::DshRuntimeStatus, String> {
    tauri::async_runtime::spawn_blocking(dsh_bridge::collect_dsh_status)
        .await
        .map_err(|e| format!("探测 DSH 状态失败：{e}"))
}

#[tauri::command]
async fn dsh_web_ensure() -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(dsh_bridge::ensure_dsh_web_running)
        .await
        .map_err(|e| format!("启动 DSH Web 失败：{e}"))?
}

#[tauri::command]
fn dsh_skills_list(state: tauri::State<'_, AppState>) -> serde_json::Value {
    dsh_bridge::list_dsh_skills(state.data.root())
}

#[tauri::command]
fn dsh_skill_toggle(
    state: tauri::State<'_, AppState>,
    id: String,
    enabled: bool,
) -> Result<serde_json::Value, String> {
    dsh_bridge::toggle_dsh_skill(state.data.root(), &id, enabled)
}

#[tauri::command]
fn dsh_skill_save(
    state: tauri::State<'_, AppState>,
    slug: String,
    name: String,
    description: String,
    body: String,
) -> Result<serde_json::Value, String> {
    dsh_bridge::save_dsh_skill(state.data.root(), &slug, &name, &description, &body)
}

#[tauri::command]
fn dsh_skill_detail(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<serde_json::Value, String> {
    dsh_bridge::get_dsh_skill_detail(state.data.root(), &id)
}

#[tauri::command]
fn dsh_sessions_list(limit: Option<usize>) -> serde_json::Value {
    dsh_bridge::list_dsh_sessions(limit.unwrap_or(60))
}

#[tauri::command]
async fn dsh_run_agent_turn(
    state: tauri::State<'_, AppState>,
    prompt: String,
    model: Option<String>,
    prefer_sdk_runtime: Option<bool>,
    bot_id: Option<String>,
) -> Result<serde_json::Value, String> {
    let root = state.data.root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        dsh_bridge::run_dsh_agent_turn(
            &root,
            &prompt,
            model.as_deref(),
            prefer_sdk_runtime.unwrap_or(false),
            bot_id.as_deref(),
        )
    })
    .await
    .map_err(|e| format!("DSH 智能体执行失败：{e}"))?
}

#[tauri::command]
fn dsh_mcp_governance(
    state: tauri::State<'_, AppState>,
    engine_state: tauri::State<'_, engine::EmbeddedEngine>,
) -> serde_json::Value {
    let audit = engine_state.engine.tools_audit(None, None, 200);
    dsh_bridge::mcp_governance_state(state.data.root(), Some(&audit))
}

#[tauri::command]
fn dsh_mcp_toggle(
    state: tauri::State<'_, AppState>,
    tool_name: String,
    enabled: bool,
) -> Result<serde_json::Value, String> {
    dsh_bridge::toggle_mcp_tool(state.data.root(), &tool_name, enabled)
}

#[tauri::command]
async fn model_router_overview(
    state: tauri::State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    let root = state.data.root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || dsh_bridge::model_router_overview(&root))
        .await
        .map_err(|e| format!("读取路由总览失败：{e}"))
}

#[tauri::command]
fn model_router_save(
    state: tauri::State<'_, AppState>,
    primary_model: String,
    fallback_chain: Vec<String>,
    strategy: String,
) -> Result<serde_json::Value, String> {
    dsh_bridge::save_router_preferences(state.data.root(), primary_model, fallback_chain, strategy)
}

#[tauri::command]
async fn model_router_probe(
    state: tauri::State<'_, AppState>,
    provider_id: Option<String>,
    model: Option<String>,
    run_chat_ping: Option<bool>,
) -> Result<serde_json::Value, String> {
    let root = state.data.root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        dsh_bridge::probe_model_endpoint(
            &root,
            provider_id.as_deref(),
            model.as_deref(),
            run_chat_ping.unwrap_or(false),
        )
    })
    .await
    .map_err(|e| format!("探活失败：{e}"))?
}

#[tauri::command]
fn saios_dialogue_list(state: tauri::State<'_, AppState>) -> saios_store::DialogueStoreSerialized {
    saios_store::dialogue_list(state.data.root())
}

#[tauri::command]
fn saios_dialogue_create(
    state: tauri::State<'_, AppState>,
    title: Option<String>,
    model: Option<String>,
    agent_id: Option<String>,
) -> Result<serde_json::Value, String> {
    saios_store::dialogue_create_for_agent(
        state.data.root(),
        title.as_deref(),
        model.as_deref(),
        agent_id.as_deref(),
    )
}

#[tauri::command]
fn saios_dialogue_delete(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<serde_json::Value, String> {
    saios_store::dialogue_delete(state.data.root(), &id)
}

#[tauri::command]
fn saios_dialogue_rename(
    state: tauri::State<'_, AppState>,
    id: String,
    title: String,
) -> Result<serde_json::Value, String> {
    saios_store::dialogue_rename(state.data.root(), &id, &title)
}

#[tauri::command]
async fn saios_dialogue_send(
    state: tauri::State<'_, AppState>,
    thread_id: String,
    content: String,
    model: Option<String>,
    provider_id: Option<String>,
    skill_id: Option<String>,
    // clear_skill: true = 明确选了「不挂载」，清除线程技能（Q10 三态）。
    clear_skill: Option<bool>,
    use_knowledge: Option<bool>,
) -> Result<serde_json::Value, String> {
    let root = state.data.root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        // 三态合并：clearSkill 优先；否则 skillId 有值 → 挂载，无值 → 不触碰。
        let skill = if clear_skill.unwrap_or(false) {
            Some("")
        } else {
            skill_id.as_deref()
        };
        saios_store::dialogue_send(
            &root,
            &thread_id,
            &content,
            model.as_deref(),
            provider_id.as_deref(),
            skill,
            use_knowledge.unwrap_or(false),
        )
    })
    .await
    .map_err(|e| format!("对话发送线程失败：{e}"))?
}

#[tauri::command]
fn saios_projects_list(state: tauri::State<'_, AppState>) -> Result<serde_json::Value, String> {
    dialogue_agent::projects_list(state.data.root())
}

#[tauri::command]
fn saios_projects_create(
    state: tauri::State<'_, AppState>,
    name: Option<String>,
) -> Result<serde_json::Value, String> {
    dialogue_agent::projects_create(state.data.root(), name.as_deref())
}

#[tauri::command]
fn saios_projects_rename(
    state: tauri::State<'_, AppState>,
    project_id: String,
    name: String,
) -> Result<serde_json::Value, String> {
    dialogue_agent::projects_rename(state.data.root(), &project_id, &name)
}

#[tauri::command]
fn saios_projects_migrate_local(
    state: tauri::State<'_, AppState>,
    items: Vec<dialogue_agent::ProjectManifestDisk>,
) -> Result<serde_json::Value, String> {
    dialogue_agent::projects_migrate_local(state.data.root(), items)
}

#[tauri::command]
fn saios_dialogue_context_overview(
    state: tauri::State<'_, AppState>,
    project_id: Option<String>,
) -> Result<serde_json::Value, String> {
    dialogue_agent::dialogue_context_overview_checked(state.data.root(), project_id.as_deref())
}

#[tauri::command]
fn saios_dialogue_bind_context(
    state: tauri::State<'_, AppState>,
    thread_id: String,
    project_id: Option<String>,
    work_key: Option<String>,
) -> Result<serde_json::Value, String> {
    dialogue_agent::dialogue_bind_context(
        state.data.root(),
        &thread_id,
        project_id.as_deref(),
        work_key.as_deref(),
    )
}

#[tauri::command]
fn saios_dialogue_bind_selection(
    state: tauri::State<'_, AppState>,
    thread_id: String,
    project_id: String,
    work_key: String,
    layer_id: String,
    mask_path: String,
    prompt: Option<String>,
) -> Result<serde_json::Value, String> {
    dialogue_agent::dialogue_bind_selection(
        state.data.root(),
        &thread_id,
        &project_id,
        &work_key,
        &layer_id,
        &mask_path,
        prompt.as_deref(),
    )
}

#[tauri::command]
fn saios_dialogue_bind_novel_selection(
    state: tauri::State<'_, AppState>,
    thread_id: String,
    project_id: String,
    work_key: String,
    book_id: String,
    chapter_id: String,
    selected_text: String,
) -> Result<serde_json::Value, String> {
    dialogue_agent::dialogue_bind_novel_selection(
        state.data.root(),
        &thread_id,
        &project_id,
        &work_key,
        &book_id,
        &chapter_id,
        &selected_text,
    )
}

#[tauri::command]
fn saios_dialogue_stream_start(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    thread_id: String,
    content: String,
    model: Option<String>,
    provider_id: Option<String>,
    skill_id: Option<String>,
    clear_skill: Option<bool>,
    use_knowledge: Option<bool>,
    project_id: Option<String>,
    work_key: Option<String>,
    attached_images: Option<Vec<String>>,
    idempotency_key: Option<String>,
) -> Result<serde_json::Value, String> {
    let skill_arg = if clear_skill.unwrap_or(false) {
        Some(String::new())
    } else {
        skill_id
    };
    let handle = app.clone();
    let sink: std::sync::Arc<dyn Fn(&dialogue_agent::DialogueStreamEvent) + Send + Sync> =
        std::sync::Arc::new(move |ev| {
            let _ = tauri::Emitter::emit(&handle, "dialogue-stream", ev);
        });
    dialogue_agent::dialogue_agent_send_stream_start_with_images(
        state.data.root(),
        &thread_id,
        &content,
        model.as_deref(),
        provider_id.as_deref(),
        skill_arg.as_deref(),
        use_knowledge.unwrap_or(false),
        project_id.as_deref(),
        work_key.as_deref(),
        attached_images.as_deref().unwrap_or(&[]),
        idempotency_key.as_deref(),
        false,
        Some(sink),
    )
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn saios_dialogue_regenerate(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    thread_id: String,
    model: Option<String>,
    provider_id: Option<String>,
    skill_id: Option<String>,
    clear_skill: Option<bool>,
    use_knowledge: Option<bool>,
    project_id: Option<String>,
    work_key: Option<String>,
    idempotency_key: Option<String>,
) -> Result<serde_json::Value, String> {
    let skill_arg = if clear_skill.unwrap_or(false) {
        Some(String::new())
    } else {
        skill_id
    };
    let handle = app.clone();
    let sink: std::sync::Arc<dyn Fn(&dialogue_agent::DialogueStreamEvent) + Send + Sync> =
        std::sync::Arc::new(move |ev| {
            let _ = tauri::Emitter::emit(&handle, "dialogue-stream", ev);
        });
    dialogue_agent::dialogue_agent_regenerate(
        state.data.root(),
        &thread_id,
        model.as_deref(),
        provider_id.as_deref(),
        skill_arg.as_deref(),
        use_knowledge.unwrap_or(false),
        project_id.as_deref(),
        work_key.as_deref(),
        idempotency_key.as_deref(),
        false,
        Some(sink),
    )
}

#[tauri::command]
fn saios_dialogue_try_image(
    state: tauri::State<'_, AppState>,
    args: dialogue_media::ChatImageSubmitArgs,
) -> Result<serde_json::Value, String> {
    dialogue_media::try_submit_chat_image(&state, args)
}

#[tauri::command]
fn saios_dialogue_sync_media(
    state: tauri::State<'_, AppState>,
    thread_id: Option<String>,
) -> Result<serde_json::Value, String> {
    dialogue_media::sync_dialogue_media(&state, thread_id.as_deref())
}

#[tauri::command]
fn saios_dialogue_set_active_target(
    state: tauri::State<'_, AppState>,
    thread_id: String,
    message_id: Option<String>,
    media_id: Option<String>,
) -> Result<serde_json::Value, String> {
    dialogue_media::set_active_edit_target(
        state.data.root(),
        &thread_id,
        message_id.as_deref(),
        media_id.as_deref(),
    )
}

#[tauri::command]
fn saios_dialogue_try_video(
    state: tauri::State<'_, AppState>,
    args: dialogue_video::ChatVideoSubmitArgs,
) -> Result<serde_json::Value, String> {
    dialogue_video::try_submit_chat_video(&state, args)
}

#[tauri::command]
fn saios_dialogue_cancel_media(
    state: tauri::State<'_, AppState>,
    thread_id: String,
    media_id: String,
) -> Result<serde_json::Value, String> {
    dialogue_video::cancel_dialogue_media(&state, &thread_id, &media_id)
}

#[tauri::command]
fn saios_dialogue_retry_video_download(
    state: tauri::State<'_, AppState>,
    thread_id: String,
    media_id: String,
) -> Result<serde_json::Value, String> {
    dialogue_video::retry_dialogue_video_download(state.data.root(), &thread_id, &media_id)
}

#[tauri::command]
async fn saios_dialogue_try_novel(
    state: tauri::State<'_, AppState>,
    args: dialogue_novel::ChatNovelSubmitArgs,
) -> Result<serde_json::Value, String> {
    let root = state.data.root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || dialogue_novel::try_chat_novel(&root, args))
        .await
        .map_err(|e| format!("对话小说线程失败：{e}"))?
}

#[tauri::command]
fn saios_dialogue_set_active_novel(
    state: tauri::State<'_, AppState>,
    thread_id: String,
    book_id: Option<String>,
    chapter_id: Option<String>,
) -> Result<serde_json::Value, String> {
    dialogue_novel::set_active_novel_target(
        state.data.root(),
        &thread_id,
        book_id.as_deref(),
        chapter_id.as_deref(),
    )
}

#[tauri::command]
async fn saios_dialogue_novel_commit(
    state: tauri::State<'_, AppState>,
    args: dialogue_novel::DialogueNovelCommitArgs,
) -> Result<serde_json::Value, String> {
    let root = state.data.root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        dialogue_novel::commit_dialogue_novel_action(&root, args)
    })
    .await
    .map_err(|e| format!("对话小说落盘线程失败：{e}"))?
}

#[tauri::command]
async fn saios_novel_deconstruct(
    state: tauri::State<'_, AppState>,
    title: Option<String>,
    source_kind: Option<String>,
    raw_text: String,
    model: Option<String>,
) -> Result<serde_json::Value, String> {
    let root = state.data.root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        dialogue_novel::deconstruct_novel_text(
            &root,
            title.as_deref(),
            source_kind.as_deref(),
            &raw_text,
            model.as_deref(),
        )
    })
    .await
    .map_err(|e| format!("智能拆书线程失败：{e}"))?
}

#[tauri::command]
fn saios_novel_templates_list(state: tauri::State<'_, AppState>) -> serde_json::Value {
    dialogue_novel::list_novel_templates(state.data.root())
}

#[tauri::command]
fn saios_novel_template_delete(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<serde_json::Value, String> {
    dialogue_novel::delete_novel_template(state.data.root(), &id)
}

#[tauri::command]
async fn saios_novel_template_create_book(
    state: tauri::State<'_, AppState>,
    template_id: String,
    new_title: String,
    new_premise: String,
    thread_id: Option<String>,
    model: Option<String>,
) -> Result<serde_json::Value, String> {
    let root = state.data.root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        dialogue_novel::create_book_from_template(
            &root,
            &template_id,
            &new_title,
            &new_premise,
            thread_id.as_deref(),
            model.as_deref(),
        )
    })
    .await
    .map_err(|e| format!("模板开书线程失败：{e}"))?
}

#[tauri::command]
async fn saios_novel_to_script(
    state: tauri::State<'_, AppState>,
    book_id: String,
    chapter_id: String,
    target_duration_secs: Option<u32>,
    style_hint: Option<String>,
    model: Option<String>,
) -> Result<serde_json::Value, String> {
    let root = state.data.root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        dialogue_novel::novel_chapter_to_script(
            &root,
            &book_id,
            &chapter_id,
            target_duration_secs,
            style_hint.as_deref(),
            model.as_deref(),
        )
    })
    .await
    .map_err(|e| format!("小说转剧本线程失败：{e}"))?
}

#[tauri::command]
fn saios_dialogue_stream_poll(stream_id: String, since_seq: Option<u64>) -> serde_json::Value {
    dialogue_agent::dialogue_agent_send_stream_poll(&stream_id, since_seq.unwrap_or(0))
}

#[tauri::command]
fn saios_dialogue_stream_stop(stream_id: String) -> Result<serde_json::Value, String> {
    dialogue_agent::dialogue_agent_send_stream_stop(&stream_id)
}

#[tauri::command]
fn saios_dialogue_streams_active(thread_id: Option<String>) -> serde_json::Value {
    dialogue_agent::dialogue_agent_streams_active(thread_id.as_deref())
}

#[tauri::command]
async fn saios_dialogue_agent_send(
    state: tauri::State<'_, AppState>,
    thread_id: String,
    content: String,
    model: Option<String>,
    provider_id: Option<String>,
    skill_id: Option<String>,
    clear_skill: Option<bool>,
    use_knowledge: Option<bool>,
    project_id: Option<String>,
    work_key: Option<String>,
    idempotency_key: Option<String>,
) -> Result<serde_json::Value, String> {
    let root = state.data.root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        let skill = if clear_skill.unwrap_or(false) {
            Some("")
        } else {
            skill_id.as_deref()
        };
        dialogue_agent::dialogue_agent_send(
            &root,
            &thread_id,
            &content,
            model.as_deref(),
            provider_id.as_deref(),
            skill,
            use_knowledge.unwrap_or(false),
            project_id.as_deref(),
            work_key.as_deref(),
            idempotency_key.as_deref(),
            false,
        )
    })
    .await
    .map_err(|e| format!("对话智能体线程失败：{e}"))?
}

#[tauri::command]
fn saios_dialogue_resolve_approval(
    state: tauri::State<'_, AppState>,
    ticket_id: String,
    approved: bool,
) -> Result<serde_json::Value, String> {
    dialogue_agent::dialogue_resolve_approval_with_app(
        Some(&state),
        state.data.root(),
        &ticket_id,
        approved,
    )
}

#[tauri::command]
fn saios_dialogue_cancel_run(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    run_id: String,
) -> Result<serde_json::Value, String> {
    let res =
        dialogue_agent::dialogue_cancel_run_with_app(Some(&state), state.data.root(), &run_id)?;
    if let (Some(eng), Some(hdir)) = (
        app.try_state::<engine::EmbeddedEngine>(),
        res.get("run")
            .and_then(|r| r.get("harnessRunDir"))
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty()),
    ) {
        eng.engine
            .cancel(serde_json::json!({ "dir": hdir }))
            .map_err(|e| format!("Harness 取消请求失败，当前状态为待对账：{e}"))?;
    }
    Ok(res)
}

#[tauri::command]
fn saios_dialogue_resume_run(
    state: tauri::State<'_, AppState>,
    run_id: String,
) -> Result<serde_json::Value, String> {
    dialogue_agent::dialogue_resume_run(state.data.root(), &run_id)
}

#[tauri::command]
fn saios_dialogue_task_resume(
    state: tauri::State<'_, AppState>,
    run_id: String,
) -> Result<serde_json::Value, String> {
    dialogue_agent::dialogue_task_resume(state.data.root(), &run_id)
}

#[tauri::command]
fn saios_dialogue_task_cancel(
    state: tauri::State<'_, AppState>,
    run_id: String,
) -> Result<serde_json::Value, String> {
    dialogue_agent::dialogue_task_cancel(state.data.root(), &run_id)
}

#[tauri::command]
fn saios_dialogue_reconcile_runs(
    state: tauri::State<'_, AppState>,
    thread_id: Option<String>,
) -> Result<serde_json::Value, String> {
    dialogue_agent::dialogue_reconcile_runs_with_app(
        Some(&state),
        state.data.root(),
        thread_id.as_deref(),
    )
}

#[tauri::command]
fn saios_dialogue_runs_list(
    state: tauri::State<'_, AppState>,
    thread_id: Option<String>,
) -> serde_json::Value {
    dialogue_agent::dialogue_runs_list(state.data.root(), thread_id.as_deref())
}

#[tauri::command]
fn saios_dialogue_pending_image_jobs(
    state: tauri::State<'_, AppState>,
    thread_id: String,
    project_id: String,
    work_key: Option<String>,
) -> Result<serde_json::Value, String> {
    dialogue_agent::dialogue_pending_image_jobs(
        state.data.root(),
        &state,
        &thread_id,
        &project_id,
        work_key.as_deref(),
    )
}

#[tauri::command]
fn saios_dialogue_adopt_artifact(
    state: tauri::State<'_, AppState>,
    thread_id: String,
    message_id: String,
    adopted: bool,
) -> Result<serde_json::Value, String> {
    dialogue_agent::dialogue_adopt_artifact(state.data.root(), &thread_id, &message_id, adopted)
}

#[tauri::command]
fn saios_dialogue_memory_list(
    state: tauri::State<'_, AppState>,
    project_id: Option<String>,
) -> Result<serde_json::Value, String> {
    dialogue_agent::dialogue_memory_list(state.data.root(), project_id.as_deref())
}

#[tauri::command]
fn saios_dialogue_memory_confirm(
    state: tauri::State<'_, AppState>,
    project_id: String,
    scope: String,
    category: String,
    content: String,
) -> Result<serde_json::Value, String> {
    dialogue_agent::dialogue_memory_confirm(
        state.data.root(),
        &project_id,
        &scope,
        &category,
        &content,
    )
}

#[tauri::command]
fn saios_dialogue_memory_forget(
    state: tauri::State<'_, AppState>,
    memory_id: String,
) -> Result<serde_json::Value, String> {
    dialogue_agent::dialogue_memory_forget(state.data.root(), &memory_id)
}

#[tauri::command]
fn saios_novel_list(state: tauri::State<'_, AppState>) -> serde_json::Value {
    saios_store::novel_list(state.data.root())
}

#[tauri::command]
fn saios_novel_save(
    state: tauri::State<'_, AppState>,
    book: saios_store::NovelBook,
) -> Result<serde_json::Value, String> {
    saios_store::novel_save(state.data.root(), book)
}

#[tauri::command]
fn saios_novel_revision_save(
    state: tauri::State<'_, AppState>,
    book_id: String,
    chapter_id: String,
    revision_id: String,
    content: String,
    label: Option<String>,
) -> Result<serde_json::Value, String> {
    saios_store::novel_revision_save(
        state.data.root(),
        &book_id,
        &chapter_id,
        &revision_id,
        &content,
        label.as_deref(),
    )
}

#[tauri::command]
fn saios_novel_delete(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<serde_json::Value, String> {
    saios_store::novel_delete(state.data.root(), &id)
}

/// P0-2 作者高频词库：读取本地词表。
#[tauri::command]
fn saios_novel_user_words(state: tauri::State<'_, AppState>) -> Result<serde_json::Value, String> {
    saios_store::novel_user_words(state.data.root())
}

/// P0-2 作者高频词库：新增一个词，返回最新词表。
#[tauri::command]
fn saios_novel_add_user_word(
    state: tauri::State<'_, AppState>,
    word: String,
) -> Result<serde_json::Value, String> {
    saios_store::novel_add_user_word(state.data.root(), &word)
}

/// P0-2 作者高频词库：删除一个词，返回最新词表。
#[tauri::command]
fn saios_novel_remove_user_word(
    state: tauri::State<'_, AppState>,
    word: String,
) -> Result<serde_json::Value, String> {
    saios_store::novel_remove_user_word(state.data.root(), &word)
}

/// P1-3 一键开篇：灵感卡 → 全书方案 + 第一章开篇正文，直接建书。
#[tauri::command]
async fn saios_novel_quick_opening(
    state: tauri::State<'_, AppState>,
    inspiration: Option<String>,
    title: Option<String>,
    model: Option<String>,
) -> Result<serde_json::Value, String> {
    let root = state.data.root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        crate::dialogue_novel::quick_opening(
            &root,
            inspiration.as_deref(),
            title.as_deref(),
            model.as_deref(),
        )
    })
    .await
    .map_err(|e| format!("一键开篇失败：{e}"))?
}

#[tauri::command]
async fn saios_novel_ai_assist(
    state: tauri::State<'_, AppState>,
    mode: String,
    book_title: String,
    chapter_title: String,
    outline: String,
    current_text: String,
    instruction: Option<String>,
    model: Option<String>,
    book_id: Option<String>,
) -> Result<serde_json::Value, String> {
    let root = state.data.root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        saios_store::novel_ai_assist(
            &root,
            &mode,
            &book_title,
            &chapter_title,
            &outline,
            &current_text,
            instruction.as_deref(),
            model.as_deref(),
            book_id.as_deref(),
        )
    })
    .await
    .map_err(|e| format!("小说创作线程失败：{e}"))?
}

#[tauri::command]
fn saios_novel_write_export(path: String, content_base64: String) -> Result<(), String> {
    use base64::Engine as _;
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("导出路径不能为空".to_string());
    }
    let target = std::path::PathBuf::from(trimmed);
    if target.is_dir() {
        return Err("导出目标不能是文件夹".to_string());
    }
    if let Some(parent) = target.parent() {
        if !parent.as_os_str().is_empty() && !parent.exists() {
            std::fs::create_dir_all(parent).map_err(|e| format!("创建导出目录失败：{e}"))?;
        }
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(content_base64.trim())
        .map_err(|e| format!("导出内容解码失败：{e}"))?;
    std::fs::write(&target, bytes).map_err(|e| format!("写入导出文件失败：{e}"))
}

#[tauri::command]
fn saios_novel_read_import(path: String) -> Result<String, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("导入路径不能为空".to_string());
    }
    let target = std::path::PathBuf::from(trimmed);
    if !target.is_file() {
        return Err("所选导入文件不存在".to_string());
    }
    std::fs::read_to_string(&target).map_err(|e| format!("读取导入文件失败：{e}"))
}

#[tauri::command]
fn saios_novel_sync_merge(
    state: tauri::State<'_, AppState>,
    remote_books: Vec<saios_store::NovelBook>,
) -> Result<serde_json::Value, String> {
    saios_store::novel_sync_merge(state.data.root(), remote_books)
}

#[tauri::command]
fn saios_character_list(state: tauri::State<'_, AppState>) -> serde_json::Value {
    saios_store::character_list(state.data.root())
}

#[tauri::command]
fn saios_character_save(
    state: tauri::State<'_, AppState>,
    card: saios_store::CharacterCard,
) -> Result<serde_json::Value, String> {
    saios_store::character_save(state.data.root(), card)
}

#[tauri::command]
fn saios_character_delete(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<serde_json::Value, String> {
    saios_store::character_delete(state.data.root(), &id)
}

#[tauri::command]
async fn saios_character_ai_persona(
    state: tauri::State<'_, AppState>,
    seed: String,
    model: Option<String>,
) -> Result<serde_json::Value, String> {
    let root = state.data.root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        saios_store::character_ai_persona(&root, &seed, model.as_deref())
    })
    .await
    .map_err(|e| format!("角色生成失败：{e}"))?
}

#[tauri::command]
fn saios_comic_list(state: tauri::State<'_, AppState>) -> serde_json::Value {
    saios_store::comic_list(state.data.root())
}

#[tauri::command]
fn saios_comic_save(
    state: tauri::State<'_, AppState>,
    project: saios_store::ComicProject,
) -> Result<serde_json::Value, String> {
    saios_store::comic_save(state.data.root(), project)
}

#[tauri::command]
fn saios_comic_delete(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<serde_json::Value, String> {
    saios_store::comic_delete(state.data.root(), &id)
}

#[tauri::command]
fn saios_comic_export_pages(
    state: tauri::State<'_, AppState>,
    comic_id: String,
    panels_per_page: Option<usize>,
) -> Result<serde_json::Value, String> {
    dialogue_agent::export_comic_pages_direct(
        state.data.root(),
        &comic_id,
        panels_per_page.unwrap_or(4),
    )
}

#[tauri::command]
fn saios_video_project_list(state: tauri::State<'_, AppState>) -> serde_json::Value {
    saios_store::video_project_list(state.data.root())
}

#[tauri::command]
fn saios_video_project_save(
    state: tauri::State<'_, AppState>,
    project: saios_store::VideoProjectRecord,
) -> Result<serde_json::Value, String> {
    saios_store::video_project_save(state.data.root(), project)
}

#[tauri::command]
fn saios_video_project_delete(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<serde_json::Value, String> {
    saios_store::video_project_delete(state.data.root(), &id)
}

#[tauri::command]
async fn saios_comic_ai_storyboard(
    state: tauri::State<'_, AppState>,
    story_idea: String,
    style: String,
    model: Option<String>,
) -> Result<serde_json::Value, String> {
    let root = state.data.root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        saios_store::comic_ai_storyboard(&root, &story_idea, &style, model.as_deref())
    })
    .await
    .map_err(|e| format!("分镜生成失败：{e}"))?
}

#[tauri::command]
fn saios_music_list(state: tauri::State<'_, AppState>) -> serde_json::Value {
    saios_store::music_list(state.data.root())
}

#[tauri::command]
fn saios_music_save(
    state: tauri::State<'_, AppState>,
    track: saios_store::MusicTrack,
) -> Result<serde_json::Value, String> {
    saios_store::music_save(state.data.root(), track)
}

#[tauri::command]
fn saios_music_delete(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<serde_json::Value, String> {
    saios_store::music_delete(state.data.root(), &id)
}

#[tauri::command]
fn saios_music_export_wav(
    state: tauri::State<'_, AppState>,
    track_id: String,
) -> Result<serde_json::Value, String> {
    dialogue_agent::export_music_wav_direct(state.data.root(), &track_id)
}

#[tauri::command]
async fn saios_music_ai_compose(
    state: tauri::State<'_, AppState>,
    style: String,
    mood: String,
    theme: String,
    model: Option<String>,
) -> Result<serde_json::Value, String> {
    let root = state.data.root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        saios_store::music_ai_compose(&root, &style, &mood, &theme, model.as_deref())
    })
    .await
    .map_err(|e| format!("编曲失败：{e}"))?
}

#[tauri::command]
fn saios_knowledge_list(state: tauri::State<'_, AppState>) -> serde_json::Value {
    saios_store::knowledge_list(state.data.root())
}

#[tauri::command]
fn saios_knowledge_add_doc(
    state: tauri::State<'_, AppState>,
    title: String,
    category: String,
    content: String,
    tags: Vec<String>,
) -> Result<serde_json::Value, String> {
    saios_store::knowledge_add_doc(state.data.root(), &title, &category, &content, tags)
}

#[tauri::command]
fn saios_knowledge_update_doc(
    state: tauri::State<'_, AppState>,
    id: String,
    title: String,
    category: String,
    content: String,
    tags: Vec<String>,
) -> Result<serde_json::Value, String> {
    saios_store::knowledge_update_doc(state.data.root(), &id, &title, &category, &content, tags)
}

#[tauri::command]
fn saios_knowledge_delete_doc(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<serde_json::Value, String> {
    saios_store::knowledge_delete_doc(state.data.root(), &id)
}

#[tauri::command]
async fn saios_knowledge_ask_rag(
    state: tauri::State<'_, AppState>,
    question: String,
    model: Option<String>,
) -> Result<serde_json::Value, String> {
    let root = state.data.root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        saios_store::knowledge_ask_rag(&root, &question, model.as_deref())
    })
    .await
    .map_err(|e| format!("知识库问答失败：{e}"))?
}

#[tauri::command]
fn saios_knowledge_graph(state: tauri::State<'_, AppState>) -> serde_json::Value {
    saios_store::knowledge_graph(state.data.root())
}

#[tauri::command]
fn saios_daily_roundtable_load(state: tauri::State<'_, AppState>) -> serde_json::Value {
    saios_store::daily_roundtable_load(state.data.root())
}

#[tauri::command]
fn saios_daily_roundtable_save(
    state: tauri::State<'_, AppState>,
    payload: serde_json::Value,
) -> Result<serde_json::Value, String> {
    saios_store::daily_roundtable_save(state.data.root(), payload)
}

/// P0-1 关窗保护：前端在保存完成（或用户确认放弃）后调用，
/// 随后自行 close 主窗口，CloseRequested 处理器消费此批准放行。
#[tauri::command]
fn saios_window_approve_close(guard: tauri::State<'_, close_guard::CloseGuard>) {
    guard.approve();
}

#[tauri::command]
fn saios_resources_overview(
    state: tauri::State<'_, AppState>,
    offset: Option<usize>,
    limit: Option<usize>,
    kind: Option<String>,
) -> serde_json::Value {
    saios_store::resources_overview_paged(
        state.data.root(),
        offset.unwrap_or(0),
        limit.unwrap_or(200),
        kind.as_deref().filter(|s| !s.is_empty()),
    )
}

#[tauri::command]
fn saios_resources_delete_item(
    state: tauri::State<'_, AppState>,
    path: String,
) -> Result<serde_json::Value, String> {
    saios_store::resources_delete_item(state.data.root(), &path)
}

#[tauri::command]
fn saios_agent_os_overview(
    state: tauri::State<'_, AppState>,
    engine_state: tauri::State<'_, engine::EmbeddedEngine>,
) -> serde_json::Value {
    let runs = engine_state.engine.runs("limit=20");
    saios_store::agent_os_overview(state.data.root(), Some(&runs))
}

#[tauri::command]
fn saios_agent_bots_list(state: tauri::State<'_, AppState>) -> serde_json::Value {
    saios_store::agent_bots_list(state.data.root())
}

#[tauri::command]
fn saios_agent_bot_save(
    state: tauri::State<'_, AppState>,
    bot_id: Option<String>,
    name: String,
    description: String,
    instructions: String,
    routing_keywords: Vec<String>,
    model: Option<String>,
    skill_id: Option<String>,
) -> Result<serde_json::Value, String> {
    saios_store::agent_bot_profile_save(
        state.data.root(),
        bot_id.as_deref(),
        &name,
        &description,
        &instructions,
        &routing_keywords,
        model.as_deref(),
        skill_id.as_deref(),
    )
}

#[tauri::command]
fn saios_agent_bot_set_enabled(
    state: tauri::State<'_, AppState>,
    bot_id: String,
    enabled: bool,
) -> Result<serde_json::Value, String> {
    saios_store::agent_bot_set_enabled(state.data.root(), &bot_id, enabled)
}

#[tauri::command]
fn saios_agent_bot_set_workflows(
    state: tauri::State<'_, AppState>,
    bot_id: String,
    allowed_workflows: Vec<String>,
) -> Result<serde_json::Value, String> {
    saios_store::agent_bot_set_workflows(state.data.root(), &bot_id, &allowed_workflows)
}

#[tauri::command]
fn saios_agent_bot_set_dialogue_tools(
    state: tauri::State<'_, AppState>,
    bot_id: String,
    allowed_dialogue_tools: Option<Vec<String>>,
) -> Result<serde_json::Value, String> {
    saios_store::agent_bot_set_dialogue_tools(
        state.data.root(),
        &bot_id,
        allowed_dialogue_tools.as_deref(),
    )
}

#[tauri::command]
fn saios_agent_bot_set_dsh_tools(
    state: tauri::State<'_, AppState>,
    bot_id: String,
    allowed_dsh_tools: Vec<String>,
) -> Result<serde_json::Value, String> {
    saios_store::agent_bot_set_dsh_tools(state.data.root(), &bot_id, &allowed_dsh_tools)
}

#[tauri::command]
fn saios_agent_bot_handoff(
    state: tauri::State<'_, AppState>,
    parent_run_id: String,
    target_bot_id: String,
    task: String,
) -> Result<serde_json::Value, String> {
    dialogue_agent::dialogue_agent_bot_handoff(
        state.data.root(),
        &parent_run_id,
        &target_bot_id,
        &task,
    )
}

#[tauri::command]
fn saios_agent_bot_handoff_status(
    state: tauri::State<'_, AppState>,
    parent_run_id: String,
) -> Result<serde_json::Value, String> {
    dialogue_agent::dialogue_agent_bot_handoff_status(state.data.root(), &parent_run_id)
}

#[tauri::command]
fn saios_agent_dialogue_tool_registry() -> serde_json::Value {
    let tools = dialogue_agent::tool_registry()
        .into_iter()
        .map(|tool| {
            serde_json::json!({
                "name": tool.name,
                "title": tool.title,
                "description": tool.description,
                "mediaScope": tool.media_scope,
                "readOnly": tool.read_only,
                "requiresApproval": tool.requires_approval,
            })
        })
        .collect::<Vec<_>>();
    serde_json::json!({ "tools": tools })
}

#[tauri::command]
fn saios_agent_dsh_tool_registry(
    state: tauri::State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    dsh_bridge::dsh_tool_registry(state.data.root())
}

#[tauri::command]
fn saios_agent_os_set_supervision(
    state: tauri::State<'_, AppState>,
    agent_id: String,
    supervision: Option<String>,
    paused: Option<bool>,
) -> Result<serde_json::Value, String> {
    saios_store::agent_os_set_supervision(
        state.data.root(),
        &agent_id,
        supervision.as_deref(),
        paused,
    )
}

#[tauri::command]
fn saios_agent_os_submit_approval(
    state: tauri::State<'_, AppState>,
    agent_id: String,
    action: String,
    risk: String,
) -> Result<serde_json::Value, String> {
    saios_store::agent_os_submit_approval(state.data.root(), &agent_id, &action, &risk)
}

#[tauri::command]
fn saios_agent_os_resolve_approval(
    state: tauri::State<'_, AppState>,
    approval_id: String,
    approved: bool,
) -> Result<serde_json::Value, String> {
    saios_store::agent_os_resolve_approval(state.data.root(), &approval_id, approved)
}

#[tauri::command]
fn auth_logout() -> Result<(), String> {
    yz_kernel::delete_prompt_token()
}

#[tauri::command]
fn set_global_summon_shortcut(app: tauri::AppHandle, shortcut: String) -> Result<String, String> {
    use tauri_plugin_global_shortcut::GlobalShortcutExt;
    let trimmed = shortcut.trim();
    if trimmed.is_empty() {
        app.global_shortcut()
            .unregister_all()
            .map_err(|e| format!("注销全局快捷键失败：{e}"))?;
        return Ok(String::new());
    }
    let _ = app.global_shortcut().unregister_all();
    app.global_shortcut()
        .register(trimmed)
        .map_err(|e| format!("注册全局快捷键「{trimmed}」失败：{e}"))?;
    Ok(trimmed.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // 先建 AppState：单执行者租约必须在启动 Worker / 重启对账之前拿到。
    let app_state = AppState::new();
    let browser_manager = browser_engine::BrowserManager::new(app_state.data_root());
    let executor_conflict = app_state.executor_conflict().map(str::to_owned);
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    use tauri_plugin_global_shortcut::{Code, Modifiers, ShortcutState};
                    if event.state() == ShortcutState::Pressed {
                        if let Some(win) = app.get_webview_window("main") {
                            let _ = win.unminimize();
                            let _ = win.show();
                            let _ = win.set_focus();
                        }
                        if shortcut.matches(Modifiers::ALT, Code::Space) {
                            let _ = app.emit_to("main", "handraw:quickshot", ());
                        }
                    }
                })
                .build(),
        )
        // 记住窗口尺寸/位置（旧原生壳也有这个行为）
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .manage(app_state)
        .manage(browser_manager)
        // P0-1 关窗未保存保护：拦截主窗口关窗，转交前端保存后再批准关闭。
        // 渲染层无响应时 5 秒内第二次关窗请求强制放行，避免卡死无法退出。
        .manage(close_guard::CloseGuard::new())
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    if let Some(guard) = window.app_handle().try_state::<close_guard::CloseGuard>()
                    {
                        if guard.take_approval() {
                            return; // 前端已批准：放行
                        }
                        if guard.force_close() {
                            return; // 宽限窗口内二次请求：强制放行
                        }
                        api.prevent_close();
                        let _ = window
                            .app_handle()
                            .emit_to("main", "studio:close-requested", ());
                    }
                }
            }
        })
        // 模型网关代理（8402）单独管理；退出时只收自己起的进程。
        .manage(harness::GatewayService::new())
        // 引擎直接建在本进程里（不再启动 harness-rs serve，也不走 HTTP）。
        // 建不起来必须让应用报错退出：任务页全部能力都依赖它，静默降级只会误导用户。
        .setup(move |app| {
            if let Some(conflict) = executor_conflict {
                use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
                eprintln!("[executor] {conflict}");
                app.dialog()
                    .message(conflict)
                    .title("云章 · 数据根被占用")
                    .kind(MessageDialogKind::Error)
                    .blocking_show();
                app.handle().exit(2);
                return Ok(());
            }
            use tauri_plugin_global_shortcut::GlobalShortcutExt;
            let handle = app.handle().clone();

            // 资产协议作用域按运行期数据根收敛到媒体目录：
            // - 自定义 YZ_DATA_DIR 也能预览，不依赖编译期 $LOCALDATA；
            // - 绝不把整个数据根（saios/.rpc-token、工程库、账本）暴露给 WebView。
            #[cfg(feature = "protocol-asset")]
            {
                let scope = app.asset_protocol_scope();
                let data_root = app.state::<AppState>().data_root().to_path_buf();
                for dir in [
                    "assets",
                    "cards",
                    "videos",
                    "thumbs",
                    "music-exports",
                    "comic-exports",
                    "exports",
                ] {
                    let path = data_root.join(dir);
                    if let Err(err) = std::fs::create_dir_all(&path) {
                        log::warn!("创建媒体目录失败 {path:?}: {err}");
                        continue;
                    }
                    if let Err(err) = scope.allow_directory(&path, true) {
                        log::warn!("资产协议放行媒体目录失败 {path:?}: {err}");
                    }
                }
                // DSH 生图插件产物：首页/图库会直接引用 ~/.dsh/dsh-imagegen 下的图片，
                // 不加入 scope 会出现「路径存在但预览 403」。只放行媒体子目录。
                if let Some(dsh) = dsh_bridge::dsh_home() {
                    for dir in ["images", "template-images", "canvas"] {
                        let path = dsh.join("dsh-imagegen").join(dir);
                        if let Err(err) = scope.allow_directory(&path, true) {
                            log::warn!("资产协议放行 DSH 媒体目录失败 {path:?}: {err}");
                        }
                    }
                }
            }
            // 默认系统级全局唤起快捷键（若已被其他软件占用则静默跳过，避免影响启动）
            if let Err(err) = app.global_shortcut().register("CommandOrControl+Shift+Y") {
                log::warn!("注册默认全局唤起快捷键 CommandOrControl+Shift+Y 失败: {err}");
            }
            // 手绘快门（Quick Shot）系统级全局快捷键：唤起主窗口并弹出快门悬浮窗
            if let Err(err) = app.global_shortcut().register("Alt+Space") {
                log::warn!("注册手绘快门全局快捷键 Alt+Space 失败（若已被其他软件占用则跳过）: {err}");
            }
            // 内置 X 一键同步美图服务（127.0.0.1:18421），开着云章即可在 X 一键存图，无需另起脚本
            crate::image_inspirations::spawn_x_sync_server(
                app.state::<AppState>().data_root().to_path_buf(),
            );
            // Jev 决策层 key 注入：在建引擎、起任何 run 子进程之前把凭据管理器里的
            // key 放进本进程环境变量，run 子进程由 Command::spawn 继承。
            jev::inject_key();
            let engine = engine::EmbeddedEngine::new(&handle)?;
            app.manage(engine);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            app_info,
            get_provider_mode,
            set_provider_mode,
            path_exists,
            file_size,
            dir_exists,
            volcengine_state,
            save_volcengine,
            clear_volcengine,
            fetch_model_catalog,
            model_providers,
            resource_index,
    resource_fetch_image,
    resource_fetch_text,
    knowledge_search,
    save_model_provider,
            delete_model_provider,
            set_default_model_provider,
            set_image_provider,
            set_video_provider,
            test_model_provider,
            write_text,
            write_bytes,
            image_transform,
            import_asset,
            render_video,
            cancel_render,
            autocut::autocut_capabilities,
            autocut::autocut_probe_media,
            autocut::autocut_analyze,
            autocut::autocut_render,
            autocut::autocut_batch_render,
            autocut::autocut_export_timeline,
            autocut::autocut_transcribe,
            nle::nle_allow_media_paths,
            nle::nle_extract_clip_thumbs,
            nle::nle_extract_audio_peaks,
            nle::nle_generate_bgm_preset,
            nle::nle_narrate_tts,
            nle::nle_vision_highlight_scan,
            nle::nle_smart_cut_scan,
            nle::nle_review_rendered_video,
            nle::nle_render,
            nle::nle_probe_video_service,
            nle::nle_generate_i2v_clip,
            nle::nle_list_video_jobs,
            nle::nle_search_anime_clips,
            nle::nle_search_music_library,
            nle::nle_download_music_track,
            editorial_fetch_article_html,
            browser_engine::browser_state,
            browser_engine::browser_open_tab,
            browser_engine::browser_open_external,
            browser_engine::browser_navigate,
            browser_engine::browser_select_tab,
            browser_engine::browser_close_tab,
            browser_engine::browser_set_bounds,
            browser_engine::browser_set_visible,
            browser_engine::browser_toggle_detach,
            browser_engine::browser_history_action,
            browser_engine::browser_snapshot,
            browser_engine::browser_screenshot,
            browser_engine::browser_click,
            browser_engine::browser_hover,
            browser_engine::browser_type,
            browser_engine::browser_type_at,
            browser_engine::browser_scroll,
            browser_engine::browser_scroll_at,
            browser_engine::browser_press_key,
            browser_engine::browser_drag,
            browser_engine::browser_upload_files,
            browser_engine::browser_eval,
            browser_engine::browser_classify_risk,
            browser_engine::browser_read_downloaded_file,
            browser_engine::browser_list_downloads,
            browser_engine::browser_fetch_media_to_downloads,
            browser_engine::browser_parse_excel_base64,
            desktop_agent::desktop_list_windows,
            desktop_agent::desktop_screenshot,
            desktop_agent::desktop_focus_window,
            desktop_agent::desktop_click,
            desktop_agent::desktop_type,
            desktop_agent::desktop_hotkey,
            desktop_agent::desktop_scroll,
            desktop_agent::desktop_drag,
            desktop_agent::desktop_paste,
            desktop_agent::desktop_move_window,
            story_video_service::story_video_list,
            story_video_service::story_video_seed_golden,
            story_video_service::story_video_draft_screenplay,
            story_video_service::story_video_create_from_novel,
            story_video_service::story_video_update_asset_spec,
            story_video_service::story_video_detail,
            story_video_service::story_video_update_shot,
            story_video_service::story_video_compile_shot,
            story_video_service::story_video_generate_asset_visual,
            story_video_service::story_video_generate_keyframe,
            story_video_service::story_video_generate_video,
            story_video_service::story_video_sync_video_take,
            story_video_service::story_video_commit_shot,
            story_video_service::story_video_export_episode,
            story_video_service::story_video_nkg_snapshot,
            story_video_service::story_video_nkg_upsert_relation,
            story_video_service::story_video_nkg_upsert_knowledge,
            story_video_service::story_video_nkg_add_causal_edge,
            story_video_service::story_video_asset_upsert_state,
            story_video_service::story_video_asset_activate_version,
            story_video_service::story_video_rollback_shot,
            story_video_service::story_video_deep_review_shot,
            story_video_service::story_video_apply_repair,
            story_video_service::story_video_generate_shot_audio,
            story_video_service::story_video_experience_create,
            story_video_service::story_video_experience_update_status,
            story_video_service::story_video_experience_delete,
            video_checkup::video_checkup_capabilities,
            video_checkup::video_checkup_start,
            video_checkup::video_checkup_content_summary,
            video_checkup::video_checkup_job,
            video_checkup::video_checkup_scan_file,
            video_checkup::video_checkup_cancel,
            video_checkup::video_checkup_apply,
            video_checkup::video_checkup_export_redraw,
            hot_topics::fetch_live_hot_topics_cmd,
            video_checkup::video_checkup_reports,
            autocut::autocut_jev_review,
            local_motion::local_motion_render,
            drawing_render,
            drawing_render_progress,
            drawing_env,
            drawing_project_list,
            drawing_project_save,
            drawing_project_load,
            render_progress,
            list_videos,
            reveal_video,
            delete_video,
            submit_bridge_video,
            poll_bridge_video,
            submit_scnet_video,
            submit_scnet_wan22_video,
            submit_scnet_cosmos3_video,
            poll_scnet_video,
            submit_muse_video,
            poll_muse_video,
            read_text,
            read_document,
            analyze_lapian_video,
            list_boards,
            list_history,
            search_history,
            history_count,
            history_trend,
            submit_job,
            upload_image_base64,
            save_export_file,
            save_export_bundle,
            check_local_update,
            apply_local_update,
            design_doc_list,
            design_doc_load,
            design_doc_save,
            design_doc_autosave,
            design_doc_delete,
            project_work_link_list,
            project_work_link_set,
            design_asset_import_base64,
            design_asset_import_file,
            design_asset_list,
            design_asset_get,
            design_asset_gc,
            design_collection_list,
            design_collection_save,
            design_collection_delete,
            kernel_memory_upsert,
            kernel_memory_query,
            kernel_memory_forget,
            kernel_memory_prune,
            kernel_run_save,
            kernel_run_list,
            comfy_health,
            comfy_run_controlnet,
            comfy_run_sam2,
            comfy_poll_result,
            design_version_create,
            design_version_list,
            poll_jobs,
            query_job,
            query_jobs,
            job_capabilities,
            cancel_job,
            delete_history,
            open_path,
            save_as,
            request_save_grant,
            request_open_grant,
            app_version,
            search_prompts,
            local_prompts,
            toggle_prompt_favorite,
            save_local_prompt,
            delete_local_prompt,
            image_inspirations,
            save_image_inspiration,
            delete_image_inspiration,
            reverse_image_inspiration_prompt,
            creator_assets_status,
            set_creator_assets_dir,
            search_creator_topics,
            search_creator_lowfans,
            search_creator_images,
            list_creator_hotspots,
            gaoren_deai_clean,
            wechat_article_list,
            wechat_article_save,
            wechat_article_delete,
            export_wechat_markdown,
            refresh_creator_hotspots,
            web_search_creator,
            creator_deslop_text,
            creator_deslop_health,
            concat_voiceover_segments,
            baoyu_wechat_status,
            save_baoyu_wechat_credentials,
            push_wechat_draft,
            account_state,
            auth_authenticate,
            auth_forgot,
            auth_reset,
            auth_logout,
            gateway_status,
            gateway_ensure,
            // Jev 决策层密钥（非机密配置 + 凭据管理器 + 环境变量注入）
            jev::jev_state,
            jev::save_jev,
            jev::clear_jev,
            // 图片服务（本地媒体桥）配置 + harness 下单/实时（进程内引擎）
            provider::provider_state,
            provider::save_provider,
            provider::clear_provider,
            provider::bridge_status,
            provider::bridge_generate,
            voice::voice_transcribe,
            voice::voice_speak,
            chat::chat_complete,
            chat::plan_visual_brief,
            chat::critique_generated_image,
            provider::harness_order,
            provider::harness_live,
            // ── 内置引擎 commands（替代原 HTTP /api/*）──
            engine::engine_status,
            engine::engine_health,
            engine::engine_runs,
            engine::engine_run_detail,
            engine::engine_run_trace,
            engine::engine_traces,
            engine::engine_live,
            engine::engine_events_since,
            engine::engine_diff,
            engine::engine_checkpoints,
            engine::engine_tools_audit,
            engine::engine_acceptance_audit,
            engine::engine_insights,
            engine::engine_templates,
            engine::engine_benchmarks,
            engine::engine_scorecard,
            engine::engine_scorecard_history,
            engine::engine_leaderboard,
            engine::engine_report,
            engine::engine_memory,
            engine::engine_memory_write,
            engine::engine_memory_clear,
            engine::engine_start,
            engine::engine_cancel,
            engine::engine_resume,
            engine::engine_remove_queued,
            engine::engine_run_benchmark,
            engine::engine_snapshot_scorecard,
            engine::engine_import_arc,
            engine::engine_import_arc_dir,
            engine::engine_merge,
            engine::engine_pipeline_parse,
            engine::engine_pipeline_run,
            engine::engine_pipeline_rerun,
            engine::engine_pipeline_status,
            engine::engine_pipelines,
            engine::engine_pipeline_for_run,
            engine::engine_shutdown,
            engine::engine_start_engine,
            // ── DSH 集成与 saiOS 全功能命令 ──
            chat_complete_v2,
            gemini_computer_use_step,
            system_metrics,
            dsh_status,
            dsh_web_ensure,
            dsh_skills_list,
            dsh_skill_toggle,
            dsh_skill_save,
            dsh_skill_detail,
            dsh_sessions_list,
            dsh_run_agent_turn,
            dsh_mcp_governance,
            dsh_mcp_toggle,
            model_router_overview,
            model_router_save,
            model_router_probe,
            saios_dialogue_list,
            saios_dialogue_create,
            saios_dialogue_delete,
            saios_dialogue_rename,
            saios_dialogue_send,
            saios_projects_list,
            saios_projects_create,
            saios_projects_rename,
            saios_projects_migrate_local,
            saios_dialogue_context_overview,
            saios_dialogue_bind_context,
    saios_dialogue_bind_selection,
    saios_dialogue_bind_novel_selection,
            saios_dialogue_agent_send,
            saios_dialogue_stream_start,
            saios_dialogue_try_image,
            saios_dialogue_sync_media,
            saios_dialogue_set_active_target,
            saios_dialogue_try_video,
            saios_dialogue_cancel_media,
            saios_dialogue_retry_video_download,
            saios_dialogue_try_novel,
            saios_dialogue_set_active_novel,
            saios_dialogue_novel_commit,
            saios_dialogue_regenerate,
            saios_dialogue_stream_poll,
            saios_dialogue_stream_stop,
            saios_dialogue_streams_active,
            saios_dialogue_resolve_approval,
            saios_dialogue_cancel_run,
            saios_dialogue_resume_run,
            saios_dialogue_task_resume,
            saios_dialogue_task_cancel,
            saios_dialogue_reconcile_runs,
            saios_dialogue_runs_list,
            saios_dialogue_pending_image_jobs,
            saios_dialogue_adopt_artifact,
            saios_dialogue_memory_list,
            saios_dialogue_memory_confirm,
            saios_dialogue_memory_forget,
            saios_novel_list,
            saios_novel_save,
            saios_novel_revision_save,
            saios_novel_delete,
            saios_novel_user_words,
            saios_novel_add_user_word,
            saios_novel_remove_user_word,
            saios_novel_quick_opening,
            saios_novel_ai_assist,
            saios_novel_deconstruct,
            saios_novel_templates_list,
            saios_novel_template_delete,
            saios_novel_template_create_book,
            saios_novel_to_script,
            saios_novel_write_export,
            saios_novel_read_import,
            saios_novel_sync_merge,
            set_global_summon_shortcut,
            saios_character_list,
            saios_character_save,
            saios_character_delete,
            saios_character_ai_persona,
            saios_comic_list,
            saios_comic_save,
            saios_comic_delete,
            saios_comic_export_pages,
            saios_video_project_list,
            saios_video_project_save,
            saios_video_project_delete,
            saios_comic_ai_storyboard,
            saios_music_list,
            saios_music_save,
            saios_music_delete,
            saios_music_export_wav,
            saios_music_ai_compose,
            saios_knowledge_list,
            saios_knowledge_add_doc,
            saios_knowledge_update_doc,
            saios_knowledge_delete_doc,
            saios_knowledge_ask_rag,
            saios_knowledge_graph,
            saios_daily_roundtable_load,
            saios_daily_roundtable_save,
            saios_window_approve_close,
            saios_resources_overview,
            saios_resources_delete_item,
            saios_agent_os_overview,
            saios_agent_bots_list,
            saios_agent_bot_save,
            saios_agent_bot_set_enabled,
            saios_agent_bot_set_workflows,
            saios_agent_bot_set_dialogue_tools,
            saios_agent_bot_set_dsh_tools,
            saios_agent_bot_handoff,
            saios_agent_bot_handoff_status,
            saios_agent_dialogue_tool_registry,
            saios_agent_dsh_tool_registry,
            saios_agent_os_set_supervision,
            saios_agent_os_submit_approval,
            saios_agent_os_resolve_approval
        ])
        .build(tauri::generate_context!())
        .expect("error while building 云章");

    app.run(|handle, event| {
        if let tauri::RunEvent::Exit = event {
            // 先停引擎（拒收新单 + 杀活动 run 进程树），再收网关代理、DSH Web，并主动释放执行者锁。
            dsh_bridge::shutdown_dsh_web();
            engine::shutdown_of(handle);
            if let Some(service) = handle.try_state::<harness::GatewayService>() {
                service.shutdown();
            }
            if let Some(app_state) = handle.try_state::<AppState>() {
                app_state.release_executor_lease();
            }
        }
    });
}

#[cfg(test)]
mod tests {
    /// 展示名要带域名：否则「model-center」分不出是本机假上游还是真火山（RISK R22 的直接诱因）。
    #[test]
    fn host_of_extracts_host_and_port() {
        assert_eq!(
            host_of("https://ark.cn-beijing.volces.com/api/v3"),
            "ark.cn-beijing.volces.com"
        );
        assert_eq!(host_of("http://127.0.0.1:8797/v1"), "127.0.0.1:8797");
        assert_eq!(host_of("http://127.0.0.1:9/v1"), "127.0.0.1:9");
        assert_eq!(host_of("乱写"), "乱写");
    }
    use super::*;

    /// M2-4 接线契约：面板多选发 `sourceImages`，Rust 侧必须真的收到（不能被 serde 静默丢掉）。
    #[test]
    fn submit_payload_reads_multi_source_images_and_defaults_to_none() {
        let with_multi: SubmitPayload = serde_json::from_str(
            r#"{"prompt":"改图","ratio":"3:2","longEdge":1024,"count":1,
                "sourceImage":"C:\\a.png",
                "sourceImages":["C:\\a.png","C:\\b.png"]}"#,
        )
        .expect("多图 payload 应当能反序列化");
        assert_eq!(with_multi.source_image.as_deref(), Some("C:\\a.png"));
        assert_eq!(
            with_multi.source_images.as_ref().map(|list| list.len()),
            Some(2),
            "sourceImages 必须被收进结构体"
        );

        let legacy: SubmitPayload = serde_json::from_str(
            r#"{"prompt":"改图","ratio":"3:2","longEdge":1024,"count":1,"sourceImage":"C:\\a.png"}"#,
        )
        .expect("旧 payload 应当兼容");
        assert!(legacy.source_images.is_none(), "缺省必须是 None，不能瞎填");
    }

    /// Q9 接线契约：负向提示词必须真的被收进 payload（空串按没填处理）。
    #[test]
    fn submit_payload_reads_negative_prompt_and_trims_empty_to_none() {
        let filled: SubmitPayload = serde_json::from_str(
            r#"{"prompt":"画一只猫","ratio":"16:9","longEdge":1024,"count":1,
                "negativePrompt":"低画质，水印"}"#,
        )
        .expect("带负向词的 payload 应当能反序列化");
        assert_eq!(filled.negative_prompt.as_deref(), Some("低画质，水印"));

        let blank: SubmitPayload = serde_json::from_str(
            r#"{"prompt":"画一只猫","ratio":"16:9","longEdge":1024,"count":1,
                "negativePrompt":"   "}"#,
        )
        .expect("空白负向词 payload 应当能反序列化");
        assert!(blank.negative_prompt.is_some(), "反序列化层保留原值");

        let missing: SubmitPayload = serde_json::from_str(
            r#"{"prompt":"画一只猫","ratio":"16:9","longEdge":1024,"count":1}"#,
        )
        .expect("旧 payload 应当兼容");
        assert!(missing.negative_prompt.is_none(), "缺省必须是 None");
    }

    /// Q8 契约：比例映射必须按真实比例换算宽高（16:9 不是 3:2 的别名），
    /// 且 submit_job 与 bridge_generate 必须共用同一套映射。
    #[test]
    fn ratio_mapping_is_faithful_for_all_labels() {
        let (w, h, label) = {
            let (e, w, h) = ratio_dimensions("16:9", 1536);
            (w, h, e.label())
        };
        assert_eq!((w, h), (1536, 864), "16:9 必须是 1536×864");
        assert_eq!(label, "16:9");

        let (e, w, h) = ratio_dimensions("3:4", 1365);
        assert_eq!((w, h), (1023, 1365), "3:4 必须按 3:4 换算");
        assert_eq!(e.label(), "3:4");

        let (e, w, h) = ratio_dimensions("1:1", 1024);
        assert_eq!((w, h), (1024, 1024));
        assert_eq!(e.label(), "1:1");

        let (e, w, h) = ratio_dimensions("3:2", 1536);
        assert_eq!((w, h), (1536, 1024));
        assert_eq!(e.label(), "3:2");

        let (e, w, h) = ratio_dimensions("2:3", 1536);
        assert_eq!((w, h), (1024, 1536));
        assert_eq!(e.label(), "2:3");

        let (e, w, h) = ratio_dimensions("9:16", 1024);
        assert_eq!(e, AspectRatio::Portrait);
        assert_eq!((w, h), (576, 1024));

        // 未知标签兜底 3:2（旧行为兼容）。
        let (e, w, h) = ratio_dimensions("unknown", 1024);
        assert_eq!(e, AspectRatio::Landscape);

        // 极端尺寸必须在后端夹紧在 256..=4096，防止整数溢出或 OOM。
        let (_, max_w, max_h) = ratio_dimensions("16:9", u32::MAX);
        assert_eq!((max_w, max_h), (4096, 2304));
        let (_, min_w, min_h) = ratio_dimensions("1:1", 10);
        assert_eq!((min_w, min_h), (256, 256));
        assert_eq!((w, h), (1024, 682));
    }

    /// Q7 契约：BatchSubmitResult 的 JSON 形状 —— 前端按 ids / failed / message 消费，
    /// 失败条目必须带可读 error。序列化字段名是 camelCase，与 TS 类型一致。
    #[test]
    fn batch_submit_result_serializes_ids_failed_and_items() {
        let result = BatchSubmitResult {
            items: vec![
                BatchItemResult {
                    ok: true,
                    id: "job-1".to_owned(),
                    error: None,
                },
                BatchItemResult {
                    ok: false,
                    id: "job-2".to_owned(),
                    error: Some("队列已满：等前面几单跑完再提交".to_owned()),
                },
            ],
            ids: vec!["job-1".to_owned()],
            failed: 1,
            message: "部分成功：1 个已入队，1 个提交失败（失败原因见 items）".to_owned(),
        };
        let json = serde_json::to_value(&result).expect("序列化");
        assert_eq!(json["ids"], serde_json::json!(["job-1"]));
        assert_eq!(json["failed"], 1);
        assert_eq!(json["items"][0]["ok"], true);
        assert_eq!(json["items"][0]["id"], "job-1");
        assert_eq!(json["items"][1]["ok"], false);
        assert!(
            json["items"][1]["error"]
                .as_str()
                .unwrap()
                .contains("队列已满")
        );
        // camelCase 契约：不能退化成 snake_case。
        assert!(json.get("items").is_some() && json.get("failed").is_some());
        let raw = serde_json::to_string(&result).unwrap();
        assert!(!raw.contains("batch_item"), "字段必须是 camelCase");
    }

    /// Q6：file_size 只报字节数；目录/空路径/不存在的文件都要如实报错，不能返回 0 假装成功。
    #[test]
    fn file_size_reports_bytes_and_rejects_directories_and_missing_paths() {
        let dir = std::env::temp_dir().join(format!("yc-size-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("a.bin");
        std::fs::write(&file, vec![0u8; 1234]).unwrap();
        assert_eq!(
            file_size(file.to_string_lossy().into_owned()).unwrap(),
            1234
        );
        assert!(
            file_size(dir.to_string_lossy().into_owned()).is_err(),
            "目录不是文件"
        );
        assert!(file_size(String::new()).is_err(), "空路径要报错");
        assert!(
            file_size(dir.join("nope.bin").to_string_lossy().into_owned()).is_err(),
            "不存在的文件要报错"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// F4：授权句柄单次使用 —— 签发后消费一次即失效，第二次必须拒绝；
    /// 未知/伪造句柄同样拒绝。
    #[test]
    fn file_grants_are_single_use_and_unknown_ids_are_rejected() {
        let path = std::env::temp_dir().join(format!("yc-grant-{}", uuid::Uuid::new_v4().simple()));
        let id = grant_file(path.clone());
        let taken = take_file_grant(id).expect("首次消费应拿到授权路径");
        assert_eq!(taken, path);
        assert!(take_file_grant(id).is_none(), "句柄必须消费一次就失效");
        assert!(take_file_grant(u64::MAX - 1).is_none(), "伪造句柄必须拒绝");
        // authorized_write_path：无效句柄 → 明确报错，不落回路径白名单。
        let root = std::env::temp_dir();
        let err = authorized_write_path(&root, Some(id), "anything.json")
            .expect_err("已消费句柄不得复用");
        assert!(err.contains("授权句柄"), "{err}");
        // 有效句柄 → 直接用句柄里的路径，忽略渲染层传入的 path（防错位注入）。
        let id2 = grant_file(path.with_extension("png"));
        let ok = authorized_write_path(&root, Some(id2), "C:/definitely/not/chosen.json")
            .expect("有效句柄应放行");
        assert_eq!(ok, path.with_extension("png"));
    }

    /// 批量导出要复制到 `<目录>/<run-id>/...`：父目录不存在时必须先建，再复制。
    #[test]
    fn save_as_creates_missing_parent_directories() {
        let base =
            std::env::temp_dir().join(format!("yc-save-as-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&base).unwrap();
        let from = base.join("report.html");
        std::fs::write(&from, b"<html>ok</html>").unwrap();

        let to = base.join("run-1").join("nested").join("report.html");
        assert!(!to.parent().unwrap().exists(), "目标父目录一开始不该存在");
        copy_to_path(from.to_str().unwrap(), &to).expect("应能建目录并复制");
        assert_eq!(std::fs::read(&to).unwrap(), b"<html>ok</html>");
        assert!(from.exists(), "复制不是移动，源文件必须还在");

        let _ = std::fs::remove_dir_all(&base);
    }

    /// 写路径白名单：数据目录内随便（含 .bak），目录外限类型，系统目录绝对拒绝。
    #[test]
    fn write_path_rules_accept_app_files_and_reject_the_rest() {
        let base = std::env::temp_dir().join(format!("yc-wp-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&base).unwrap();

        // 数据目录内：任意扩展名都放行（轮次 .bak 必须能写）
        let inside = base.join("studio").join("a.turns.json.bak");
        assert!(check_write_path(&base, inside.to_str().unwrap()).is_ok());

        // 数据目录外：导出类型放行，可执行文件拒绝
        let outside_ok = base.parent().unwrap().join("评估报告.md");
        assert!(check_write_path(&base, outside_ok.to_str().unwrap()).is_ok());
        // 成片也是导出类型：否则「另存为视频」和助手导出到桌面必被拒
        for name in ["短片.mp4", "短片.webm", "短片.mov"] {
            let video = base.parent().unwrap().join(name);
            assert!(
                check_write_path(&base, video.to_str().unwrap()).is_ok(),
                "{name} 应允许导出"
            );
        }
        let outside_bad = base.parent().unwrap().join("payload.exe");
        assert!(check_write_path(&base, outside_bad.to_str().unwrap()).is_err());

        // 系统目录：即使「名字像导出文件」也拒绝
        if let Ok(windir) = std::env::var("WINDIR") {
            let sneaky = std::path::Path::new(&windir)
                .join("system32")
                .join("evil.json");
            assert!(
                check_write_path(&base, sneaky.to_str().unwrap()).is_err(),
                "WINDIR 下的写入必须被拒"
            );
        }
        let _ = std::fs::remove_dir_all(&base);
    }

    /// `..\` 拼字符串绕不过读白名单（规范化后仍在 root 外 → 拒绝）。
    #[test]
    fn read_whitelist_resists_dotdot_traversal() {
        let base = std::env::temp_dir().join(format!("yc-rw-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&base.join("boards")).unwrap();
        // 正常路径通过
        let good = base.join("boards").join("x.json");
        assert!(within_data_root(&base, good.to_str().unwrap()).is_ok());
        // 拼一个跳出 root 的（文件不存在也没关系，父目录会规范化）
        let sneaky = format!("{}\\boards\\..\\..\\..\\secret.txt", base.display());
        assert!(
            within_data_root(&base, &sneaky).is_err(),
            "越界读取必须拒绝"
        );
        let _ = std::fs::remove_dir_all(&base);
    }

    /// 导出源白名单：run 目录/数据目录之外（比如用户主目录）不能复制。
    #[test]
    fn export_source_only_accepts_owned_roots() {
        let base = std::env::temp_dir().join(format!("yc-es-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&base.join("assets")).unwrap();
        let inside = base.join("assets").join("a.png");
        std::fs::write(&inside, b"x").unwrap();
        assert!(check_export_source(&base, inside.to_str().unwrap()).is_ok());
        let foreign = std::env::temp_dir().join("someone-elses-file.bin");
        std::fs::write(&foreign, b"x").unwrap();
        // 只有当引擎 runs 根恰好是 temp 目录时才会通过——正常不会
        let result = check_export_source(&base, foreign.to_str().unwrap());
        match engine_runs_root() {
            Some(runs) if normalized_starts_with(&runs.display().to_string(), &foreign) => {}
            _ => assert!(result.is_err(), "目录外来源必须拒绝：{result:?}"),
        }
        let _ = std::fs::remove_file(foreign);
        let _ = std::fs::remove_dir_all(&base);
    }

    fn job(id: &str, status: &str) -> JobView {
        JobView {
            id: id.to_owned(),
            prompt: format!("prompt-{id}"),
            status: status.to_owned(),
            message: None,
            result_path: None,
            created_at: "2026-11-13 10:00:00".to_owned(),
            ratio: "3:2".to_owned(),
            long_edge: 1536,
            count: 1,
            source_image: None,
        }
    }

    /// 任务记录的序列化形状就是前端契约：camelCase + 对账所需的下单参数。
    /// 持久账本（job_store）也复用同一形状做往返。
    #[test]
    fn job_view_serializes_camel_case_with_ledger_fields() {
        let mut view = job("x", "排队中");
        view.source_image = Some("C:/data/assets/src.png".to_owned());
        let value = serde_json::to_value(&view).unwrap();
        for key in ["createdAt", "longEdge", "sourceImage", "resultPath"] {
            assert!(value.get(key).is_some(), "缺少 camelCase 字段 {key}");
        }
        assert_eq!(value["ratio"], "3:2");
        assert_eq!(value["count"], 1);
        let back: JobView = serde_json::from_value(value).unwrap();
        assert_eq!(back.id, view.id);
        assert_eq!(back.created_at, view.created_at);
        assert_eq!(back.long_edge, view.long_edge);
        assert_eq!(back.source_image, view.source_image);
    }

    #[test]
    fn started_event_moves_job_to_running() {
        let mut jobs = vec![job("a", "排队中")];
        apply_events(&mut jobs, vec![WorkerEvent::Started("a".to_owned())]);
        assert_eq!(jobs[0].status, "运行中");
    }

    /// 落定的只留最近 50，未落定的永远留：长会话里 pollJobs 的克隆不再是全量历史。
    #[test]
    fn prune_keeps_pending_and_recent_settled_only() {
        let mut jobs: Vec<JobView> = (0..60)
            .map(|i| job(&format!("s{i}"), if i % 3 == 0 { "完成" } else { "运行中" }))
            .collect();
        // 全落定一批：前 50 个落定保留，后面剪掉
        for j in jobs.iter_mut() {
            j.status = "完成".to_owned();
        }
        prune_jobs(&mut jobs);
        assert_eq!(jobs.len(), 50, "落定的只留最近 50");
        // 未落定的一个都不能剪
        jobs.push(job("p1", "排队中"));
        jobs.push(job("p2", "运行中"));
        for j in jobs.iter_mut() {
            if j.id.starts_with('s') {
                j.status = "失败".to_owned();
            }
        }
        jobs.push(job("p3", "完成"));
        prune_jobs(&mut jobs);
        assert!(jobs.iter().any(|j| j.id == "p1"), "排队中必须保留");
        assert!(jobs.iter().any(|j| j.id == "p2"), "运行中必须保留");
        assert_eq!(
            jobs.iter()
                .filter(|j| matches!(j.status.as_str(), "完成" | "失败" | "已取消"))
                .count(),
            50,
            "落定总数仍受 50 上限约束"
        );
    }

    #[test]
    fn cancelled_job_is_marked_and_keeps_no_result() {
        let mut jobs = vec![job("b", "运行中")];
        apply_events(
            &mut jobs,
            vec![WorkerEvent::Done(JobDone {
                id: "b".to_owned(),
                path: None,
                error: None,
                cancelled: true,
            })],
        );
        assert_eq!(jobs[0].status, "已取消");
        assert!(jobs[0].result_path.is_none());
        assert!(jobs[0].message.is_none());
    }

    #[test]
    fn success_records_result_path() {
        let mut jobs = vec![job("c", "运行中")];
        apply_events(
            &mut jobs,
            vec![WorkerEvent::Done(JobDone {
                id: "c".to_owned(),
                path: Some(PathBuf::from("C:/tmp/out.png")),
                error: None,
                cancelled: false,
            })],
        );
        assert_eq!(jobs[0].status, "完成");
        assert!(
            jobs[0]
            .result_path
            .as_deref()
                .is_some_and(|path| path.ends_with("out.png"))
        );
    }

    /// 图已落盘、但历史没入库：状态仍是「完成」，附加说明走 message，不吞。
    /// （早先是 `let _ = db.insert(..)`，记录无声消失，事后查不到才发现问题。）
    #[test]
    fn completion_with_history_note_keeps_status_and_message() {
        let mut jobs = vec![job("c2", "运行中")];
        apply_events(
            &mut jobs,
            vec![WorkerEvent::Done(JobDone {
                id: "c2".to_owned(),
                path: Some(PathBuf::from("C:/tmp/out.png")),
                error: Some("历史写入失败：database is locked".to_owned()),
                cancelled: false,
            })],
        );
        assert_eq!(jobs[0].status, "完成", "图写成功了就不能判负");
        assert!(jobs[0].result_path.is_some(), "结果路径必须保留");
        assert!(
            jobs[0]
                .message
                .as_deref()
                .is_some_and(|note| note.contains("历史写入失败")),
            "附加问题要原样带出去：{:?}",
            jobs[0].message
        );
    }

    #[test]
    fn failure_keeps_reason() {
        let mut jobs = vec![job("d", "运行中")];
        apply_events(
            &mut jobs,
            vec![WorkerEvent::Done(JobDone {
                id: "d".to_owned(),
                path: None,
                error: Some("上游 502".to_owned()),
                cancelled: false,
            })],
        );
        assert_eq!(jobs[0].status, "失败");
        assert_eq!(jobs[0].message.as_deref(), Some("上游 502"));
    }

    #[test]
    fn events_for_unknown_job_are_ignored() {
        let mut jobs = vec![job("e", "排队中")];
        apply_events(
            &mut jobs,
            vec![
                WorkerEvent::Started("zzz".to_owned()),
                WorkerEvent::Done(JobDone {
                    id: "zzz".to_owned(),
                    path: None,
                    error: None,
                    cancelled: true,
                }),
            ],
        );
        assert_eq!(jobs[0].status, "排队中");
    }
}
