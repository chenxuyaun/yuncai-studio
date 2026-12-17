use super::*;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NleVideoServiceStatus {
    pub configured: bool,
    pub provider_label: String,
    pub protocol: String,
    pub model: String,
    pub mock_mode: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NleGenerateI2vRequest {
    pub prompt: String,
    #[serde(default)]
    pub first_frame_path: Option<String>,
    #[serde(default)]
    pub last_frame_path: Option<String>,
    #[serde(default)]
    pub ratio: Option<String>,
    #[serde(default)]
    pub duration_sec: Option<u32>,
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub shot_id: Option<String>,
    #[serde(default)]
    pub timeout_sec: Option<u64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NleGenerateI2vResult {
    pub video_path: String,
    pub provider_label: String,
    pub model: String,
    pub protocol: String,
    pub duration_sec: f64,
    pub width: Option<u32>,
    pub height: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub job_id: Option<String>,
    #[serde(default)]
    pub reused_checkpoint: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NleVideoJobRecord {
    pub job_id: String,
    pub params_hash: String,
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub shot_id: Option<String>,
    pub provider_label: String,
    pub protocol: String,
    pub model: String,
    pub upstream_job_id: String,
    /// "submitted" | "polling" | "succeeded" | "failed" | "reconcile_pending"
    pub status: String,
    #[serde(default)]
    pub video_path: Option<String>,
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub retries: u32,
    pub created_at: u64,
    pub updated_at: u64,
}

pub(super) fn now_unix_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

pub(super) fn nle_video_jobs_path(root: &Path) -> PathBuf {
    root.join("saios").join("nle-video-jobs.json")
}

pub fn load_nle_video_jobs(root: &Path) -> Vec<NleVideoJobRecord> {
    let p = nle_video_jobs_path(root);
    let Ok(raw) = std::fs::read_to_string(&p) else {
        return Vec::new();
    };
    serde_json::from_str::<Vec<NleVideoJobRecord>>(&raw).unwrap_or_default()
}

pub(super) fn save_nle_video_jobs(root: &Path, jobs: &[NleVideoJobRecord]) -> Result<(), String> {
    let p = nle_video_jobs_path(root);
    if let Some(parent) = p.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("建任务台账目录失败：{e}"))?;
    }
    let tmp = p.with_extension("json.tmp");
    let body = serde_json::to_string_pretty(jobs).map_err(|e| e.to_string())?;
    std::fs::write(&tmp, body).map_err(|e| format!("写任务台账失败：{e}"))?;
    std::fs::rename(&tmp, &p).map_err(|e| format!("原子落盘任务台账失败：{e}"))
}

pub(super) fn upsert_nle_video_job(root: &Path, rec: NleVideoJobRecord) -> Result<(), String> {
    let mut jobs = load_nle_video_jobs(root);
    if let Some(pos) = jobs.iter().position(|j| j.job_id == rec.job_id) {
        jobs[pos] = rec;
    } else {
        jobs.insert(0, rec);
    }
    jobs.truncate(120);
    save_nle_video_jobs(root, &jobs)
}

pub(super) fn compute_i2v_params_hash(
    prompt: &str,
    ratio: &str,
    duration_sec: u32,
    first_frame: Option<&str>,
    last_frame: Option<&str>,
    model: &str,
) -> String {
    let mut hasher = Sha256::new();
    hasher.update(prompt.as_bytes());
    hasher.update(b"|");
    hasher.update(ratio.as_bytes());
    hasher.update(b"|");
    hasher.update(duration_sec.to_string().as_bytes());
    hasher.update(b"|");
    hasher.update(first_frame.unwrap_or("").as_bytes());
    hasher.update(b"|");
    hasher.update(last_frame.unwrap_or("").as_bytes());
    hasher.update(b"|");
    hasher.update(model.as_bytes());
    format!("{:x}", hasher.finalize())
}

pub(super) enum NleVideoTarget {
    Seedance(crate::models::VideoServiceRecord),
    SiliconFlow(crate::models::VideoServiceRecord),
    Muse(crate::muse_video::MuseVideoConfig),
}

pub(super) fn resolve_nle_video_target(root: &Path) -> Option<NleVideoTarget> {
    use yz_story_video::providers::{
        DEFAULT_SILICONFLOW_WAN_I2V_MODEL, DEFAULT_VOLCENGINE_SEEDANCE_MODEL,
        PROTOCOL_SILICONFLOW_WAN, PROTOCOL_VOLCENGINE_SEEDANCE, detect_video_protocol,
    };
    if let Some(m) = crate::resolve_muse_video_config(root) {
        match detect_video_protocol(&m.base_url, &m.model) {
            Some(PROTOCOL_VOLCENGINE_SEEDANCE) => {
                return Some(NleVideoTarget::Seedance(
                    crate::models::VideoServiceRecord {
                        id: m.provider_id.unwrap_or_else(|| "ark".to_owned()),
                        label: m.label,
                        base_url: m.base_url,
                        model: m.model,
                        key: m.key,
                    },
                ));
            }
            Some(PROTOCOL_SILICONFLOW_WAN) => {
                return Some(NleVideoTarget::SiliconFlow(
                    crate::models::VideoServiceRecord {
                        id: m.provider_id.unwrap_or_else(|| "siliconflow".to_owned()),
                        label: m.label,
                        base_url: m.base_url,
                        model: m.model,
                        key: m.key,
                    },
                ));
            }
            _ => return Some(NleVideoTarget::Muse(m)),
        }
    }
    if let Some(s) = crate::models::provider_by_host_with_key(
        root,
        "volces.com",
        DEFAULT_VOLCENGINE_SEEDANCE_MODEL,
    ) {
        return Some(NleVideoTarget::Seedance(s));
    }
    if let Some(sf) = crate::models::provider_by_host_with_key(
        root,
        "siliconflow",
        DEFAULT_SILICONFLOW_WAN_I2V_MODEL,
    ) {
        return Some(NleVideoTarget::SiliconFlow(sf));
    }
    None
}

pub fn probe_video_service_blocking(root: &Path) -> NleVideoServiceStatus {
    use yz_story_video::providers::{
        PROTOCOL_MUSE_VIDEO, PROTOCOL_SILICONFLOW_WAN, PROTOCOL_VOLCENGINE_SEEDANCE,
    };
    let mock_mode = matches!(
        std::env::var("YZ_FORCE_MOCK").as_deref(),
        Ok("1") | Ok("true")
    ) || crate::provider_mode::is_mock(root);
    match resolve_nle_video_target(root) {
        Some(NleVideoTarget::Seedance(rec)) => NleVideoServiceStatus {
            configured: true,
            provider_label: rec.label,
            protocol: PROTOCOL_VOLCENGINE_SEEDANCE.to_owned(),
            model: rec.model,
            mock_mode,
            reason: None,
        },
        Some(NleVideoTarget::SiliconFlow(rec)) => NleVideoServiceStatus {
            configured: true,
            provider_label: rec.label,
            protocol: PROTOCOL_SILICONFLOW_WAN.to_owned(),
            model: rec.model,
            mock_mode,
            reason: None,
        },
        Some(NleVideoTarget::Muse(cfg)) => NleVideoServiceStatus {
            configured: true,
            provider_label: cfg.label,
            protocol: PROTOCOL_MUSE_VIDEO.to_owned(),
            model: cfg.model,
            mock_mode,
            reason: None,
        },
        None => NleVideoServiceStatus {
            configured: mock_mode,
            provider_label: if mock_mode {
                "本地演练视频通道 (Mock H.264)".to_owned()
            } else {
                "未配置外部视频模型".to_owned()
            },
            protocol: if mock_mode { "mock" } else { "none" }.to_owned(),
            model: if mock_mode {
                "mock-moving-bar-h264".to_owned()
            } else {
                String::new()
            },
            mock_mode,
            reason: (!mock_mode).then(|| "未配置可用 Seedance / Wan2.2 / Muse 视频接口".to_owned()),
        },
    }
}

#[inline(never)]
fn generate_i2v_mock_clip(out_mp4: &Path) -> Result<NleGenerateI2vResult, String> {
    let ffmpeg = ffmpeg_path()?;
    let st = run_hidden_cmd(&ffmpeg)
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=640x360:rate=24:duration=2",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-movflags",
            "+faststart",
        ])
        .arg(out_mp4)
        .status()
        .map_err(|e| format!("演练视频生成失败：{e}"))?;
    if !st.success() || !out_mp4.is_file() {
        return Err("演练视频生成未成功".to_owned());
    }
    let probe = probe_media(out_mp4)?;
    Ok(NleGenerateI2vResult {
        video_path: out_mp4.to_string_lossy().into_owned(),
        provider_label: "本地演练视频通道 (Mock H.264)".to_owned(),
        model: "mock-moving-bar-h264".to_owned(),
        protocol: "mock".to_owned(),
        duration_sec: probe.duration_sec,
        width: probe.width,
        height: probe.height,
        job_id: None,
        reused_checkpoint: false,
    })
}

#[inline(never)]
fn submit_nle_i2v_upstream(
    target: &NleVideoTarget,
    clean_prompt: &str,
    ratio: &str,
    duration_sec: u32,
    first_frame: Option<&str>,
    references: Vec<yz_story_video::providers::VideoReferenceInput>,
) -> Result<(String, String, String, String), String> {
    use yz_story_video::providers::{
        PROTOCOL_MUSE_VIDEO, PROTOCOL_SILICONFLOW_WAN, PROTOCOL_VOLCENGINE_SEEDANCE,
        SiliconFlowWanConfig, VideoGenerateRequest, VolcengineSeedanceConfig, seedance_submit,
        siliconflow_submit,
    };

    Ok(match target {
        NleVideoTarget::Seedance(rec) => {
            let cfg = VolcengineSeedanceConfig {
                base_url: rec.base_url.clone(),
                api_key: rec.key.clone(),
            };
            let vreq = VideoGenerateRequest {
                model: rec.model.clone(),
                prompt: clean_prompt.to_owned(),
                negative_prompt: Some(
                    "blurry, low quality, distorted face, static freeze, watermark, text"
                        .to_owned(),
                ),
                ratio: ratio.to_owned(),
                duration_sec,
                generate_audio: false,
                references,
            };
            let res = seedance_submit(&cfg, &vreq)?;
            (
                rec.label.clone(),
                rec.model.clone(),
                PROTOCOL_VOLCENGINE_SEEDANCE.to_owned(),
                res.upstream_job_id,
            )
        }
        NleVideoTarget::SiliconFlow(rec) => {
            let cfg = SiliconFlowWanConfig {
                base_url: rec.base_url.clone(),
                api_key: rec.key.clone(),
            };
            let vreq = VideoGenerateRequest {
                model: rec.model.clone(),
                prompt: clean_prompt.to_owned(),
                negative_prompt: Some(
                    "blurry, low quality, distorted face, static freeze, watermark, text"
                        .to_owned(),
                ),
                ratio: ratio.to_owned(),
                duration_sec,
                generate_audio: false,
                references,
            };
            let res = siliconflow_submit(&cfg, &vreq)?;
            (
                rec.label.clone(),
                rec.model.clone(),
                PROTOCOL_SILICONFLOW_WAN.to_owned(),
                res.upstream_job_id,
            )
        }
        NleVideoTarget::Muse(cfg) => {
            let landscape = ratio != "9:16";
            let res = crate::muse_video::submit(
                cfg,
                clean_prompt,
                duration_sec,
                landscape,
                first_frame.map(Path::new),
            )?;
            (
                cfg.label.clone(),
                cfg.model.clone(),
                PROTOCOL_MUSE_VIDEO.to_owned(),
                res.id,
            )
        }
    })
}

#[inline(never)]
fn poll_nle_i2v_until_done(
    root: &Path,
    target: &NleVideoTarget,
    out_dir: &Path,
    job_rec: &mut NleVideoJobRecord,
    max_wait: Duration,
) -> Result<String, String> {
    use yz_story_video::providers::{
        SiliconFlowWanConfig, VideoPollOutcome, VolcengineSeedanceConfig, seedance_poll,
        siliconflow_poll,
    };

    let started = Instant::now();
    loop {
        if started.elapsed() > max_wait {
            job_rec.status = "reconcile_pending".to_owned();
            job_rec.error = Some("轮询超时，已保留上游任务单号待后续核账恢复".to_owned());
            job_rec.updated_at = now_unix_secs();
            let _ = upsert_nle_video_job(root, job_rec.clone());
            return Err(format!(
                "{} 生成超时（超过 {}s），已保留任务单号 {} 供后续续查恢复，不会重复提交计费请求",
                job_rec.provider_label,
                max_wait.as_secs(),
                job_rec.upstream_job_id
            ));
        }
        std::thread::sleep(Duration::from_secs(2));
        let outcome = match target {
            NleVideoTarget::Seedance(rec) => seedance_poll(
                &VolcengineSeedanceConfig {
                    base_url: rec.base_url.clone(),
                    api_key: rec.key.clone(),
                },
                &job_rec.upstream_job_id,
            )?,
            NleVideoTarget::SiliconFlow(rec) => siliconflow_poll(
                &SiliconFlowWanConfig {
                    base_url: rec.base_url.clone(),
                    api_key: rec.key.clone(),
                },
                &job_rec.upstream_job_id,
            )?,
            NleVideoTarget::Muse(cfg) => {
                match crate::muse_video::poll_detailed(cfg, out_dir, &job_rec.upstream_job_id)? {
                    crate::muse_video::MusePollOutcome::Queued => {
                        VideoPollOutcome::Pending { progress: None }
                    }
                    crate::muse_video::MusePollOutcome::Running(p) => {
                        VideoPollOutcome::Running { progress: p }
                    }
                    crate::muse_video::MusePollOutcome::Succeeded { path } => {
                        VideoPollOutcome::Succeeded {
                            download_url: format!("local://{path}"),
                        }
                    }
                    crate::muse_video::MusePollOutcome::Failed(e)
                    | crate::muse_video::MusePollOutcome::DownloadFailed { error: e, .. } => {
                        VideoPollOutcome::Failed { error: e }
                    }
                    crate::muse_video::MusePollOutcome::Cancelled => VideoPollOutcome::Cancelled,
                }
            }
        };
        match outcome {
            VideoPollOutcome::Pending { .. } | VideoPollOutcome::Running { .. } => continue,
            VideoPollOutcome::Succeeded { download_url } => return Ok(download_url),
            VideoPollOutcome::Failed { error } => {
                job_rec.status = "failed".to_owned();
                job_rec.error = Some(error.clone());
                job_rec.updated_at = now_unix_secs();
                let _ = upsert_nle_video_job(root, job_rec.clone());
                return Err(format!("{} 生成失败：{error}", job_rec.provider_label));
            }
            VideoPollOutcome::Cancelled => {
                job_rec.status = "failed".to_owned();
                job_rec.error = Some("用户或上游已取消".to_owned());
                job_rec.updated_at = now_unix_secs();
                let _ = upsert_nle_video_job(root, job_rec.clone());
                return Err(format!("{} 已取消生成任务", job_rec.provider_label));
            }
        }
    }
}

pub fn generate_i2v_clip_blocking(
    root: &Path,
    req: &NleGenerateI2vRequest,
) -> Result<NleGenerateI2vResult, String> {
    use yz_story_video::providers::{
        VideoReferenceInput, download_video_verified, encode_image_file_as_data_uri,
    };

    let clean_prompt = req.prompt.trim();
    if clean_prompt.is_empty() {
        return Err("视频生成提示词不能为空".to_owned());
    }
    let ratio = req
        .ratio
        .as_deref()
        .map(str::trim)
        .filter(|s| matches!(*s, "16:9" | "9:16" | "1:1"))
        .unwrap_or("16:9")
        .to_owned();
    let duration_sec = req.duration_sec.unwrap_or(5).clamp(4, 10);

    let out_dir = root.join("videos");
    std::fs::create_dir_all(&out_dir).map_err(|e| format!("建生成视频目录失败：{e}"))?;
    let out_mp4 = out_dir.join(format!(
        "gen-i2v-{}.mp4",
        &uuid::Uuid::new_v4().simple().to_string()[..10]
    ));

    let mock_mode = matches!(
        std::env::var("YZ_FORCE_MOCK").as_deref(),
        Ok("1") | Ok("true")
    ) || crate::provider_mode::is_mock(root);

    if mock_mode {
        return generate_i2v_mock_clip(&out_mp4);
    }

    let target = resolve_nle_video_target(root).ok_or_else(|| {
        "尚未配置可用 AI 视频生成服务，请先在「系统设置 → 模型中心」配置火山方舟 Seedance、硅基流动 Wan2.2 或 Muse 视频服务。".to_owned()
    })?;

    let mut references = Vec::new();
    let first_frame = req
        .first_frame_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && Path::new(s).is_file())
        .map(str::to_owned);
    let last_frame = req
        .last_frame_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && Path::new(s).is_file())
        .map(str::to_owned);
    if let Some(ref fp) = first_frame {
        references.push(VideoReferenceInput {
            role: "first_frame".to_owned(),
            image_data_uri_or_url: encode_image_file_as_data_uri(Path::new(fp))?,
        });
    }
    if let Some(ref lp) = last_frame {
        references.push(VideoReferenceInput {
            role: "last_frame".to_owned(),
            image_data_uri_or_url: encode_image_file_as_data_uri(Path::new(lp))?,
        });
    }

    let target_model = match &target {
        NleVideoTarget::Seedance(rec) => rec.model.clone(),
        NleVideoTarget::SiliconFlow(rec) => rec.model.clone(),
        NleVideoTarget::Muse(cfg) => cfg.model.clone(),
    };
    let params_hash = compute_i2v_params_hash(
        clean_prompt,
        &ratio,
        duration_sec,
        first_frame.as_deref(),
        last_frame.as_deref(),
        &target_model,
    );

    // 优先检查异步任务台账：已完成则直接复用产物；超时挂起/进行中则按原 upstream_job_id 续查，严禁重复提交计费任务
    let existing_jobs = load_nle_video_jobs(root);
    if let Some(done_job) = existing_jobs.iter().find(|j| {
        j.params_hash == params_hash
            && j.status == "succeeded"
            && j.video_path
                .as_deref()
                .map(|vp| Path::new(vp).is_file())
                .unwrap_or(false)
    }) {
        let vp = done_job.video_path.clone().unwrap();
        if let Ok(probe) = probe_media(Path::new(&vp)) {
            return Ok(NleGenerateI2vResult {
                video_path: vp,
                provider_label: done_job.provider_label.clone(),
                model: done_job.model.clone(),
                protocol: done_job.protocol.clone(),
                duration_sec: probe.duration_sec,
                width: probe.width,
                height: probe.height,
                job_id: Some(done_job.job_id.clone()),
                reused_checkpoint: true,
            });
        }
    }

    let pending_checkpoint = existing_jobs.into_iter().find(|j| {
        j.params_hash == params_hash
            && matches!(
                j.status.as_str(),
                "submitted" | "polling" | "reconcile_pending"
            )
            && !j.upstream_job_id.trim().is_empty()
    });

    let (local_job_id, provider_label, model, protocol, job_id, retries, reused_checkpoint) =
        if let Some(prev_job) = pending_checkpoint {
            (
                prev_job.job_id,
                prev_job.provider_label,
                prev_job.model,
                prev_job.protocol,
                prev_job.upstream_job_id,
                prev_job.retries + 1,
                true,
            )
        } else {
            let (pl, md, pr, up_id) = submit_nle_i2v_upstream(
                &target,
                clean_prompt,
                &ratio,
                duration_sec,
                first_frame.as_deref(),
                references,
            )?;
            let lid = format!("vjob-{}", &uuid::Uuid::new_v4().simple().to_string()[..10]);
            (lid, pl, md, pr, up_id, 0, false)
        };

    let now_ts = now_unix_secs();
    let mut job_rec = NleVideoJobRecord {
        job_id: local_job_id.clone(),
        params_hash,
        project_id: req.project_id.clone(),
        shot_id: req.shot_id.clone(),
        provider_label: provider_label.clone(),
        protocol: protocol.clone(),
        model: model.clone(),
        upstream_job_id: job_id,
        status: "polling".to_owned(),
        video_path: None,
        error: None,
        retries,
        created_at: now_ts,
        updated_at: now_ts,
    };
    let _ = upsert_nle_video_job(root, job_rec.clone());

    let max_wait = Duration::from_secs(req.timeout_sec.unwrap_or(240).clamp(10, 600));
    let download_url = poll_nle_i2v_until_done(root, &target, &out_dir, &mut job_rec, max_wait)?;

    let final_path = if let Some(local) = download_url.strip_prefix("local://") {
        PathBuf::from(local)
    } else {
        download_video_verified(&download_url, None, &out_mp4)?;
        out_mp4
    };
    let probe = probe_media(&final_path)?;
    job_rec.status = "succeeded".to_owned();
    job_rec.video_path = Some(final_path.to_string_lossy().into_owned());
    job_rec.error = None;
    job_rec.updated_at = now_unix_secs();
    let _ = upsert_nle_video_job(root, job_rec);

    Ok(NleGenerateI2vResult {
        video_path: final_path.to_string_lossy().into_owned(),
        provider_label,
        model,
        protocol,
        duration_sec: probe.duration_sec,
        width: probe.width,
        height: probe.height,
        job_id: Some(local_job_id),
        reused_checkpoint,
    })
}
