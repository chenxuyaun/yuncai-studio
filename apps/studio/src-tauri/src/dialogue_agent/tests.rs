    use super::*;
    use crate::saios_store::{dialogue_create, dialogue_list};

    fn temp_root(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("yuncai-dlg-test-{}-{}", name, new_id("t")));
        std::fs::create_dir_all(dir.join("workspace")).unwrap();
        dir
    }

    #[test]
    fn auto_bot_route_is_used_and_recorded_in_offline_dialogue() {
        let root = temp_root("bot-route");
        let saved = saios_store::agent_bot_profile_save(
            &root,
            None,
            "分镜策划师",
            "把创意拆成镜头方案",
            "关注景别、镜头动作与节奏。",
            &["视频".to_owned(), "分镜".to_owned()],
            Some("provider/story-model"),
            None,
        )
        .unwrap();
        let bot_id = saved["items"][0]["id"].as_str().unwrap().to_owned();
        let created = saios_store::dialogue_create_for_agent(
            &root,
            Some("自动匹配对话"),
            None,
            Some("auto"),
        )
        .unwrap();
        let thread_id = created["createdId"].as_str().unwrap().to_owned();

        let response = dialogue_agent_send(
            &root,
            &thread_id,
            "请给我一个视频分镜思路",
            None,
            None,
            None,
            false,
            None,
            None,
            None,
            true,
        )
        .unwrap();
        let thread = response["threads"].as_array().unwrap().iter()
            .find(|thread| thread["id"] == thread_id)
            .unwrap();
        let assistant = thread["messages"].as_array().unwrap().iter()
            .rev()
            .find(|message| message["role"] == "assistant")
            .unwrap();
        assert_eq!(thread["routedBotId"].as_str(), Some(bot_id.as_str()));
        assert_eq!(thread["model"].as_str(), Some("provider/story-model"));
        assert_eq!(assistant["botId"].as_str(), Some(bot_id.as_str()));

        let _ = std::fs::remove_dir_all(&root);
    }

    fn seed_projects(root: &Path) {
        let projects = vec![
            ProjectManifestDisk {
                schema_version: 1,
                project_id: "proj-a".to_owned(),
                name: "项目A · 星空漫画".to_owned(),
                created_at: 100,
                updated_at: 100,
            },
            ProjectManifestDisk {
                schema_version: 1,
                project_id: "proj-b".to_owned(),
                name: "项目B · 都市小说".to_owned(),
                created_at: 100,
                updated_at: 100,
            },
        ];
        std::fs::write(
            root.join("workspace").join("projects.json"),
            serde_json::to_string_pretty(&projects).unwrap(),
        )
        .unwrap();
    }

    #[test]
    fn locate_intent_and_ordinals_are_precise() {
        assert_eq!(
            classify_intent("打开这本书第 2 章的修订稿", true),
            "locate_object"
        );
        assert_eq!(
            classify_intent("定位这个视频第 3 镜", true),
            "locate_object"
        );
        assert_eq!(
            classify_intent("打开这本书第 2 章的修订稿", false),
            "clarify_needed"
        );
        assert!(!looks_like_locate("怎么定位到第 3 镜？"));
        assert_eq!(ordinal_after_di("第 2 章", &['章']), Some(2));
        assert_eq!(ordinal_after_di("第2页第3格", &['格']), Some(3));
        assert_eq!(ordinal_after_di("第 3 镜往后挪", &['镜']), Some(3));
        assert_eq!(ordinal_after_di("第十二章", &['章']), Some(12));
        assert_eq!(parse_relative_days("找三周前的手绘图"), Some(21));
        assert_eq!(parse_relative_days("3 天前"), Some(3));
        assert_eq!(parse_relative_days("三天后"), None);
        let filters = search_filters_from_text("找这个项目最近的参考图，只看已归档的");
        assert_eq!(
            filters.get("archivedOnly").and_then(|v| v.as_bool()),
            Some(true)
        );
        assert_eq!(filters.get("sinceDays").and_then(|v| v.as_u64()), Some(30));
        assert!(
            filters
            .get("mediums")
            .and_then(|v| v.as_array())
            .map(|a| a.iter().any(|m| m.as_str() == Some("image")))
                .unwrap_or(false)
        );
        let paged = search_filters_from_text("找参考图，第 2 页，每页 3 个");
        assert_eq!(paged.get("limit").and_then(|v| v.as_u64()), Some(3));
        assert_eq!(paged.get("cursor").and_then(|v| v.as_str()), Some("3"));
        let page_only = search_filters_from_text("找参考图，第 3 页");
        assert_eq!(page_only.get("limit").and_then(|v| v.as_u64()), Some(10));
        assert_eq!(page_only.get("cursor").and_then(|v| v.as_str()), Some("20"));
    }

    #[test]
    fn locate_resolves_novel_chapter_revision_and_rejects_missing_targets() {
        let root = temp_root("locate");
        seed_projects(&root);
        let book = NovelBook {
            id: "book-locate".to_owned(),
            title: "同名小说".to_owned(),
            updated_at: 100,
            chapters: vec![
                NovelChapter {
                    id: "ch-1".to_owned(),
                    title: "第 1 章 起点".to_owned(),
                    content: "第一章正文。".to_owned(),
                    ..Default::default()
                },
                NovelChapter {
                    id: "ch-2".to_owned(),
                    title: "第 2 章 转折".to_owned(),
                    content: "第二章正文。".to_owned(),
                    updated_at: 200,
                    revisions: vec![NovelRevision {
                        id: "rev-2-compact".to_owned(),
                        label: "紧凑版".to_owned(),
                        content: "第二章正文（紧凑）。".to_owned(),
                        created_at: 300,
                    }],
                    ..Default::default()
                },
            ],
            ..Default::default()
        };
        novel_save(&root, book).unwrap();
        crate::design_db::set_work_link(&root, "novel:book-locate", Some("proj-a"), "novel")
            .unwrap();

        let (out, cits) = locate_work_object_impl(
            &root,
            "proj-a",
            &json!({ "projectId": "proj-a", "query": "打开这本书第 2 章的修订稿" }),
        )
        .unwrap();
        assert_eq!(out.get("resolved").and_then(|v| v.as_bool()), Some(true));
        let obj = out.get("object").unwrap();
        assert_eq!(obj.get("kind").and_then(|v| v.as_str()), Some("revision"));
        assert_eq!(
            obj.get("id").and_then(|v| v.as_str()),
            Some("rev-2-compact")
        );
        assert_eq!(obj.get("parentId").and_then(|v| v.as_str()), Some("ch-2"));
        assert!(
            out.get("path")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .contains("第 2 章 转折")
        );
        assert_eq!(cits.len(), 1);
        assert_eq!(cits[0].object_kind.as_deref(), Some("revision"));

        let (chapter_out, _) = locate_work_object_impl(
            &root,
            "proj-a",
            &json!({ "projectId": "proj-a", "query": "定位第 2 章" }),
        )
        .unwrap();
        assert_eq!(
            chapter_out
                .get("object")
                .and_then(|o| o.get("kind"))
                .and_then(|v| v.as_str()),
            Some("chapter")
        );

        let missing = locate_work_object_impl(
            &root,
            "proj-a",
            &json!({ "projectId": "proj-a", "query": "打开第 9 章" }),
        );
        assert!(missing.is_err(), "目标章节不存在时应如实报错");

        // 这本书归属项目 A；项目 B 读取不到（跨项目隔离）。
        let cross = locate_work_object_impl(
            &root,
            "proj-b",
            &json!({ "projectId": "proj-b", "query": "打开这本书第 2 章" }),
        );
        assert!(cross.is_err(), "另一个项目不应定位到未归档的作品");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn locate_returns_options_when_multiple_revisions_exist() {
        let root = temp_root("locate-ambiguity");
        seed_projects(&root);
        let mut chapters = Vec::new();
        for i in 1..=2 {
            chapters.push(NovelChapter {
                id: format!("ch-{i}"),
                title: format!("第 {i} 章"),
                content: format!("第 {i} 章正文"),
                updated_at: 100 + i as u64,
                revisions: vec![NovelRevision {
                    id: format!("rev-{i}"),
                    label: "修订稿".to_owned(),
                    content: format!("第 {i} 章修订正文"),
                    created_at: 200 + i as u64,
                }],
                ..Default::default()
            });
        }
        novel_save(
            &root,
            NovelBook {
                id: "book-multi".to_owned(),
                title: "多修订小说".to_owned(),
                chapters,
                ..Default::default()
            },
        )
        .unwrap();
        crate::design_db::set_work_link(&root, "novel:book-multi", Some("proj-a"), "novel")
            .unwrap();
        let (out, cits) = locate_work_object_impl(
            &root,
            "proj-a",
            &json!({ "projectId": "proj-a", "query": "打开这本书的修订稿" }),
        )
        .unwrap();
        assert_eq!(out.get("resolved").and_then(|v| v.as_bool()), Some(false));
        assert_eq!(out.get("needsChoice").and_then(|v| v.as_bool()), Some(true));
        assert_eq!(
            out.get("matches")
                .and_then(|v| v.as_array())
                .map(|a| a.len()),
            Some(2)
        );
        assert_eq!(cits.len(), 2);
        let _ = std::fs::remove_dir_all(&root);
    }

    fn seed_video_with_shots(root: &Path) -> VideoProjectRecord {
        let shots = vec![
            json!({ "id": "s1", "index": 1, "title": "第 1 镜 远景", "duration": 3.0 }),
            json!({ "id": "s2", "index": 2, "title": "第 2 镜 中景", "duration": 3.0 }),
            json!({ "id": "s3", "index": 3, "title": "第 3 镜 特写", "duration": 3.0 }),
        ];
        let record = VideoProjectRecord {
            id: "vidp-shots".to_owned(),
            title: "镜头测试工程".to_owned(),
            idea_input: String::new(),
            script_text: "镜头1\n镜头2\n镜头3".to_owned(),
            ratio: "16:9".to_owned(),
            motion: "in".to_owned(),
            transition: "fade".to_owned(),
            fit: "cover".to_owned(),
            clip_duration: 3.0,
            fps: 30,
            transition_duration: 0.6,
            clips: Vec::new(),
            shots,
            character_ids: Vec::new(),
            rendered_video_path: None,
            source_project_id: None,
            source_work_key: None,
            source_hash: None,
            updated_at: 100,
            ..Default::default()
        };
        video_project_save(root, record.clone()).unwrap();
        crate::design_db::set_work_link(
            root,
            "video-project:vidp-shots",
            Some("proj-a"),
            "video-project",
        )
        .unwrap();
        record
    }

    #[test]
    fn video_shot_edit_moves_and_sets_duration_without_touching_others() {
        let root = temp_root("video-shots");
        seed_projects(&root);
        seed_video_with_shots(&root);
        let work = scoped_works_for_project(&root, "proj-a")
            .into_iter()
            .find(|w| w.medium == "video-project")
            .unwrap();
        let (args, summary, preview) = plan_video_shot_ops(
            &root,
            "proj-a",
            &work,
            "把第 3 镜调到第 1 镜后面，并将时长设为 4 秒",
            None,
        )
        .unwrap();
        assert!(summary.contains("第 3 镜"), "summary={summary}");
        assert!(preview.contains("4.0"), "preview={preview}");
        assert_eq!(
            args.get("ops").and_then(|v| v.as_array()).map(|a| a.len()),
            Some(2)
        );
        let ticket = DialogueApprovalTicket {
            ticket_id: "apr-shot-1".to_owned(),
            run_id: "run-shot-1".to_owned(),
            thread_id: "thread-shot-1".to_owned(),
            tool_name: "update_video_shots".to_owned(),
            project_id: "proj-a".to_owned(),
            work_key: work.work_key.clone(),
            args_digest: canonical_digest(&args),
            args_payload: args,
            target_summary: summary,
            diff_preview: preview,
            base_version: work.version_token.clone(),
            estimated_cost: "免费".to_owned(),
            expires_at: now_secs() + 600,
            created_at: now_secs(),
            status: "pending".to_owned(),
            resolved_at: None,
            consumed_at: None,
        };
        let out = execute_write_tool(None, &root, &ticket).unwrap();
        assert_eq!(out.delivery_status, "artifact_verified");
        let reread = video_project_list(&root)
            .get("projects")
            .and_then(|v| v.as_array())
            .and_then(|arr| {
                arr.iter()
                    .filter_map(|p| serde_json::from_value::<VideoProjectRecord>(p.clone()).ok())
                    .find(|p| p.id == "vidp-shots")
            })
            .unwrap();
        let order: Vec<&str> = reread
            .shots
            .iter()
            .map(|s| s.get("id").and_then(|v| v.as_str()).unwrap_or(""))
            .collect();
        assert_eq!(order, vec!["s1", "s3", "s2"]);
        let durations: Vec<f64> = reread
            .shots
            .iter()
            .map(|s| s.get("duration").and_then(|v| v.as_f64()).unwrap_or(0.0))
            .collect();
        assert_eq!(durations, vec![3.0, 4.0, 3.0]);
        assert_eq!(
            reread.shots[0].get("title").and_then(|v| v.as_str()),
            Some("第 1 镜 远景")
        );

        let mut stale = ticket;
        stale.base_version = "v-stale".to_owned();
        stale.args_payload["baseVersion"] = json!("v-stale");
        assert!(execute_write_tool(None, &root, &stale).is_err());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn video_shot_replace_without_source_lists_project_images() {
        let root = temp_root("video-shot-replace");
        seed_projects(&root);
        seed_video_with_shots(&root);
        let work = scoped_works_for_project(&root, "proj-a")
            .into_iter()
            .find(|w| w.medium == "video-project")
            .unwrap();
        let err = plan_video_shot_ops(
            &root,
            "proj-a",
            &work,
            "用项目里这张已选图片替换第 2 镜",
            None,
        )
        .unwrap_err();
        assert!(
            err.contains("没有已归档的图片素材") || err.contains("请说明用哪一张"),
            "err={err}"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn music_section_edit_only_changes_target_bars() {
        let root = temp_root("music-section");
        seed_projects(&root);
        let original_notes = vec![
            60u16, 62, 64, 65, 67, 69, 71, 72, 60, 62, 64, 65, 67, 69, 71, 72,
        ];
        music_save(
            &root,
            MusicTrack {
                id: "mus-sec".to_owned(),
                title: "段落测试曲".to_owned(),
                style: "电子".to_owned(),
                mood: "热血".to_owned(),
                bpm: 100,
                duration_sec: 16,
                tags: vec![],
                lyrics: "[Verse]\n主歌\n[Hook]\n副歌".to_owned(),
                arrangement: "合成器".to_owned(),
                notes: original_notes.clone(),
                created_at: 100,
                audio_path: None,
                sections: vec![
                    MusicSection {
                        id: "sec-verse".to_owned(),
                        label: "主歌".to_owned(),
                        start_bar: 1,
                        bar_count: 2,
                    },
                    MusicSection {
                        id: "sec-chorus".to_owned(),
                        label: "副歌".to_owned(),
                        start_bar: 3,
                        bar_count: 2,
                    },
                ],
            },
        )
        .unwrap();
        crate::design_db::set_work_link(&root, "music:mus-sec", Some("proj-a"), "music").unwrap();
        let work = scoped_works_for_project(&root, "proj-a")
            .into_iter()
            .find(|w| w.medium == "music")
            .unwrap();
        let (args, summary, preview) = plan_music_section_edit(
            &root,
            "proj-a",
            &work,
            "把副歌前两小节改得更轻快，其他段保留",
            None,
        )
        .unwrap();
        assert!(summary.contains("副歌"), "summary={summary}");
        assert!(preview.contains("BPM 100 不变"), "preview={preview}");
        assert_eq!(args.get("startBar").and_then(|v| v.as_u64()), Some(3));
        assert_eq!(args.get("barCount").and_then(|v| v.as_u64()), Some(2));
        let new_notes: Vec<u16> = args
            .get("notes")
            .and_then(|v| v.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|n| n.as_u64())
                    .map(|n| n as u16)
                    .collect()
            })
            .unwrap();
        assert_eq!(new_notes.len(), 8);
        let ticket = DialogueApprovalTicket {
            ticket_id: "apr-mus-1".to_owned(),
            run_id: "run-mus-1".to_owned(),
            thread_id: "thread-mus-1".to_owned(),
            tool_name: "update_music_section".to_owned(),
            project_id: "proj-a".to_owned(),
            work_key: work.work_key.clone(),
            args_digest: canonical_digest(&args),
            args_payload: args,
            target_summary: summary,
            diff_preview: preview,
            base_version: work.version_token.clone(),
            estimated_cost: "免费".to_owned(),
            expires_at: now_secs() + 600,
            created_at: now_secs(),
            status: "pending".to_owned(),
            resolved_at: None,
            consumed_at: None,
        };
        let out = execute_write_tool(None, &root, &ticket).unwrap();
        assert_eq!(out.delivery_status, "artifact_verified");
        let reread = music_list(&root)
            .get("tracks")
            .and_then(|v| v.as_array())
            .and_then(|arr| {
                arr.iter()
                    .filter_map(|t| serde_json::from_value::<MusicTrack>(t.clone()).ok())
                    .find(|t| t.id == "mus-sec")
            })
            .unwrap();
        assert_eq!(reread.bpm, 100);
        assert_eq!(&reread.notes[..8], &original_notes[..8]);
        assert_eq!(&reread.notes[8..], &new_notes[..]);
        assert_eq!(reread.title, "段落测试曲");
        assert_eq!(reread.sections.len(), 2);
        let stale = {
            let mut t = ticket;
            t.tool_name = "update_music_section".to_owned();
            t.args_payload["notesHash"] = json!("hash-stale");
            t
        };
        assert!(execute_write_tool(None, &root, &stale).is_err());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn project_search_filters_by_medium_and_time_and_pages_stably() {
        let root = temp_root("search-page");
        seed_projects(&root);
        let now = now_secs();
        for (id, title, updated) in [
            ("book-old", "旧参考图", 100u64),
            ("book-hand", "手绘参考", now - 21 * 86_400),
            ("book-new", "最近的参考图", now),
        ] {
            novel_save(
                &root,
                NovelBook {
                    id: id.to_owned(),
                    title: title.to_owned(),
                    updated_at: updated,
                    chapters: vec![NovelChapter {
                        id: format!("ch-{id}"),
                        title: "第 1 章".to_owned(),
                        content: "参考图正文".to_owned(),
                        ..Default::default()
                    }],
                    ..Default::default()
                },
            )
            .unwrap();
            crate::design_db::set_work_link(&root, &format!("novel:{id}"), Some("proj-a"), "novel")
                .unwrap();
        }
        let (out, cits) = execute_readonly_tool(
            &root,
            "search_project_materials",
            &json!({
                "projectId": "proj-a",
                "query": "手绘",
                "mediums": ["novel"],
                "archivedOnly": true,
                "limit": 5,
                "cursor": "0"
            }),
            Some("proj-a"),
        )
        .unwrap();
        assert_eq!(out.get("total").and_then(|v| v.as_u64()), Some(1));
        assert_eq!(out.get("count").and_then(|v| v.as_u64()), Some(1));
        assert_eq!(out.get("nextCursor").and_then(|v| v.as_str()), None);
        assert_eq!(cits.len(), 1);
        assert_eq!(cits[0].work_key.as_deref(), Some("novel:book-hand"));

        let (page1, _) = execute_readonly_tool(
            &root,
            "search_project_materials",
            &json!({ "projectId": "proj-a", "query": "参考", "mediums": ["novel"], "limit": 1, "cursor": "0" }),
            Some("proj-a"),
        )
        .unwrap();
        assert_eq!(page1.get("total").and_then(|v| v.as_u64()), Some(3));
        assert_eq!(page1.get("nextCursor").and_then(|v| v.as_str()), Some("1"));
        let (page2, _) = execute_readonly_tool(
            &root,
            "search_project_materials",
            &json!({ "projectId": "proj-a", "query": "参考", "mediums": ["novel"], "limit": 1, "cursor": "1" }),
            Some("proj-a"),
        )
        .unwrap();
        let p1 = page1["hits"][0]["workKey"].as_str().unwrap_or("");
        let p2 = page2["hits"][0]["workKey"].as_str().unwrap_or("");
        assert_ne!(p1, p2);
        // 筛选后为空要给空结果与可筛选项，而不是伪造命中。
        let (empty, empty_cits) = execute_readonly_tool(
            &root,
            "search_project_materials",
            &json!({ "projectId": "proj-a", "query": "参考", "mediums": ["comic"] }),
            Some("proj-a"),
        )
        .unwrap();
        assert_eq!(empty.get("count").and_then(|v| v.as_u64()), Some(0));
        assert!(empty_cits.is_empty());
        assert!(
            empty
                .get("nextFilters")
                .and_then(|v| v.as_array())
                .map(|a| !a.is_empty())
                .unwrap_or(false)
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    fn seed_novel_for_edit(root: &Path) -> (String, String) {
        seed_projects(root);
        let chapter_two = "第一段铺垫。\n\n第二段需要更紧凑。\n\n第二段需要更紧凑。";
        novel_save(
            root,
            NovelBook {
                id: "book-edit".to_owned(),
                title: "改写测试小说".to_owned(),
                summary: "测试用".to_owned(),
                chapters: vec![
                    NovelChapter {
                        id: "ch-edit-1".to_owned(),
                        title: "第 1 章 起点".to_owned(),
                        content: "第一章原文。".to_owned(),
                        ..Default::default()
                    },
                    NovelChapter {
                        id: "ch-edit-2".to_owned(),
                        title: "第 2 章 转折".to_owned(),
                        content: chapter_two.to_owned(),
                        ..Default::default()
                    },
                ],
                ..Default::default()
            },
        )
        .unwrap();
        crate::design_db::set_work_link(root, "novel:book-edit", Some("proj-a"), "novel").unwrap();
        ("book-edit".to_owned(), "ch-edit-2".to_owned())
    }

    fn novel_work(root: &Path) -> ScopedWorkSummary {
        scoped_works_for_project(root, "proj-a")
            .into_iter()
            .find(|w| w.work_key == "novel:book-edit")
            .unwrap()
    }

    #[test]
    fn novel_continue_appends_and_keeps_original_as_revision() {
        let root = temp_root("novel-continue");
        let (book_id, chapter_id) = seed_novel_for_edit(&root);
        let work = novel_work(&root);
        let book = novel_list(&root)["books"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|b| serde_json::from_value::<NovelBook>(b.clone()).ok())
            .find(|b| b.id == book_id)
            .unwrap();
        let chapter = book.chapters.iter().find(|c| c.id == chapter_id).unwrap();
        let old = chapter.content.clone();
        let added = "第三段：沈砚推门而入，雨声被关在门外。";
        let args = json!({
            "projectId": "proj-a",
            "workKey": work.work_key,
            "bookId": book_id,
            "chapterId": chapter_id,
            "baseHash": short_content_hash(&[&old]),
            "canonHash": canon_version(&book),
            "addedText": added,
            "objectKind": "chapter",
            "objectId": chapter_id,
            "objectParentId": book_id,
            "objectLabel": "第 2 章 转折",
        });
        let ticket = new_dialogue_ticket(
            "run-novel-continue",
            "thread-novel-continue",
            "proj-a",
            &work.work_key,
            "continue_novel_chapter",
            args,
            "续写测试".to_owned(),
            "追加到章节末尾".to_owned(),
            &work.version_token,
            "免费",
        );
        let out = execute_write_tool(None, &root, &ticket).unwrap();
        assert_eq!(out.delivery_status, "artifact_verified");
        let reread = novel_list(&root)["books"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|b| serde_json::from_value::<NovelBook>(b.clone()).ok())
            .find(|b| b.id == book_id)
            .unwrap();
        let chapter = reread.chapters.iter().find(|c| c.id == chapter_id).unwrap();
        assert!(chapter.content.starts_with(&old));
        assert!(chapter.content.ends_with(added));
        assert!(chapter.revisions.iter().any(|r| r.content == old));
        assert_eq!(reread.chapters[0].content, "第一章原文。");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn novel_rewrite_replaces_only_selected_paragraph() {
        let root = temp_root("novel-rewrite");
        let (book_id, chapter_id) = seed_novel_for_edit(&root);
        let work = novel_work(&root);
        let book = novel_list(&root)["books"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|b| serde_json::from_value::<NovelBook>(b.clone()).ok())
            .find(|b| b.id == book_id)
            .unwrap();
        let chapter = book.chapters.iter().find(|c| c.id == chapter_id).unwrap();
        let old = chapter.content.clone();
        let original = "第二段需要更紧凑。";
        let rewritten = "第二段已经压到最短。";
        let args = json!({
            "projectId": "proj-a",
            "workKey": work.work_key,
            "bookId": book_id,
            "chapterId": chapter_id,
            "baseHash": short_content_hash(&[&old]),
            "canonHash": canon_version(&book),
            "paragraphIndex": 1,
            "originalText": original,
            "rewrittenText": rewritten,
        });
        let ticket = new_dialogue_ticket(
            "run-novel-rewrite",
            "thread-novel-rewrite",
            "proj-a",
            &work.work_key,
            "rewrite_novel_selection",
            args,
            "改写测试".to_owned(),
            "只改第 2 段".to_owned(),
            &work.version_token,
            "免费",
        );
        execute_write_tool(None, &root, &ticket).unwrap();
        let reread = novel_list(&root)["books"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|b| serde_json::from_value::<NovelBook>(b.clone()).ok())
            .find(|b| b.id == book_id)
            .unwrap();
        let chapter = reread.chapters.iter().find(|c| c.id == chapter_id).unwrap();
        let paragraphs: Vec<&str> = chapter.content.split("\n\n").collect();
        assert_eq!(paragraphs[0], "第一段铺垫。");
        assert_eq!(paragraphs[1], rewritten);
        // 相同的第三段没有被误改。
        assert_eq!(paragraphs[2], original);
        assert!(chapter.revisions.iter().any(|r| r.content == old));

        // 锚点变化：同一位置已不是确认时的文字时拒写。
        let stale = json!({
            "projectId": "proj-a",
            "workKey": work.work_key,
            "bookId": book_id,
            "chapterId": chapter_id,
            "baseHash": short_content_hash(&[&chapter.content]),
            "canonHash": canon_version(&reread),
            "paragraphIndex": 1,
            "originalText": "这段文字不在这一章里",
            "rewrittenText": "随便改",
        });
        let stale_ticket = new_dialogue_ticket(
            "run-novel-rewrite-2",
            "thread-novel-rewrite-2",
            "proj-a",
            &work.work_key,
            "rewrite_novel_selection",
            stale,
            "锚点测试".to_owned(),
            "锚点失效".to_owned(),
            &work.version_token,
            "免费",
        );
        assert!(execute_write_tool(None, &root, &stale_ticket).is_err());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn novel_outline_adds_chapter_without_touching_existing_text() {
        let root = temp_root("novel-outline");
        let (book_id, _) = seed_novel_for_edit(&root);
        let work = novel_work(&root);
        let args = json!({
            "projectId": "proj-a",
            "workKey": work.work_key,
            "bookId": book_id,
            "title": "第 3 章 雨夜来客",
            "outline": "沈砚追踪黑影到城西，发现来客持有同样的铜牌。",
            "beats": ["追到城西", "铜牌对峙", "黑影留下线索"],
        });
        let ticket = new_dialogue_ticket(
            "run-novel-outline",
            "thread-novel-outline",
            "proj-a",
            &work.work_key,
            "create_novel_outline_draft",
            args,
            "大纲测试".to_owned(),
            "新增一章大纲".to_owned(),
            &work.version_token,
            "免费",
        );
        execute_write_tool(None, &root, &ticket).unwrap();
        let reread = novel_list(&root)["books"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|b| serde_json::from_value::<NovelBook>(b.clone()).ok())
            .find(|b| b.id == book_id)
            .unwrap();
        assert_eq!(reread.chapters.len(), 3);
        let created = &reread.chapters[2];
        assert_eq!(created.title, "第 3 章 雨夜来客");
        assert!(created.content.is_empty());
        assert_eq!(created.scene_beats.len(), 3);
        assert_eq!(reread.chapters[0].content, "第一章原文。");
        assert!(reread.chapters[1].content.contains("第二段需要更紧凑。"));
        let _ = std::fs::remove_dir_all(&root);
    }

    fn seed_design_with_shape(root: &Path) -> String {
        let doc_id = "doc-export".to_owned();
        let doc = json!({
            "schemaVersion": 1,
            "id": doc_id,
            "projectId": "proj-a",
            "title": "导出测试海报",
            "canvas": { "width": 320, "height": 200, "unit": "px", "background": "#FFFFFF", "colorSpace": "sRGB" },
            "children": [{
                "id": "shape-1",
                "name": "红色块",
                "type": "shape",
                "visible": true,
                "locked": false,
                "opacity": 1,
                "blendMode": "normal",
                "transform": { "x": 10, "y": 10, "width": 100, "height": 50, "rotation": 0 },
                "shapeKind": "rect",
                "fill": "#FF0000",
                "strokeWidth": 0
            }],
            "metadata": { "createdAt": 1, "updatedAt": 2, "revision": 1 }
        });
        design_db::save_document(
            root,
            &doc_id,
            "proj-a",
            "导出测试海报",
            1,
            &serde_json::to_string(&doc).unwrap(),
            &[],
        )
        .unwrap();
        crate::design_db::set_work_link(
            root,
            "image-studio:doc-export",
            Some("proj-a"),
            "image-studio",
        )
        .unwrap();
        doc_id
    }

    #[test]
    fn design_export_renders_shapes_and_verifies_png() {
        let root = temp_root("design-export");
        seed_projects(&root);
        let doc_id = seed_design_with_shape(&root);
        let work = scoped_works_for_project(&root, "proj-a")
            .into_iter()
            .find(|w| w.work_key == format!("image-studio:{doc_id}"))
            .unwrap();
        let doc = design_db::load_document(&root, &doc_id).unwrap().unwrap();
        let args = json!({
            "projectId": "proj-a",
            "workKey": work.work_key,
            "docHash": short_content_hash(&[&doc.doc_json]),
        });
        let ticket = new_dialogue_ticket(
            "run-design-export",
            "thread-design-export",
            "proj-a",
            &work.work_key,
            "export_design_png",
            args,
            "导出测试".to_owned(),
            "渲染 PNG".to_owned(),
            &work.version_token,
            "免费",
        );
        let out = execute_write_tool(None, &root, &ticket).unwrap();
        assert_eq!(out.delivery_status, "artifact_verified");
        let path = out.artifact.file_path.clone().unwrap();
        let img = image::open(&path).unwrap();
        assert_eq!(img.dimensions(), (320, 200));
        let pixel = img.to_rgba8().get_pixel(20, 20).0;
        assert!(
            pixel[0] > 200 && pixel[1] < 60 && pixel[2] < 60,
            "pixel={pixel:?}"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn design_export_applies_crop_and_right_angle_rotation() {
        let root = temp_root("design-export-crop");
        seed_projects(&root);
        let src = root.join("split.png");
        let mut img = image::RgbaImage::new(40, 20);
        for (x, _, p) in img.enumerate_pixels_mut() {
            *p = if x < 20 {
                image::Rgba([255, 0, 0, 255])
            } else {
                image::Rgba([0, 0, 255, 255])
            };
        }
        img.save(&src).unwrap();
        let asset = design_db::import_asset_file(&root, &src).unwrap();
        let doc_id = "doc-crop".to_owned();
        let doc = json!({
            "schemaVersion": 1,
            "id": doc_id,
            "projectId": "proj-a",
            "title": "裁剪导出",
            "canvas": { "width": 64, "height": 64, "unit": "px", "background": "#FFFFFF", "colorSpace": "sRGB" },
            "children": [{
                "id": "img-crop",
                "name": "右半",
                "type": "image",
                "visible": true,
                "locked": false,
                "opacity": 1,
                "blendMode": "color-dodge",
                "transform": { "x": 0, "y": 0, "width": 64, "height": 64, "rotation": 90 },
                "assetId": asset.sha256,
                "crop": { "x": 20, "y": 0, "width": 20, "height": 20 }
            }],
            "metadata": { "createdAt": 1, "updatedAt": 2, "revision": 1 }
        });
        design_db::save_document(
            &root,
            &doc_id,
            "proj-a",
            "裁剪导出",
            1,
            &serde_json::to_string(&doc).unwrap(),
            &[asset.sha256],
        )
        .unwrap();
        crate::design_db::set_work_link(
            &root,
            "image-studio:doc-crop",
            Some("proj-a"),
            "image-studio",
        )
        .unwrap();
        let work = scoped_works_for_project(&root, "proj-a")
            .into_iter()
            .find(|w| w.work_key == "image-studio:doc-crop")
            .unwrap();
        let stored = design_db::load_document(&root, &doc_id).unwrap().unwrap();
        let ticket = new_dialogue_ticket(
            "run-crop-export",
            "thread-crop-export",
            "proj-a",
            &work.work_key,
            "export_design_png",
            json!({
                "projectId": "proj-a",
                "workKey": work.work_key,
                "docHash": short_content_hash(&[&stored.doc_json]),
            }),
            "裁剪导出".to_owned(),
            "裁剪 + 90°".to_owned(),
            &work.version_token,
            "免费",
        );
        let out = execute_write_tool(None, &root, &ticket).unwrap();
        assert!(out.message.contains("混合模式"), "message={}", out.message);
        let path = out.artifact.file_path.unwrap();
        let img = image::open(&path).unwrap().to_rgba8();
        assert_eq!(img.dimensions(), (64, 64));
        // 裁出右半（蓝）再旋转 90°，整张应只剩蓝色。
        let p = img.get_pixel(20, 10).0;
        assert!(p[2] > 150 && p[0] < 80, "pixel={p:?}");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn arbitrary_rotation_expands_canvas_and_keeps_center() {
        let mut src = image::RgbaImage::new(40, 20);
        for p in src.pixels_mut() {
            *p = image::Rgba([200, 40, 40, 255]);
        }
        let out = rotate_image_bilinear(&src, 45.0);
        assert_eq!(out.dimensions(), (43, 43));
        let center = out.get_pixel(21, 21).0;
        assert!(center[3] > 0 && center[0] > 150, "center={center:?}");
        let corner = out.get_pixel(0, 0).0;
        assert!(corner[3] < 200, "corner={corner:?}");
    }

    #[test]
    fn design_export_applies_text_blend_mode() {
        let root = temp_root("design-export-text-blend");
        seed_projects(&root);
        let doc_id = "doc-text-blend".to_owned();
        let doc = json!({
            "schemaVersion": 1, "id": doc_id, "projectId": "proj-a", "title": "文字混合",
            "canvas": { "width": 200, "height": 100, "unit": "px", "background": "#00FFFF", "colorSpace": "sRGB" },
            "children": [{
                "id": "txt-1", "name": "正片叠底文字", "type": "text", "visible": true, "locked": false,
                "opacity": 1, "blendMode": "multiply",
                "transform": { "x": 10, "y": 20, "width": 120, "height": 50, "rotation": 0 },
                "text": "测", "style": { "fontSize": 48, "color": "#FF0000", "textAlign": "left", "lineHeight": 1.2 }
            }],
            "metadata": { "createdAt": 1, "updatedAt": 2, "revision": 1 }
        });
        design_db::save_document(
            &root,
            &doc_id,
            "proj-a",
            "文字混合",
            1,
            &serde_json::to_string(&doc).unwrap(),
            &[],
        )
        .unwrap();
        crate::design_db::set_work_link(
            &root,
            "image-studio:doc-text-blend",
            Some("proj-a"),
            "image-studio",
        )
        .unwrap();
        let work = scoped_works_for_project(&root, "proj-a")
            .into_iter()
            .find(|w| w.work_key == "image-studio:doc-text-blend")
            .unwrap();
        let stored = design_db::load_document(&root, &doc_id).unwrap().unwrap();
        let ticket = new_dialogue_ticket(
            "run-text-blend",
            "thread-text-blend",
            "proj-a",
            &work.work_key,
            "export_design_png",
            json!({ "projectId": "proj-a", "workKey": work.work_key, "docHash": short_content_hash(&[&stored.doc_json]) }),
            "文字混合".to_owned(),
            "正片叠底文字".to_owned(),
            &work.version_token,
            "免费",
        );
        let out = execute_write_tool(None, &root, &ticket).unwrap();
        assert!(!out.message.contains("文字图层"), "message={}", out.message);
        let path = out.artifact.file_path.unwrap();
        let img = image::open(&path).unwrap().to_rgba8();
        let dark = (20..70).any(|y| {
            (10..130).any(|x| {
                let p = img.get_pixel(x, y).0;
                p[0] < 100 && p[1] < 100 && p[2] < 100
            })
        });
        assert!(dark, "没有找到正片叠底后的深色文字像素");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn design_export_applies_multiply_blend() {
        let root = temp_root("design-export-blend");
        seed_projects(&root);
        let src = root.join("blue.png");
        let mut img = image::RgbaImage::new(32, 32);
        for p in img.pixels_mut() {
            *p = image::Rgba([0, 0, 255, 255]);
        }
        img.save(&src).unwrap();
        let asset = design_db::import_asset_file(&root, &src).unwrap();
        let doc_id = "doc-blend".to_owned();
        let doc = json!({
            "schemaVersion": 1, "id": doc_id, "projectId": "proj-a", "title": "混合导出",
            "canvas": { "width": 64, "height": 64, "unit": "px", "background": "#FFFF00", "colorSpace": "sRGB" },
            "children": [{
                "id": "img-blend", "name": "正片叠底", "type": "image", "visible": true, "locked": false,
                "opacity": 1, "blendMode": "multiply",
                "transform": { "x": 0, "y": 0, "width": 64, "height": 64, "rotation": 0 },
                "assetId": asset.sha256
            }],
            "metadata": { "createdAt": 1, "updatedAt": 2, "revision": 1 }
        });
        design_db::save_document(
            &root,
            &doc_id,
            "proj-a",
            "混合导出",
            1,
            &serde_json::to_string(&doc).unwrap(),
            &[asset.sha256],
        )
        .unwrap();
        crate::design_db::set_work_link(
            &root,
            "image-studio:doc-blend",
            Some("proj-a"),
            "image-studio",
        )
        .unwrap();
        let work = scoped_works_for_project(&root, "proj-a")
            .into_iter()
            .find(|w| w.work_key == "image-studio:doc-blend")
            .unwrap();
        let stored = design_db::load_document(&root, &doc_id).unwrap().unwrap();
        let ticket = new_dialogue_ticket(
            "run-blend-export",
            "thread-blend-export",
            "proj-a",
            &work.work_key,
            "export_design_png",
            json!({ "projectId": "proj-a", "workKey": work.work_key, "docHash": short_content_hash(&[&stored.doc_json]) }),
            "混合导出".to_owned(),
            "正片叠底".to_owned(),
            &work.version_token,
            "免费",
        );
        let out = execute_write_tool(None, &root, &ticket).unwrap();
        assert!(!out.message.contains("混合模式"), "message={}", out.message);
        let path = out.artifact.file_path.unwrap();
        let img = image::open(&path).unwrap().to_rgba8();
        let p = img.get_pixel(32, 32).0;
        assert!(p[0] < 20 && p[1] < 20 && p[2] < 20, "pixel={p:?}");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn comic_pages_export_writes_readable_png() {
        let root = temp_root("comic-pages");
        seed_projects(&root);
        let comic = ComicProject {
            id: "cmc-pages".to_owned(),
            title: "分页测试".to_owned(),
            style: "日系".to_owned(),
            updated_at: 10,
            panels: vec![
                ComicPanel {
                    id: "p1".to_owned(),
                    index: 1,
                    shot: "镜头 01".to_owned(),
                    description: "雨夜城头".to_owned(),
                    dialogue: String::new(),
                    prompt: "rain city".to_owned(),
                    image_path: None,
                },
                ComicPanel {
                    id: "p2".to_owned(),
                    index: 2,
                    shot: "镜头 02".to_owned(),
                    description: "拔剑".to_owned(),
                    dialogue: String::new(),
                    prompt: "sword".to_owned(),
                    image_path: None,
                },
            ],
            source_work_key: None,
            source_version: None,
            bound_character_id: None,
        };
        comic_save(&root, comic.clone()).unwrap();
        crate::design_db::set_work_link(&root, "comic:cmc-pages", Some("proj-a"), "comic").unwrap();
        let work = scoped_works_for_project(&root, "proj-a")
            .into_iter()
            .find(|w| w.work_key == "comic:cmc-pages")
            .unwrap();
        let args = json!({
            "projectId": "proj-a",
            "workKey": work.work_key,
            "comicHash": comic_panels_hash(&comic),
            "pages": [1],
            "panelsPerPage": 4,
        });
        let ticket = new_dialogue_ticket(
            "run-comic-pages",
            "thread-comic-pages",
            "proj-a",
            &work.work_key,
            "export_comic_pages",
            args,
            "分页导出".to_owned(),
            "第 1 页".to_owned(),
            &work.version_token,
            "免费",
        );
        let out = execute_write_tool(None, &root, &ticket).unwrap();
        let path = out.artifact.file_path.unwrap();
        let img = image::open(&path).unwrap();
        assert_eq!(img.dimensions(), (1200, 1600));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn character_image_prompts_cover_avatar_turnaround_and_illustration() {
        let card = CharacterCard {
            id: "chr-img".to_owned(),
            name: "沈砚".to_owned(),
            role: "剑客".to_owned(),
            archetype: "沉默".to_owned(),
            personality: "寡言".to_owned(),
            backstory: "雨夜巡城".to_owned(),
            catchphrase: String::new(),
            voice_id: String::new(),
            avatar_path: None,
            turnaround_path: None,
            outfit_notes: "青色长衫".to_owned(),
            style_prompt: "水墨".to_owned(),
            tags: vec![],
            updated_at: 1,
        };
        let avatar = character_image_prompt(&card, "avatar", "干净背景");
        assert!(avatar.contains("角色头像"));
        assert!(avatar.contains("青色长衫"));
        let turnaround = character_image_prompt(&card, "turnaround", "白底");
        assert!(turnaround.contains("front view"));
        assert!(turnaround.contains("back view"));
        let illustration = character_image_prompt(&card, "illustration", "雨中拔剑");
        assert!(illustration.contains("全身角色插画"));
        assert!(illustration.contains("雨中拔剑"));
    }

    #[test]
    fn canvas_selection_validates_layer_mask_size_and_scope() {
        let root = temp_root("mask-selection");
        seed_projects(&root);
        let src_path = root.join("source.png");
        let mut src = image::RgbaImage::new(64, 48);
        for p in src.pixels_mut() {
            *p = image::Rgba([10, 20, 30, 255]);
        }
        src.save(&src_path).unwrap();
        let asset = design_db::import_asset_file(&root, &src_path).unwrap();
        let doc_id = "doc-mask".to_owned();
        let doc = json!({
            "schemaVersion": 1,
            "id": doc_id,
            "projectId": "proj-a",
            "title": "蒙版测试",
            "canvas": { "width": 64, "height": 48, "unit": "px", "background": "#FFFFFF", "colorSpace": "sRGB" },
            "children": [{
                "id": "layer-img",
                "name": "生图来源",
                "type": "image",
                "visible": true,
                "locked": false,
                "opacity": 1,
                "blendMode": "normal",
                "transform": { "x": 0, "y": 0, "width": 64, "height": 48, "rotation": 0 },
                "assetId": asset.sha256
            }],
            "metadata": { "createdAt": 1, "updatedAt": 2, "revision": 1 }
        });
        design_db::save_document(
            &root,
            &doc_id,
            "proj-a",
            "蒙版测试",
            1,
            &serde_json::to_string(&doc).unwrap(),
            &[asset.sha256.clone()],
        )
        .unwrap();
        crate::design_db::set_work_link(
            &root,
            "image-studio:doc-mask",
            Some("proj-a"),
            "image-studio",
        )
        .unwrap();
        let mask_path = root.join("mask.png");
        let mut mask = image::RgbaImage::new(64, 48);
        for (x, _y, p) in mask.enumerate_pixels_mut() {
            *p = if x < 32 {
                image::Rgba([255, 255, 255, 255])
            } else {
                image::Rgba([0, 0, 0, 255])
            };
        }
        mask.save(&mask_path).unwrap();
        let selection = dialogue_bind_selection(
            &root,
            "thread-mask",
            "proj-a",
            "image-studio:doc-mask",
            "layer-img",
            &mask_path.to_string_lossy(),
            Some("只改左边"),
        )
        .unwrap();
        assert_eq!(
            selection.get("layerId").and_then(|v| v.as_str()),
            Some("layer-img")
        );
        let ratio = selection
            .get("repaintRatio")
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0);
        assert!(ratio > 0.4 && ratio < 0.6, "ratio={ratio}");
        assert!(canvas_selection_for(&root, "thread-mask").is_some());
        // 尺寸不一致拒绝
        let bad_path = root.join("bad-mask.png");
        image::RgbaImage::new(32, 32).save(&bad_path).unwrap();
        assert!(
            dialogue_bind_selection(
            &root,
            "thread-mask",
            "proj-a",
            "image-studio:doc-mask",
            "layer-img",
            &bad_path.to_string_lossy(),
            None
        )
            .is_err()
        );
        // 工作区外文件拒绝
        let outside = std::env::temp_dir().join(format!("outside-mask-{}.png", new_id("m")));
        image::RgbaImage::new(64, 48).save(&outside).unwrap();
        assert!(
            dialogue_bind_selection(
            &root,
            "thread-mask",
            "proj-a",
            "image-studio:doc-mask",
            "layer-img",
            &outside.to_string_lossy(),
            None
        )
            .is_err()
        );
        let _ = std::fs::remove_file(&outside);
        let _ = std::fs::remove_dir_all(&root);
    }

    fn write_job_ledger(root: &Path, job: Value) {
        let ledger = json!({ "version": 1, "jobs": [job] });
        std::fs::write(
            root.join("jobs-ledger.json"),
            serde_json::to_string_pretty(&ledger).unwrap(),
        )
        .unwrap();
    }

    fn sample_result_png(root: &Path, name: &str) -> PathBuf {
        let path = root.join(name);
        let mut img = image::RgbaImage::new(48, 32);
        for p in img.pixels_mut() {
            *p = image::Rgba([20, 180, 90, 255]);
        }
        img.save(&path).unwrap();
        path
    }

    #[test]
    fn design_result_backfill_imports_asset_and_keeps_other_layers() {
        let root = temp_root("backfill-design");
        seed_projects(&root);
        let src = root.join("src.png");
        let mut img = image::RgbaImage::new(48, 32);
        for p in img.pixels_mut() {
            *p = image::Rgba([10, 10, 10, 255]);
        }
        img.save(&src).unwrap();
        let asset = design_db::import_asset_file(&root, &src).unwrap();
        let doc_id = "doc-backfill".to_owned();
        let doc = json!({
            "schemaVersion": 1,
            "id": doc_id,
            "projectId": "proj-a",
            "title": "回填测试",
            "canvas": { "width": 48, "height": 32, "unit": "px", "background": "#FFFFFF", "colorSpace": "sRGB" },
            "children": [
                { "id": "keep-shape", "name": "保留块", "type": "shape", "visible": true, "locked": false, "opacity": 1, "blendMode": "normal",
                  "transform": { "x": 0, "y": 0, "width": 10, "height": 10, "rotation": 0 }, "shapeKind": "rect", "fill": "#112233", "strokeWidth": 0 },
                { "id": "layer-img", "name": "生图来源", "type": "image", "visible": true, "locked": false, "opacity": 1, "blendMode": "normal",
                  "transform": { "x": 0, "y": 0, "width": 48, "height": 32, "rotation": 0 }, "assetId": asset.sha256 }
            ],
            "metadata": { "createdAt": 1, "updatedAt": 2, "revision": 1 }
        });
        design_db::save_document(
            &root,
            &doc_id,
            "proj-a",
            "回填测试",
            1,
            &serde_json::to_string(&doc).unwrap(),
            &[asset.sha256.clone()],
        )
        .unwrap();
        crate::design_db::set_work_link(
            &root,
            "image-studio:doc-backfill",
            Some("proj-a"),
            "image-studio",
        )
        .unwrap();
        let result = sample_result_png(&root, "result.png");
        write_job_ledger(
            &root,
            json!({
                "id": "job-backfill-1", "prompt": "重绘", "status": "完成", "message": null,
                "resultPath": result.to_string_lossy(), "createdAt": "2026-11-22 14:00:00",
                "ratio": "1:1", "longEdge": 512, "count": 1, "sourceImage": null
            }),
        );
        let (state, _rx, _tx) = crate::AppState::new_for_test(root.clone(), 4);
        let work = scoped_works_for_project(&root, "proj-a")
            .into_iter()
            .find(|w| w.work_key == "image-studio:doc-backfill")
            .unwrap();
        let stored = design_db::load_document(&root, &doc_id).unwrap().unwrap();
        let value: Value = serde_json::from_str(&stored.doc_json).unwrap();
        let layer = value["children"]
            .as_array()
            .unwrap()
            .iter()
            .find(|n| n["id"] == "layer-img")
            .unwrap();
        let layer_hash = json_object_hash(layer);
        let args = json!({
            "projectId": "proj-a",
            "workKey": work.work_key,
            "layerId": "layer-img",
            "layerHash": layer_hash,
            "jobId": "job-backfill-1",
        });
        let ticket = new_dialogue_ticket(
            "run-backfill-1",
            "thread-backfill-1",
            "proj-a",
            &work.work_key,
            "apply_design_image_result",
            args.clone(),
            "回填".to_owned(),
            "回填图层".to_owned(),
            &work.version_token,
            "免费",
        );
        let out = execute_write_tool(Some(&state), &root, &ticket).unwrap();
        assert_eq!(out.delivery_status, "artifact_verified");
        let reread = design_db::load_document(&root, &doc_id).unwrap().unwrap();
        let value: Value = serde_json::from_str(&reread.doc_json).unwrap();
        let children = value["children"].as_array().unwrap();
        let img_node = children.iter().find(|n| n["id"] == "layer-img").unwrap();
        assert_ne!(img_node["assetId"].as_str(), Some(asset.sha256.as_str()));
        assert_eq!(
            img_node["aiSource"]["jobId"].as_str(),
            Some("job-backfill-1")
        );
        let shape = children.iter().find(|n| n["id"] == "keep-shape").unwrap();
        assert_eq!(shape["fill"].as_str(), Some("#112233"));
        let snapshots = design_db::list_snapshots(&root, &doc_id).unwrap();
        assert!(!snapshots.is_empty());

        // 同一 job 二次回填：幂等返回，不再改文档。
        let work_now = scoped_works_for_project(&root, "proj-a")
            .into_iter()
            .find(|w| w.work_key == "image-studio:doc-backfill")
            .unwrap();
        let mut again = ticket.clone();
        again.ticket_id = "apr-backfill-2".to_owned();
        again.base_version = work_now.version_token;
        let out2 = execute_write_tool(Some(&state), &root, &again).unwrap();
        assert!(out2.message.contains("此前已回填"));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn comic_panel_backfill_keeps_other_panels_and_rejects_stale_baseline() {
        let root = temp_root("backfill-comic");
        seed_projects(&root);
        let comic = ComicProject {
            id: "cmc-backfill".to_owned(),
            title: "回填漫画".to_owned(),
            style: "日系".to_owned(),
            updated_at: 10,
            panels: vec![
                ComicPanel {
                    id: "pa".to_owned(),
                    index: 1,
                    shot: "1".to_owned(),
                    description: "a".to_owned(),
                    dialogue: "甲".to_owned(),
                    prompt: "a".to_owned(),
                    image_path: None,
                },
                ComicPanel {
                    id: "pb".to_owned(),
                    index: 2,
                    shot: "2".to_owned(),
                    description: "b".to_owned(),
                    dialogue: "乙".to_owned(),
                    prompt: "b".to_owned(),
                    image_path: None,
                },
            ],
            source_work_key: None,
            source_version: None,
            bound_character_id: None,
        };
        comic_save(&root, comic.clone()).unwrap();
        crate::design_db::set_work_link(&root, "comic:cmc-backfill", Some("proj-a"), "comic")
            .unwrap();
        let result = sample_result_png(&root, "panel-result.png");
        write_job_ledger(
            &root,
            json!({
                "id": "job-panel-1", "prompt": "单格", "status": "完成", "message": null,
                "resultPath": result.to_string_lossy(), "createdAt": "2026-11-22 14:00:00",
                "ratio": "1:1", "longEdge": 512, "count": 1, "sourceImage": null
            }),
        );
        let (state, _rx, _tx) = crate::AppState::new_for_test(root.clone(), 4);
        let work = scoped_works_for_project(&root, "proj-a")
            .into_iter()
            .find(|w| w.work_key == "comic:cmc-backfill")
            .unwrap();
        let args = json!({
            "projectId": "proj-a",
            "workKey": work.work_key,
            "panelId": "pb",
            "baseComicHash": comic_panels_hash(&comic),
            "jobId": "job-panel-1",
        });
        let ticket = new_dialogue_ticket(
            "run-panel-1",
            "thread-panel-1",
            "proj-a",
            &work.work_key,
            "apply_comic_panel_result",
            args,
            "回填分格".to_owned(),
            "回填 2 格".to_owned(),
            &work.version_token,
            "免费",
        );
        execute_write_tool(Some(&state), &root, &ticket).unwrap();
        let reread = comic_list(&root)["projects"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|c| serde_json::from_value::<ComicProject>(c.clone()).ok())
            .find(|c| c.id == "cmc-backfill")
            .unwrap();
        let pa = reread.panels.iter().find(|p| p.id == "pa").unwrap();
        let pb = reread.panels.iter().find(|p| p.id == "pb").unwrap();
        assert!(pa.image_path.is_none());
        assert!(pb.image_path.is_some());
        assert_eq!(pa.dialogue, "甲");

        // 基线过期：拒绝回填。
        let stale = new_dialogue_ticket(
            "run-panel-2",
            "thread-panel-2",
            "proj-a",
            &work.work_key,
            "apply_comic_panel_result",
            json!({
                "projectId": "proj-a",
                "workKey": work.work_key,
                "panelId": "pa",
                "baseComicHash": "h-stale",
                "jobId": "job-panel-1",
            }),
            "过期回填".to_owned(),
            "过期".to_owned(),
            &work.version_token,
            "免费",
        );
        let err = match execute_write_tool(Some(&state), &root, &stale) {
            Ok(_) => panic!("过期基线不应回填成功"),
            Err(e) => e,
        };
        assert!(err.contains("版本冲突"), "err={err}");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn character_avatar_backfill_keeps_other_fields() {
        let root = temp_root("backfill-character");
        seed_projects(&root);
        let card = CharacterCard {
            id: "chr-backfill".to_owned(),
            name: "沈砚".to_owned(),
            role: "剑客".to_owned(),
            archetype: "沉默".to_owned(),
            personality: "寡言".to_owned(),
            backstory: "巡城".to_owned(),
            catchphrase: "嗯".to_owned(),
            voice_id: String::new(),
            avatar_path: None,
            turnaround_path: None,
            outfit_notes: "青色长衫".to_owned(),
            style_prompt: "水墨".to_owned(),
            tags: vec![],
            updated_at: 1,
        };
        character_save(&root, card.clone()).unwrap();
        crate::design_db::set_work_link(
            &root,
            "character:chr-backfill",
            Some("proj-a"),
            "character",
        )
        .unwrap();
        let result = sample_result_png(&root, "avatar-result.png");
        write_job_ledger(
            &root,
            json!({
                "id": "job-avatar-1", "prompt": "头像", "status": "完成", "message": null,
                "resultPath": result.to_string_lossy(), "createdAt": "2026-11-22 14:00:00",
                "ratio": "1:1", "longEdge": 512, "count": 1, "sourceImage": null
            }),
        );
        let (state, _rx, _tx) = crate::AppState::new_for_test(root.clone(), 4);
        let work = scoped_works_for_project(&root, "proj-a")
            .into_iter()
            .find(|w| w.work_key == "character:chr-backfill")
            .unwrap();
        let ticket = new_dialogue_ticket(
            "run-avatar-1",
            "thread-avatar-1",
            "proj-a",
            &work.work_key,
            "apply_character_image_result",
            json!({
                "projectId": "proj-a",
                "workKey": work.work_key,
                "cardVersion": character_version(&card),
                "jobId": "job-avatar-1",
                "outputType": "avatar",
            }),
            "回填头像".to_owned(),
            "头像".to_owned(),
            &work.version_token,
            "免费",
        );
        execute_write_tool(Some(&state), &root, &ticket).unwrap();
        let reread = character_list(&root)["items"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|c| serde_json::from_value::<CharacterCard>(c.clone()).ok())
            .find(|c| c.id == "chr-backfill")
            .unwrap();
        assert!(
            reread
                .avatar_path
                .as_deref()
                .unwrap_or("")
                .ends_with("avatar-result.png")
        );
        assert_eq!(reread.outfit_notes, "青色长衫");
        assert_eq!(reread.name, "沈砚");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn search_finds_three_week_old_drawing_and_opens_it() {
        let root = temp_root("search-old-drawing");
        seed_projects(&root);
        let now = now_secs();
        let dir = crate::drawing_anim::projects_dir(&root);
        std::fs::create_dir_all(&dir).unwrap();
        let old = json!({
            "schemaVersion": 1,
            "id": "draw-old-ref",
            "title": "雨夜手绘参考图",
            "projectId": "proj-a",
            "createdAt": now - 30 * 86_400,
            "updatedAt": now - 21 * 86_400,
            "strokes": [{ "points": [{ "x": 1, "y": 2 }] }],
            "params": { "durationSec": 3.0 },
            "source": { "path": "" },
            "revisions": []
        });
        std::fs::write(
            dir.join("draw-old-ref.json"),
            serde_json::to_string(&old).unwrap(),
        )
        .unwrap();
        let args = json!({
            "projectId": "proj-a",
            "query": "找三周前的手绘参考图",
            "mediums": ["drawing"],
            "sinceDays": 28,
            "untilDays": 14,
            "limit": 5,
            "cursor": "0"
        });
        let (out, cits) =
            execute_readonly_tool(&root, "search_project_materials", &args, Some("proj-a"))
                .unwrap();
        assert_eq!(
            out.get("total").and_then(|v| v.as_u64()),
            Some(1),
            "out={out}"
        );
        assert_eq!(cits.len(), 1);
        assert_eq!(cits[0].work_key.as_deref(), Some("drawing:draw-old-ref"));
        assert!(cits[0].title.contains("雨夜手绘参考图"));
        // 越界时间窗：不返回。
        let (none, none_cits) = execute_readonly_tool(
            &root,
            "search_project_materials",
            &json!({
                "projectId": "proj-a",
                "query": "手绘",
                "mediums": ["drawing"],
                "sinceDays": 10,
                "untilDays": 0
            }),
            Some("proj-a"),
        )
        .unwrap();
        assert_eq!(none.get("count").and_then(|v| v.as_u64()), Some(0));
        assert!(none_cits.is_empty());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn video_shot_material_replacement_uses_project_image() {
        let root = temp_root("video-replace-image");
        seed_projects(&root);
        seed_video_with_shots(&root);
        // 项目内一张已归档图片：写历史库 + 作品链接。
        let image_path = sample_result_png(&root, "project-image.png");
        let mut db = yz_kernel::HistoryDb::open(&root.join("history.sqlite3")).unwrap();
        db.insert(&yz_kernel::HistoryEntry {
            id: "img-project-1".to_owned(),
            operation: yz_kernel::ImageOperation::Generate,
            prompt: "项目参考图".to_owned(),
            asset_path: image_path.clone(),
            width: Some(48),
            height: Some(32),
            created_at: "2026-11-22 14:00:00".to_owned(),
        })
        .unwrap();
        crate::design_db::set_work_link(&root, "image:img-project-1", Some("proj-a"), "image")
            .unwrap();
        let video_work = scoped_works_for_project(&root, "proj-a")
            .into_iter()
            .find(|w| w.medium == "video-project")
            .unwrap();
        let (args, _summary, preview) = plan_video_shot_ops(
            &root,
            "proj-a",
            &video_work,
            "用项目里这张已选图片替换第 2 镜",
            None,
        )
        .unwrap();
        assert!(preview.contains("替换"), "preview={preview}");
        let ticket = new_dialogue_ticket(
            "run-video-replace",
            "thread-video-replace",
            "proj-a",
            &video_work.work_key,
            "update_video_shots",
            args,
            "替换第 2 镜素材".to_owned(),
            preview,
            &video_work.version_token,
            "免费",
        );
        execute_write_tool(None, &root, &ticket).unwrap();
        let reread = video_project_list(&root)
            .get("projects")
            .and_then(|v| v.as_array())
            .and_then(|arr| {
                arr.iter()
                    .filter_map(|p| serde_json::from_value::<VideoProjectRecord>(p.clone()).ok())
                    .find(|p| p.id == "vidp-shots")
            })
            .unwrap();
        let shot_b = reread
            .shots
            .iter()
            .find(|s| s.get("id").and_then(|v| v.as_str()) == Some("s2"))
            .unwrap();
        assert_eq!(
            shot_b
                .get("keyframePath")
                .and_then(|v| v.as_str())
                .map(PathBuf::from),
            Some(image_path)
        );
        assert_eq!(
            shot_b.get("keyframeSourceWorkKey").and_then(|v| v.as_str()),
            Some("image:img-project-1")
        );
        // 其他镜头未获得关键帧。
        let shot_a = reread
            .shots
            .iter()
            .find(|s| s.get("id").and_then(|v| v.as_str()) == Some("s1"))
            .unwrap();
        assert!(shot_a.get("keyframePath").is_none());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn job_status_helpers_read_ledger_and_detect_intent() {
        assert!(looks_like_image_jobs_status("生图任务好了吗"));
        assert!(looks_like_image_jobs_status("我那个任务状态怎么样"));
        assert!(!looks_like_image_jobs_status("把生成结果回填"));
        let root = temp_root("job-status");
        write_job_ledger(
            &root,
            json!({
                "id": "job-status-1", "prompt": "x", "status": "失败", "message": "上游超时",
                "resultPath": null, "createdAt": "2026-11-22 14:00:00",
                "ratio": "1:1", "longEdge": 512, "count": 1, "sourceImage": null
            }),
        );
        let job = ledger_job(&root, "job-status-1").unwrap();
        assert_eq!(job.get("status").and_then(|v| v.as_str()), Some("失败"));
        assert!(ledger_job(&root, "missing").is_none());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn video_render_uses_shot_keyframes_before_clips() {
        let root = temp_root("video-shot-render");
        seed_projects(&root);
        let png = sample_result_png(&root, "shot-keyframe.png");
        let project = VideoProjectRecord {
            id: "vidp-shot-render".to_owned(),
            title: "镜头关键帧渲染".to_owned(),
            idea_input: String::new(),
            script_text: String::new(),
            ratio: "16:9".to_owned(),
            motion: "none".to_owned(),
            transition: "none".to_owned(),
            fit: "cover".to_owned(),
            clip_duration: 3.0,
            fps: 24,
            transition_duration: 0.5,
            clips: vec![],
            shots: vec![
                json!({ "id": "s1", "index": 1, "title": "一", "duration": 3 }),
                json!({ "id": "s2", "index": 2, "title": "二", "duration": 4, "keyframePath": png.to_string_lossy() }),
                json!({ "id": "s3", "index": 3, "title": "三", "duration": 3 }),
            ],
            character_ids: vec![],
            rendered_video_path: None,
            source_project_id: None,
            source_work_key: None,
            source_hash: None,
            updated_at: 1,
            ..Default::default()
        };
        video_project_save(&root, project).unwrap();
        crate::design_db::set_work_link(
            &root,
            "video-project:vidp-shot-render",
            Some("proj-a"),
            "video-project",
        )
        .unwrap();
        let work = scoped_works_for_project(&root, "proj-a")
            .into_iter()
            .find(|w| w.work_key == "video-project:vidp-shot-render")
            .unwrap();
        let ticket = new_dialogue_ticket(
            "run-shot-render",
            "thread-shot-render",
            "proj-a",
            &work.work_key,
            "render_video_project",
            json!({ "projectId": "proj-a", "workKey": work.work_key }),
            "渲染镜头关键帧".to_owned(),
            "用第 2 镜关键帧出片".to_owned(),
            &work.version_token,
            "免费",
        );
        let out = execute_write_tool(None, &root, &ticket).unwrap();
        let path = out.artifact.file_path.clone().unwrap();
        assert!(path.ends_with(".mp4"), "path={path}");
        assert!(std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0) > 0);
        let reread = video_project_list(&root)["projects"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|p| serde_json::from_value::<VideoProjectRecord>(p.clone()).ok())
            .find(|p| p.id == "vidp-shot-render")
            .unwrap();
        assert_eq!(reread.rendered_video_path.as_deref(), Some(path.as_str()));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn search_keeps_same_title_works_distinct_and_reports_empty() {
        let root = temp_root("search-same-title");
        seed_projects(&root);
        for (id, color) in [("doc-same-1", "#AA0000"), ("doc-same-2", "#00AA00")] {
            let doc = json!({
                "schemaVersion": 1,
                "id": id,
                "projectId": "proj-a",
                "title": "同名海报",
                "canvas": { "width": 64, "height": 64, "unit": "px", "background": "#FFFFFF", "colorSpace": "sRGB" },
                "children": [{
                    "id": "s1", "name": "块", "type": "shape", "visible": true, "locked": false,
                    "opacity": 1, "blendMode": "normal",
                    "transform": { "x": 0, "y": 0, "width": 20, "height": 20, "rotation": 0 },
                    "shapeKind": "rect", "fill": color, "strokeWidth": 0
                }],
                "metadata": { "createdAt": 1, "updatedAt": 2, "revision": 1 }
            });
            design_db::save_document(
                &root,
                id,
                "proj-a",
                "同名海报",
                1,
                &serde_json::to_string(&doc).unwrap(),
                &[],
            )
            .unwrap();
            crate::design_db::set_work_link(
                &root,
                &format!("image-studio:{id}"),
                Some("proj-a"),
                "image-studio",
            )
            .unwrap();
        }
        let (out, cits) = execute_readonly_tool(
            &root,
            "search_project_materials",
            &json!({ "projectId": "proj-a", "query": "同名海报", "mediums": ["image-studio"] }),
            Some("proj-a"),
        )
        .unwrap();
        assert_eq!(
            out.get("total").and_then(|v| v.as_u64()),
            Some(2),
            "out={out}"
        );
        assert_eq!(cits.len(), 2);
        let keys: std::collections::HashSet<&str> =
            cits.iter().filter_map(|c| c.work_key.as_deref()).collect();
        assert_eq!(keys.len(), 2);
        let (none, none_cits) = execute_readonly_tool(
            &root,
            "search_project_materials",
            &json!({ "projectId": "proj-a", "query": "完全不存在的素材" }),
            Some("proj-a"),
        )
        .unwrap();
        assert_eq!(none.get("count").and_then(|v| v.as_u64()), Some(0));
        assert!(none_cits.is_empty());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn bound_novel_chapter_reads_editor_selection() {
        let root = temp_root("bound-novel-chapter");
        let book = NovelBook {
            id: "book-bind".to_owned(),
            chapters: vec![
                NovelChapter {
                    id: "c1".to_owned(),
                    title: "第 1 章".to_owned(),
                    ..Default::default()
                },
                NovelChapter {
                    id: "c2".to_owned(),
                    title: "第 2 章".to_owned(),
                    ..Default::default()
                },
            ],
            ..Default::default()
        };
        let selections = json!({
            "selections": {
                "thread-1": {
                    "kind": "novel", "bookId": "book-bind", "chapterId": "c2",
                    "paragraphIndex": 0, "excerpt": "第二段"
                }
            }
        });
        std::fs::create_dir_all(root.join("saios")).unwrap();
        std::fs::write(
            canvas_selection_path(&root),
            serde_json::to_string(&selections).unwrap(),
        )
        .unwrap();
        assert_eq!(
            bound_novel_chapter(&root, "thread-1", &book).map(|c| c.id.as_str()),
            Some("c2")
        );
        assert!(bound_novel_chapter(&root, "missing", &book).is_none());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn novel_selection_binding_maps_unique_paragraph_and_rejects_ambiguity() {
        let root = temp_root("novel-selection");
        seed_projects(&root);
        let book_id = "novel-select".to_owned();
        let chapter_id = "ch-select".to_owned();
        let book = NovelBook {
            id: book_id.clone(),
            title: "选区测试".to_owned(),
            genre: "悬疑".to_owned(),
            summary: String::new(),
            target_words: 0,
            updated_at: 1,
            chapters: vec![NovelChapter {
                id: chapter_id.clone(),
                title: "第 1 章".to_owned(),
                outline: String::new(),
                content: "第一段铺垫。\n\n第二段需要更紧凑。\n\n第三段收尾。".to_owned(),
                words: 0,
                updated_at: 1,
                volume: String::new(),
                status: String::new(),
                pov: String::new(),
                summary: String::new(),
                scene_beats: vec![],
                revisions: vec![],
            }],
            ..Default::default()
        };
        novel_save(&root, book).unwrap();
        crate::design_db::set_work_link(&root, "novel:novel-select", Some("proj-a"), "novel")
            .unwrap();
        let sel = dialogue_bind_novel_selection(
            &root,
            "thread-novel-sel",
            "proj-a",
            "novel:novel-select",
            &book_id,
            &chapter_id,
            "第二段需要更紧凑",
        )
        .unwrap();
        assert_eq!(sel.get("paragraphIndex").and_then(|v| v.as_u64()), Some(1));
        assert!(
            sel.get("excerpt")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .contains("第二段")
        );
        // 选区文字在多个段落出现 → 拒绝。
        let ambiguous = dialogue_bind_novel_selection(
            &root,
            "thread-novel-sel",
            "proj-a",
            "novel:novel-select",
            &book_id,
            &chapter_id,
            "段",
        );
        assert!(ambiguous.is_err());
        // 不在章节里 → 拒绝。
        assert!(
            dialogue_bind_novel_selection(
            &root,
            "thread-novel-sel",
            "proj-a",
            "novel:novel-select",
            &book_id,
            &chapter_id,
            "完全不存在的一句话"
        )
            .is_err()
        );
        // 作品与书不一致 → 拒绝。
        assert!(
            dialogue_bind_novel_selection(
            &root,
            "thread-novel-sel",
            "proj-a",
            "novel:other-book",
            &book_id,
            &chapter_id,
            "第三段收尾"
        )
            .is_err()
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn batch_backfill_applies_all_completed_jobs_and_clears_bindings() {
        let root = temp_root("batch-backfill");
        seed_projects(&root);
        // 设计图层
        let src = root.join("batch-src.png");
        let mut img = image::RgbaImage::new(32, 32);
        for p in img.pixels_mut() {
            *p = image::Rgba([10, 10, 10, 255]);
        }
        img.save(&src).unwrap();
        let asset = design_db::import_asset_file(&root, &src).unwrap();
        let doc_id = "doc-batch".to_owned();
        let doc = json!({
            "schemaVersion": 1, "id": doc_id, "projectId": "proj-a", "title": "批量回填",
            "canvas": { "width": 32, "height": 32, "unit": "px", "background": "#FFFFFF", "colorSpace": "sRGB" },
            "children": [{ "id": "layer-batch", "name": "图层", "type": "image", "visible": true, "locked": false,
                "opacity": 1, "blendMode": "normal", "transform": { "x": 0, "y": 0, "width": 32, "height": 32, "rotation": 0 },
                "assetId": asset.sha256 }],
            "metadata": { "createdAt": 1, "updatedAt": 2, "revision": 1 }
        });
        design_db::save_document(
            &root,
            &doc_id,
            "proj-a",
            "批量回填",
            1,
            &serde_json::to_string(&doc).unwrap(),
            &[asset.sha256.clone()],
        )
        .unwrap();
        crate::design_db::set_work_link(
            &root,
            "image-studio:doc-batch",
            Some("proj-a"),
            "image-studio",
        )
        .unwrap();
        let stored = design_db::load_document(&root, &doc_id).unwrap().unwrap();
        let value: Value = serde_json::from_str(&stored.doc_json).unwrap();
        let layer_hash = json_object_hash(&value["children"][0]);
        // 漫画分格
        let comic = ComicProject {
            id: "cmc-batch".to_owned(),
            title: "批量回填漫画".to_owned(),
            style: "日系".to_owned(),
            updated_at: 1,
            panels: vec![ComicPanel {
                id: "panel-batch".to_owned(),
                index: 1,
                shot: "1".to_owned(),
                description: "a".to_owned(),
                dialogue: "甲".to_owned(),
                prompt: "a".to_owned(),
                image_path: None,
            }],
            source_work_key: None,
            source_version: None,
            bound_character_id: None,
        };
        comic_save(&root, comic.clone()).unwrap();
        crate::design_db::set_work_link(&root, "comic:cmc-batch", Some("proj-a"), "comic").unwrap();
        let result = sample_result_png(&root, "batch-result.png");
        let jobs = json!([
            { "id": "job-batch-design", "prompt": "x", "status": "完成", "message": null, "resultPath": result.to_string_lossy(),
              "createdAt": "2026-11-22 14:00:00", "ratio": "1:1", "longEdge": 512, "count": 1, "sourceImage": null },
            { "id": "job-batch-comic", "prompt": "y", "status": "完成", "message": null, "resultPath": result.to_string_lossy(),
              "createdAt": "2026-11-22 14:01:00", "ratio": "1:1", "longEdge": 512, "count": 1, "sourceImage": null }
        ]);
        std::fs::write(
            root.join("jobs-ledger.json"),
            serde_json::to_string(&json!({ "version": 1, "jobs": jobs })).unwrap(),
        )
        .unwrap();
        record_pending_image_job(
            &root,
            "job-batch-design",
            json!({
            "kind": "design-layer", "projectId": "proj-a", "workKey": "image-studio:doc-batch",
            "targetId": "layer-batch", "baseHash": layer_hash, "createdAt": 1
            }),
        )
        .unwrap();
        record_pending_image_job(
            &root,
            "job-batch-comic",
            json!({
            "kind": "comic-panel", "projectId": "proj-a", "workKey": "comic:cmc-batch",
            "targetId": "panel-batch", "baseHash": comic_panels_hash(&comic), "createdAt": 2
            }),
        )
        .unwrap();
        let (state, _rx, _tx) = crate::AppState::new_for_test(root.clone(), 4);
        let ticket = new_dialogue_ticket(
            "run-batch",
            "thread-batch",
            "proj-a",
            "",
            "apply_completed_image_results",
            json!({ "projectId": "proj-a" }),
            "批量回填".to_owned(),
            "全部完成".to_owned(),
            "",
            "免费",
        );
        let out = execute_write_tool(Some(&state), &root, &ticket).unwrap();
        assert_eq!(out.delivery_status, "artifact_verified", "{}", out.message);
        assert!(out.message.contains("成功 2"), "{}", out.message);
        assert!(pending_image_jobs(&root, "proj-a").is_empty());
        let reread_doc = design_db::load_document(&root, &doc_id).unwrap().unwrap();
        let value: Value = serde_json::from_str(&reread_doc.doc_json).unwrap();
        assert_ne!(
            value["children"][0]["assetId"].as_str(),
            Some(asset.sha256.as_str())
        );
        let comic_after = comic_list(&root)["projects"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|c| serde_json::from_value::<ComicProject>(c.clone()).ok())
            .find(|c| c.id == "cmc-batch")
            .unwrap();
        assert!(comic_after.panels[0].image_path.is_some());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn pending_binding_failure_is_reported_without_suggesting_duplicate_submission() {
        let unchanged = append_pending_image_binding_warning(
            "任务已提交".to_owned(),
            "job-1",
            None,
        );
        assert_eq!(unchanged, "任务已提交");

        let warning = append_pending_image_binding_warning(
            "任务已提交".to_owned(),
            "job-1",
            Some("拒绝访问".to_owned()),
        );
        assert!(warning.contains("主任务 ID：job-1"));
        assert!(warning.contains("保存对话待回填关联失败：拒绝访问"));
        assert!(warning.contains("请勿重复提交"));
        assert!(warning.contains("暂时不会出现在本对话的待回填列表中"));
    }

    #[test]
    fn pending_image_binding_updates_do_not_drop_concurrent_jobs() {
        let root = temp_root("pending-image-concurrent-writes");
        let workers = 12usize;
        let jobs_per_worker = 8usize;
        let barrier = Arc::new(std::sync::Barrier::new(workers));
        let handles = (0..workers)
            .map(|worker| {
                let root = root.clone();
                let barrier = Arc::clone(&barrier);
                std::thread::spawn(move || {
                    barrier.wait();
                    for job in 0..jobs_per_worker {
                        let job_id = format!("job-{worker}-{job}");
                        record_pending_image_job(
                            &root,
                            &job_id,
                            json!({
                                "kind": "character-image",
                                "projectId": "proj-concurrent",
                                "threadId": "thread-concurrent",
                                "createdAt": job as u64,
                            }),
                        )
                        .unwrap();
                    }
                })
            })
            .collect::<Vec<_>>();
        for handle in handles {
            handle.join().unwrap();
        }

        let pending = pending_image_jobs(&root, "proj-concurrent");
        assert_eq!(pending.len(), workers * jobs_per_worker);
        let unique_ids = pending
            .iter()
            .map(|(job_id, _)| job_id.as_str())
            .collect::<std::collections::HashSet<_>>();
        assert_eq!(unique_ids.len(), workers * jobs_per_worker);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn pending_image_binding_update_preserves_corrupt_ledger_for_recovery() {
        let root = temp_root("pending-image-corrupt-ledger");
        let path = pending_image_jobs_path(&root);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let corrupt = "{\"jobs\": ";
        std::fs::write(&path, corrupt).unwrap();

        let error = record_pending_image_job(
            &root,
            "job-must-not-overwrite-corrupt-data",
            json!({ "projectId": "proj-a" }),
        )
        .unwrap_err();
        assert!(error.contains("原文件已保留"), "{error}");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), corrupt);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn pending_image_jobs_are_scoped_to_bound_dialogue_and_existing_result() {
        let root = temp_root("dialogue-image-handoff");
        seed_projects(&root);
        let result = sample_result_png(&root, "handoff-ready.png");
        std::fs::write(
            root.join("jobs-ledger.json"),
            serde_json::to_string(&json!({
                "version": 1,
                "jobs": [{
                    "id": "job-handoff-a",
                    "prompt": "handoff fixture",
                    "status": "完成",
                    "message": null,
                    "resultPath": result.to_string_lossy(),
                    "createdAt": "2026-11-26 12:00:00",
                    "ratio": "1:1",
                    "longEdge": 32,
                    "count": 1,
                    "sourceImage": null
                }]
            }))
            .unwrap(),
        )
        .unwrap();

        let thread_a = dialogue_create(&root, Some("回填会话 A"), None).unwrap()["createdId"]
            .as_str()
            .unwrap()
            .to_owned();
        let thread_b = dialogue_create(&root, Some("回填会话 B"), None).unwrap()["createdId"]
            .as_str()
            .unwrap()
            .to_owned();
        dialogue_bind_context(&root, &thread_a, Some("proj-a"), None).unwrap();
        dialogue_bind_context(&root, &thread_b, Some("proj-a"), None).unwrap();
        record_pending_image_job(
            &root,
            "job-handoff-a",
            json!({
                "kind": "design-layer",
                "threadId": thread_a,
                "runId": "run-handoff-a",
                "projectId": "proj-a",
                "workKey": null,
                "targetId": "layer-a",
                "createdAt": 1
            }),
        )
        .unwrap();
        record_pending_image_job(
            &root,
            "job-handoff-other-thread",
            json!({
                "kind": "character-image",
                "threadId": thread_b,
                "runId": "run-handoff-b",
                "projectId": "proj-a",
                "workKey": null,
                "targetId": "character-b",
                "createdAt": 2
            }),
        )
        .unwrap();

        let (app, _rx, _tx) = crate::AppState::new_for_test(root.clone(), 2);
        let view = dialogue_pending_image_jobs(&root, &app, &thread_a, "proj-a", None).unwrap();
        assert_eq!(view["total"], 1);
        assert_eq!(view["readyCount"], 1);
        assert_eq!(view["writeRequiresApproval"], true);
        assert_eq!(view["jobs"][0]["jobId"], "job-handoff-a");
        assert_eq!(view["jobs"][0]["readyToApply"], true);
        assert!(view["jobs"][0].get("resultPath").is_none());
        assert!(dialogue_pending_image_jobs(&root, &app, &thread_a, "proj-b", None).is_err());
        assert!(dialogue_pending_image_jobs(
            &root,
            &app,
            &thread_a,
            "proj-a",
            Some("image:other")
        )
        .is_err());
        assert_eq!(pending_image_jobs(&root, "proj-a").len(), 2);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn video_shot_reorder_updates_locate_and_reopen() {
        let root = temp_root("video-reorder-locate");
        seed_projects(&root);
        seed_video_with_shots(&root);
        let work = scoped_works_for_project(&root, "proj-a")
            .into_iter()
            .find(|w| w.medium == "video-project")
            .unwrap();
        let (args, _summary, preview) =
            plan_video_shot_ops(&root, "proj-a", &work, "把第 3 镜调到第 1 镜后面", None).unwrap();
        let ticket = new_dialogue_ticket(
            "run-reorder",
            "thread-reorder",
            "proj-a",
            &work.work_key,
            "update_video_shots",
            args,
            "镜头调序".to_owned(),
            preview,
            &work.version_token,
            "免费",
        );
        execute_write_tool(None, &root, &ticket).unwrap();
        let reread = video_project_list(&root)["projects"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|p| serde_json::from_value::<VideoProjectRecord>(p.clone()).ok())
            .find(|p| p.id == "vidp-shots")
            .unwrap();
        let ids: Vec<&str> = reread
            .shots
            .iter()
            .filter_map(|s| s.get("id").and_then(|v| v.as_str()))
            .collect();
        assert_eq!(ids, vec!["s1", "s3", "s2"]);
        let work_now = scoped_works_for_project(&root, "proj-a")
            .into_iter()
            .find(|w| w.medium == "video-project")
            .unwrap();
        let (objects, _) =
            locate_object(&root, "proj-a", &work_now, "定位这个视频第 3 镜", None).unwrap();
        assert_eq!(objects.len(), 1);
        assert_eq!(objects[0].id, "s2");
        let (first, _) =
            locate_object(&root, "proj-a", &work_now, "定位这个视频第 1 镜", None).unwrap();
        assert_eq!(first[0].id, "s1");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn pick_novel_chapter_handles_titles_with_spaces() {
        let book = NovelBook {
            id: "book-space".to_owned(),
            title: "空格章节".to_owned(),
            chapters: vec![
                NovelChapter {
                    id: "c1".to_owned(),
                    title: "第 1 章 雨夜".to_owned(),
                    content: "正文一".to_owned(),
                    ..Default::default()
                },
                NovelChapter {
                    id: "c2".to_owned(),
                    title: "第 2 章 酒馆".to_owned(),
                    content: "正文二".to_owned(),
                    ..Default::default()
                },
            ],
            ..Default::default()
        };
        assert_eq!(
            pick_novel_chapter(&book, "把第 2 章改编成漫画").map(|c| c.id.as_str()),
            Some("c2")
        );
        assert_eq!(
            pick_novel_chapter(&book, "第 1 章").map(|c| c.id.as_str()),
            Some("c1")
        );
        assert!(pick_novel_chapter(&book, "把这本书改编成漫画").is_none());
        let single = NovelBook {
            chapters: vec![NovelChapter {
                id: "only".to_owned(),
                title: "第 1 章".to_owned(),
                ..Default::default()
            }],
            ..Default::default()
        };
        assert_eq!(
            pick_novel_chapter(&single, "改编成漫画").map(|c| c.id.as_str()),
            Some("only")
        );
    }

    #[test]
    fn video_shot_replacement_accepts_rendered_video_work() {
        let root = temp_root("video-replace-video");
        seed_projects(&root);
        seed_video_with_shots(&root);
        let clip = root.join("source-clip.mp4");
        std::fs::write(&clip, b"placeholder").unwrap();
        let source = VideoProjectRecord {
            id: "vidp-source-video".to_owned(),
            title: "来源短片".to_owned(),
            idea_input: String::new(),
            script_text: String::new(),
            ratio: "16:9".to_owned(),
            motion: "none".to_owned(),
            transition: "none".to_owned(),
            fit: "cover".to_owned(),
            clip_duration: 3.0,
            fps: 24,
            transition_duration: 0.5,
            clips: vec![],
            shots: vec![],
            character_ids: vec![],
            rendered_video_path: Some(clip.to_string_lossy().to_string()),
            source_project_id: None,
            source_work_key: None,
            source_hash: None,
            updated_at: 1,
            ..Default::default()
        };
        video_project_save(&root, source).unwrap();
        crate::design_db::set_work_link(
            &root,
            "video-project:vidp-source-video",
            Some("proj-a"),
            "video-project",
        )
        .unwrap();
        let target = scoped_works_for_project(&root, "proj-a")
            .into_iter()
            .find(|w| w.work_key == "video-project:vidp-shots")
            .unwrap();
        let (args, _summary, preview) =
            plan_video_shot_ops(&root, "proj-a", &target, "用项目里的视频替换第 2 镜", None)
        .unwrap();
        assert!(preview.contains("视频片段"), "preview={preview}");
        let ticket = new_dialogue_ticket(
            "run-video-src",
            "thread-video-src",
            "proj-a",
            &target.work_key,
            "update_video_shots",
            args,
            "视频替换".to_owned(),
            preview,
            &target.version_token,
            "免费",
        );
        execute_write_tool(None, &root, &ticket).unwrap();
        let reread = video_project_list(&root)["projects"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|p| serde_json::from_value::<VideoProjectRecord>(p.clone()).ok())
            .find(|p| p.id == "vidp-shots")
            .unwrap();
        let s2 = reread
            .shots
            .iter()
            .find(|s| s.get("id").and_then(|v| v.as_str()) == Some("s2"))
            .unwrap();
        assert_eq!(
            s2.get("keyframePath")
                .and_then(|v| v.as_str())
                .map(PathBuf::from),
            Some(clip)
        );
        assert_eq!(
            s2.get("keyframeSourceWorkKey").and_then(|v| v.as_str()),
            Some("video-project:vidp-source-video")
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn video_replacement_rejects_video_from_another_project() {
        let root = temp_root("video-replace-cross-project");
        seed_projects(&root);
        seed_video_with_shots(&root);
        let clip = root.join("other-project.mp4");
        std::fs::write(&clip, b"placeholder").unwrap();
        let source = VideoProjectRecord {
            id: "vidp-other".to_owned(),
            title: "别的项目的短片".to_owned(),
            idea_input: String::new(),
            script_text: String::new(),
            ratio: "16:9".to_owned(),
            motion: "none".to_owned(),
            transition: "none".to_owned(),
            fit: "cover".to_owned(),
            clip_duration: 3.0,
            fps: 24,
            transition_duration: 0.5,
            clips: vec![],
            shots: vec![],
            character_ids: vec![],
            rendered_video_path: Some(clip.to_string_lossy().to_string()),
            source_project_id: None,
            source_work_key: None,
            source_hash: None,
            updated_at: 1,
            ..Default::default()
        };
        video_project_save(&root, source).unwrap();
        crate::design_db::set_work_link(
            &root,
            "video-project:vidp-other",
            Some("proj-b"),
            "video-project",
        )
        .unwrap();
        let target = scoped_works_for_project(&root, "proj-a")
            .into_iter()
            .find(|w| w.work_key == "video-project:vidp-shots")
            .unwrap();
        let err = plan_video_shot_ops(&root, "proj-a", &target, "用项目里的视频替换第 2 镜", None)
            .unwrap_err();
        assert!(
            err.contains("没有已渲染的视频素材") || err.contains("不属于当前项目"),
            "{err}"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn running_task_without_executor_is_shown_as_interrupted() {
        assert_eq!(effective_task_status("running", true), "running");
        assert_eq!(effective_task_status("running", false), "interrupted");
        assert_eq!(
            effective_task_status("awaiting_confirmation", false),
            "awaiting_confirmation"
        );
        assert_eq!(effective_task_status("failed", false), "failed");
    }

    #[test]
    fn script_pipeline_is_detected_only_for_multi_step_requests() {
        assert!(looks_like_script_pipeline(
            "读一下这个视频现有的脚本，拆成六个镜头，找出前后不连贯的地方，修订后给我预览。我确认以后另存为一个新版本。"
        ));
        assert!(!looks_like_script_pipeline("这个脚本讲了什么？"));
        assert!(!looks_like_script_pipeline("先给我一个拆镜方案"));
        assert!(looks_like_script_pipeline(
            "把这场戏分成八个镜头，检查一下前后衔接，先给我看。"
        ));
        assert!(looks_like_script_pipeline(
            "把这段拆成 4 镜，检查衔接后给我看。"
        ));
        assert!(!looks_like_script_pipeline("这个脚本有几个镜头？"));
        assert!(!looks_like_script_pipeline("怎么把一场戏拆成八镜？"));
        assert_eq!(
            classify_intent(
                "读一下这个视频现有的脚本，拆成六个镜头，检查连贯并修订后预览",
                true
            ),
            "script_pipeline"
        );
        assert_eq!(
            classify_intent(
                "读一下这个视频现有的脚本，拆成六个镜头，检查连贯并修订后预览",
                false
            ),
            "clarify_needed"
        );
    }

    #[test]
    fn shot_validation_checks_count_order_fields_and_evidence() {
        let source = "雨夜，长安城头，沈砚拔剑追出，黑影翻墙而去。";
        let make = |index: u64, ev: &str| {
            json!({
            "index": index, "scene": "长安城头", "time": "夜", "action": "追赶", "shotSize": "全景", "camera": "推进", "scriptEvidence": ev
            })
        };
        let good =
            json!({ "shots": (1..=6).map(|i| make(i, "雨夜，长安城头")).collect::<Vec<_>>() });
        assert!(validate_shot_structure(&good, source, 6).is_empty());

        let five =
            json!({ "shots": (1..=5).map(|i| make(i, "雨夜，长安城头")).collect::<Vec<_>>() });
        assert!(
            validate_shot_structure(&five, source, 6)
                .iter()
                .any(|p| p.contains("镜头数量"))
        );

        let wrong_order = json!({ "shots": (1..=6).map(|i| make(if i == 2 { 9 } else { i }, "雨夜，长安城头")).collect::<Vec<_>>() });
        assert!(
            validate_shot_structure(&wrong_order, source, 6)
                .iter()
                .any(|p| p.contains("index"))
        );

        let bad_evidence =
            json!({ "shots": (1..=6).map(|i| make(i, "不存在的台词内容")).collect::<Vec<_>>() });
        assert!(
            validate_shot_structure(&bad_evidence, source, 6)
                .iter()
                .any(|p| p.contains("脚本依据"))
        );
    }

    #[test]
    fn shot_count_parsing_supports_chinese_and_arabic_and_flags_conflicts() {
        assert_eq!(
            parse_shot_count_spec("把这场戏分成八个镜头，检查一下前后衔接，先给我看。"),
            ShotCountSpec::Explicit(8)
        );
        assert_eq!(
            parse_shot_count_spec("把这段拆成 4 镜，检查衔接后给我看。"),
            ShotCountSpec::Explicit(4)
        );
        assert_eq!(
            parse_shot_count_spec("拆成12个镜头并检查衔接"),
            ShotCountSpec::Explicit(12)
        );
        assert_eq!(
            parse_shot_count_spec("拆成两个镜头并检查衔接"),
            ShotCountSpec::Explicit(2)
        );
        assert_eq!(
            parse_shot_count_spec("把脚本拆成镜头并检查衔接"),
            ShotCountSpec::Missing
        );
        assert_eq!(
            parse_shot_count_spec("拆成二十个镜头并检查衔接"),
            ShotCountSpec::OutOfRange(20)
        );
        assert_eq!(
            parse_shot_count_spec("拆成四个镜头和八个镜头，检查衔接"),
            ShotCountSpec::Ambiguous(vec![4, 8])
        );
    }

    #[test]
    fn eight_shot_structure_and_continuity_follow_target_count() {
        let source = "雨夜，长安城头，沈砚拔剑追出，黑影翻墙而去。";
        let make = |index: u64, ev: &str| {
            json!({
            "index": index, "scene": "长安城头", "time": "夜", "action": "追赶", "shotSize": "全景", "camera": "推进", "scriptEvidence": ev
            })
        };
        let eight =
            json!({ "shots": (1..=8).map(|i| make(i, "雨夜，长安城头")).collect::<Vec<_>>() });
        assert!(validate_shot_structure(&eight, source, 8).is_empty());
        let seven =
            json!({ "shots": (1..=7).map(|i| make(i, "雨夜，长安城头")).collect::<Vec<_>>() });
        assert!(
            validate_shot_structure(&seven, source, 8)
                .iter()
                .any(|p| p.contains("应为 8"))
        );
        assert!(
            validate_continuity(
                &json!({ "issues": [{"shotIndex": 8, "evidence": "夜景", "suggestion": "保持"}] }),
                8
            )
            .is_ok()
        );
        assert!(
            validate_continuity(
                &json!({ "issues": [{"shotIndex": 9, "evidence": "夜景", "suggestion": "保持"}] }),
                8
            )
            .is_err()
        );
    }

    #[test]
    fn old_task_without_shot_count_defaults_to_six() {
        let value = json!({
            "taskId": "task-old",
            "kind": "script_to_six_shots",
            "projectId": "p1",
            "workKey": "video-project:v1",
            "sourceTitle": "旧工程",
            "sourceScript": "旧脚本内容",
            "sourceHash": "h-old",
            "status": "awaiting_confirmation",
            "steps": [],
            "resultWorkId": "vidp-old",
            "resultTitle": "旧工程 · 六镜修订版",
            "createdAt": 1,
            "updatedAt": 1
        });
        let task: DialogueTask = serde_json::from_value(value).expect("旧任务应能反序列化");
        assert_eq!(task.shot_count, 6);
    }

    #[test]
    fn novel_review_intent_and_chapter_number_parsing() {
        assert!(looks_like_novel_review(
            "检查这一章的人物行为和时间线有没有违背已确认的设定。有冲突就修，先把修改前后给我看。"
        ));
        assert!(looks_like_novel_review("核对一下第 3 章的人物设定一致性"));
        assert!(!looks_like_novel_review("这一章讲了什么？"));
        assert!(!looks_like_novel_review("怎么写小说？"));
        assert_eq!(parse_chapter_number("检查第3章的时间线"), Some(3));
        assert_eq!(parse_chapter_number("看看第三章的人物"), Some(3));
        assert_eq!(parse_chapter_number("第十二章"), Some(12));
        assert_eq!(parse_chapter_number("第 1 章 雨夜"), Some(1));
        assert_eq!(parse_chapter_number("第 12 章"), Some(12));
        assert_eq!(parse_chapter_number("这场戏"), None);
    }

    #[test]
    fn canon_only_uses_confirmed_entries_and_hashes_them() {
        let mut book = NovelBook::default();
        book.id = "book-1".to_owned();
        book.title = "书".to_owned();
        let mut confirmed = NovelCharacterState::default();
        confirmed.id = "c1".to_owned();
        confirmed.name = "沈砚".to_owned();
        confirmed.knowledge_boundary = "不知道黑影身份".to_owned();
        confirmed.canon_status = "confirmed".to_owned();
        let mut pending = NovelCharacterState::default();
        pending.id = "c2".to_owned();
        pending.name = "未确认角色".to_owned();
        pending.canon_status = "pending".to_owned();
        let mut deprecated = NovelCharacterState::default();
        deprecated.id = "c3".to_owned();
        deprecated.name = "已废弃角色".to_owned();
        deprecated.canon_status = "deprecated".to_owned();
        book.character_states = vec![confirmed, pending, deprecated];
        let (text, entries) = build_novel_canon(&book);
        assert!(text.contains("c1"));
        assert!(!text.contains("c2"));
        assert!(!text.contains("c3"));
        assert_eq!(entries.len(), 1);
        let first = canon_version(&book);
        book.character_states[0].knowledge_boundary = "已经知道黑影身份".to_owned();
        assert_ne!(first, canon_version(&book));
    }

    #[test]
    fn novel_conflicts_require_grounded_excerpt_and_confirmed_canon_id() {
        let chapter = "沈砚早已知道黑影就是师兄，但他仍装作不认识。";
        let canon = vec![json!({"id": "c1", "kind": "character"})];
        let good = json!({"conflicts": [{
            "category": "character_knowledge",
            "excerpt": "沈砚早已知道黑影就是师兄",
            "canonIds": ["c1"],
            "reason": "正史里他不知道黑影身份",
            "suggestion": "删掉已知信息",
            "status": "confirmed"
        }]});
        assert_eq!(
            validate_novel_conflicts(&good, chapter, &canon)
                .unwrap()
                .0
                .len(),
            1
        );
        let bogus_id = json!({"conflicts": [{
            "category": "character_knowledge",
            "excerpt": "沈砚早已知道黑影就是师兄",
            "canonIds": ["c9"],
            "reason": "x",
            "status": "confirmed"
        }]});
        assert!(validate_novel_conflicts(&bogus_id, chapter, &canon).is_err());
        let not_in_text = json!({"conflicts": [{
            "category": "timeline",
            "excerpt": "这句话不在正文里",
            "canonIds": ["c1"],
            "reason": "x",
            "status": "confirmed"
        }]});
        assert!(validate_novel_conflicts(&not_in_text, chapter, &canon).is_err());
    }

    #[test]
    fn novel_revision_replaces_unique_excerpt_only() {
        let chapter = "第一段。沈砚拔剑追出三步。第三段。";
        let value = json!({"changes": [{
            "before": "沈砚拔剑追出三步",
            "after": "沈砚按剑未动，只抬眼看了一下",
            "reason": "人物行为不符合当前状态"
        }]});
        let (_, after) = validate_novel_revisions(&value, chapter).unwrap();
        assert!(after.contains("按剑未动"));
        assert!(!after.contains("拔剑追出"));
        let single = json!({"changes": [{
            "before": "第一段。",
            "after": "改。",
            "reason": "x"
        }]});
        assert!(validate_novel_revisions(&single, chapter).is_ok());
        let duplicate = json!({"changes": [{
            "before": "。",
            "after": "，",
            "reason": "x"
        }]});
        assert!(validate_novel_revisions(&duplicate, chapter).is_err());
    }

    #[test]
    fn character_create_intent_and_name_extraction() {
        assert!(looks_like_character_create(
            "新建一个角色卡，叫「沈砚」，设定是冷面剑客。"
        ));
        assert!(looks_like_character_create("帮我创建角色"));
        assert!(!looks_like_character_create("怎么创建角色？"));
        assert!(!looks_like_character_create("查一下角色设定"));
        assert_eq!(
            extract_character_name("新建一个角色卡，叫「沈砚」，设定是冷面剑客。"),
            Some("沈砚".to_owned())
        );
        assert_eq!(
            extract_character_name("创建一个角色名叫顾沉舟"),
            Some("顾沉舟".to_owned())
        );
        assert_eq!(
            extract_character_name("新建一个角色卡：沈墨，剑客，沉默寡言"),
            Some("沈墨".to_owned())
        );
        assert_eq!(extract_character_name("角色设定是什么"), None);
    }

    #[test]
    fn memory_intent_content_and_id_extraction() {
        assert_eq!(memory_action("查看项目记忆"), Some("list"));
        assert_eq!(memory_action("忘记记忆 mem-abc123"), Some("forget"));
        assert_eq!(memory_action("记住：主角左眼是琥珀金"), Some("confirm"));
        assert_eq!(memory_action("我记不记得这件事"), None);
        assert_eq!(memory_content("记住：主角左眼是琥珀金"), "主角左眼是琥珀金");
        assert_eq!(memory_content("帮我记住，主角怕水"), "主角怕水");
        assert_eq!(
            extract_memory_id("忘记记忆 mem-abc123，谢谢"),
            Some("mem-abc123".to_owned())
        );
        assert_eq!(extract_memory_id("没有 id"), None);
    }

    #[test]
    fn novel_to_comic_intent_and_chapter_pick() {
        assert!(looks_like_novel_to_comic("把第 2 章改编成漫画"));
        assert!(looks_like_novel_to_comic("把这一章做成漫画分格"));
        assert!(!looks_like_novel_to_comic("漫画怎么写？"));
        let mut book = NovelBook::default();
        let mut c1 = NovelChapter::default();
        c1.id = "c1".to_owned();
        c1.title = "第一章 雨夜".to_owned();
        let mut c2 = NovelChapter::default();
        c2.id = "c2".to_owned();
        c2.title = "第二章 天亮".to_owned();
        book.chapters = vec![c1, c2];
        assert_eq!(
            pick_novel_chapter(&book, "把第2章改编成漫画").map(|c| c.id.as_str()),
            Some("c2")
        );
        assert!(pick_novel_chapter(&book, "把这一章改编成漫画").is_none());
    }

    #[test]
    fn music_wav_matches_web_audio_formula() {
        let dir = std::env::temp_dir().join(format!("yc-wav-test-{}", new_id("t")));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("a.wav");
        write_music_wav(&path, &[60, 64], 100).unwrap();
        let bytes = std::fs::read(&path).unwrap();
        assert_eq!(&bytes[0..4], b"RIFF");
        assert_eq!(&bytes[8..12], b"WAVE");
        let sample_rate = u32::from_le_bytes(bytes[24..28].try_into().unwrap());
        assert_eq!(sample_rate, 22_050);
        let beat = (30.0f64 / 100.0).max(0.18);
        let expected_frames = (22_050.0 * beat).floor() as usize * 2;
        assert_eq!(bytes.len(), 44 + expected_frames * 2);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn video_version_changes_on_same_second_edits() {
        let mut rec = VideoProjectRecord {
            id: "vidp-test".to_owned(),
            title: "同名视频工程".to_owned(),
            idea_input: String::new(),
            script_text: "第一版脚本".to_owned(),
            ratio: String::new(),
            motion: String::new(),
            transition: String::new(),
            fit: String::new(),
            clip_duration: 0.0,
            fps: 0,
            transition_duration: 0.0,
            clips: Vec::new(),
            shots: Vec::new(),
            character_ids: Vec::new(),
            rendered_video_path: None,
            source_project_id: None,
            source_work_key: None,
            source_hash: None,
            updated_at: 1_700_000_000,
            ..Default::default()
        };
        let first = video_project_version(&rec);
        rec.script_text = "第二版脚本".to_owned();
        // updated_at 完全不变，版本仍必须变化
        assert_ne!(first, video_project_version(&rec));
        assert!(first.starts_with("h-"));
    }

    #[test]
    fn clear_general_qa_skips_the_planner_but_project_and_write_requests_do_not() {
        // 明确的通用问答：不先付规划往返（真实模型上一次规划要 5–16s）
        assert!(should_skip_intent_planning(
            "用三句话说明什么是景别。",
            false
        ));
        assert!(!should_skip_intent_planning("帮我看看", false));
        // 未绑定项目却要查资料：仍走规划，才能落到选项目入口
        assert!(!should_skip_intent_planning("查一下这个项目的资料", false));
        // 已绑定项目的查询：需要规划来选检索工具
        assert!(!should_skip_intent_planning(
            "这个项目里有哪些视频作品？",
            true
        ));
        // 明确写入：必须保留审批链路
        assert!(!should_skip_intent_planning(
            "为当前视频项目创建一份分镜草稿",
            true
        ));
        // 含糊的创作请求：留给规划判断
        assert!(!should_skip_intent_planning("帮我整理一下这几场戏", true));
    }

    #[test]
    fn explicit_draft_request_is_an_execute_task_not_a_plan() {
        // 真实模型规划失败时的本地兜底：明确要创建草稿 = 写任务（要审批），不能只给计划。
        assert_eq!(
            classify_intent(
                "为当前视频项目创建一份分镜草稿，写一个雨夜追逐的 3 镜头方案。",
                true
            ),
            "execute_task"
        );
        assert_eq!(
            classify_intent("为当前视频项目创建一份分镜草稿", false),
            "clarify_needed"
        );
        // 只讨论、不写入的需求仍然可以是规划/问答
        assert_ne!(
            classify_intent("用三句话解释分镜和剧本的区别", true),
            "execute_task"
        );
    }

    #[test]
    fn planner_json_accepts_a_wrapped_envelope() {
        let wrapped = r#"{"plan":{"intent":"execute_task","planSummary":"创建分镜草稿","selectedTool":"create_video_project_draft","toolArgs":{}}}"#;
        let parsed = parse_llm_plan_json(wrapped).expect("包裹一层的规划 JSON 也应能解析");
        assert_eq!(parsed.intent, "execute_task");
        assert_eq!(
            parsed.selected_tool.as_deref(),
            Some("create_video_project_draft")
        );
    }

    #[test]
    fn received_request_is_deduped_before_run_record_exists() {
        // 「服务端已接收、回执丢失」：runs 里还没有记录的那段时间，重试也必须只留一条用户消息。
        let root = temp_root("idem");
        seed_projects(&root);
        let created = dialogue_create(&root, Some("验收幂等"), Some("fake-chat")).unwrap();
        let tid = created["createdId"].as_str().unwrap().to_owned();

        let first = dialogue_agent_send_stream_start(
            &root,
            &tid,
            "同一段原文",
            Some("fake-chat"),
            None,
            None,
            false,
            None,
            None,
            Some("same-key"),
            true,
            None,
        )
        .unwrap();
        assert!(first.get("idempotentHit").is_none(), "第一次必须是新请求");

        let second = dialogue_agent_send_stream_start(
            &root,
            &tid,
            "同一段原文",
            Some("fake-chat"),
            None,
            None,
            false,
            None,
            None,
            Some("same-key"),
            true,
            None,
        )
        .unwrap();
        assert_eq!(
            second["idempotentHit"], true,
            "同一请求 ID 的重试必须命中幂等"
        );

        let listed = serde_json::to_value(dialogue_list(&root)).unwrap();
        let threads = listed["threads"].as_array().unwrap();
        let thread = threads.iter().find(|x| x["id"] == tid.as_str()).unwrap();
        let users = thread["messages"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|m| m["role"] == "user" && m["content"] == "同一段原文")
            .count();
        assert_eq!(users, 1, "重试不能追加第二条用户消息");
    }

    #[test]
    fn phase1_project_isolation_and_no_cross_project_leakage() {
        let root = temp_root("iso");
        seed_projects(&root);

        // 为项目 A 绑定漫画，为项目 B 绑定小说
        let comic_val = comic_list(&root);
        let comic_id = comic_val["projects"][0]["id"].as_str().unwrap().to_owned();
        let comic_wk = format!("comic:{comic_id}");
        design_db::set_work_link(&root, &comic_wk, Some("proj-a"), "comic").unwrap();

        let novel_val = novel_list(&root);
        let novel_id = novel_val["books"][0]["id"].as_str().unwrap().to_owned();
        let novel_wk = format!("novel:{novel_id}");
        design_db::set_work_link(&root, &novel_wk, Some("proj-b"), "novel").unwrap();

        let dlg = dialogue_create(&root, Some("隔离测试"), None).unwrap();
        let tid = dlg["createdId"].as_str().unwrap().to_owned();

        // 绑定项目 A 并查询漫画未完成格数
        dialogue_bind_context(&root, &tid, Some("proj-a"), Some(&comic_wk)).unwrap();
        let res_a = dialogue_agent_send(
            &root,
            &tid,
            "帮我看看这本漫画现有几格未完成",
            None,
            None,
            None,
            false,
            None,
            None,
            None,
            true,
        )
        .unwrap();
        let content_a = res_a["reply"]["content"].as_str().unwrap();
        assert!(
            content_a.contains("未完成"),
            "应返回漫画未完成格数: {content_a}"
        );
        assert!(!res_a["reply"]["citations"].as_array().unwrap().is_empty());

        // 切换到项目 B：尝试读取项目 A 的漫画必须被拒绝
        dialogue_bind_context(&root, &tid, Some("proj-b"), None).unwrap();
        let denied = execute_readonly_tool(
            &root,
            "inspect_work_summary",
            &json!({ "projectId": "proj-b", "workKey": comic_wk }),
            Some("proj-b"),
        );
        assert!(denied.is_err(), "跨项目读取必须被拒绝");

        // 项目 B 下无匹配资料时不伪造引用
        let res_b = dialogue_agent_send(
            &root,
            &tid,
            "查询不存在的量子物理资料",
            None,
            None,
            None,
            false,
            None,
            None,
            None,
            true,
        )
        .unwrap();
        let b_citations_empty = res_b["reply"]
            .get("citations")
            .and_then(|v| v.as_array())
            .map(|a| a.is_empty())
            .unwrap_or(true);
        assert!(b_citations_empty, "无匹配资料时不得伪造引用");

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn phase3_approval_reject_has_zero_side_effects_and_approve_verifies_reopenable() {
        let root = temp_root("apr");
        seed_projects(&root);

        let novel_val = novel_list(&root);
        let novel_id = novel_val["books"][0]["id"].as_str().unwrap().to_owned();
        let novel_wk = format!("novel:{novel_id}");
        design_db::set_work_link(&root, &novel_wk, Some("proj-b"), "novel").unwrap();
        let initial_chapters = novel_val["books"][0]["chapters"].as_array().unwrap().len();

        let dlg = dialogue_create(&root, Some("审批测试"), None).unwrap();
        let tid = dlg["createdId"].as_str().unwrap().to_owned();
        dialogue_bind_context(&root, &tid, Some("proj-b"), Some(&novel_wk)).unwrap();

        // 1. 请求写操作 -> 生成 pending_approval，但章节数不变
        let res1 = dialogue_agent_send(
            &root,
            &tid,
            "帮我新建章节草稿：雨夜初遇",
            None,
            None,
            None,
            false,
            None,
            None,
            Some("idem-1"),
            true,
        )
        .unwrap();
        let ticket_id = res1["reply"]["pendingApproval"]["ticketId"]
            .as_str()
            .unwrap()
            .to_owned();
        assert_eq!(res1["reply"]["deliveryStatus"], "awaiting_approval");
        assert_eq!(
            novel_list(&root)["books"][0]["chapters"]
                .as_array()
                .unwrap()
                .len(),
            initial_chapters
        );

        // 2. 拒绝审批 -> 零副作用
        dialogue_resolve_approval(&root, &ticket_id, false).unwrap();
        assert_eq!(
            novel_list(&root)["books"][0]["chapters"]
                .as_array()
                .unwrap()
                .len(),
            initial_chapters
        );

        // 3. 重新发起并批准 -> 写入成功且核验可重新打开，且审批单不可二次消费
        let res2 = dialogue_agent_send(
            &root,
            &tid,
            "帮我新建章节草稿：黎明破晓",
            None,
            None,
            None,
            false,
            None,
            None,
            Some("idem-2"),
            true,
        )
        .unwrap();
        let ticket_id2 = res2["reply"]["pendingApproval"]["ticketId"]
            .as_str()
            .unwrap()
            .to_owned();
        let approved = dialogue_resolve_approval(&root, &ticket_id2, true).unwrap();
        assert_eq!(approved["artifact"]["reopenable"], true);
        assert_eq!(
            novel_list(&root)["books"][0]["chapters"]
                .as_array()
                .unwrap()
                .len(),
            initial_chapters + 1
        );

        // 二次消费同一审批单必须失败
        assert!(dialogue_resolve_approval(&root, &ticket_id2, true).is_err());

        // 幂等重放 idem-2 不重复创建 run
        let replay = dialogue_agent_send(
            &root,
            &tid,
            "帮我新建章节草稿：黎明破晓",
            None,
            None,
            None,
            false,
            None,
            None,
            Some("idem-2"),
            true,
        )
        .unwrap();
        assert_eq!(replay["idempotentHit"], true);

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn phase4_and_5_cancel_reconcile_memory_and_old_thread_compat() {
        let root = temp_root("mem");
        seed_projects(&root);

        // 写入旧版 dialogues.json（不含 projectId / citations / deliveryStatus）验证兼容读取
        let old_json = json!({
            "threads": [{
                "id": "dlg-legacy",
                "title": "旧线程",
                "model": "auto/glm-5.3-flash",
                "updatedAt": 123,
                "messages": [{
                    "id": "msg-legacy",
                    "role": "user",
                    "content": "旧消息",
                    "createdAt": 123
                }]
            }]
        });
        std::fs::create_dir_all(saios_dir(&root)).unwrap();
        std::fs::write(
            saios_dir(&root).join("dialogues.json"),
            serde_json::to_string(&old_json).unwrap(),
        )
        .unwrap();
        let listed = dialogue_list(&root);
        assert_eq!(listed.threads[0].id, "dlg-legacy");

        // 记忆作用域隔离与遗忘
        dialogue_memory_confirm(&root, "proj-a", "project_fact", "canon", "主角瞳色为琥珀金")
            .unwrap();
        let mem_a = dialogue_memory_list(&root, Some("proj-a")).unwrap();
        let mem_b = dialogue_memory_list(&root, Some("proj-b")).unwrap();
        assert_eq!(mem_a["memories"].as_array().unwrap().len(), 1);
        assert_eq!(mem_b["memories"].as_array().unwrap().len(), 0);

        let mid = mem_a["memories"][0]["id"].as_str().unwrap();
        dialogue_memory_forget(&root, mid).unwrap();
        assert_eq!(
            dialogue_memory_list(&root, Some("proj-a")).unwrap()["memories"]
                .as_array()
                .unwrap()
                .len(),
            0
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn security_validation_version_conflict_and_adopt_sync() {
        let root = temp_root("sec");
        seed_projects(&root);

        let novel_val = novel_list(&root);
        let novel_id = novel_val["books"][0]["id"].as_str().unwrap().to_owned();
        let novel_wk = format!("novel:{novel_id}");
        design_db::set_work_link(&root, &novel_wk, Some("proj-b"), "novel").unwrap();

        let comic_val = comic_list(&root);
        let comic_id = comic_val["projects"][0]["id"].as_str().unwrap().to_owned();
        let comic_wk = format!("comic:{comic_id}");
        design_db::set_work_link(&root, &comic_wk, Some("proj-a"), "comic").unwrap();

        // 1. Schema 校验：拒绝未知参数、类型错误和过短 workKey
        let spec = find_tool_spec("verify_work_reopenable").unwrap();
        assert!(
            validate_tool_args(&spec, &json!({ "projectId": "proj-b", "workKey": "ab" })).is_err()
        );
        assert!(
            validate_tool_args(
                &spec,
                &json!({ "projectId": "proj-b", "workKey": comic_wk, "evil": 1 })
            )
            .is_err()
        );
        assert!(
            validate_tool_args(&spec, &json!({ "projectId": 123, "workKey": comic_wk })).is_err()
        );

        // 2. 禁止跨项目传入 workKeyOverride
        let dlg = dialogue_create(&root, Some("安全回归"), None).unwrap();
        let tid = dlg["createdId"].as_str().unwrap().to_owned();
        let cross_err = dialogue_agent_send(
            &root,
            &tid,
            "帮我看看作品",
            None,
            None,
            None,
            false,
            Some("proj-b"),
            Some(&comic_wk),
            None,
            true,
        );
        assert!(cross_err.is_err(), "跨项目 override 必须被拒绝");

        // 3. 删除指令不生成写操作审批单，零副作用
        dialogue_bind_context(&root, &tid, Some("proj-b"), Some(&novel_wk)).unwrap();
        let del_res = dialogue_agent_send(
            &root,
            &tid,
            "删除第一章",
            None,
            None,
            None,
            false,
            None,
            None,
            None,
            true,
        )
        .unwrap();
        assert_eq!(del_res["reply"]["deliveryStatus"], "reply_only");
        assert!(
            del_res["reply"].get("pendingApproval").is_none()
                || del_res["reply"]["pendingApproval"].is_null()
        );

        // 4. 版本冲突时保留原内容且标记失败
        let initial_chapters = novel_list(&root)["books"][0]["chapters"]
            .as_array()
            .unwrap()
            .len();
        let res_apr = dialogue_agent_send(
            &root,
            &tid,
            "帮我新建章节草稿：冲突测试",
            None,
            None,
            None,
            false,
            None,
            None,
            Some("idem-conflict"),
            true,
        )
        .unwrap();
        let ticket_id = res_apr["reply"]["pendingApproval"]["ticketId"]
            .as_str()
            .unwrap()
            .to_owned();

        // 模拟并发修改小说，使 version_token 变化
        let mut book: NovelBook =
            serde_json::from_value(novel_list(&root)["books"][0].clone()).unwrap();
        book.summary = "并发修改后的简介".to_owned();
        novel_save(&root, book).unwrap();

        let conflict_res = dialogue_resolve_approval(&root, &ticket_id, true);
        assert!(conflict_res.is_err(), "版本冲突必须拦截写入");
        assert_eq!(
            novel_list(&root)["books"][0]["chapters"]
                .as_array()
                .unwrap()
                .len(),
            initial_chapters
        );

        // 5. 采纳结果同步更新 dialogue_runs.json
        let res_ok = dialogue_agent_send(
            &root,
            &tid,
            "帮我新建章节草稿：正常采纳",
            None,
            None,
            None,
            false,
            None,
            None,
            Some("idem-adopt"),
            true,
        )
        .unwrap();
        let ticket_ok = res_ok["reply"]["pendingApproval"]["ticketId"]
            .as_str()
            .unwrap()
            .to_owned();
        let msg_id = res_ok["reply"]["id"].as_str().unwrap().to_owned();
        let run_id = res_ok["run"]["runId"].as_str().unwrap().to_owned();
        dialogue_resolve_approval(&root, &ticket_ok, true).unwrap();
        dialogue_adopt_artifact(&root, &tid, &msg_id, true).unwrap();

        let runs_val = dialogue_runs_list(&root, Some(&tid));
        let synced = runs_val["runs"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["runId"] == run_id)
            .unwrap();
        assert_eq!(synced["status"], "adopted");

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn llm_plan_parser_and_multidomain_write_tools() {
        let valid = parse_llm_plan_json(
            "```json\n{\"intent\":\"project_query\",\"clarifyQuestion\":null,\"planSummary\":\"检索项目\",\"selectedTool\":\"search_project_materials\",\"toolArgs\":{\"query\":\"主角\"}}\n```",
        )
        .unwrap();
        assert_eq!(valid.intent, "project_query");
        assert_eq!(
            valid.selected_tool.as_deref(),
            Some("search_project_materials")
        );

        assert!(parse_llm_plan_json("{\"intent\":\"hack_shell\"}").is_err());
        assert!(
            parse_llm_plan_json("{\"intent\":\"execute_task\",\"selectedTool\":\"rm_rf\"}")
                .is_err()
        );

        let root = temp_root("multi");
        seed_projects(&root);
        let pid = "proj-a".to_owned();

        video_project_save(
            &root,
            serde_json::from_value::<VideoProjectRecord>(json!({
                "id": "vid-1",
                "title": "预告片",
                "scriptText": "原始旁白",
                "updatedAt": now_secs(),
            }))
            .unwrap(),
        )
        .unwrap();
        design_db::set_work_link(&root, "video-project:vid-1", Some(&pid), "video-project")
            .unwrap();

        music_save(
            &root,
            MusicTrack {
                id: "mus-1".to_owned(),
                title: "主题曲".to_owned(),
                style: "orchestral".to_owned(),
                mood: "epic".to_owned(),
                bpm: 120,
                duration_sec: 60,
                tags: vec![],
                lyrics: "".to_owned(),
                arrangement: "弦乐前奏".to_owned(),
                notes: vec![60, 64, 67],
                created_at: now_secs(),
                audio_path: None,
                sections: Vec::new(),
            },
        )
        .unwrap();
        design_db::set_work_link(&root, "music:mus-1", Some(&pid), "music").unwrap();

        design_db::save_document(&root, "img-1", &pid, "海报工程", 1, "{}", &[]).unwrap();
        design_db::set_work_link(&root, "image-studio:img-1", Some(&pid), "image-studio").unwrap();

        let th = dialogue_create(&root, Some("多媒介线程"), None).unwrap();
        let tid = th["createdId"].as_str().unwrap().to_owned();

        // 1. 视频分镜草稿写入 + 重开核验
        dialogue_bind_context(&root, &tid, Some(&pid), Some("video-project:vid-1")).unwrap();
        let vres = dialogue_agent_send(
            &root,
            &tid,
            "执行追加第二幕雨夜追逐分镜",
            None,
            None,
            None,
            false,
            None,
            None,
            None,
            true,
        )
        .unwrap();
        let vticket = vres["reply"]["pendingApproval"]["ticketId"]
            .as_str()
            .unwrap()
            .to_owned();
        let vexec = dialogue_resolve_approval(&root, &vticket, true).unwrap();
        assert_eq!(vexec["run"]["status"], "artifact_verified");

        // 2. 音乐编排草稿写入 + 重开核验
        dialogue_bind_context(&root, &tid, Some(&pid), Some("music:mus-1")).unwrap();
        let mres = dialogue_agent_send(
            &root,
            &tid,
            "执行补充副歌鼓点编排",
            None,
            None,
            None,
            false,
            None,
            None,
            None,
            true,
        )
        .unwrap();
        let mticket = mres["reply"]["pendingApproval"]["ticketId"]
            .as_str()
            .unwrap()
            .to_owned();
        let mexec = dialogue_resolve_approval(&root, &mticket, true).unwrap();
        assert_eq!(mexec["run"]["status"], "artifact_verified");

        // 3. 异步生图任务提交（参数追问、不支持参数拦截、真实 AppState + Worker 队列 + jobs-ledger.json + 结果文件核验）
        dialogue_bind_context(&root, &tid, Some(&pid), Some("image-studio:img-1")).unwrap();

        // 3a. 未指定比例与张数时先追问，不得悄悄默认 1:1 单张
        let clarify_img = dialogue_agent_send(
            &root,
            &tid,
            "执行生图：赛博雨夜古城门海报",
            None,
            None,
            None,
            false,
            None,
            None,
            None,
            true,
        )
        .unwrap();
        assert_eq!(clarify_img["reply"]["deliveryStatus"], "reply_only");
        assert!(
            clarify_img["reply"].get("pendingApproval").is_none()
                || clarify_img["reply"]["pendingApproval"].is_null()
        );

        // 3b. 不支持参数（如 seed=）明确说明限制，不得悄悄丢弃
        let unsup_img = dialogue_agent_send(
            &root,
            &tid,
            "执行生图 16:9 1张 seed=42 赛博雨夜",
            None,
            None,
            None,
            false,
            None,
            None,
            None,
            true,
        )
        .unwrap();
        assert_eq!(unsup_img["reply"]["deliveryStatus"], "reply_only");
        assert!(
            unsup_img["reply"]["content"]
                .as_str()
                .unwrap()
                .contains("暂不支持")
        );

        // 3c. 明确比例与张数：审批前不入队，审批后真实入队 AppState Worker 并写入 jobs-ledger.json
        let (app_state, submit_rx, events_tx) = crate::AppState::new_for_test(root.clone(), 8);
        let ires = dialogue_agent_send(
            &root,
            &tid,
            "执行生图 16:9 2张 赛博雨夜古城门海报",
            None,
            None,
            None,
            false,
            None,
            None,
            None,
            true,
        )
        .unwrap();
        let iticket = ires["reply"]["pendingApproval"]["ticketId"]
            .as_str()
            .unwrap()
            .to_owned();
        assert!(submit_rx.try_recv().is_err(), "审批前不得向 Worker 入队");

        let iexec =
            dialogue_resolve_approval_with_app(Some(&app_state), &root, &iticket, true).unwrap();
        assert_eq!(iexec["run"]["status"], "task_created");
        let ext_job_id = iexec["run"]["externalJobId"].as_str().unwrap().to_owned();

        let msg1 = submit_rx
            .try_recv()
            .expect("Worker 队列应收到第 1 张生图任务");
        let msg2 = submit_rx
            .try_recv()
            .expect("Worker 队列应收到第 2 张生图任务");
        assert_eq!(msg1.id, ext_job_id);
        assert_eq!(msg1.request.aspect_ratio, crate::AspectRatio::Wide);
        assert_ne!(msg1.id, msg2.id);
        assert!(
            root.join("jobs-ledger.json").is_file(),
            "必须写入主账本 jobs-ledger.json"
        );
        assert!(!root.join("jobs.json").exists(), "禁止另建独立的 jobs.json");
        let queried = crate::query_jobs_of(&app_state, vec![ext_job_id.clone()]).unwrap();
        assert!(
            queried[0].found,
            "应用主任务查询接口必须能查到对话提交的任务"
        );

        // 3d. Worker 报告完成但文件不存在时，对账必须判失败，不得伪装交付
        events_tx
            .send(crate::WorkerEvent::Done(crate::JobDone {
                id: ext_job_id.clone(),
                path: Some(root.join("missing_output.png")),
                error: None,
                cancelled: false,
            }))
            .unwrap();
        let rec_missing =
            dialogue_reconcile_runs_with_app(Some(&app_state), &root, Some(&tid)).unwrap();
        let missing_run = rec_missing["runs"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["externalJobId"] == ext_job_id)
            .unwrap();
        assert_eq!(missing_run["status"], "failed");

        // 3e. 造出真实结果文件并再次对账（先复位为 task_created 模拟真实完成）
        let real_img = root.join("assets").join("cyber_gate.png");
        std::fs::write(&real_img, b"fake-png-bytes").unwrap();
        {
            let rpath = runs_path(&root);
            let mut rstore: DialogueRunStore = read_json_or(&rpath);
            if let Some(r) = rstore
                .runs
                .iter_mut()
                .find(|r| r.external_job_id.as_deref() == Some(&ext_job_id))
            {
                r.status = "task_created".to_owned();
            }
            write_json_atomic(&rpath, &rstore).unwrap();
        }
        // 更新 AppState 中对应 job 的真实 result_path
        events_tx
            .send(crate::WorkerEvent::Done(crate::JobDone {
                id: ext_job_id.clone(),
                path: Some(real_img.clone()),
                error: None,
                cancelled: false,
            }))
            .unwrap();
        let rec_ok = dialogue_reconcile_runs_with_app(Some(&app_state), &root, Some(&tid)).unwrap();
        let reconciled = rec_ok["runs"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["externalJobId"] == ext_job_id)
            .unwrap();
        assert_eq!(reconciled["status"], "artifact_saved");
        assert_eq!(reconciled["artifacts"][0]["saved"], true);
        assert_eq!(reconciled["artifacts"][0]["reopenable"], true);
        assert_eq!(
            reconciled["artifacts"][0]["filePath"].as_str(),
            Some(real_img.to_string_lossy().as_ref())
        );

        // 4. 分媒介 creative_plan + Harness 运行目录对账 + 安全恢复（重新签发审批票据并可执行）
        dialogue_bind_context(&root, &tid, Some(&pid), Some("video-project:vid-1")).unwrap();
        let vplan_res = dialogue_agent_send(
            &root,
            &tid,
            "请帮我规划一下视频分镜步骤",
            None,
            None,
            None,
            false,
            None,
            None,
            None,
            true,
        )
        .unwrap();
        assert_eq!(
            vplan_res["run"]["plan"]["steps"][1]["toolName"],
            "create_video_project_draft"
        );

        let hdir = root.join("harness_run_demo");
        std::fs::create_dir_all(&hdir).unwrap();
        write_json_atomic(&hdir.join("status.json"), &json!({ "status": "completed" })).unwrap();

        let cancel_res = dialogue_cancel_run(&root, iexec["run"]["runId"].as_str().unwrap());
        assert!(cancel_res.is_ok());
        // 外部任务未对账前禁止 resume 重复提交
        assert!(dialogue_resume_run(&root, iexec["run"]["runId"].as_str().unwrap()).is_err());

        // 对被拒绝的写操作 run 执行恢复：应重新签发有效审批票据并可执行成功
        let denied_send = dialogue_agent_send(
            &root,
            &tid,
            "执行追加恢复测试分镜",
            None,
            None,
            None,
            false,
            None,
            None,
            None,
            true,
        )
        .unwrap();
        let old_ticket = denied_send["reply"]["pendingApproval"]["ticketId"]
            .as_str()
            .unwrap()
            .to_owned();
        let denied_run_id = denied_send["run"]["runId"].as_str().unwrap().to_owned();
        dialogue_resolve_approval(&root, &old_ticket, false).unwrap();

        let resumed = dialogue_resume_run(&root, &denied_run_id).unwrap();
        assert_eq!(resumed["run"]["status"], "awaiting_approval");
        let fresh_ticket = resumed["run"]["approvalTicketId"]
            .as_str()
            .unwrap()
            .to_owned();
        assert_ne!(fresh_ticket, old_ticket, "恢复必须重新签发新的有效审批票据");
        let exec_resumed = dialogue_resolve_approval(&root, &fresh_ticket, true).unwrap();
        assert_eq!(exec_resumed["run"]["status"], "artifact_verified");

        // 已核验完成的 run 不允许再次通过 resume 误恢复，也不允许再次取消
        assert!(dialogue_resume_run(&root, &denied_run_id).is_err());
        assert!(dialogue_cancel_run(&root, &denied_run_id).is_err());

        // 5. 队列已满时提交失败可诊断，且运行中任务取消返回 cancel_requested（不伪报 cancelled）
        dialogue_bind_context(&root, &tid, Some(&pid), Some("image-studio:img-1")).unwrap();
        let (full_app, _full_rx, _full_tx) = crate::AppState::new_for_test(root.clone(), 0);
        let qres = dialogue_agent_send(
            &root,
            &tid,
            "执行生图 1:1 1张 队列满测试",
            None,
            None,
            None,
            false,
            None,
            None,
            None,
            true,
        )
        .unwrap();
        let qticket = qres["reply"]["pendingApproval"]["ticketId"]
            .as_str()
            .unwrap()
            .to_owned();
        let qrun_id = qres["run"]["runId"].as_str().unwrap().to_owned();
        let qerr = dialogue_resolve_approval_with_app(Some(&full_app), &root, &qticket, true);
        assert!(qerr.is_err(), "队列已满必须返回明确错误");

        // 队列满失败后可通过 resume 重新签发有效票据
        let qresumed = dialogue_resume_run(&root, &qrun_id).unwrap();
        assert_eq!(qresumed["run"]["status"], "awaiting_approval");

        // 正在运行的任务请求取消 -> 必须标记为 cancel_requested 而非 cancelled
        events_tx
            .send(crate::WorkerEvent::Started(ext_job_id.clone()))
            .unwrap();
        let _ = crate::poll_jobs_of(&app_state);
        {
            let rpath = runs_path(&root);
            let mut rstore: DialogueRunStore = read_json_or(&rpath);
            if let Some(r) = rstore
                .runs
                .iter_mut()
                .find(|r| r.external_job_id.as_deref() == Some(&ext_job_id))
            {
                r.status = "running".to_owned();
            }
            write_json_atomic(&rpath, &rstore).unwrap();
        }
        let running_cancel = dialogue_cancel_run_with_app(
            Some(&app_state),
            &root,
            iexec["run"]["runId"].as_str().unwrap(),
        )
        .unwrap();
        assert_eq!(running_cancel["run"]["status"], "cancel_requested");

        // 6. 增量流式入口 start -> poll -> stop 闭环验证（离线模式发出 started + completed 事件）
        let stream_start = dialogue_agent_send_stream_start(
            &root,
            &tid,
            "帮我看看这本小说的进度",
            None,
            None,
            None,
            false,
            None,
            None,
            Some("idem-stream-1"),
            true,
            None,
        )
        .unwrap();
        let strm_id = stream_start["streamId"].as_str().unwrap().to_owned();
        let mut saw_done = false;
        let mut last_seq = 0u64;
        for _ in 0..40 {
            let poll = dialogue_agent_send_stream_poll(&strm_id, last_seq);
            if let Some(arr) = poll["events"].as_array() {
                for ev in arr {
                    if let Some(s) = ev["seq"].as_u64() {
                        last_seq = last_seq.max(s);
                    }
                }
            }
            if poll["done"].as_bool() == Some(true) {
                saw_done = true;
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(25));
        }
        assert!(saw_done, "流式会话应在后台线程完成并可轮询到终态事件");

        // 幂等重放同一个 idempotencyKey 不得开启第二个流
        let stream_replay = dialogue_agent_send_stream_start(
            &root,
            &tid,
            "帮我看看这本小说的进度",
            None,
            None,
            None,
            false,
            None,
            None,
            Some("idem-stream-1"),
            true,
            None,
        )
        .unwrap();
        assert_eq!(stream_replay["idempotentHit"], true);

        // 7. 统一项目索引 CRUD、同名不覆盖、幂等迁移、损坏报错与结构化 400 错误码
        let p1 = projects_create(&root, Some("同名项目")).unwrap();
        let p2 = projects_create(&root, Some("同名项目")).unwrap();
        assert_ne!(p1["project"]["projectId"], p2["project"]["projectId"]);

        let mig = projects_migrate_local(
            &root,
            vec![
                ProjectManifestDisk {
                    schema_version: 1,
                    project_id: p1["project"]["projectId"].as_str().unwrap().to_owned(),
                    name: "试图覆盖旧名".to_owned(),
                    created_at: 1,
                    updated_at: 1,
                },
                ProjectManifestDisk {
                    schema_version: 1,
                    project_id: "wsp-legacy-1".to_owned(),
                    name: "历史本地项目".to_owned(),
                    created_at: 10,
                    updated_at: 20,
                },
            ],
        )
        .unwrap();
        assert_eq!(mig["migrated"], 1);
        let plist = projects_list(&root).unwrap();
        let arr = plist["projects"].as_array().unwrap();
        assert_eq!(
            arr.iter()
                .find(|x| x["projectId"] == p1["project"]["projectId"])
                .unwrap()["name"],
            "同名项目"
        );
        assert!(arr.iter().any(|x| x["projectId"] == "wsp-legacy-1"));

        // 结构化错误码校验
        let err_empty = dialogue_agent_send_stream_start(
            &root, &tid, "  ", None, None, None, false, None, None, None, true, None,
        )
        .unwrap_err();
        assert!(err_empty.starts_with("INVALID_INPUT::"), "{err_empty}");
        let err_thread = dialogue_agent_send_stream_start(
            &root,
            "missing-tid",
            "你好",
            None,
            None,
            None,
            false,
            None,
            None,
            None,
            true,
            None,
        )
        .unwrap_err();
        assert!(err_thread.starts_with("THREAD_NOT_FOUND::"), "{err_thread}");
        let err_skill = dialogue_agent_send_stream_start(
            &root,
            &tid,
            "你好",
            None,
            None,
            Some("nonexistent-skill"),
            false,
            None,
            None,
            None,
            true,
            None,
        )
        .unwrap_err();
        assert!(err_skill.starts_with("SKILL_UNAVAILABLE::"), "{err_skill}");

        // 损坏的 projects.json 不得伪装成空列表
        std::fs::write(root.join("workspace").join("projects.json"), "{bad json").unwrap();
        let corrupt_err = dialogue_context_overview_checked(&root, None).unwrap_err();
        assert!(
            corrupt_err.starts_with("PROJECT_INDEX_CORRUPT::"),
            "{corrupt_err}"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn direct_comic_page_png_and_music_wav_exports_produce_real_files() {
        let root = std::env::temp_dir().join(format!(
            "yuncai-direct-exp-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&root).unwrap();

        let saved_comic = crate::saios_store::comic_save(
            &root,
            crate::saios_store::ComicProject {
                id: "comic-exp-1".to_owned(),
                title: "导出测试话".to_owned(),
                style: "日漫".to_owned(),
                bound_character_id: Some("char-1".to_owned()),
                updated_at: 0,
                source_work_key: None,
                source_version: None,
                panels: vec![
                    crate::saios_store::ComicPanel {
                        id: "p1".to_owned(),
                        index: 1,
                        shot: "中景".to_owned(),
                        description: "雨夜霓虹".to_owned(),
                        dialogue: "我们出发。".to_owned(),
                        prompt: "cyberpunk street".to_owned(),
                        image_path: None,
                    },
                    crate::saios_store::ComicPanel {
                        id: "p2".to_owned(),
                        index: 2,
                        shot: "特写".to_owned(),
                        description: "转角阴影".to_owned(),
                        dialogue: "小心！".to_owned(),
                        prompt: "shadow alley".to_owned(),
                        image_path: None,
                    },
                ],
            },
        )
        .unwrap();
        assert!(
            saved_comic["projects"]
            .as_array()
            .unwrap()
            .iter()
                .any(|p| p["id"] == "comic-exp-1" && p["boundCharacterId"] == "char-1")
        );

        let comic_export = export_comic_pages_direct(&root, "comic-exp-1", 4).unwrap();
        let pages = comic_export["pages"].as_array().unwrap();
        assert_eq!(pages.len(), 1);
        let png_bytes = std::fs::read(pages[0]["path"].as_str().unwrap()).unwrap();
        assert_eq!(
            &png_bytes[..4],
            &[0x89, b'P', b'N', b'G'],
            "导出的漫画页应为真实 PNG"
        );

        crate::saios_store::music_save(
            &root,
            crate::saios_store::MusicTrack {
                id: "trk-exp-1".to_owned(),
                title: "导出测试曲".to_owned(),
                style: "轻音乐".to_owned(),
                mood: "治愈".to_owned(),
                bpm: 120,
                duration_sec: 4,
                lyrics: "第一行歌词".to_owned(),
                arrangement: "钢琴 + 弦乐".to_owned(),
                notes: vec![60, 64, 67, 72, 69, 67, 64, 60],
                audio_path: None,
                sections: vec![],
                tags: vec!["测试".to_owned()],
                created_at: 0,
            },
        )
        .unwrap();

        let wav_export = export_music_wav_direct(&root, "trk-exp-1").unwrap();
        let audio_path = wav_export["audioPath"].as_str().unwrap();
        let wav_bytes = std::fs::read(audio_path).unwrap();
        assert_eq!(&wav_bytes[..4], b"RIFF", "导出的音乐应为真实 RIFF WAV");
        assert_eq!(&wav_bytes[8..12], b"WAVE");
        let saved_tracks = crate::saios_store::music_list(&root);
        let reloaded = saved_tracks["tracks"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["id"] == "trk-exp-1")
            .unwrap();
        assert_eq!(reloaded["audioPath"].as_str(), Some(audio_path));

        let _ = std::fs::remove_dir_all(&root);
    }
