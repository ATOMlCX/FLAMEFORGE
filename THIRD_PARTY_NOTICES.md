# Third-Party Open-Source Notices

FrameForge Studio is built on permissive open-source software and avoids proprietary paid SDKs or mandatory subscriptions. Below are the primary direct dependencies and their licenses:

| Package / Tool | Purpose in FrameForge Studio | License |
| --- | --- | --- |
| **React & React DOM** | Declarative UI framework for Web, PWA, and Desktop shell | MIT |
| **Zustand** | Lightweight deterministic state management for timeline & editor state | MIT |
| **Dexie.js** | IndexedDB storage wrapper for offline-first local project & media persistence | Apache-2.0 |
| **Tailwind CSS** | Utility-first styling system for workstation, tablet, and mobile UI | MIT |
| **Lucide React** | Open-source SVG icon set | ISC |
| **Motion (Framer Motion)** | Hardware-accelerated UI animations | MIT |
| **Vite** | Frontend build tool & bundler | MIT |
| **vite-plugin-pwa (Workbox)** | Progressive Web App manifest & offline service worker generation | MIT / Apache-2.0 |
| **Express** | Optional Node.js API server for local/free-cloud media & AI proxy routes | MIT |
| **Multer** | Multipart media upload handling | MIT |
| **dotenv** | Runtime server environment variable loading | BSD-2-Clause |
| **TypeScript & tsx** | Static type checking & TypeScript execution | Apache-2.0 / MIT |
| **@google/genai** | Optional server-side Gemini API SDK (used only when `GEMINI_API_KEY` is configured) | Apache-2.0 |
| **Firebase JS SDK** | Optional Google Sign-In & Firestore project sync (free Spark tier compatible) | Apache-2.0 |
| **mp4-muxer** | Lazy-loaded pure TypeScript MP4 container muxer for offline WebCodecs H.264/AAC export | MIT |
| **Tauri v2** | Lightweight cross-platform desktop application wrapper (`src-tauri/`) | MIT / Apache-2.0 |
| **Rust `serde` & `serde_json` (`1.0`)** | Zero-bloat project schema serialization in `rust-engine/` | MIT OR Apache-2.0 |
| **Rust `thiserror` (`2.0`)** | Structured engine error types in `rust-engine/` | MIT OR Apache-2.0 |
| **Rust `wasm-bindgen` (`0.2`)** | WebAssembly JS bridge in `rust-engine/bindings/wasm` | MIT OR Apache-2.0 |
| **FFmpeg** *(system binary, optional)* | Server-side media probing, proxy transcoding, and H.264/MP4 rendering | LGPL / GPL (invoked externally via CLI subprocess) |

Full license texts for npm packages are available in `node_modules/<package>/LICENSE` after installation.
