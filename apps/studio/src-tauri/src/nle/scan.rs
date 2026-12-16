use super::*;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NleBgmPresetResult {
    pub source_path: String,
    pub duration_sec: f64,
    pub label: String,
    pub waveform_peaks: Vec<f32>,
}

/// 通过 FFmpeg 解码单声道 4kHz PCM 快速提取波形振幅包络（带内容指纹磁盘缓存）。
pub fn extract_audio_peaks(
    root: &Path,
    source_path: &str,
    samples: Option<usize>,
) -> Result<Vec<f32>, String> {
    let p = Path::new(source_path.trim());
    if !p.is_file() {
        return Err(format!("找不到音频文件：{}", p.display()));
    }
    let count = samples.unwrap_or(96).clamp(24, 240);
    let meta = std::fs::metadata(p).map_err(|e| format!("读取音频文件信息失败：{e}"))?;
    let mut hasher = Sha256::new();
    hasher.update(source_path.trim().as_bytes());
    hasher.update(meta.len().to_le_bytes());
    let key = format!("{:x}", hasher.finalize());
    let cache_dir = root.join("thumbs").join("nle");
    std::fs::create_dir_all(&cache_dir).map_err(|e| format!("建波形缓存目录失败：{e}"))?;
    let cache_file = cache_dir.join(format!("{}-peaks-{count}.json", &key[..16]));
    if cache_file.is_file() {
        if let Ok(raw) = std::fs::read_to_string(&cache_file) {
            if let Ok(parsed) = serde_json::from_str::<Vec<f32>>(&raw) {
                if !parsed.is_empty() {
                    return Ok(parsed);
                }
            }
        }
    }

    let ffmpeg = ffmpeg_path()?;
    let output = run_hidden_cmd(&ffmpeg)
        .args(["-v", "error", "-i"])
        .arg(p)
        .args(["-vn", "-ac", "1", "-ar", "4000", "-f", "s16le", "pipe:1"])
        .output()
        .map_err(|e| format!("提取音频波形失败：{e}"))?;
    if !output.status.success() || output.stdout.len() < 4 {
        return Ok(vec![0.35; count]);
    }

    let sample_count = output.stdout.len() / 2;
    let bucket_len = (sample_count / count).max(1);
    let mut raw_peaks = Vec::with_capacity(count);
    for idx in 0..count {
        let start = idx * bucket_len;
        if start >= sample_count {
            raw_peaks.push(0.0);
            continue;
        }
        let end = ((idx + 1) * bucket_len).min(sample_count);
        let mut max_abs = 0i32;
        for s_i in start..end {
            let b0 = output.stdout[s_i * 2];
            let b1 = output.stdout[s_i * 2 + 1];
            let v = i16::from_le_bytes([b0, b1]) as i32;
            max_abs = max_abs.max(v.abs());
        }
        raw_peaks.push(max_abs as f32 / 32768.0);
    }

    let global_max = raw_peaks.iter().copied().fold(0.001f32, f32::max);
    let normalized: Vec<f32> = raw_peaks
        .into_iter()
        .map(|v| {
            let n = (v / global_max).clamp(0.08, 1.0);
            (n * 1000.0).round() / 1000.0
        })
        .collect();

    if let Ok(json) = serde_json::to_string(&normalized) {
        let _ = std::fs::write(&cache_file, json);
    }
    Ok(normalized)
}

/// 生成内置免版权氛围配乐与转场短音效 SFX MP3 到 `<dataRoot>/music-exports/`。
pub fn generate_bgm_preset(
    root: &Path,
    preset: &str,
    duration_sec: Option<f64>,
) -> Result<NleBgmPresetResult, String> {
    let clean_preset = preset.trim();
    let is_sfx = clean_preset.starts_with("sfx_");
    let dur = duration_sec
        .unwrap_or(if is_sfx { 0.9 } else { 24.0 })
        .clamp(if is_sfx { 0.4 } else { 6.0 }, 120.0);
    let dur_tag = if is_sfx {
        format!("{}ms", (dur * 1000.0).round() as u32)
    } else {
        format!("{}s", dur.round() as u32)
    };
    let (code, label, filter_src) = match clean_preset {
        "sfx_whoosh" => (
            "sfx_whoosh",
            "嗖 · 切镜音效",
            format!(
                "anoisesrc=d={dur:.2}:c=pink:a=0.45,lowpass=f=1800,highpass=f=240,afade=t=in:d=0.16,afade=t=out:st={:.2}:d={:.2}",
                (dur * 0.35).max(0.1),
                (dur * 0.65).max(0.15)
            ),
        ),
        "sfx_pop" => (
            "sfx_pop",
            "气泡弹窗音效",
            format!(
                "aevalsrc=0.48*sin(2*PI*(520+900*t)*t)*exp(-14*t):s=44100:d={dur:.2},lowpass=f=3600"
            ),
        ),
        "sfx_ding" => (
            "sfx_ding",
            "清脆提示音",
            format!(
                "aevalsrc=(0.35*sin(2*PI*1046.5*t)+0.18*sin(2*PI*2093*t))*exp(-4.2*t):s=44100:d={dur:.2}"
            ),
        ),
        "sfx_boom" => (
            "sfx_boom",
            "低音转场重击",
            format!(
                "aevalsrc=0.55*sin(2*PI*(140-75*min(t\\,0.6))*t)*exp(-3.0*t):s=44100:d={dur:.2},lowpass=f=260"
            ),
        ),
        "rain_ambient" => (
            "rain_ambient",
            "雨夜柔和白噪",
            format!(
                "anoisesrc=d={dur:.2}:c=pink:a=0.11,lowpass=f=680,highpass=f=110,afade=t=in:d=1.0,afade=t=out:st={:.2}:d=1.5",
                (dur - 1.5).max(1.0)
            ),
        ),
        "tense_pad" => (
            "tense_pad",
            "深沉大提琴氛围",
            format!(
                "sine=frequency=110:sample_rate=44100:duration={dur:.2},asetpts=PTS-STARTPTS,lowpass=f=280,tremolo=f=1.6:d=0.35,afade=t=in:d=1.0,afade=t=out:st={:.2}:d=1.5",
                (dur - 1.5).max(1.0)
            ),
        ),
        "lofi_pulse" => (
            "lofi_pulse",
            "轻快四和弦律动（合成预览，建议替换为真实歌曲）",
            format!(
                "aevalsrc=(\
                0.24*sin(2*PI*if(lt(mod(t\\,8.0)\\,2.0)\\,130.81\\,if(lt(mod(t\\,8.0)\\,4.0)\\,98.00\\,if(lt(mod(t\\,8.0)\\,6.0)\\,110.00\\,87.31)))*t)*exp(-4.5*mod(t\\,0.50))\
                +0.16*sin(2*PI*if(lt(mod(t\\,8.0)\\,2.0)\\,329.63\\,if(lt(mod(t\\,8.0)\\,4.0)\\,293.66\\,if(lt(mod(t\\,8.0)\\,6.0)\\,329.63\\,261.63)))*t)*exp(-6.0*mod(t\\,0.50))\
                +0.12*sin(2*PI*if(lt(mod(t\\,2.0)\\,0.5)\\,523.25\\,if(lt(mod(t\\,2.0)\\,1.0)\\,659.25\\,if(lt(mod(t\\,2.0)\\,1.5)\\,783.99\\,659.25)))*t)*exp(-7.5*mod(t\\,0.50))\
                +0.28*sin(2*PI*(110-72*min(mod(t\\,0.50)\\,0.11)/0.11)*mod(t\\,0.50))*exp(-18*mod(t\\,0.50))*gte(t\\,2.0)\
                )*(0.55+0.45*between(t\\,6.0\\,{:.2})):s=44100:d={dur:.2},lowpass=f=4200,afade=t=in:d=0.4,afade=t=out:st={:.2}:d=1.0",
                (dur - 2.0).max(6.5),
                (dur - 1.0).max(0.8)
            ),
        ),
        "flash_groove" => (
            "flash_groove",
            "日漫快闪 124BPM 节拍骨架（合成预览，建议替换为真实歌曲）",
            format!(
                "aevalsrc=(\
                0.26*sin(2*PI*if(lt(mod(t\\,7.74)\\,1.935)\\,130.81\\,if(lt(mod(t\\,7.74)\\,3.87)\\,98.00\\,if(lt(mod(t\\,7.74)\\,5.805)\\,110.00\\,87.31)))*t)*exp(-3.8*mod(t\\,0.968))\
                +0.18*(sin(2*PI*if(lt(mod(t\\,7.74)\\,1.935)\\,392.00\\,if(lt(mod(t\\,7.74)\\,3.87)\\,392.00\\,if(lt(mod(t\\,7.74)\\,5.805)\\,440.00\\,349.23)))*t)+0.35*sin(4*PI*if(lt(mod(t\\,7.74)\\,1.935)\\,392.00\\,if(lt(mod(t\\,7.74)\\,3.87)\\,392.00\\,if(lt(mod(t\\,7.74)\\,5.805)\\,440.00\\,349.23)))*t))*exp(-6.5*mod(t\\,0.484))\
                +0.15*sin(2*PI*if(lt(mod(t\\,1.935)\\,0.484)\\,523.25\\,if(lt(mod(t\\,1.935)\\,0.968)\\,659.25\\,if(lt(mod(t\\,1.935)\\,1.452)\\,783.99\\,1046.50)))*t)*exp(-8.0*mod(t\\,0.484))*gte(t\\,3.87)\
                +0.36*sin(2*PI*(120-80*min(mod(t\\,0.484)\\,0.10)/0.10)*mod(t\\,0.484))*exp(-17*mod(t\\,0.484))*gte(t\\,5.80)\
                )*(0.48+0.52*between(t\\,7.74\\,{:.2})):s=44100:d={dur:.2},lowpass=f=5600,afade=t=in:d=0.35,afade=t=out:st={:.2}:d=0.9",
                (dur - 2.4).max(8.0),
                (dur - 0.9).max(0.8)
            ),
        ),
        _ => (
            "warm_piano",
            "暖调钢琴和弦分解预览（合成，建议替换为真实歌曲）",
            format!(
                "aevalsrc=(\
                0.22*sin(2*PI*if(lt(mod(t\\,9.6)\\,2.4)\\,130.81\\,if(lt(mod(t\\,9.6)\\,4.8)\\,98.00\\,if(lt(mod(t\\,9.6)\\,7.2)\\,110.00\\,87.31)))*t)*exp(-2.2*mod(t\\,2.4))\
                +0.16*(sin(2*PI*if(lt(mod(t\\,9.6)\\,2.4)\\,261.63\\,if(lt(mod(t\\,9.6)\\,4.8)\\,246.94\\,if(lt(mod(t\\,9.6)\\,7.2)\\,220.00\\,174.61)))*t)+0.28*sin(4*PI*if(lt(mod(t\\,9.6)\\,2.4)\\,261.63\\,if(lt(mod(t\\,9.6)\\,4.8)\\,246.94\\,if(lt(mod(t\\,9.6)\\,7.2)\\,220.00\\,174.61)))*t))*exp(-3.4*mod(t\\,1.2))\
                +0.14*(sin(2*PI*if(lt(mod(t\\,2.4)\\,0.6)\\,523.25\\,if(lt(mod(t\\,2.4)\\,1.2)\\,659.25\\,if(lt(mod(t\\,2.4)\\,1.8)\\,783.99\\,659.25)))*t)+0.22*sin(4*PI*if(lt(mod(t\\,2.4)\\,0.6)\\,523.25\\,if(lt(mod(t\\,2.4)\\,1.2)\\,659.25\\,if(lt(mod(t\\,2.4)\\,1.8)\\,783.99\\,659.25)))*t))*exp(-5.0*mod(t\\,0.60))\
                )*(0.62+0.38*between(t\\,4.8\\,{:.2})):s=44100:d={dur:.2},lowpass=f=3200,afade=t=in:d=0.6,afade=t=out:st={:.2}:d=1.2",
                (dur - 2.4).max(5.0),
                (dur - 1.2).max(0.8)
            ),
        ),
    };

    let dir = root.join("music-exports");
    std::fs::create_dir_all(&dir).map_err(|e| format!("建配乐输出目录失败：{e}"))?;
    let out_mp3 = dir.join(format!("nle-bgm-{code}-v2-{dur_tag}.mp3"));
    if !out_mp3.is_file() {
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
                &filter_src,
                "-ac",
                "2",
                "-ar",
                "48000",
                "-c:a",
                "libmp3lame",
                "-b:a",
                "192k",
            ])
            .arg(&out_mp3)
            .status()
            .map_err(|e| format!("生成氛围配乐失败：{e}"))?;
        if !st.success() {
            return Err("FFmpeg 合成内置氛围配乐失败".to_owned());
        }
        append_nle_log(
            root,
            "INFO",
            "generate_bgm",
            &format!("preset={code} dur={dur:.1}s path={}", out_mp3.display()),
        );
    }

    let source_path = out_mp3.to_string_lossy().to_string();
    let waveform_peaks = extract_audio_peaks(root, &source_path, Some(96)).unwrap_or_default();
    Ok(NleBgmPresetResult {
        source_path,
        duration_sec: dur,
        label: label.to_owned(),
        waveform_peaks,
    })
}

/// 提取时间线片段缩略图带（按指纹缓存到 `<dataRoot>/thumbs/nle/<fp>/`）。
pub fn extract_clip_thumbs(
    root: &Path,
    source_path: &str,
    count: Option<usize>,
) -> Result<NleClipThumbsResult, String> {
    let source = Path::new(source_path.trim());
    if !source.is_file() {
        return Err(format!("找不到素材文件：{}", source.display()));
    }
    if is_image_ext(source) {
        return Ok(NleClipThumbsResult {
            source_path: source.to_string_lossy().to_string(),
            duration_sec: 4.0,
            width: None,
            height: None,
            has_audio: false,
            thumbs: vec![source.to_string_lossy().to_string()],
        });
    }

    let probe = probe_media(source)?;
    let n = count.unwrap_or(6).clamp(1, 16);
    let mut hasher = Sha256::new();
    hasher.update(probe.fingerprint.as_bytes());
    let key = format!("{:x}", hasher.finalize());
    let short_key = &key[..16];
    let dir = root.join("thumbs").join("nle").join(short_key);
    std::fs::create_dir_all(&dir).map_err(|e| format!("建缩略图目录失败：{e}"))?;

    let ffmpeg = ffmpeg_path()?;
    let mut thumbs = Vec::with_capacity(n);
    for i in 0..n {
        let out_file = dir.join(format!("thumb-{i:02}.jpg"));
        if !out_file.is_file() {
            let ratio = (i as f64 + 0.5) / n as f64;
            let ts = (probe.duration_sec * ratio).max(0.0);
            let out = run_hidden_cmd(&ffmpeg)
                .args([
                    "-y",
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-ss",
                    &format!("{ts:.3}"),
                    "-i",
                    &probe.path,
                    "-frames:v",
                    "1",
                    "-vf",
                    "scale=240:-2",
                    "-q:v",
                    "4",
                ])
                .arg(&out_file)
                .output();
            if let Ok(o) = out {
                if !o.status.success() {
                    continue;
                }
            } else {
                continue;
            }
        }
        if out_file.is_file() {
            thumbs.push(out_file.to_string_lossy().to_string());
        }
    }

    Ok(NleClipThumbsResult {
        source_path: probe.path,
        duration_sec: probe.duration_sec,
        width: probe.width,
        height: probe.height,
        has_audio: probe.has_audio,
        thumbs,
    })
}

/// 生成口播配音并返回毫秒级同步台词时间轴。
pub fn narrate_tts(
    root: &Path,
    text: &str,
    voice: Option<&str>,
) -> Result<NleNarrateResult, String> {
    let clean_text = text.trim();
    if clean_text.is_empty() {
        return Err("配音文案不能为空".to_owned());
    }
    let out_dir = root.join("videos");
    std::fs::create_dir_all(&out_dir).map_err(|e| format!("建配音输出目录失败：{e}"))?;
    let ffprobe = ffprobe_path().ok();

    let requested = voice.unwrap_or("").trim();
    let force_edge = requested.starts_with("edge:");
    if !force_edge {
        if let Ok(config) = resolve_config(root) {
            if let Ok((bytes, mime)) = speak_blocking(&config, clean_text, voice) {
                let ext = if mime.contains("wav") { "wav" } else { "mp3" };
                let audio_path =
                    out_dir.join(format!("tts-{}.{ext}", uuid::Uuid::new_v4().simple()));
                std::fs::write(&audio_path, &bytes)
                    .map_err(|e| format!("写入配音文件失败：{e}"))?;
                let dur = probe_audio_duration(ffprobe.as_deref(), &audio_path).unwrap_or(2.0);
                let (cues, estimated_timing) = match transcribe_segments_blocking(
                    &config,
                    &bytes,
                    &format!("tts.{ext}"),
                    &mime,
                    dur,
                ) {
                    Ok(tr) if !tr.segments.is_empty() => (
                        tr.segments
                            .into_iter()
                            .map(|s| NleNarrateCue {
                                start: s.start,
                                end: s.end,
                                text: s.text,
                                words: s.words,
                            })
                            .collect(),
                        tr.estimated_timing,
                    ),
                    _ => (build_sentence_fallback_cues(clean_text, dur), true),
                };
                append_nle_log(
                    root,
                    "INFO",
                    "narrate_tts",
                    &format!(
                        "cloud-speech({}) dur={dur:.2}s cues={} path={}",
                        config.label,
                        cues.len(),
                        audio_path.display()
                    ),
                );
                return Ok(NleNarrateResult {
                    audio_path: audio_path.to_string_lossy().to_string(),
                    duration_sec: dur,
                    cues,
                    estimated_timing,
                    engine: config.label,
                });
            }
        }
    }

    let edge_voice = requested.strip_prefix("edge:").unwrap_or(requested);
    if let Ok((mp3_path, segs)) =
        speak_edge_tts_with_subtitles_blocking(clean_text, edge_voice, &out_dir)
    {
        let dur = probe_audio_duration(ffprobe.as_deref(), &mp3_path)
            .unwrap_or_else(|| segs.last().map(|s| s.end).unwrap_or(1.5));
        append_nle_log(
            root,
            "INFO",
            "narrate_tts",
            &format!(
                "edge-tts dur={dur:.2}s cues={} path={}",
                segs.len(),
                mp3_path.display()
            ),
        );
        let estimated = segs.is_empty();
        let cues = if segs.is_empty() {
            build_sentence_fallback_cues(clean_text, dur)
        } else {
            segs.into_iter()
                .map(|s| NleNarrateCue {
                    start: s.start,
                    end: s.end,
                    text: s.text,
                    words: s.words,
                })
                .collect()
        };
        return Ok(NleNarrateResult {
            audio_path: mp3_path.to_string_lossy().to_string(),
            duration_sec: dur,
            cues,
            estimated_timing: estimated,
            engine: "edge-tts".to_owned(),
        });
    }

    let config = resolve_config(root)?;
    let (bytes, mime) = speak_blocking(&config, clean_text, voice)?;
    let ext = if mime.contains("wav") { "wav" } else { "mp3" };
    let audio_path = out_dir.join(format!("tts-{}.{ext}", uuid::Uuid::new_v4().simple()));
    std::fs::write(&audio_path, &bytes).map_err(|e| format!("写入配音文件失败：{e}"))?;
    let dur = probe_audio_duration(ffprobe.as_deref(), &audio_path).unwrap_or(2.0);

    // 若同一模型中心支持 STT，立刻反向校准出真实句/词时间轴，确保 0 错位
    let (cues, estimated_timing) =
        match transcribe_segments_blocking(&config, &bytes, &format!("tts.{ext}"), &mime, dur) {
            Ok(tr) if !tr.segments.is_empty() => (
                tr.segments
                    .into_iter()
                    .map(|s| NleNarrateCue {
                        start: s.start,
                        end: s.end,
                        text: s.text,
                        words: s.words,
                    })
                    .collect(),
                tr.estimated_timing,
            ),
            _ => (build_sentence_fallback_cues(clean_text, dur), true),
        };

    Ok(NleNarrateResult {
        audio_path: audio_path.to_string_lossy().to_string(),
        duration_sec: dur,
        cues,
        estimated_timing,
        engine: config.label,
    })
}

pub(super) fn probe_audio_duration(ffprobe: Option<&Path>, path: &Path) -> Option<f64> {
    if let Some(p) = ffprobe {
        let out = run_hidden_cmd(p)
            .args([
                "-v",
                "error",
                "-show_entries",
                "format=duration",
                "-of",
                "default=noprint_wrappers=1:nokey=1",
            ])
            .arg(path)
            .output()
            .ok()?;
        let s = String::from_utf8_lossy(&out.stdout);
        return s.trim().parse::<f64>().ok().filter(|d| *d > 0.05);
    }
    None
}

pub(super) fn build_sentence_fallback_cues(text: &str, total_dur: f64) -> Vec<NleNarrateCue> {
    let raw_parts: Vec<String> = text
        .split(['。', '！', '？', '\n', '!', '?'])
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .collect();
    let parts = if raw_parts.is_empty() {
        vec![text.trim().to_owned()]
    } else {
        raw_parts
    };
    let total_chars: usize = parts.iter().map(|p| p.chars().count().max(1)).sum();
    let mut cursor = 0.0;
    let mut out = Vec::with_capacity(parts.len());
    for (idx, p) in parts.iter().enumerate() {
        let weight = p.chars().count().max(1) as f64 / total_chars.max(1) as f64;
        let span = if idx + 1 == parts.len() {
            (total_dur - cursor).max(0.25)
        } else {
            (total_dur * weight).max(0.25)
        };
        let end = (cursor + span).min(total_dur);
        out.push(NleNarrateCue {
            start: (cursor * 1000.0).round() / 1000.0,
            end: (end * 1000.0).round() / 1000.0,
            text: p.clone(),
            words: Vec::new(),
        });
        cursor = end;
    }
    out
}

/// 多模态 VLM 看画面挑选高光区间（未配视觉模型时平滑降级为基于镜头切点/均分采样）。
pub fn vision_highlight_scan(root: &Path, req: &NleVisionScanRequest) -> NleVisionScanResponse {
    let mut frames: Vec<PathBuf> = Vec::new();
    let mut manifest_lines: Vec<String> = Vec::new();
    let mut fallback: Vec<NleHighlightCandidate> = Vec::new();

    for (idx, sp) in req.source_paths.iter().take(6).enumerate() {
        let p = Path::new(sp.trim());
        if !p.is_file() {
            continue;
        }
        if is_image_ext(p) {
            // 仅将位于 root 内的缩略/拷贝传给 VLM，避免安全校验拦截外部路径
            if let Ok(canon_root) = root.canonicalize() {
                if let Ok(canon_p) = p.canonicalize() {
                    if canon_p.starts_with(&canon_root) && frames.len() < 4 {
                        frames.push(canon_p);
                    }
                }
            }
            manifest_lines.push(format!("素材#{}（图片）：{}", idx + 1, p.display()));
            fallback.push(NleHighlightCandidate {
                source_path: p.to_string_lossy().to_string(),
                in_sec: 0.0,
                out_sec: 3.0,
                label: format!("画面 #{}", idx + 1),
                score: 0.85,
                summary: "静态图片素材（可自由拖拉时长）".to_owned(),
            });
            continue;
        }
        let Ok(thumbs) = extract_clip_thumbs(root, sp, Some(4)) else {
            continue;
        };
        let dur = thumbs.duration_sec.max(1.0);
        let clip_win = dur.min(4.0);
        fallback.push(NleHighlightCandidate {
            source_path: thumbs.source_path.clone(),
            in_sec: 0.0,
            out_sec: (clip_win * 100.0).round() / 100.0,
            label: p
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("片段")
                .to_owned(),
            score: 0.8,
            summary: format!("本地采样前 {:.1}s（全长 {:.1}s）", clip_win, dur),
        });
        for t in thumbs.thumbs.iter().take(2) {
            if frames.len() >= 4 {
                break;
            }
            frames.push(PathBuf::from(t));
        }
        manifest_lines.push(format!(
            "素材#{}（视频，全长 {:.1}s）：{}",
            idx + 1,
            dur,
            thumbs.source_path
        ));
    }

    if frames.is_empty() {
        return NleVisionScanResponse {
            source: "fallback".to_owned(),
            model: None,
            highlights: fallback,
            note: Some("未找到可抽帧的有效本地视频或图片文件".to_owned()),
        };
    }

    let prompt = format!(
        "你是视频剪辑导演。请结合附带的素材关键帧和以下素材信息，按用户要求挑选最值得保留的精彩片段（给出建议入出点 inSec/outSec，不要超过素材总时长）。\n用户目标：{}\n素材清单：\n{}\n\n请只返回 JSON 数组：[ {{\"sourcePath\":\"原路径\",\"inSec\":0.0,\"outSec\":3.5,\"label\":\"短标签\",\"score\":0.92,\"summary\":\"画面内容说明\"}} ]",
        if req.goal.trim().is_empty() {
            "挑出画面清晰、主体突出的高光镜头"
        } else {
            req.goal.trim()
        },
        manifest_lines.join("\n")
    );
    let msgs = vec![ChatMessageInput {
        role: "user".to_owned(),
        content: prompt,
    }];
    match chat_complete_v2_blocking_with_images_and_tier(
        root,
        &msgs,
        None,
        None,
        Some("balanced"),
        Some(1200),
        Some(0.2),
        &frames,
    ) {
        Ok(resp) => {
            if let Some(parsed) = parse_vision_highlights(&resp.content) {
                if !parsed.is_empty() {
                    return NleVisionScanResponse {
                        source: "vision".to_owned(),
                        model: Some(resp.model),
                        highlights: parsed,
                        note: None,
                    };
                }
            }
            NleVisionScanResponse {
                source: "fallback".to_owned(),
                model: Some(resp.model),
                highlights: fallback,
                note: Some("视觉模型返回格式未解析，已自动采用本地切点候选".to_owned()),
            }
        }
        Err(err) => NleVisionScanResponse {
            source: "fallback".to_owned(),
            model: None,
            highlights: fallback,
            note: Some(format!(
                "当前未启用多模态视觉模型（{err}），已改用本地画面采样分段"
            )),
        },
    }
}

pub(super) fn parse_vision_highlights(raw: &str) -> Option<Vec<NleHighlightCandidate>> {
    let cleaned = raw.trim();
    let start = cleaned.find('[')?;
    let end = cleaned.rfind(']')?;
    if end <= start {
        return None;
    }
    let arr: serde_json::Value = serde_json::from_str(&cleaned[start..=end]).ok()?;
    let items = arr.as_array()?;
    let mut out = Vec::new();
    for item in items {
        let sp = item.get("sourcePath").and_then(|v| v.as_str())?.trim();
        let in_sec = item
            .get("inSec")
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0)
            .max(0.0);
        let out_sec = item
            .get("outSec")
            .and_then(|v| v.as_f64())
            .unwrap_or(in_sec + 3.0);
        if sp.is_empty() || out_sec <= in_sec + 0.1 {
            continue;
        }
        out.push(NleHighlightCandidate {
            source_path: sp.to_owned(),
            in_sec: (in_sec * 100.0).round() / 100.0,
            out_sec: (out_sec * 100.0).round() / 100.0,
            label: item
                .get("label")
                .and_then(|v| v.as_str())
                .unwrap_or("精选镜头")
                .trim()
                .to_owned(),
            score: item
                .get("score")
                .and_then(|v| v.as_f64())
                .unwrap_or(0.85)
                .clamp(0.0, 1.0),
            summary: item
                .get("summary")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_owned(),
        });
    }
    Some(out)
}

/// 合并过短碎片镜（< 0.65s）到相邻自然镜；若整条视频无硬切且大于 9s，按 ~4.2s 均分平稳采样段。
pub(crate) fn normalize_natural_shots(raw: &[(f64, f64)], total_dur: f64) -> Vec<(f64, f64)> {
    const MIN_KEEP_SEC: f64 = 0.65;
    let mut merged: Vec<(f64, f64)> = Vec::new();
    for &(s0, s1) in raw {
        let a = s0.max(0.0);
        let b = s1.min(total_dur);
        if b <= a + 0.05 {
            continue;
        }
        if let Some(prev) = merged.last_mut() {
            if prev.1 - prev.0 < MIN_KEEP_SEC || b - a < MIN_KEEP_SEC {
                prev.1 = b;
                continue;
            }
        }
        merged.push((a, b));
    }
    if merged.len() > 1 {
        if let Some(last) = merged.last().copied() {
            if last.1 - last.0 < MIN_KEEP_SEC {
                merged.pop();
                if let Some(prev) = merged.last_mut() {
                    prev.1 = last.1;
                }
            }
        }
    }
    // 整片完全无切点且超过 9 秒时，均分为 ~4.2s 平稳段落避免单镜吃满全片
    if merged.len() == 1 && total_dur > 9.0 {
        let segs = ((total_dur / 4.2).round() as usize).clamp(2, 12);
        let step = total_dur / segs as f64;
        return (0..segs)
            .map(|i| {
                (
                    (i as f64 * step * 100.0).round() / 100.0,
                    (((i + 1) as f64 * step).min(total_dur) * 100.0).round() / 100.0,
                )
            })
            .collect();
    }
    if merged.is_empty() && total_dur > 0.4 {
        merged.push((0.0, (total_dur * 100.0).round() / 100.0));
    }
    merged
        .into_iter()
        .map(|(a, b)| ((a * 100.0).round() / 100.0, (b * 100.0).round() / 100.0))
        .collect()
}

/// 从已抽取的关键帧或图片中零成本计算真实像素平均亮度与梯度显著性视觉焦点（Eye-Trace 基础）。
/// 绝不猜测/伪造 shotScale 或 motionDirection。
pub(crate) fn compute_thumb_visual_metrics(thumb_path: &Path) -> Option<(f64, NleFocalPoint)> {
    let img = image::open(thumb_path).ok()?;
    let small = img
        .resize_exact(96, 54, image::imageops::FilterType::Triangle)
        .to_luma8();
    let (w, h) = small.dimensions();
    if w < 4 || h < 4 {
        return None;
    }

    let mut sum_luma = 0.0_f64;
    let total_px = (w * h) as f64;
    for p in small.pixels() {
        sum_luma += (p[0] as f64) / 255.0;
    }
    let avg_luma = ((sum_luma / total_px).clamp(0.0, 1.0) * 1000.0).round() / 1000.0;

    let mut sum_w = 0.0_f64;
    let mut sum_x = 0.0_f64;
    let mut sum_y = 0.0_f64;
    for y in 1..(h - 1) {
        for x in 1..(w - 1) {
            let l = small.get_pixel(x - 1, y)[0] as f64;
            let r = small.get_pixel(x + 1, y)[0] as f64;
            let u = small.get_pixel(x, y - 1)[0] as f64;
            let d = small.get_pixel(x, y + 1)[0] as f64;
            let grad = (r - l).abs() + (d - u).abs();
            // 平方加权抑制作画平涂背景噪点，突出人物轮廓与高对比视觉重心
            let wt = grad * grad;
            if wt > 36.0 {
                sum_w += wt;
                sum_x += wt * ((x as f64) / ((w - 1) as f64));
                sum_y += wt * ((y as f64) / ((h - 1) as f64));
            }
        }
    }

    let focal = if sum_w > 1e-3 {
        NleFocalPoint {
            x: (((sum_x / sum_w).clamp(0.08, 0.92)) * 1000.0).round() / 1000.0,
            y: (((sum_y / sum_w).clamp(0.08, 0.92)) * 1000.0).round() / 1000.0,
        }
    } else {
        NleFocalPoint { x: 0.5, y: 0.5 }
    };
    Some((avg_luma, focal))
}

pub(super) fn normalize_shot_scale(raw: &str) -> Option<String> {
    match raw.trim().to_ascii_uppercase().as_str() {
        "WS" | "WIDE" | "LS" | "ELS" | "远景" | "全景" => Some("WS".to_owned()),
        "MS" | "MEDIUM" | "MLS" | "MCU" | "中景" => Some("MS".to_owned()),
        "CU" | "CLOSE" | "CLOSEUP" | "特写" => Some("CU".to_owned()),
        "ECU" | "EXTREME" | "大特写" => Some("ECU".to_owned()),
        _ => None,
    }
}

pub(super) fn normalize_motion_direction(raw: &str) -> Option<String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "left" | "pan_left" | "左" | "向左" => Some("left".to_owned()),
        "right" | "pan_right" | "右" | "向右" => Some("right".to_owned()),
        "push" | "zoom_in" | "in" | "forward" | "推" | "推镜" => Some("push".to_owned()),
        "pull" | "zoom_out" | "out" | "backward" | "拉" | "拉镜" => Some("pull".to_owned()),
        "static" | "still" | "none" | "静止" => Some("static".to_owned()),
        _ => None,
    }
}

pub(super) fn normalize_shot_phase(raw: &str) -> Option<String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "opening" | "intro" | "开篇" | "铺垫" => Some("opening".to_owned()),
        "rising" | "buildup" | "build_up" | "过渡" | "蓄势" => Some("rising".to_owned()),
        "climax" | "drop" | "burst" | "高潮" | "爆发" => Some("climax".to_owned()),
        "ending" | "outro" | "尾声" | "收尾" => Some("ending".to_owned()),
        _ => None,
    }
}

#[cfg_attr(
    not(test),
    expect(
        dead_code,
        reason = "single-batch score helper exercised by nle::tests"
    )
)]
pub(crate) fn apply_vlm_shot_scores(raw: &str, shots: &mut [NleShotSegment]) -> bool {
    apply_vlm_shot_scores_batch(raw, shots, None)
}

pub(super) fn extract_json_array_items(raw: &str) -> Option<Vec<serde_json::Value>> {
    let cleaned = raw
        .trim()
        .trim_start_matches("```json")
        .trim_start_matches("```")
        .trim_end_matches("```")
        .trim();
    let arr_start = cleaned.find("[{").or_else(|| cleaned.find('['))?;
    if let Some(arr_end) = cleaned.rfind(']') {
        if arr_end > arr_start {
            if let Ok(serde_json::Value::Array(items)) =
                serde_json::from_str::<serde_json::Value>(&cleaned[arr_start..=arr_end])
            {
                return Some(items);
            }
        }
    }
    // 若尾段被截断，尽量回收所有完整 {...} 对象，避免整批丢失
    let slice = &cleaned[arr_start..];
    let mut recovered: Vec<serde_json::Value> = Vec::new();
    let mut depth = 0i32;
    let mut in_str = false;
    let mut escaped = false;
    let mut obj_start: Option<usize> = None;
    for (idx, ch) in slice.char_indices() {
        if escaped {
            escaped = false;
            continue;
        }
        if ch == '\\' && in_str {
            escaped = true;
            continue;
        }
        if ch == '"' {
            in_str = !in_str;
            continue;
        }
        if in_str {
            continue;
        }
        if ch == '{' {
            if depth == 0 {
                obj_start = Some(idx);
            }
            depth += 1;
        } else if ch == '}' && depth > 0 {
            depth -= 1;
            if depth == 0 {
                if let Some(st) = obj_start.take() {
                    if let Ok(v) = serde_json::from_str::<serde_json::Value>(&slice[st..=idx]) {
                        if v.is_object() {
                            recovered.push(v);
                        }
                    }
                }
            }
        }
    }
    if recovered.is_empty() {
        None
    } else {
        Some(recovered)
    }
}

/// 将单批 VLM 返回的 JSON 数组回填到 `shots`；当提供 `batch_indices` 时同时兼容批次局部 `0..N-1` 索引与全局索引。
pub(crate) fn apply_vlm_shot_scores_batch(
    raw: &str,
    shots: &mut [NleShotSegment],
    batch_indices: Option<&[usize]>,
) -> bool {
    let Some(items) = extract_json_array_items(raw) else {
        return false;
    };
    let mut updated = 0usize;
    for (pos, item) in items.iter().enumerate() {
        let raw_idx = item.get("idx").and_then(|v| v.as_u64()).map(|n| n as usize);
        let idx = if let Some(indices) = batch_indices {
            match raw_idx {
                Some(ri) if indices.contains(&ri) => ri,
                Some(ri) if ri < indices.len() => indices[ri],
                _ if pos < indices.len() => indices[pos],
                _ => continue,
            }
        } else {
            let Some(ri) = raw_idx else {
                continue;
            };
            ri
        };
        if idx >= shots.len() {
            continue;
        }
        if let Some(sc) = item.get("score").and_then(|v| v.as_f64()) {
            shots[idx].score = sc.clamp(0.05, 1.0);
        }
        if let Some(en) = item.get("energy").and_then(|v| v.as_str()) {
            let norm = match en.trim().to_ascii_lowercase().as_str() {
                "calm" | "low" => "calm",
                "intense" | "high" => "intense",
                _ => "medium",
            };
            shots[idx].energy = norm.to_owned();
        }
        if let Some(lbl) = item
            .get("label")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            shots[idx].label = lbl.chars().take(18).collect();
        }
        if let Some(sum) = item
            .get("summary")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            shots[idx].summary = sum.chars().take(48).collect();
        }
        if let Some(scale_raw) = item.get("shotScale").and_then(|v| v.as_str()) {
            if let Some(scale) = normalize_shot_scale(scale_raw) {
                shots[idx].shot_scale = Some(scale);
            }
        }
        if let Some(dir_raw) = item.get("motionDirection").and_then(|v| v.as_str()) {
            if let Some(dir) = normalize_motion_direction(dir_raw) {
                shots[idx].motion_direction = Some(dir);
            }
        }
        if let Some(phase_raw) = item.get("phase").and_then(|v| v.as_str()) {
            if let Some(phase) = normalize_shot_phase(phase_raw) {
                shots[idx].phase = Some(phase);
            }
        }
        if let Some(fp) = item.get("focalPoint").and_then(|v| v.as_object()) {
            if let (Some(x), Some(y)) = (
                fp.get("x").and_then(|v| v.as_f64()),
                fp.get("y").and_then(|v| v.as_f64()),
            ) {
                if x.is_finite() && y.is_finite() {
                    shots[idx].focal_point = Some(NleFocalPoint {
                        x: (x.clamp(0.05, 0.95) * 1000.0).round() / 1000.0,
                        y: (y.clamp(0.05, 0.95) * 1000.0).round() / 1000.0,
                    });
                }
            }
        }
        updated += 1;
    }
    updated > 0
}

#[inline(never)]
fn collect_natural_shots_from_sources(
    ffmpeg: &Path,
    thumbs_dir: &Path,
    source_paths: &[String],
) -> Vec<NleShotSegment> {
    let mut unique_paths: Vec<String> = Vec::new();
    for sp in source_paths {
        let clean = sp.trim().to_owned();
        if !clean.is_empty() && !unique_paths.contains(&clean) {
            unique_paths.push(clean);
        }
    }

    let per_file_cap = (24 / unique_paths.len().max(1)).clamp(5, 10);
    let mut shots: Vec<NleShotSegment> = Vec::new();
    for sp in unique_paths.into_iter().take(12) {
        let p = Path::new(&sp);
        if !p.is_file() {
            continue;
        }
        let stem = p
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("片段")
            .chars()
            .take(18)
            .collect::<String>();

        let src_work = p.file_name().and_then(|s| s.to_str()).map(str::to_owned);
        let probed_dims = probe_media(p).ok();
        let src_w = probed_dims.as_ref().and_then(|m| m.width);
        let src_h = probed_dims.as_ref().and_then(|m| m.height);

        if is_image_ext(p) {
            let img_metrics = compute_thumb_visual_metrics(p);
            shots.push(NleShotSegment {
                source_path: sp.clone(),
                in_sec: 0.0,
                out_sec: 4.0,
                duration_sec: 4.0,
                score: 0.72,
                energy: "calm".to_owned(),
                label: stem,
                summary: "静态图像镜头（适合抒情留白段）".to_owned(),
                thumb_path: Some(sp),
                source_work: src_work,
                width: src_w,
                height: src_h,
                score_source: "scene_detect_rule".to_owned(),
                shot_scale: None,
                focal_point: img_metrics.as_ref().map(|(_, fp)| fp.clone()),
                motion_direction: None,
                avg_luma: img_metrics.as_ref().map(|(luma, _)| *luma),
                phase: None,
            });
            continue;
        }

        let Ok((dur, _fps)) = crate::lapian_analyze::probe(ffmpeg, p) else {
            continue;
        };
        let cuts = crate::lapian_analyze::detect_cuts(ffmpeg, p, 0.25).unwrap_or_default();
        let raw_shots = crate::lapian_analyze::shots_from_cuts(&cuts, dur);
        let natural = normalize_natural_shots(&raw_shots, dur);
        if natural.is_empty() {
            continue;
        }

        let mut hasher = Sha256::new();
        hasher.update(sp.as_bytes());
        let file_hash = format!("{:x}", hasher.finalize());

        // 均摊每部素材候选配额，确保多素材混剪时每份素材都能进入 VLM 实景扫描
        let stride = if natural.len() > per_file_cap {
            (natural.len() as f64 / (per_file_cap as f64)).ceil() as usize
        } else {
            1
        };

        for (i, &(in_s, out_s)) in natural
            .iter()
            .step_by(stride.max(1))
            .take(per_file_cap)
            .enumerate()
        {
            if shots.len() >= 24 {
                break;
            }
            let overlaps_existing = shots.iter().any(|ex| {
                if ex.source_path != sp {
                    return false;
                }
                let inter = (ex.out_sec.min(out_s) - ex.in_sec.max(in_s)).max(0.0);
                let min_span = (ex.out_sec - ex.in_sec).min(out_s - in_s).max(0.01);
                inter / min_span > 0.6
            });
            if overlaps_existing {
                continue;
            }
            let span = (out_s - in_s).max(0.5);
            let mid = (in_s + span * 0.5).min((dur - 0.1).max(0.0));
            let thumb_file = thumbs_dir.join(format!("shot-{}-{}.jpg", &file_hash[..10], i));
            let thumb_ok = if thumb_file.is_file() {
                true
            } else {
                crate::lapian_analyze::grab_frame(ffmpeg, p, mid, &thumb_file)
            };
            let thumb_bytes = if thumb_ok {
                std::fs::metadata(&thumb_file).map(|m| m.len()).unwrap_or(0)
            } else {
                0
            };
            let likely_black = thumb_ok && thumb_bytes < 1800;

            let energy = if span < 1.6 {
                "intense"
            } else if span < 3.2 {
                "medium"
            } else {
                "calm"
            };
            let base_score: f64 = if likely_black {
                0.22
            } else if (1.0..=4.5).contains(&span) {
                0.80
            } else {
                0.73
            };
            let detail_bonus = ((thumb_bytes as f64 / 65000.0).min(0.12) * 100.0).round() / 100.0;

            let thumb_metrics = if thumb_ok {
                compute_thumb_visual_metrics(&thumb_file)
            } else {
                None
            };

            shots.push(NleShotSegment {
                source_path: sp.clone(),
                in_sec: in_s,
                out_sec: out_s,
                duration_sec: (span * 100.0).round() / 100.0,
                score: (base_score + if likely_black { 0.0 } else { detail_bonus })
                    .clamp(0.1, 0.99),
                energy: energy.to_owned(),
                label: format!("{stem} · 镜{}", i + 1),
                summary: if likely_black {
                    "疑似暗场/黑屏过场帧".to_owned()
                } else {
                    format!("自然镜 {in_s:.2}s–{out_s:.2}s（{span:.2}s）")
                },
                thumb_path: thumb_ok.then(|| thumb_file.to_string_lossy().into_owned()),
                source_work: src_work.clone(),
                width: src_w,
                height: src_h,
                score_source: "scene_detect_rule".to_owned(),
                shot_scale: None,
                focal_point: thumb_metrics.as_ref().map(|(_, fp)| fp.clone()),
                motion_direction: None,
                avg_luma: thumb_metrics.as_ref().map(|(luma, _)| *luma),
                phase: None,
            });
        }
    }
    shots
}

#[inline(never)]
fn score_shots_with_vlm(
    root: &Path,
    thumbs_dir: &Path,
    goal: &str,
    shots: &mut Vec<NleShotSegment>,
    notes: &mut Vec<String>,
) -> (bool, Option<String>) {
    let mut vlm_used = false;
    let mut vlm_model: Option<String> = None;

    let mut frame_paths: Vec<PathBuf> = Vec::new();
    let mut frame_shot_indices: Vec<usize> = Vec::new();
    let canonical_root = root.canonicalize().ok();
    for (idx, sh) in shots.iter().enumerate() {
        if frame_paths.len() >= 24 {
            break;
        }
        if sh.score < 0.3 {
            continue;
        }
        if let Some(tp) = sh.thumb_path.as_deref() {
            let path = PathBuf::from(tp);
            if path.is_file() {
                // chat_wire_messages 出于安全策略仅允许读取 root 内图片；若静图来自外部路径，先缩放转存进 thumbs_dir
                let vlm_path = if canonical_root
                    .as_ref()
                    .and_then(|cr| path.canonicalize().ok().map(|cp| cp.starts_with(cr)))
                    .unwrap_or(false)
                {
                    path
                } else if let Ok(img) = image::open(&path) {
                    let resized = img.resize(640, 360, image::imageops::FilterType::Triangle);
                    let cached = thumbs_dir.join(format!("vlm-img-{idx}.jpg"));
                    if resized.save(&cached).is_ok() {
                        cached
                    } else {
                        continue;
                    }
                } else {
                    continue;
                };
                frame_paths.push(vlm_path);
                frame_shot_indices.push(idx);
            }
        }
    }

    if !frame_paths.is_empty() {
        const VLM_BATCH_SIZE: usize = 4;
        let goal_text = if goal.trim().is_empty() {
            "挑选主体突出、情绪连贯的高光镜头用于音乐混剪"
        } else {
            goal.trim()
        };
        let mut batch_errors: Vec<String> = Vec::new();
        for (batch_idx, (paths_chunk, idx_chunk)) in frame_paths
            .chunks(VLM_BATCH_SIZE)
            .zip(frame_shot_indices.chunks(VLM_BATCH_SIZE))
            .enumerate()
        {
            if batch_idx > 0 {
                std::thread::sleep(std::time::Duration::from_millis(350));
            }
            let man_lines: Vec<String> = idx_chunk
                .iter()
                .enumerate()
                .map(|(pos, &shot_idx)| {
                    let sh = &shots[shot_idx];
                    format!(
                        "图{} (idx={}) | {:.2}s–{:.2}s ({:.2}s)",
                        pos, pos, sh.in_sec, sh.out_sec, sh.duration_sec
                    )
                })
                .collect();
            let max_local_idx = paths_chunk.len().saturating_sub(1);
            let prompt = format!(
                "你是动漫/视频混剪导演。下方第 {} 批共 {} 张附图按顺序严格对应下述本批候选自然镜（idx 仅填本批序号 0..{}）。\n创作目标：{}\n本批候选：\n{}\n\n请只依据画面真实内容逐镜评分并标注景别、运动趋势、叙事/季节阶段与焦点。\n⚠️ 仅淘汰明确违和/废镜（满足任一必须给 score <= 0.25）：\n1) 角色摔倒/趴地/躺地/惊恐夸张颜艺，或玄关木地板/客厅行李箱旁的滑稽搞笑打闹（必须 <= 0.20，绝不允许臆想成浪漫或季节场景）；\n2) 纯无人的白墙空门框/纯黑场/无主体的模糊过渡帧（必须 <= 0.25）。\n✨ 核心保留规则：凡人物在室外雪景、盛夏绿意/栏杆树影、阳光街道/樱花/海风中的深情凝视、低眉沉默、侧颜特写或背影（哪怕神情克制平静），均属纯爱高光镜头，请打 0.80~0.95 高分，并按 冬季冷调雪景=opening、过渡蓄势/深情特写=rising、盛夏绿荫/明亮晴空高潮=climax、夕阳或背影余韵=ending 标注 phase！\n只返回长度 {} 的标准 JSON 数组（idx 逐一填 0..{}，严禁照抄示例文字，不要夹带解释文本）：[ {{\"idx\":0,\"score\":0.91,\"energy\":\"intense\",\"phase\":\"opening\",\"shotScale\":\"CU\",\"motionDirection\":\"push\",\"focalPoint\":{{\"x\":0.46,\"y\":0.36}},\"label\":\"雪夜回眸\",\"summary\":\"具体画面主体与氛围\"}} ]，其中 energy 仅填 calm/medium/intense；phase 仅填 opening/rising/climax/ending；shotScale 仅填 WS/MS/CU/ECU；motionDirection 仅填 left/right/push/pull/static；focalPoint 为 0~1 主体中心坐标。",
                batch_idx + 1,
                paths_chunk.len(),
                max_local_idx,
                goal_text,
                man_lines.join("\n"),
                paths_chunk.len(),
                max_local_idx
            );
            let msgs = vec![ChatMessageInput {
                role: "user".to_owned(),
                content: prompt,
            }];
            let mut last_err: Option<String> = None;
            let mut batch_ok = false;
            for attempt in 0..2 {
                if attempt > 0 {
                    std::thread::sleep(std::time::Duration::from_millis(850));
                }
                match chat_complete_v2_blocking_with_images_and_tier(
                    root,
                    &msgs,
                    None,
                    None,
                    Some("balanced"),
                    Some(1600),
                    Some(0.2),
                    paths_chunk,
                ) {
                    Ok(resp) => {
                        vlm_model = Some(resp.model);
                        if apply_vlm_shot_scores_batch(&resp.content, shots, Some(idx_chunk)) {
                            vlm_used = true;
                            batch_ok = true;
                            last_err = None;
                            break;
                        }
                        last_err = Some(format!("第{}批 VLM 返回 JSON 未解析", batch_idx + 1));
                    }
                    Err(e) => {
                        last_err = Some(format!("第{}批 {}", batch_idx + 1, e));
                    }
                }
            }
            if !batch_ok {
                if let Some(err) = last_err {
                    append_nle_log(root, "WARN", "smart_cut_vlm", &err);
                    batch_errors.push(err);
                }
            }
        }
        if !batch_errors.is_empty() {
            let prefix = if vlm_used {
                "部分批次视觉打分未完成"
            } else {
                "视觉模型回退（已用 FFmpeg 自然镜与像素评分）"
            };
            notes.push(format!("{prefix}：{}", batch_errors.join("；")));
        }
    }

    (vlm_used, vlm_model)
}

#[inline(never)]
fn apply_jev_review_to_shots(root: &Path, shots: &mut [NleShotSegment]) -> bool {
    // 可选 JEV 100ms 级结构化排序/去冗复核（仅送自然镜摘要事实，绝不传原始音视频）
    let mut jev_used = false;
    let jev_items: Vec<crate::autocut::JevReviewItemInput> = shots
        .iter()
        .enumerate()
        .take(12)
        .map(|(idx, s)| crate::autocut::JevReviewItemInput {
            id: format!("shot-{idx}"),
            kind: "shot_candidate".to_owned(),
            start: s.in_sec,
            end: s.out_sec,
            reason: format!("{} · 能量={} · 评分={:.2}", s.label, s.energy, s.score),
            nearby_text: s.summary.clone(),
        })
        .collect();
    if !jev_items.is_empty() {
        let jev_res = crate::autocut::jev_review_suggestions(
            root,
            &crate::autocut::JevReviewRequest { items: jev_items },
        );
        if jev_res.source == "jev" {
            jev_used = true;
            for d in jev_res.decisions {
                if let Some(idx) =
                    d.id.strip_prefix("shot-")
                        .and_then(|s| s.parse::<usize>().ok())
                {
                    if let Some(sh) = shots.get_mut(idx) {
                        match d.decision.as_str() {
                            "keep" => sh.score = (sh.score + 0.08).clamp(0.1, 1.0),
                            "needs_review" => sh.score = (sh.score - 0.14).clamp(0.05, 1.0),
                            _ => {}
                        }
                    }
                }
            }
        }
    }
    jev_used
}

/// 基于 FFmpeg 镜头自然边界检测 + 每镜关键帧抽取 + 可选 VLM 看图打分 + 可选 JEV 节奏复核。
pub fn smart_cut_scan_blocking(
    root: &Path,
    req: &NleSmartCutScanRequest,
) -> Result<NleSmartCutScanResponse, String> {
    let ffmpeg = ffmpeg_path()?;
    let thumbs_dir = root.join("thumbs");
    std::fs::create_dir_all(&thumbs_dir).map_err(|e| format!("创建镜头缩略图目录失败：{e}"))?;

    let mut shots = collect_natural_shots_from_sources(&ffmpeg, &thumbs_dir, &req.source_paths);

    if shots.is_empty() {
        return Err("未能从所选素材中检测到有效视频或图像镜头".to_owned());
    }

    let mut notes: Vec<String> = Vec::new();
    let (vlm_used, vlm_model) = if req.use_vlm {
        score_shots_with_vlm(root, &thumbs_dir, &req.goal, &mut shots, &mut notes)
    } else {
        (false, None)
    };

    let jev_used = apply_jev_review_to_shots(root, &mut shots);

    let source = match (vlm_used, jev_used) {
        (true, true) => "vision+jev",
        (true, false) => "vision",
        (false, true) => "jev+scene_detect",
        (false, false) => "scene_detect_rule",
    }
    .to_owned();
    for sh in &mut shots {
        sh.score_source = source.clone();
    }

    Ok(NleSmartCutScanResponse {
        source,
        model: vlm_model,
        jev_used,
        shots,
        note: (!notes.is_empty()).then(|| notes.join("；")),
    })
}

pub(crate) fn parse_vlm_review_json(raw: &str) -> Option<(Option<String>, Vec<NleReviewFinding>)> {
    let cleaned = raw.trim();
    let start = cleaned.find('{')?;
    let end = cleaned.rfind('}')?;
    if end <= start {
        return None;
    }
    let val = serde_json::from_str::<serde_json::Value>(&cleaned[start..=end]).ok()?;
    let summary = val
        .get("summary")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(120).collect());
    let mut findings = Vec::new();
    if let Some(arr) = val.get("findings").and_then(|v| v.as_array()) {
        for item in arr.iter().take(5) {
            let Some(title) = item
                .get("title")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
            else {
                continue;
            };
            let sev_raw = item
                .get("severity")
                .and_then(|v| v.as_str())
                .unwrap_or("warn")
                .trim()
                .to_ascii_lowercase();
            let severity = match sev_raw.as_str() {
                "blocker" => "blocker",
                "info" => "info",
                _ => "warn",
            }
            .to_owned();
            let detail = item
                .get("detail")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .unwrap_or("")
                .chars()
                .take(160)
                .collect();
            let time_sec = item
                .get("timeSec")
                .and_then(|v| v.as_f64())
                .filter(|t| t.is_finite() && *t >= 0.0)
                .map(|t| (t * 100.0).round() / 100.0);
            let fix_prompt = item
                .get("fixPrompt")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| s.chars().take(120).collect());
            findings.push(NleReviewFinding {
                severity,
                title: title.chars().take(48).collect(),
                detail,
                time_sec,
                fix_prompt,
            });
        }
    }
    Some((summary, findings))
}

/// 从已渲染的成片 MP4 按叙事节点抽取最多 4 帧实景关键帧交给 VLM 进行画风一致性、主体与节奏实审。
pub fn review_rendered_video_blocking(
    root: &Path,
    req: &NleReviewVideoRequest,
) -> Result<NleReviewVideoResponse, String> {
    let mp4_path = Path::new(req.output_path.trim());
    if !mp4_path.is_file() {
        return Err(format!("找不到待审看成片：{}", mp4_path.display()));
    }
    let ffmpeg = ffmpeg_path()?;
    let probe = probe_media(mp4_path)?;
    let dur = probe.duration_sec.max(0.4);
    let max_frames = req.max_frames.unwrap_or(4).clamp(1, 4);

    let ratios: Vec<f64> = match max_frames {
        1 => vec![0.35],
        2 => vec![0.20, 0.72],
        3 => vec![0.12, 0.52, 0.86],
        _ => vec![0.10, 0.36, 0.58, 0.86],
    };
    let thumbs_dir = root.join("thumbs");
    std::fs::create_dir_all(&thumbs_dir).map_err(|e| format!("建审片抽帧目录失败：{e}"))?;

    let mut hasher = Sha256::new();
    hasher.update(req.output_path.as_bytes());
    if let Ok(meta) = std::fs::metadata(mp4_path) {
        hasher.update(meta.len().to_le_bytes());
    }
    let sig = format!("{:x}", hasher.finalize());

    let mut frame_paths = Vec::new();
    let mut frame_strs = Vec::new();
    let mut timestamps_sec = Vec::new();
    for (idx, r) in ratios.into_iter().enumerate() {
        let ts = ((dur * r).clamp(0.12, (dur - 0.12).max(0.12)) * 100.0).round() / 100.0;
        let out_jpg = thumbs_dir.join(format!("review-{}-{idx}.jpg", &sig[..10]));
        if crate::lapian_analyze::grab_frame(&ffmpeg, mp4_path, ts, &out_jpg) {
            timestamps_sec.push(ts);
            frame_strs.push(out_jpg.to_string_lossy().into_owned());
            frame_paths.push(out_jpg);
        }
    }

    if frame_paths.is_empty() {
        return Ok(NleReviewVideoResponse {
            source: "unavailable".to_owned(),
            model: None,
            inspected_frames: Vec::new(),
            timestamps_sec: Vec::new(),
            findings: Vec::new(),
            summary: None,
            note: Some("成片抽帧失败，无法进行视觉模型实审".to_owned()),
        });
    }

    let ts_desc = timestamps_sec
        .iter()
        .enumerate()
        .map(|(i, ts)| format!("图{}={:.2}s", i + 1, ts))
        .collect::<Vec<_>>()
        .join("，");
    let clip_ctx = if req.clip_summaries.is_empty() {
        "无附加分镜摘要".to_owned()
    } else {
        req.clip_summaries
            .iter()
            .take(12)
            .cloned()
            .collect::<Vec<_>>()
            .join("；")
    };
    let goal_text = if req.goal.trim().is_empty() {
        "检查成片画风一致性、主体构图、字幕无重叠与画面流畅度"
    } else {
        req.goal.trim()
    };

    let prompt = format!(
        "你是云章资深成片视觉审片官。下方 {} 张图是从最终导出 MP4 实拍截取的关键帧（时间点：{}；全长 {:.2}s）。\n创作目标：{}\n分镜线索：{}\n\n请只依据你**亲眼看到的图片内容**严格审片：\n1. 画风与人物/年代氛围是否连贯（是否存在明显跳戏、乱入搞笑风格或画风突变片段）；\n2. 是否存在黑边、截断、字幕与花字遮挡重叠、严重暗场/过曝、构图失衡；\n3. 整体视觉完成度如何。\n只返回 JSON 对象：{{\"summary\":\"一句话客观评价成片画风与视觉完成度\",\"findings\":[{{\"severity\":\"warn\",\"title\":\"具体视觉问题\",\"detail\":\"在哪一帧观察到什么缺陷\",\"timeSec\":13.9,\"fixPrompt\":\"可直接交由AI导演修正的指令\"}}]}}（若画面干净连贯无缺陷，findings 返回空数组 []，绝不捏造问题）。",
        frame_paths.len(),
        ts_desc,
        dur,
        goal_text,
        clip_ctx,
    );
    let msgs = vec![ChatMessageInput {
        role: "user".to_owned(),
        content: prompt,
    }];

    match chat_complete_v2_blocking_with_images_and_tier(
        root,
        &msgs,
        None,
        None,
        Some("balanced"),
        Some(1000),
        Some(0.2),
        &frame_paths,
    ) {
        Ok(resp) => {
            if let Some((summary, findings)) = parse_vlm_review_json(&resp.content) {
                Ok(NleReviewVideoResponse {
                    source: "vision".to_owned(),
                    model: Some(resp.model),
                    inspected_frames: frame_strs,
                    timestamps_sec,
                    findings,
                    summary,
                    note: None,
                })
            } else {
                Ok(NleReviewVideoResponse {
                    source: "unavailable".to_owned(),
                    model: Some(resp.model),
                    inspected_frames: frame_strs,
                    timestamps_sec,
                    findings: Vec::new(),
                    summary: None,
                    note: Some("视觉模型返回 JSON 未通过结构校验，内容审片维持未知".to_owned()),
                })
            }
        }
        Err(e) => Ok(NleReviewVideoResponse {
            source: "unavailable".to_owned(),
            model: None,
            inspected_frames: frame_strs,
            timestamps_sec,
            findings: Vec::new(),
            summary: None,
            note: Some(format!("视觉模型审片暂不可用（状态未知）：{e}")),
        }),
    }
}
