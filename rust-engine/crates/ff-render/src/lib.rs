//! Frame graph planner and transition envelope solver mirroring `src/engine/compositor.ts`.

use ff_core::{ProjectData, TimelineClip};
use ff_timeline::{EvaluatedClipState, compute_speed_ramp_multiplier, evaluate_clip_at_local_time};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TransitionEnvelope {
    pub alpha: f64,
    pub offset_x: f64,
    pub offset_y: f64,
    pub scale: f64,
    pub rotation_deg: f64,
    pub blur_px: f64,
    pub wipe_progress: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlannedRenderLayer {
    pub clip_id: String,
    pub track_id: String,
    pub track_order: i32,
    pub kind: String,
    pub local_time: f64,
    pub source_time: f64,
    pub evaluated: EvaluatedClipState,
    pub transition: TransitionEnvelope,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrameRenderPlan {
    pub playhead_time: f64,
    pub width: u32,
    pub height: u32,
    pub layers: Vec<PlannedRenderLayer>,
}

pub fn compute_transition_envelope(clip: &TimelineClip, local_time: f64) -> TransitionEnvelope {
    let mut env = TransitionEnvelope {
        alpha: 1.0,
        offset_x: 0.0,
        offset_y: 0.0,
        scale: 1.0,
        rotation_deg: 0.0,
        blur_px: 0.0,
        wipe_progress: 1.0,
    };

    if let Some(tr) = &clip.transition_in {
        if local_time < tr.duration {
            let p = (local_time / tr.duration.max(0.05)).clamp(0.0, 1.0);
            let eased = 1.0 - (1.0 - p).powi(3);
            match tr.transition_type.as_str() {
                "fade" | "dissolve" | "crossfade" => env.alpha *= eased,
                "zoom" => {
                    env.scale *= 1.45 - 0.45 * eased;
                    env.alpha *= (p * 1.6).min(1.0);
                }
                "slide" | "push" => env.offset_x += (1.0 - eased) * 420.0,
                "wipe" => env.wipe_progress = eased,
                "spin" => {
                    env.rotation_deg += (1.0 - eased) * -90.0;
                    env.scale *= 0.65 + 0.35 * eased;
                    env.alpha *= eased;
                }
                "blur" => {
                    env.blur_px += (1.0 - eased) * 18.0;
                    env.alpha *= eased;
                }
                _ => {}
            }
        }
    }

    let remaining = clip.duration - local_time;
    if let Some(tr) = &clip.transition_out {
        if remaining < tr.duration {
            let p = (remaining / tr.duration.max(0.05)).clamp(0.0, 1.0);
            let eased = 1.0 - (1.0 - p).powi(3);
            match tr.transition_type.as_str() {
                "fade" | "dissolve" | "crossfade" => env.alpha *= eased,
                "zoom" => {
                    env.scale *= 1.0 + (1.0 - eased) * 0.35;
                    env.alpha *= eased;
                }
                "slide" | "push" => env.offset_x -= (1.0 - eased) * 420.0,
                "wipe" => env.wipe_progress = env.wipe_progress.min(eased),
                "blur" => {
                    env.blur_px += (1.0 - eased) * 18.0;
                    env.alpha *= eased;
                }
                _ => {}
            }
        }
    }

    env
}

/// Builds a bottom-to-top z-ordered render plan for all visible active clips at `playhead_time`.
pub fn build_frame_render_plan(project: &ProjectData, playhead_time: f64) -> FrameRenderPlan {
    let track_meta: HashMap<&str, (bool, i32)> = project
        .tracks
        .iter()
        .map(|t| (t.id.as_str(), (t.visible, t.order)))
        .collect();

    let mut layers: Vec<PlannedRenderLayer> = Vec::new();
    for clip in &project.clips {
        if clip.kind == "audio" {
            continue;
        }
        if playhead_time < clip.start_time || playhead_time >= clip.start_time + clip.duration {
            continue;
        }
        let (visible, order) = track_meta
            .get(clip.track_id.as_str())
            .copied()
            .unwrap_or((true, 0));
        if !visible {
            continue;
        }

        let local_time = playhead_time - clip.start_time;
        let norm_prog = local_time / clip.duration.max(0.05);
        let ramp = compute_speed_ramp_multiplier(&clip.speed.ramp_preset, norm_prog);
        let eff_rate = (clip.speed.rate.max(0.1) * ramp).clamp(0.25, 4.0);
        let source_time = if let Some(freeze) = clip.speed.freeze_frame_at {
            clip.source_in + freeze * clip.speed.rate.max(0.1)
        } else if clip.speed.reverse {
            (clip.source_out - local_time * eff_rate).max(clip.source_in)
        } else {
            clip.source_in + local_time * eff_rate
        };

        layers.push(PlannedRenderLayer {
            clip_id: clip.id.clone(),
            track_id: clip.track_id.clone(),
            track_order: order,
            kind: clip.kind.clone(),
            local_time,
            source_time,
            evaluated: evaluate_clip_at_local_time(clip, local_time),
            transition: compute_transition_envelope(clip, local_time),
        });
    }

    // Higher track order renders behind (bottom-to-top) matching compositor.ts
    layers.sort_by(|a, b| b.track_order.cmp(&a.track_order));

    FrameRenderPlan {
        playhead_time,
        width: project.width,
        height: project.height,
        layers,
    }
}
