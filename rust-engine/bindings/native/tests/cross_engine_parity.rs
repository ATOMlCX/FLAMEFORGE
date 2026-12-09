//! Integration test suite verifying FrameForge Lite Rust native bindings against
//! the shared golden cross-engine parity fixtures (`src/engine/parityFixtures.json`).

use ff_core::{ProjectData, TimelineClip, TimelineTrack};
use ff_native::{dispatch_timeline_json, native_capabilities};
use ff_render::build_frame_render_plan;
use ff_timeline::{
    compute_speed_ramp_multiplier, evaluate_clip_at_local_time, insert_clip_with_ripple,
    overwrite_clip_on_track, ripple_delete_clips, seconds_to_timecode, snap_to_frame,
    split_clip_at_time, trim_clip_bounds, TrimEdge,
};
use serde_json::{json, Value};

const PARITY_FIXTURES_JSON: &str = include_str!("../../../../src/engine/parityFixtures.json");

fn load_fixtures() -> Value {
    serde_json::from_str(PARITY_FIXTURES_JSON).expect("valid parityFixtures.json")
}

#[test]
fn native_bridge_reports_capabilities_and_preserves_unknown_fields() {
    let caps = native_capabilities();
    assert!(caps.supports_timeline_math);
    assert!(caps.supports_keyframe_eval);
    assert!(caps.supports_render_plan);
    assert!(!caps.supports_audio_envelope);

    let payload = r#"{
        "op": "split_clip",
        "split_time": 2.0,
        "fps": 30.0,
        "new_id": "clip_right",
        "clip": {
            "id": "clip_left",
            "mediaId": "m1",
            "kind": "video",
            "name": "Intro.mp4",
            "trackId": "trk_vid_1",
            "startTime": 0.0,
            "duration": 5.0,
            "sourceIn": 0.0,
            "sourceOut": 5.0,
            "effects": [
                {
                    "id": "fx1",
                    "type": "film_grain",
                    "label": "Film Grain",
                    "intensity": 35,
                    "enabled": true,
                    "customFutureParam": "keep-me"
                }
            ],
            "keyframes": [],
            "customClipMeta": 42
        }
    }"#;

    let response = dispatch_timeline_json(payload).expect("dispatch split_clip");
    assert!(response.contains("clip_right"));
    assert!(response.contains("customFutureParam"));
    assert!(response.contains("customClipMeta"));
}

#[test]
fn shared_fixtures_snap_timecode_and_speed_ramps_match_ts() {
    let fixtures = load_fixtures();
    let time_tol = fixtures["tolerances"]["timeSec"].as_f64().unwrap();
    let scalar_tol = fixtures["tolerances"]["scalar"].as_f64().unwrap();

    for case in fixtures["snapToFrameCases"].as_array().unwrap() {
        let secs = case["seconds"].as_f64().unwrap();
        let fps = case["fps"].as_f64().unwrap();
        let expected = case["expected"].as_f64().unwrap();
        let actual = snap_to_frame(secs, fps);
        assert!(
            (actual - expected).abs() <= time_tol,
            "snap_to_frame({secs}, {fps}) = {actual}, expected {expected}"
        );
    }

    assert_eq!(snap_to_frame(f64::NAN, 30.0), 0.0);
    assert_eq!(snap_to_frame(1.0, f64::NAN), 1.0);

    for case in fixtures["timecodeCases"].as_array().unwrap() {
        let secs = case["seconds"].as_f64().unwrap();
        let fps = case["fps"].as_f64().unwrap();
        let expected = case["expected"].as_str().unwrap();
        assert_eq!(seconds_to_timecode(secs, fps), expected);
    }

    for case in fixtures["speedRampCases"].as_array().unwrap() {
        let preset = case["preset"].as_str().unwrap();
        let progress = case["progress"].as_f64().unwrap();
        let expected = case["expected"].as_f64().unwrap();
        let actual = compute_speed_ramp_multiplier(preset, progress);
        assert!(
            (actual - expected).abs() <= scalar_tol,
            "speed_ramp({preset}, {progress}) = {actual}, expected {expected}"
        );
    }
}

#[test]
fn shared_fixtures_split_trim_ripple_overwrite_and_keyframes_match_ts() {
    let fixtures = load_fixtures();
    let time_tol = fixtures["tolerances"]["timeSec"].as_f64().unwrap();
    let bezier_tol = fixtures["tolerances"]["bezier"].as_f64().unwrap();

    // 1. Split clip with 2x speed, keyframes, transitions, and custom effect field
    let split_case = &fixtures["splitCase"];
    let clip: TimelineClip = serde_json::from_value(split_case["clip"].clone()).unwrap();
    let fps = split_case["fps"].as_f64().unwrap();
    let split_time = split_case["splitTime"].as_f64().unwrap();
    let new_id = split_case["newId"].as_str().unwrap();
    let exp = &split_case["expected"];

    let (left, right) = split_clip_at_time(&clip, split_time, fps, new_id).expect("split ok");
    assert!((left.duration - exp["leftDuration"].as_f64().unwrap()).abs() <= time_tol);
    assert!((left.source_out - exp["leftSourceOut"].as_f64().unwrap()).abs() <= time_tol);
    assert!((right.start_time - exp["rightStartTime"].as_f64().unwrap()).abs() <= time_tol);
    assert!((right.duration - exp["rightDuration"].as_f64().unwrap()).abs() <= time_tol);
    assert!((right.source_in - exp["rightSourceIn"].as_f64().unwrap()).abs() <= time_tol);
    assert_eq!(
        left.keyframes.len(),
        exp["leftKeyframeCount"].as_u64().unwrap() as usize
    );
    assert_eq!(
        right.keyframes.len(),
        exp["rightKeyframeCount"].as_u64().unwrap() as usize
    );
    assert!(
        (right.keyframes[0].time - exp["rightFirstKeyframeTime"].as_f64().unwrap()).abs()
            <= time_tol
    );
    assert!(left.transition_out.is_none());
    assert!(right.transition_in.is_none());

    // Boundary split rejection (< MIN_CLIP_DURATION from edges)
    assert!(split_clip_at_time(&clip, clip.start_time + 0.05, fps, "bad").is_none());
    assert!(
        split_clip_at_time(&clip, clip.start_time + clip.duration - 0.05, fps, "bad").is_none()
    );

    // 2. Trim left clamp at sourceIn=0 and right clamp at maxMediaDuration
    let trim_left_exp = &fixtures["trimCases"]["leftEdgeClampSourceZero"];
    let trimmed_left = trim_clip_bounds(
        &clip,
        TrimEdge::Left,
        trim_left_exp["newTime"].as_f64().unwrap(),
        fps,
        None,
    );
    assert!(
        (trimmed_left.start_time - trim_left_exp["expectedStartTime"].as_f64().unwrap()).abs()
            <= time_tol
    );
    assert!(
        (trimmed_left.duration - trim_left_exp["expectedDuration"].as_f64().unwrap()).abs()
            <= time_tol
    );
    assert!(
        (trimmed_left.source_in - trim_left_exp["expectedSourceIn"].as_f64().unwrap()).abs()
            <= time_tol
    );

    let trim_right_exp = &fixtures["trimCases"]["rightEdgeMaxMediaClamp"];
    let trimmed_right = trim_clip_bounds(
        &clip,
        TrimEdge::Right,
        trim_right_exp["newTime"].as_f64().unwrap(),
        fps,
        Some(trim_right_exp["maxMediaDuration"].as_f64().unwrap()),
    );
    assert!(
        (trimmed_right.duration - trim_right_exp["expectedDuration"].as_f64().unwrap()).abs()
            <= time_tol
    );
    assert!(
        (trimmed_right.source_out - trim_right_exp["expectedSourceOut"].as_f64().unwrap()).abs()
            <= time_tol
    );

    // 3. Ripple delete, insert ripple, and overwrite
    let inserted = insert_clip_with_ripple(&[left.clone(), right.clone()], left.clone(), fps);
    assert_eq!(inserted.len(), 3);
    let after_ripple = ripple_delete_clips(
        &[left.clone(), right.clone()],
        std::slice::from_ref(&left.id),
        fps,
    );
    assert_eq!(after_ripple.len(), 1);
    assert!((after_ripple[0].start_time - left.start_time).abs() <= time_tol);

    let mut mid_overlay = clip.clone();
    mid_overlay.id = "ovr_mid".into();
    mid_overlay.start_time = 2.0;
    mid_overlay.duration = 1.0;
    let overwritten = overwrite_clip_on_track(std::slice::from_ref(&clip), mid_overlay, fps);
    assert_eq!(overwritten.len(), 3);

    // 4. Keyframes (linear, easeIn, easeOut, easeInOut, cubic bezier, unsorted, bounds)
    let kf_clip: TimelineClip =
        serde_json::from_value(fixtures["keyframeCases"]["clip"].clone()).unwrap();
    for sample in fixtures["keyframeCases"]["samples"].as_array().unwrap() {
        let t = sample["localTime"].as_f64().unwrap();
        let eval = evaluate_clip_at_local_time(&kf_clip, t);
        assert!((eval.x - sample["x"].as_f64().unwrap()).abs() <= bezier_tol);
        assert!((eval.y - sample["y"].as_f64().unwrap()).abs() <= bezier_tol);
        assert!((eval.rotation - sample["rotation"].as_f64().unwrap()).abs() <= bezier_tol);
        assert!((eval.opacity - sample["opacity"].as_f64().unwrap()).abs() <= bezier_tol);
    }

    // 5. Reverse and freeze frame source_time in build_frame_render_plan
    let mut rev_clip = clip.clone();
    rev_clip.id = "rev".into();
    rev_clip.start_time = 0.0;
    rev_clip.duration = 4.0;
    rev_clip.source_in = 0.0;
    rev_clip.source_out = 4.0;
    rev_clip.speed.rate = 1.0;
    rev_clip.speed.reverse = true;

    let mut freeze_clip = clip.clone();
    freeze_clip.id = "freeze".into();
    freeze_clip.start_time = 0.0;
    freeze_clip.duration = 4.0;
    freeze_clip.source_in = 1.0;
    freeze_clip.source_out = 5.0;
    freeze_clip.speed.rate = 1.0;
    freeze_clip.speed.freeze_frame_at = Some(1.5);

    let project = ProjectData {
        id: "p_parity".into(),
        name: "Parity".into(),
        fps: 30.0,
        width: 1920,
        height: 1080,
        aspect_ratio: "16:9".into(),
        preview_quality: "adaptive".into(),
        background_color: "#000000".into(),
        tracks: vec![TimelineTrack {
            id: "trk_vid_1".into(),
            name: "V1".into(),
            track_type: "video".into(),
            locked: false,
            visible: true,
            muted: false,
            solo: false,
            height: 54.0,
            order: 1,
            extra: Default::default(),
        }],
        clips: vec![rev_clip, freeze_clip],
        beat_markers: vec![],
        captions: vec![],
        caption_style: None,
        created_at: 0,
        updated_at: 0,
        cloud_synced_at: None,
        schema_version: Some(1),
        extra: Default::default(),
    };

    let plan = build_frame_render_plan(&project, 1.0);
    let rev_layer = plan.layers.iter().find(|l| l.clip_id == "rev").unwrap();
    let freeze_layer = plan.layers.iter().find(|l| l.clip_id == "freeze").unwrap();
    assert!((rev_layer.source_time - 3.0).abs() <= time_tol);
    assert!((freeze_layer.source_time - 2.5).abs() <= time_tol);

    // 6. SupportedEffects honestly reports render_supported = false and ts-pro only
    let fx_resp = dispatch_timeline_json(&json!({ "op": "supported_effects" }).to_string())
        .expect("supported_effects dispatch");
    let fx_val: Value = serde_json::from_str(&fx_resp).unwrap();
    assert_eq!(fx_val["ok"], true);
    for entry in fx_val["result"].as_array().unwrap() {
        assert_eq!(entry["schemaRecognized"], true);
        assert_eq!(entry["renderSupported"], false);
        assert_eq!(entry["supportedEngines"], json!(["ts-pro"]));
    }
}

#[test]
fn native_capability_contract_matches_implemented_commands() {
    let caps = native_capabilities();
    assert!(caps.supports_timeline_math);
    assert!(caps.supports_keyframe_eval);
    assert!(caps.supports_render_plan);
    assert!(caps.supports_effect_validation);
    assert!(caps.supports_export_plan);
    assert!(!caps.supports_audio_envelope);
    assert!(!caps.supports_wasm_threads);

    let clip_json = json!({
        "id": "clip_cap_1",
        "mediaId": "m1",
        "kind": "video",
        "name": "CapClip.mp4",
        "trackId": "trk_1",
        "startTime": 0.0,
        "duration": 4.0,
        "sourceIn": 0.0,
        "sourceOut": 4.0,
        "effects": [],
        "keyframes": []
    });

    let project_json = json!({
        "id": "proj_cap",
        "name": "Capability Contract",
        "fps": 30.0,
        "width": 1920,
        "height": 1080,
        "aspectRatio": "16:9",
        "previewQuality": "adaptive",
        "backgroundColor": "#000000",
        "tracks": [{
            "id": "trk_1",
            "name": "V1",
            "type": "video",
            "locked": false,
            "visible": true,
            "muted": false,
            "solo": false,
            "height": 54.0,
            "order": 1
        }],
        "clips": [clip_json],
        "beatMarkers": [],
        "captions": [],
        "createdAt": 0,
        "updatedAt": 0
    });

    // 1. supports_timeline_math
    let snap_resp: Value = serde_json::from_str(
        &dispatch_timeline_json(
            &json!({ "op": "snap_to_frame", "seconds": 1.01, "fps": 30.0 }).to_string(),
        )
        .expect("snap_to_frame must succeed"),
    )
    .unwrap();
    assert_eq!(snap_resp["ok"], true);

    // 2. supports_keyframe_eval
    let eval_resp: Value = serde_json::from_str(
        &dispatch_timeline_json(
            &json!({ "op": "evaluate_clip", "clip": clip_json, "local_time": 1.0 }).to_string(),
        )
        .expect("evaluate_clip must succeed"),
    )
    .unwrap();
    assert_eq!(eval_resp["ok"], true);

    // 3. supports_render_plan
    let render_resp: Value = serde_json::from_str(
        &dispatch_timeline_json(
            &json!({ "op": "build_frame_plan", "project": project_json, "playhead_time": 1.0 })
                .to_string(),
        )
        .expect("build_frame_plan must succeed"),
    )
    .unwrap();
    assert_eq!(render_resp["ok"], true);

    // 4. supports_effect_validation
    let fx_resp: Value = serde_json::from_str(
        &dispatch_timeline_json(&json!({ "op": "supported_effects" }).to_string())
            .expect("supported_effects must succeed"),
    )
    .unwrap();
    assert_eq!(fx_resp["ok"], true);

    // 5. supports_export_plan
    let export_resp: Value = serde_json::from_str(
        &dispatch_timeline_json(
            &json!({
                "op": "build_export_plan",
                "project": project_json,
                "fps": 30,
                "bitrate_mbps": 8.0
            })
            .to_string(),
        )
        .expect("build_export_plan must succeed"),
    )
    .unwrap();
    assert_eq!(export_resp["ok"], true);
    assert_eq!(export_resp["result"]["totalFrames"], 120);

    // 6. Unadvertised / unsupported operations fail cleanly
    let unsupported = dispatch_timeline_json(&json!({ "op": "audio_envelope" }).to_string());
    assert!(unsupported.is_err());
}
