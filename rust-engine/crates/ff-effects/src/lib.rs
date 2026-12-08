//! Shared effect compatibility descriptors and Rec.709 pixel-analysis kernels
//! for FrameForge Lite Engine (100% pure Rust, WASM + native compatible).

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EffectCompatibilityEntry {
    pub id: String,
    pub version: u32,
    pub schema_recognized: bool,
    pub render_supported: bool,
    pub supported_engines: Vec<String>,
    pub fallback_behavior: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Rec709Summary {
    pub pixel_count: usize,
    pub avg_luma: f64,
    pub avg_ire: f64,
    pub avg_r: f64,
    pub avg_g: f64,
    pub avg_b: f64,
    pub clip_high_pct: f64,
    pub clip_low_pct: f64,
}

/// Computes Rec.709 luma/RGB averages and clipping percentages on an RGBA8 pixel slice.
/// Uses exact ITU-R BT.709 coefficients matching `src/engine/videoScopes.ts`.
pub fn analyze_rgba_rec709(rgba: &[u8]) -> Rec709Summary {
    let pixel_count = rgba.len() / 4;
    if pixel_count == 0 {
        return Rec709Summary {
            pixel_count: 0,
            avg_luma: 0.0,
            avg_ire: 0.0,
            avg_r: 0.0,
            avg_g: 0.0,
            avg_b: 0.0,
            clip_high_pct: 0.0,
            clip_low_pct: 0.0,
        };
    }

    let mut sum_y = 0.0_f64;
    let mut sum_r = 0.0_f64;
    let mut sum_g = 0.0_f64;
    let mut sum_b = 0.0_f64;
    let mut clip_hi = 0usize;
    let mut clip_lo = 0usize;

    for px in rgba.chunks_exact(4) {
        let r = px[0] as f64;
        let g = px[1] as f64;
        let b = px[2] as f64;
        let y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        sum_y += y;
        sum_r += r;
        sum_g += g;
        sum_b += b;
        if px[0] >= 253 || px[1] >= 253 || px[2] >= 253 {
            clip_hi += 1;
        }
        if px[0] <= 2 && px[1] <= 2 && px[2] <= 2 {
            clip_lo += 1;
        }
    }

    let n = pixel_count as f64;
    let avg_luma = sum_y / n;
    Rec709Summary {
        pixel_count,
        avg_luma,
        avg_ire: (avg_luma / 255.0) * 100.0,
        avg_r: sum_r / n,
        avg_g: sum_g / n,
        avg_b: sum_b / n,
        clip_high_pct: (clip_hi as f64 / n) * 100.0,
        clip_low_pct: (clip_lo as f64 / n) * 100.0,
    }
}

/// Lists effect descriptors whose JSON schema is recognized and preserved by Rust.
/// Pixel rendering for all effects currently executes in FrameForge Pro (`ts-pro`).
pub fn list_rust_supported_effects() -> Vec<EffectCompatibilityEntry> {
    let ids = [
        "color_adjust:manual_grade",
        "effect:vignette",
        "effect:film_grain",
        "effect:cinematic_grade",
        "transition:fade",
        "transition:dissolve",
        "transition:slide",
        "transition:wipe",
    ];
    ids.iter()
        .map(|id| EffectCompatibilityEntry {
            id: (*id).to_string(),
            version: 1,
            schema_recognized: true,
            render_supported: false,
            supported_engines: vec!["ts-pro".to_string()],
            fallback_behavior: "ts-pro-canvas".to_string(),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rec709_white_and_black_match_expected_ire() {
        let white = [255u8; 16];
        let res = analyze_rgba_rec709(&white);
        assert!((res.avg_ire - 100.0).abs() < 1e-4);
        assert!((res.clip_high_pct - 100.0).abs() < 1e-4);

        let black = [0u8, 0, 0, 255, 0, 0, 0, 255];
        let res_b = analyze_rgba_rec709(&black);
        assert!(res_b.avg_ire.abs() < 1e-4);
        assert!((res_b.clip_low_pct - 100.0).abs() < 1e-4);
    }
}
