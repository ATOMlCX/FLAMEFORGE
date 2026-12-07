//! Pure-Rust audio gain/pan/fade envelope evaluation and track mute/solo mixer logic.
//! Zero OS audio dependencies so it compiles identically on native desktop and wasm32.

use ff_core::{ProjectData, TimelineClip};
use ff_timeline::evaluate_keyframes;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ActiveAudioGain {
    pub clip_id: String,
    pub gain: f64,
    pub pan: f64,
    pub eq_low: f64,
    pub eq_mid: f64,
    pub eq_high: f64,
}

pub fn compute_clip_audio_gain(clip: &TimelineClip, local_time: f64) -> f64 {
    if clip.audio.muted || local_time < 0.0 || local_time > clip.duration {
        return 0.0;
    }

    let mut gain = evaluate_keyframes(&clip.keyframes, "volume", local_time, clip.audio.volume)
        .clamp(0.0, 2.0);

    if clip.audio.fade_in > 0.01 && local_time < clip.audio.fade_in {
        gain *= (local_time / clip.audio.fade_in).clamp(0.0, 1.0);
    }

    let remaining = clip.duration - local_time;
    if clip.audio.fade_out > 0.01 && remaining < clip.audio.fade_out {
        gain *= (remaining / clip.audio.fade_out).clamp(0.0, 1.0);
    }

    gain
}

pub fn evaluate_active_audio_mix(
    project: &ProjectData,
    playhead_time: f64,
) -> Vec<ActiveAudioGain> {
    let any_solo = project.tracks.iter().any(|t| t.solo);
    let mut active = Vec::new();

    for clip in &project.clips {
        if clip.kind != "audio" && clip.kind != "video" {
            continue;
        }
        if playhead_time < clip.start_time || playhead_time >= clip.start_time + clip.duration {
            continue;
        }
        let track = project.tracks.iter().find(|t| t.id == clip.track_id);
        if let Some(t) = track {
            if t.muted || (any_solo && !t.solo) {
                continue;
            }
        }
        let local_time = playhead_time - clip.start_time;
        let gain = compute_clip_audio_gain(clip, local_time);
        if gain > 1e-4 {
            active.push(ActiveAudioGain {
                clip_id: clip.id.clone(),
                gain,
                pan: clip.audio.pan.clamp(-1.0, 1.0),
                eq_low: clip.audio.eq_low,
                eq_mid: clip.audio.eq_mid,
                eq_high: clip.audio.eq_high,
            });
        }
    }

    active
}

#[cfg(test)]
mod tests {
    use super::*;
    use ff_core::{AudioProps, ColorGrade, SpeedProps, TransformProps};
    use serde_json::Map;

    #[test]
    fn audio_fade_in_and_fade_out_envelopes_scale_linearly() {
        let mut clip = TimelineClip {
            id: "a1".into(),
            media_id: Some("m1".into()),
            kind: "audio".into(),
            name: "Track".into(),
            track_id: "trk_aud_1".into(),
            start_time: 0.0,
            duration: 4.0,
            source_in: 0.0,
            source_out: 4.0,
            group_id: None,
            transform: TransformProps::default(),
            speed: SpeedProps::default(),
            color: ColorGrade::default(),
            effects: vec![],
            transition_in: None,
            transition_out: None,
            keyframes: vec![],
            audio: AudioProps {
                volume: 1.0,
                fade_in: 1.0,
                fade_out: 1.0,
                ..AudioProps::default()
            },
            text: None,
            sticker: None,
            extra: Map::new(),
        };
        assert!((compute_clip_audio_gain(&clip, 0.5) - 0.5).abs() < 1e-6);
        assert!((compute_clip_audio_gain(&clip, 2.0) - 1.0).abs() < 1e-6);
        assert!((compute_clip_audio_gain(&clip, 3.5) - 0.5).abs() < 1e-6);
        clip.audio.muted = true;
        assert_eq!(compute_clip_audio_gain(&clip, 2.0), 0.0);
    }
}
