//! Export orchestration planning, static-frame reuse detection, and ETA math
//! mirroring `src/engine/webCodecsExport.ts`.

use ff_core::ProjectData;
use ff_timeline::compute_project_duration;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportPlan {
    pub duration_sec: f64,
    pub total_frames: u64,
    pub keyframe_interval: u32,
    pub target_bitrate_bps: u64,
}

pub fn compute_export_eta_seconds(
    rendered_frames: u64,
    total_frames: u64,
    elapsed_ms: f64,
) -> Option<f64> {
    if rendered_frames < 2 || total_frames <= rendered_frames || elapsed_ms < 50.0 {
        return None;
    }
    let avg_ms_per_frame = elapsed_ms / (rendered_frames as f64);
    let remaining_frames = (total_frames - rendered_frames) as f64;
    Some(((remaining_frames * avg_ms_per_frame) / 1000.0).max(0.0))
}

pub fn is_static_frame_span(project: &ProjectData, prev_time_sec: f64, next_time_sec: f64) -> bool {
    if prev_time_sec < 0.0 || next_time_sec <= prev_time_sec {
        return false;
    }

    for clip in &project.clips {
        let clip_end = clip.start_time + clip.duration;
        let prev_active = prev_time_sec >= clip.start_time && prev_time_sec < clip_end;
        let next_active = next_time_sec >= clip.start_time && next_time_sec < clip_end;

        if prev_active != next_active {
            return false;
        }
        if !next_active {
            continue;
        }

        if clip.kind == "video" || !clip.keyframes.is_empty() {
            return false;
        }
        if clip.transition_in.is_some() || clip.transition_out.is_some() {
            return false;
        }
        if clip.effects.iter().any(|e| e.enabled && e.intensity > 0.0) {
            return false;
        }
        if clip.kind == "text" {
            let anim = clip
                .text
                .as_ref()
                .and_then(|v| v.get("animation"))
                .and_then(|v| v.as_str())
                .unwrap_or("none");
            if anim != "none" {
                return false;
            }
        }
        if clip.kind == "sticker" {
            let animated = clip
                .sticker
                .as_ref()
                .and_then(|v| v.get("animated"))
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            if animated {
                return false;
            }
        }
    }

    for cap in &project.captions {
        let prev_cap = prev_time_sec >= cap.start_time && prev_time_sec <= cap.end_time;
        let next_cap = next_time_sec >= cap.start_time && next_time_sec <= cap.end_time;
        if prev_cap || next_cap {
            return false;
        }
    }

    true
}

pub fn build_export_plan(project: &ProjectData, fps: u32, bitrate_mbps: f64) -> ExportPlan {
    let caption_ends: Vec<f64> = project.captions.iter().map(|c| c.end_time).collect();
    let duration_sec = compute_project_duration(&project.clips, &caption_ends).max(0.5);
    let safe_fps = fps.clamp(15, 60);
    let total_frames = (duration_sec * (safe_fps as f64)).ceil().max(1.0) as u64;
    let keyframe_interval = (safe_fps * 2).max(15);
    let target_bitrate_bps = (bitrate_mbps.clamp(1.2, 50.0) * 1_000_000.0).round() as u64;

    ExportPlan {
        duration_sec,
        total_frames,
        keyframe_interval,
        target_bitrate_bps,
    }
}
