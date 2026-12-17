//! 云章 Story-to-Video OS 领域内核 crate。
//!
//! 严格实现 `docs/story-video-os/` 下四份 P0 冻结规格：
//! - `STORY_SCHEMA.md`（7 层叙事结构 + StoryFilm DSL + 三层叙事知识图谱）
//! - `ASSET_SCHEMA.md`（Identity × Version × Story-Time State + ReferencePack + 能力矩阵）
//! - `JEV_PROTOCOL.md`（L1 硬规则 + L2 TypeSafe 问题包 + 靶向修复路由）
//! - `HOOK_EVENT_SPEC.md`（四态状态机 + Story Commit Barrier + SQLite Transactional Outbox + 5 个幂等 Hook）

pub mod compiler;
pub mod engine;
pub mod experience;
pub mod fixture;
pub mod jev;
pub mod models;
pub mod nkg;
pub mod providers;
pub mod schema;

#[cfg(test)]
mod tests {
    use std::io::{Read as _, Write as _};
    use std::net::TcpListener;
    use std::thread;

    use rusqlite::params;
    use serde_json::json;

    use crate::compiler::{assemble_reference_pack, compile_shot_prompts};
    use crate::engine::{
        NewTakeInput, activate_asset_version, commit_shot_take, dispatch_outbox, load_shot,
        reconcile_on_startup, record_take_generated, record_take_observed, record_take_reviewed,
    };
    use crate::fixture::seed_golden_12_shot_story;
    use crate::jev::{audit_shot_before_generation, review_observed_take};
    use crate::models::{
        JevStage, JevVerdict, MediaObservation, RepairAction, ShotLifecycleState, StoryFilmDsl,
        TakeLifecycleState,
    };
    use crate::providers::{
        PROTOCOL_SILICONFLOW_WAN, PROTOCOL_VOLCENGINE_SEEDANCE, PROTOCOL_VOLCENGINE_SEEDREAM,
        SiliconFlowWanConfig, VideoCancelOutcome, VideoGenerateRequest, VideoPollOutcome,
        VideoReferenceInput, VolcengineSeedanceConfig, download_video_verified, seedance_cancel,
        seedance_poll, seedance_submit, siliconflow_cancel_unsupported, siliconflow_poll,
        siliconflow_submit,
    };
    use crate::schema::StoryVideoDb;

    fn ok_video_obs(end_frame_cas: &str) -> MediaObservation {
        MediaObservation {
            magic_valid: true,
            media_kind: "video".to_owned(),
            mime: "video/mp4".to_owned(),
            width: 1280,
            height: 720,
            duration_sec: Some(5.0),
            fps: Some(24.0),
            has_audio: true,
            mean_frame_l1_delta: Some(0.085),
            first_frame_cas_sha256: Some("aaaa".to_owned()),
            middle_frame_cas_sha256: Some("bbbb".to_owned()),
            last_frame_cas_sha256: Some(end_frame_cas.to_owned()),
            visual_summary: Some("动作平滑完成".to_owned()),
        }
    }

    fn run_shot_to_reviewed(
        db: &mut StoryVideoDb,
        shot_id: &str,
        protocol: &str,
        end_frame_cas: &str,
    ) -> String {
        let shot = load_shot(db.conn(), shot_id).unwrap();
        let pack = assemble_reference_pack(
            db.conn(),
            &shot,
            "keyframe",
            "volcengine_ark",
            protocol,
            "doubao-seedream-4-5-251128",
            None,
            None,
        )
        .unwrap();
        let shot = load_shot(db.conn(), shot_id).unwrap();
        compile_shot_prompts(db.conn(), &shot, &pack).unwrap();

        let take = record_take_generated(
            db,
            NewTakeInput {
                shot_id: shot_id.to_owned(),
                stage: "video".to_owned(),
                provider_id: "volcengine_ark".to_owned(),
                protocol: PROTOCOL_VOLCENGINE_SEEDANCE.to_owned(),
                model_id: "doubao-seedance-1-0-pro-250528".to_owned(),
                provider_params: json!({"duration": 5}),
                upstream_job_id: Some(format!("up_{shot_id}")),
                idempotency_key: format!("idem_{shot_id}_v1"),
                keyframe_cas_sha256: Some(format!("kf_{shot_id}")),
                video_cas_sha256: Some(format!("vid_{shot_id}")),
                end_frame_cas_sha256: Some(end_frame_cas.to_owned()),
                audio_cas_sha256: None,
            },
        )
        .unwrap();
        let take = record_take_observed(db, &take.take_id, ok_video_obs(end_frame_cas)).unwrap();
        let shot = load_shot(db.conn(), shot_id).unwrap();
        let report = review_observed_take(db.conn(), &shot, &take, 0).unwrap();
        assert!(report.verdict.allows_review_pass());
        record_take_reviewed(db, &take.take_id, &report, false).unwrap();
        take.take_id
    }

    #[test]
    fn schema_initializes_all_28_business_tables_cleanly() {
        let db = StoryVideoDb::open_in_memory().unwrap();
        let tables = db.list_business_tables().unwrap();
        assert_eq!(tables.len(), 28, "tables: {tables:?}");
    }

    #[test]
    fn golden_fixture_reference_pack_enforces_slot_budget_and_records_degradation() {
        let mut db = StoryVideoDb::open_in_memory().unwrap();
        seed_golden_12_shot_story(&mut db).unwrap();
        let shot3 = load_shot(db.conn(), "sh_003").unwrap();

        // Seedream 支持 4 个参考槽位
        let pack_4 = assemble_reference_pack(
            db.conn(),
            &shot3,
            "keyframe",
            "ark",
            PROTOCOL_VOLCENGINE_SEEDREAM,
            "doubao-seedream-4-5-251128",
            None,
            None,
        )
        .unwrap();
        assert_eq!(pack_4.items.len(), 4);
        assert!(pack_4.degraded_slots.is_empty());

        // SiliconFlow Wan2.2-14B 只支持 1 个首帧槽位，其余必须显式记录在 degraded_slots 中而不是静默丢失
        let pack_1 = assemble_reference_pack(
            db.conn(),
            &shot3,
            "video",
            "siliconflow",
            PROTOCOL_SILICONFLOW_WAN,
            "Wan-AI/Wan2.2-I2V-A14B",
            Some("kf_sha_003"),
            None,
        )
        .unwrap();
        assert_eq!(pack_1.items.len(), 1);
        assert_eq!(pack_1.items[0].role, "first_frame");
        assert!(
            pack_1.degraded_slots.len() >= 3,
            "expected explicit degraded_slots: {:?}",
            pack_1.degraded_slots
        );
    }

    #[test]
    fn epistemic_anti_spoiler_blocks_unaware_character_and_allows_after_reveal() {
        let mut db = StoryVideoDb::open_in_memory().unwrap();
        seed_golden_12_shot_story(&mut db).unwrap();

        // 篡改 Shot 7 让尚不知情的苏离提前说出线索 clu_ring_01，应被 L1 JEV 直接拦截
        let mut shot7 = load_shot(db.conn(), "sh_007").unwrap();
        shot7.film_dsl.audio.dialogue[0]
            .referenced_clue_ids
            .push("clu_ring_01".to_owned());
        let report_leak = audit_shot_before_generation(
            db.conn(),
            &shot7,
            None,
            PROTOCOL_VOLCENGINE_SEEDANCE,
            JevStage::ScriptBeatAudit,
        )
        .unwrap();
        assert_eq!(report_leak.verdict, JevVerdict::RepairRequired);
        let leak_plan = report_leak.repair_plan.as_ref().unwrap();
        assert_eq!(leak_plan.action, RepairAction::PatchStoryOrBeat);
        assert!(leak_plan.requires_human_approval);
        assert!(
            report_leak
                .findings
                .iter()
                .any(|f| f.code == "NAR_EPISTEMIC_LEAK")
        );

        // 依次提交 Shot 1..11，让 Shot 11 的 Commit Hook 写入苏离对 clu_ring_01 的 knows 认知
        for i in 1..=11 {
            let sid = format!("sh_{i:03}");
            let tid = run_shot_to_reviewed(
                &mut db,
                &sid,
                PROTOCOL_VOLCENGINE_SEEDREAM,
                &format!("end_{sid}"),
            );
            commit_shot_take(&mut db, &sid, &tid, None).unwrap();
            dispatch_outbox(&mut db).unwrap();
        }

        // Shot 12 中苏离质问银戒，此时认知图谱已更新为 knows，应顺利通过
        let shot12 = load_shot(db.conn(), "sh_012").unwrap();
        let report_ok = audit_shot_before_generation(
            db.conn(),
            &shot12,
            None,
            PROTOCOL_VOLCENGINE_SEEDANCE,
            JevStage::ScriptBeatAudit,
        )
        .unwrap();
        assert!(report_ok.verdict.allows_review_pass());
    }

    #[test]
    fn commit_barrier_enforces_lifecycle_order_and_projects_state_idempotently() {
        let mut db = StoryVideoDb::open_in_memory().unwrap();
        seed_golden_12_shot_story(&mut db).unwrap();

        // 1. 越级测试：generated 状态的 Take 禁止直接 commit
        let raw_take = record_take_generated(
            &mut db,
            NewTakeInput {
                shot_id: "sh_001".to_owned(),
                stage: "video".to_owned(),
                provider_id: "ark".to_owned(),
                protocol: PROTOCOL_VOLCENGINE_SEEDANCE.to_owned(),
                model_id: "doubao-seedance-1-0-pro-250528".to_owned(),
                provider_params: json!({}),
                upstream_job_id: None,
                idempotency_key: "idem_jump_test".to_owned(),
                keyframe_cas_sha256: Some("kf1".to_owned()),
                video_cas_sha256: Some("v1".to_owned()),
                end_frame_cas_sha256: None,
                audio_cas_sha256: None,
            },
        )
        .unwrap();
        let jump_err = commit_shot_take(&mut db, "sh_001", &raw_take.take_id, None).unwrap_err();
        assert_eq!(jump_err.code, "PRD_COMMIT_BARRIER_BLOCKED");

        // 2. 序位屏障测试：Shot 1..2 已通过但 Shot 3 尚未提交时，Shot 4 虽已 reviewed 必须被 Barrier 阻塞
        let t1 = run_shot_to_reviewed(&mut db, "sh_001", PROTOCOL_VOLCENGINE_SEEDREAM, "e1");
        commit_shot_take(&mut db, "sh_001", &t1, None).unwrap();
        let t2 = run_shot_to_reviewed(&mut db, "sh_002", PROTOCOL_VOLCENGINE_SEEDREAM, "e2");
        commit_shot_take(&mut db, "sh_002", &t2, None).unwrap();
        let t4 = run_shot_to_reviewed(&mut db, "sh_004", PROTOCOL_VOLCENGINE_SEEDREAM, "e4");
        let barrier_err = commit_shot_take(&mut db, "sh_004", &t4, None).unwrap_err();
        assert_eq!(barrier_err.code, "PRD_COMMIT_BARRIER_BLOCKED");
        assert_eq!(barrier_err.waiting_on_shot_id.as_deref(), Some("sh_003"));

        // 3. 提交 Shot 3 + 消费 Outbox → 自动推进 clues.status = planted、写入林砚认知，并允许 Shot 4 通过 Barrier 提交
        let t3 = run_shot_to_reviewed(&mut db, "sh_003", PROTOCOL_VOLCENGINE_SEEDREAM, "e3");
        let ev3 = commit_shot_take(&mut db, "sh_003", &t3, None).unwrap();
        let disp = dispatch_outbox(&mut db).unwrap();
        assert!(disp.events_processed >= 1);

        let clue_status: String = db
            .conn()
            .query_row(
                "SELECT status FROM clues WHERE clue_id = 'clu_ring_01'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(clue_status, "planted");

        commit_shot_take(&mut db, "sh_004", &t4, None).unwrap();
        dispatch_outbox(&mut db).unwrap();

        // 验证 Shot 4 提交后，银戒资产状态已投影为 worn_by:ent_char_lin
        let ring_state_json: String = db
            .conn()
            .query_row(
                "SELECT state_payload_json FROM asset_story_states
                 WHERE asset_id = 'ast_prop_ring' AND commit_status = 'committed' AND valid_to_day IS NULL
                 ORDER BY valid_from_day DESC, valid_from_order DESC LIMIT 1",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(
            ring_state_json.contains("worn_by:ent_char_lin"),
            "got: {ring_state_json}"
        );

        // 4. 模拟崩溃重放 Outbox（将 ev3 强行置回 pending）：hook_executions 幂等保护必须 100% 跳过，不产生重复状态
        let before_states: i64 = db
            .conn()
            .query_row(
                "SELECT COUNT(*) FROM asset_story_states WHERE asset_id = 'ast_prop_ring'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        db.conn()
            .execute(
                "UPDATE event_outbox SET status = 'processing' WHERE event_id = ?1",
                params![ev3],
            )
            .unwrap();
        let (reset_cnt, _) = reconcile_on_startup(&mut db).unwrap();
        assert_eq!(reset_cnt, 1);
        let replay = dispatch_outbox(&mut db).unwrap();
        assert!(replay.hooks_skipped_idempotent >= 3);
        let after_states: i64 = db
            .conn()
            .query_row(
                "SELECT COUNT(*) FROM asset_story_states WHERE asset_id = 'ast_prop_ring'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(before_states, after_states);
    }

    #[test]
    fn asset_upgrade_marks_only_dependent_shots_stale_and_respects_pin_locked() {
        let mut db = StoryVideoDb::open_in_memory().unwrap();
        seed_golden_12_shot_story(&mut db).unwrap();

        // 将全部 12 镜跑完并提交
        for i in 1..=12 {
            let sid = format!("sh_{i:03}");
            let tid = run_shot_to_reviewed(
                &mut db,
                &sid,
                PROTOCOL_VOLCENGINE_SEEDREAM,
                &format!("end_{sid}"),
            );
            commit_shot_take(&mut db, &sid, &tid, None).unwrap();
            dispatch_outbox(&mut db).unwrap();
        }

        // 手动钉住 sh_012（pin_locked = true）
        let mut sh12 = load_shot(db.conn(), "sh_012").unwrap();
        sh12.film_dsl.pin_locked = true;
        db.conn()
            .execute(
                "UPDATE shots SET film_dsl_json = ?1 WHERE shot_id = 'sh_012'",
                params![serde_json::to_string(&sh12.film_dsl).unwrap()],
            )
            .unwrap();

        // 新增银戒 v2 版本并激活 → 仅使用银戒的 sh_003 / sh_004 / sh_011 变 stale，sh_012 保持 committed 但带 stale_pinned 提示，其余镜头不受影响！
        db.conn()
            .execute(
                "INSERT INTO asset_versions (version_id, asset_id, version_no, parent_version_id, approval_status, visual_slots_json, spec_delta_note, created_at)
                 VALUES ('asv_ring_v2', 'ast_prop_ring', 2, 'asv_ring_v1', 'candidate', '[]', '加重雕花暗纹', 1764209999000)",
                [],
            )
            .unwrap();
        activate_asset_version(&mut db, "ast_prop_ring", "asv_ring_v2").unwrap();
        dispatch_outbox(&mut db).unwrap();

        for stale_id in ["sh_003", "sh_004", "sh_011"] {
            let s = load_shot(db.conn(), stale_id).unwrap();
            assert_eq!(
                s.lifecycle_state,
                ShotLifecycleState::Stale,
                "{stale_id} should be stale"
            );
        }
        let s12 = load_shot(db.conn(), "sh_012").unwrap();
        assert_eq!(s12.lifecycle_state, ShotLifecycleState::Committed);
        assert!(
            s12.stale_reason
                .as_deref()
                .unwrap_or_default()
                .starts_with("stale_pinned:")
        );
        for untouched in [
            "sh_001", "sh_002", "sh_005", "sh_006", "sh_007", "sh_008", "sh_009", "sh_010",
        ] {
            let s = load_shot(db.conn(), untouched).unwrap();
            assert_eq!(
                s.lifecycle_state,
                ShotLifecycleState::Committed,
                "{untouched} must NOT become stale when ring changes"
            );
        }
    }

    #[test]
    fn targeted_repair_router_preserves_keyframe_and_enforces_retry_budget() {
        let mut db = StoryVideoDb::open_in_memory().unwrap();
        seed_golden_12_shot_story(&mut db).unwrap();

        let take = record_take_generated(
            &mut db,
            NewTakeInput {
                shot_id: "sh_004".to_owned(),
                stage: "video".to_owned(),
                provider_id: "ark".to_owned(),
                protocol: PROTOCOL_VOLCENGINE_SEEDANCE.to_owned(),
                model_id: "doubao-seedance-1-0-pro-250528".to_owned(),
                provider_params: json!({}),
                upstream_job_id: Some("up_weak".to_owned()),
                idempotency_key: "idem_weak_1".to_owned(),
                keyframe_cas_sha256: Some("kf_004".to_owned()),
                video_cas_sha256: Some("vid_weak".to_owned()),
                end_frame_cas_sha256: None,
                audio_cas_sha256: None,
            },
        )
        .unwrap();
        // 模拟极弱动作（类似之前 2.04s 几乎静止样片）
        let weak_obs = MediaObservation {
            mean_frame_l1_delta: Some(0.008),
            ..ok_video_obs("end_weak")
        };
        let take = record_take_observed(&mut db, &take.take_id, weak_obs).unwrap();
        let shot4 = load_shot(db.conn(), "sh_004").unwrap();

        // 第 1 次失败 → 保留首帧，只修 motion_prompt
        let r0 = review_observed_take(db.conn(), &shot4, &take, 0).unwrap();
        assert_eq!(r0.verdict, JevVerdict::RepairRequired);
        let p0 = r0.repair_plan.unwrap();
        assert_eq!(p0.action, RepairAction::RecompileMotionPrompt);
        assert!(p0.preserve_keyframe);

        // 第 2 次失败 → 建议切换视频模型/种子（仍保留首帧）
        let r1 = review_observed_take(db.conn(), &shot4, &take, 1).unwrap();
        let p1 = r1.repair_plan.unwrap();
        assert_eq!(p1.action, RepairAction::SwitchProviderOrSeed);
        assert!(p1.preserve_keyframe);

        // 第 3 次达到上限 → 停止自动烧钱，升级人工审批
        let r2 = review_observed_take(db.conn(), &shot4, &take, 2).unwrap();
        assert_eq!(r2.verdict, JevVerdict::HumanReviewRequired);
        let p2 = r2.repair_plan.as_ref().unwrap();
        assert_eq!(p2.action, RepairAction::HumanEscalation);
        assert!(p2.requires_human_approval);

        // 确认 Rejected Take 状态流转
        let rej = record_take_reviewed(&mut db, &take.take_id, &r2, false).unwrap();
        assert_eq!(rej.lifecycle_state, TakeLifecycleState::Rejected);
    }

    #[test]
    fn seedance_and_siliconflow_adapters_work_against_mock_http_and_verify_mp4_magic() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let base_url = format!("http://{addr}");
        let base_url_for_srv = base_url.clone();

        let server = thread::spawn(move || {
            for _ in 0..8 {
                let (mut stream, _) = listener.accept().unwrap();
                let mut raw = Vec::new();
                let mut chunk = [0u8; 4096];
                let mut header_end = None;
                let mut content_len = 0usize;
                while let Ok(n) = stream.read(&mut chunk) {
                    if n == 0 {
                        break;
                    }
                    raw.extend_from_slice(&chunk[..n]);
                    if header_end.is_none() {
                        if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                            let he = pos + 4;
                            header_end = Some(he);
                            let hdr_str = String::from_utf8_lossy(&raw[..he]);
                            for line in hdr_str.lines() {
                                if let Some((k, v)) = line.split_once(':') {
                                    if k.trim().eq_ignore_ascii_case("content-length") {
                                        content_len = v.trim().parse().unwrap_or(0);
                                    }
                                }
                            }
                        }
                    }
                    if let Some(he) = header_end {
                        if raw.len() >= he + content_len {
                            break;
                        }
                    }
                }
                let req_header = String::from_utf8_lossy(&raw[..header_end.unwrap_or(raw.len())]);
                let req_body = String::from_utf8_lossy(&raw[header_end.unwrap_or(raw.len())..]);
                let first_line = req_header.lines().next().unwrap_or("");
                let mut parts = first_line.split_whitespace();
                let method = parts.next().unwrap_or("");
                let path = parts.next().unwrap_or("");

                let (status, ctype, body): (&str, &str, Vec<u8>) = match (method, path) {
                    ("POST", "/contents/generations/tasks") => {
                        assert!(req_body.contains("doubao-seedance-1-0-pro-250528"));
                        assert!(req_body.contains("first_frame"));
                        assert!(req_body.contains("\"generate_audio\":true"));
                        (
                            "200 OK",
                            "application/json",
                            json!({"id": "cgt-seedance-999", "status": "queued"})
                                .to_string()
                                .into_bytes(),
                        )
                    }
                    ("GET", "/contents/generations/tasks/cgt-seedance-999") => (
                        "200 OK",
                        "application/json",
                        json!({
                            "id": "cgt-seedance-999",
                            "status": "succeeded",
                            "content": {"video_url": format!("{base_url_for_srv}/files/good.mp4")}
                        })
                        .to_string()
                        .into_bytes(),
                    ),
                    ("DELETE", "/contents/generations/tasks/cgt-seedance-999") => {
                        ("200 OK", "application/json", b"{}".to_vec())
                    }
                    ("POST", "/video/submit") => {
                        assert!(req_body.contains("1280x720"));
                        assert!(req_body.contains("data:image/png;base64,AAAA"));
                        (
                            "200 OK",
                            "application/json",
                            json!({"requestId": "sf-wan-777"}).to_string().into_bytes(),
                        )
                    }
                    ("POST", "/video/status") => {
                        assert!(req_body.contains("sf-wan-777"));
                        (
                            "200 OK",
                            "application/json",
                            json!({
                                "status": "Succeed",
                                "results": {"videos": [{"url": format!("{base_url_for_srv}/files/good.mp4")}]}
                            })
                            .to_string()
                            .into_bytes(),
                        )
                    }
                    ("GET", "/files/good.mp4") => (
                        "200 OK",
                        "video/mp4",
                        vec![
                            0x00, 0x00, 0x00, 0x18, b'f', b't', b'y', b'p', b'm', b'p', b'4', b'2',
                            0x00, 0x00, 0x00, 0x00,
                        ],
                    ),
                    ("GET", "/files/bad.html") => (
                        "200 OK",
                        "text/html",
                        b"<html>502 Bad Gateway</html>".to_vec(),
                    ),
                    _ => ("404 Not Found", "application/json", b"{}".to_vec()),
                };

                let header = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all(header.as_bytes());
                let _ = stream.write_all(&body);
                let _ = stream.flush();
            }
        });

        // 1. 测试火山方舟 Seedance submit → poll → cancel → verified download
        let scfg = VolcengineSeedanceConfig {
            base_url: base_url.clone(),
            api_key: "test-key".to_owned(),
        };
        let sreq = VideoGenerateRequest {
            model: "doubao-seedance-1-0-pro-250528".to_owned(),
            prompt: "镜头缓推，林砚拾起桌上的银戒".to_owned(),
            negative_prompt: None,
            ratio: "16:9".to_owned(),
            duration_sec: 5,
            generate_audio: true,
            references: vec![VideoReferenceInput {
                role: "first_frame".to_owned(),
                image_data_uri_or_url: "data:image/png;base64,AAAA".to_owned(),
            }],
        };
        let sub = seedance_submit(&scfg, &sreq).unwrap();
        assert_eq!(sub.upstream_job_id, "cgt-seedance-999");
        let poll = seedance_poll(&scfg, &sub.upstream_job_id).unwrap();
        let VideoPollOutcome::Succeeded { download_url } = poll else {
            panic!("expected Succeeded, got {poll:?}");
        };
        assert_eq!(
            seedance_cancel(&scfg, &sub.upstream_job_id).unwrap(),
            VideoCancelOutcome::Cancelled
        );

        let tmp_dir =
            std::env::temp_dir().join(format!("yz-sv-test-{}", uuid::Uuid::new_v4().simple()));
        let good_path = tmp_dir.join("seedance.mp4");
        let dl = download_video_verified(&download_url, None, &good_path).unwrap();
        assert!(dl.magic_valid);
        assert!(good_path.exists());

        // 2. 测试硅基流动 Wan2.2 submit → poll → verified download + cancel unsupported
        let wcfg = SiliconFlowWanConfig {
            base_url: base_url.clone(),
            api_key: "test-key".to_owned(),
        };
        let wsub = siliconflow_submit(&wcfg, &sreq).unwrap();
        assert_eq!(wsub.upstream_job_id, "sf-wan-777");
        let wpoll = siliconflow_poll(&wcfg, &wsub.upstream_job_id).unwrap();
        let VideoPollOutcome::Succeeded { download_url: wurl } = wpoll else {
            panic!("expected Succeeded, got {wpoll:?}");
        };
        let wan_path = tmp_dir.join("wan22.mp4");
        let wdl = download_video_verified(&wurl, None, &wan_path).unwrap();
        assert!(wdl.magic_valid);
        assert!(matches!(
            siliconflow_cancel_unsupported(),
            VideoCancelOutcome::Unsupported { .. }
        ));

        // 3. 验证魔数防护：HTML 错误页必须被拒收，不能污染落盘文件
        let bad_path = tmp_dir.join("bad.mp4");
        let bad_res =
            download_video_verified(&format!("{base_url}/files/bad.html"), None, &bad_path);
        assert!(bad_res.is_err());
        assert!(!bad_path.exists());

        let _ = std::fs::remove_dir_all(&tmp_dir);
        let _ = server.join();
    }

    #[test]
    fn story_film_dsl_default_serializes_in_camel_case() {
        let dsl = StoryFilmDsl::default();
        let s = serde_json::to_string(&dsl).unwrap();
        assert!(s.contains("startStateAssertions"));
        assert!(s.contains("endStateDeltas"));
    }

    #[test]
    fn p2_nkg_time_slice_epistemic_matrix_and_cycle_guard() {
        use crate::models::StoryClock;
        use crate::nkg::{
            add_event_causal_edge, query_nkg_snapshot, upsert_character_knowledge,
            upsert_nkg_relation,
        };

        let mut db = StoryVideoDb::open_in_memory().unwrap();
        let story_id = seed_golden_12_shot_story(&mut db).unwrap();

        // 1. 初始时间片（D1·#10）：林砚与苏离对 clu_ring_01 均为 unaware
        let snap_init =
            query_nkg_snapshot(db.conn(), &story_id, Some(StoryClock::new(1, "NIGHT", 10)))
                .unwrap();
        assert!(snap_init.relations.len() >= 2);
        assert!(snap_init.event_edges.len() >= 4);
        let lin_init = snap_init
            .epistemic_matrix
            .iter()
            .find(|c| c.character_entity_id == "ent_char_lin" && c.clue_id == "clu_ring_01")
            .unwrap();
        assert_eq!(lin_init.epistemic_state, "unaware");

        // 2. 更新角色认知与时态关系后，验证不同时刻切片准确反映认知变化
        upsert_character_knowledge(
            db.conn(),
            &story_id,
            "ent_char_lin",
            "clu_ring_01",
            "knows",
            &StoryClock::new(1, "NIGHT", 30),
            Some("sh_003"),
            None,
        )
        .unwrap();
        upsert_nkg_relation(
            db.conn(),
            &story_id,
            "ent_char_lin",
            "ent_char_su",
            "enemy",
            &StoryClock::new(1, "NIGHT", 90),
            None,
            "停电搏斗关系破裂",
        )
        .unwrap();

        let snap_70 =
            query_nkg_snapshot(db.conn(), &story_id, Some(StoryClock::new(1, "NIGHT", 70)))
                .unwrap();
        let lin_70 = snap_70
            .epistemic_matrix
            .iter()
            .find(|c| c.character_entity_id == "ent_char_lin")
            .unwrap();
        let su_70 = snap_70
            .epistemic_matrix
            .iter()
            .find(|c| c.character_entity_id == "ent_char_su")
            .unwrap();
        assert_eq!(lin_70.epistemic_state, "knows");
        assert_eq!(su_70.epistemic_state, "unaware");
        assert!(
            !snap_70
                .relations
                .iter()
                .any(|r| r.relation_type == "enemy" && r.active_at_clock)
        );

        let snap_100 =
            query_nkg_snapshot(db.conn(), &story_id, Some(StoryClock::new(1, "NIGHT", 100)))
                .unwrap();
        assert!(
            snap_100
                .relations
                .iter()
                .any(|r| r.relation_type == "enemy" && r.active_at_clock)
        );

        // 3. 因果环路拦截：nev_sh_003 -> nev_sh_004 -> nev_sh_011 -> nev_sh_012 已存在，再连 nev_sh_012 -> nev_sh_003 必须报错
        let cyc = add_event_causal_edge(db.conn(), "nev_sh_012", "nev_sh_003", "causes");
        assert!(cyc.is_err());
    }

    #[test]
    fn p2_asset_story_state_mutation_and_shot_rollback_propagate_stale() {
        use crate::engine::{rollback_shot_commit, upsert_asset_story_state};
        use crate::models::StoryClock;

        let mut db = StoryVideoDb::open_in_memory().unwrap();
        let story_id = seed_golden_12_shot_story(&mut db).unwrap();

        for i in 1..=5 {
            let sid = format!("sh_{i:03}");
            let tid = run_shot_to_reviewed(
                &mut db,
                &sid,
                PROTOCOL_VOLCENGINE_SEEDREAM,
                &format!("end_{sid}"),
            );
            commit_shot_take(&mut db, &sid, &tid, None).unwrap();
            dispatch_outbox(&mut db).unwrap();
        }

        // 手动修改苏离在 D1·#50 的时间态 → 仅影响 D1·#50 及之后的苏离镜头（sh_005），不碰 sh_001..sh_004
        upsert_asset_story_state(
            &mut db,
            &story_id,
            "ast_char_su",
            &StoryClock::new(1, "NIGHT", 50),
            json!({"outfit": "soaked_torn_sleeve_v2"}),
            None,
            Some("sh_005"),
        )
        .unwrap();
        dispatch_outbox(&mut db).unwrap();
        assert_eq!(
            load_shot(db.conn(), "sh_005").unwrap().lifecycle_state,
            ShotLifecycleState::Stale
        );
        assert_eq!(
            load_shot(db.conn(), "sh_003").unwrap().lifecycle_state,
            ShotLifecycleState::Committed
        );

        // 撤回 Shot 3 提交 → Shot 3 回退 reviewed，下游已提交的 Shot 4 变 stale，线索回退 planned
        rollback_shot_commit(&mut db, "sh_003").unwrap();
        dispatch_outbox(&mut db).unwrap();
        assert_eq!(
            load_shot(db.conn(), "sh_003").unwrap().lifecycle_state,
            ShotLifecycleState::Reviewed
        );
        assert_eq!(
            load_shot(db.conn(), "sh_004").unwrap().lifecycle_state,
            ShotLifecycleState::Stale
        );
        let clue_st: String = db
            .conn()
            .query_row(
                "SELECT status FROM clues WHERE clue_id = 'clu_ring_01'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(clue_st, "planned");
    }

    #[test]
    fn p2_reference_pack_overrides_pin_exclude_and_tail_dependency() {
        use crate::compiler::{ReferencePackOverrides, assemble_reference_pack_with_overrides};

        let mut db = StoryVideoDb::open_in_memory().unwrap();
        seed_golden_12_shot_story(&mut db).unwrap();
        let shot4 = load_shot(db.conn(), "sh_004").unwrap();

        let pack = assemble_reference_pack_with_overrides(
            db.conn(),
            &shot4,
            "keyframe",
            "ark",
            PROTOCOL_VOLCENGINE_SEEDREAM,
            "doubao-seedream-4-5-251128",
            None,
            Some("tail_sha_003"),
            &ReferencePackOverrides {
                pinned_asset_ids: vec!["ast_style_noir".to_owned()],
                excluded_asset_ids: vec!["ast_loc_study".to_owned()],
                slot_budget_override: Some(3),
                inherit_prev_tail_frame: Some(true),
                prev_shot_id: Some("sh_003".to_owned()),
            },
        )
        .unwrap();

        assert_eq!(pack.items.len(), 3);
        assert!(pack.items.iter().any(|i| i.asset_id == "ast_style_noir"));
        assert!(!pack.items.iter().any(|i| i.asset_id == "ast_loc_study"));
        assert!(
            pack.degraded_slots
                .iter()
                .any(|d| d.asset_id.as_deref() == Some("ast_loc_study")
                    && d.reason == "excluded_by_director")
        );
        let dep_cnt: i64 = db
            .conn()
            .query_row(
                "SELECT COUNT(*) FROM asset_dependencies WHERE upstream_id = 'sh_003' AND downstream_id = 'sh_004' AND dependency_type = 'inherits_prev_tail_frame'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(dep_cnt, 1);
    }

    #[test]
    fn p3_three_tier_jev_merge_and_retry_escalation_guardrail() {
        use crate::jev::{
            ExternalTierSignals, build_l2_systemone_questions, make_jev_finding,
            review_observed_take_with_tiers,
        };
        use crate::models::{FindingSeverity, JevDomain};

        let mut db = StoryVideoDb::open_in_memory().unwrap();
        seed_golden_12_shot_story(&mut db).unwrap();
        let shot = load_shot(db.conn(), "sh_004").unwrap();
        let tk = record_take_generated(
            &mut db,
            NewTakeInput {
                shot_id: "sh_004".to_owned(),
                stage: "video".to_owned(),
                provider_id: "ark".to_owned(),
                protocol: PROTOCOL_VOLCENGINE_SEEDANCE.to_owned(),
                model_id: "doubao-seedance".to_owned(),
                provider_params: json!({}),
                upstream_job_id: Some("job_vlm_1".to_owned()),
                idempotency_key: "p3-vlm-1".to_owned(),
                keyframe_cas_sha256: Some("kf_1".to_owned()),
                video_cas_sha256: Some("vid_1".to_owned()),
                end_frame_cas_sha256: Some("end_1".to_owned()),
                audio_cas_sha256: None,
            },
        )
        .unwrap();
        let tk = record_take_observed(&mut db, &tk.take_id, ok_video_obs("end_1")).unwrap();

        // L2 SystemOne 题包必须符合 object map 格式
        let qmap = build_l2_systemone_questions(JevStage::VideoTakeReview);
        assert!(qmap.get("q_escalate_vlm").is_some());
        assert!(qmap.get("q_repair_layer").is_some());

        // 注入 L2 + L3 视觉核验 Blocker（人物身份漂移）→ 首次进入 RepairRequired
        let signals = ExternalTierSignals {
            l2_trace: Some(json!({"status": "ok", "source": "typesafe_jev", "escalateToL3": true})),
            l3_trace: Some(
                json!({"status": "ok", "model": "vlm-test", "inspectedFrames": ["first", "middle", "last"]}),
            ),
            extra_findings: vec![make_jev_finding(
                JevDomain::Visual,
                FindingSeverity::Blocker,
                "VIS_PROP_MISSING_OR_MORPHS",
                "尾帧银戒从食指消失",
                "motion_prompt_or_provider",
                Some(RepairAction::RecompileMotionPrompt),
                vec![json!({"frameRole": "last"})],
            )],
        };
        let r1 = review_observed_take_with_tiers(db.conn(), &shot, &tk, 0, &signals).unwrap();
        assert_eq!(r1.verdict, JevVerdict::RepairRequired);
        assert_eq!(r1.tier_trace["l2"]["source"], "typesafe_jev");
        assert_eq!(r1.tier_trace["l3"]["status"], "ok");
        assert_eq!(
            r1.repair_plan.as_ref().unwrap().action,
            RepairAction::RecompileMotionPrompt
        );
        assert!(r1.repair_plan.as_ref().unwrap().preserve_keyframe);

        // 达到最大自动重试次数（2次）→ 强制转人工审批（防无限烧钱护栏）
        let r3 = review_observed_take_with_tiers(db.conn(), &shot, &tk, 2, &signals).unwrap();
        assert_eq!(r3.verdict, JevVerdict::HumanReviewRequired);
        assert_eq!(
            r3.repair_plan.as_ref().unwrap().action,
            RepairAction::HumanEscalation
        );
        assert!(r3.repair_plan.as_ref().unwrap().requires_human_approval);
    }

    #[test]
    fn p3_production_experience_candidate_confirm_inject_and_forget() {
        use crate::experience::{
            ExperienceRule, create_candidate_experience, delete_experience, list_experiences,
            update_experience_status,
        };

        let mut db = StoryVideoDb::open_in_memory().unwrap();
        let story_id = seed_golden_12_shot_story(&mut db).unwrap();
        let shot = load_shot(db.conn(), "sh_004").unwrap();
        let pack = assemble_reference_pack(
            db.conn(),
            &shot,
            "keyframe",
            "ark",
            PROTOCOL_VOLCENGINE_SEEDREAM,
            "doubao-seedream-4-5-251128",
            None,
            None,
        )
        .unwrap();

        // 1. 新建 candidate 经验：未确认前绝对不能注入编译器！
        let exp_id = create_candidate_experience(
            db.conn(),
            Some(&story_id),
            "story",
            "any",
            "any",
            "motion_control",
            "近景拾物动作需明确手腕与手指轨迹防静止",
            &ExperienceRule {
                visual_hint: Some("保持银戒清晰位于画面下三分线木桌中央".to_owned()),
                motion_hint: Some("右手五指自然张开再稳健捏起银戒，动作持续完整 2 秒".to_owned()),
                negative_hint: Some("手部冻结不动".to_owned()),
            },
            None,
        )
        .unwrap();
        let compiled_before = compile_shot_prompts(db.conn(), &shot, &pack).unwrap();
        assert!(
            !compiled_before
                .motion_prompt
                .positive
                .contains("五指自然张开")
        );
        assert!(
            !compiled_before
                .visual_prompt
                .negative
                .contains("手部冻结不动")
        );

        // 2. 作者确认升级为 confirmed → 编译提示词立即生效！
        update_experience_status(db.conn(), &exp_id, "confirmed").unwrap();
        let compiled_after = compile_shot_prompts(db.conn(), &shot, &pack).unwrap();
        assert!(compiled_after.visual_prompt.positive.contains("木桌中央"));
        assert!(
            compiled_after
                .motion_prompt
                .positive
                .contains("五指自然张开")
        );
        assert!(
            compiled_after
                .visual_prompt
                .negative
                .contains("手部冻结不动")
        );
        assert_ne!(compiled_before.input_hash, compiled_after.input_hash);

        // 3. 停用或遗忘删除后 → 不再注入
        update_experience_status(db.conn(), &exp_id, "disabled").unwrap();
        let compiled_disabled = compile_shot_prompts(db.conn(), &shot, &pack).unwrap();
        assert!(
            !compiled_disabled
                .motion_prompt
                .positive
                .contains("五指自然张开")
        );

        delete_experience(db.conn(), &exp_id).unwrap();
        assert!(list_experiences(db.conn(), &story_id).unwrap().is_empty());
    }
}
