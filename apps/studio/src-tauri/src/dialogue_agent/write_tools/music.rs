//! 写工具 · 音乐：4 个工具的执行体。
//!
//! 由 `write_tools::execute_write_tool` 在通过 Bot 授权、参数 schema 与版本基线校验后分发进来；
//! 这里只做各工具自己的业务写入。每个函数 `#[inline(never)]`，防止 LLVM 把它们内联回一个巨型函数。

use super::*;

#[inline(never)]
pub(super) fn update_music_section(
    _app: Option<&crate::AppState>,
    root: &Path,
    ticket: &DialogueApprovalTicket,
) -> Result<WriteToolOutcome, String> {
    let get_str = |key: &str| -> Result<String, String> {
        ticket
            .args_payload
            .get(key)
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .map(str::to_owned)
            .ok_or_else(|| format!("段落参数缺少 {key}"))
    };
    let project_id = get_str("projectId")?;
    let work_key = get_str("workKey")?;
    let notes_hash = get_str("notesHash")?;
    let track_id = work_key.strip_prefix("music:").unwrap_or("").to_owned();
    if track_id.is_empty() {
        return Err("目标作品不是音乐曲目".to_owned());
    }
    let _ = verify_work_reopenable_impl(root, &project_id, &work_key)?;
    let mut track = music_list(root)
        .get("tracks")
        .and_then(|v| v.as_array())
        .and_then(|arr| {
            arr.iter()
                .filter_map(|t| serde_json::from_value::<MusicTrack>(t.clone()).ok())
                .find(|t| t.id == track_id)
        })
        .ok_or_else(|| format!("找不到音乐曲目 {track_id}"))?;
    if music_notes_hash(&track.notes, track.bpm) != notes_hash {
        return Err("版本冲突：曲目音符在确认前被修改，已拦截写入。请重新预览。".to_owned());
    }
    const NOTES_PER_BAR: usize = 4;
    let start_bar = ticket
        .args_payload
        .get("startBar")
        .and_then(|v| v.as_u64())
        .ok_or_else(|| "缺少 startBar".to_owned())? as usize;
    let bar_count = ticket
        .args_payload
        .get("barCount")
        .and_then(|v| v.as_u64())
        .ok_or_else(|| "缺少 barCount".to_owned())? as usize;
    if start_bar < 1 || bar_count < 1 {
        return Err("小节范围和数量必须从 1 开始".to_owned());
    }
    let start_idx = (start_bar - 1) * NOTES_PER_BAR;
    let end_idx = ((start_bar - 1 + bar_count) * NOTES_PER_BAR).min(track.notes.len());
    if start_idx >= end_idx {
        return Err(format!("第 {start_bar} 小节不存在或已超出曲目范围"));
    }
    let new_notes: Vec<u16> = ticket
        .args_payload
        .get("notes")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|n| n.as_u64())
                .map(|n| n as u16)
                .collect()
        })
        .unwrap_or_default();
    if new_notes.is_empty() || new_notes.len() > 64 {
        return Err("新段落音符数量需在 1..=64 之间".to_owned());
    }
    if new_notes.iter().any(|n| *n > 127) {
        return Err("音符值必须在 0..=127".to_owned());
    }
    let before_prefix = track.notes[..start_idx].to_vec();
    let before_suffix = track.notes[end_idx..].to_vec();
    let old_notes = track.notes[start_idx..end_idx].to_vec();
    track.notes.splice(start_idx..end_idx, new_notes.clone());
    if track.notes.len() > 512 {
        return Err("改完后音符总数超过 512，已拦截".to_owned());
    }
    music_save(root, track)?;
    let reread = music_list(root)
        .get("tracks")
        .and_then(|v| v.as_array())
        .and_then(|arr| {
            arr.iter()
                .filter_map(|t| serde_json::from_value::<MusicTrack>(t.clone()).ok())
                .find(|t| t.id == track_id)
        })
        .ok_or_else(|| "写入后无法从曲目存储重新读到曲目".to_owned())?;
    let expected_len = before_prefix.len() + new_notes.len() + before_suffix.len();
    if reread.notes.len() != expected_len
        || reread.notes[..before_prefix.len()] != before_prefix[..]
        || reread.notes[before_prefix.len() + new_notes.len()..] != before_suffix[..]
        || reread.notes[before_prefix.len()..before_prefix.len() + new_notes.len()]
            != new_notes[..]
    {
        return Err(
            "写入后重读的目标段/段外音符与确认内容不一致，已停止并保留现场".to_owned(),
        );
    }
    let (reopened, _) = verify_work_reopenable_impl(root, &project_id, &work_key)?;
    let beat_sec = (30.0 / reread.bpm.max(40) as f64).max(0.18);
    let total_sec = reread.notes.len() as f64 * beat_sec;
    Ok(WriteToolOutcome {
        artifact: DialogueArtifactRef {
            work_key: reopened.work_key,
            project_id: Some(project_id.clone()),
            medium: "music".to_owned(),
            id: reopened.id,
            title: format!("{} · 段落编辑", reopened.title),
            target_page: "music".to_owned(),
            version_token: music_notes_hash(&reread.notes, reread.bpm),
            file_path: None,
            saved: true,
            reopenable: true,
            adopted: false,
        },
        message: format!(
            "已更新曲目《{}》第 {}–{} 小节：音符 {:?} → {:?}；BPM {} 不变，段落外音符未改，演奏时长约 {:.1} 秒；可从音乐工作室重开继续编辑或导出 WAV。",
            reread.title,
            start_bar,
            start_bar - 1 + bar_count,
            old_notes,
            new_notes,
            reread.bpm,
            total_sec
        ),
        external_job_id: None,
        delivery_status: "artifact_verified".to_owned(),
    })
}

#[inline(never)]
pub(super) fn export_music_wav(
    _app: Option<&crate::AppState>,
    root: &Path,
    ticket: &DialogueApprovalTicket,
) -> Result<WriteToolOutcome, String> {
    let get_str = |key: &str| -> Result<String, String> {
        ticket
            .args_payload
            .get(key)
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .map(str::to_owned)
            .ok_or_else(|| format!("导出参数缺少 {key}"))
    };
    let project_id = get_str("projectId")?;
    let work_key = get_str("workKey")?;
    let track_id = work_key.strip_prefix("music:").unwrap_or("").to_owned();
    if track_id.is_empty() {
        return Err("目标作品不是音乐曲目".to_owned());
    }
    let mut track = music_list(root)
        .get("tracks")
        .and_then(|v| v.as_array())
        .and_then(|arr| {
            arr.iter()
                .filter_map(|t| serde_json::from_value::<MusicTrack>(t.clone()).ok())
                .find(|t| t.id == track_id)
        })
        .ok_or_else(|| format!("找不到音乐曲目 {track_id}"))?;
    if track.notes.is_empty() {
        return Err("曲目还没有音符，无法导出音频".to_owned());
    }
    let dir = root.join("music-exports");
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建音频目录失败：{e}"))?;
    let hash = short_content_hash(&[
        &track
            .notes
            .iter()
            .map(|n| n.to_string())
            .collect::<Vec<_>>()
            .join(","),
        &track.bpm.to_string(),
    ]);
    let out_path = dir.join(format!("music-{track_id}-{}.wav", &hash[..8]));
    write_music_wav(&out_path, &track.notes, track.bpm)?;
    let size = std::fs::metadata(&out_path).map(|m| m.len()).unwrap_or(0);
    if size <= 44 {
        return Err("导出的 WAV 没有有效音频数据".to_owned());
    }
    track.audio_path = Some(out_path.to_string_lossy().to_string());
    music_save(root, track)?;
    let reread = music_list(root)
        .get("tracks")
        .and_then(|v| v.as_array())
        .and_then(|arr| {
            arr.iter()
                .filter_map(|t| serde_json::from_value::<MusicTrack>(t.clone()).ok())
                .find(|t| t.id == track_id)
        });
    let linked = reread.as_ref().and_then(|t| t.audio_path.as_deref())
        == Some(out_path.to_string_lossy().as_ref());
    let (reopened, _) = verify_work_reopenable_impl(root, &project_id, &work_key)?;
    return Ok(WriteToolOutcome {
        artifact: DialogueArtifactRef {
            work_key: reopened.work_key,
            project_id: Some(project_id.clone()),
            medium: "music".to_owned(),
            id: reopened.id,
            title: format!("{} · 音频", reopened.title),
            target_page: "music".to_owned(),
            version_token: short_content_hash(&[out_path.to_string_lossy().as_ref()]),
            file_path: Some(out_path.to_string_lossy().to_string()),
            saved: true,
            reopenable: true,
            adopted: false,
        },
        message: if linked {
            format!(
                "已导出曲目音频：{}（{} 字节），并记回曲目。",
                out_path.display(),
                size
            )
        } else {
            format!(
                "已导出曲目音频 {}，但记回曲目失败；可重试导出补齐关联。",
                out_path.display()
            )
        },
        external_job_id: None,
        delivery_status: "artifact_verified".to_owned(),
    });
}

#[inline(never)]
pub(super) fn update_music_notes(
    _app: Option<&crate::AppState>,
    root: &Path,
    ticket: &DialogueApprovalTicket,
) -> Result<WriteToolOutcome, String> {
    let get_str = |key: &str| -> Result<String, String> {
        ticket
            .args_payload
            .get(key)
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .map(str::to_owned)
            .ok_or_else(|| format!("曲目参数缺少 {key}"))
    };
    let project_id = get_str("projectId")?;
    let work_key = get_str("workKey")?;
    let track_id = work_key.strip_prefix("music:").unwrap_or("").to_owned();
    if track_id.is_empty() {
        return Err("目标作品不是音乐曲目".to_owned());
    }
    let mut track = music_list(root)
        .get("tracks")
        .and_then(|v| v.as_array())
        .and_then(|arr| {
            arr.iter()
                .filter_map(|t| serde_json::from_value::<MusicTrack>(t.clone()).ok())
                .find(|t| t.id == track_id)
        })
        .ok_or_else(|| format!("找不到音乐曲目 {track_id}"))?;
    let notes: Vec<u16> = ticket
        .args_payload
        .get("notes")
        .and_then(|v| v.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|x| x.as_u64())
                .map(|x| x.min(127) as u16)
                .collect()
        })
        .unwrap_or_default();
    if notes.is_empty() || notes.len() > 512 {
        return Err("音符数量需在 1..=512 之间".to_owned());
    }
    if notes.iter().any(|n| *n > 127) {
        return Err("音符值必须在 0..=127".to_owned());
    }
    let bpm = ticket
        .args_payload
        .get("bpm")
        .and_then(|v| v.as_u64())
        .map(|v| v as u32)
        .unwrap_or(track.bpm);
    if !(40..=240).contains(&bpm) {
        return Err("BPM 需在 40..=240 之间".to_owned());
    }
    let duration = ticket
        .args_payload
        .get("durationSec")
        .and_then(|v| v.as_u64())
        .map(|v| v as u32)
        .unwrap_or(track.duration_sec);
    if !(5..=600).contains(&duration) {
        return Err("时长需在 5..=600 秒之间".to_owned());
    }
    track.notes = notes.clone();
    track.bpm = bpm;
    track.duration_sec = duration;
    music_save(root, track)?;
    let reread = music_list(root)
        .get("tracks")
        .and_then(|v| v.as_array())
        .and_then(|arr| {
            arr.iter()
                .filter_map(|t| serde_json::from_value::<MusicTrack>(t.clone()).ok())
                .find(|t| t.id == track_id)
        })
        .ok_or_else(|| "写入后无法从曲目存储重新读到曲目".to_owned())?;
    if reread.notes != notes || reread.bpm != bpm {
        return Err("写入后重读的音符/速度与确认内容不一致，已停止并保留现场".to_owned());
    }
    let (reopened, _) = verify_work_reopenable_impl(root, &project_id, &work_key)?;
    return Ok(WriteToolOutcome {
        artifact: DialogueArtifactRef {
            work_key: reopened.work_key,
            project_id: Some(project_id.clone()),
            medium: "music".to_owned(),
            id: reopened.id,
            title: format!("曲目《{}》", reread.title),
            target_page: "music".to_owned(),
            version_token: reopened.version_token,
            file_path: None,
            saved: true,
            reopenable: true,
            adopted: false,
        },
        message: format!(
            "已更新曲目《{}》：{} 个音符，BPM {}，时长 {} 秒；可从音乐工作室继续编辑。",
            reread.title,
            notes.len(),
            bpm,
            duration
        ),
        external_job_id: None,
        delivery_status: "artifact_verified".to_owned(),
    });
}

#[inline(never)]
pub(super) fn create_music_track_draft(
    _app: Option<&crate::AppState>,
    root: &Path,
    ticket: &DialogueApprovalTicket,
) -> Result<WriteToolOutcome, String> {
    let track_id = ticket
        .work_key
        .strip_prefix("music:")
        .unwrap_or(&ticket.work_key);
    let tracks_val = music_list(root);
    let mut track = tracks_val
        .get("tracks")
        .and_then(|v| v.as_array())
        .and_then(|arr| {
            arr.iter()
                .filter_map(|t| serde_json::from_value::<MusicTrack>(t.clone()).ok())
                .find(|t| t.id == track_id)
        })
        .ok_or_else(|| format!("找不到音乐曲目 {track_id}"))?;
    let note = ticket
        .args_payload
        .get("arrangementNote")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    if track.arrangement.trim().is_empty() {
        track.arrangement = note.to_owned();
    } else {
        track.arrangement = format!("{}\n[编排草稿] {}", track.arrangement, note);
    }
    music_save(root, track)?;
    let (reopened, _) =
        verify_work_reopenable_impl(root, &ticket.project_id, &ticket.work_key)?;
    Ok(WriteToolOutcome {
        artifact: DialogueArtifactRef {
            work_key: reopened.work_key,
            project_id: Some(ticket.project_id.clone()),
            medium: "music".to_owned(),
            id: reopened.id,
            title: reopened.title,
            target_page: "music".to_owned(),
            version_token: reopened.version_token,
            saved: true,
            reopenable: true,
            file_path: None,
            adopted: false,
        },
        message: "已为音乐曲目追加编排草稿备注，并已核验可重新打开。".to_owned(),
        external_job_id: None,
        delivery_status: "artifact_verified".to_owned(),
    })
}
