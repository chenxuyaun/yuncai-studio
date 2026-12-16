//! 视频技术体检：黑帧 / 冻帧 / 重复帧 / 解码错误 / 响度 + 免费本地修复。
//!
//! 边界（写进报告，不写「已隔离」）：
//! - 只做技术层，不做手指、脸、文字、口型、跨镜连续性（那些走剧集现有 L3 VLM）。
//! - 修复会重新编码，保留段只做重扫 + 时长 + 可播放校验，**不承诺逐帧字节一致**。
//! - 不调用任何付费生成服务；付费局部重画只导出素材与提示词（后续版本）。
//! - 设计参考 fixslop（CC BY-NC-ND 4.0），未复制其代码、文案或检查清单；
//!   检测与修复都基于 FFmpeg 公共滤镜和云章现有模块。

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::autocut::{MediaWarning, probe_media};
use crate::write_text_atomic;

const ENGINE: &str = "video_checkup/1";
const MAX_REPORTS: usize = 40;
const DEFAULT_LOUDNESS: f64 = -14.0;
const DEFAULT_TRUE_PEAK: f64 = -1.0;

// ── 类型 ────────────────────────────────────────────────────────────────

#[derive(Clone, Debug)]
pub struct CheckupOptions {
    pub black_min_duration: f64,
    pub black_pix_th: f64,
    pub freeze_min_duration: f64,
    pub freeze_noise_db: f64,
    pub duplicate_min_extra: usize,
    pub loudness_target: f64,
    pub true_peak: f64,
}

impl Default for CheckupOptions {
    fn default() -> Self {
        Self {
            black_min_duration: 0.05,
            black_pix_th: 0.10,
            freeze_min_duration: 0.10,
            freeze_noise_db: -60.0,
            duplicate_min_extra: 2,
            loudness_target: DEFAULT_LOUDNESS,
            true_peak: DEFAULT_TRUE_PEAK,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckupTarget {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub story_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shot_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub take_id: Option<String>,
    pub path: String,
    pub duration_sec: f64,
    pub fps: f64,
    #[serde(default)]
    pub width: u32,
    #[serde(default)]
    pub height: u32,
    #[serde(default)]
    pub has_video: bool,
    #[serde(default)]
    pub has_audio: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckupFinding {
    pub id: String,
    /// technical | visual | audio | media
    pub category: String,
    /// blocker | warn | info
    pub severity: String,
    pub code: String,
    pub summary: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start_sec: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end_sec: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start_frame: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end_frame: Option<u64>,
    pub remediation: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckupRepairOption {
    pub id: String,
    /// L0 | L2
    pub level: String,
    pub label: String,
    pub free: bool,
    pub changes_duration: bool,
    pub description: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckupVerify {
    pub passed: bool,
    pub checks: Vec<String>,
    pub warnings: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output_duration_sec: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output_lufs: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output_true_peak: Option<f64>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckupReport {
    pub report_id: String,
    pub target: CheckupTarget,
    pub verdict: String,
    pub score: f64,
    pub findings: Vec<CheckupFinding>,
    pub media_warnings: Vec<MediaWarning>,
    pub repair_options: Vec<CheckupRepairOption>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub verify: Option<CheckupVerify>,
    pub created_at: u64,
    pub engine: String,
    /// 写在报告里，UI 和下游都看得见。
    pub guarantee: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckupJob {
    pub job_id: String,
    pub story_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shot_id: Option<String>,
    /// running | done | failed | cancelled
    pub status: String,
    pub done: u32,
    pub total: u32,
    pub report_ids: Vec<String>,
    #[serde(default)]
    pub errors: Vec<String>,
    pub started_at: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub finished_at: Option<u64>,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct CheckupIndex {
    #[serde(default)]
    entries: Vec<CheckupIndexEntry>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CheckupIndexEntry {
    report_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    story_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    shot_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    take_id: Option<String>,
    path: String,
    verdict: String,
    score: f64,
    created_at: u64,
    report_path: String,
}

// ── 公共入口 ────────────────────────────────────────────────────────────

pub fn capabilities() -> Value {
    let ffmpeg = crate::video_tools::ffmpeg_path();
    let ffprobe = crate::autocut::ffprobe_path();
    json!({
        "ffmpeg": ffmpeg.is_ok(),
        "ffmpegPath": ffmpeg.as_ref().ok().map(|p| p.display().to_string()),
        "ffprobe": ffprobe.is_ok(),
        "ffprobePath": ffprobe.as_ref().ok().map(|p| p.display().to_string()),
        "ffmpegError": ffmpeg.err(),
        "ffprobeError": ffprobe.err(),
        "checks": ["decode", "black", "freeze", "duplicate", "loudness"],
        "limits": "技术层体检；不含手指/脸/文字/口型/跨镜连续性；修复会重新编码",
    })
}

/// 启动一次体检任务（单镜 / 全部镜头 / 整集成片），立即返回 jobId；前端轮询 job。
pub fn start_scan_with_scope(
    root: &Path,
    story_id: &str,
    shot_id: Option<&str>,
    scope: Option<&str>,
    options: &CheckupOptions,
) -> Result<Value, String> {
    let scope = ScanScope::parse(scope);
    let targets = collect_targets(root, story_id, shot_id, scope)?;
    if targets.is_empty() {
        return Err(match scope {
            ScanScope::Episode => "还没有整集成片：先导出整集 MP4，再回来体检。".to_owned(),
            _ => "这个剧集还没有可体检的视频 take：先生成视频，再回来体检。".to_owned(),
        });
    }
    let total = targets.len();
    let job_id = format!("chkjob-{}", short_id());
    let job = CheckupJob {
        job_id: job_id.clone(),
        story_id: story_id.to_owned(),
        shot_id: shot_id.map(str::to_owned),
        status: "running".to_owned(),
        done: 0,
        total: total as u32,
        report_ids: Vec::new(),
        errors: Vec::new(),
        started_at: now_secs(),
        finished_at: None,
    };
    write_job(root, &job)?;

    let cancel = Arc::new(AtomicBool::new(false));
    if let Ok(mut map) = jobs().lock() {
        map.insert(job_id.clone(), cancel.clone());
    }

    let root = root.to_path_buf();
    let story_id = story_id.to_owned();
    let job_id_thread = job_id.clone();
    let options = options.clone();
    std::thread::spawn(move || {
        let mut current = job;
        for (idx, target) in targets.iter().enumerate() {
            if cancel.load(Ordering::SeqCst) {
                current.status = "cancelled".to_owned();
                current.finished_at = Some(now_secs());
                let _ = write_job(&root, &current);
                if let Ok(mut map) = jobs().lock() {
                    map.remove(&job_id_thread);
                }
                return;
            }
            current.done = idx as u32;
            let _ = write_job(&root, &current);

            let shot_id_arg = if target.episode {
                None
            } else {
                Some(target.shot_id.as_str())
            };
            match scan_file(
                &target.path,
                Some(&story_id),
                shot_id_arg,
                target.take_id.as_deref(),
                &options,
                cancel.as_ref(),
            ) {
                Ok(report) => match save_report(&root, &report) {
                    Ok(_) => current.report_ids.push(report.report_id),
                    Err(err) => current
                        .errors
                        .push(format!("{}: {err}", target.path.display())),
                },
                Err(err) => {
                    if err == "已取消" {
                        current.status = "cancelled".to_owned();
                        current.finished_at = Some(now_secs());
                        let _ = write_job(&root, &current);
                        if let Ok(mut map) = jobs().lock() {
                            map.remove(&job_id_thread);
                        }
                        return;
                    }
                    current.errors.push(if target.episode {
                        format!("整集成片: {err}")
                    } else {
                        format!("镜头 {}: {err}", target.shot_id)
                    });
                }
            }
            current.done = (idx + 1) as u32;
            let _ = write_job(&root, &current);
        }
        current.status = if current.errors.is_empty() {
            "done".to_owned()
        } else {
            "failed".to_owned()
        };
        current.finished_at = Some(now_secs());
        let _ = write_job(&root, &current);
        if let Ok(mut map) = jobs().lock() {
            map.remove(&job_id_thread);
        }
    });

    Ok(json!({"jobId": job_id, "total": total}))
}

pub fn job_status(root: &Path, job_id: &str) -> Result<Value, String> {
    let mut job = read_job(root, job_id)?;
    if job.status == "running" {
        let alive = jobs()
            .lock()
            .map(|map| map.contains_key(job_id))
            .unwrap_or(false);
        if !alive {
            job.status = "failed".to_owned();
            job.errors
                .push("应用重启或任务线程已结束，体检被中断。".to_owned());
            job.finished_at = Some(now_secs());
            let _ = write_job(root, &job);
        }
    }
    Ok(serde_json::to_value(job).unwrap_or(Value::Null))
}

pub fn cancel_job(job_id: &str) -> bool {
    if let Ok(map) = jobs().lock() {
        if let Some(flag) = map.get(job_id) {
            flag.store(true, Ordering::SeqCst);
            return true;
        }
    }
    false
}

/// 直接扫描数据目录内的一个视频文件（无界面验收 / 未来的「任意本地视频」入口）。
pub fn scan_file_to_report(root: &Path, path: &Path) -> Result<Value, String> {
    let canonical = path
        .canonicalize()
        .map_err(|e| format!("视频文件不可访问：{}（{e}）", path.display()))?;
    let root_canonical = root
        .canonicalize()
        .map_err(|e| format!("数据目录不可访问：{}（{e}）", root.display()))?;
    if !canonical.starts_with(&root_canonical) {
        return Err("只允许扫描数据目录内的视频文件。".to_owned());
    }
    let report = scan_file(
        &canonical,
        None,
        None,
        None,
        &CheckupOptions::default(),
        &AtomicBool::new(false),
    )?;
    save_report(root, &report)?;
    serde_json::to_value(report).map_err(|e| e.to_string())
}

/// 供 `nle_render_video` 内部复用：直接对临时输出成片执行 decode / black / freeze 验收，不写盘报告。
pub(crate) fn scan_media_for_delivery(path: &Path) -> Result<CheckupReport, String> {
    scan_file(
        path,
        None,
        None,
        None,
        &CheckupOptions::default(),
        &AtomicBool::new(false),
    )
}

pub fn content_summary(root: &Path, story_id: &str) -> Result<Value, String> {
    let detail = crate::story_video_service::story_detail(root, story_id)?;
    Ok(content_summary_from_detail(&detail))
}

fn content_summary_from_detail(detail: &Value) -> Value {
    let shots = detail
        .get("shots")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let mut items = Vec::new();
    let mut shots_with_reports = 0u64;
    let mut blockers = 0u64;
    let mut warns = 0u64;
    for shot in &shots {
        let shot_id = shot.get("shotId").and_then(|v| v.as_str()).unwrap_or("");
        let shot_no = shot
            .get("episodeShotOrder")
            .and_then(|v| v.as_u64())
            .unwrap_or(0);
        let report = shot.get("latestJevReport");
        let verdict = report
            .and_then(|r| r.get("verdict"))
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let score = report
            .and_then(|r| r.get("overallScore"))
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0);
        let findings = report
            .and_then(|r| r.get("findings"))
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        let mut views = Vec::new();
        for (index, finding) in findings.iter().enumerate() {
            let severity = finding
                .get("severity")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if severity == "blocker" {
                blockers += 1;
            } else if severity == "warn" {
                warns += 1;
            }
            if index >= 20 {
                continue;
            }
            views.push(json!({
                "findingId": finding.get("findingId").cloned().unwrap_or(Value::Null),
                "severity": severity,
                "code": finding.get("code").and_then(|v| v.as_str()).unwrap_or(""),
                "summary": finding.get("summary").and_then(|v| v.as_str()).unwrap_or(""),
            }));
        }
        if !verdict.is_empty() {
            shots_with_reports += 1;
        }
        items.push(json!({
            "shotId": shot_id,
            "shotNo": shot_no,
            "verdict": verdict,
            "score": score,
            "findings": views,
        }));
    }
    json!({
        "shots": items,
        "shotsTotal": shots.len(),
        "shotsWithReports": shots_with_reports,
        "blockers": blockers,
        "warns": warns,
    })
}

pub fn list_reports(
    root: &Path,
    story_id: Option<&str>,
    shot_id: Option<&str>,
    limit: usize,
) -> Value {
    let index = load_index(root);
    let mut reports = Vec::new();
    let cap = limit.clamp(1, MAX_REPORTS);
    for entry in index.entries.iter() {
        if reports.len() >= cap {
            break;
        }
        if let Some(want) = story_id {
            if entry.story_id.as_deref() != Some(want) {
                continue;
            }
        }
        if let Some(want) = shot_id {
            if entry.shot_id.as_deref() != Some(want) {
                continue;
            }
        }
        let path = root.join(&entry.report_path);
        if let Ok(text) = std::fs::read_to_string(&path) {
            if let Ok(report) = serde_json::from_str::<CheckupReport>(&text) {
                reports.push(report);
            }
        }
    }
    json!({"reports": reports})
}

pub fn apply_repair(root: &Path, report_id: &str, repair_id: &str) -> Result<Value, String> {
    let (mut report, report_path) = load_report(root, report_id)?;
    let input = PathBuf::from(&report.target.path);
    if !input.is_file() {
        return Err(format!("源视频不存在：{}", input.display()));
    }
    let output_dir = root.join("videos").join("checkup");
    std::fs::create_dir_all(&output_dir).map_err(|e| format!("创建体检输出目录失败：{e}"))?;
    let output = output_dir.join(format!(
        "{}-{}.mp4",
        safe_name(report_id),
        safe_name(repair_id)
    ));

    let verify = match repair_id {
        "loudnorm" => {
            if !report.target.has_audio {
                return Err("这条视频没有音轨，不能做响度归一。".to_owned());
            }
            run_loudnorm(&input, &output)?;
            verify_loudness(&output)?
        }
        "trim_black_freeze" => {
            let removed = removal_ranges(&report);
            if removed.is_empty() {
                return Err("报告里没有可剪的黑帧/冻帧区间。".to_owned());
            }
            run_trim(&input, &output, &report, &removed)?;
            verify_trim(&output, &report, &removed)?
        }
        other => return Err(format!("未知的修复方案：{other}")),
    };

    report.verify = Some(verify.clone());
    write_text_atomic(
        &report_path,
        &serde_json::to_string_pretty(&report).unwrap_or_default(),
    )
    .map_err(|e| format!("写回报告失败：{e}"))?;

    Ok(json!({
        "reportId": report_id,
        "repairId": repair_id,
        "outputPath": output.display().to_string(),
        "verify": verify,
    }))
}

/// 视频体检二期：离线导出局部重画任务包（`job.json` + 提示词草稿，0 费用，绝不自动调用付费模型）。
pub fn export_redraw_job(root: &Path, report_id: &str) -> Result<Value, String> {
    let (report, _) = load_report(root, report_id)?;
    let out_dir = root
        .join("videos")
        .join("checkup")
        .join(format!("redraw-{}", safe_name(report_id)));
    std::fs::create_dir_all(&out_dir).map_err(|e| format!("创建重画任务目录失败：{e}"))?;

    let segments: Vec<Value> = report
        .findings
        .iter()
        .filter(|f| f.severity == "blocker" || f.severity == "warn" || f.start_sec.is_some())
        .enumerate()
        .map(|(idx, f)| {
            json!({
                "index": idx + 1,
                "category": f.category,
                "code": f.code,
                "severity": f.severity,
                "startSec": f.start_sec,
                "endSec": f.end_sec,
                "summary": f.summary,
                "suggestedPrompt": format!("保持镜头主体与光线一致，平滑补全并替换 {}({}) 问题片段：{}", f.category, f.code, f.summary),
            })
        })
        .collect();

    let job_path = out_dir.join("job.json");
    let readme_path = out_dir.join("README-redraw.txt");
    let job_json = json!({
        "format": "yuncai-redraw-job/v1",
        "reportId": report.report_id,
        "storyId": report.target.story_id,
        "shotId": report.target.shot_id,
        "sourceVideo": report.target.path,
        "verdict": report.verdict,
        "costNotice": "纯离线导出任务包（0 费用），不会自动调用任何付费视频重画模型。",
        "segmentCount": segments.len(),
        "segments": segments,
    });
    write_text_atomic(
        &job_path,
        &serde_json::to_string_pretty(&job_json).unwrap_or_default(),
    )
    .map_err(|e| format!("写入重画 job.json 失败：{e}"))?;
    let readme = format!(
        "云章视频体检 · 局部重画任务包\n报告 ID：{}\n源视频：{}\n检出待重画片段：{} 条\n说明：请将 job.json 中的时间区间与 suggestedPrompt 导入你指定的重画工作流；本导出为 0 费用离线操作。\n",
        report.report_id,
        report.target.path,
        job_json["segmentCount"].as_u64().unwrap_or(0)
    );
    let _ = write_text_atomic(&readme_path, &readme);

    Ok(json!({
        "reportId": report.report_id,
        "outputDir": out_dir.display().to_string(),
        "jobPath": job_path.display().to_string(),
        "segmentCount": job_json["segmentCount"],
    }))
}

// ── 扫描 ────────────────────────────────────────────────────────────────

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ScanScope {
    CurrentShot,
    AllShots,
    Episode,
}

impl ScanScope {
    pub fn parse(raw: Option<&str>) -> Self {
        match raw.unwrap_or("all").trim() {
            "shot" | "current" => Self::CurrentShot,
            "episode" => Self::Episode,
            _ => Self::AllShots,
        }
    }
}

struct ScanTarget {
    shot_id: String,
    take_id: Option<String>,
    path: PathBuf,
    episode: bool,
}

fn collect_targets(
    root: &Path,
    story_id: &str,
    shot_id: Option<&str>,
    scope: ScanScope,
) -> Result<Vec<ScanTarget>, String> {
    let detail = crate::story_video_service::story_detail(root, story_id)?;
    if scope == ScanScope::Episode {
        return Ok(episode_target_from_detail(&detail));
    }
    Ok(targets_from_detail(&detail, shot_id))
}

fn episode_target_from_detail(detail: &Value) -> Vec<ScanTarget> {
    let exports = detail.get("exports").and_then(|v| v.as_array());
    let Some(exports) = exports else {
        return Vec::new();
    };
    let mut best: Option<(PathBuf, u64)> = None;
    for export in exports {
        let path = export.get("path").and_then(|v| v.as_str()).unwrap_or("");
        if path.trim().is_empty() {
            continue;
        }
        let parsed = PathBuf::from(path);
        if !parsed.is_file() {
            continue;
        }
        let occurred = export
            .get("occurredAt")
            .and_then(|v| v.as_u64())
            .unwrap_or(0);
        if best
            .as_ref()
            .map(|(_, newest)| occurred >= *newest)
            .unwrap_or(true)
        {
            best = Some((parsed, occurred));
        }
    }
    best.map(|(path, _)| {
        vec![ScanTarget {
            shot_id: String::new(),
            take_id: None,
            path,
            episode: true,
        }]
    })
    .unwrap_or_default()
}

fn targets_from_detail(detail: &Value, shot_id: Option<&str>) -> Vec<ScanTarget> {
    let shots = detail.get("shots").and_then(|v| v.as_array());
    let Some(shots) = shots else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for shot in shots {
        let sid = shot.get("shotId").and_then(|v| v.as_str()).unwrap_or("");
        if sid.is_empty() {
            continue;
        }
        if let Some(want) = shot_id {
            if sid != want {
                continue;
            }
        }
        let takes = shot.get("takes").and_then(|v| v.as_array());
        let Some(takes) = takes else { continue };
        let mut picked: Option<(String, PathBuf, u64)> = None;
        for take in takes {
            let path = take.get("videoPath").and_then(|v| v.as_str()).unwrap_or("");
            if path.trim().is_empty() {
                continue;
            }
            let tid = take
                .get("takeId")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_owned();
            let created = take.get("createdAt").and_then(|v| v.as_u64()).unwrap_or(0);
            if picked
                .as_ref()
                .map(|(_, _, best)| created >= *best)
                .unwrap_or(true)
            {
                picked = Some((tid, PathBuf::from(path), created));
            }
        }
        if let Some((take_id, path, _)) = picked {
            if path.is_file() {
                out.push(ScanTarget {
                    shot_id: sid.to_owned(),
                    take_id: if take_id.is_empty() {
                        None
                    } else {
                        Some(take_id)
                    },
                    path,
                    episode: false,
                });
            }
        }
    }
    out
}

#[inline(never)]
fn scan_video_stream_findings(
    path: &Path,
    duration: f64,
    fps: f64,
    options: &CheckupOptions,
    cancel: &AtomicBool,
    findings: &mut Vec<CheckupFinding>,
) -> Result<(), String> {
    check_cancel(cancel)?;
    match run_decode_check(path) {
        Ok(stderr) => {
            let err_lines: Vec<&str> = stderr
                .lines()
                .map(str::trim)
                .filter(|line| !line.is_empty())
                .collect();
            if !err_lines.is_empty() {
                findings.push(finding(
                    "technical",
                    "blocker",
                    "DECODE_ERROR",
                    "解码过程中出现错误，成片可能花屏或无法完整播放。",
                    None,
                    None,
                    format!(
                        "先重新导出为 H.264/AAC MP4；ffmpeg 首条错误：{}",
                        clip(&err_lines[0], 160)
                    ),
                ));
            }
        }
        Err(err) => findings.push(check_failed("decode", &err)),
    }

    check_cancel(cancel)?;
    let black_filter = format!(
        "blackdetect=d={}:pix_th={}",
        options.black_min_duration, options.black_pix_th
    );
    let mut black_ranges: Vec<(f64, f64)> = Vec::new();
    match run_ffmpeg_filter(path, &["-an"], Some("null"), Some(&black_filter)) {
        Ok(stderr) => {
            for (start, end) in parse_blackdetect(&stderr) {
                let secs = end - start;
                if secs + 1e-6 < options.black_min_duration {
                    continue;
                }
                black_ranges.push((start, end));
                findings.push(finding(
                    "visual",
                    if secs >= 1.0 { "blocker" } else { "warn" },
                    "BLACK_FRAMES",
                    &format!("检测到 {:.2}s 黑帧。", secs),
                    Some(start),
                    Some(end),
                    "剪掉这段黑帧，或回到生成环节补拍。".to_owned(),
                ));
            }
        }
        Err(err) => findings.push(check_failed("blackdetect", &err)),
    }

    check_cancel(cancel)?;
    let freeze_filter = format!(
        "freezedetect=n={}dB:d={}",
        options.freeze_noise_db, options.freeze_min_duration
    );
    match run_ffmpeg_filter(path, &["-an"], Some("null"), Some(&freeze_filter)) {
        Ok(stderr) => {
            let freezes = parse_freezedetect(&stderr, duration);
            for (start, end) in &freezes {
                // 黑场本身也会被 freezedetect 命中：只报黑帧，避免同一条问题出现两次。
                if black_ranges.iter().any(|(black_start, black_end)| {
                    overlaps((*start, *end), (*black_start, *black_end))
                }) {
                    continue;
                }
                let secs = end - start;
                findings.push(finding(
                    "visual",
                    if secs >= 2.0 { "blocker" } else { "warn" },
                    "FROZEN_FRAMES",
                    &format!("检测到 {:.2}s 画面冻住。", secs),
                    Some(*start),
                    Some(*end),
                    "剪掉冻住段，或回到生成环节重出这一镜。".to_owned(),
                ));
            }

            check_cancel(cancel)?;
            match run_ffmpeg_args(&framemd5_args(path)) {
                Ok((stdout, _)) => {
                    let hashes = parse_framemd5(&stdout);
                    for (start_idx, end_idx) in
                        find_duplicate_runs(&hashes, options.duplicate_min_extra)
                    {
                        let start = start_idx as f64 / fps.max(1.0);
                        let end = (end_idx + 1) as f64 / fps.max(1.0);
                        if freezes
                            .iter()
                            .any(|(fs, fe)| overlaps((start, end), (*fs, *fe)))
                        {
                            continue;
                        }
                        findings.push(finding(
                            "visual",
                            "info",
                            "DUPLICATE_FRAMES",
                            &format!(
                                "连续 {} 帧完全相同（可能是定格或生成卡帧）。",
                                end_idx - start_idx + 1
                            ),
                            Some(start),
                            Some(end),
                            "如果这是有意的定格可以忽略；否则重出这一镜。".to_owned(),
                        ));
                    }
                }
                Err(err) => findings.push(check_failed("framemd5", &err)),
            }
        }
        Err(err) => findings.push(check_failed("freezedetect", &err)),
    }
    Ok(())
}

#[inline(never)]
fn scan_audio_loudness_findings(
    path: &Path,
    options: &CheckupOptions,
    cancel: &AtomicBool,
    findings: &mut Vec<CheckupFinding>,
) -> Result<(), String> {
    check_cancel(cancel)?;
    match run_ffmpeg_filter(path, &["-vn"], Some("null"), Some("ebur128=peak=true")) {
        Ok(stderr) => {
            if let Some(reading) = parse_ebur128(&stderr) {
                if let Some(lufs) = reading.integrated_lufs {
                    let diff = lufs - options.loudness_target;
                    if diff.abs() > 2.0 {
                        let (severity, code, text) = if diff < 0.0 {
                            (
                                "warn",
                                "LOUDNESS_LOW",
                                format!(
                                    "整体响度偏低（{:.1} LUFS，目标 {:.1}）。",
                                    lufs, options.loudness_target
                                ),
                            )
                        } else {
                            (
                                "warn",
                                "LOUDNESS_HIGH",
                                format!(
                                    "整体响度偏高（{:.1} LUFS，目标 {:.1}）。",
                                    lufs, options.loudness_target
                                ),
                            )
                        };
                        findings.push(finding(
                            "audio",
                            severity,
                            code,
                            &text,
                            None,
                            None,
                            "应用「响度归一」免费修复。".to_owned(),
                        ));
                    }
                }
                if let Some(peak) = reading.true_peak_dbtp {
                    if peak > options.true_peak + 0.1 {
                        findings.push(finding(
                            "audio",
                            "warn",
                            "TRUE_PEAK_HIGH",
                            &format!(
                                "真峰值 {:.1} dBTP，超过 {:.1} dBTP 上限，可能削波。",
                                peak, options.true_peak
                            ),
                            None,
                            None,
                            "应用「响度归一」免费修复，或回生成环节降低音量。".to_owned(),
                        ));
                    }
                }
            }
        }
        Err(err) => findings.push(check_failed("loudness", &err)),
    }
    Ok(())
}

#[inline(never)]
fn build_checkup_report(
    target: CheckupTarget,
    has_audio: bool,
    fps: f64,
    mut findings: Vec<CheckupFinding>,
    media_warnings: Vec<MediaWarning>,
) -> CheckupReport {
    // 给有时间区间的 finding 补帧号，UI 和下游都能直接用。
    for item in &mut findings {
        if let Some(start) = item.start_sec {
            item.start_frame = Some((start * fps.max(1.0)).round() as u64);
        }
        if let Some(end) = item.end_sec {
            item.end_frame = Some((end * fps.max(1.0)).round() as u64);
        }
    }

    let blocker = findings.iter().filter(|f| f.severity == "blocker").count() as f64;
    let warn = findings.iter().filter(|f| f.severity == "warn").count() as f64;
    let info = findings.iter().filter(|f| f.severity == "info").count() as f64;
    let score = (100.0 - blocker * 25.0 - warn * 8.0 - info * 1.0).clamp(0.0, 100.0);
    let verdict = if blocker > 0.0 {
        "REPAIR_REQUIRED"
    } else if warn > 0.0 {
        "PASS_WITH_WARNINGS"
    } else {
        "PASS"
    };

    let mut repair_options = Vec::new();
    if has_audio && findings.iter().any(|f| f.category == "audio") {
        repair_options.push(CheckupRepairOption {
            id: "loudnorm".to_owned(),
            level: "L2".to_owned(),
            label: "响度归一到 -14 LUFS".to_owned(),
            free: true,
            changes_duration: false,
            description: "只重编码音频，视频流尽量直接复制；输出后重新测 LUFS/True Peak。"
                .to_owned(),
        });
    }
    let removable: Vec<(f64, f64)> = findings
        .iter()
        .filter(|f| f.code == "BLACK_FRAMES" || f.code == "FROZEN_FRAMES")
        .filter_map(|f| Some((f.start_sec?, f.end_sec?)))
        .collect();
    if !removable.is_empty() {
        let total: f64 = removable.iter().map(|(s, e)| (e - s).max(0.0)).sum();
        repair_options.push(CheckupRepairOption {
            id: "trim_black_freeze".to_owned(),
            level: "L0".to_owned(),
            label: "剪掉黑帧/冻帧区间".to_owned(),
            free: true,
            changes_duration: true,
            description: format!(
                "会剪掉 {:.1}s，成片时长变短；输出后重扫保留区间，确认不再命中黑/冻帧。",
                total
            ),
        });
    }

    CheckupReport {
        report_id: format!("chk-{}", short_id()),
        target,
        verdict: verdict.to_owned(),
        score: round2(score),
        findings,
        media_warnings,
        repair_options,
        verify: None,
        created_at: now_secs(),
        engine: ENGINE.to_owned(),
        guarantee: "技术层体检；修复会重新编码，保留段做重扫/时长/可播放校验，不承诺逐帧字节一致。"
            .to_owned(),
    }
}

fn scan_file(
    path: &Path,
    story_id: Option<&str>,
    shot_id: Option<&str>,
    take_id: Option<&str>,
    options: &CheckupOptions,
    cancel: &AtomicBool,
) -> Result<CheckupReport, String> {
    if !path.is_file() {
        return Err(format!("找不到视频文件：{}", path.display()));
    }
    check_cancel(cancel)?;

    let mut findings = Vec::new();
    let mut media_warnings = Vec::new();
    let probe = probe_media(path);
    let (duration, fps, width, height, has_video, has_audio) = match probe {
        Ok(probe) => {
            media_warnings = probe.warnings.clone();
            (
                probe.duration_sec,
                probe.fps.or(probe.avg_fps).unwrap_or(24.0),
                probe.width.unwrap_or(0),
                probe.height.unwrap_or(0),
                probe.has_video,
                probe.has_audio,
            )
        }
        Err(err) => {
            let basic = probe_basic(path)?;
            findings.push(finding(
                "media",
                "warn",
                "PROBE_DEGRADED",
                "ffprobe 不可用，已降级为 ffmpeg 基础探测；部分媒体告警不可用。",
                None,
                None,
                format!("安装完整 FFmpeg 套件（含 ffprobe）后重新体检。原始错误：{err}"),
            ));
            (
                basic.duration,
                basic.fps,
                basic.width,
                basic.height,
                basic.has_video,
                basic.has_audio,
            )
        }
    };
    if duration <= 0.0 {
        return Err("视频时长探测为 0，无法体检。".to_owned());
    }
    let target = CheckupTarget {
        story_id: story_id.map(str::to_owned),
        shot_id: shot_id.map(str::to_owned),
        take_id: take_id.map(str::to_owned),
        path: path.display().to_string(),
        duration_sec: round2(duration),
        fps: round2(fps),
        width,
        height,
        has_video,
        has_audio,
    };

    for warning in &media_warnings {
        let severity = match warning.severity.as_str() {
            "error" => "blocker",
            "warn" => "warn",
            _ => "info",
        };
        findings.push(finding(
            "media",
            severity,
            &warning.code,
            &warning.message,
            None,
            None,
            warning.remediation.clone(),
        ));
    }

    if !has_video {
        findings.push(finding(
            "media",
            "blocker",
            "NO_VIDEO_STREAM",
            "文件没有视频轨，不能做成片体检。",
            None,
            None,
            "换一个含视频轨的 MP4/WebM 再试。".to_owned(),
        ));
    } else {
        scan_video_stream_findings(path, duration, fps, options, cancel, &mut findings)?;
    }

    if has_audio {
        scan_audio_loudness_findings(path, options, cancel, &mut findings)?;
    }

    Ok(build_checkup_report(
        target,
        has_audio,
        fps,
        findings,
        media_warnings,
    ))
}

struct BasicProbe {
    duration: f64,
    fps: f64,
    width: u32,
    height: u32,
    has_video: bool,
    has_audio: bool,
}

fn probe_basic(path: &Path) -> Result<BasicProbe, String> {
    let ffmpeg = crate::video_tools::ffmpeg_path()?;
    let output = Command::new(ffmpeg)
        .args(["-hide_banner", "-nostdin", "-i"])
        .arg(path)
        .output()
        .map_err(|e| format!("运行 ffmpeg 探测失败：{e}"))?;
    let stderr = String::from_utf8_lossy(&output.stderr);
    let duration = parse_duration(&stderr).ok_or("ffmpeg 没有给出可解析的视频时长")?;
    let fps = parse_fps(&stderr).unwrap_or(24.0);
    let (width, height) = parse_dimensions(&stderr).unwrap_or((0, 0));
    Ok(BasicProbe {
        duration,
        fps,
        width,
        height,
        has_video: stderr.contains("Video:"),
        has_audio: stderr.contains("Audio:"),
    })
}

// ── 修复 ────────────────────────────────────────────────────────────────

fn run_loudnorm(input: &Path, output: &Path) -> Result<(), String> {
    let target = DEFAULT_LOUDNESS;
    let filter = format!("loudnorm=I={target}:TP={DEFAULT_TRUE_PEAK}:LRA=11");
    let base: Vec<String> = vec![
        "-y".into(),
        "-hide_banner".into(),
        "-nostdin".into(),
        "-loglevel".into(),
        "error".into(),
        "-i".into(),
        input.display().to_string(),
        "-c:v".into(),
        "copy".into(),
        "-af".into(),
        filter.clone(),
        "-c:a".into(),
        "aac".into(),
        "-b:a".into(),
        "192k".into(),
        output.display().to_string(),
    ];
    if run_ffmpeg_args(&base).is_ok() {
        return Ok(());
    }
    // 容器/编码不支持直接复制视频流时，退回重编码。
    let retry: Vec<String> = vec![
        "-y".into(),
        "-hide_banner".into(),
        "-nostdin".into(),
        "-loglevel".into(),
        "error".into(),
        "-i".into(),
        input.display().to_string(),
        "-c:v".into(),
        "libx264".into(),
        "-preset".into(),
        "veryfast".into(),
        "-crf".into(),
        "20".into(),
        "-af".into(),
        filter,
        "-c:a".into(),
        "aac".into(),
        "-b:a".into(),
        "192k".into(),
        output.display().to_string(),
    ];
    run_ffmpeg_args(&retry).map(|_| ())
}

fn run_trim(
    input: &Path,
    output: &Path,
    report: &CheckupReport,
    removed: &[(f64, f64)],
) -> Result<(), String> {
    let keep = keep_ranges(report.target.duration_sec, removed);
    if keep.is_empty() {
        return Err("剪掉这些区间后没有剩余画面，拒绝生成空视频。".to_owned());
    }
    // trim/atrim + concat 比 select/aselect 稳：后者在这台机器的 FFmpeg 上对音频不生效。
    let mut parts: Vec<String> = Vec::new();
    for (index, (start, end)) in keep.iter().enumerate() {
        parts.push(format!(
            "[0:v]trim=start={start:.3}:end={end:.3},setpts=PTS-STARTPTS[v{index}]"
        ));
        if report.target.has_audio {
            parts.push(format!(
                "[0:a]atrim=start={start:.3}:end={end:.3},asetpts=PTS-STARTPTS[a{index}]"
            ));
        }
    }
    let concat_inputs: String = (0..keep.len())
        .map(|index| {
            if report.target.has_audio {
                format!("[v{index}][a{index}]")
            } else {
                format!("[v{index}]")
            }
        })
        .collect();
    let concat = if report.target.has_audio {
        format!("{concat_inputs}concat=n={}:v=1:a=1[v][a]", keep.len())
    } else {
        format!("{concat_inputs}concat=n={}:v=1:a=0[v]", keep.len())
    };
    parts.push(concat);
    let filter = parts.join(";");
    let mut args: Vec<String> = vec![
        "-y".into(),
        "-hide_banner".into(),
        "-nostdin".into(),
        "-loglevel".into(),
        "error".into(),
        "-i".into(),
        input.display().to_string(),
    ];
    args.extend([
        "-filter_complex".into(),
        filter,
        "-map".into(),
        "[v]".into(),
    ]);
    if report.target.has_audio {
        args.extend(["-map".into(), "[a]".into()]);
    }
    args.extend([
        "-c:v".into(),
        "libx264".into(),
        "-preset".into(),
        "veryfast".into(),
        "-crf".into(),
        "20".into(),
    ]);
    if report.target.has_audio {
        args.extend(["-c:a".into(), "aac".into(), "-b:a".into(), "192k".into()]);
    }
    args.push(output.display().to_string());
    run_ffmpeg_args(&args).map(|_| ())
}

fn verify_loudness(output: &Path) -> Result<CheckupVerify, String> {
    let probe = probe_media(output)?;
    let mut checks = Vec::new();
    let mut warnings = Vec::new();
    checks.push(format!("输出可解码：{:.2}s", probe.duration_sec));
    let reading = measure_loudness(output)?;
    let lufs = reading.integrated_lufs;
    let peak = reading.true_peak_dbtp;
    let target = DEFAULT_LOUDNESS;
    let lufs_ok = lufs.map(|v| (v - target).abs() <= 1.0).unwrap_or(false);
    let peak_ok = peak.map(|v| v <= DEFAULT_TRUE_PEAK + 0.5).unwrap_or(false);
    checks.push(format!(
        "integrated loudness：{}",
        lufs.map(|v| format!("{v:.1} LUFS（目标 {target:.1} ±1）"))
            .unwrap_or_else(|| "未测出".to_owned())
    ));
    checks.push(format!(
        "true peak：{}",
        peak.map(|v| format!("{v:.1} dBTP（上限 {DEFAULT_TRUE_PEAK:.1}）"))
            .unwrap_or_else(|| "未测出".to_owned())
    ));
    if !lufs_ok {
        warnings.push("响度没有落到目标 ±1 LU 内，可能受源素材动态范围影响。".to_owned());
    }
    if !peak_ok {
        warnings.push("真峰值仍高于上限，建议回生成环节降音量。".to_owned());
    }
    let passed = lufs_ok && peak_ok;
    Ok(CheckupVerify {
        passed,
        checks,
        warnings,
        output_duration_sec: Some(round2(probe.duration_sec)),
        output_lufs: lufs,
        output_true_peak: peak,
    })
}

fn verify_trim(
    output: &Path,
    report: &CheckupReport,
    removed: &[(f64, f64)],
) -> Result<CheckupVerify, String> {
    let probe = probe_media(output)?;
    let expected = (report.target.duration_sec
        - removed.iter().map(|(s, e)| (e - s).max(0.0)).sum::<f64>())
    .max(0.0);
    let mut checks = Vec::new();
    let mut warnings = Vec::new();
    checks.push(format!("输出可解码：{:.2}s", probe.duration_sec));
    let duration_ok = (probe.duration_sec - expected).abs() <= 0.25;
    checks.push(format!(
        "时长：{:.2}s（预期 {:.2}s ±0.25）",
        probe.duration_sec, expected
    ));
    if !duration_ok {
        warnings.push("输出时长与预期偏差超过 0.25s。".to_owned());
    }

    let rescan = scan_file(
        output,
        None,
        None,
        None,
        &CheckupOptions::default(),
        &AtomicBool::new(false),
    )?;
    let residual_black = rescan
        .findings
        .iter()
        .filter(|f| f.code == "BLACK_FRAMES")
        .count();
    let residual_freeze = rescan
        .findings
        .iter()
        .filter(|f| f.code == "FROZEN_FRAMES")
        .count();
    let residual_decode = rescan
        .findings
        .iter()
        .filter(|f| f.code == "DECODE_ERROR")
        .count();
    checks.push(format!(
        "重扫：黑帧 {residual_black} 段、冻帧 {residual_freeze} 段、解码错误 {residual_decode} 条"
    ));
    if residual_black > 0 || residual_freeze > 0 || residual_decode > 0 {
        warnings.push("输出里仍有残留问题，需要人工看片或回生成环节。".to_owned());
    }
    let passed = duration_ok && residual_black == 0 && residual_freeze == 0 && residual_decode == 0;
    Ok(CheckupVerify {
        passed,
        checks,
        warnings,
        output_duration_sec: Some(round2(probe.duration_sec)),
        output_lufs: None,
        output_true_peak: None,
    })
}

fn removal_ranges(report: &CheckupReport) -> Vec<(f64, f64)> {
    let mut ranges: Vec<(f64, f64)> = report
        .findings
        .iter()
        .filter(|f| f.code == "BLACK_FRAMES" || f.code == "FROZEN_FRAMES")
        .filter_map(|f| Some((f.start_sec?, f.end_sec?)))
        .collect();
    ranges.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
    merge_ranges(&ranges)
}

fn merge_ranges(ranges: &[(f64, f64)]) -> Vec<(f64, f64)> {
    let mut out: Vec<(f64, f64)> = Vec::new();
    for (start, end) in ranges {
        if end <= start {
            continue;
        }
        if let Some(last) = out.last_mut() {
            if *start <= last.1 + 0.02 {
                last.1 = last.1.max(*end);
                continue;
            }
        }
        out.push((*start, *end));
    }
    out
}

fn keep_ranges(duration: f64, removed: &[(f64, f64)]) -> Vec<(f64, f64)> {
    let mut out = Vec::new();
    let mut cursor = 0.0;
    for (start, end) in merge_ranges(removed) {
        let start = start.clamp(0.0, duration);
        let end = end.clamp(0.0, duration);
        if start > cursor + 0.02 {
            out.push((cursor, start));
        }
        cursor = cursor.max(end);
    }
    if cursor < duration - 0.02 {
        out.push((cursor, duration));
    }
    out
}

// ── FFmpeg ──────────────────────────────────────────────────────────────

fn run_decode_check(path: &Path) -> Result<String, String> {
    let ffmpeg = crate::video_tools::ffmpeg_path()?;
    let output = Command::new(ffmpeg)
        .args(["-hide_banner", "-nostdin", "-v", "error", "-i"])
        .arg(path)
        .args(["-f", "null", "-"])
        .output()
        .map_err(|e| format!("启动 ffmpeg 解码检查失败：{e}"))?;
    let stderr = String::from_utf8_lossy(&output.stderr).to_string();
    if !output.status.success() && stderr.trim().is_empty() {
        return Err(format!(
            "ffmpeg 解码检查退出码 {:?}，但没有给出错误文本",
            output.status.code()
        ));
    }
    Ok(stderr)
}

fn run_ffmpeg_filter(
    path: &Path,
    extra_in: &[&str],
    output_kind: Option<&str>,
    filter: Option<&str>,
) -> Result<String, String> {
    let mut args: Vec<String> = vec![
        "-hide_banner".into(),
        "-nostdin".into(),
        "-nostats".into(),
        "-loglevel".into(),
        "info".into(),
        "-i".into(),
        path.display().to_string(),
    ];
    for item in extra_in {
        args.push((*item).to_owned());
    }
    if let Some(filter) = filter {
        if filter.starts_with("ebur128") {
            args.push("-af".into());
        } else {
            args.push("-vf".into());
        }
        args.push(filter.to_owned());
    }
    if let Some(kind) = output_kind {
        args.extend(["-f".into(), kind.to_owned(), "-".into()]);
    }
    let (_, stderr) = run_ffmpeg_args(&args)?;
    Ok(stderr)
}

fn framemd5_args(path: &Path) -> Vec<String> {
    vec![
        "-hide_banner".into(),
        "-nostdin".into(),
        "-loglevel".into(),
        "error".into(),
        "-i".into(),
        path.display().to_string(),
        "-an".into(),
        "-f".into(),
        "framemd5".into(),
        "-".into(),
    ]
}

fn run_ffmpeg_args(args: &[String]) -> Result<(String, String), String> {
    let ffmpeg = crate::video_tools::ffmpeg_path()?;
    let started = Instant::now();
    let output = Command::new(ffmpeg)
        .args(args)
        .output()
        .map_err(|e| format!("启动 ffmpeg 失败：{e}"))?;
    let _ = started;
    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).to_string();
    if !output.status.success() {
        return Err(format!(
            "ffmpeg 退出码 {:?}：{}",
            output.status.code(),
            stderr.lines().last().unwrap_or("未知错误").trim()
        ));
    }
    Ok((stdout, stderr))
}

fn measure_loudness(path: &Path) -> Result<LoudnessReading, String> {
    let stderr = run_ffmpeg_filter(path, &["-vn"], Some("null"), Some("ebur128=peak=true"))?;
    parse_ebur128(&stderr).ok_or("ffmpeg 没有输出可解析的响度信息".to_owned())
}

// ── 解析 ────────────────────────────────────────────────────────────────

fn parse_blackdetect(stderr: &str) -> Vec<(f64, f64)> {
    let mut out = Vec::new();
    for line in stderr.lines() {
        let start = parse_after(line, "black_start:");
        let end = parse_after(line, "black_end:");
        if let (Some(start), Some(end)) = (start, end) {
            if end > start {
                out.push((start, end));
            }
        }
    }
    out
}

fn parse_freezedetect(stderr: &str, duration: f64) -> Vec<(f64, f64)> {
    let mut out = Vec::new();
    let mut open: Option<f64> = None;
    for line in stderr.lines() {
        if let Some(start) = parse_after(line, "freeze_start:") {
            open = Some(start);
        }
        if let Some(end) = parse_after(line, "freeze_end:") {
            if let Some(start) = open.take() {
                if end > start {
                    out.push((start, end));
                }
            }
        }
    }
    if let Some(start) = open {
        if duration > start + 0.01 {
            out.push((start, duration));
        }
    }
    out
}

fn parse_framemd5(stdout: &str) -> Vec<String> {
    let mut out = Vec::new();
    for line in stdout.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if let Some(hash) = line.rsplit(',').next() {
            let hash = hash.trim();
            if hash.len() >= 16 && hash.chars().all(|c| c.is_ascii_hexdigit()) {
                out.push(hash.to_owned());
            }
        }
    }
    out
}

fn find_duplicate_runs(hashes: &[String], min_extra: usize) -> Vec<(usize, usize)> {
    let mut out = Vec::new();
    if hashes.is_empty() {
        return out;
    }
    let mut start = 0usize;
    for i in 1..=hashes.len() {
        let changed = i == hashes.len() || hashes[i] != hashes[start];
        if changed {
            let len = i - start;
            if len > min_extra {
                out.push((start, i - 1));
            }
            start = i;
        }
    }
    out
}

#[derive(Clone, Copy, Debug, Default)]
struct LoudnessReading {
    integrated_lufs: Option<f64>,
    true_peak_dbtp: Option<f64>,
    lra: Option<f64>,
}

fn parse_ebur128(stderr: &str) -> Option<LoudnessReading> {
    let mut reading = LoudnessReading::default();
    for line in stderr.lines() {
        if line.contains("I:") && line.contains("LUFS") {
            reading.integrated_lufs = first_number(line);
        }
        if line.contains("Peak:") && line.contains("dB") {
            reading.true_peak_dbtp = first_number(line);
        }
        if line.contains("LRA:") && line.contains("LU") {
            reading.lra = first_number(line);
        }
    }
    if reading.integrated_lufs.is_none() && reading.true_peak_dbtp.is_none() {
        return None;
    }
    Some(reading)
}

fn parse_duration(stderr: &str) -> Option<f64> {
    let idx = stderr.find("Duration: ")?;
    let rest = &stderr[idx + 10..];
    let token = rest.split(',').next()?.trim();
    let mut parts = token.split(':');
    let h: f64 = parts.next()?.parse().ok()?;
    let m: f64 = parts.next()?.parse().ok()?;
    let s: f64 = parts.next()?.parse().ok()?;
    Some(h * 3600.0 + m * 60.0 + s)
}

fn parse_fps(stderr: &str) -> Option<f64> {
    for line in stderr.lines() {
        if !line.contains("Video:") || !line.contains("fps") {
            continue;
        }
        let idx = line.find(" fps")?;
        let before = &line[..idx];
        let token: String = before
            .chars()
            .rev()
            .take_while(|c| c.is_ascii_digit() || *c == '.')
            .collect::<String>()
            .chars()
            .rev()
            .collect();
        if let Ok(v) = token.parse::<f64>() {
            if v > 0.0 {
                return Some(v);
            }
        }
    }
    None
}

fn parse_dimensions(stderr: &str) -> Option<(u32, u32)> {
    for line in stderr.lines() {
        if !line.contains("Video:") {
            continue;
        }
        for token in line.split(|c: char| c == ',' || c == ' ' || c == '[' || c == ']') {
            let token = token.trim();
            if let Some((w, h)) = token.split_once('x') {
                if let (Ok(w), Ok(h)) = (w.parse::<u32>(), h.parse::<u32>()) {
                    if w > 0 && h > 0 {
                        return Some((w, h));
                    }
                }
            }
        }
    }
    None
}

fn parse_after(line: &str, key: &str) -> Option<f64> {
    let idx = line.find(key)?;
    let rest = line[idx + key.len()..].trim_start();
    let token: String = rest
        .chars()
        .take_while(|c| c.is_ascii_digit() || *c == '.' || *c == '-')
        .collect();
    token.parse().ok()
}

fn first_number(line: &str) -> Option<f64> {
    let mut token = String::new();
    for ch in line.chars() {
        if ch.is_ascii_digit() || ch == '.' || ch == '-' {
            token.push(ch);
        } else if !token.is_empty() {
            break;
        }
    }
    token.parse().ok()
}

// ── 存储 ────────────────────────────────────────────────────────────────

fn jobs() -> &'static Mutex<HashMap<String, Arc<AtomicBool>>> {
    static JOBS: OnceLock<Mutex<HashMap<String, Arc<AtomicBool>>>> = OnceLock::new();
    JOBS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn job_path(root: &Path, job_id: &str) -> PathBuf {
    root.join("video-checkup")
        .join("jobs")
        .join(format!("{}.json", safe_name(job_id)))
}

fn write_job(root: &Path, job: &CheckupJob) -> Result<(), String> {
    let path = job_path(root, &job.job_id);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建体检任务目录失败：{e}"))?;
    }
    let text = serde_json::to_string_pretty(job).map_err(|e| e.to_string())?;
    crate::write_text_atomic(&path, &text).map_err(|e| format!("写体检任务失败：{e}"))
}

fn read_job(root: &Path, job_id: &str) -> Result<CheckupJob, String> {
    let path = job_path(root, job_id);
    let text =
        std::fs::read_to_string(&path).map_err(|e| format!("找不到体检任务 {job_id}：{e}"))?;
    serde_json::from_str(&text).map_err(|e| format!("体检任务文件损坏：{e}"))
}

fn index_path(root: &Path) -> PathBuf {
    root.join("video-checkup").join("index.json")
}

fn load_index(root: &Path) -> CheckupIndex {
    let path = index_path(root);
    std::fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str::<CheckupIndex>(&text).ok())
        .unwrap_or_default()
}

fn save_report(root: &Path, report: &CheckupReport) -> Result<PathBuf, String> {
    let story = report
        .target
        .story_id
        .as_deref()
        .filter(|s| !s.is_empty())
        .unwrap_or("adhoc");
    let shot = report
        .target
        .shot_id
        .as_deref()
        .filter(|s| !s.is_empty())
        .unwrap_or("file");
    let dir = root
        .join("video-checkup")
        .join(safe_name(story))
        .join(safe_name(shot));
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建体检报告目录失败：{e}"))?;
    let path = dir.join(format!("{}.json", safe_name(&report.report_id)));
    let text = serde_json::to_string_pretty(report).map_err(|e| e.to_string())?;
    crate::write_text_atomic(&path, &text).map_err(|e| format!("写体检报告失败：{e}"))?;

    let index_file = index_path(root);
    let _lock = crate::store_lock::FileLock::acquire(&index_file)?;
    let mut index = load_index(root);
    index
        .entries
        .retain(|entry| entry.report_id != report.report_id);
    index.entries.insert(
        0,
        CheckupIndexEntry {
            report_id: report.report_id.clone(),
            story_id: report.target.story_id.clone(),
            shot_id: report.target.shot_id.clone(),
            take_id: report.target.take_id.clone(),
            path: report.target.path.clone(),
            verdict: report.verdict.clone(),
            score: report.score,
            created_at: report.created_at,
            report_path: path
                .strip_prefix(root)
                .map(|p| p.display().to_string())
                .unwrap_or_else(|_| path.display().to_string()),
        },
    );
    index.entries.truncate(MAX_REPORTS * 5);
    let text = serde_json::to_string_pretty(&index).map_err(|e| e.to_string())?;
    crate::write_text_atomic(&index_file, &text).map_err(|e| format!("写体检索引失败：{e}"))?;
    Ok(path)
}

fn load_report(root: &Path, report_id: &str) -> Result<(CheckupReport, PathBuf), String> {
    let index = load_index(root);
    let entry = index
        .entries
        .iter()
        .find(|entry| entry.report_id == report_id)
        .ok_or_else(|| format!("找不到体检报告 {report_id}"))?;
    let path = root.join(&entry.report_path);
    let text = std::fs::read_to_string(&path).map_err(|e| format!("读体检报告失败：{e}"))?;
    let report = serde_json::from_str::<CheckupReport>(&text)
        .map_err(|e| format!("体检报告文件损坏：{e}"))?;
    Ok((report, path))
}

// ── 小工具 ──────────────────────────────────────────────────────────────

fn finding(
    category: &str,
    severity: &str,
    code: &str,
    summary: &str,
    start: Option<f64>,
    end: Option<f64>,
    remediation: String,
) -> CheckupFinding {
    CheckupFinding {
        id: format!("f-{}", short_id()),
        category: category.to_owned(),
        severity: severity.to_owned(),
        code: code.to_owned(),
        summary: summary.to_owned(),
        start_sec: start.map(round2),
        end_sec: end.map(round2),
        start_frame: None,
        end_frame: None,
        remediation,
    }
}

fn check_failed(check: &str, err: &str) -> CheckupFinding {
    finding(
        "technical",
        "warn",
        &format!("CHECK_FAILED_{}", check.to_ascii_uppercase()),
        &format!("{check} 检查执行失败，结果不可当作通过。"),
        None,
        None,
        format!("检查执行失败：{err}"),
    )
}

fn check_cancel(cancel: &AtomicBool) -> Result<(), String> {
    if cancel.load(Ordering::SeqCst) {
        Err("已取消".to_owned())
    } else {
        Ok(())
    }
}

fn overlaps(a: (f64, f64), b: (f64, f64)) -> bool {
    a.0 < b.1 && b.0 < a.1
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

fn clip(text: &str, max: usize) -> String {
    let chars: Vec<char> = text.chars().collect();
    if chars.len() <= max {
        text.to_owned()
    } else {
        format!("{}…", chars[..max].iter().collect::<String>())
    }
}

fn short_id() -> String {
    uuid::Uuid::new_v4().simple().to_string()[..12].to_owned()
}

fn safe_name(raw: &str) -> String {
    raw.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect()
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

// ── Tauri 命令 ──────────────────────────────────────────────────────────

#[tauri::command]
pub fn video_checkup_capabilities() -> Value {
    capabilities()
}

#[tauri::command]
pub fn video_checkup_start(
    state: tauri::State<'_, crate::AppState>,
    story_id: String,
    shot_id: Option<String>,
    scope: Option<String>,
) -> Result<Value, String> {
    start_scan_with_scope(
        state.data.root(),
        &story_id,
        shot_id.as_deref(),
        scope.as_deref(),
        &CheckupOptions::default(),
    )
}

#[tauri::command]
pub fn video_checkup_content_summary(
    state: tauri::State<'_, crate::AppState>,
    story_id: String,
) -> Result<Value, String> {
    content_summary(state.data.root(), &story_id)
}

#[tauri::command]
pub fn video_checkup_job(
    state: tauri::State<'_, crate::AppState>,
    job_id: String,
) -> Result<Value, String> {
    job_status(state.data.root(), &job_id)
}

#[tauri::command]
pub async fn video_checkup_scan_file(
    state: tauri::State<'_, crate::AppState>,
    path: String,
) -> Result<Value, String> {
    let root = state.data.root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || scan_file_to_report(&root, Path::new(&path)))
        .await
        .map_err(|e| format!("视频体检失败：{e}"))?
}

#[tauri::command]
pub fn video_checkup_cancel(job_id: String) -> bool {
    cancel_job(&job_id)
}

#[tauri::command]
pub async fn video_checkup_apply(
    state: tauri::State<'_, crate::AppState>,
    report_id: String,
    repair_id: String,
) -> Result<Value, String> {
    let root = state.data.root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || apply_repair(&root, &report_id, &repair_id))
        .await
        .map_err(|e| format!("执行体检修复失败：{e}"))?
}

#[tauri::command]
pub fn video_checkup_export_redraw(
    state: tauri::State<'_, crate::AppState>,
    report_id: String,
) -> Result<Value, String> {
    export_redraw_job(state.data.root(), &report_id)
}

#[tauri::command]
pub fn video_checkup_reports(
    state: tauri::State<'_, crate::AppState>,
    story_id: Option<String>,
    shot_id: Option<String>,
    limit: Option<usize>,
) -> Value {
    list_reports(
        state.data.root(),
        story_id.as_deref(),
        shot_id.as_deref(),
        limit.unwrap_or(20),
    )
}

// ── 测试 ────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_blackdetect_lines() {
        let stderr = "
[blackdetect @ 000001] black_start:1.2 black_end:2.0 black_duration:0.8
[blackdetect @ 000001] black_start:4.0 black_end:4.5 black_duration:0.5
";
        let ranges = parse_blackdetect(stderr);
        assert_eq!(ranges.len(), 2);
        assert!((ranges[0].0 - 1.2).abs() < 1e-6);
        assert!((ranges[0].1 - 2.0).abs() < 1e-6);
    }

    #[test]
    fn parses_freezedetect_with_open_interval() {
        let stderr = "
[freezedetect @ 000001] lavfi.freezedetect.freeze_start: 1.0
[freezedetect @ 000001] lavfi.freezedetect.freeze_end: 1.8
[freezedetect @ 000001] lavfi.freezedetect.freeze_start: 3.0
";
        let ranges = parse_freezedetect(stderr, 5.0);
        assert_eq!(ranges.len(), 2);
        assert!((ranges[1].0 - 3.0).abs() < 1e-6);
        assert!((ranges[1].1 - 5.0).abs() < 1e-6);
    }

    #[test]
    fn finds_duplicate_runs_beyond_min_extra() {
        let hashes: Vec<String> = ["a", "b", "b", "b", "b", "c", "d", "d"]
            .iter()
            .map(|s| format!("{s:0>32}"))
            .collect();
        let runs = find_duplicate_runs(&hashes, 2);
        assert_eq!(runs, vec![(1, 4)]);
    }

    #[test]
    fn parses_ebur128_summary() {
        let stderr = "
    Integrated loudness:
      I:         -23.0 LUFS
      Threshold: -33.0 LUFS
    Loudness range:
      LRA:         7.0 LU
    True peak:
      Peak:       -3.0 dBFS
";
        let reading = parse_ebur128(stderr).expect("reading");
        assert_eq!(reading.integrated_lufs, Some(-23.0));
        assert_eq!(reading.true_peak_dbtp, Some(-3.0));
        assert_eq!(reading.lra, Some(7.0));
    }

    #[test]
    fn merges_overlapping_ranges_and_builds_keep_ranges() {
        let merged = merge_ranges(&[(1.0, 2.0), (1.9, 2.5), (4.0, 4.2)]);
        assert_eq!(merged, vec![(1.0, 2.5), (4.0, 4.2)]);
        let keep = keep_ranges(6.0, &merged);
        assert_eq!(keep, vec![(0.0, 1.0), (2.5, 4.0), (4.2, 6.0)]);
    }

    #[test]
    fn dimensions_and_duration_parse_from_ffmpeg_stderr() {
        let stderr = "  Duration: 00:00:03.20, start: 0.000000, bitrate: 120 kb/s\n  Stream #0:0: Video: h264, yuv420p, 320x240, 24 fps, 24 tbr";
        assert_eq!(parse_duration(stderr), Some(3.2));
        assert_eq!(parse_fps(stderr), Some(24.0));
        assert_eq!(parse_dimensions(stderr), Some((320, 240)));
    }

    #[test]
    fn targets_from_detail_picks_latest_take_and_filters_shot() {
        let dir = std::env::temp_dir().join(format!("yc-checkup-targets-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let old = dir.join("old.mp4");
        let new = dir.join("new.mp4");
        std::fs::write(&old, b"x").unwrap();
        std::fs::write(&new, b"x").unwrap();
        let detail = serde_json::json!({"shots": [
            {"shotId": "s1", "takes": [
                {"takeId": "t1", "videoPath": old.display().to_string(), "createdAt": 1},
                {"takeId": "t2", "videoPath": new.display().to_string(), "createdAt": 2}
            ]},
            {"shotId": "s2", "takes": [
                {"takeId": "t3", "videoPath": new.display().to_string(), "createdAt": 3}
            ]}
        ]});
        let all = targets_from_detail(&detail, None);
        assert_eq!(all.len(), 2);
        assert_eq!(
            all[0].take_id.as_deref(),
            Some("t2"),
            "应选 createdAt 最新的 take"
        );
        let only = targets_from_detail(&detail, Some("s2"));
        assert_eq!(only.len(), 1);
        assert_eq!(only[0].shot_id, "s2");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn episode_target_picks_latest_export_file() {
        let dir = std::env::temp_dir().join(format!("yc-checkup-episode-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let old = dir.join("ep1.mp4");
        let new = dir.join("ep2.mp4");
        std::fs::write(&old, b"x").unwrap();
        std::fs::write(&new, b"x").unwrap();
        let detail = serde_json::json!({"exports": [
            {"path": old.display().to_string(), "occurredAt": 10},
            {"path": new.display().to_string(), "occurredAt": 20}
        ]});
        let targets = episode_target_from_detail(&detail);
        assert_eq!(targets.len(), 1);
        assert!(targets[0].episode);
        assert_eq!(targets[0].path, new);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn content_summary_counts_existing_jev_findings() {
        let detail = serde_json::json!({"shots": [
            {"shotId": "s1", "episodeShotOrder": 1, "latestJevReport": {
                "verdict": "REPAIR_REQUIRED", "overallScore": 0.4,
                "findings": [
                    {"findingId": "f1", "severity": "blocker", "code": "X", "summary": "bad"},
                    {"findingId": "f2", "severity": "warn", "code": "Y", "summary": "meh"}
                ]
            }},
            {"shotId": "s2", "episodeShotOrder": 2, "latestJevReport": null}
        ]});
        let summary = content_summary_from_detail(&detail);
        assert_eq!(summary["shotsWithReports"], 1);
        assert_eq!(summary["blockers"], 1);
        assert_eq!(summary["warns"], 1);
        assert_eq!(summary["shots"].as_array().map(Vec::len), Some(2));
    }

    #[test]
    fn export_redraw_job_writes_offline_manifest_without_paid_calls() {
        let root = std::env::temp_dir().join(format!(
            "yz-checkup-redraw-{}",
            uuid::Uuid::new_v4().simple()
        ));
        let report_id = "chk-test-redraw-01";
        let report = CheckupReport {
            report_id: report_id.to_owned(),
            target: CheckupTarget {
                story_id: Some("story-1".to_owned()),
                shot_id: Some("shot-1".to_owned()),
                take_id: None,
                path: "C:/tmp/demo.mp4".to_owned(),
                duration_sec: 5.0,
                fps: 24.0,
                width: 1280,
                height: 720,
                has_video: true,
                has_audio: true,
            },
            verdict: "REPAIR_REQUIRED".to_owned(),
            score: 0.65,
            findings: vec![CheckupFinding {
                id: "f1".to_owned(),
                category: "visual".to_owned(),
                severity: "warn".to_owned(),
                code: "FREEZE_FRAME".to_owned(),
                summary: "1.20-2.00s 画面冻结".to_owned(),
                start_sec: Some(1.2),
                end_sec: Some(2.0),
                start_frame: None,
                end_frame: None,
                remediation: "剪除或局部重画".to_owned(),
            }],
            media_warnings: vec![],
            repair_options: vec![],
            verify: None,
            created_at: 1765065600,
            engine: ENGINE.to_owned(),
            guarantee: "technical-only".to_owned(),
        };
        save_report(&root, &report).unwrap();

        let res = export_redraw_job(&root, report_id).expect("导出重画任务包应成功");
        assert_eq!(res["segmentCount"].as_u64(), Some(1));
        let job_path = PathBuf::from(res["jobPath"].as_str().unwrap());
        assert!(job_path.is_file());
        let parsed: Value =
            serde_json::from_str(&std::fs::read_to_string(&job_path).unwrap()).unwrap();
        assert_eq!(parsed["format"], "yuncai-redraw-job/v1");
        assert_eq!(parsed["segments"].as_array().unwrap().len(), 1);
        let _ = std::fs::remove_dir_all(&root);
    }
}
