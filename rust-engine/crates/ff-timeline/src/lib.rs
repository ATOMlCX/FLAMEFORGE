//! Deterministic Rust timeline engine mirroring `src/engine/timebase.ts` and
//! `src/engine/keyframes.ts` for FrameForge Lite Engine.

use ff_core::{Keyframe, TimelineClip};
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::collections::HashMap;

pub const MIN_CLIP_DURATION: f64 = 0.1;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum TrimEdge {
    Left,
    Right,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SnapResult {
    pub snapped_time: f64,
    pub did_snap: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub snap_source: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EvaluatedClipState {
    pub x: f64,
    pub y: f64,
    pub scale_x: f64,
    pub scale_y: f64,
    pub rotation: f64,
    pub opacity: f64,
    pub volume: f64,
    pub exposure: f64,
    pub saturation: f64,
}

fn cmp_f64(a: f64, b: f64) -> Ordering {
    a.partial_cmp(&b).unwrap_or(Ordering::Equal)
}

pub fn snap_to_frame(seconds: f64, fps: f64) -> f64 {
    let safe_fps = if fps.is_finite() { fps.max(1.0) } else { 30.0 };
    let clamped = if seconds.is_finite() {
        seconds.max(0.0)
    } else {
        0.0
    };
    (clamped * safe_fps).round() / safe_fps
}

pub fn seconds_to_timecode(seconds: f64, fps: f64) -> String {
    let safe_fps_f = if fps.is_finite() {
        fps.round().max(1.0)
    } else {
        30.0
    };
    let safe_fps = safe_fps_f as u64;
    let safe_seconds = if seconds.is_finite() {
        seconds.max(0.0)
    } else {
        0.0
    };
    let total_frames = (safe_seconds * (safe_fps as f64) + 1e-6).floor() as u64;
    let frames = total_frames % safe_fps;
    let total_sec = total_frames / safe_fps;
    let secs = total_sec % 60;
    let mins = (total_sec / 60) % 60;
    let hours = total_sec / 3600;
    format!("{hours:02}:{mins:02}:{secs:02}:{frames:02}")
}

pub fn compute_project_duration(clips: &[TimelineClip], caption_end_times: &[f64]) -> f64 {
    let mut max_end = 0.0_f64;
    for clip in clips {
        let end = clip.start_time + clip.duration;
        if end > max_end {
            max_end = end;
        }
    }
    for &end in caption_end_times {
        if end > max_end {
            max_end = end;
        }
    }
    max_end.max(0.0)
}

pub fn find_snap_time(
    target_time: f64,
    clips: &[TimelineClip],
    playhead_time: f64,
    beat_markers: &[f64],
    exclude_clip_ids: &[String],
    threshold_seconds: f64,
) -> SnapResult {
    let mut candidates: Vec<(f64, &'static str)> = vec![(0.0, "zero"), (playhead_time, "playhead")];

    for clip in clips {
        if exclude_clip_ids.iter().any(|id| id == &clip.id) {
            continue;
        }
        candidates.push((clip.start_time, "clip"));
        candidates.push((clip.start_time + clip.duration, "clip"));
    }

    for &beat in beat_markers {
        candidates.push((beat, "beat"));
    }

    let mut best_time = target_time.max(0.0);
    let mut best_dist = threshold_seconds + 0.0001;
    let mut best_source: Option<&'static str> = None;

    for (time, source) in candidates {
        let d = (target_time - time).abs();
        if d < best_dist {
            best_dist = d;
            best_time = time;
            best_source = Some(source);
        }
    }

    if let Some(src) = best_source {
        SnapResult {
            snapped_time: best_time.max(0.0),
            did_snap: true,
            snap_source: Some(src.to_string()),
        }
    } else {
        SnapResult {
            snapped_time: target_time.max(0.0),
            did_snap: false,
            snap_source: None,
        }
    }
}

pub fn split_clip_at_time(
    clip: &TimelineClip,
    split_time: f64,
    fps: f64,
    new_id: &str,
) -> Option<(TimelineClip, TimelineClip)> {
    let snapped_split = snap_to_frame(split_time, fps);
    let clip_end = clip.start_time + clip.duration;
    if snapped_split <= clip.start_time + MIN_CLIP_DURATION
        || snapped_split >= clip_end - MIN_CLIP_DURATION
    {
        return None;
    }

    let first_duration = snap_to_frame(snapped_split - clip.start_time, fps);
    let second_duration = snap_to_frame(clip.duration - first_duration, fps);
    let speed_rate = if clip.speed.rate > 0.0 {
        clip.speed.rate.max(0.1)
    } else {
        1.0
    };
    let source_split = clip.source_in + first_duration * speed_rate;

    let mut left_clip = clip.clone();
    left_clip.duration = first_duration;
    left_clip.source_out = source_split;
    left_clip.transition_out = None;
    left_clip.keyframes = clip
        .keyframes
        .iter()
        .filter(|k| k.time <= first_duration)
        .cloned()
        .collect();

    let mut right_clip = clip.clone();
    right_clip.id = new_id.to_string();
    right_clip.start_time = snapped_split;
    right_clip.duration = second_duration;
    right_clip.source_in = source_split;
    right_clip.source_out = clip.source_out;
    right_clip.transition_in = None;
    right_clip.keyframes = clip
        .keyframes
        .iter()
        .filter(|k| k.time >= first_duration)
        .enumerate()
        .map(|(idx, k)| {
            let mut next = k.clone();
            next.id = format!("{}_split_{idx}", k.id);
            next.time = snap_to_frame(k.time - first_duration, fps).max(0.0);
            next
        })
        .collect();

    Some((left_clip, right_clip))
}

pub fn trim_clip_bounds(
    clip: &TimelineClip,
    edge: TrimEdge,
    new_time: f64,
    fps: f64,
    max_media_duration: Option<f64>,
) -> TimelineClip {
    let snapped = snap_to_frame(new_time.max(0.0), fps);
    let speed_rate = if clip.speed.rate > 0.0 {
        clip.speed.rate.max(0.1)
    } else {
        1.0
    };
    let clip_end = clip.start_time + clip.duration;
    let is_timed_media = clip.kind == "video" || clip.kind == "audio";

    match edge {
        TrimEdge::Left => {
            let max_start = clip_end - MIN_CLIP_DURATION;
            let mut clamped_start = snapped.min(max_start);
            let delta = clamped_start - clip.start_time;
            let mut next_source_in = clip.source_in + delta * speed_rate;

            if next_source_in < 0.0 && is_timed_media {
                let overshoot = -next_source_in / speed_rate;
                clamped_start = snap_to_frame(clamped_start + overshoot, fps);
                next_source_in = 0.0;
            }

            let actual_delta = clamped_start - clip.start_time;
            let raw_dur = snap_to_frame(clip_end - clamped_start, fps);
            let next_duration = raw_dur.max(MIN_CLIP_DURATION);

            let mut out = clip.clone();
            out.start_time = clamped_start;
            out.duration = next_duration;
            out.source_in = next_source_in.max(0.0);
            out.keyframes = clip
                .keyframes
                .iter()
                .map(|k| {
                    let mut nk = k.clone();
                    nk.time = snap_to_frame(k.time - actual_delta, fps);
                    nk
                })
                .filter(|k| k.time >= 0.0 && k.time <= next_duration)
                .collect();
            out
        }
        TrimEdge::Right => {
            let min_end = clip.start_time + MIN_CLIP_DURATION;
            let clamped_end = snapped.max(min_end);
            let mut next_duration = snap_to_frame(clamped_end - clip.start_time, fps);
            let mut next_source_out = clip.source_in + next_duration * speed_rate;

            if let Some(max_dur) = max_media_duration {
                if is_timed_media && next_source_out > max_dur {
                    next_source_out = max_dur;
                    let raw_dur = (next_source_out - clip.source_in) / speed_rate;
                    next_duration = snap_to_frame(raw_dur, fps).max(MIN_CLIP_DURATION);
                }
            }

            let mut out = clip.clone();
            out.duration = next_duration;
            out.source_out = next_source_out;
            out.keyframes = clip
                .keyframes
                .iter()
                .filter(|k| k.time <= next_duration)
                .cloned()
                .collect();
            out
        }
    }
}

pub fn ripple_delete_clips(
    clips: &[TimelineClip],
    clip_ids_to_delete: &[String],
    fps: f64,
) -> Vec<TimelineClip> {
    let to_delete: Vec<&TimelineClip> = clips
        .iter()
        .filter(|c| clip_ids_to_delete.iter().any(|id| id == &c.id))
        .collect();
    if to_delete.is_empty() {
        return clips.to_vec();
    }

    let mut remaining: Vec<TimelineClip> = clips
        .iter()
        .filter(|c| !clip_ids_to_delete.iter().any(|id| id == &c.id))
        .cloned()
        .collect();

    let mut deleted_by_track: HashMap<&str, Vec<&TimelineClip>> = HashMap::new();
    for clip in to_delete {
        deleted_by_track
            .entry(clip.track_id.as_str())
            .or_default()
            .push(clip);
    }

    for (track_id, mut removed_clips) in deleted_by_track {
        removed_clips.sort_by(|a, b| cmp_f64(b.start_time, a.start_time));
        for removed in removed_clips {
            for clip in &mut remaining {
                if clip.track_id == track_id
                    && clip.start_time >= removed.start_time + removed.duration - 1e-4
                {
                    let shifted_start = snap_to_frame(clip.start_time - removed.duration, fps);
                    clip.start_time = shifted_start.max(0.0);
                }
            }
        }
    }

    remaining
}

pub fn insert_clip_with_ripple(
    clips: &[TimelineClip],
    new_clip: TimelineClip,
    fps: f64,
) -> Vec<TimelineClip> {
    let mut shifted: Vec<TimelineClip> = clips
        .iter()
        .map(|c| {
            let mut next = c.clone();
            let same_track = next.track_id == new_clip.track_id;
            if same_track && next.start_time >= new_clip.start_time - 1e-4 {
                next.start_time = snap_to_frame(next.start_time + new_clip.duration, fps);
            }
            next
        })
        .collect();
    shifted.push(new_clip);
    shifted
}

pub fn overwrite_clip_on_track(
    clips: &[TimelineClip],
    new_clip: TimelineClip,
    fps: f64,
) -> Vec<TimelineClip> {
    let new_start = new_clip.start_time;
    let new_end = new_clip.start_time + new_clip.duration;
    let mut result: Vec<TimelineClip> = Vec::with_capacity(clips.len() + 2);

    for existing in clips {
        if existing.track_id != new_clip.track_id {
            result.push(existing.clone());
            continue;
        }
        let ex_start = existing.start_time;
        let ex_end = existing.start_time + existing.duration;

        if ex_end <= new_start + 1e-4 || ex_start >= new_end - 1e-4 {
            result.push(existing.clone());
            continue;
        }

        if ex_start >= new_start - 1e-4 && ex_end <= new_end + 1e-4 {
            continue;
        }

        if ex_start < new_start && ex_end > new_end {
            let left = trim_clip_bounds(existing, TrimEdge::Right, new_start, fps, None);
            let mut right = trim_clip_bounds(existing, TrimEdge::Left, new_end, fps, None);
            right.id = format!("{}_ovr_r", existing.id);
            result.push(left);
            result.push(right);
            continue;
        }

        if ex_start < new_start && ex_end > new_start {
            result.push(trim_clip_bounds(
                existing,
                TrimEdge::Right,
                new_start,
                fps,
                None,
            ));
            continue;
        }

        if ex_start < new_end && ex_end > new_end {
            result.push(trim_clip_bounds(
                existing,
                TrimEdge::Left,
                new_end,
                fps,
                None,
            ));
        }
    }

    result.push(new_clip);
    result
}

pub fn compute_speed_ramp_multiplier(ramp_preset: &str, normalized_progress: f64) -> f64 {
    let t = normalized_progress.clamp(0.0, 1.0);
    match ramp_preset {
        "hero_slow" => {
            let center_dist = (t - 0.5).abs() * 2.0;
            0.35 + center_dist.powf(1.8) * 1.45
        }
        "ramp_in" => 0.4 + t * 1.4,
        "ramp_out" => 1.8 - t * 1.4,
        "pulse" => 0.65 + 0.75 * (0.5 + 0.5 * (t * std::f64::consts::PI * 4.0).sin()),
        _ => 1.0,
    }
}

pub fn evaluate_cubic_bezier(x: f64, x1: f64, y1: f64, x2: f64, y2: f64) -> f64 {
    if x <= 0.0 {
        return 0.0;
    }
    if x >= 1.0 {
        return 1.0;
    }

    let sample_x =
        |t: f64| ((1.0 - 3.0 * x2 + 3.0 * x1) * t + (3.0 * x2 - 6.0 * x1)) * t * t + 3.0 * x1 * t;
    let sample_y =
        |t: f64| ((1.0 - 3.0 * y2 + 3.0 * y1) * t + (3.0 * y2 - 6.0 * y1)) * t * t + 3.0 * y1 * t;
    let sample_dx = |t: f64| {
        (3.0 * (1.0 - 3.0 * x2 + 3.0 * x1) * t + 2.0 * (3.0 * x2 - 6.0 * x1)) * t + 3.0 * x1
    };

    let mut t = x;
    for _ in 0..6 {
        let err = sample_x(t) - x;
        if err.abs() < 1e-6 {
            break;
        }
        let dx = sample_dx(t);
        if dx.abs() < 1e-6 {
            break;
        }
        t = (t - err / dx).clamp(0.0, 1.0);
    }

    if (sample_x(t) - x).abs() > 1e-4 {
        let mut lo = 0.0;
        let mut hi = 1.0;
        t = x;
        for _ in 0..16 {
            let mid = sample_x(t);
            if (mid - x).abs() < 1e-5 {
                break;
            }
            if mid < x {
                lo = t;
            } else {
                hi = t;
            }
            t = (lo + hi) * 0.5;
        }
    }

    sample_y(t)
}

pub fn apply_easing(t: f64, easing: &str, bezier: Option<[f64; 4]>) -> f64 {
    let clamped = t.clamp(0.0, 1.0);
    match easing {
        "easeIn" => clamped * clamped * clamped,
        "easeOut" => {
            let inv = 1.0 - clamped;
            1.0 - inv * inv * inv
        }
        "easeInOut" => {
            if clamped < 0.5 {
                4.0 * clamped * clamped * clamped
            } else {
                1.0 - (-2.0 * clamped + 2.0).powi(3) / 2.0
            }
        }
        "bezier" => {
            let [x1, y1, x2, y2] = bezier.unwrap_or([0.25, 0.1, 0.25, 1.0]);
            evaluate_cubic_bezier(clamped, x1, y1, x2, y2)
        }
        _ => clamped,
    }
}

pub fn evaluate_keyframes(
    keyframes: &[Keyframe],
    property: &str,
    local_time: f64,
    default_value: f64,
) -> f64 {
    let safe_time = if local_time.is_finite() {
        local_time
    } else {
        0.0
    };
    let mut matching: Vec<&Keyframe> = keyframes
        .iter()
        .filter(|k| k.property == property)
        .collect();
    if matching.is_empty() {
        return default_value;
    }
    if matching.len() > 1 {
        matching.sort_by(|a, b| cmp_f64(a.time, b.time));
    }
    if matching.len() == 1 || safe_time <= matching[0].time {
        return matching[0].value;
    }
    let last = matching[matching.len() - 1];
    if safe_time >= last.time {
        return last.value;
    }

    for pair in matching.windows(2) {
        let a = pair[0];
        let b = pair[1];
        if safe_time >= a.time && safe_time <= b.time {
            let span = b.time - a.time;
            if span <= 1e-6 {
                return b.value;
            }
            let raw_t = (safe_time - a.time) / span;
            let eased_t = apply_easing(raw_t, &a.easing, a.bezier);
            return a.value + (b.value - a.value) * eased_t;
        }
    }

    default_value
}

pub fn evaluate_clip_at_local_time(clip: &TimelineClip, local_time: f64) -> EvaluatedClipState {
    if clip.keyframes.is_empty() {
        return EvaluatedClipState {
            x: clip.transform.x,
            y: clip.transform.y,
            scale_x: clip.transform.scale_x,
            scale_y: clip.transform.scale_y,
            rotation: clip.transform.rotation,
            opacity: clip.transform.opacity.clamp(0.0, 1.0),
            volume: clip.audio.volume.clamp(0.0, 2.0),
            exposure: clip.color.exposure,
            saturation: clip.color.saturation,
        };
    }

    let kf = &clip.keyframes;
    EvaluatedClipState {
        x: evaluate_keyframes(kf, "x", local_time, clip.transform.x),
        y: evaluate_keyframes(kf, "y", local_time, clip.transform.y),
        scale_x: evaluate_keyframes(kf, "scaleX", local_time, clip.transform.scale_x),
        scale_y: evaluate_keyframes(kf, "scaleY", local_time, clip.transform.scale_y),
        rotation: evaluate_keyframes(kf, "rotation", local_time, clip.transform.rotation),
        opacity: evaluate_keyframes(kf, "opacity", local_time, clip.transform.opacity)
            .clamp(0.0, 1.0),
        volume: evaluate_keyframes(kf, "volume", local_time, clip.audio.volume).clamp(0.0, 2.0),
        exposure: evaluate_keyframes(kf, "exposure", local_time, clip.color.exposure),
        saturation: evaluate_keyframes(kf, "saturation", local_time, clip.color.saturation),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ff_core::{AudioProps, ColorGrade, SpeedProps, TransformProps};
    use serde_json::Map;

    fn sample_clip(id: &str, start: f64, duration: f64) -> TimelineClip {
        TimelineClip {
            id: id.to_string(),
            media_id: Some("m1".to_string()),
            kind: "video".to_string(),
            name: "Clip".to_string(),
            track_id: "trk_vid_1".to_string(),
            start_time: start,
            duration,
            source_in: 0.0,
            source_out: duration,
            group_id: None,
            transform: TransformProps::default(),
            speed: SpeedProps::default(),
            color: ColorGrade::default(),
            effects: vec![],
            transition_in: None,
            transition_out: None,
            keyframes: vec![],
            audio: AudioProps::default(),
            text: None,
            sticker: None,
            extra: Map::new(),
        }
    }

    #[test]
    fn snap_and_timecode_match_ts_timebase() {
        assert!((snap_to_frame(1.01, 30.0) - 1.0).abs() < 1e-6);
        assert_eq!(seconds_to_timecode(65.5, 30.0), "00:01:05:15");
    }

    #[test]
    fn split_clip_adjusts_sources_and_keyframes() {
        let mut clip = sample_clip("c1", 0.0, 6.0);
        clip.keyframes.push(Keyframe {
            id: "kf1".into(),
            time: 1.0,
            property: "opacity".into(),
            value: 0.5,
            easing: "linear".into(),
            bezier: None,
            extra: Map::new(),
        });
        clip.keyframes.push(Keyframe {
            id: "kf2".into(),
            time: 5.0,
            property: "opacity".into(),
            value: 1.0,
            easing: "linear".into(),
            bezier: None,
            extra: Map::new(),
        });

        let (left, right) = split_clip_at_time(&clip, 2.5, 30.0, "c2").expect("split succeeds");
        assert!((left.duration - 2.5).abs() < 1e-6);
        assert!((right.start_time - 2.5).abs() < 1e-6);
        assert!((right.duration - 3.5).abs() < 1e-6);
        assert_eq!(left.keyframes.len(), 1);
        assert_eq!(right.keyframes.len(), 1);
        assert!((right.keyframes[0].time - 2.5).abs() < 1e-6);
    }

    #[test]
    fn ripple_delete_and_overwrite_match_ts() {
        let clips = [sample_clip("c1", 0.0, 3.0), sample_clip("c2", 3.0, 4.0)];
        let after_ripple = ripple_delete_clips(&clips, &["c1".to_string()], 30.0);
        assert_eq!(after_ripple.len(), 1);
        assert!(after_ripple[0].start_time.abs() < 1e-6);

        let middle = sample_clip("mid", 1.0, 1.0);
        let base = [sample_clip("base", 0.0, 4.0)];
        let after_overwrite = overwrite_clip_on_track(&base, middle, 30.0);
        assert_eq!(after_overwrite.len(), 3);
    }

    #[test]
    fn cubic_bezier_keyframe_eval_is_accurate() {
        let mut clip = sample_clip("c1", 0.0, 4.0);
        clip.keyframes = vec![
            Keyframe {
                id: "k1".into(),
                time: 0.0,
                property: "x".into(),
                value: 0.0,
                easing: "bezier".into(),
                bezier: Some([0.25, 0.1, 0.25, 1.0]),
                extra: Map::new(),
            },
            Keyframe {
                id: "k2".into(),
                time: 2.0,
                property: "x".into(),
                value: 100.0,
                easing: "linear".into(),
                bezier: None,
                extra: Map::new(),
            },
        ];
        let mid = evaluate_clip_at_local_time(&clip, 1.0);
        assert!(mid.x > 75.0 && mid.x < 85.0);
    }
}
