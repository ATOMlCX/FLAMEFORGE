//! Shared core data structures, project schema models, resource budgets, and error types
//! for FrameForge Lite Engine.
//!
//! All project structures mirror `src/types/project.ts` using `camelCase` JSON serialization
//! and preserve unknown fields via `#[serde(flatten)]` so engine switching never strips
//! unsupported effects, custom parameters, or newer TypeScript metadata.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use thiserror::Error;

pub const ENGINE_SCHEMA_VERSION: u32 = 1;
pub const ENGINE_PROTOCOL_VERSION: &str = "1.0.0";

#[derive(Debug, Error)]
pub enum EngineError {
    #[error("invalid argument: {0}")]
    InvalidArgument(String),
    #[error("serialization error: {0}")]
    Serialization(#[from] serde_json::Error),
    #[error("unsupported operation on target runtime: {0}")]
    Unsupported(String),
    #[error("resource budget exceeded: {0}")]
    ResourceLimit(String),
    #[error("clip not found: {0}")]
    ClipNotFound(String),
}

pub type EngineResult<T> = Result<T, EngineError>;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum EngineTarget {
    RustNative,
    RustWasm,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineCapabilities {
    pub engine_id: EngineTarget,
    pub protocol_version: String,
    pub schema_version: u32,
    pub crates: Vec<String>,
    pub supports_timeline_math: bool,
    pub supports_keyframe_eval: bool,
    pub supports_render_plan: bool,
    pub supports_effect_validation: bool,
    pub supports_audio_envelope: bool,
    pub supports_export_plan: bool,
    pub supports_wasm_threads: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum MemoryPressureLevel {
    Normal,
    Elevated,
    Critical,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceBudget {
    pub pressure: MemoryPressureLevel,
    pub max_frame_cache_entries: usize,
    pub max_frame_cache_bytes: u64,
    pub max_concurrent_tasks: usize,
    pub max_media_chunk_bytes: u64,
    pub preview_max_short_edge: u32,
    pub allow_background_tasks: bool,
}

impl ResourceBudget {
    pub fn for_pressure(pressure: MemoryPressureLevel, lite_mode: bool) -> Self {
        match (pressure, lite_mode) {
            (MemoryPressureLevel::Critical, _) => Self {
                pressure,
                max_frame_cache_entries: 4,
                max_frame_cache_bytes: 8 * 1024 * 1024,
                max_concurrent_tasks: 1,
                max_media_chunk_bytes: 2 * 1024 * 1024,
                preview_max_short_edge: 360,
                allow_background_tasks: false,
            },
            (MemoryPressureLevel::Elevated, true) => Self {
                pressure,
                max_frame_cache_entries: 8,
                max_frame_cache_bytes: 16 * 1024 * 1024,
                max_concurrent_tasks: 1,
                max_media_chunk_bytes: 4 * 1024 * 1024,
                preview_max_short_edge: 480,
                allow_background_tasks: false,
            },
            (MemoryPressureLevel::Elevated, false) => Self {
                pressure,
                max_frame_cache_entries: 12,
                max_frame_cache_bytes: 24 * 1024 * 1024,
                max_concurrent_tasks: 2,
                max_media_chunk_bytes: 4 * 1024 * 1024,
                preview_max_short_edge: 540,
                allow_background_tasks: false,
            },
            (MemoryPressureLevel::Normal, true) => Self {
                pressure,
                max_frame_cache_entries: 14,
                max_frame_cache_bytes: 28 * 1024 * 1024,
                max_concurrent_tasks: 2,
                max_media_chunk_bytes: 4 * 1024 * 1024,
                preview_max_short_edge: 540,
                allow_background_tasks: true,
            },
            (MemoryPressureLevel::Normal, false) => Self {
                pressure,
                max_frame_cache_entries: 24,
                max_frame_cache_bytes: 48 * 1024 * 1024,
                max_concurrent_tasks: 3,
                max_media_chunk_bytes: 8 * 1024 * 1024,
                preview_max_short_edge: 720,
                allow_background_tasks: true,
            },
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TransformProps {
    #[serde(default)]
    pub x: f64,
    #[serde(default)]
    pub y: f64,
    #[serde(default = "default_one")]
    pub scale_x: f64,
    #[serde(default = "default_one")]
    pub scale_y: f64,
    #[serde(default)]
    pub rotation: f64,
    #[serde(default = "default_one")]
    pub opacity: f64,
    #[serde(default)]
    pub crop_top: f64,
    #[serde(default)]
    pub crop_right: f64,
    #[serde(default)]
    pub crop_bottom: f64,
    #[serde(default)]
    pub crop_left: f64,
    #[serde(default = "default_fit_mode")]
    pub fit_mode: String,
    #[serde(default)]
    pub flip_h: bool,
    #[serde(default)]
    pub flip_v: bool,
    #[serde(default = "default_blend_mode")]
    pub blend_mode: String,
    #[serde(default = "default_mask")]
    pub mask: String,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

impl Default for TransformProps {
    fn default() -> Self {
        Self {
            x: 0.0,
            y: 0.0,
            scale_x: 1.0,
            scale_y: 1.0,
            rotation: 0.0,
            opacity: 1.0,
            crop_top: 0.0,
            crop_right: 0.0,
            crop_bottom: 0.0,
            crop_left: 0.0,
            fit_mode: default_fit_mode(),
            flip_h: false,
            flip_v: false,
            blend_mode: default_blend_mode(),
            mask: default_mask(),
            extra: Map::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ColorGrade {
    #[serde(default)]
    pub exposure: f64,
    #[serde(default)]
    pub brightness: f64,
    #[serde(default)]
    pub contrast: f64,
    #[serde(default)]
    pub saturation: f64,
    #[serde(default)]
    pub temperature: f64,
    #[serde(default)]
    pub tint: f64,
    #[serde(default)]
    pub highlights: f64,
    #[serde(default)]
    pub shadows: f64,
    #[serde(default)]
    pub whites: f64,
    #[serde(default)]
    pub blacks: f64,
    #[serde(default)]
    pub sharpness: f64,
    #[serde(default)]
    pub fade: f64,
    #[serde(default)]
    pub vignette: f64,
    #[serde(default)]
    pub hue_shift: f64,
    #[serde(default)]
    pub rgb_r: f64,
    #[serde(default)]
    pub rgb_g: f64,
    #[serde(default)]
    pub rgb_b: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preset_id: Option<String>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SpeedProps {
    #[serde(default = "default_one")]
    pub rate: f64,
    #[serde(default)]
    pub reverse: bool,
    #[serde(default)]
    pub freeze_frame_at: Option<f64>,
    #[serde(default = "default_none_str")]
    pub ramp_preset: String,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

impl Default for SpeedProps {
    fn default() -> Self {
        Self {
            rate: 1.0,
            reverse: false,
            freeze_frame_at: None,
            ramp_preset: default_none_str(),
            extra: Map::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ClipEffect {
    pub id: String,
    #[serde(rename = "type")]
    pub effect_type: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub intensity: f64,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ClipTransition {
    #[serde(rename = "type")]
    pub transition_type: String,
    pub duration: f64,
    #[serde(default = "default_hundred")]
    pub intensity: f64,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Keyframe {
    pub id: String,
    pub time: f64,
    pub property: String,
    pub value: f64,
    #[serde(default = "default_linear")]
    pub easing: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bezier: Option<[f64; 4]>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AudioProps {
    #[serde(default = "default_one")]
    pub volume: f64,
    #[serde(default)]
    pub pan: f64,
    #[serde(default)]
    pub fade_in: f64,
    #[serde(default)]
    pub fade_out: f64,
    #[serde(default)]
    pub muted: bool,
    #[serde(default)]
    pub eq_low: f64,
    #[serde(default)]
    pub eq_mid: f64,
    #[serde(default)]
    pub eq_high: f64,
    #[serde(default)]
    pub noise_reduction: f64,
    #[serde(default = "default_none_str")]
    pub audio_effect: String,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

impl Default for AudioProps {
    fn default() -> Self {
        Self {
            volume: 1.0,
            pan: 0.0,
            fade_in: 0.0,
            fade_out: 0.0,
            muted: false,
            eq_low: 0.0,
            eq_mid: 0.0,
            eq_high: 0.0,
            noise_reduction: 0.0,
            audio_effect: default_none_str(),
            extra: Map::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TimelineClip {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub media_id: Option<String>,
    pub kind: String,
    pub name: String,
    pub track_id: String,
    pub start_time: f64,
    pub duration: f64,
    pub source_in: f64,
    pub source_out: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group_id: Option<String>,
    #[serde(default)]
    pub transform: TransformProps,
    #[serde(default)]
    pub speed: SpeedProps,
    #[serde(default)]
    pub color: ColorGrade,
    #[serde(default)]
    pub effects: Vec<ClipEffect>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transition_in: Option<ClipTransition>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transition_out: Option<ClipTransition>,
    #[serde(default)]
    pub keyframes: Vec<Keyframe>,
    #[serde(default)]
    pub audio: AudioProps,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sticker: Option<Value>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TimelineTrack {
    pub id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub track_type: String,
    #[serde(default)]
    pub locked: bool,
    #[serde(default = "default_true")]
    pub visible: bool,
    #[serde(default)]
    pub muted: bool,
    #[serde(default)]
    pub solo: bool,
    #[serde(default = "default_track_height")]
    pub height: f64,
    #[serde(default)]
    pub order: i32,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CaptionSegment {
    pub id: String,
    pub start_time: f64,
    pub end_time: f64,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub words: Option<Value>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectData {
    pub id: String,
    pub name: String,
    #[serde(default = "default_fps")]
    pub fps: f64,
    #[serde(default = "default_width")]
    pub width: u32,
    #[serde(default = "default_height")]
    pub height: u32,
    #[serde(default = "default_aspect_ratio")]
    pub aspect_ratio: String,
    #[serde(default = "default_preview_quality")]
    pub preview_quality: String,
    #[serde(default = "default_bg")]
    pub background_color: String,
    #[serde(default)]
    pub tracks: Vec<TimelineTrack>,
    #[serde(default)]
    pub clips: Vec<TimelineClip>,
    #[serde(default)]
    pub beat_markers: Vec<f64>,
    #[serde(default)]
    pub captions: Vec<CaptionSegment>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub caption_style: Option<Value>,
    #[serde(default)]
    pub created_at: u64,
    #[serde(default)]
    pub updated_at: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cloud_synced_at: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub schema_version: Option<u32>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

fn default_one() -> f64 {
    1.0
}

fn default_hundred() -> f64 {
    100.0
}

fn default_true() -> bool {
    true
}

fn default_track_height() -> f64 {
    54.0
}

fn default_fps() -> f64 {
    30.0
}

fn default_width() -> u32 {
    1920
}

fn default_height() -> u32 {
    1080
}

fn default_fit_mode() -> String {
    "contain".to_string()
}

fn default_blend_mode() -> String {
    "normal".to_string()
}

fn default_mask() -> String {
    "none".to_string()
}

fn default_none_str() -> String {
    "none".to_string()
}

fn default_linear() -> String {
    "linear".to_string()
}

fn default_aspect_ratio() -> String {
    "16:9".to_string()
}

fn default_preview_quality() -> String {
    "adaptive".to_string()
}

fn default_bg() -> String {
    "#000000".to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_unknown_fields_on_project_roundtrip() {
        let json = r#"{
            "id": "proj_1",
            "name": "Demo",
            "fps": 30,
            "width": 1920,
            "height": 1080,
            "futurePluginMetadata": { "vendor": "custom", "v": 2 },
            "tracks": [],
            "clips": [],
            "beatMarkers": [0.5, 1.0],
            "captions": [],
            "createdAt": 100,
            "updatedAt": 200
        }"#;

        let parsed: ProjectData = serde_json::from_str(json).expect("valid project json");
        assert!(parsed.extra.contains_key("futurePluginMetadata"));
        let reserialized = serde_json::to_string(&parsed).expect("reserialize");
        assert!(reserialized.contains("futurePluginMetadata"));
    }

    #[test]
    fn resource_budget_scales_down_under_critical_pressure() {
        let normal = ResourceBudget::for_pressure(MemoryPressureLevel::Normal, false);
        let critical = ResourceBudget::for_pressure(MemoryPressureLevel::Critical, false);
        assert!(critical.max_frame_cache_entries < normal.max_frame_cache_entries);
        assert!(critical.max_frame_cache_bytes < normal.max_frame_cache_bytes);
        assert!(!critical.allow_background_tasks);
        assert_eq!(critical.preview_max_short_edge, 360);
    }
}
