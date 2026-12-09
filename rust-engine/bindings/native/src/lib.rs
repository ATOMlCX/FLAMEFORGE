//! Native Rust facade consumed by Tauri desktop IPC (`src-tauri/src/lib.rs`).
//! Accepts JSON command payloads matching the TypeScript `RustBridgeCommand` protocol.

use ff_core::{
    EngineCapabilities, EngineError, EngineResult, EngineTarget, ProjectData, TimelineClip,
    ENGINE_PROTOCOL_VERSION, ENGINE_SCHEMA_VERSION,
};
use ff_effects::list_rust_supported_effects;
use ff_export::{build_export_plan, is_static_frame_span};
use ff_render::{build_frame_render_plan, FrameRenderPlan};
use ff_timeline::{
    compute_project_duration, evaluate_clip_at_local_time, find_snap_time, insert_clip_with_ripple,
    overwrite_clip_on_track, ripple_delete_clips, snap_to_frame, split_clip_at_time,
    trim_clip_bounds, EvaluatedClipState, TrimEdge,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub fn native_capabilities() -> EngineCapabilities {
    EngineCapabilities {
        engine_id: EngineTarget::RustNative,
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
        supports_effect_validation: true,
        supports_audio_envelope: false,
        supports_export_plan: true,
        supports_wasm_threads: false,
    }
}

#[derive(Debug, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum TimelineCommand {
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
    BuildExportPlan {
        project: ProjectData,
        fps: u32,
        bitrate_mbps: f64,
    },
    SupportedEffects,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeResponse {
    pub ok: bool,
    pub engine: EngineTarget,
    pub result: Value,
}

pub fn dispatch_timeline_json(payload_json: &str) -> EngineResult<String> {
    let cmd: TimelineCommand = serde_json::from_str(payload_json)?;
    let value: Value = match cmd {
        TimelineCommand::SnapToFrame { seconds, fps } => {
            serde_json::to_value(snap_to_frame(seconds, fps))?
        }
        TimelineCommand::ComputeProjectDuration {
            clips,
            caption_end_times,
        } => serde_json::to_value(compute_project_duration(&clips, &caption_end_times))?,
        TimelineCommand::FindSnapTime {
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
            serde_json::to_value(res)?
        }
        TimelineCommand::SplitClip {
            clip,
            split_time,
            fps,
            new_id,
        } => {
            let res = split_clip_at_time(&clip, split_time, fps, &new_id);
            serde_json::to_value(res)?
        }
        TimelineCommand::TrimClip {
            clip,
            edge,
            new_time,
            fps,
            max_media_duration,
        } => {
            let res = trim_clip_bounds(&clip, edge, new_time, fps, max_media_duration);
            serde_json::to_value(res)?
        }
        TimelineCommand::RippleDelete {
            clips,
            clip_ids,
            fps,
        } => {
            let res = ripple_delete_clips(&clips, &clip_ids, fps);
            serde_json::to_value(res)?
        }
        TimelineCommand::InsertRipple {
            clips,
            new_clip,
            fps,
        } => {
            let res = insert_clip_with_ripple(&clips, new_clip, fps);
            serde_json::to_value(res)?
        }
        TimelineCommand::OverwriteClip {
            clips,
            new_clip,
            fps,
        } => {
            let res = overwrite_clip_on_track(&clips, new_clip, fps);
            serde_json::to_value(res)?
        }
        TimelineCommand::EvaluateClip { clip, local_time } => {
            let state: EvaluatedClipState = evaluate_clip_at_local_time(&clip, local_time);
            serde_json::to_value(state)?
        }
        TimelineCommand::BuildFramePlan {
            project,
            playhead_time,
        } => {
            let plan: FrameRenderPlan = build_frame_render_plan(&project, playhead_time);
            serde_json::to_value(plan)?
        }
        TimelineCommand::DetectStaticSpan {
            project,
            prev_time_sec,
            next_time_sec,
        } => {
            let is_static = is_static_frame_span(&project, prev_time_sec, next_time_sec);
            serde_json::to_value(is_static)?
        }
        TimelineCommand::BuildExportPlan {
            project,
            fps,
            bitrate_mbps,
        } => {
            let plan = build_export_plan(&project, fps, bitrate_mbps);
            serde_json::to_value(plan)?
        }
        TimelineCommand::SupportedEffects => serde_json::to_value(list_rust_supported_effects())?,
    };

    let response = BridgeResponse {
        ok: true,
        engine: EngineTarget::RustNative,
        result: value,
    };
    serde_json::to_string(&response).map_err(EngineError::from)
}
