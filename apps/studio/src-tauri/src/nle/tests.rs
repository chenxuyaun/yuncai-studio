    use super::*;

    #[test]
    fn builds_word_level_karaoke_ass_subtitles() {
        let cues = vec![NleSubtitleCueInput {
            start: 1.0,
            end: 2.2,
            text: "你好世界".to_owned(),
            speaker: None,
            words: vec![
                VoiceWord { start: 1.0, end: 1.5, word: "你好".to_owned() },
                VoiceWord { start: 1.5, end: 2.2, word: "世界".to_owned() },
            ],
        }];
        let ass = build_nle_ass_subtitles(&cues, "douyin", 720, 1280).expect("ass generated");
        assert!(ass.contains("{\\kf50}你好{\\kf70}世界"), "{ass}");
        assert!(ass.contains("PlayResX: 720"));

        let long_cues = vec![
            NleSubtitleCueInput {
                start: 0.0,
                end: 4.0,
                text: "可正是这些提前造好的假街和样板段让出发更从容".to_owned(),
                speaker: None,
                words: vec![
                    VoiceWord { start: 0.0, end: 1.5, word: "可正是这些提前造好的".to_owned() },
                    VoiceWord { start: 1.5, end: 2.8, word: "「假街」、提前试过的".to_owned() },
                    VoiceWord { start: 2.8, end: 4.0, word: "样板段，让出发变得从容。".to_owned() },
                ],
            },
            NleSubtitleCueInput {
                start: 4.2,
                end: 7.0,
                text: "这是一句超过二十二个汉字的长纯文本字幕确保在竖屏安全框内自动换行".to_owned(),
                speaker: None,
                words: vec![],
            },
        ];
        let wrapped_ass = build_nle_ass_subtitles(&long_cues, "douyin", 720, 1280).expect("wrapped ass");
        assert!(wrapped_ass.contains("\\N"), "expected explicit \\N wrap in:\n{wrapped_ass}");
    }

    #[test]
    fn builds_multiclip_xfade_and_sidechain_ducking_filter_graph() {
        let req = NleRenderRequest {
            clips: vec![
                NleVideoClipInput {
                    source_path: "a.mp4".to_owned(),
                    media_type: "video".to_owned(),
                    source_start: 0.0,
                    source_end: 4.0,
                    speed: 1.0,
                    volume: 1.0,
                    fit: "cover".to_owned(),
                    motion_preset: None,
                    transition_after: "fade".to_owned(),
                    transition_duration: 0.5,
                    ..Default::default()
                },
                NleVideoClipInput {
                    source_path: "b.png".to_owned(),
                    media_type: "image".to_owned(),
                    source_start: 0.0,
                    source_end: 3.0,
                    speed: 1.0,
                    volume: 1.0,
                    fit: "cover".to_owned(),
                    motion_preset: Some("zoom_in".to_owned()),
                    transition_after: "none".to_owned(),
                    transition_duration: 0.0,
                    ..Default::default()
                },
            ],
            subtitles: vec![],
            subtitle_mode: "none".to_owned(),
            subtitle_preset: "douyin".to_owned(),
            voiceover_clips: vec![NleAudioClipInput {
                source_path: "vo.mp3".to_owned(),
                timeline_start: 0.5,
                source_start: 0.0,
                source_end: 5.0,
                volume: 1.0,
                fade_in: 0.1,
                fade_out: 0.1,
                duck_on_speech: true,
                ..Default::default()
            }],
            bgm_clips: vec![NleAudioClipInput {
                source_path: "bgm.mp3".to_owned(),
                timeline_start: 0.0,
                source_start: 0.0,
                source_end: 6.5,
                volume: 0.45,
                fade_in: 0.5,
                fade_out: 0.8,
                duck_on_speech: true,
                ..Default::default()
            }],
            overlays: vec![],
            ratio: "9:16".to_owned(),
            fps: Some(30),
            output_name: None,
            ..Default::default()
        };
        let (graph, dur, v_lbl, a_lbl) =
            build_nle_filter_graph(&req, &[true, false], 720, 1280, 30, None).expect("graph ok");
        assert!((dur - 6.5).abs() < 0.01, "expected 6.5 got {dur}");
        assert!(graph.contains("scale=1440:2560"), "expected 2x oversampled spatial stage before zoompan:\n{graph}");
        assert!(graph.contains("unsharp=3:3:0.30"), "expected subtle sharpening:\n{graph}");
        assert!(graph.contains("loudnorm=I=-16:TP=-1.5:LRA=11"), "expected EBU R128 loudness mastering:\n{graph}");
        assert!(graph.contains("xfade=transition=fade:duration=0.500:offset=3.500"));
        assert!(graph.contains("acrossfade=d=0.500"));
        assert!(graph.contains("sidechaincompress"));
        assert_eq!(v_lbl, "[vx1]");
        assert_eq!(a_lbl, "[amaster]");
    }

    #[test]
    fn probes_and_generates_mock_i2v_clip() {
        let Ok(_ffmpeg) = ffmpeg_path() else {
            return;
        };
        let tmp = std::env::temp_dir().join(format!("yc-nle-i2v-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&tmp).unwrap();
        crate::provider_mode::set(&tmp, crate::provider_mode::ProviderMode::Mock).unwrap();

        let status = probe_video_service_blocking(&tmp);
        assert!(status.configured);
        assert!(status.mock_mode);
        assert_eq!(status.protocol, "mock");

        let res = generate_i2v_clip_blocking(
            &tmp,
            &NleGenerateI2vRequest {
                prompt: "雪夜樱花树下缓慢推进特写，光影柔焦".to_owned(),
                first_frame_path: None,
                last_frame_path: None,
                ratio: Some("16:9".to_owned()),
                duration_sec: Some(5),
                ..Default::default()
            },
        )
        .expect("mock i2v clip ok");
        assert!(Path::new(&res.video_path).is_file());
        assert_eq!(res.width, Some(640));
        assert_eq!(res.height, Some(360));
        assert!(res.duration_sec >= 1.5);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn renders_real_multiclip_nle_composition_with_ffmpeg() {
        let Ok(ffmpeg) = ffmpeg_path() else {
            return;
        };
        let tmp = std::env::temp_dir().join(format!("yc-nle-test-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&tmp).unwrap();
        let data = UserData::at(tmp.clone());

        let clip1 = tmp.join("c1.mp4");
        let clip2 = tmp.join("c2.mp4");
        let bgm = tmp.join("bgm.mp3");
        for (p, color, freq) in [(&clip1, "blue", 330), (&clip2, "red", 440)] {
            let st = run_hidden_cmd(&ffmpeg)
                .args([
                    "-y", "-hide_banner", "-loglevel", "error",
                    "-f", "lavfi", "-i", &format!("color=c={color}:s=320x240:r=24:d=2.2"),
                    "-f", "lavfi", "-i", &format!("sine=frequency={freq}:sample_rate=44100:duration=2.2"),
                    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac",
                ])
                .arg(p)
                .status()
                .unwrap();
            assert!(st.success());
        }
        let st_bgm = run_hidden_cmd(&ffmpeg)
            .args([
                "-y", "-hide_banner", "-loglevel", "error",
                "-f", "lavfi", "-i", "sine=frequency=220:sample_rate=44100:duration=4.5",
                "-c:a", "libmp3lame",
            ])
            .arg(&bgm)
            .status()
            .unwrap();
        assert!(st_bgm.success());

        let req = NleRenderRequest {
            clips: vec![
                NleVideoClipInput {
                    source_path: clip1.to_string_lossy().to_string(),
                    media_type: "video".to_owned(),
                    source_start: 0.0,
                    source_end: 2.0,
                    speed: 1.0,
                    volume: 1.0,
                    fit: "cover".to_owned(),
                    motion_preset: None,
                    transition_after: "fade".to_owned(),
                    transition_duration: 0.4,
                    ..Default::default()
                },
                NleVideoClipInput {
                    source_path: clip2.to_string_lossy().to_string(),
                    media_type: "video".to_owned(),
                    source_start: 0.0,
                    source_end: 2.0,
                    speed: 1.0,
                    volume: 1.0,
                    fit: "cover".to_owned(),
                    motion_preset: None,
                    transition_after: "none".to_owned(),
                    transition_duration: 0.0,
                    ..Default::default()
                },
            ],
            subtitles: vec![NleSubtitleCueInput {
                start: 0.2,
                end: 2.8,
                text: "多轨合成测试".to_owned(),
                speaker: None,
                words: vec![
                    VoiceWord { start: 0.2, end: 1.2, word: "多轨".to_owned() },
                    VoiceWord { start: 1.2, end: 2.8, word: "合成测试".to_owned() },
                ],
            }],
            subtitle_mode: "burn".to_owned(),
            subtitle_preset: "douyin".to_owned(),
            voiceover_clips: vec![],
            bgm_clips: vec![NleAudioClipInput {
                source_path: bgm.to_string_lossy().to_string(),
                timeline_start: 0.0,
                source_start: 0.0,
                source_end: 3.6,
                volume: 0.35,
                fade_in: 0.2,
                fade_out: 0.3,
                duck_on_speech: true,
                ..Default::default()
            }],
            overlays: vec![],
            ratio: "16:9".to_owned(),
            fps: Some(24),
            output_name: Some("test-mix".to_owned()),
            ..Default::default()
        };

        let result = nle_render_video(&data, &req, None).expect("nle render ok");
        assert!(result.verified);
        assert!(Path::new(&result.output_path).is_file());
        assert!((result.actual_duration_sec - 3.6).abs() < 0.5, "got {}", result.actual_duration_sec);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn extracts_peaks_generates_bgm_and_renders_image_motion_plus_overlay_with_ffmpeg() {
        let Ok(ffmpeg) = ffmpeg_path() else {
            return;
        };
        let tmp = std::env::temp_dir().join(format!("yc-nle-p2-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&tmp).unwrap();
        let data = UserData::at(tmp.clone());

        let bg_img = tmp.join("bg.png");
        let ov_img = tmp.join("badge.png");
        for (p, color, sz) in [(&bg_img, "steelblue", "480x640"), (&ov_img, "orange", "120x120")] {
            let st = run_hidden_cmd(&ffmpeg)
                .args([
                    "-y", "-hide_banner", "-loglevel", "error",
                    "-f", "lavfi", "-i", &format!("color=c={color}:s={sz}:d=1"),
                    "-frames:v", "1",
                ])
                .arg(p)
                .status()
                .unwrap();
            assert!(st.success());
        }

        let bgm = generate_bgm_preset(&tmp, "warm_piano", Some(6.0)).expect("bgm preset ok");
        assert!(Path::new(&bgm.source_path).is_file());
        assert!(!bgm.waveform_peaks.is_empty());

        let sfx = generate_bgm_preset(&tmp, "sfx_whoosh", Some(0.8)).expect("sfx preset ok");
        assert!(Path::new(&sfx.source_path).is_file());

        let peaks = extract_audio_peaks(&tmp, &bgm.source_path, Some(48)).expect("peaks ok");
        assert_eq!(peaks.len(), 48);
        assert!(peaks.iter().all(|v| *v >= 0.08 && *v <= 1.0));

        let req = NleRenderRequest {
            clips: vec![
                NleVideoClipInput {
                    source_path: bg_img.to_string_lossy().to_string(),
                    media_type: "image".to_owned(),
                    source_start: 0.0,
                    source_end: 2.2,
                    speed: 1.0,
                    volume: 1.0,
                    fit: "contain".to_owned(),
                    motion_preset: Some("zoom_in".to_owned()),
                    transition_after: "none".to_owned(),
                    transition_duration: 0.0,
                    color_preset: Some("warm_film".to_owned()),
                    ..Default::default()
                },
                NleVideoClipInput {
                    source_path: bg_img.to_string_lossy().to_string(),
                    media_type: "image".to_owned(),
                    source_start: 0.0,
                    source_end: 2.3,
                    speed: 1.0,
                    volume: 1.0,
                    fit: "contain".to_owned(),
                    motion_preset: None,
                    transition_after: "flash".to_owned(),
                    transition_duration: 0.4,
                    color_preset: Some("bw".to_owned()),
                    ..Default::default()
                },
                NleVideoClipInput {
                    source_path: bg_img.to_string_lossy().to_string(),
                    media_type: "image".to_owned(),
                    source_start: 0.0,
                    source_end: 2.0,
                    speed: 1.0,
                    volume: 1.0,
                    fit: "contain".to_owned(),
                    motion_preset: None,
                    transition_after: "none".to_owned(),
                    transition_duration: 0.0,
                    color_preset: Some("vivid".to_owned()),
                    ..Default::default()
                },
            ],
            subtitles: vec![],
            subtitle_mode: "none".to_owned(),
            subtitle_preset: "xhs".to_owned(),
            voiceover_clips: vec![],
            bgm_clips: vec![
                NleAudioClipInput {
                    source_path: bgm.source_path,
                    timeline_start: 0.0,
                    source_start: 0.0,
                    source_end: 6.0,
                    volume: 0.55,
                    fade_in: 0.1,
                    fade_out: 0.2,
                    duck_on_speech: true,
                    ..Default::default()
                },
                NleAudioClipInput {
                    source_path: sfx.source_path,
                    timeline_start: 2.0,
                    source_start: 0.0,
                    source_end: 0.8,
                    volume: 0.78,
                    fade_in: 0.02,
                    fade_out: 0.08,
                    duck_on_speech: false,
                    role: Some("sfx".to_owned()),
                },
            ],
            overlays: vec![
                NleOverlayInput {
                    source_path: ov_img.to_string_lossy().to_string(),
                    media_type: "image".to_owned(),
                    timeline_start: 0.2,
                    duration_sec: 1.8,
                    x: 0.72,
                    y: 0.24,
                    scale: 0.3,
                    opacity: 0.9,
                    ..Default::default()
                },
                NleOverlayInput {
                    media_type: "text".to_owned(),
                    timeline_start: 0.4,
                    duration_sec: 2.5,
                    x: 0.5,
                    y: 0.16,
                    scale: 0.8,
                    opacity: 0.95,
                    text: Some("顶部重点花字测试".to_owned()),
                    text_style: Some("headline".to_owned()),
                    text_color: Some("#FFFFFF".to_owned()),
                    bg_color: Some("#FF7545".to_owned()),
                    font_size: Some(32.0),
                    ..Default::default()
                },
            ],
            ratio: "9:16".to_owned(),
            fps: Some(24),
            output_name: Some("test-p2-overlay".to_owned()),
            ..Default::default()
        };

        let result = nle_render_video(&data, &req, None).expect("p2 render ok");
        assert!(result.verified);
        assert_eq!(result.width, 720);
        assert_eq!(result.height, 1280);
        assert!((result.actual_duration_sec - 6.1).abs() < 0.45, "got {}", result.actual_duration_sec);
        let ffprobe = ffprobe_path().expect("ffprobe available");
        let v_out = run_hidden_cmd(&ffprobe)
            .args([
                "-v", "error", "-select_streams", "v:0",
                "-show_entries", "stream=duration", "-of", "csv=p=0",
            ])
            .arg(&result.output_path)
            .output()
            .unwrap();
        let v_dur: f64 = String::from_utf8_lossy(&v_out.stdout).trim().parse().unwrap_or(0.0);
        assert!((v_dur - 6.1).abs() < 0.45, "video stream truncated! got {v_dur}s");
        assert!(tmp.join("nle.log").is_file());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn renders_blur_fill_and_canvas_transform_with_ffmpeg() {
        let Ok(ffmpeg) = ffmpeg_path() else {
            return;
        };
        let tmp = std::env::temp_dir().join(format!("yc-nle-blur-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&tmp).unwrap();
        let data = UserData::at(tmp.clone());

        let land_vid = tmp.join("land.mp4");
        let land_img = tmp.join("land.png");
        let st_v = run_hidden_cmd(&ffmpeg)
            .args([
                "-y", "-hide_banner", "-loglevel", "error",
                "-f", "lavfi", "-i", "color=c=teal:s=640x360:r=24:d=2.0",
                "-c:v", "libx264", "-pix_fmt", "yuv420p",
            ])
            .arg(&land_vid)
            .status()
            .unwrap();
        assert!(st_v.success());

        let st_i = run_hidden_cmd(&ffmpeg)
            .args([
                "-y", "-hide_banner", "-loglevel", "error",
                "-f", "lavfi", "-i", "color=c=coral:s=640x360:d=1",
                "-frames:v", "1",
            ])
            .arg(&land_img)
            .status()
            .unwrap();
        assert!(st_i.success());

        let req = NleRenderRequest {
            clips: vec![
                NleVideoClipInput {
                    source_path: land_vid.to_string_lossy().to_string(),
                    media_type: "video".to_owned(),
                    source_start: 0.0,
                    source_end: 1.8,
                    speed: 1.0,
                    volume: 1.0,
                    fit: "blur_fill".to_owned(),
                    scale: Some(0.92),
                    offset_x: Some(0.04),
                    offset_y: Some(-0.03),
                    transition_after: "dissolve".to_owned(),
                    transition_duration: 0.4,
                    ..Default::default()
                },
                NleVideoClipInput {
                    source_path: land_img.to_string_lossy().to_string(),
                    media_type: "image".to_owned(),
                    source_start: 0.0,
                    source_end: 1.8,
                    speed: 1.0,
                    volume: 1.0,
                    fit: "blur_fill".to_owned(),
                    motion_preset: Some("zoom_in".to_owned()),
                    transition_after: "none".to_owned(),
                    transition_duration: 0.0,
                    ..Default::default()
                },
            ],
            subtitles: vec![],
            subtitle_mode: "none".to_owned(),
            subtitle_preset: "douyin".to_owned(),
            voiceover_clips: vec![],
            bgm_clips: vec![],
            overlays: vec![],
            ratio: "9:16".to_owned(),
            fps: Some(24),
            output_name: Some("test-blur-fill".to_owned()),
            ..Default::default()
        };

        let result = nle_render_video(&data, &req, None).expect("blur_fill render ok");
        assert!(result.verified);
        assert_eq!(result.width, 720);
        assert_eq!(result.height, 1280);
        assert!((result.actual_duration_sec - 3.2).abs() < 0.45, "got {}", result.actual_duration_sec);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn normalizes_natural_shots_and_applies_vlm_scores() {
        // 合并 < 0.65s 碎片镜，保留真实大跨度自然镜
        let raw = vec![(0.0, 2.09), (2.09, 2.40), (2.40, 6.72), (6.72, 15.35), (15.35, 15.60)];
        let norm = normalize_natural_shots(&raw, 15.60);
        assert_eq!(norm.len(), 3);
        assert!(norm[0].1 >= 2.09);
        assert_eq!(norm.last().unwrap().1, 15.60);

        let mut segs = vec![
            NleShotSegment {
                source_path: "a.mp4".to_owned(),
                in_sec: 0.0,
                out_sec: 2.09,
                duration_sec: 2.09,
                score: 0.7,
                energy: "medium".to_owned(),
                label: "old".to_owned(),
                summary: "".to_owned(),
                thumb_path: None,
                ..Default::default()
            },
        ];
        let applied = apply_vlm_shot_scores(
            r#"[{"idx":0,"score":0.95,"energy":"intense","label":"泪目转身","summary":"高光特写"}]"#,
            &mut segs,
        );
        assert!(applied);
        assert_eq!(segs[0].score, 0.95);
        assert_eq!(segs[0].energy, "intense");
        assert_eq!(segs[0].label, "泪目转身");
    }

    #[test]
    fn expands_music_queries_and_parses_openverse_json() {
        assert_eq!(expand_music_search_query("日漫纯爱钢琴"), "anime piano");
        assert_eq!(expand_music_search_query("鸟之诗"), "Tori no Uta");
        assert_eq!(expand_music_search_query("八音盒纯音乐"), "music box");
        assert_eq!(expand_music_search_query("悲伤催泪钢琴"), "sad piano");
        assert_eq!(expand_music_search_query("治愈温柔钢琴"), "warm gentle piano");
        assert_eq!(expand_music_search_query("轻快鼓点"), "upbeat beat");

        let sample = serde_json::json!({
            "results": [
                {
                    "id": "track-1",
                    "title": "Sakura Memories",
                    "creator": "Kana",
                    "url": "https://cdn.example.com/sakura.mp3",
                    "duration": 24500,
                    "license": "by",
                    "source": "jamendo",
                    "filetype": "mp3",
                    "tags": [{ "name": "piano" }]
                },
                {
                    "id": "bad",
                    "title": "No URL",
                    "url": "javascript:alert(1)"
                }
            ]
        });
        let tracks = parse_openverse_audio_response(&sample);
        assert_eq!(tracks.len(), 1);
        assert_eq!(tracks[0].title, "Sakura Memories");
        assert_eq!(tracks[0].duration_sec, Some(24.5));
        assert_eq!(tracks[0].license, "CC BY");
        assert_eq!(tracks[0].source, "openverse:jamendo");

        assert_eq!(parse_archive_length_secs("03:25"), Some(205.0));
        assert!(download_music_track_blocking(Path::new("."), "http://127.0.0.1:8080/a.mp3", None).is_err());
    }

    #[test]
    fn filters_openverse_short_sfx_and_prioritizes_full_tracks() {
        let raw = vec![
            NleMusicLibraryTrack {
                id: "sfx-short".to_owned(),
                title: "Doorbell Click SFX".to_owned(),
                creator: "u1".to_owned(),
                duration_sec: Some(4.2),
                license: "CC0".to_owned(),
                source: "openverse:freesound".to_owned(),
                stream_url: "https://ex/1.mp3".to_owned(),
                detail_url: "https://ex/1".to_owned(),
                filetype: "mp3".to_owned(),
                tags: vec!["sfx".to_owned()],
            },
            NleMusicLibraryTrack {
                id: "fs-long".to_owned(),
                title: "Ambient Piano Pad".to_owned(),
                creator: "u2".to_owned(),
                duration_sec: Some(36.0),
                license: "CC BY".to_owned(),
                source: "openverse:freesound".to_owned(),
                stream_url: "https://ex/2.mp3".to_owned(),
                detail_url: "https://ex/2".to_owned(),
                filetype: "mp3".to_owned(),
                tags: vec!["piano".to_owned()],
            },
            NleMusicLibraryTrack {
                id: "jam-full".to_owned(),
                title: "Winter Snow Ballad".to_owned(),
                creator: "u3".to_owned(),
                duration_sec: Some(110.0),
                license: "CC BY".to_owned(),
                source: "openverse:jamendo".to_owned(),
                stream_url: "https://ex/3.mp3".to_owned(),
                detail_url: "https://ex/3".to_owned(),
                filetype: "mp3".to_owned(),
                tags: vec!["piano".to_owned()],
            },
        ];

        let music_only = filter_and_rank_music_tracks(raw.clone(), false);
        assert_eq!(music_only.len(), 2);
        assert_eq!(music_only[0].id, "jam-full");
        assert_eq!(music_only[1].id, "fs-long");

        let sfx_allowed = filter_and_rank_music_tracks(raw, true);
        assert_eq!(sfx_allowed.len(), 3);
    }

    #[test]
    fn parses_sakugabooru_posts_and_filters_safe_hd_videos() {
        assert_eq!(expand_anime_search_tags("麻枝准 风景"), "clannad background_animation rating:s");
        let payload = serde_json::json!([
            {
                "id": 1001,
                "tags": "clannad snow kyoto_animation",
                "file_url": "https://www.sakugabooru.com/data/low.mp4",
                "preview_url": "https://www.sakugabooru.com/data/preview/low.jpg",
                "width": 640,
                "height": 360,
                "file_size": 500000,
                "file_ext": "mp4",
                "rating": "s"
            },
            {
                "id": 1002,
                "tags": "clannad sakura character_acting",
                "file_url": "https://www.sakugabooru.com/data/hd.mp4",
                "preview_url": "https://www.sakugabooru.com/data/preview/hd.jpg",
                "width": 1920,
                "height": 1080,
                "file_size": 4200000,
                "file_ext": "mp4",
                "rating": "s"
            },
            {
                "id": 1003,
                "tags": "explicit",
                "file_url": "https://www.sakugabooru.com/data/q.mp4",
                "preview_url": "https://www.sakugabooru.com/data/preview/q.jpg",
                "width": 1920,
                "height": 1080,
                "file_size": 3000000,
                "file_ext": "mp4",
                "rating": "q"
            }
        ]);

        let (clips, filtered_low) = parse_sakugabooru_posts(&payload, 720);
        assert_eq!(filtered_low, 1);
        assert_eq!(clips.len(), 1);
        assert_eq!(clips[0].id, "sb-1002");
        assert_eq!(clips[0].quality_tier, "1080P+");
        assert_eq!(clips[0].width, 1920);
    }

    #[test]
    fn rejects_formal_render_when_voiceover_exceeds_video_and_marks_draft_unverified() {
        let tmp = std::env::temp_dir().join(format!("yuncai-nle-vo-guard-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&tmp).unwrap();
        let data = UserData::at(tmp.clone());
        let ff = ffmpeg_path().expect("ffmpeg available");

        let img = tmp.join("frame.png");
        let vo = tmp.join("long_vo.wav");
        assert!(run_hidden_cmd(&ff)
            .args(["-y", "-f", "lavfi", "-i", "color=c=navy:s=640x360:d=1", "-frames:v", "1"])
            .arg(&img)
            .status()
            .unwrap()
            .success());
        assert!(run_hidden_cmd(&ff)
            .args(["-y", "-f", "lavfi", "-i", "sine=frequency=520:duration=4.5"])
            .arg(&vo)
            .status()
            .unwrap()
            .success());

        let base_req = NleRenderRequest {
            clips: vec![NleVideoClipInput {
                source_path: img.to_string_lossy().to_string(),
                media_type: "image".to_owned(),
                source_start: 0.0,
                source_end: 1.8,
                speed: 1.0,
                volume: 0.0,
                fit: "cover".to_owned(),
                transition_after: "none".to_owned(),
                transition_duration: 0.0,
                ..Default::default()
            }],
            voiceover_clips: vec![NleAudioClipInput {
                source_path: vo.to_string_lossy().to_string(),
                timeline_start: 0.0,
                source_start: 0.0,
                source_end: 4.5,
                volume: 1.0,
                fade_in: 0.05,
                fade_out: 0.05,
                duck_on_speech: false,
                ..Default::default()
            }],
            subtitle_mode: "none".to_owned(),
            ratio: "16:9".to_owned(),
            fps: Some(24),
            output_name: Some("vo-truncated".to_owned()),
            allow_draft: false,
            ..Default::default()
        };

        let formal_err = nle_render_video(&data, &base_req, None).expect_err("must block truncated voiceover");
        assert!(formal_err.contains("拒绝截断人声导出"), "unexpected err: {formal_err}");
        assert!(
            !tmp.join("videos").exists()
                || std::fs::read_dir(tmp.join("videos")).unwrap().count() == 0,
            "rejected formal render must not leave published files"
        );

        let mut draft_req = base_req;
        draft_req.allow_draft = true;
        let draft_res = nle_render_video(&data, &draft_req, None).expect("draft export allowed");
        assert!(!draft_res.verified, "draft with truncated voiceover must not report verified=true");
        assert!(!draft_res.blocking_defects.is_empty());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn verifies_multitrack_audio_stream_durations_and_detects_corrupt_or_silent_outputs() {
        let tmp = std::env::temp_dir().join(format!("yuncai-nle-verify-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&tmp).unwrap();
        let data = UserData::at(tmp.clone());
        let ff = ffmpeg_path().expect("ffmpeg available");

        let vid = tmp.join("clip.mp4");
        let vo1 = tmp.join("vo1.wav");
        let vo2 = tmp.join("vo2.wav");
        let bgm = tmp.join("bgm.wav");
        assert!(run_hidden_cmd(&ff)
            .args([
                "-y", "-f", "lavfi", "-i", "testsrc=size=640x360:rate=24:duration=2.5",
                "-c:v", "libx264", "-pix_fmt", "yuv420p"
            ])
            .arg(&vid)
            .status()
            .unwrap()
            .success());
        assert!(run_hidden_cmd(&ff)
            .args(["-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=2.0"])
            .arg(&vo1)
            .status()
            .unwrap()
            .success());
        assert!(run_hidden_cmd(&ff)
            .args(["-y", "-f", "lavfi", "-i", "sine=frequency=660:duration=2.2"])
            .arg(&vo2)
            .status()
            .unwrap()
            .success());
        assert!(run_hidden_cmd(&ff)
            .args(["-y", "-f", "lavfi", "-i", "sine=frequency=220:duration=5.0"])
            .arg(&bgm)
            .status()
            .unwrap()
            .success());

        // 2 段 2.5s 视频 + 0.4s 转场 => 4.6s 画面，延迟到 2.2s 的第二段口播结束后为 4.4s（过去 amix=duration=first 易险些截断）
        let req = NleRenderRequest {
            clips: vec![
                NleVideoClipInput {
                    source_path: vid.to_string_lossy().to_string(),
                    media_type: "video".to_owned(),
                    source_start: 0.0,
                    source_end: 2.5,
                    speed: 1.0,
                    volume: 0.0,
                    fit: "cover".to_owned(),
                    transition_after: "dissolve".to_owned(),
                    transition_duration: 0.4,
                    ..Default::default()
                },
                NleVideoClipInput {
                    source_path: vid.to_string_lossy().to_string(),
                    media_type: "video".to_owned(),
                    source_start: 0.0,
                    source_end: 2.5,
                    speed: 1.0,
                    volume: 0.0,
                    fit: "cover".to_owned(),
                    transition_after: "none".to_owned(),
                    transition_duration: 0.0,
                    ..Default::default()
                },
            ],
            voiceover_clips: vec![
                NleAudioClipInput {
                    source_path: vo1.to_string_lossy().to_string(),
                    timeline_start: 0.0,
                    source_start: 0.0,
                    source_end: 2.0,
                    volume: 1.0,
                    fade_in: 0.03,
                    fade_out: 0.03,
                    duck_on_speech: false,
                    ..Default::default()
                },
                NleAudioClipInput {
                    source_path: vo2.to_string_lossy().to_string(),
                    timeline_start: 2.2,
                    source_start: 0.0,
                    source_end: 2.2,
                    volume: 1.0,
                    fade_in: 0.03,
                    fade_out: 0.03,
                    duck_on_speech: false,
                    ..Default::default()
                },
            ],
            bgm_clips: vec![NleAudioClipInput {
                source_path: bgm.to_string_lossy().to_string(),
                timeline_start: 0.0,
                source_start: 0.0,
                source_end: 4.6,
                volume: 0.35,
                fade_in: 0.1,
                fade_out: 0.2,
                duck_on_speech: true,
                ..Default::default()
            }],
            subtitle_mode: "none".to_owned(),
            ratio: "16:9".to_owned(),
            fps: Some(24),
            output_name: Some("verified-atomic".to_owned()),
            ..Default::default()
        };

        let res = nle_render_video(&data, &req, None).expect("multitrack render verified");
        assert!(res.verified, "defects: {:?}", res.blocking_defects);
        assert!(res.decode_ok);
        assert!(res.has_audio);
        assert!(res.output_hash.as_deref().unwrap_or("").starts_with("sha256:"));
        assert!(res.audio_duration_sec.unwrap_or(0.0) >= 3.8);
        assert!(!res.output_path.contains(".tmp.mp4"));

        // 负向用例 1：无音频流但声明有口播的假成片必须拦截
        let no_audio_mp4 = tmp.join("no_audio.mp4");
        assert!(run_hidden_cmd(&ff)
            .args([
                "-y", "-f", "lavfi", "-i", "testsrc=size=1280x720:rate=24:duration=4.6",
                "-an", "-c:v", "libx264", "-pix_fmt", "yuv420p"
            ])
            .arg(&no_audio_mp4)
            .status()
            .unwrap()
            .success());
        let no_audio_v = verify_rendered_mp4_for_delivery(&no_audio_mp4, &req, 4.6, 1280, 720, true, 4.4)
            .expect("verify runs");
        assert!(!no_audio_v.blocking_defects.is_empty());
        assert!(no_audio_v.blocking_defects.iter().any(|d| d.contains("缺少音频流")));

        // 负向用例 2：损坏文件必须拦截
        let corrupt = tmp.join("corrupt.mp4");
        std::fs::write(&corrupt, b"not-a-valid-mp4").unwrap();
        let corrupt_v = verify_rendered_mp4_for_delivery(&corrupt, &req, 4.6, 1280, 720, true, 4.4)
            .expect("verify returns structured error");
        assert!(!corrupt_v.decode_ok);
        assert!(!corrupt_v.blocking_defects.is_empty());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn i2v_job_ledger_persists_checkpoint_and_prevents_duplicate_submit() {
        let tmp = std::env::temp_dir().join(format!("yuncai-nle-i2v-ledger-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&tmp).unwrap();
        let p_hash = compute_i2v_params_hash("少女在雪夜转身看信封", "16:9", 4, Some("kf1.png"), None, "seedance");
        let rec = NleVideoJobRecord {
            job_id: "vjob-test-1".to_owned(),
            params_hash: p_hash.clone(),
            project_id: Some("vidp-story-1".to_owned()),
            shot_id: Some("shot-1".to_owned()),
            provider_label: "Seedance".to_owned(),
            protocol: "volcengine_seedance".to_owned(),
            model: "seedance".to_owned(),
            upstream_job_id: "upstream-123".to_owned(),
            status: "reconcile_pending".to_owned(),
            video_path: None,
            error: Some("轮询超时".to_owned()),
            retries: 0,
            created_at: 100,
            updated_at: 120,
        };
        upsert_nle_video_job(&tmp, rec).expect("save checkpoint ok");
        let loaded = load_nle_video_jobs(&tmp);
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].params_hash, p_hash);
        assert_eq!(loaded[0].upstream_job_id, "upstream-123");
        assert_eq!(loaded[0].status, "reconcile_pending");

        // 模拟重启后核账完成：原 job_id 更新为 succeeded 而非新建重复任务
        let mut completed = loaded[0].clone();
        completed.status = "succeeded".to_owned();
        completed.video_path = Some("videos/shot-1.mp4".to_owned());
        completed.retries = 1;
        upsert_nle_video_job(&tmp, completed).expect("update checkpoint ok");
        let loaded2 = load_nle_video_jobs(&tmp);
        assert_eq!(loaded2.len(), 1);
        assert_eq!(loaded2[0].status, "succeeded");
        assert_eq!(loaded2[0].retries, 1);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn renders_and_verifies_isolated_cases_a_b_c_when_present() {
        let verify_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../../.tmp-test/verify-2026-12-14");
        let req_dir = verify_root.join("requests");
        if !req_dir.is_dir() {
            return;
        }
        let out_root = verify_root.join("outputs");
        std::fs::create_dir_all(&out_root).unwrap();
        let data = UserData::at(out_root.clone());

        // 确保隔离媒体池具备新版 v2 节奏合成预览配乐，不把旧单频正弦长鸣当钢琴音乐
        if let Ok(flash_bgm) = generate_bgm_preset(&verify_root.join("isolated-data"), "flash_groove", Some(24.0)) {
            let dst_media = verify_root.join("isolated-data/media/nle-bgm-flash_groove-v2-24s.mp3");
            let _ = std::fs::copy(&flash_bgm.source_path, &dst_media);
        }
        if let Ok(sfx_w) = generate_bgm_preset(&verify_root.join("isolated-data"), "sfx_whoosh", Some(0.8)) {
            let _ = std::fs::copy(&sfx_w.source_path, verify_root.join("isolated-data/media/nle-sfx-whoosh-v2.mp3"));
        }
        if let Ok(sfx_b) = generate_bgm_preset(&verify_root.join("isolated-data"), "sfx_boom", Some(1.2)) {
            let _ = std::fs::copy(&sfx_b.source_path, verify_root.join("isolated-data/media/nle-sfx-boom-v2.mp3"));
        }

        let mut cases = vec![
            ("caseA1_voiceover", "render-req-A1-voiceover.json", true),
            ("caseA2_flash24s", "render-req-A2-flash24s.json", true),
            ("caseB_story12s", "render-req-B-story12s.json", true),
            ("caseC_shortcut25s", "render-req-C-shortcut25s.json", true),
            ("caseC_truncated_negative", "render-req-C-truncated-negative.json", false),
        ];
        if req_dir.join("render-req-A2-film-v2.json").is_file() {
            cases.insert(2, ("caseA2_film_v2", "render-req-A2-film-v2.json", true));
        }
        if req_dir.join("render-req-C-full118s.json").is_file() {
            cases.insert(4, ("caseC_full118s", "render-req-C-full118s.json", true));
        }

        let mut report_rows = Vec::new();
        for (name, file, expect_ok) in cases {
            let p = req_dir.join(file);
            assert!(p.is_file(), "missing request spec {}", p.display());
            let raw = std::fs::read_to_string(&p).unwrap();
            let req: NleRenderRequest = serde_json::from_str(&raw).expect("valid render request json");
            let res = nle_render_video(&data, &req, None);
            if expect_ok {
                let ok = res.unwrap_or_else(|e| panic!("{name} failed: {e}"));
                assert!(ok.verified, "{name} expected verified=true, defects={:?}", ok.blocking_defects);
                assert!(ok.decode_ok, "{name} decode_ok");
                assert!(ok.has_audio, "{name} has_audio");
                assert!(Path::new(&ok.output_path).is_file());
                report_rows.push(serde_json::json!({
                    "case": name,
                    "status": "VERIFIED",
                    "result": ok,
                }));
            } else {
                let err = res.expect_err(&format!("{name} must be rejected cleanly"));
                report_rows.push(serde_json::json!({
                    "case": name,
                    "status": "REJECTED_AS_EXPECTED",
                    "error": err,
                }));
            }
        }

        let report_path = verify_root.join("verification-report.json");
        std::fs::write(&report_path, serde_json::to_string_pretty(&report_rows).unwrap()).unwrap();
    }

    #[test]
    fn renders_split_tb_and_diag_slash_with_showoff_xfade() {
        let Ok(ffmpeg) = ffmpeg_path() else {
            return;
        };
        let temp_dir = std::env::temp_dir().join(format!(
            "yuncai-nle-split-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&temp_dir).unwrap();
        let clip_a = temp_dir.join("clip_a.mp4");
        let clip_b = temp_dir.join("clip_b.mp4");
        let make_clip = |dst: &Path, src: &str| {
            let st = run_hidden_cmd(&ffmpeg)
                .args([
                    "-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", src,
                    "-c:v", "libx264", "-pix_fmt", "yuv420p",
                ])
                .arg(dst)
                .status()
                .unwrap();
            assert!(st.success());
        };
        make_clip(&clip_a, "color=c=#2B4C7E:s=640x360:r=24:d=3.0");
        make_clip(&clip_b, "color=c=#E67E22:s=640x360:r=24:d=3.0");

        let data = UserData::at(temp_dir.join("out"));
        let res = nle_render_video(
            &data,
            &NleRenderRequest {
                clips: vec![
                    NleVideoClipInput {
                        source_path: clip_a.to_string_lossy().into_owned(),
                        media_type: "video".to_owned(),
                        source_start: 0.0,
                        source_end: 2.0,
                        speed: 1.0,
                        volume: 0.0,
                        fit: "cover".to_owned(),
                        transition_after: "split_v".to_owned(),
                        transition_duration: 0.4,
                        split_mode: Some("split_tb_merge".to_owned()),
                        companion_source_path: Some(clip_b.to_string_lossy().into_owned()),
                        companion_source_start: Some(0.0),
                        companion_source_end: Some(2.0),
                        impact_fx: Some("cinema_open".to_owned()),
                        ..Default::default()
                    },
                    NleVideoClipInput {
                        source_path: clip_b.to_string_lossy().into_owned(),
                        media_type: "video".to_owned(),
                        source_start: 0.0,
                        source_end: 2.0,
                        speed: 1.0,
                        volume: 0.0,
                        fit: "cover".to_owned(),
                        transition_after: "diag_tl".to_owned(),
                        transition_duration: 0.4,
                        split_mode: Some("triptych_3".to_owned()),
                        companion_source_path: Some(clip_a.to_string_lossy().into_owned()),
                        companion_source_start: Some(0.0),
                        companion_source_end: Some(2.0),
                        third_source_path: Some(clip_b.to_string_lossy().into_owned()),
                        third_source_start: Some(0.2),
                        third_source_end: Some(2.2),
                        impact_fx: Some("rgb_punch".to_owned()),
                        ..Default::default()
                    },
                    NleVideoClipInput {
                        source_path: clip_b.to_string_lossy().into_owned(),
                        media_type: "video".to_owned(),
                        source_start: 0.0,
                        source_end: 2.0,
                        speed: 1.0,
                        volume: 0.0,
                        fit: "cover".to_owned(),
                        transition_after: "none".to_owned(),
                        transition_duration: 0.0,
                        impact_fx: Some("zoom_punch".to_owned()),
                        ..Default::default()
                    },
                ],
                subtitles: vec![],
                subtitle_mode: "none".to_owned(),
                subtitle_preset: "classic".to_owned(),
                voiceover_clips: vec![],
                bgm_clips: vec![],
                overlays: vec![],
                ratio: "16:9".to_owned(),
                fps: Some(24),
                output_name: Some("test-split-showoff".to_owned()),
                allow_draft: true,
                target_duration_sec: None,
                protected_voiceover_end_sec: None,
                exempt_static_ranges: vec![],
                ..Default::default()
            },
            None,
        )
        .expect("split_tb + diag_slash + split_v + diag_tl render");
        assert!(res.verified && res.decode_ok);
        assert!(Path::new(&res.output_path).is_file());
        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn computes_thumb_visual_metrics_and_parses_vlm_shot_metadata() {
        let tmp = std::env::temp_dir().join(format!("yc-nle-metrics-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&tmp).unwrap();

        // 左侧强对比高光方块（应测得 focal_point.x < 0.35）
        let left_img_path = tmp.join("left_focus.png");
        let mut left_img = image::RgbImage::from_pixel(96, 54, image::Rgb([30, 30, 34]));
        for y in 10..44 {
            for x in 8..28 {
                left_img.put_pixel(x, y, image::Rgb([235, 240, 248]));
            }
        }
        left_img.save(&left_img_path).unwrap();

        // 右侧亮场（应测得更高 avg_luma 与 focal_point.x > 0.65）
        let right_img_path = tmp.join("right_bright.png");
        let mut right_img = image::RgbImage::from_pixel(96, 54, image::Rgb([195, 200, 210]));
        for y in 12..42 {
            for x in 68..88 {
                right_img.put_pixel(x, y, image::Rgb([25, 28, 35]));
            }
        }
        right_img.save(&right_img_path).unwrap();

        let (luma_l, fp_l) = compute_thumb_visual_metrics(&left_img_path).expect("left metrics");
        let (luma_r, fp_r) = compute_thumb_visual_metrics(&right_img_path).expect("right metrics");
        assert!(fp_l.x < 0.35, "expected left focal x < 0.35, got {}", fp_l.x);
        assert!(fp_r.x > 0.65, "expected right focal x > 0.65, got {}", fp_r.x);
        assert!(luma_r > luma_l + 0.3, "expected right luma ({luma_r}) > left ({luma_l})");

        let mut segs = vec![NleShotSegment {
            source_path: "a.mp4".to_owned(),
            in_sec: 0.0,
            out_sec: 2.0,
            duration_sec: 2.0,
            score: 0.7,
            energy: "medium".to_owned(),
            label: "old".to_owned(),
            summary: String::new(),
            thumb_path: None,
            ..Default::default()
        }];
        let ok = apply_vlm_shot_scores(
            r#"[{"idx":0,"score":0.93,"energy":"intense","phase":"opening","shotScale":"CU","motionDirection":"push","focalPoint":{"x":0.41,"y":0.33},"label":"雪地回眸","summary":"近景特写人物回眸"}]"#,
            &mut segs,
        );
        assert!(ok);
        assert_eq!(segs[0].shot_scale.as_deref(), Some("CU"));
        assert_eq!(segs[0].motion_direction.as_deref(), Some("push"));
        assert_eq!(segs[0].phase.as_deref(), Some("opening"));
        let fp = segs[0].focal_point.as_ref().expect("vlm focalPoint parsed");
        assert!((fp.x - 0.41).abs() < 0.005);
        assert!((fp.y - 0.33).abs() < 0.005);

        // 验证批次局部 idx (0..N-1) 与全局 idx 均能正确映射到 batch_indices，绝不覆盖前批 shots[0]
        let mut batch_segs = vec![
            segs[0].clone(),
            NleShotSegment {
                source_path: "b.mp4".to_owned(),
                in_sec: 0.0,
                out_sec: 2.0,
                duration_sec: 2.0,
                score: 0.6,
                energy: "medium".to_owned(),
                label: "rule-b1".to_owned(),
                ..Default::default()
            },
            NleShotSegment {
                source_path: "b.mp4".to_owned(),
                in_sec: 2.0,
                out_sec: 4.0,
                duration_sec: 2.0,
                score: 0.6,
                energy: "medium".to_owned(),
                label: "rule-b2".to_owned(),
                ..Default::default()
            },
        ];
        let batch_ok = apply_vlm_shot_scores_batch(
            r#"[{"idx":0,"score":0.95,"energy":"intense","phase":"climax","label":"盛夏向日葵"},{"idx":2,"score":0.22,"energy":"calm","phase":"ending","label":"走廊跌倒违和"}]"#,
            &mut batch_segs,
            Some(&[1, 2]),
        );
        assert!(batch_ok);
        assert_eq!(batch_segs[0].label, "雪地回眸");
        assert_eq!(batch_segs[1].label, "盛夏向日葵");
        assert_eq!(batch_segs[1].phase.as_deref(), Some("climax"));
        assert_eq!(batch_segs[2].label, "走廊跌倒违和");
        assert!(batch_segs[2].score <= 0.30);

        // 验证带前言 [图0] 及尾部截断 JSON 仍可安全回收已完整闭合的对象
        let salvaged_ok = apply_vlm_shot_scores_batch(
            "关于[图0]评估：\n```json\n[{\"idx\":0,\"score\":0.89,\"label\":\"雪原微风\",\"phase\":\"opening\"},{\"idx\":1,\"score\":0.18,\"label\":\"未完截断",
            &mut batch_segs,
            Some(&[1, 2]),
        );
        assert!(salvaged_ok);
        assert_eq!(batch_segs[1].label, "雪原微风");
        assert_eq!(batch_segs[1].phase.as_deref(), Some("opening"));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn builds_and_renders_silence_drop_with_sfx_preserved() {
        let Ok(ffmpeg) = ffmpeg_path() else {
            return;
        };
        let tmp = std::env::temp_dir().join(format!("yc-nle-silencedrop-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&tmp).unwrap();
        let data = UserData::at(tmp.join("out"));

        let vid = tmp.join("clip.mp4");
        let bgm = tmp.join("bgm.wav");
        let sfx = tmp.join("riser.wav");
        assert!(run_hidden_cmd(&ffmpeg)
            .args([
                "-y", "-f", "lavfi", "-i", "testsrc=size=640x360:rate=24:duration=4.2",
                "-c:v", "libx264", "-pix_fmt", "yuv420p"
            ])
            .arg(&vid)
            .status()
            .unwrap()
            .success());
        assert!(run_hidden_cmd(&ffmpeg)
            .args(["-y", "-f", "lavfi", "-i", "sine=frequency=220:duration=4.5"])
            .arg(&bgm)
            .status()
            .unwrap()
            .success());
        assert!(run_hidden_cmd(&ffmpeg)
            .args(["-y", "-f", "lavfi", "-i", "sine=frequency=880:duration=0.9"])
            .arg(&sfx)
            .status()
            .unwrap()
            .success());

        let req = NleRenderRequest {
            clips: vec![NleVideoClipInput {
                source_path: vid.to_string_lossy().into_owned(),
                media_type: "video".to_owned(),
                source_start: 0.0,
                source_end: 4.0,
                speed: 1.0,
                volume: 0.0,
                fit: "cover".to_owned(),
                transition_after: "none".to_owned(),
                transition_duration: 0.0,
                ..Default::default()
            }],
            bgm_clips: vec![
                NleAudioClipInput {
                    source_path: bgm.to_string_lossy().into_owned(),
                    timeline_start: 0.0,
                    source_start: 0.0,
                    source_end: 4.0,
                    volume: 0.8,
                    fade_in: 0.1,
                    fade_out: 0.2,
                    duck_on_speech: false,
                    role: Some("music".to_owned()),
                },
                NleAudioClipInput {
                    source_path: sfx.to_string_lossy().into_owned(),
                    timeline_start: 1.9,
                    source_start: 0.0,
                    source_end: 0.9,
                    volume: 0.85,
                    fade_in: 0.05,
                    fade_out: 0.05,
                    duck_on_speech: false,
                    role: Some("sfx".to_owned()),
                },
            ],
            silence_drop_ranges: vec![NleTimeRangeInput {
                start_sec: 1.8,
                end_sec: 2.6,
            }],
            subtitle_mode: "none".to_owned(),
            ratio: "16:9".to_owned(),
            fps: Some(24),
            output_name: Some("test-silence-drop".to_owned()),
            allow_draft: true,
            ..Default::default()
        };

        let (graph, _dur, _v, _a) =
            build_nle_filter_graph(&req, &[false], 1280, 720, 24, None).expect("graph ok");
        assert!(
            graph.contains("between(t,1.800,2.600)") && graph.contains("[bgm_music_drop]"),
            "expected silence drop filter on music:\n{graph}"
        );
        assert!(graph.contains("[sfx_pad]"), "expected preserved SFX lane:\n{graph}");

        let res = nle_render_video(&data, &req, None).expect("silence drop render ok");
        assert!(res.verified && res.decode_ok && res.has_audio);
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    #[ignore = "仅在明确注入环境变量密钥并验证真实线上免费 VLM 识镜时手动运行"]
    fn live_vlm_scan_and_register_providers_from_env() {
        let local_app = std::env::var("LOCALAPPDATA").expect("LOCALAPPDATA set");
        let base_root = PathBuf::from(&local_app).join("云章");
        let saios_root = base_root.join("saios");
        let verify_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../../.tmp-test/verify-2026-12-14");
        let iso_root = verify_root.join("isolated-data");
        std::fs::create_dir_all(&iso_root).unwrap();

        let sf_key = std::env::var("YC_LIVE_SF_KEY").ok().map(|s| s.trim().to_owned()).filter(|s| !s.is_empty());
        let bm_key = std::env::var("YC_LIVE_BM_KEY").ok().map(|s| s.trim().to_owned()).filter(|s| !s.is_empty());

        for root_dir in [&saios_root, &base_root, &iso_root] {
            if let Some(ref k) = sf_key {
                crate::models::save(
                    root_dir,
                    Some("m-vlm-siliconflow".to_owned()),
                    "硅基流动 VLM (Qwen3-VL)".to_owned(),
                    "https://api.siliconflow.cn/v1".to_owned(),
                    "Qwen/Qwen3-VL-8B-Instruct".to_owned(),
                    String::new(),
                    "chat".to_owned(),
                    Some(k.clone()),
                    false,
                    None,
                )
                .expect("save siliconflow vlm provider");
            }
            if let Some(ref k) = bm_key {
                crate::models::save(
                    root_dir,
                    Some("m-vlm-bigmodel".to_owned()),
                    "智谱免费 VLM (GLM-4V-Flash)".to_owned(),
                    "https://open.bigmodel.cn/api/paas/v4".to_owned(),
                    "glm-4v-flash".to_owned(),
                    String::new(),
                    "chat".to_owned(),
                    Some(k.clone()),
                    false,
                    None,
                )
                .expect("save bigmodel vlm provider");
            }
        }

        let vlms = crate::models::vision_chat_models(&iso_root);
        assert!(!vlms.is_empty(), "expected at least one vision model configured");

        let media_dir = iso_root.join("media");
        let mut sources: Vec<String> = std::fs::read_dir(&media_dir)
            .expect("isolated media dir")
            .filter_map(|e| e.ok())
            .map(|e| e.path())
            .filter(|p| {
                p.is_file()
                    && p.extension()
                        .and_then(|s| s.to_str())
                        .map(|s| matches!(s.to_ascii_lowercase().as_str(), "mp4" | "mov" | "mkv" | "webm"))
                        .unwrap_or(false)
            })
            .map(|p| p.to_string_lossy().into_owned())
            .collect();
        sources.sort();
        assert!(!sources.is_empty(), "expected anime mp4 clips in isolated media dir");

        let scan = smart_cut_scan_blocking(
            &iso_root,
            &NleSmartCutScanRequest {
                source_paths: sources,
                goal: "初雪到盛夏的纯爱快闪：前半雪夜冬日、孤独蓄势与人物对望，中段屏息转折，后半盛夏重逢高潮与海风余韵".to_owned(),
                use_vlm: true,
            },
        )
        .expect("smart cut scan with live VLM");

        eprintln!(
            "VLM scan source={} model={:?} shots={} note={:?}",
            scan.source,
            scan.model,
            scan.shots.len(),
            scan.note
        );
        assert!(
            scan.source.contains("vision"),
            "expected VLM vision scan to succeed cleanly, got source={} note={:?}",
            scan.source,
            scan.note
        );
        assert!(
            scan.shots.iter().any(|s| s.shot_scale.is_some() && s.motion_direction.is_some()),
            "expected VLM to populate shotScale and motionDirection"
        );

        let out_json = verify_root.join("shots-vlm-live.json");
        std::fs::write(&out_json, serde_json::to_string_pretty(&scan).unwrap()).unwrap();
    }

    #[test]
    fn parses_vlm_review_json_and_extracts_review_frames_honestly() {
        let raw = r#"```json
{"summary":"整体冬夏过渡自然，人物特写清晰","findings":[{"severity":"warn","title":"中段节奏略快","detail":"13.9s 附近切换略紧","timeSec":13.91,"fixPrompt":"微调第7镜长度"}]}
```"#;
        let (summary, findings) = parse_vlm_review_json(raw).expect("valid review json");
        assert_eq!(summary.as_deref(), Some("整体冬夏过渡自然，人物特写清晰"));
        assert_eq!(findings.len(), 1);
        assert_eq!(findings[0].severity, "warn");
        assert_eq!(findings[0].time_sec, Some(13.91));

        let Ok(ffmpeg) = ffmpeg_path() else {
            return;
        };
        let tmp = std::env::temp_dir().join(format!("yc-nle-review-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&tmp).unwrap();
        let vid = tmp.join("sample.mp4");
        assert!(run_hidden_cmd(&ffmpeg)
            .args([
                "-y", "-f", "lavfi", "-i", "testsrc=size=640x360:rate=24:duration=3.0",
                "-c:v", "libx264", "-pix_fmt", "yuv420p"
            ])
            .arg(&vid)
            .status()
            .unwrap()
            .success());

        // 配置孤立的不可达本地端口与单节点路由，验证无 VLM 服务时必须诚实抽帧并标注 source="unavailable"
        let offline_pid = format!("t-off-{}", uuid::Uuid::new_v4().simple());
        crate::models::save(
            &tmp,
            Some(offline_pid.clone()),
            "Offline VLM".to_owned(),
            "http://127.0.0.1:1/v1".to_owned(),
            "offline-test-vl".to_owned(),
            String::new(),
            "chat".to_owned(),
            Some("sk-off".to_owned()),
            true,
            None,
        )
        .unwrap();
        let router_json = r#"{"strategy":"balanced","primaryModel":"offline-test-vl","fallbackChain":["offline-test-vl"]}"#;
        std::fs::create_dir_all(tmp.join("saios")).unwrap();
        std::fs::write(tmp.join("saios/model-router.json"), router_json).unwrap();
        std::fs::write(tmp.join("model-router.json"), router_json).unwrap();

        let res = review_rendered_video_blocking(
            &tmp,
            &NleReviewVideoRequest {
                output_path: vid.to_string_lossy().into_owned(),
                goal: "验证抽帧与诚实回退".to_owned(),
                clip_summaries: vec!["测试镜1".to_owned()],
                max_frames: Some(3),
            },
        )
        .expect("review runs cleanly");
        let _ = crate::models::delete(&tmp, &offline_pid);
        assert_eq!(res.source, "unavailable");
        assert!(res.note.is_some());
        assert_eq!(res.inspected_frames.len(), 3);
        assert!(res.inspected_frames.iter().all(|p| Path::new(p).is_file()));
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    #[ignore = "仅在明确联网验证云端 VLM 实看成片关键帧审片时手动运行"]
    fn live_vlm_review_rendered_film_v2_mp4() {
        let local_app = std::env::var("LOCALAPPDATA").expect("LOCALAPPDATA set");
        let base_root = PathBuf::from(&local_app).join("云章");
        let verify_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../../.tmp-test/verify-2026-12-14");
        let iso_root = verify_root.join("isolated-data");
        let videos_dir = verify_root.join("outputs/videos");
        let target_mp4 = std::fs::read_dir(&videos_dir)
            .expect("videos dir")
            .filter_map(|e| e.ok())
            .map(|e| e.path())
            .filter(|p| {
                p.file_name()
                    .and_then(|s| s.to_str())
                    .map(|n| n.starts_with("初雪到盛夏的纯爱快闪-电影语法V2版-") && n.ends_with(".mp4"))
                    .unwrap_or(false)
            })
            .max_by_key(|p| std::fs::metadata(p).and_then(|m| m.modified()).ok())
            .expect("Film V2 MP4 exists");

        // 沿用真实云章的 model-providers.json 声明（密钥自动走 Windows 凭据管理器，不写任何密钥到隔离目录）
        let src_providers = base_root.join("model-providers.json");
        if src_providers.is_file() {
            let _ = std::fs::copy(&src_providers, iso_root.join("model-providers.json"));
        }

        let res = review_rendered_video_blocking(
            &iso_root,
            &NleReviewVideoRequest {
                output_path: target_mp4.to_string_lossy().into_owned(),
                goal: "《初雪到盛夏的纯爱快闪》24秒纯爱剪辑：雪夜冬景铺垫，中间屏息转折，盛夏重逢高潮，无杂乱文字和画风跳戏".to_owned(),
                clip_summaries: vec![
                    "前段冬雪凝望".to_owned(),
                    "中段静谧留白与J-Cut".to_owned(),
                    "后段盛夏重逢高潮".to_owned(),
                ],
                max_frames: Some(4),
            },
        )
        .expect("live vlm review executes");

        eprintln!(
            "VLM review source={} model={:?} frames={} summary={:?} findings={:?} note={:?}",
            res.source,
            res.model,
            res.inspected_frames.len(),
            res.summary,
            res.findings,
            res.note
        );
        assert_eq!(res.source, "vision", "expected real vision review, note={:?}", res.note);
        assert_eq!(res.inspected_frames.len(), 4);
        std::fs::write(
            verify_root.join("vlm-review-film-v2.json"),
            serde_json::to_string_pretty(&res).unwrap(),
        )
        .unwrap();
    }

    #[test]
    #[ignore = "真实调用已配置视频模型服务生成动态短片并核验账本与 MP4，手动验收时运行"]
    fn live_i2v_clip_via_configured_video_provider() {
        let local_app = std::env::var("LOCALAPPDATA").expect("LOCALAPPDATA set");
        let base_root = PathBuf::from(&local_app).join("云章");
        let verify_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../../.tmp-test/verify-2026-12-16");
        let iso_root = verify_root.join("i2v-live");
        std::fs::create_dir_all(&iso_root).unwrap();

        let src_providers = base_root.join("model-providers.json");
        assert!(src_providers.is_file(), "expected model-providers.json in LOCALAPPDATA/云章");
        let host_filter = std::env::var("YC_VIDEO_HOST_FILTER").ok().map(|s| s.trim().to_ascii_lowercase()).filter(|s| !s.is_empty());
        let iso_root = if let Some(ref hf) = host_filter {
            let sub = verify_root.join(format!("i2v-{}", hf.replace('.', "_")));
            std::fs::create_dir_all(&sub).unwrap();
            let raw = std::fs::read_to_string(&src_providers).unwrap();
            let mut val: serde_json::Value = serde_json::from_str(&raw).unwrap();
            if let Some(arr) = val.get_mut("providers").and_then(|v| v.as_array_mut()) {
                arr.retain(|p| p.get("baseUrl").and_then(|u| u.as_str()).unwrap_or("").to_ascii_lowercase().contains(hf));
            }
            if let Some(obj) = val.as_object_mut() {
                obj.remove("videoProviderId");
            }
            std::fs::write(sub.join("model-providers.json"), serde_json::to_string_pretty(&val).unwrap()).unwrap();
            sub
        } else {
            std::fs::copy(&src_providers, iso_root.join("model-providers.json")).unwrap();
            iso_root
        };

        let status = probe_video_service_blocking(&iso_root);
        eprintln!(
            "VIDEO SERVICE configured={} mock={} label={} protocol={} model={} reason={:?}",
            status.configured,
            status.mock_mode,
            status.provider_label,
            status.protocol,
            status.model,
            status.reason
        );
        assert!(
            status.configured && !status.mock_mode,
            "expected real configured video service, got {:?}",
            status.reason
        );

        let first_frame = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../../.tmp-test/verify-2026-12-14/isolated-data/media/gen-e5d322a317d24072bc0e8d4a47348c17.webp");
        let first_frame_opt = first_frame.is_file().then(|| first_frame.to_string_lossy().into_owned());

        let res = generate_i2v_clip_blocking(
            &iso_root,
            &NleGenerateI2vRequest {
                prompt: "Gentle snowfall drifting past a quiet anime street at dusk, soft warm light, subtle camera push-in".to_owned(),
                first_frame_path: first_frame_opt,
                last_frame_path: None,
                ratio: Some("16:9".to_owned()),
                duration_sec: Some(4),
                project_id: Some("verify-2026-12-16".to_owned()),
                shot_id: Some("shot-live-i2v-1".to_owned()),
                timeout_sec: Some(360),
            },
        )
        .expect("live video generation succeeds");

        eprintln!(
            "LIVE VIDEO path={} protocol={} model={} dur={}s size={:?}x{:?} job={:?} reused={}",
            res.video_path,
            res.protocol,
            res.model,
            res.duration_sec,
            res.width,
            res.height,
            res.job_id,
            res.reused_checkpoint
        );
        assert_ne!(res.protocol, "mock");
        assert!(Path::new(&res.video_path).is_file(), "output mp4 missing");
        assert!(res.duration_sec >= 1.5, "unexpected short video {}", res.duration_sec);
        let jobs = load_nle_video_jobs(&iso_root);
        assert!(
            jobs.iter().any(|j| j.shot_id.as_deref() == Some("shot-live-i2v-1") && j.status == "succeeded"),
            "expected succeeded job in nle-video-jobs.json, got {:?}",
            jobs
        );
    }
