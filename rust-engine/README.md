# FrameForge Lite Engine (`rust-engine/`)

Independent, modular Rust editing engine designed to complement the FrameForge Pro TypeScript engine via native Tauri bindings and optional WebAssembly builds.

## Workspace Crates

| Crate | Purpose | WASM Compatible |
| --- | --- | --- |
| `crates/ff-core` | Shared versioned project/timeline/clip/keyframe/effect/audio schemas, `EngineError`, resource budgets | Yes |
| `crates/ff-timeline` | Deterministic frame snapping, timecode formatting, split/trim/ripple/insert/overwrite, speed ramps, cubic Bezier keyframe interpolation | Yes |
| `crates/ff-media` | Media metadata validation, frame/timebase mapping, range-bounded chunk streaming plans (avoids full-file RAM loads) | Yes |
| `crates/ff-render` | Z-ordered active frame layer graph planner, transition envelopes, pure-CPU RGBA buffer helpers | Yes |
| `crates/ff-effects` | Shared effect compatibility descriptors, parameter bounds validation, Rec.709 luma/parade/chroma analysis kernels | Yes |
| `crates/ff-audio` | Sample-accurate gain/pan/fade envelope evaluation, mute/solo track resolution, 3-band EQ math | Yes |
| `crates/ff-export` | Export resolution/bitrate planning, static-frame span detection, ETA calculation | Yes |
| `bindings/wasm` | `wasm-bindgen` bridge (`ff-wasm`) for browser/PWA WebAssembly execution | Yes (`wasm32-unknown-unknown`) |
| `bindings/native` | Native Rust facade (`ff-native`) consumed by `src-tauri/` desktop IPC commands | Native desktop |

## Dependencies & Licences

| Crate | Version | Licence | Scope |
| --- | --- | --- | --- |
| `serde` | `1.0` | MIT OR Apache-2.0 | Workspace |
| `serde_json` | `1.0` | MIT OR Apache-2.0 | Workspace |
| `thiserror` | `2.0` | MIT OR Apache-2.0 | Workspace |
| `wasm-bindgen` | `0.2` | MIT OR Apache-2.0 | `bindings/wasm` only |

## Build & Test Commands

```bash
# Run all native unit & cross-engine parity tests
cargo test --manifest-path rust-engine/Cargo.toml --workspace

# Verify WebAssembly compilation target
rustup target add wasm32-unknown-unknown
cargo check --manifest-path rust-engine/Cargo.toml --target wasm32-unknown-unknown -p ff-wasm

# Optional: build WebAssembly package into public/wasm/ for browser loading
wasm-pack build rust-engine/bindings/wasm --target web --release --out-dir ../../../public/wasm
```
