//! WebAssembly (`wasm-bindgen`) entry points for FrameForge Lite Engine.
//! Strictly avoids OS threads, filesystem, and non-WASM crates so it builds cleanly
//! for `wasm32-unknown-unknown` (`wasm-pack build --target web`).

use ff_core::{
    EngineCapabilities, EngineTarget, ProjectData, TimelineClip, ENGINE_PROTOCOL_VERSION,
    ENGINE_SCHEMA_VERSION,
};
use ff_effects::analyze_rgba_rec709;
use ff_export::is_static_frame_span;
use ff_render::build_frame_render_plan;
use ff_timeline::{
    compute_project_duration, evaluate_clip_at_local_time, find_snap_time, insert_clip_with_ripple,
    overwrite_clip_on_track, ripple_delete_clips, snap_to_frame, split_clip_at_time,
    trim_clip_bounds, TrimEdge,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use wasm_bindgen::prelude::*;

#[derive(Debug, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum WasmTimelineCommand {
    SnapToFrame {
        seconds: f64,
        fps: f64,
    },
    ComputeProjectDuration {
        clips: Vec<TimelineClip>,
        #[serde(default)]
        caption_end_times: Vec<f64>,
    },
    FindSnapTime {
        target_time: f64,
        clips: Vec<TimelineClip>,
        playhead_time: f64,
        beat_markers: Vec<f64>,
        exclude_clip_ids: Vec<String>,
        threshold_seconds: f64,
    },
    SplitClip {
        clip: TimelineClip,
        split_time: f64,
        fps: f64,
        new_id: String,
    },
    TrimClip {
        clip: TimelineClip,
        edge: TrimEdge,
        new_time: f64,
        fps: f64,
        max_media_duration: Option<f64>,
    },
    RippleDelete {
        clips: Vec<TimelineClip>,
        clip_ids: Vec<String>,
        fps: f64,
    },
    InsertRipple {
        clips: Vec<TimelineClip>,
        new_clip: TimelineClip,
        fps: f64,
    },
    OverwriteClip {
        clips: Vec<TimelineClip>,
        new_clip: TimelineClip,
        fps: f64,
    },
    EvaluateClip {
        clip: TimelineClip,
        local_time: f64,
    },
    BuildFramePlan {
        project: ProjectData,
        playhead_time: f64,
    },
    DetectStaticSpan {
        project: ProjectData,
        prev_time_sec: f64,
        next_time_sec: f64,
    },
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct WasmBridgeResponse {
    ok: bool,
    engine: EngineTarget,
    result: Value,
}

pub fn wasm_capabilities() -> EngineCapabilities {
    EngineCapabilities {
        engine_id: EngineTarget::RustWasm,
        protocol_version: ENGINE_PROTOCOL_VERSION.to_string(),
        schema_version: ENGINE_SCHEMA_VERSION,
        crates: vec![
            "ff-core".into(),
            "ff-timeline".into(),
            "ff-render".into(),
            "ff-effects".into(),
            "ff-export".into(),
        ],
        supports_timeline_math: true,
        supports_keyframe_eval: true,
        supports_render_plan: true,
        // Effect registry validation (`supported_effects`) and export planning (`build_export_plan`)
        // are only implemented in `ff-native`; WASM exposes frame analysis (`ff_analyze_rgba_rec709`)
        // and static-span detection (`detect_static_span`) rather than full export/effect commands.
        supports_effect_validation: false,
        supports_audio_envelope: false,
        supports_export_plan: false,
        supports_wasm_threads: false,
    }
}

pub fn dispatch_wasm_timeline_json(payload_json: &str) -> Result<String, String> {
    let cmd: WasmTimelineCommand = serde_json::from_str(payload_json).map_err(|e| e.to_string())?;

    let result = match cmd {
        WasmTimelineCommand::SnapToFrame { seconds, fps } => {
            serde_json::to_value(snap_to_frame(seconds, fps))
        }
        WasmTimelineCommand::ComputeProjectDuration {
            clips,
            caption_end_times,
        } => serde_json::to_value(compute_project_duration(&clips, &caption_end_times)),
        WasmTimelineCommand::FindSnapTime {
            target_time,
            clips,
            playhead_time,
            beat_markers,
            exclude_clip_ids,
            threshold_seconds,
        } => {
            let res = find_snap_time(
                target_time,
                &clips,
                playhead_time,
                &beat_markers,
                &exclude_clip_ids,
                threshold_seconds,
            );
            serde_json::to_value(res)
        }
        WasmTimelineCommand::SplitClip {
            clip,
            split_time,
            fps,
            new_id,
        } => {
            let res = split_clip_at_time(&clip, split_time, fps, &new_id);
            serde_json::to_value(res)
        }
        WasmTimelineCommand::TrimClip {
            clip,
            edge,
            new_time,
            fps,
            max_media_duration,
        } => {
            let res = trim_clip_bounds(&clip, edge, new_time, fps, max_media_duration);
            serde_json::to_value(res)
        }
        WasmTimelineCommand::RippleDelete {
            clips,
            clip_ids,
            fps,
        } => {
            let res = ripple_delete_clips(&clips, &clip_ids, fps);
            serde_json::to_value(res)
        }
        WasmTimelineCommand::InsertRipple {
            clips,
            new_clip,
            fps,
        } => {
            let res = insert_clip_with_ripple(&clips, new_clip, fps);
            serde_json::to_value(res)
        }
        WasmTimelineCommand::OverwriteClip {
            clips,
            new_clip,
            fps,
        } => {
            let res = overwrite_clip_on_track(&clips, new_clip, fps);
            serde_json::to_value(res)
        }
        WasmTimelineCommand::EvaluateClip { clip, local_time } => {
            let res = evaluate_clip_at_local_time(&clip, local_time);
            serde_json::to_value(res)
        }
        WasmTimelineCommand::BuildFramePlan {
            project,
            playhead_time,
        } => {
            let res = build_frame_render_plan(&project, playhead_time);
            serde_json::to_value(res)
        }
        WasmTimelineCommand::DetectStaticSpan {
            project,
            prev_time_sec,
            next_time_sec,
        } => {
            let res = is_static_frame_span(&project, prev_time_sec, next_time_sec);
            serde_json::to_value(res)
        }
    }
    .map_err(|e| e.to_string())?;

    let resp = WasmBridgeResponse {
        ok: true,
        engine: EngineTarget::RustWasm,
        result,
    };
    serde_json::to_string(&resp).map_err(|e| e.to_string())
}

#[wasm_bindgen]
pub fn ff_engine_info() -> Result<String, JsValue> {
    serde_json::to_string(&wasm_capabilities()).map_err(|e| JsValue::from_str(&e.to_string()))
}

#[wasm_bindgen]
pub fn ff_snap_to_frame(seconds: f64, fps: f64) -> f64 {
    snap_to_frame(seconds, fps)
}

#[wasm_bindgen]
pub fn ff_analyze_rgba_rec709(rgba: &[u8]) -> Result<String, JsValue> {
    let summary = analyze_rgba_rec709(rgba);
    serde_json::to_string(&summary).map_err(|e| JsValue::from_str(&e.to_string()))
}

#[wasm_bindgen]
pub fn ff_dispatch_timeline_json(payload_json: &str) -> Result<String, JsValue> {
    dispatch_wasm_timeline_json(payload_json).map_err(|e| JsValue::from_str(&e))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn sample_clip_json() -> Value {
        json!({
            "id": "clip_1",
            "mediaId": "m1",
            "kind": "video",
            "name": "Clip 1",
            "trackId": "trk_1",
            "startTime": 0.0,
            "duration": 4.0,
            "sourceIn": 0.0,
            "sourceOut": 4.0,
            "effects": [],
            "keyframes": []
        })
    }

    fn sample_project_json() -> Value {
        json!({
            "id": "proj_1",
            "name": "WASM Contract Test",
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
            "clips": [sample_clip_json()],
            "beatMarkers": [],
            "captions": [],
            "createdAt": 0,
            "updatedAt": 0
        })
    }

    #[test]
    fn wasm_capabilities_truthfully_match_implemented_commands() {
        let caps = wasm_capabilities();
        assert_eq!(caps.engine_id, EngineTarget::RustWasm);
        assert!(caps.supports_timeline_math);
        assert!(caps.supports_keyframe_eval);
        assert!(caps.supports_render_plan);
        assert!(!caps.supports_effect_validation);
        assert!(!caps.supports_audio_envelope);
        assert!(!caps.supports_export_plan);
        assert!(!caps.supports_wasm_threads);

        // Every advertised true capability executes cleanly.
        let snap_resp: Value = serde_json::from_str(
            &dispatch_wasm_timeline_json(
                &json!({ "op": "snap_to_frame", "seconds": 1.01, "fps": 30.0 }).to_string(),
            )
            .expect("snap_to_frame should succeed"),
        )
        .unwrap();
        assert_eq!(snap_resp["ok"], true);
        assert_eq!(snap_resp["engine"], "rust-wasm");

        let eval_resp: Value = serde_json::from_str(
            &dispatch_wasm_timeline_json(
                &json!({
                    "op": "evaluate_clip",
                    "clip": sample_clip_json(),
                    "local_time": 1.0
                })
                .to_string(),
            )
            .expect("evaluate_clip should succeed"),
        )
        .unwrap();
        assert_eq!(eval_resp["ok"], true);

        let plan_resp: Value = serde_json::from_str(
            &dispatch_wasm_timeline_json(
                &json!({
                    "op": "build_frame_plan",
                    "project": sample_project_json(),
                    "playhead_time": 1.0
                })
                .to_string(),
            )
            .expect("build_frame_plan should succeed"),
        )
        .unwrap();
        assert_eq!(plan_resp["ok"], true);
        assert_eq!(plan_resp["result"]["layers"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn wasm_dispatcher_rejects_unadvertised_commands_cleanly() {
        let export_plan_err = dispatch_wasm_timeline_json(
            &json!({
                "op": "build_export_plan",
                "project": sample_project_json(),
                "fps": 30,
                "bitrate_mbps": 8.0
            })
            .to_string(),
        );
        assert!(
            export_plan_err.is_err(),
            "build_export_plan must be rejected because supports_export_plan is false"
        );

        let supported_fx_err =
            dispatch_wasm_timeline_json(&json!({ "op": "supported_effects" }).to_string());
        assert!(
            supported_fx_err.is_err(),
            "supported_effects must be rejected because supports_effect_validation is false"
        );

        let unknown_err =
            dispatch_wasm_timeline_json(&json!({ "op": "audio_envelope" }).to_string());
        assert!(
            unknown_err.is_err(),
            "unimplemented audio_envelope must be rejected"
        );
    }
}
