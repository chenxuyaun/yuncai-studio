//! 云章「多轨 NLE 智能视频剪辑引擎」（P0）。
//!
//! 能力边界：
//! - **多素材混剪与精准合成（`nle_render`）**：支持多段视频 + 图片混合入轨、片段级入出点裁剪、
//!   倍速（0.5x–2.0x）、独立跨镜转场（`xfade` + `acrossfade` / `concat`）、强制恒定帧率
//!   （`-vsync cfr`）与 48kHz 统一采样率防音画漂移、独立口播轨（A1）+ BGM 轨（A2）
//!   基于 `sidechaincompress` 的口播自动压低（Ducking），以及支持词级 `\k` 高亮的样式化 `.ass` 字幕烧录；
//! - **片段缩略条提取（`nle_extract_clip_thumbs`）**：按内容指纹缓存抽帧 JPEG 条带供时间线展示；
//! - **精准配音 + 字幕生成（`nle_narrate_tts`）**：优先用 `edge-tts --write-subtitles` 直出毫秒级原生 VTT，
//!   或调已配置语音服务 + STT 反向对齐；
//! - **多模态高光挑镜（`nle_vision_highlight_scan`）**：抽关键帧交给已配置视觉模型（VLM）打分与标注高光区间，
//!   未配 VLM 时透明降级为镜头切点/均匀采样分段。

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use yz_kernel::UserData;

use crate::autocut::{ffprobe_path, probe_media};
use crate::dsh_bridge::{ChatMessageInput, chat_complete_v2_blocking_with_images_and_tier};
use crate::video_tools::{self, ffmpeg_path};
use crate::voice::{
    VoiceWord, resolve_config, speak_blocking, speak_edge_tts_with_subtitles_blocking,
    transcribe_segments_blocking,
};

mod types;
pub use types::*;
mod scan;
pub use scan::*;
mod render;
pub use render::*;
mod music_library;
pub use music_library::*;
mod video_jobs;
pub use video_jobs::*;
mod anime_clips;
pub use anime_clips::*;

#[tauri::command]
pub async fn nle_allow_media_paths(
    app: tauri::AppHandle,
    paths: Vec<String>,
) -> Result<usize, String> {
    let mut allowed = 0usize;
    #[cfg(feature = "protocol-asset")]
    {
        use tauri::Manager;
        let scope = app.asset_protocol_scope();
        for raw in paths {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                continue;
            }
            let p = Path::new(trimmed);
            if p.is_file() && scope.allow_file(p).is_ok() {
                allowed += 1;
            }
        }
    }
    #[cfg(not(feature = "protocol-asset"))]
    let _ = (app, paths);
    Ok(allowed)
}

#[tauri::command]
pub async fn nle_extract_clip_thumbs(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppState>,
    source_path: String,
    count: Option<usize>,
) -> Result<NleClipThumbsResult, String> {
    let root = state.data_root().to_path_buf();
    let res = tauri::async_runtime::spawn_blocking(move || {
        extract_clip_thumbs(&root, &source_path, count)
    })
    .await
    .map_err(|e| format!("提取缩略图线程失败：{e}"))??;
    #[cfg(feature = "protocol-asset")]
    {
        use tauri::Manager;
        let scope = app.asset_protocol_scope();
        let _ = scope.allow_file(Path::new(&res.source_path));
        for t in &res.thumbs {
            let _ = scope.allow_file(Path::new(t));
        }
    }
    Ok(res)
}

#[tauri::command]
pub async fn nle_extract_audio_peaks(
    state: tauri::State<'_, crate::AppState>,
    source_path: String,
    samples: Option<usize>,
) -> Result<Vec<f32>, String> {
    let root = state.data_root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || extract_audio_peaks(&root, &source_path, samples))
        .await
        .map_err(|e| format!("提取波形线程失败：{e}"))?
}

#[tauri::command]
pub async fn nle_generate_bgm_preset(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppState>,
    preset: String,
    duration_sec: Option<f64>,
) -> Result<NleBgmPresetResult, String> {
    let root = state.data_root().to_path_buf();
    let res = tauri::async_runtime::spawn_blocking(move || {
        generate_bgm_preset(&root, &preset, duration_sec)
    })
    .await
    .map_err(|e| format!("生成配乐线程失败：{e}"))??;
    #[cfg(feature = "protocol-asset")]
    {
        use tauri::Manager;
        let _ = app
            .asset_protocol_scope()
            .allow_file(Path::new(&res.source_path));
    }
    Ok(res)
}

#[tauri::command]
pub async fn nle_narrate_tts(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppState>,
    text: String,
    voice: Option<String>,
) -> Result<NleNarrateResult, String> {
    let root = state.data_root().to_path_buf();
    let res =
        tauri::async_runtime::spawn_blocking(move || narrate_tts(&root, &text, voice.as_deref()))
            .await
            .map_err(|e| format!("配音生成线程失败：{e}"))??;
    #[cfg(feature = "protocol-asset")]
    {
        use tauri::Manager;
        let _ = app
            .asset_protocol_scope()
            .allow_file(Path::new(&res.audio_path));
    }
    Ok(res)
}

#[tauri::command]
pub async fn nle_vision_highlight_scan(
    state: tauri::State<'_, crate::AppState>,
    request: NleVisionScanRequest,
) -> Result<NleVisionScanResponse, String> {
    let root = state.data_root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || vision_highlight_scan(&root, &request))
        .await
        .map_err(|e| format!("视觉分析线程失败：{e}"))
}

#[tauri::command]
pub async fn nle_smart_cut_scan(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppState>,
    request: NleSmartCutScanRequest,
) -> Result<NleSmartCutScanResponse, String> {
    let root = state.data_root().to_path_buf();
    let res =
        tauri::async_runtime::spawn_blocking(move || smart_cut_scan_blocking(&root, &request))
            .await
            .map_err(|e| format!("智能切镜扫描线程失败：{e}"))??;
    #[cfg(feature = "protocol-asset")]
    {
        use tauri::Manager;
        let scope = app.asset_protocol_scope();
        for sh in &res.shots {
            if let Some(tp) = sh.thumb_path.as_deref() {
                let _ = scope.allow_file(Path::new(tp));
            }
        }
    }
    Ok(res)
}

#[tauri::command]
pub async fn nle_review_rendered_video(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppState>,
    request: NleReviewVideoRequest,
) -> Result<NleReviewVideoResponse, String> {
    let root = state.data_root().to_path_buf();
    let res = tauri::async_runtime::spawn_blocking(move || {
        review_rendered_video_blocking(&root, &request)
    })
    .await
    .map_err(|e| format!("成片视觉审片线程失败：{e}"))??;
    #[cfg(feature = "protocol-asset")]
    {
        use tauri::Manager;
        let scope = app.asset_protocol_scope();
        for fp in &res.inspected_frames {
            let _ = scope.allow_file(Path::new(fp));
        }
    }
    Ok(res)
}

#[tauri::command]
pub async fn nle_render(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppState>,
    request: NleRenderRequest,
    render_id: Option<String>,
) -> Result<NleRenderResult, String> {
    let data = state.user_data().clone();
    let res = tauri::async_runtime::spawn_blocking(move || {
        nle_render_video(&data, &request, render_id.as_deref())
    })
    .await
    .map_err(|e| format!("多轨合成线程失败：{e}"))??;
    #[cfg(feature = "protocol-asset")]
    {
        use tauri::Manager;
        let _ = app
            .asset_protocol_scope()
            .allow_file(Path::new(&res.output_path));
    }
    Ok(res)
}

#[tauri::command]
pub async fn nle_search_music_library(
    query: String,
    source: Option<String>,
    page: Option<u32>,
) -> Result<NleMusicSearchResponse, String> {
    tauri::async_runtime::spawn_blocking(move || {
        search_music_library_blocking(&query, source.as_deref(), page)
    })
    .await
    .map_err(|e| format!("在线音乐搜索线程失败：{e}"))?
}

#[tauri::command]
pub async fn nle_download_music_track(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppState>,
    url: String,
    title: Option<String>,
) -> Result<NleDownloadedMusicResult, String> {
    let root = state.data_root().to_path_buf();
    let res = tauri::async_runtime::spawn_blocking(move || {
        download_music_track_blocking(&root, &url, title.as_deref())
    })
    .await
    .map_err(|e| format!("在线音乐下载线程失败：{e}"))??;
    #[cfg(feature = "protocol-asset")]
    {
        use tauri::Manager;
        let _ = app
            .asset_protocol_scope()
            .allow_file(Path::new(&res.source_path));
    }
    Ok(res)
}

#[tauri::command]
pub async fn nle_list_video_jobs(
    state: tauri::State<'_, crate::AppState>,
) -> Result<Vec<NleVideoJobRecord>, String> {
    let root = state.data_root().to_path_buf();
    Ok(load_nle_video_jobs(&root))
}

#[tauri::command]
pub async fn nle_probe_video_service(
    state: tauri::State<'_, crate::AppState>,
) -> Result<NleVideoServiceStatus, String> {
    let root = state.data_root().to_path_buf();
    Ok(probe_video_service_blocking(&root))
}

#[tauri::command]
pub async fn nle_generate_i2v_clip(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppState>,
    request: NleGenerateI2vRequest,
) -> Result<NleGenerateI2vResult, String> {
    let root = state.data_root().to_path_buf();
    let res =
        tauri::async_runtime::spawn_blocking(move || generate_i2v_clip_blocking(&root, &request))
            .await
            .map_err(|e| format!("AI 视频生成线程失败：{e}"))??;
    #[cfg(feature = "protocol-asset")]
    {
        use tauri::Manager;
        let _ = app
            .asset_protocol_scope()
            .allow_file(Path::new(&res.video_path));
    }
    Ok(res)
}

#[tauri::command]
pub async fn nle_search_anime_clips(
    query: String,
    min_height: Option<u32>,
    page: Option<u32>,
) -> Result<NleAnimeClipSearchResponse, String> {
    tauri::async_runtime::spawn_blocking(move || {
        search_anime_clips_blocking(&query, min_height, page)
    })
    .await
    .map_err(|e| format!("动画原画检索线程失败：{e}"))?
}

#[cfg(test)]
mod tests;
