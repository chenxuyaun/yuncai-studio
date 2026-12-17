use super::*;

// ── 免版权在线音乐库检索与一键下载入轨（Openverse + Internet Archive） ──────

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NleMusicLibraryTrack {
    pub id: String,
    pub title: String,
    pub creator: String,
    pub duration_sec: Option<f64>,
    pub license: String,
    pub source: String,
    pub stream_url: String,
    pub detail_url: String,
    pub filetype: String,
    #[serde(default)]
    pub tags: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NleMusicSearchResponse {
    pub tracks: Vec<NleMusicLibraryTrack>,
    pub effective_query: String,
    pub warnings: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NleDownloadedMusicResult {
    pub source_path: String,
    pub label: String,
    pub duration_sec: f64,
    pub waveform_peaks: Vec<f32>,
}

pub(super) fn percent_encode_uri(input: &str) -> String {
    let mut out = String::with_capacity(input.len() * 2);
    for b in input.as_bytes() {
        let ch = *b as char;
        if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.' | '~') {
            out.push(ch);
        } else if ch == ' ' {
            out.push_str("%20");
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

pub fn expand_music_search_query(raw: &str) -> String {
    let clean = raw.trim();
    if clean.is_empty() {
        return "emotional piano".to_owned();
    }
    if clean.is_ascii() {
        return clean.to_owned();
    }
    let low = clean.to_ascii_lowercase();
    let mut tokens: Vec<&str> = Vec::new();
    let mappings: &[(&[&str], &[&str])] = &[
        (&["鸟之诗"], &["Tori", "no", "Uta"]),
        (&["麻枝准"], &["visual", "novel", "piano"]),
        (&["八音盒", "音乐盒", "风铃"], &["music", "box"]),
        (&["悲伤", "催泪", "虐", "伤感"], &["sad", "piano"]),
        (&["弦乐", "小提琴"], &["sad", "violin"]),
        (
            &["治愈", "温柔", "温暖", "日常"],
            &["warm", "gentle", "piano"],
        ),
        (&["日漫", "动漫", "二次元", "番剧"], &["anime", "piano"]),
        (&["纯爱", "恋", "浪漫", "甜蜜"], &["emotional", "piano"]),
        (
            &["鼓点", "踩点", "燃", "节奏", "快闪", "轻快"],
            &["upbeat", "beat"],
        ),
        (&["钢琴"], &["piano"]),
        (&["雨"], &["ambient", "rain"]),
    ];
    for (kws, en_words) in mappings {
        if kws.iter().any(|k| low.contains(k) || clean.contains(k)) {
            for w in *en_words {
                if !tokens.contains(w) {
                    tokens.push(w);
                }
            }
            break;
        }
    }
    if tokens.is_empty() {
        clean.to_owned()
    } else {
        tokens.truncate(3);
        tokens.join(" ")
    }
}

pub(super) fn parse_archive_length_secs(raw: &str) -> Option<f64> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(sec) = trimmed.parse::<f64>() {
        return Some(sec).filter(|s| *s > 0.5 && *s < 7200.0);
    }
    let parts: Vec<f64> = trimmed
        .split(':')
        .filter_map(|p| p.trim().parse::<f64>().ok())
        .collect();
    match parts.as_slice() {
        [m, s] => Some(m * 60.0 + s).filter(|v| *v > 0.5),
        [h, m, s] => Some(h * 3600.0 + m * 60.0 + s).filter(|v| *v > 0.5),
        _ => None,
    }
}

pub fn parse_openverse_audio_response(body: &serde_json::Value) -> Vec<NleMusicLibraryTrack> {
    let Some(arr) = body.get("results").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in arr {
        let stream_url = item
            .get("url")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim();
        if !stream_url.starts_with("http") {
            continue;
        }
        let id = item
            .get("id")
            .and_then(|v| v.as_str())
            .unwrap_or(stream_url)
            .to_owned();
        let title = item
            .get("title")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("未命名曲目")
            .to_owned();
        let creator = item
            .get("creator")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("Openverse 创作者")
            .to_owned();
        let duration_sec = item
            .get("duration")
            .and_then(|v| v.as_f64())
            .map(|ms| (ms / 1000.0 * 10.0).round() / 10.0)
            .filter(|d| *d > 1.0);
        let license = item
            .get("license")
            .and_then(|v| v.as_str())
            .map(|l| format!("CC {}", l.to_ascii_uppercase()))
            .unwrap_or_else(|| "CC".to_owned());
        let src_tag = item
            .get("source")
            .and_then(|v| v.as_str())
            .unwrap_or("openverse");
        let filetype = item
            .get("filetype")
            .and_then(|v| v.as_str())
            .unwrap_or("mp3")
            .to_owned();
        let detail_url = item
            .get("foreign_landing_url")
            .and_then(|v| v.as_str())
            .unwrap_or(stream_url)
            .to_owned();
        let tags = item
            .get("tags")
            .and_then(|v| v.as_array())
            .map(|ts| {
                ts.iter()
                    .filter_map(|t| t.get("name").and_then(|n| n.as_str()).map(str::to_owned))
                    .take(4)
                    .collect()
            })
            .unwrap_or_default();

        out.push(NleMusicLibraryTrack {
            id: format!("ov-{id}"),
            title,
            creator,
            duration_sec,
            license,
            source: format!("openverse:{src_tag}"),
            stream_url: stream_url.to_owned(),
            detail_url,
            filetype,
            tags,
        });
    }
    out
}

pub(super) fn search_openverse_music(
    query: &str,
    page: u32,
) -> Result<Vec<NleMusicLibraryTrack>, String> {
    let url = format!(
        "https://api.openverse.org/v1/audio/?q={}&page_size=24&page={}",
        percent_encode_uri(query),
        page.max(1)
    );
    let resp = ureq::get(&url)
        .set("User-Agent", "YunCaiStudio/0.1 (https://yuncai.site)")
        .set("Accept", "application/json")
        .timeout(Duration::from_secs(8))
        .call()
        .map_err(|e| format!("Openverse 检索失败：{e}"))?;
    let body: serde_json::Value = resp
        .into_json()
        .map_err(|e| format!("解析 Openverse 响应失败：{e}"))?;
    Ok(parse_openverse_audio_response(&body))
}

pub(super) fn wants_sfx_query(raw: &str) -> bool {
    let low = raw.trim().to_ascii_lowercase();
    [
        "sfx",
        "音效",
        "sound effect",
        "foley",
        "whoosh",
        "boom",
        "ding",
        "pop",
    ]
    .iter()
    .any(|k| low.contains(k) || raw.contains(k))
}

pub(super) fn is_low_quality_sfx_track(track: &NleMusicLibraryTrack) -> bool {
    let low_title = track.title.to_ascii_lowercase();
    let junk_words = [
        "sound effect",
        "foley",
        "doorbell",
        "alarm",
        "beep",
        "click",
        "siren",
        "footstep",
        "gunshot",
        "explosion",
        "white noise",
        "sfx",
    ];
    if junk_words.iter().any(|w| low_title.contains(w)) {
        return true;
    }
    track.tags.iter().any(|t| {
        let lt = t.to_ascii_lowercase();
        lt == "sfx" || lt == "sound-effect" || lt == "foley" || lt == "noise"
    })
}

pub fn filter_and_rank_music_tracks(
    tracks: Vec<NleMusicLibraryTrack>,
    wants_sfx: bool,
) -> Vec<NleMusicLibraryTrack> {
    let mut filtered: Vec<NleMusicLibraryTrack> = if wants_sfx {
        tracks
    } else {
        tracks
            .into_iter()
            .filter(|t| {
                if is_low_quality_sfx_track(t) {
                    return false;
                }
                match t.duration_sec {
                    Some(d) => d >= 18.0,
                    None => !t.source.contains("freesound"),
                }
            })
            .collect()
    };

    let mut seen = std::collections::HashSet::new();
    filtered.retain(|t| seen.insert(t.stream_url.clone()));

    let score_of = |t: &NleMusicLibraryTrack| -> i32 {
        let mut s = 0i32;
        if t.source.contains("jamendo") {
            s += 40;
        } else if t.source == "archive.org" {
            s += 22;
        }
        if let Some(d) = t.duration_sec {
            if d >= 60.0 {
                s += 30;
            } else if d >= 30.0 {
                s += 20;
            } else if d >= 18.0 {
                s += 8;
            }
        }
        if t.source.contains("freesound") && !wants_sfx {
            s -= 12;
        }
        s
    };

    filtered.sort_by_key(|b| std::cmp::Reverse(score_of(b)));
    filtered
}

pub(super) fn search_archive_music(
    query: &str,
    page: u32,
) -> Result<Vec<NleMusicLibraryTrack>, String> {
    let lucene_q = format!(
        "mediatype:audio AND format:\"VBR MP3\" AND licenseurl:*creativecommons* AND ({})",
        query
    );
    let url = format!(
        "https://archive.org/advancedsearch.php?q={}&fl[]=identifier&fl[]=title&fl[]=creator&fl[]=licenseurl&rows=5&page={}&output=json",
        percent_encode_uri(&lucene_q),
        page.max(1)
    );
    let resp = ureq::get(&url)
        .set("User-Agent", "YunCaiStudio/0.1 (https://yuncai.site)")
        .set("Accept", "application/json")
        .timeout(Duration::from_secs(8))
        .call()
        .map_err(|e| format!("Archive 检索失败：{e}"))?;
    let body: serde_json::Value = resp
        .into_json()
        .map_err(|e| format!("解析 Archive 响应失败：{e}"))?;
    let Some(docs) = body.pointer("/response/docs").and_then(|v| v.as_array()) else {
        return Ok(Vec::new());
    };

    let mut out = Vec::new();
    for doc in docs.iter().take(4) {
        let Some(ident) = doc.get("identifier").and_then(|v| v.as_str()) else {
            continue;
        };
        let album_title = doc
            .get("title")
            .and_then(|v| v.as_str())
            .unwrap_or(ident)
            .trim();
        let creator = doc
            .get("creator")
            .and_then(|v| {
                v.as_str().or_else(|| {
                    v.as_array()
                        .and_then(|a| a.first())
                        .and_then(|x| x.as_str())
                })
            })
            .unwrap_or("Internet Archive")
            .trim()
            .to_owned();
        let meta_url = format!(
            "https://archive.org/metadata/{}/files",
            percent_encode_uri(ident)
        );
        let Ok(meta_resp) = ureq::get(&meta_url)
            .set("User-Agent", "YunCaiStudio/0.1 (https://yuncai.site)")
            .timeout(Duration::from_secs(5))
            .call()
        else {
            continue;
        };
        let Ok(meta_val) = meta_resp.into_json::<serde_json::Value>() else {
            continue;
        };
        let Some(files) = meta_val.get("result").and_then(|v| v.as_array()) else {
            continue;
        };
        let mut per_item = 0usize;
        for f in files {
            if per_item >= 3 || out.len() >= 12 {
                break;
            }
            let name = f.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let low_name = name.to_ascii_lowercase();
            let fmt = f.get("format").and_then(|v| v.as_str()).unwrap_or("");
            if !low_name.ends_with(".mp3") || low_name.ends_with("_64kb.mp3") {
                continue;
            }
            if !fmt.is_empty() && !fmt.to_ascii_uppercase().contains("MP3") {
                continue;
            }
            let encoded_file = name
                .split('/')
                .map(percent_encode_uri)
                .collect::<Vec<_>>()
                .join("/");
            let stream_url = format!("https://archive.org/download/{ident}/{encoded_file}");
            let track_title = f
                .get("title")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|t| format!("{t} · {album_title}"))
                .unwrap_or_else(|| {
                    let stem = name
                        .rsplit('/')
                        .next()
                        .unwrap_or(name)
                        .trim_end_matches(".mp3");
                    format!("{stem} · {album_title}")
                });
            let duration_sec = f
                .get("length")
                .and_then(|v| v.as_str())
                .and_then(parse_archive_length_secs);
            out.push(NleMusicLibraryTrack {
                id: format!("ia-{ident}-{per_item}"),
                title: track_title.chars().take(72).collect(),
                creator: creator.clone(),
                duration_sec,
                license: "CC".to_owned(),
                source: "archive.org".to_owned(),
                stream_url,
                detail_url: format!("https://archive.org/details/{ident}"),
                filetype: "mp3".to_owned(),
                tags: vec!["archive".to_owned()],
            });
            per_item += 1;
        }
    }
    Ok(out)
}

pub fn search_music_library_blocking(
    query: &str,
    source: Option<&str>,
    page: Option<u32>,
) -> Result<NleMusicSearchResponse, String> {
    let mut effective_query = expand_music_search_query(query);
    let pg = page.unwrap_or(1).max(1);
    let src_mode = source.unwrap_or("all").trim().to_ascii_lowercase();

    let run_query = |q: &str| -> (Vec<NleMusicLibraryTrack>, Vec<String>) {
        let mut found: Vec<NleMusicLibraryTrack> = Vec::new();
        let mut warns: Vec<String> = Vec::new();
        if src_mode == "all" || src_mode == "openverse" {
            match search_openverse_music(q, pg) {
                Ok(items) => found.extend(items),
                Err(err) => warns.push(err),
            }
        }
        if src_mode == "all" || src_mode == "archive" {
            match search_archive_music(q, pg) {
                Ok(items) => found.extend(items),
                Err(err) => warns.push(err),
            }
        }
        (found, warns)
    };

    let (mut tracks, mut warnings) = run_query(&effective_query);

    // Broaden generic mood/instrument queries when overly narrow, without distorting song titles.
    if tracks.is_empty() {
        let words: Vec<&str> = effective_query.split_whitespace().collect();
        if words.len() > 1
            && matches!(
                words.last().copied(),
                Some("piano" | "violin" | "beat" | "rain")
            )
        {
            let fallback_q = words.last().copied().unwrap_or("piano");
            let (fb_tracks, fb_warns) = run_query(fallback_q);
            if !fb_tracks.is_empty() {
                tracks = fb_tracks;
                effective_query = fallback_q.to_owned();
            }
            warnings.extend(fb_warns);
        }
    }

    let wants_sfx = wants_sfx_query(query);
    let tracks = filter_and_rank_music_tracks(tracks, wants_sfx);

    if tracks.is_empty() && !warnings.is_empty() {
        return Err(warnings.join("；"));
    }

    Ok(NleMusicSearchResponse {
        tracks,
        effective_query,
        warnings,
    })
}

pub fn download_music_track_blocking(
    root: &Path,
    url: &str,
    title: Option<&str>,
) -> Result<NleDownloadedMusicResult, String> {
    use std::io::Read as _;
    let clean_url = url.trim();
    yz_kernel::validate_credential_url(clean_url, false)?;

    let low_url = clean_url.to_ascii_lowercase();
    let guess_ext = if low_url.contains(".wav") {
        "wav"
    } else if low_url.contains(".ogg") {
        "ogg"
    } else if low_url.contains(".m4a") {
        "m4a"
    } else {
        "mp3"
    };

    let mut hasher = Sha256::new();
    hasher.update(clean_url.as_bytes());
    let key = format!("{:x}", hasher.finalize());

    let dir = root.join("music-exports");
    std::fs::create_dir_all(&dir).map_err(|e| format!("建配乐输出目录失败：{e}"))?;

    // Reuse cached file on disk when already downloaded for this URL.
    let cached_path = ["mp3", "wav", "ogg", "m4a"]
        .iter()
        .map(|e| dir.join(format!("lib-{}.{e}", &key[..12])))
        .find(|p| p.metadata().map(|m| m.len() >= 1024).unwrap_or(false));

    let out_path = if let Some(existing) = cached_path {
        existing
    } else {
        let resp = ureq::get(clean_url)
            .set("User-Agent", "YunCaiStudio/0.1 (https://yuncai.site)")
            .timeout(Duration::from_secs(45))
            .call()
            .map_err(|e| format!("下载在线配乐失败：{e}"))?;

        let ctype = resp
            .header("Content-Type")
            .unwrap_or("")
            .to_ascii_lowercase();
        let ext = if guess_ext != "mp3" {
            guess_ext
        } else if ctype.contains("wav") {
            "wav"
        } else if ctype.contains("ogg") {
            "ogg"
        } else if ctype.contains("mp4") || ctype.contains("aac") {
            "m4a"
        } else {
            "mp3"
        };

        const MAX_AUDIO_BYTES: usize = 32 * 1024 * 1024;
        let mut buf = Vec::new();
        let mut reader = resp.into_reader().take((MAX_AUDIO_BYTES + 1) as u64);
        reader
            .read_to_end(&mut buf)
            .map_err(|e| format!("读取在线音频流失败：{e}"))?;
        if buf.len() > MAX_AUDIO_BYTES {
            return Err("在线音频超过 32MB 上限，请选择更短的配乐片段".to_owned());
        }
        if buf.len() < 1024 {
            return Err("下载到的音频文件过小或无效，请换一首重试".to_owned());
        }

        let target = dir.join(format!("lib-{}.{ext}", &key[..12]));
        std::fs::write(&target, &buf).map_err(|e| format!("保存配乐文件失败：{e}"))?;
        target
    };

    let path_str = out_path.to_string_lossy().into_owned();
    let ffprobe_bin = ffprobe_path().ok();
    let duration_sec = probe_audio_duration(ffprobe_bin.as_deref(), &out_path).unwrap_or(24.0);
    let waveform_peaks = extract_audio_peaks(root, &path_str, Some(96)).unwrap_or_default();
    let label = title
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("在线配乐")
        .chars()
        .take(36)
        .collect();

    Ok(NleDownloadedMusicResult {
        source_path: path_str,
        label,
        duration_sec,
        waveform_peaks,
    })
}
