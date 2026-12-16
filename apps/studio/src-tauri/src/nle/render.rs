use super::*;

pub fn nle_target_dimensions(
    ratio: &str,
    first_probe_w: Option<u32>,
    first_probe_h: Option<u32>,
) -> (u32, u32) {
    let even = |v: u32| (v.max(320).min(1920)) & !1;
    match ratio.trim() {
        "9:16" => (720, 1280),
        "1:1" => (1080, 1080),
        "16:9" => (1280, 720),
        _ => match (first_probe_w, first_probe_h) {
            (Some(w), Some(h)) if w > 0 && h > 0 => (even(w), even(h)),
            _ => (1280, 720),
        },
    }
}

pub(super) fn ass_time(sec: f64) -> String {
    let clamped = sec.max(0.0);
    let total_cs = (clamped * 100.0).round() as u64;
    let h = total_cs / 360_000;
    let m = (total_cs / 6_000) % 60;
    let s = (total_cs / 100) % 60;
    let cs = total_cs % 100;
    format!("{h}:{m:02}:{s:02}.{cs:02}")
}

pub(super) fn escape_ass_text(raw: &str) -> String {
    raw.replace('\r', "")
        .replace('\n', "\\N")
        .replace('{', "｛")
        .replace('}', "｝")
}

/// 生成支持样式预设与词级 `\k` 动态卡拉OK高亮的 ASS 字幕。
pub fn hex_to_ass_color(raw: Option<&str>, default_hex: &str) -> String {
    let s = raw.unwrap_or(default_hex).trim().trim_start_matches('#');
    if s.len() == 6 && s.chars().all(|c| c.is_ascii_hexdigit()) {
        let r = &s[0..2];
        let g = &s[2..4];
        let b = &s[4..6];
        return format!("&H00{b}{g}{r}");
    }
    let d = default_hex.trim().trim_start_matches('#');
    format!("&H00{}{}{}", &d[4..6], &d[2..4], &d[0..2])
}

pub(super) fn build_nle_ass_subtitles_and_texts(
    cues: &[NleSubtitleCueInput],
    include_subtitles: bool,
    preset: &str,
    overlays: &[NleOverlayInput],
    width: u32,
    height: u32,
) -> Option<String> {
    let mut text_events: Vec<String> = Vec::new();
    for ov in overlays {
        if ov.media_type != "text" {
            continue;
        }
        let body_raw = ov.text.as_deref().unwrap_or("").trim();
        if body_raw.is_empty() || ov.duration_sec <= 0.05 {
            continue;
        }
        let st = ov.timeline_start.max(0.0);
        let en = st + ov.duration_sec.max(0.2);
        let px = ((width as f64) * ov.x.clamp(0.05, 0.95)).round() as u32;
        let py = ((height as f64) * ov.y.clamp(0.05, 0.95)).round() as u32;
        let fs = (ov.font_size.unwrap_or(28.0) * (width.min(height) as f64 / 720.0))
            .round()
            .clamp(16.0, 64.0) as u32;
        let tc = hex_to_ass_color(ov.text_color.as_deref(), "FFFFFF");
        let bc = hex_to_ass_color(ov.bg_color.as_deref(), "17191D");
        let alpha_val = ((1.0 - ov.opacity.clamp(0.05, 1.0)) * 255.0).round() as u8;
        let body = escape_ass_text(body_raw);
        let style_kind = ov.text_style.as_deref().unwrap_or("headline");
        let is_float = matches!(style_kind, "headline" | "clean" | "kinetic");
        let (style_name, tag) = if is_float {
            (
                "TextFloat",
                format!(
                    "{{\\an5\\pos({px},{py})\\fs{fs}\\fsp3\\1c{tc}\\3c&H000F141E&\\4c&H00080B10&\\bord2.2\\shad2.5\\alpha&H{alpha_val:02X}&\\fad(90,120)}}"
                ),
            )
        } else {
            (
                "TextBox",
                format!(
                    "{{\\an5\\pos({px},{py})\\fs{fs}\\1c{tc}\\3c{bc}\\4c{bc}\\3a&H28&\\alpha&H{alpha_val:02X}&\\fad(50,70)}}"
                ),
            )
        };
        text_events.push(format!(
            "Dialogue: 1,{},{},{style_name},,0,0,0,,{tag}{body}",
            ass_time(st),
            ass_time(en),
        ));
    }

    let base_subs = if include_subtitles {
        build_nle_ass_subtitles(cues, preset, width, height)
    } else {
        None
    };

    if text_events.is_empty() {
        return base_subs;
    }

    let overlay_styles = concat!(
        "Style: TextBox,Microsoft YaHei,28,&H00FFFFFF,&H00FFFFFF,&H0017191D,&H0017191D,-1,0,0,0,100,100,2,0,3,6,0,5,20,20,20,1\n",
        "Style: TextFloat,Microsoft YaHei,36,&H00FFFFFF,&H00FFFFFF,&H000F141E,&H88080B10,-1,0,0,0,100,100,3,0,1,2.2,2.5,5,24,24,24,1\n"
    );

    if let Some(mut ass) = base_subs {
        ass = ass.replace(
            "Style: Default,",
            &format!("{overlay_styles}Style: Default,"),
        );
        ass.push_str(&text_events.join("\n"));
        ass.push('\n');
        Some(ass)
    } else {
        Some(format!(
            "[Script Info]\nScriptType: v4.00+\nPlayResX: {width}\nPlayResY: {height}\nWrapStyle: 0\nScaledBorderAndShadow: yes\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n{overlay_styles}\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n{}\n",
            text_events.join("\n")
        ))
    }
}

pub(super) fn build_nle_ass_subtitles(
    cues: &[NleSubtitleCueInput],
    preset: &str,
    width: u32,
    height: u32,
) -> Option<String> {
    if cues.is_empty() || preset == "none" {
        return None;
    }
    let is_portrait = height > width;
    let min_edge = width.min(height) as f64;
    let font_size = match preset {
        "douyin" => (min_edge * 0.052).round().clamp(24.0, 58.0) as u32,
        "xhs" => (min_edge * 0.046).round().clamp(22.0, 52.0) as u32,
        "editorial" => (min_edge * 0.036).round().clamp(18.0, 38.0) as u32,
        _ => (min_edge * 0.042).round().clamp(20.0, 48.0) as u32,
    };
    let margin_v = match (preset, is_portrait) {
        ("douyin", true) => ((height as f64) * 0.20).round() as u32,
        ("xhs", true) => ((height as f64) * 0.16).round() as u32,
        ("editorial", true) => ((height as f64) * 0.042).round() as u32,
        ("editorial", false) => ((height as f64) * 0.05).round() as u32,
        (_, true) => ((height as f64) * 0.14).round() as u32,
        (_, false) => ((height as f64) * 0.08).round() as u32,
    };
    let margin_h = ((width as f64) * 0.08).round() as u32;
    let usable_w = ((width as f64) - (margin_h as f64) * 2.0).max(200.0);
    let max_line_units = (usable_w / ((font_size as f64) * 1.12))
        .floor()
        .clamp(11.0, 26.0);

    let char_units = |ch: char| -> f64 { if ch.is_ascii() { 0.55 } else { 1.0 } };
    let str_units = |s: &str| -> f64 { s.chars().map(char_units).sum() };
    let wrap_plain_cjk = |raw: &str| -> String {
        let chars: Vec<char> = raw.chars().collect();
        let mut out = String::with_capacity(raw.len() + 16);
        let mut line_u = 0.0_f64;
        for (i, &ch) in chars.iter().enumerate() {
            if ch == '\n' {
                out.push_str("\\N");
                line_u = 0.0;
                continue;
            }
            if ch == '\r' {
                continue;
            }
            let u = char_units(ch);
            if line_u > 0.0 && line_u + u > max_line_units {
                out.push_str("\\N");
                line_u = 0.0;
            }
            out.push_str(&escape_ass_text(&ch.to_string()));
            line_u += u;
            let is_pause_punct = matches!(ch, '，' | '、' | '。' | '！' | '？' | '；' | '：');
            if is_pause_punct && line_u >= max_line_units * 0.65 && i + 1 < chars.len() {
                out.push_str("\\N");
                line_u = 0.0;
            }
        }
        out
    };

    // 词级卡拉OK：PrimaryColour 为已读亮色，SecondaryColour 为待读底色
    let (primary, secondary, outline, outline_w, shadow, anim_tag) = match preset {
        "xhs" => (
            "&H006BB8FF",
            "&H00FFFFFF",
            "&H5016181C",
            2,
            3,
            "{\\fad(100,80)}",
        ),
        "cinema" => (
            "&H008CE0FF",
            "&H00F0F4F7",
            "&H40101216",
            2,
            2,
            "{\\fad(140,120)}",
        ),
        "editorial" => (
            "&H008CD2FF",
            "&H00FFFFFF",
            "&H35121418",
            2,
            2,
            "{\\fad(90,80)}",
        ),
        "classic" => ("&H00FFFFFF", "&H00FFFFFF", "&H00111318", 2, 1, ""),
        _ => (
            "&H004CD4FF",
            "&H00FFFFFF",
            "&H20121418",
            3,
            3,
            "{\\fad(60,60)\\fscx96\\fscy96\\t(0,100,\\fscx100\\fscy100)}",
        ),
    };

    let mut events = Vec::with_capacity(cues.len());
    for cue in cues {
        let text = cue.text.trim();
        if text.is_empty() || cue.end <= cue.start + 0.02 {
            continue;
        }
        let body = if !cue.words.is_empty() {
            let mut k_buf = String::new();
            let mut cursor = cue.start;
            let mut line_u = 0.0_f64;
            for (wi, w) in cue.words.iter().enumerate() {
                let ws = w.start.max(cursor);
                let gap_cs = ((ws - cursor).max(0.0) * 100.0).round() as u32;
                if gap_cs > 0 {
                    k_buf.push_str(&format!("{{\\k{gap_cs}}}"));
                }
                let dur_cs = ((w.end - ws).max(0.04) * 100.0).round() as u32;
                let w_units = str_units(&w.word);
                if line_u > 0.0 && line_u + w_units > max_line_units {
                    k_buf.push_str("\\N");
                    line_u = 0.0;
                }
                if w_units > max_line_units {
                    k_buf.push_str(&format!("{{\\kf{dur_cs}}}{}", wrap_plain_cjk(&w.word)));
                    line_u = str_units(&w.word) % max_line_units;
                } else {
                    k_buf.push_str(&format!("{{\\kf{dur_cs}}}{}", escape_ass_text(&w.word)));
                    line_u += w_units;
                    if let Some(last_ch) = w.word.chars().last() {
                        let is_pause =
                            matches!(last_ch, '，' | '、' | '。' | '！' | '？' | '；' | '：');
                        if is_pause && line_u >= max_line_units * 0.65 && wi + 1 < cue.words.len() {
                            k_buf.push_str("\\N");
                            line_u = 0.0;
                        }
                    }
                }
                cursor = w.end.max(ws);
            }
            if !anim_tag.is_empty() {
                format!("{anim_tag}{k_buf}")
            } else {
                k_buf
            }
        } else {
            let escaped = wrap_plain_cjk(text);
            if !anim_tag.is_empty() {
                format!("{anim_tag}{{\\c{secondary}}}{escaped}")
            } else {
                escaped
            }
        };
        events.push(format!(
            "Dialogue: 0,{},{},Default,,0,0,0,,{body}",
            ass_time(cue.start),
            ass_time(cue.end),
        ));
    }

    if events.is_empty() {
        return None;
    }

    Some(format!(
        "[Script Info]\nScriptType: v4.00+\nPlayResX: {width}\nPlayResY: {height}\nWrapStyle: 0\nScaledBorderAndShadow: yes\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Default,Microsoft YaHei,{font_size},{primary},{secondary},{outline},&H60000000,-1,0,0,0,100,100,1,0,1,{outline_w},{shadow},2,{margin_h},{margin_h},{margin_v},1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n{}\n",
        events.join("\n")
    ))
}

pub(super) fn atempo_chain(speed: f64) -> String {
    let s = speed.clamp(0.5, 2.0);
    if (s - 1.0).abs() < 0.01 {
        return String::new();
    }
    format!(",atempo={s:.3}")
}

pub(super) fn clip_color_filter_chain(clip: &NleVideoClipInput) -> String {
    let b = clip.brightness.unwrap_or(0.0).clamp(-0.35, 0.35);
    let mut c = clip.contrast.unwrap_or(1.0).clamp(0.5, 1.8);
    let mut s = clip.saturation.unwrap_or(1.0).clamp(0.0, 2.2);
    let mut balance = "";
    match clip.color_preset.as_deref().unwrap_or("none") {
        "warm_film" => {
            s *= 1.1;
            c *= 1.06;
            balance = ",colorbalance=rs=0.06:gs=0.02:bs=-0.05";
        }
        "cool_tech" => {
            c *= 1.1;
            s *= 0.92;
            balance = ",colorbalance=rs=-0.04:gs=0.0:bs=0.06";
        }
        "vivid" => {
            s *= 1.28;
            c *= 1.08;
        }
        "bw" => {
            s = 0.0;
            c *= 1.15;
        }
        _ => {}
    }
    let eq_changed = b.abs() > 0.005 || (c - 1.0).abs() > 0.005 || (s - 1.0).abs() > 0.005;
    if !eq_changed && balance.is_empty() {
        String::new()
    } else {
        format!(",eq=brightness={b:.3}:contrast={c:.3}:saturation={s:.3}{balance}")
    }
}

pub(super) fn build_clip_spatial_stage(
    in_tag: &str,
    idx: usize,
    clip: &NleVideoClipInput,
    width: u32,
    height: u32,
    parts: &mut Vec<String>,
) -> String {
    let scale_fac = clip.scale.unwrap_or(1.0).clamp(0.5, 2.5);
    let ox_pct = clip.offset_x.unwrap_or(0.0).clamp(-0.5, 0.5);
    let oy_pct = clip.offset_y.unwrap_or(0.0).clamp(-0.5, 0.5);
    let has_transform =
        (scale_fac - 1.0).abs() > 0.01 || ox_pct.abs() > 0.005 || oy_pct.abs() > 0.005;

    let is_blur = clip.fit == "blur_fill";
    let is_contain = clip.fit == "contain";

    if !is_blur && !has_transform {
        let ratio_mode = if is_contain { "decrease" } else { "increase" };
        let fit_chain = if is_contain {
            format!("pad={width}:{height}:(ow-iw)/2:(oh-ih)/2:color=0x111318")
        } else {
            format!("crop={width}:{height}")
        };
        let out_tag = format!("[fit{idx}]");
        parts.push(format!(
            "{in_tag}scale={width}:{height}:force_original_aspect_ratio={ratio_mode}:flags=lanczos,{fit_chain},setsar=1{out_tag}"
        ));
        return out_tag;
    }

    let bg_tag = format!("[bgraw{idx}]");
    let fg_tag = format!("[fgraw{idx}]");
    parts.push(format!("{in_tag}split=2{bg_tag}{fg_tag}"));

    let bg_ready = format!("[bgb{idx}]");
    if is_blur {
        let blur_r = (width.min(height) / 18).clamp(4, 24);
        parts.push(format!(
            "{bg_tag}scale={width}:{height}:force_original_aspect_ratio=increase:flags=lanczos,crop={width}:{height},boxblur={blur_r}:3,eq=brightness=-0.08,setsar=1{bg_ready}"
        ));
    } else {
        parts.push(format!(
            "{bg_tag}scale={width}:{height}:force_original_aspect_ratio=increase:flags=lanczos,crop={width}:{height},drawbox=x=0:y=0:w=iw:h=ih:color=0x111318:t=fill,setsar=1{bg_ready}"
        ));
    }

    let fg_w = (((width as f64 * scale_fac).round() as u32)
        .max(16)
        .min(width * 3))
        & !1;
    let fg_h = (((height as f64 * scale_fac).round() as u32)
        .max(16)
        .min(height * 3))
        & !1;
    let fg_ratio_mode = if is_blur || is_contain {
        "decrease"
    } else {
        "increase"
    };
    let fg_ready = format!("[fgs{idx}]");
    parts.push(format!(
        "{fg_tag}scale={fg_w}:{fg_h}:force_original_aspect_ratio={fg_ratio_mode}:flags=lanczos,setsar=1{fg_ready}"
    ));

    let ox_px = (ox_pct * width as f64).round();
    let oy_px = (oy_pct * height as f64).round();
    let out_tag = format!("[fit{idx}]");
    parts.push(format!(
        "{bg_ready}{fg_ready}overlay=(W-w)/2+({ox_px:.0}):(H-h)/2+({oy_px:.0}){out_tag}"
    ));
    out_tag
}

#[inline(never)]
#[allow(clippy::too_many_arguments)]
fn append_nle_split_companion_stage(
    clip: &NleVideoClipInput,
    idx: usize,
    main_in: usize,
    input_idx: &mut usize,
    fit_tag: &str,
    pre_impact_tag: &str,
    eq_chain: &str,
    out_dur: f64,
    width: u32,
    height: u32,
    fps: u32,
    parts: &mut Vec<String>,
) {
    let comp_in = main_in + 1;
    *input_idx += 1;
    let third_in_opt = if has_third_split_clip(clip) {
        let ti = comp_in + 1;
        *input_idx += 1;
        Some(ti)
    } else {
        None
    };
    let comp_start = clip.companion_source_start.unwrap_or(0.0).max(0.0);
    let comp_end = clip
        .companion_source_end
        .unwrap_or(comp_start + out_dur)
        .max(comp_start + 0.1);
    let comp_span = (comp_end - comp_start).max(0.1);
    let comp_speed = (comp_span / out_dur).clamp(0.5, 2.0);
    let comp_eq = clip_color_filter_chain(&NleVideoClipInput {
        color_preset: clip.companion_color_preset.clone(),
        ..Default::default()
    });
    let main_sp = format!("[spmain{idx}]");
    let comp_sp = format!("[spcomp{idx}]");
    parts.push(format!(
        "{fit_tag}fps={fps},tpad=stop_mode=clone:stop_duration=1.0,trim=duration={out_dur:.3},setpts=PTS-STARTPTS,unsharp=3:3:0.30:3:3:0.0{eq_chain},setsar=1{main_sp}"
    ));
    parts.push(format!(
        "[{comp_in}:v]trim=start={comp_start:.3}:end={comp_end:.3},setpts=(PTS-STARTPTS)/{comp_speed:.4},scale={width}:{height}:force_original_aspect_ratio=increase:flags=lanczos,crop={width}:{height},fps={fps},tpad=stop_mode=clone:stop_duration=1.0,trim=duration={out_dur:.3},setpts=PTS-STARTPTS{comp_eq},setsar=1{comp_sp}"
    ));
    let slide_d = (out_dur * 0.35).clamp(0.22, 0.42);
    match clip.split_mode.as_deref().unwrap_or("diag_slash") {
        "split_tb" => {
            let gap = 8_u32;
            let h_half = ((height.saturating_sub(gap)) / 2) & !1;
            let bot_y = height.saturating_sub(h_half);
            let bar_y = h_half;
            let line_y = h_half + gap / 2 - 1;
            parts.push(format!(
                "color=c=#0B0E14:s={width}x{height}:r={fps}:d={out_dur:.3}[spbg{idx}]"
            ));
            parts.push(format!(
                "{main_sp}crop={width}:{h_half}:0:trunc((ih-{h_half})*0.30)[spt{idx}]"
            ));
            parts.push(format!(
                "{comp_sp}crop={width}:{h_half}:0:trunc((ih-{h_half})*0.34)[spb{idx}]"
            ));
            parts.push(format!(
                "[spbg{idx}][spt{idx}]overlay=x='if(lt(t,{slide_d:.3}),-{width}*pow(1-t/{slide_d:.3},3),0)':y=0[spst{idx}]"
            ));
            parts.push(format!(
                "[spst{idx}][spb{idx}]overlay=x='if(lt(t,{slide_d:.3}),{width}*pow(1-t/{slide_d:.3},3),0)':y={bot_y},drawbox=x=0:y={bar_y}:w={width}:h={gap}:color=#0B0E14:t=fill,drawbox=x=0:y={line_y}:w={width}:h=2:color=white@0.95:t=fill,setsar=1{pre_impact_tag}"
            ));
        }
        "split_tb_merge" => {
            let hold_t = (out_dur * 0.48).clamp(0.42, 0.85);
            let merge_d = (out_dur * 0.34).clamp(0.26, 0.46);
            let merge_end = hold_t + merge_d;
            let lift_y = (height / 6) & !1;
            parts.push(format!(
                "color=c=#0B0E14:s={width}x{height}:r={fps}:d={out_dur:.3}[tmbg{idx}]"
            ));
            parts.push(format!(
                "[tmbg{idx}]{main_sp}overlay=x=0:y=-{lift_y},format=gbrp[dga{idx}]"
            ));
            parts.push(format!("{comp_sp}format=gbrp[dgb{idx}]"));
            parts.push(format!(
                "[dga{idx}][dgb{idx}]blend=all_expr='if(lt(T,{hold_t:.3}),if(lt(abs(Y-H/2),2.5),255,if(gt(Y,H/2),B,A)),if(lt(T,{merge_end:.3}),if(lt(abs(Y-H/2*(1-pow((T-{hold_t:.3})/{merge_d:.3},2))),2.5),255,if(gt(Y,H/2*(1-pow((T-{hold_t:.3})/{merge_d:.3},2))),B,A)),B))',setsar=1,format=yuv420p{pre_impact_tag}"
            ));
        }
        "triptych_3" => {
            let gap = 10_u32;
            let panel_w = ((width.saturating_sub(gap * 2)) / 3) & !1;
            let x2 = panel_w + gap;
            let x3 = width.saturating_sub(panel_w);
            let drop_d = 0.24_f64;
            let s2 = 0.16_f64;
            let s3 = 0.34_f64;
            parts.push(format!(
                "color=c=#0A0D14:s={width}x{height}:r={fps}:d={out_dur:.3}[trbg{idx}]"
            ));
            if let Some(ti) = third_in_opt {
                let t_start = clip.third_source_start.unwrap_or(0.0).max(0.0);
                let t_end = clip
                    .third_source_end
                    .unwrap_or(t_start + out_dur)
                    .max(t_start + 0.1);
                let t_span = (t_end - t_start).max(0.1);
                let t_speed = (t_span / out_dur).clamp(0.5, 2.0);
                let t_eq = clip_color_filter_chain(&NleVideoClipInput {
                    color_preset: clip.third_color_preset.clone(),
                    ..Default::default()
                });
                parts.push(format!(
                    "{main_sp}crop={panel_w}:{height}:trunc((iw-{panel_w})*0.50):0[tp1_{idx}]"
                ));
                parts.push(format!(
                    "[{ti}:v]trim=start={t_start:.3}:end={t_end:.3},setpts=(PTS-STARTPTS)/{t_speed:.4},scale={width}:{height}:force_original_aspect_ratio=increase:flags=lanczos,crop={width}:{height},fps={fps},tpad=stop_mode=clone:stop_duration=1.0,trim=duration={out_dur:.3},setpts=PTS-STARTPTS{t_eq},setsar=1,crop={panel_w}:{height}:trunc((iw-{panel_w})*0.50):0[tp3_{idx}]"
                ));
            } else {
                parts.push(format!("{main_sp}split=2[tm1_{idx}][tm3_{idx}]"));
                parts.push(format!(
                    "[tm1_{idx}]crop={panel_w}:{height}:trunc((iw-{panel_w})*0.35):0[tp1_{idx}]"
                ));
                parts.push(format!(
                    "[tm3_{idx}]crop={panel_w}:{height}:trunc((iw-{panel_w})*0.65):0[tp3_{idx}]"
                ));
            }
            parts.push(format!(
                "{comp_sp}crop={panel_w}:{height}:trunc((iw-{panel_w})*0.50):0[tp2_{idx}]"
            ));
            parts.push(format!(
                "[trbg{idx}][tp1_{idx}]overlay=x=0:y='if(lt(t,{drop_d:.3}),-{height}*pow(1-t/{drop_d:.3},3),0)'[tro1_{idx}]"
            ));
            parts.push(format!(
                "[tro1_{idx}][tp2_{idx}]overlay=x={x2}:y='if(lt(t,{s2:.3}),{height},if(lt(t,{s2_end:.3}),{height}*pow(1-(t-{s2:.3})/{drop_d:.3},3),0))'[tro2_{idx}]",
                s2_end = s2 + drop_d
            ));
            parts.push(format!(
                "[tro2_{idx}][tp3_{idx}]overlay=x={x3}:y='if(lt(t,{s3:.3}),-{height},if(lt(t,{s3_end:.3}),-{height}*pow(1-(t-{s3:.3})/{drop_d:.3},3),0))',setsar=1{pre_impact_tag}",
                s3_end = s3 + drop_d
            ));
        }
        "split_lr" => {
            let gap = 8_u32;
            let w_half = ((width.saturating_sub(gap)) / 2) & !1;
            let right_x = width.saturating_sub(w_half);
            let bar_x = w_half;
            let line_x = w_half + gap / 2 - 1;
            parts.push(format!(
                "color=c=#0B0E14:s={width}x{height}:r={fps}:d={out_dur:.3}[spbg{idx}]"
            ));
            parts.push(format!(
                "{main_sp}crop={w_half}:{height}:trunc((iw-{w_half})*0.50):0[spl{idx}]"
            ));
            parts.push(format!(
                "{comp_sp}crop={w_half}:{height}:trunc((iw-{w_half})*0.50):0[spr{idx}]"
            ));
            parts.push(format!(
                "[spbg{idx}][spl{idx}]overlay=x=0:y='if(lt(t,{slide_d:.3}),-{height}*pow(1-t/{slide_d:.3},3),0)'[spsl{idx}]"
            ));
            parts.push(format!(
                "[spsl{idx}][spr{idx}]overlay=x={right_x}:y='if(lt(t,{slide_d:.3}),{height}*pow(1-t/{slide_d:.3},3),0)',drawbox=x={bar_x}:y=0:w={gap}:h={height}:color=#0B0E14:t=fill,drawbox=x={line_x}:y=0:w=2:h={height}:color=white@0.95:t=fill,setsar=1{pre_impact_tag}"
            ));
        }
        _ => {
            let sweep_d = (out_dur * 0.45).clamp(0.28, 0.55);
            parts.push(format!("{main_sp}format=gbrp[dga{idx}]"));
            parts.push(format!("{comp_sp}format=gbrp[dgb{idx}]"));
            parts.push(format!(
                "[dga{idx}][dgb{idx}]blend=all_expr='if(lt(abs(X-(W*(0.86-0.28*min(1,T/{sweep_d:.3}))-Y*0.44)),2.5),255,if(lt(abs(X-(W*(0.86-0.28*min(1,T/{sweep_d:.3}))-Y*0.44)),7),min(255,if(gt(X,W*(0.86-0.28*min(1,T/{sweep_d:.3}))-Y*0.44),B,A)+75),if(gt(X,W*(0.86-0.28*min(1,T/{sweep_d:.3}))-Y*0.44),B,A)))',setsar=1,format=yuv420p{pre_impact_tag}"
            ));
        }
    }
}

#[inline(never)]
#[allow(clippy::too_many_arguments)]
fn append_nle_v1_clip_stages(
    req: &NleRenderRequest,
    clip_has_audio: &[bool],
    width: u32,
    height: u32,
    fps: u32,
    input_idx: &mut usize,
    parts: &mut Vec<String>,
) -> Vec<f64> {
    let mut out_durations: Vec<f64> = Vec::with_capacity(req.clips.len());
    for (idx, clip) in req.clips.iter().enumerate() {
        let main_in = *input_idx;
        let is_img = clip.media_type == "image";
        let speed = clip.speed.clamp(0.5, 2.0);
        let raw_span = (clip.source_end - clip.source_start).max(0.1);
        let out_dur = if is_img { raw_span } else { raw_span / speed };
        out_durations.push(out_dur);

        let eq_chain = clip_color_filter_chain(clip);

        if is_img {
            let frames = ((out_dur * fps as f64).round() as u32).max(1);
            if has_image_motion(clip) {
                // 等比 2x 过采样空间再做 zoompan 下采样，保持目标画幅比例同时彻底消除先缩再放发糊
                let os_scale = (3840.0_f64 / width.max(height).max(1) as f64)
                    .min(2.0)
                    .max(1.0);
                let os_w = ((width as f64 * os_scale).round() as u32).max(width) & !1;
                let os_h = ((height as f64 * os_scale).round() as u32).max(height) & !1;
                let fit_tag = build_clip_spatial_stage(
                    &format!("[{main_in}:v]"),
                    idx,
                    clip,
                    os_w,
                    os_h,
                    parts,
                );
                let motion_filter = match clip.motion_preset.as_deref().unwrap_or("none") {
                    "zoom_in" => format!(
                        "zoompan=z='min(1.16,1+0.16*on/{frames})':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d={frames}:s={width}x{height}:fps={fps}"
                    ),
                    "zoom_out" => format!(
                        "zoompan=z='max(1.0,1.16-0.16*on/{frames})':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d={frames}:s={width}x{height}:fps={fps}"
                    ),
                    "pan_left" => format!(
                        "zoompan=z='1.12':x='(iw-iw/zoom)*(1-min(1,on/{frames}))':y='ih/2-(ih/zoom/2)':d={frames}:s={width}x{height}:fps={fps}"
                    ),
                    _ => format!(
                        "zoompan=z='1.12':x='(iw-iw/zoom)*min(1,on/{frames})':y='ih/2-(ih/zoom/2)':d={frames}:s={width}x{height}:fps={fps}"
                    ),
                };
                parts.push(format!(
                    "{fit_tag}{motion_filter},unsharp=3:3:0.30:3:3:0.0{eq_chain},setsar=1,settb=1/90000,format=yuv420p[v{idx}]"
                ));
            } else {
                let fit_tag = build_clip_spatial_stage(
                    &format!("[{main_in}:v]"),
                    idx,
                    clip,
                    width,
                    height,
                    parts,
                );
                parts.push(format!(
                    "{fit_tag}fps={fps},unsharp=3:3:0.30:3:3:0.0{eq_chain},setsar=1,settb=1/90000,format=yuv420p[v{idx}]"
                ));
            }
            parts.push(format!(
                "anullsrc=channel_layout=stereo:sample_rate=48000,atrim=duration={out_dur:.3}[a{idx}]"
            ));
        } else {
            let trim_tag = format!("[vtrim{idx}]");
            parts.push(format!(
                "[{main_in}:v]trim=start={:.3}:end={:.3},setpts=(PTS-STARTPTS)/{speed:.4}{trim_tag}",
                clip.source_start.max(0.0),
                clip.source_end.max(clip.source_start + 0.1),
            ));
            let fit_tag = build_clip_spatial_stage(&trim_tag, idx, clip, width, height, parts);
            let pre_impact_tag = format!("[vpre{idx}]");
            if has_split_companion(clip) {
                append_nle_split_companion_stage(
                    clip,
                    idx,
                    main_in,
                    input_idx,
                    &fit_tag,
                    &pre_impact_tag,
                    &eq_chain,
                    out_dur,
                    width,
                    height,
                    fps,
                    parts,
                );
            } else {
                parts.push(format!(
                    "{fit_tag}fps={fps},setpts=PTS-STARTPTS,unsharp=3:3:0.30:3:3:0.0{eq_chain},setsar=1{pre_impact_tag}"
                ));
            }
            apply_clip_impact_fx(
                &pre_impact_tag,
                idx,
                clip,
                out_dur,
                width,
                height,
                fps,
                parts,
            );
            if clip_has_audio.get(idx).copied().unwrap_or(false) && clip.volume > 0.005 {
                let vol = clip.volume.clamp(0.0, 2.0);
                let tempo = atempo_chain(speed);
                parts.push(format!(
                    "[{main_in}:a]atrim=start={:.3}:end={:.3},asetpts=PTS-STARTPTS{tempo},aformat=sample_rates=48000:channel_layouts=stereo,volume={vol:.3},apad=whole_dur={out_dur:.3},atrim=duration={out_dur:.3}[a{idx}]",
                    clip.source_start.max(0.0),
                    clip.source_end.max(clip.source_start + 0.1),
                ));
            } else {
                parts.push(format!(
                    "anullsrc=channel_layout=stereo:sample_rate=48000,atrim=duration={out_dur:.3}[a{idx}]"
                ));
            }
        }
        *input_idx += 1;
    }
    out_durations
}

#[inline(never)]
fn append_nle_voiceover_and_bgm_mix(
    req: &NleRenderRequest,
    clip_has_audio: &[bool],
    prev_a: &str,
    total_dur: f64,
    input_idx: &mut usize,
    parts: &mut Vec<String>,
) -> String {
    // A1 独立口播轨混入人声层 [speech_mix]：先填充/定长 V1 音轨并使用 duration=longest，避免短流截断后续口播
    parts.push(format!(
        "{prev_a}apad=whole_dur={total_dur:.3},atrim=duration={total_dur:.3}[va_pad]"
    ));
    let mut speech_inputs: Vec<String> = vec!["[va_pad]".to_owned()];
    for (j, vo) in req.voiceover_clips.iter().enumerate() {
        let delay_ms = (vo.timeline_start.max(0.0) * 1000.0).round() as u64;
        let span = (vo.source_end - vo.source_start).max(0.1);
        let vol = vo.volume.clamp(0.0, 2.5);
        let mut chain = format!(
            "[{}:a]atrim=start={:.3}:end={:.3},asetpts=PTS-STARTPTS,aformat=sample_rates=48000:channel_layouts=stereo,volume={vol:.3}",
            *input_idx,
            vo.source_start.max(0.0),
            vo.source_end.max(vo.source_start + 0.1),
        );
        if vo.fade_in > 0.02 {
            chain.push_str(&format!(
                ",afade=t=in:st=0:d={:.3}",
                vo.fade_in.min(span * 0.4)
            ));
        }
        if vo.fade_out > 0.02 {
            let st = (span - vo.fade_out.min(span * 0.4)).max(0.0);
            chain.push_str(&format!(
                ",afade=t=out:st={st:.3}:d={:.3}",
                vo.fade_out.min(span * 0.4)
            ));
        }
        if delay_ms > 0 {
            chain.push_str(&format!(",adelay={delay_ms}|{delay_ms}"));
        }
        let lbl = format!("[vo{j}]");
        chain.push_str(&lbl);
        parts.push(chain);
        speech_inputs.push(lbl);
        *input_idx += 1;
    }

    let speech_label = if speech_inputs.len() > 1 {
        parts.push(format!(
            "{}amix=inputs={}:duration=longest:normalize=0,apad=whole_dur={total_dur:.3},atrim=duration={total_dur:.3}[speech_mix]",
            speech_inputs.join(""),
            speech_inputs.len(),
        ));
        "[speech_mix]".to_owned()
    } else {
        speech_inputs.into_iter().next().unwrap()
    };

    // A2 BGM 配乐轨 + Drop 前抽真空（silence_drop_ranges 仅压低非 SFX 音乐）+ 口播自动压低（Ducking）
    let final_audio_label = if req.bgm_clips.is_empty() {
        speech_label
    } else {
        let mut music_inputs = Vec::new();
        let mut sfx_inputs = Vec::new();
        let mut any_duck = false;
        for (k, bgm) in req.bgm_clips.iter().enumerate() {
            let is_sfx = bgm
                .role
                .as_deref()
                .map(|r| r.eq_ignore_ascii_case("sfx"))
                .unwrap_or(false);
            if !is_sfx && bgm.duck_on_speech {
                any_duck = true;
            }
            let delay_ms = (bgm.timeline_start.max(0.0) * 1000.0).round() as u64;
            let span = (bgm.source_end - bgm.source_start).max(0.1);
            let vol = bgm.volume.clamp(0.0, 2.0);
            let mut chain = format!(
                "[{}:a]atrim=start={:.3}:end={:.3},asetpts=PTS-STARTPTS,aformat=sample_rates=48000:channel_layouts=stereo,volume={vol:.3}",
                *input_idx,
                bgm.source_start.max(0.0),
                bgm.source_end.max(bgm.source_start + 0.1),
            );
            if bgm.fade_in > 0.02 {
                chain.push_str(&format!(
                    ",afade=t=in:st=0:d={:.3}",
                    bgm.fade_in.min(span * 0.4)
                ));
            }
            if bgm.fade_out > 0.02 {
                let st = (span - bgm.fade_out.min(span * 0.4)).max(0.0);
                chain.push_str(&format!(
                    ",afade=t=out:st={st:.3}:d={:.3}",
                    bgm.fade_out.min(span * 0.4)
                ));
            }
            if delay_ms > 0 {
                chain.push_str(&format!(",adelay={delay_ms}|{delay_ms}"));
            }
            let lbl = format!("[bgm{k}]");
            chain.push_str(&lbl);
            parts.push(chain);
            if is_sfx {
                sfx_inputs.push(lbl);
            } else {
                music_inputs.push(lbl);
            }
            *input_idx += 1;
        }

        let silence_expr_terms: Vec<String> = req
            .silence_drop_ranges
            .iter()
            .filter(|r| {
                r.start_sec.is_finite() && r.end_sec.is_finite() && r.end_sec > r.start_sec + 0.02
            })
            .map(|r| {
                format!(
                    "between(t,{:.3},{:.3})",
                    r.start_sec.max(0.0),
                    r.end_sec.max(0.0)
                )
            })
            .collect();

        let music_label = if music_inputs.is_empty() {
            None
        } else {
            let base_lbl = if music_inputs.len() > 1 {
                parts.push(format!(
                    "{}amix=inputs={}:duration=longest:normalize=0,apad=whole_dur={total_dur:.3},atrim=duration={total_dur:.3}[bgm_music_raw]",
                    music_inputs.join(""),
                    music_inputs.len(),
                ));
                "[bgm_music_raw]".to_owned()
            } else {
                let lbl = music_inputs.into_iter().next().unwrap();
                parts.push(format!(
                    "{lbl}apad=whole_dur={total_dur:.3},atrim=duration={total_dur:.3}[bgm_music_raw]"
                ));
                "[bgm_music_raw]".to_owned()
            };
            if silence_expr_terms.is_empty() {
                Some(base_lbl)
            } else {
                parts.push(format!(
                    "{base_lbl}volume='if(gt({},0),0.04,1)':eval=frame[bgm_music_drop]",
                    silence_expr_terms.join("+"),
                ));
                Some("[bgm_music_drop]".to_owned())
            }
        };

        let sfx_label = if sfx_inputs.is_empty() {
            None
        } else if sfx_inputs.len() > 1 {
            parts.push(format!(
                "{}amix=inputs={}:duration=longest:normalize=0,apad=whole_dur={total_dur:.3},atrim=duration={total_dur:.3}[sfx_mix]",
                sfx_inputs.join(""),
                sfx_inputs.len(),
            ));
            Some("[sfx_mix]".to_owned())
        } else {
            let lbl = sfx_inputs.into_iter().next().unwrap();
            parts.push(format!(
                "{lbl}apad=whole_dur={total_dur:.3},atrim=duration={total_dur:.3}[sfx_pad]"
            ));
            Some("[sfx_pad]".to_owned())
        };

        let has_any_speech = !req.voiceover_clips.is_empty()
            || clip_has_audio
                .iter()
                .zip(req.clips.iter())
                .any(|(has, c)| *has && c.volume > 0.05);

        match (music_label, sfx_label) {
            (Some(m_lbl), Some(s_lbl)) => {
                let ducked_m = if any_duck && has_any_speech {
                    parts.push(format!("{speech_label}asplit=2[sp_ctrl][sp_main_pre]"));
                    parts.push(format!(
                        "{m_lbl}[sp_ctrl]sidechaincompress=threshold=0.08:ratio=4.5:attack=25:release=320[bgm_duck]"
                    ));
                    "[bgm_duck]".to_owned()
                } else {
                    m_lbl
                };
                parts.push(format!(
                    "{ducked_m}{s_lbl}amix=inputs=2:duration=longest:normalize=0,apad=whole_dur={total_dur:.3},atrim=duration={total_dur:.3}[bgm_all]"
                ));
                if any_duck && has_any_speech {
                    parts.push(format!(
                        "[sp_main_pre][bgm_all]amix=inputs=2:duration=longest:normalize=0,apad=whole_dur={total_dur:.3},atrim=duration={total_dur:.3}[aout]"
                    ));
                    "[aout]".to_owned()
                } else {
                    parts.push(format!(
                        "{speech_label}[bgm_all]amix=inputs=2:duration=longest:normalize=0,apad=whole_dur={total_dur:.3},atrim=duration={total_dur:.3}[aout]"
                    ));
                    "[aout]".to_owned()
                }
            }
            (Some(m_lbl), None) => {
                if any_duck && has_any_speech {
                    parts.push(format!("{speech_label}asplit=2[sp_ctrl][sp_main]"));
                    parts.push(format!(
                        "{m_lbl}[sp_ctrl]sidechaincompress=threshold=0.08:ratio=4.5:attack=25:release=320[bgm_duck]"
                    ));
                    parts.push(format!(
                        "[sp_main][bgm_duck]amix=inputs=2:duration=longest:normalize=0,apad=whole_dur={total_dur:.3},atrim=duration={total_dur:.3}[aout]"
                    ));
                } else {
                    parts.push(format!(
                        "{speech_label}{m_lbl}amix=inputs=2:duration=longest:normalize=0,apad=whole_dur={total_dur:.3},atrim=duration={total_dur:.3}[aout]"
                    ));
                }
                "[aout]".to_owned()
            }
            (None, Some(s_lbl)) => {
                parts.push(format!(
                    "{speech_label}{s_lbl}amix=inputs=2:duration=longest:normalize=0,apad=whole_dur={total_dur:.3},atrim=duration={total_dur:.3}[aout]"
                ));
                "[aout]".to_owned()
            }
            (None, None) => speech_label,
        }
    };

    // 音频母带 EBU R128 响度归一化（确保口播、BGM、原片音频混音后响度均衡不爆音）
    let has_real_audio = !req.bgm_clips.is_empty()
        || !req.voiceover_clips.is_empty()
        || clip_has_audio
            .iter()
            .zip(req.clips.iter())
            .any(|(has, c)| *has && c.volume > 0.005);
    if has_real_audio {
        parts.push(format!(
            "{final_audio_label}loudnorm=I=-16:TP=-1.5:LRA=11[amaster]"
        ));
        "[amaster]".to_owned()
    } else {
        final_audio_label
    }
}

#[inline(never)]
fn append_nle_overlays_and_subtitles(
    req: &NleRenderRequest,
    prev_v: String,
    width: u32,
    height: u32,
    ass_path: Option<&Path>,
    input_idx: &mut usize,
    parts: &mut Vec<String>,
) -> String {
    // V2 贴纸 / 画中画叠加层（置于 T1 字幕与花字 ASS 烧录下方；text 类型走 ASS 渲染不占 -i）
    let mut video_after_overlays = prev_v;
    for (m, ov) in req.overlays.iter().enumerate() {
        if ov.media_type == "text" {
            continue;
        }
        let st = ov.timeline_start.max(0.0);
        let dur = ov.duration_sec.max(0.2);
        let en = st + dur;
        let ov_w = ((width as f64 * ov.scale.clamp(0.1, 1.0)).round() as u32).max(32) & !1;
        let alpha = ov.opacity.clamp(0.05, 1.0);
        let x_n = ov.x.clamp(0.0, 1.0);
        let y_n = ov.y.clamp(0.0, 1.0);
        parts.push(format!(
            "[{}:v]trim=start=0:end={dur:.3},setpts=PTS-STARTPTS+{st:.3}/TB,scale={ov_w}:-2:flags=lanczos,format=rgba,colorchannelmixer=aa={alpha:.3}[ov{m}]",
            *input_idx
        ));
        let next_v = format!("[vov{m}]");
        parts.push(format!(
            "{video_after_overlays}[ov{m}]overlay=x='round({width}*{x_n:.4}-w/2)':y='round({height}*{y_n:.4}-h/2)':enable='between(t,{st:.3},{en:.3})':eof_action=pass{next_v}"
        ));
        video_after_overlays = next_v;
        *input_idx += 1;
    }

    // T1 字幕硬烧（ASS）
    if let Some(ass) = ass_path {
        let escaped = ass.to_string_lossy().replace('\\', "/").replace(':', "\\:");
        parts.push(format!("{video_after_overlays}ass='{escaped}'[outv]"));
        "[outv]".to_owned()
    } else {
        video_after_overlays
    }
}

/// 生成多轨 NLE FFmpeg `filter_complex` 与预期成片总时长。
pub fn build_nle_filter_graph(
    req: &NleRenderRequest,
    clip_has_audio: &[bool],
    width: u32,
    height: u32,
    fps: u32,
    ass_path: Option<&Path>,
) -> Result<(String, f64, String, String), String> {
    if req.clips.is_empty() {
        return Err("主视频轨道 V1 至少需要 1 个片段".to_owned());
    }
    let mut parts: Vec<String> = Vec::new();
    let mut input_idx: usize = 0;

    let out_durations = append_nle_v1_clip_stages(
        req,
        clip_has_audio,
        width,
        height,
        fps,
        &mut input_idx,
        &mut parts,
    );

    // 串联 V1（含独立跨镜转场 xfade + acrossfade，或硬切 concat）
    let mut prev_v = "[v0]".to_owned();
    let mut prev_a = "[a0]".to_owned();
    let mut total_dur = out_durations[0];

    for idx in 1..req.clips.len() {
        let prev_clip = &req.clips[idx - 1];
        let curr_dur = out_durations[idx];
        let xfade_opt = nle_xfade_name(&prev_clip.transition_after);
        let req_td = prev_clip.transition_duration.clamp(0.15, 2.0);
        let max_safe = (total_dur * 0.45).min(curr_dur * 0.45);
        if let (Some(xf), true) = (xfade_opt, max_safe >= 0.15) {
            let td = req_td.min(max_safe);
            let offset = (total_dur - td).max(0.0);
            let next_v = format!("[vx{idx}]");
            let next_a = format!("[ax{idx}]");
            parts.push(format!(
                "{prev_v}[v{idx}]xfade=transition={xf}:duration={td:.3}:offset={offset:.3},settb=1/90000{next_v}"
            ));
            parts.push(format!("{prev_a}[a{idx}]acrossfade=d={td:.3}{next_a}"));
            total_dur = total_dur + curr_dur - td;
            prev_v = next_v;
            prev_a = next_a;
        } else {
            let raw_vc = format!("[vraw{idx}]");
            let next_v = format!("[vx{idx}]");
            let next_a = format!("[ax{idx}]");
            parts.push(format!(
                "{prev_v}{prev_a}[v{idx}][a{idx}]concat=n=2:v=1:a=1{raw_vc}{next_a}"
            ));
            parts.push(format!("{raw_vc}settb=1/90000{next_v}"));
            total_dur += curr_dur;
            prev_v = next_v;
            prev_a = next_a;
        }
    }

    if total_dur > MAX_NLE_SECONDS {
        return Err(format!(
            "成片总时长 {total_dur:.1}s 超过上限 {MAX_NLE_SECONDS:.0}s"
        ));
    }

    let final_audio_label = append_nle_voiceover_and_bgm_mix(
        req,
        clip_has_audio,
        &prev_a,
        total_dur,
        &mut input_idx,
        &mut parts,
    );
    let final_video_label = append_nle_overlays_and_subtitles(
        req,
        prev_v,
        width,
        height,
        ass_path,
        &mut input_idx,
        &mut parts,
    );

    Ok((
        parts.join(";"),
        total_dur,
        final_video_label,
        final_audio_label,
    ))
}

pub(super) fn build_srt_text(cues: &[NleSubtitleCueInput]) -> String {
    let fmt = |sec: f64| {
        let ms = (sec.max(0.0) * 1000.0).round() as u64;
        let h = ms / 3_600_000;
        let m = (ms / 60_000) % 60;
        let s = (ms / 1000) % 60;
        let rem = ms % 1000;
        format!("{h:02}:{m:02}:{s:02},{rem:03}")
    };
    let mut lines = Vec::new();
    let mut idx = 1usize;
    for c in cues {
        let txt = c.text.trim();
        if txt.is_empty() || c.end <= c.start + 0.02 {
            continue;
        }
        let body = if let Some(sp) = c
            .speaker
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            format!("[{sp}] {txt}")
        } else {
            txt.to_owned()
        };
        lines.push(format!(
            "{idx}\n{} --> {}\n{body}\n",
            fmt(c.start),
            fmt(c.end)
        ));
        idx += 1;
    }
    lines.join("\n")
}

#[inline(never)]
fn validate_and_probe_nle_inputs(
    req: &NleRenderRequest,
) -> Result<(Option<u32>, Option<u32>, Vec<bool>), String> {
    if req.clips.is_empty() {
        return Err("主视频轨道 V1 至少需要 1 个片段".to_owned());
    }
    if req.clips.len() > MAX_NLE_CLIPS {
        return Err(format!("片段数量超过上限（最多 {MAX_NLE_CLIPS} 段）"));
    }

    let mut first_w = None;
    let mut first_h = None;
    let mut clip_has_audio = Vec::with_capacity(req.clips.len());
    for (idx, clip) in req.clips.iter().enumerate() {
        let p = Path::new(clip.source_path.trim());
        if !p.is_file() {
            return Err(format!("第 {} 段找不到素材文件：{}", idx + 1, p.display()));
        }
        if clip.media_type == "image" {
            clip_has_audio.push(false);
        } else {
            let probe = probe_media(p)?;
            if idx == 0 {
                first_w = probe.width;
                first_h = probe.height;
            }
            clip_has_audio.push(probe.has_audio);
        }
        if has_split_companion(clip) {
            let cp = Path::new(clip.companion_source_path.as_deref().unwrap_or("").trim());
            if !cp.is_file() {
                return Err(format!(
                    "第 {} 段找不到分屏副画面素材：{}",
                    idx + 1,
                    cp.display()
                ));
            }
            if has_third_split_clip(clip) {
                let tp = Path::new(clip.third_source_path.as_deref().unwrap_or("").trim());
                if !tp.is_file() {
                    return Err(format!(
                        "第 {} 段找不到三联分屏第3路素材：{}",
                        idx + 1,
                        tp.display()
                    ));
                }
            }
        }
    }
    for vo in &req.voiceover_clips {
        if !Path::new(vo.source_path.trim()).is_file() {
            return Err(format!("找不到口播音频文件：{}", vo.source_path));
        }
    }
    for bgm in &req.bgm_clips {
        if !Path::new(bgm.source_path.trim()).is_file() {
            return Err(format!("找不到配乐音频文件：{}", bgm.source_path));
        }
    }
    for (idx, ov) in req.overlays.iter().enumerate() {
        if ov.media_type == "text" {
            continue;
        }
        if !Path::new(ov.source_path.trim()).is_file() {
            return Err(format!(
                "第 {} 个叠加层找不到素材文件：{}",
                idx + 1,
                ov.source_path
            ));
        }
    }
    Ok((first_w, first_h, clip_has_audio))
}

#[inline(never)]
#[allow(clippy::too_many_arguments)]
fn build_nle_ffmpeg_command(
    ffmpeg: &Path,
    req: &NleRenderRequest,
    progress_path: Option<&Path>,
    filter_graph: &str,
    v_label: &str,
    a_label: &str,
    fps: u32,
    tmp_mp4: &Path,
) -> std::process::Command {
    let mut cmd = run_hidden_cmd(ffmpeg);
    cmd.args(["-y", "-hide_banner", "-loglevel", "error"]);
    if let Some(pp) = progress_path {
        cmd.arg("-progress").arg(pp);
    }
    for clip in &req.clips {
        if clip.media_type == "image" {
            if has_image_motion(clip) {
                // 单帧输入直接由 zoompan d={frames} 精确生成所需帧数，避免 image2 默认 25fps 与 xfade 偏移错位
                cmd.arg("-i").arg(clip.source_path.trim());
            } else {
                let dur = (clip.source_end - clip.source_start).max(0.2);
                cmd.args([
                    "-framerate",
                    &fps.to_string(),
                    "-loop",
                    "1",
                    "-t",
                    &format!("{dur:.3}"),
                    "-i",
                ])
                .arg(clip.source_path.trim());
            }
        } else {
            cmd.arg("-i").arg(clip.source_path.trim());
        }
        if has_split_companion(clip) {
            cmd.arg("-i")
                .arg(clip.companion_source_path.as_deref().unwrap_or("").trim());
            if has_third_split_clip(clip) {
                cmd.arg("-i")
                    .arg(clip.third_source_path.as_deref().unwrap_or("").trim());
            }
        }
    }
    for vo in &req.voiceover_clips {
        cmd.arg("-i").arg(vo.source_path.trim());
    }
    for bgm in &req.bgm_clips {
        cmd.arg("-i").arg(bgm.source_path.trim());
    }
    for ov in &req.overlays {
        if ov.media_type == "text" {
            continue;
        }
        let dur = ov.duration_sec.max(0.2);
        if ov.media_type == "image" {
            cmd.args([
                "-framerate",
                &fps.to_string(),
                "-loop",
                "1",
                "-t",
                &format!("{dur:.3}"),
                "-i",
            ])
            .arg(ov.source_path.trim());
        } else {
            cmd.args(["-stream_loop", "-1", "-t", &format!("{dur:.3}"), "-i"])
                .arg(ov.source_path.trim());
        }
    }
    cmd.args([
        "-filter_complex",
        filter_graph,
        "-map",
        v_label,
        "-map",
        a_label,
        "-c:v",
        "libx264",
        "-preset",
        "medium",
        "-crf",
        "18",
        "-pix_fmt",
        "yuv420p",
        "-vsync",
        "cfr",
        "-r",
        &fps.to_string(),
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-ar",
        "48000",
        "-movflags",
        "+faststart",
    ])
    .arg(tmp_mp4)
    .stdout(Stdio::null())
    .stderr(Stdio::piped());
    cmd
}

#[inline(never)]
#[allow(clippy::too_many_arguments)]
fn wait_nle_ffmpeg_with_cancel(
    child: &mut std::process::Child,
    cancel_flag: Option<&std::sync::Arc<std::sync::atomic::AtomicBool>>,
    clean_rid: Option<&str>,
    progress_path: Option<&Path>,
    tmp_mp4: &Path,
    subtitle_sidecar: Option<&Path>,
    temp_ass: Option<&Path>,
) -> Result<std::process::ExitStatus, String> {
    let start_wait = Instant::now();
    loop {
        if cancel_flag.is_some_and(|c| c.load(Ordering::Acquire)) {
            let _ = child.kill();
            let _ = child.wait();
            if let Some(id) = clean_rid {
                video_tools::unregister_tracked_render(id);
            }
            if let Some(pp) = progress_path {
                let _ = std::fs::remove_file(pp);
            }
            let _ = std::fs::remove_file(tmp_mp4);
            if let Some(srt) = subtitle_sidecar {
                let _ = std::fs::remove_file(srt);
            }
            if let Some(ass) = temp_ass {
                let _ = std::fs::remove_file(ass);
            }
            return Err("已取消多轨导出并清理半成品文件".to_owned());
        }
        if start_wait.elapsed() > NLE_RENDER_TIMEOUT {
            let _ = child.kill();
            let _ = child.wait();
            if let Some(id) = clean_rid {
                video_tools::unregister_tracked_render(id);
            }
            let _ = std::fs::remove_file(tmp_mp4);
            if let Some(srt) = subtitle_sidecar {
                let _ = std::fs::remove_file(srt);
            }
            return Err("FFmpeg 多轨渲染超时（10 分钟）已终止".to_owned());
        }
        match child.try_wait() {
            Ok(Some(st)) => return Ok(st),
            Ok(None) => std::thread::sleep(Duration::from_millis(120)),
            Err(e) => {
                if let Some(id) = clean_rid {
                    video_tools::unregister_tracked_render(id);
                }
                let _ = std::fs::remove_file(tmp_mp4);
                return Err(format!("等待 FFmpeg 进程失败：{e}"));
            }
        }
    }
}

#[inline(never)]
#[allow(clippy::too_many_arguments)]
fn finalize_nle_render_output(
    root: &Path,
    req: &NleRenderRequest,
    tmp_mp4: &Path,
    out_mp4: &Path,
    subtitle_sidecar: Option<PathBuf>,
    expected_dur: f64,
    width: u32,
    height: u32,
    has_expected_audio: bool,
    vo_end_max: f64,
) -> Result<NleRenderResult, String> {
    let verify = verify_rendered_mp4_for_delivery(
        tmp_mp4,
        req,
        expected_dur,
        width,
        height,
        has_expected_audio,
        vo_end_max,
    )?;

    if !verify.blocking_defects.is_empty() && !req.allow_draft {
        let _ = std::fs::remove_file(tmp_mp4);
        if let Some(srt) = &subtitle_sidecar {
            let _ = std::fs::remove_file(srt);
        }
        append_nle_log(
            root,
            "ERROR",
            "nle_render",
            &format!(
                "post-render verification failed: {}",
                verify.blocking_defects.join(" | ")
            ),
        );
        return Err(format!(
            "成片核验未通过（已拒绝发布并清理临时文件）：{}",
            verify.blocking_defects.join("；")
        ));
    }

    std::fs::rename(tmp_mp4, out_mp4).map_err(|e| {
        let _ = std::fs::remove_file(tmp_mp4);
        format!("原子落盘最终成品失败：{e}")
    })?;
    let meta = std::fs::metadata(out_mp4).map_err(|e| format!("读取成品文件信息失败：{e}"))?;
    append_nle_log(
        root,
        "INFO",
        "nle_render",
        &format!(
            "clips={} vo={} bgm={} ratio={} verified={} size={}B path={}",
            req.clips.len(),
            req.voiceover_clips.len(),
            req.bgm_clips.len(),
            req.ratio,
            verify.blocking_defects.is_empty(),
            meta.len(),
            out_mp4.display()
        ),
    );

    Ok(NleRenderResult {
        output_path: out_mp4.to_string_lossy().to_string(),
        subtitle_path: subtitle_sidecar.map(|p| p.to_string_lossy().to_string()),
        file_size: meta.len(),
        expected_duration_sec: (expected_dur * 1000.0).round() / 1000.0,
        actual_duration_sec: (verify.actual_duration_sec * 1000.0).round() / 1000.0,
        width: verify.width.unwrap_or(width),
        height: verify.height.unwrap_or(height),
        verified: verify.blocking_defects.is_empty(),
        warnings: verify.warnings,
        output_hash: verify.output_hash,
        blocking_defects: verify.blocking_defects,
        decode_ok: verify.decode_ok,
        has_audio: verify.has_audio,
        video_duration_sec: verify.video_duration_sec,
        audio_duration_sec: verify.audio_duration_sec,
        checkup_summary: verify.checkup_summary,
    })
}

/// 执行多轨 NLE 成片渲染（带真实进度文件、取消保护与导出后 `ffprobe` 校验）。
pub fn nle_render_video(
    data: &UserData,
    req: &NleRenderRequest,
    render_id: Option<&str>,
) -> Result<NleRenderResult, String> {
    let (first_w, first_h, clip_has_audio) = validate_and_probe_nle_inputs(req)?;

    let (width, height) = nle_target_dimensions(&req.ratio, first_w, first_h);
    let fps = req.fps.unwrap_or(30).clamp(15, 60);
    let ffmpeg = ffmpeg_path()?;

    let videos_dir = data.root().join("videos");
    std::fs::create_dir_all(&videos_dir).map_err(|e| format!("建输出目录失败：{e}"))?;
    let stem = req
        .output_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| {
            s.chars()
                .map(|c| {
                    if c.is_alphanumeric() || ('\u{4e00}'..='\u{9fff}').contains(&c) || c == '-' {
                        c
                    } else {
                        '-'
                    }
                })
                .collect::<String>()
        })
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "nle-edit".to_owned());
    let uid = &uuid::Uuid::new_v4().simple().to_string()[..8];
    let tmp_mp4 = videos_dir.join(format!(".{stem}-{uid}.tmp.mp4"));
    let out_mp4 = videos_dir.join(format!("{stem}-{uid}.mp4"));

    let mut subtitle_sidecar: Option<PathBuf> = None;
    let mut temp_ass: Option<PathBuf> = None;

    if let Some(ass_content) = build_nle_ass_subtitles_and_texts(
        &req.subtitles,
        req.subtitle_mode == "burn",
        &req.subtitle_preset,
        &req.overlays,
        width,
        height,
    ) {
        let ass_file = videos_dir.join(format!("{stem}-{uid}.ass"));
        std::fs::write(&ass_file, ass_content).map_err(|e| format!("写 ASS 字幕失败：{e}"))?;
        temp_ass = Some(ass_file);
    }
    if req.subtitle_mode == "sidecar" && !req.subtitles.is_empty() {
        let srt = build_srt_text(&req.subtitles);
        if !srt.trim().is_empty() {
            let srt_file = videos_dir.join(format!("{stem}-{uid}.srt"));
            std::fs::write(&srt_file, srt).map_err(|e| format!("写 SRT 字幕失败：{e}"))?;
            subtitle_sidecar = Some(srt_file);
        }
    }

    let (filter_graph, expected_dur, v_label, a_label) = build_nle_filter_graph(
        req,
        &clip_has_audio,
        width,
        height,
        fps,
        temp_ass.as_deref(),
    )?;

    let vo_end_max = req
        .voiceover_clips
        .iter()
        .map(|v| v.timeline_start.max(0.0) + (v.source_end - v.source_start).max(0.0))
        .fold(0.0_f64, f64::max)
        .max(req.protected_voiceover_end_sec.unwrap_or(0.0));
    if vo_end_max > expected_dur + 0.15 && !req.allow_draft {
        if let Some(ass) = &temp_ass {
            let _ = std::fs::remove_file(ass);
        }
        if let Some(srt) = &subtitle_sidecar {
            let _ = std::fs::remove_file(srt);
        }
        return Err(format!(
            "主画面总长 {expected_dur:.2}s 短于必保口播结尾 {vo_end_max:.2}s，拒绝截断人声导出；请先补镜或延展时间线（若仅作草稿预览可开启 allowDraft）"
        ));
    }
    let has_expected_audio = !req.voiceover_clips.is_empty()
        || !req.bgm_clips.is_empty()
        || clip_has_audio
            .iter()
            .zip(req.clips.iter())
            .any(|(has, c)| *has && c.volume > 0.005);

    let clean_rid = render_id.map(str::trim).filter(|s| !s.is_empty());
    let progress_path = clean_rid.map(|id| videos_dir.join(format!("progress-{id}.txt")));
    let cancel_flag = if let (Some(id), Some(pp)) = (clean_rid, progress_path.as_ref()) {
        Some(video_tools::register_tracked_render(
            id,
            pp.clone(),
            (expected_dur * 1000.0).round() as u64,
        )?)
    } else {
        None
    };

    let mut cmd = build_nle_ffmpeg_command(
        &ffmpeg,
        req,
        progress_path.as_deref(),
        &filter_graph,
        &v_label,
        &a_label,
        fps,
        &tmp_mp4,
    );

    let mut child = cmd.spawn().map_err(|e| {
        if let Some(id) = clean_rid {
            video_tools::unregister_tracked_render(id);
        }
        format!("启动 FFmpeg 多轨合成失败：{e}")
    })?;

    let status = wait_nle_ffmpeg_with_cancel(
        &mut child,
        cancel_flag.as_ref(),
        clean_rid,
        progress_path.as_deref(),
        &tmp_mp4,
        subtitle_sidecar.as_deref(),
        temp_ass.as_deref(),
    )?;

    if let Some(id) = clean_rid {
        video_tools::unregister_tracked_render(id);
    }
    if let Some(pp) = &progress_path {
        let _ = std::fs::remove_file(pp);
    }
    if let Some(ass) = &temp_ass {
        let _ = std::fs::remove_file(ass);
    }

    if !status.success() {
        let mut stderr_buf = String::new();
        if let Some(mut se) = child.stderr.take() {
            use std::io::Read;
            let _ = se.read_to_string(&mut stderr_buf);
        }
        let _ = std::fs::remove_file(&tmp_mp4);
        if let Some(srt) = &subtitle_sidecar {
            let _ = std::fs::remove_file(srt);
        }
        let tail = stderr_buf
            .lines()
            .rev()
            .take(4)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect::<Vec<_>>()
            .join(" | ");
        append_nle_log(
            data.root(),
            "ERROR",
            "nle_render",
            &format!("ffmpeg failed: {tail}"),
        );
        return Err(format!("FFmpeg 多轨合成失败：{tail}"));
    }

    finalize_nle_render_output(
        data.root(),
        req,
        &tmp_mp4,
        &out_mp4,
        subtitle_sidecar,
        expected_dur,
        width,
        height,
        has_expected_audio,
        vo_end_max,
    )
}

pub(super) struct DeliveryVerificationOutcome {
    pub(super) actual_duration_sec: f64,
    pub(super) width: Option<u32>,
    pub(super) height: Option<u32>,
    pub(super) has_audio: bool,
    pub(super) decode_ok: bool,
    pub(super) video_duration_sec: Option<f64>,
    pub(super) audio_duration_sec: Option<f64>,
    pub(super) output_hash: Option<String>,
    pub(super) blocking_defects: Vec<String>,
    pub(super) warnings: Vec<String>,
    pub(super) checkup_summary: Option<serde_json::Value>,
}

pub(super) fn compute_file_sha256_hex(path: &Path) -> Option<String> {
    use std::io::Read;
    let mut file = std::fs::File::open(path).ok()?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 65536];
    loop {
        let n = file.read(&mut buf).ok()?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Some(format!("sha256:{:x}", hasher.finalize()))
}

pub(super) fn probe_stream_durations(path: &Path) -> (Option<f64>, Option<f64>) {
    let Ok(ffprobe) = ffprobe_path() else {
        return (None, None);
    };
    let Ok(out) = run_hidden_cmd(&ffprobe)
        .args([
            "-v",
            "error",
            "-print_format",
            "json",
            "-show_entries",
            "stream=codec_type,duration",
        ])
        .arg(path)
        .output()
    else {
        return (None, None);
    };
    if !out.status.success() {
        return (None, None);
    }
    let Ok(val) = serde_json::from_slice::<serde_json::Value>(&out.stdout) else {
        return (None, None);
    };
    let mut v_dur: Option<f64> = None;
    let mut a_dur: Option<f64> = None;
    if let Some(streams) = val.get("streams").and_then(|v| v.as_array()) {
        for s in streams {
            let kind = s.get("codec_type").and_then(|v| v.as_str()).unwrap_or("");
            let dur = s
                .get("duration")
                .and_then(|v| v.as_str())
                .and_then(|t| t.parse::<f64>().ok())
                .or_else(|| s.get("duration").and_then(|v| v.as_f64()));
            if let Some(d) = dur.filter(|d| d.is_finite() && *d > 0.0) {
                match kind {
                    "video" => v_dur = Some(v_dur.map_or(d, |cur| cur.max(d))),
                    "audio" => a_dur = Some(a_dur.map_or(d, |cur| cur.max(d))),
                    _ => {}
                }
            }
        }
    }
    (v_dur, a_dur)
}

pub(super) fn collect_static_image_exempt_ranges(req: &NleRenderRequest) -> Vec<(f64, f64)> {
    let mut ranges: Vec<(f64, f64)> = req
        .exempt_static_ranges
        .iter()
        .filter(|r| r.end_sec > r.start_sec)
        .map(|r| (r.start_sec, r.end_sec))
        .collect();
    let mut cursor = 0.0_f64;
    for (idx, clip) in req.clips.iter().enumerate() {
        let is_img = clip.media_type == "image";
        let speed = clip.speed.clamp(0.5, 2.0);
        let raw_span = (clip.source_end - clip.source_start).max(0.1);
        let dur = if is_img { raw_span } else { raw_span / speed };
        if is_img && !has_image_motion(clip) {
            ranges.push((cursor, cursor + dur));
        }
        let overlap =
            if idx + 1 < req.clips.len() && nle_xfade_name(&clip.transition_after).is_some() {
                clip.transition_duration.clamp(0.15, 2.0).min(dur * 0.45)
            } else {
                0.0
            };
        cursor = (cursor + dur - overlap).max(0.0);
    }
    ranges
}

pub(super) fn range_covered_by_exempt(start: f64, end: f64, exempt: &[(f64, f64)]) -> bool {
    exempt
        .iter()
        .any(|(es, ee)| start >= *es - 0.35 && end <= *ee + 0.35)
}

pub(super) fn verify_rendered_mp4_for_delivery(
    path: &Path,
    req: &NleRenderRequest,
    expected_dur: f64,
    expected_width: u32,
    expected_height: u32,
    has_expected_audio: bool,
    vo_end_max: f64,
) -> Result<DeliveryVerificationOutcome, String> {
    let probe = match probe_media(path) {
        Ok(p) => p,
        Err(err) => {
            return Ok(DeliveryVerificationOutcome {
                actual_duration_sec: 0.0,
                width: None,
                height: None,
                has_audio: false,
                decode_ok: false,
                video_duration_sec: None,
                audio_duration_sec: None,
                output_hash: compute_file_sha256_hex(path),
                blocking_defects: vec![format!("输出文件 FFprobe 探测失败：{err}")],
                warnings: vec![],
                checkup_summary: None,
            });
        }
    };

    let (video_dur, audio_dur) = probe_stream_durations(path);
    let mut blocking_defects = Vec::new();
    let mut warnings = Vec::new();

    if !probe.has_video || probe.duration_sec <= 0.05 {
        blocking_defects.push("成片缺少有效视频流或时长为 0".to_owned());
    }
    if (probe.duration_sec - expected_dur).abs() > 0.8 {
        blocking_defects.push(format!(
            "成片总时长 {:.2}s 与时间线预期 {:.2}s 偏差超过 0.8s",
            probe.duration_sec, expected_dur
        ));
    }
    if vo_end_max > expected_dur + 0.15 {
        blocking_defects.push(format!(
            "主画面仅 {:.2}s，口播结尾在 {:.2}s，存在截断风险",
            expected_dur, vo_end_max
        ));
    }
    if let Some(target_sec) = req.target_duration_sec.filter(|d| *d > 0.5) {
        if (probe.duration_sec - target_sec).abs() > 1.5 {
            warnings.push(format!(
                "成片时长 {:.2}s 与工程目标时长 {:.2}s 存在偏差",
                probe.duration_sec, target_sec
            ));
        }
    }
    if let (Some(w), Some(h)) = (probe.width, probe.height) {
        if w != expected_width || h != expected_height {
            blocking_defects.push(format!(
                "成片分辨率 {w}x{h} 与目标规格 {expected_width}x{expected_height} 不一致"
            ));
        }
    }
    if has_expected_audio {
        if !probe.has_audio {
            blocking_defects.push("工程包含音频轨道，但成片缺少音频流".to_owned());
        } else if let Some(adur) = audio_dur {
            if adur + 0.8 < expected_dur {
                blocking_defects.push(format!(
                    "成片音频流仅 {adur:.2}s，早于视频流 ({expected_dur:.2}s) 截断"
                ));
            }
        }
    } else if !probe.has_audio {
        warnings.push("工程为纯画面静音渲染，输出未包含音频流".to_owned());
    }
    if let Some(vdur) = video_dur {
        if vdur + 0.8 < expected_dur {
            blocking_defects.push(format!(
                "成片视频流仅 {vdur:.2}s，低于预期时长 {expected_dur:.2}s"
            ));
        }
    }

    let exempt = collect_static_image_exempt_ranges(req);
    let mut decode_ok = false;
    let mut checkup_summary = None;
    match crate::video_checkup::scan_media_for_delivery(path) {
        Ok(report) => {
            decode_ok = !report
                .findings
                .iter()
                .any(|f| f.code == "DECODE_ERROR" || f.code == "NO_VIDEO_STREAM");
            let mut exempted_static_count = 0usize;
            let mut non_exempt_count = 0usize;
            for f in &report.findings {
                let in_exempt = match (f.start_sec, f.end_sec) {
                    (Some(s), Some(e)) => range_covered_by_exempt(s, e, &exempt),
                    _ => false,
                };
                if (f.code == "FROZEN_FRAMES" || f.code == "FREEZE_FRAME") && in_exempt {
                    exempted_static_count += 1;
                    continue;
                }
                non_exempt_count += 1;
                if f.severity == "blocker" {
                    blocking_defects.push(format!("{}: {}", f.code, f.summary));
                } else if f.severity == "warn" {
                    warnings.push(format!("{}: {}", f.code, f.summary));
                }
            }
            let effective_verdict = if !blocking_defects.is_empty() {
                "REPAIR_REQUIRED".to_owned()
            } else if !warnings.is_empty() {
                "PASS_WITH_WARNINGS".to_owned()
            } else {
                "PASS".to_owned()
            };
            let effective_score = if exempted_static_count > 0 && blocking_defects.is_empty() {
                (100.0 - (non_exempt_count as f64) * 6.0).clamp(70.0, 100.0)
            } else {
                report.score
            };
            checkup_summary = Some(serde_json::json!({
                "verdict": effective_verdict,
                "score": effective_score,
                "findingCount": non_exempt_count,
                "rawVerdict": report.verdict,
                "rawFindingCount": report.findings.len(),
                "exemptedStaticFreezeCount": exempted_static_count,
                "engine": report.engine,
            }));
        }
        Err(err) => {
            blocking_defects.push(format!("成片全流解码与画质复检失败：{err}"));
        }
    }

    Ok(DeliveryVerificationOutcome {
        actual_duration_sec: probe.duration_sec,
        width: probe.width,
        height: probe.height,
        has_audio: probe.has_audio,
        decode_ok,
        video_duration_sec: video_dur,
        audio_duration_sec: audio_dur,
        output_hash: compute_file_sha256_hex(path),
        blocking_defects,
        warnings,
        checkup_summary,
    })
}
