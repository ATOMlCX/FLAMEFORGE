//! Integration test suite verifying FrameForge Lite Rust native bindings and
//! cross-engine JSON project compatibility.

use ff_native::{dispatch_timeline_json, native_capabilities};

#[test]
fn native_bridge_reports_capabilities_and_roundtrips_ts_project_json() {
    let caps = native_capabilities();
    assert!(caps.supports_timeline_math);
    assert!(caps.supports_keyframe_eval);
    assert!(caps.supports_render_plan);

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
