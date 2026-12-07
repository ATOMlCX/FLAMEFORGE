# FrameForge Studio — Dual Engine & Intelligent Hybrid Processing Architecture

## 1. Phase 1 Repository Audit & Engine Boundaries

FrameForge Studio operates as **one unified video editor** backed by **two complementary engines** coordinated by a **shared hybrid routing and resource management layer**.

### Existing FrameForge Pro Engine (TypeScript — Preserved Production Default)

| Module | Current Responsibility | Reusable / Shared Contract |
| --- | --- | --- |
| `src/types/project.ts` | Canonical `ProjectData`, `TimelineTrack`, `TimelineClip`, `Keyframe`, `ColorGrade`, `ClipEffect`, `ClipTransition`, `AudioProps`, `TextProps`, `StickerProps`, `CaptionSegment` | Shared JSON schema mirrored 1:1 in `rust-engine/crates/ff-core` |
| `src/engine/timebase.ts` | Frame snapping, timecode formatting, clip splitting, trimming, ripple delete, insert-with-ripple, overwrite, speed ramps | Deterministic pure math — mirrored in `rust-engine/crates/ff-timeline` |
| `src/engine/keyframes.ts` | Cubic Bezier solver, easing curves, per-property keyframe interpolation | Deterministic pure math — mirrored in `rust-engine/crates/ff-timeline` |
| `src/engine/compositor.ts` | Canvas 2D multi-layer compositing, transitions, visual effects, text/sticker/caption rendering | Browser-native Pro compositor; layer evaluation planned in `ff-render` |
| `src/engine/effectRegistry.ts` | Central catalog for Effect Preview Lab and Apply actions | Extended with engine support matrix, versioned schemas, and fallback policy |
| `src/engine/videoScopes.ts` & `scopesWorker.ts` | Real-pixel Rec.709 Luma Waveform, RGB Parade, Vectorscope, Histogram | Worker-offloaded pixel analysis; Rust SIMD/WASM pixel path planned in `ff-effects` |
| `src/engine/webCodecsExport.ts` & `localRenderEngine.ts` | Offline WebCodecs H.264/AAC + `mp4-muxer` export with `MediaRecorder` fallback and real benchmark runner | Browser-native export pipeline; export planning mirrored in `ff-export` |
| `src/engine/audio.ts` | Web Audio API waveform analysis, beat detection, live audition DSP | Browser audio stays TS; envelope/gain/EQ math mirrored in `ff-audio` |
| `src/engine/frameCache.ts` & `adaptivePreview.ts` | Bounded LRU `ImageBitmap` cache & live playback adaptive resolution | Coordinated by new shared `AdaptiveResourceManager` (`src/engine/resourceManager.ts`) |
| `src/engine/deviceCapabilityManager.ts` & `intelligentScheduler.ts` | Device tier probing, playback frame-drop telemetry, ₹0 local/cloud routing | Integrated with new `DualEngineCoordinator` (`src/engine/dualEngine.ts`) |

## 2. Two Complementary Engines

### A. FrameForge Pro Engine (TypeScript)
- **Role**: Advanced capabilities, interactive Canvas 2D/WebGPU/WebCodecs/Web Audio browser APIs, Effect Preview Lab, Video Scopes, complex multi-layer compositions.
- **Status**: Production default across Web, PWA, Mobile, and Desktop.

### B. FrameForge Lite Engine (Rust — `rust-engine/`)
- **Role**: Deterministic memory control, low-overhead timeline/keyframe/render-graph math, bounded media chunk planning, and future native/WASM pixel & audio kernels for low-end PCs, integrated GPUs, and mobile devices.
- **Distribution Targets**:
  - **Desktop (Tauri v2)**: Native Rust via `rust-engine/bindings/native` (`ff-native`), invoked through Tauri IPC commands in `src-tauri/src/lib.rs`.
  - **Web / PWA / Android Browser**: Optional lazy-loaded WebAssembly module via `rust-engine/bindings/wasm` (`ff-wasm`, built with `wasm-pack --target web`).

## 3. Shared Project Format Compatibility Strategy

- Existing projects open unchanged with zero migration friction.
- All Rust structs in `ff-core` use `#[serde(rename_all = "camelCase")]`, `#[serde(default)]`, and `#[serde(flatten)] pub extra: serde_json::Map<String, Value>` so unknown or newer TypeScript fields (such as custom effect parameters, AI metadata, or cloud sync timestamps) are preserved verbatim across engine boundaries.
- Switching between **Automatic**, **Pro**, and **Lite** modes NEVER strips unsupported effects or alters timeline data. Unsupported effects report their compatibility state and execute via their declared fallback (`ts-pro-canvas`, `ts-pro-webaudio`, or `preserve-metadata-passthrough`).

## 4. Compatibility Risks & Mitigations

| Risk | Mitigation |
| --- | --- |
| Rust crates incompatible with `wasm32-unknown-unknown` | Strict crate audit: core crates depend only on pure-Rust `serde`, `serde_json`, `thiserror` (MIT/Apache-2.0). Zero OS threads, filesystem, or native FFmpeg links inside WASM-targeted crates. |
| Serialization overhead across JS ↔ WASM boundary | Small UI interactions stay in TypeScript; Rust is routed only for batch/heavy operations or when measured latency proves an advantage. |
| Missing GPU / WebCodecs / WASM on older devices | Capability probe verifies runtime support before routing; any Rust bridge failure catches cleanly and falls back to TypeScript Pro with zero state loss. |
| Inaccurate RAM detection in browsers (Safari/Firefox/privacy-capped `deviceMemory`) | `AdaptiveResourceManager` treats `deviceMemory` as an optional hint, combines `performance.memory` (when exposed) with playback frame-drop telemetry, and never assumes exact physical RAM. |
| Build environment without Rust installed | Web/PWA/Node builds (`npm run build`, `npm test`) do not require `cargo`; Rust workspace compilation and tests run in dedicated CI jobs and local Tauri/Rust toolchains. |
