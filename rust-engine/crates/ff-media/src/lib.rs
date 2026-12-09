//! Media metadata validation, streaming chunk planning (never loading full video files into RAM),
//! and adaptive proxy profile selection for FrameForge Lite Engine.

use ff_core::{EngineError, EngineResult, MemoryPressureLevel, ResourceBudget};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaDescriptor {
    pub id: String,
    pub mime_type: String,
    pub size_bytes: u64,
    pub duration_sec: f64,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ChunkReadPlan {
    pub total_bytes: u64,
    pub chunk_bytes: u64,
    pub chunk_count: u64,
    pub streaming_required: bool,
}

pub fn validate_media_descriptor(media: &MediaDescriptor) -> EngineResult<()> {
    if media.id.trim().is_empty() {
        return Err(EngineError::InvalidArgument("media id is empty".into()));
    }
    if media.duration_sec < 0.0 || !media.duration_sec.is_finite() {
        return Err(EngineError::InvalidArgument(
            "invalid media duration".into(),
        ));
    }
    if media.width > 16384 || media.height > 16384 {
        let msg = "media dimensions exceed 16K safety limit".to_string();
        return Err(EngineError::ResourceLimit(msg));
    }
    Ok(())
}

/// Plans bounded streaming chunks so large video files are never read wholly into RAM.
pub fn plan_media_chunk_reads(
    size_bytes: u64,
    pressure: MemoryPressureLevel,
    lite_mode: bool,
) -> ChunkReadPlan {
    let budget = ResourceBudget::for_pressure(pressure, lite_mode);
    let chunk_bytes = budget.max_media_chunk_bytes.max(512 * 1024);
    let chunk_count = if size_bytes == 0 {
        0
    } else {
        size_bytes.div_ceil(chunk_bytes)
    };
    ChunkReadPlan {
        total_bytes: size_bytes,
        chunk_bytes,
        chunk_count,
        streaming_required: size_bytes > chunk_bytes,
    }
}

/// Selects a safe proxy target short edge based on source resolution and memory pressure.
pub fn recommend_proxy_short_edge(
    source_width: u32,
    source_height: u32,
    pressure: MemoryPressureLevel,
    lite_mode: bool,
) -> Option<u32> {
    let short_edge = source_width.min(source_height);
    let budget = ResourceBudget::for_pressure(pressure, lite_mode);
    if short_edge > budget.preview_max_short_edge {
        Some(budget.preview_max_short_edge)
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn large_media_requires_bounded_streaming_chunks() {
        let plan = plan_media_chunk_reads(250 * 1024 * 1024, MemoryPressureLevel::Elevated, true);
        assert!(plan.streaming_required);
        assert_eq!(plan.chunk_bytes, 4 * 1024 * 1024);
        assert!(plan.chunk_count >= 62);
    }

    #[test]
    fn proxy_recommended_for_4k_under_lite_budget() {
        assert_eq!(
            recommend_proxy_short_edge(3840, 2160, MemoryPressureLevel::Normal, true),
            Some(540)
        );
        assert_eq!(
            recommend_proxy_short_edge(640, 360, MemoryPressureLevel::Normal, true),
            None
        );
    }
}
