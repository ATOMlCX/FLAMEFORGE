# FrameForge Studio

**FrameForge Studio** is an open-source, multi-platform, local-first nonlinear video editor with one shared editing engine across **Web**, **Progressive Web App (PWA)**, and **Desktop (Tauri v2)**.

It runs independently anywhere — including India — with zero VPN requirements, zero mandatory paid subscriptions, and a strict **₹0 limited-free-cloud / local-first** architecture.

---

## Implemented Capabilities

### Core Editing Engine (100% Local & Offline-Capable)
- **Multitrack Nonlinear Timeline**: Video, audio, text, and sticker tracks with frame-accurate trimming, splitting, ripple delete, insert/overwrite modes, snapping, grouping, and undo/redo history.
- **Real-Time Canvas 2D Compositor**: Transform handles, fit modes, opacity, colour grading presets + manual controls, built-in visual effects, transitions, keyframe interpolation with easing, before/after comparison split, and live captions/subtitles (with SRT import/export).
- **Audio & Voiceover**: Web Audio playback mixing, volume/fade/EQ controls, microphone voiceover recording, waveform rendering, and beat-marker detection.
- **Reliability & Project Safety**:
  - **Autosave & Crash Recovery**: Debounced IndexedDB persistence (Dexie) paired with immediate crash-recovery snapshots flushed on edits, `visibilitychange`, and `pagehide`.
  - **Portable Project Backup & Restore**: Export and restore validated `.frameforge.json` backups (with media manifest) directly from the Projects modal.
  - **Missing-Media Detection & Relinking**: Automatically detects offline/missing timeline media and lets you relink local files in place without losing cuts, effects, transitions, or keyframes.
- **Intelligent Hybrid Processing & Adaptive Mobile Preview**:
  - Evaluates hardware codec/WebCodecs/decoder capabilities (`LOW` / `MEDIUM` / `HIGH` device tiers).
  - Adaptive preview resolution (`360p` / `480p` / `540p` / `720p` / `1080p`) with hysteresis, FPS-paced mobile redraws, seeking-stall protection, RAF-coalesced scrubbing, memory-safe preloading, and background proxy caching in IndexedDB.
  - **Interactive Effect Preview Lab & Central Registry (`src/engine/effectRegistry.ts`, `src/components/EffectPreviewPanel.tsx`)**: Real-compositor live previews before applying for all video effects, transitions (2-scene playback with replay), colour filters & manual grading lab, animated typography (Heading + Subtitle + Caption sample hierarchy & backdrop switcher), graphic overlays, and Web Audio DSP effects (with real auditioning & waveform). Uses offline procedural sample scenes (zero external downloads), before/after split comparison, adaptive resolution caching, and never mutates the user's project until **Apply** is pressed.
  - **Offline WebCodecs MP4 Export & Benchmark (`src/engine/webCodecsExport.ts`, `src/engine/localRenderEngine.ts`)**: Uses browser-native hardware-preferred WebCodecs H.264 + `OfflineAudioContext` AAC + lazy-loaded MIT `mp4-muxer` for faster-than-real-time offline MP4 exports with static-frame reuse, `ImageBitmap` pre-decoding, bounded queue backpressure, measured FPS/ETA, and instant cancellation — with automatic fallback to `MediaRecorder` or Cloud FFmpeg plus a built-in side-by-side **Local Export Benchmark**.
  - **Broadcast Video Scopes (`src/engine/videoScopes.ts`, `src/engine/scopesWorker.ts`, `src/components/VideoScopesPanel.tsx`)**: Real Rec.709 pixel analysis (offloaded to a Web Worker when available) providing **Luma Waveform** (0–100 IRE & 0–255), **RGB Parade**, **Vectorscope** (Rec.709 Cb/Cr with skin-tone I-line & 75% targets), and **RGB/Luma Histogram** with tonal distribution and clipping alerts, Graded vs Original comparison, multi-scope desktop views (`2-Up` / `Quad`), and compact mobile layout.
  - **Dual-Engine Architecture & Shared Adaptive Resource Manager (`src/engine/dualEngine.ts`, `src/engine/rustBridge.ts`, `src/engine/resourceManager.ts`, `rust-engine/`)**: Coordinates **FrameForge Pro (TypeScript — production default)** alongside the independent **FrameForge Lite Rust workspace (`rust-engine/`)** targeting Tauri v2 desktop native IPC (`ff-native`) and optional WebAssembly (`ff-wasm`). Supports **Automatic**, **Pro**, and **Lite** user preferences, cross-engine effect compatibility preservation, memory-pressure cache shrinking, priority task throttling, and a non-destructive local engine benchmark (see `docs/DUAL_ENGINE_ARCHITECTURE.md`).

### FrameForge CloudBoost — Bring Your Own Compute (Optional BYOC)
- **Honest GPU, WebCodecs & Device Detection (`src/cloudboost/hardwareDetection.ts`, `deviceAssessor.ts`)**: Probes WebGL via actual context creation (`failIfMajorPerformanceCaveat: true`, renderer inspection, immediate `WEBGL_lose_context`), probes WebGPU only when `navigator.gpu` resolves a usable non-fallback adapter, and tests WebCodecs `VideoDecoder` / `VideoEncoder` separately. Explicitly distinguishes `WebGPU available`, `WebGL available`, `Hardware acceleration unknown`, and `Hardware acceleration unavailable` (never assuming `document` implies a GPU or that WebGL guarantees hardware acceleration), and refines estimates with live playback FPS and frame-drop telemetry.
- **Provider Discovery & Billing Transparency (`src/cloudboost/providerCatalog.ts`, `providerManager.ts`)**: Separates static provider documentation from live verified availability using 7 explicit states (`Available and verified`, `Documentation verified, availability unknown`, `Requires manual configuration`, `Requires payment method`, `Paid`, `Temporarily unavailable`, `Unsupported`) and classifies every entry into billing categories **A–F** with full disclosures (free processing/GPU/CPU, payment method, billing account, trial credits, auto-billing risk, quotas, storage, bandwidth, suspension conditions, official docs, and last verification date). Paid or payment-method-required providers are strictly blocked until explicitly approved by the user.
- **Guided 8-Step Setup Wizard (`src/components/CloudBoostWizardModal.tsx`)**: Walks users through Device Assessment, Provider Discovery & Billing Transparency, 5 Setup Methods, WHAT/WHERE/WHY/COPY/PASTE/VERIFY instructions, placeholder-only configuration templates, explicit paid-resource approval (where applicable), real 9-point connection verification (`/api/cloudboost/self-test`), and completion with Pause & Resume.
- **Privacy-First Controls (`Settings → Privacy & CloudBoost`)**: Original media stays on-device by default and requires explicit user upload consent before remote transfers. Access tokens are held strictly in volatile JavaScript memory (never saved to Firestore, `localStorage`, `sessionStorage`, IndexedDB, logs, or project backups) and can be revoked or disconnected with one click.

### Optional Server-Side Services (Strict ₹0 Free-Tier Limits)
- **Local/Self-Hosted FFmpeg Render & Proxy Worker**: Optional backend endpoints for resumable chunked uploads, 480p preview proxies, and FFmpeg exports verified with `ffprobe`, strictly bounded by free-tier quota ceilings and automatic local fallback.
- **Cloudflare Workers Job Coordinator (Metadata Only)**: Optional lightweight job-status coordinator (`JOB_STATUS` KV) — coordinates job state JSON only and **never** runs FFmpeg or GPU video rendering.
- **Optional Gemini AI Film Editor & Speech-to-Text**: Natural-language timeline editing plans (`/api/ai/edit`) and audio transcription (`/api/ai/transcribe`) run strictly server-side using `GEMINI_API_KEY`. All core editing works without any AI key.
- **Optional Firebase Cloud Project Sync**: Sign in with Google to sync project timelines to Firestore (`asia-south1`), governed by UID-enforced `firestore.rules`.

---

## Multi-Platform Architecture (One Shared Core)

| Platform | Distribution | Offline Local Editing | How It Runs |
| --- | --- | --- | --- |
| **Web Application** | Desktop, Tablet, Mobile browsers | Yes (IndexedDB via Dexie) | Direct URL access, no install needed |
| **Progressive Web App (PWA)** | Android, ChromeOS, macOS, Windows, iOS Safari | Yes (Workbox app-shell + IndexedDB) | Built via `vite-plugin-pwa` |
| **Desktop Application** | Windows, macOS, Linux installers | Yes (Native OS WebView + IndexedDB) | Packaged via **Tauri v2** (`src-tauri/`) |

Responsive workstation layouts adapt automatically (`src/platform/platformAdapter.ts`) for **Desktop (`>= 1024px`)**, **Tablet (`768px – 1023px`)**, and **Mobile (`< 768px`)**.

---

## Prerequisites & Local Development

### Prerequisites
- **Node.js 22+** (or 20+)
- **Bun** (repository lockfile is `bun.lock`) — or `npm` for local workflows
- **FFmpeg & ffprobe** (optional; required only for server-side media probing, proxy generation, and FFmpeg rendering)
- **Rust toolchain (`rustup` / `cargo`)** (only required when compiling native Tauri v2 desktop installers locally)

### Install & Run Development Server
```bash
cp .env.example .env
bun install --frozen-lockfile
npm run dev
```
Open `http://localhost:3000`.

### Production Build & Startup
```bash
npm run build   # Builds frontend/PWA into dist/ and Node server bundle into dist-server/server.mjs
npm start       # Runs NODE_ENV=production node dist-server/server.mjs
```

### Verification Commands (Run in CI)
```bash
npm run lint           # TypeScript typecheck
npm run lint:rules     # Validate firestore.rules via Firebase security-rules ESLint plugin
npm test               # Unit, security, upload validation, persistence, backup & rules tests
npm run build          # Production web + Node ESM server bundle
npm run security:scan  # Secret & client-bundle leak scan
```

### Desktop Packaging (Tauri v2)
```bash
npm run desktop:dev
npm run desktop:build
```
Automated Windows, macOS, and Linux builds are configured in `.github/workflows/desktop-release.yml` on `v*` tags (gated by lint, rules validation, tests, build, and secret scan).

---

## Deployment Modes & Environment Configuration

FrameForge separates three distinct backend security modes (see [`.env.example`](./.env.example)):

| Deployment Mode | How to Configure | Authentication Behaviour |
| --- | --- | --- |
| **1. Public Multi-User Production (Default for `NODE_ENV=production`)** | `NODE_ENV=production` + `FIREBASE_PROJECT_ID` (or `firebase-applet-config.json`) | **Requires verified Firebase ID tokens by default** via official Firebase Admin SDK (`firebase-admin`). **Fails closed at startup** if unconfigured. Enforces per-UID ownership across uploads, media, renders, proxies, downloads, and cleanup. |
| **2. Private Single-User Self-Hosting** | `NODE_ENV=production` + `SELF_HOSTED_SINGLE_USER="true"` + `AI_BACKEND_ACCESS_TOKEN` (24+ chars) | Requires exact Bearer token on every protected endpoint (`service:single-user` owner scope). Never grants access to Firebase users' files or admin routes. |
| **3. Local Development (`npm run dev`)** | `NODE_ENV=development` (default when running locally) | Accepts per-browser `X-FrameForge-Session` headers for local editing without requiring Firebase sign-in. **Never falls back to IP-based user identity** (requests without a valid token or session receive `401`). |

Administrative endpoints (`/api/admin/diagnostics`, `/api/admin/storage/cleanup-all`) are isolated behind a separate `ADMIN_API_TOKEN` and fail closed (`503`) when unset.

### Key Environment Variables
- `PORT`: HTTP port (default `3000`).
- `REQUIRE_FIREBASE_AUTH`: Defaults to `"true"` in `NODE_ENV=production`.
- `FIREBASE_PROJECT_ID` / `FIREBASE_SERVICE_ACCOUNT_JSON` / `FIREBASE_CHECK_REVOKED`: Official Firebase Admin SDK verification configuration.
- `SELF_HOSTED_SINGLE_USER` + `AI_BACKEND_ACCESS_TOKEN`: Explicit private single-user hosting mode (token must be 24+ chars).
- `ADMIN_API_TOKEN`: Dedicated admin-only Bearer token for `/api/admin/*` and global cleanup.
- `TRUST_PROXY`: Express reverse-proxy trust setting (`"1"`, `"loopback"`, `"false"`) used strictly for rate limiting — never user identity.
- `TEMP_FILE_TTL_HOURS`: Automatic expiration TTL for temporary server uploads, proxies, and render files (default `6` hours).
- `ALLOWED_ORIGINS` / `APP_URL`: Strict CORS origin allowlist for `/api/*`.
- `GEMINI_API_KEY` / `AI_DAILY_USER_LIMIT` / `AI_DAILY_GLOBAL_LIMIT`: Optional server-side AI configuration and abuse ceilings.
- `CLOUDFLARE_WORKER_COORDINATOR_URL` / `CLOUDFLARE_WORKER_SHARED_TOKEN`: Optional lightweight job-status coordinator (**never** used for FFmpeg or GPU rendering).

### CloudBoost Provider Billing Categories
- **Category A** (Genuinely free within documented limits): Cloudflare Workers Job Coordinator (metadata/KV coordination only — zero video rendering).
- **Category B** (Free allowance but requires a payment method): Cloudflare R2 Object Storage (storage only — zero video rendering; overages billed automatically).
- **Category C** (Promotional credits or temporary trial): Not bundled by default.
- **Category D** (Paid service): User-Provisioned Cloud VPS / Docker Host and Third-Party GPU Compute (requires explicit user paid-resource approval before connecting or routing).
- **Category E** (User-owned hardware with no provider compute charges): Local Device Processing and Self-Hosted FrameForge Compute Server on your own PC/LAN.
- **Category F** (Unknown or unverified): Flagged explicitly whenever live availability cannot be confirmed.

---

## Known Limitations (Honest Disclosure)

- **No Guaranteed Free Cloud GPU / Video Rendering Provider**: FrameForge does not bundle or advertise any guaranteed free cloud GPU provider (nor does it advertise Oracle Cloud Always Free as guaranteed for every user). Cloud VPS hosting is billed by your provider even though FrameForge software is MIT open-source.
- **Browser Hardware Detection Limits**: Privacy-hardened browsers (e.g., Firefox, Safari, some Android WebViews) mask `WEBGL_debug_renderer_info` or disable WebGPU; in those browsers FrameForge explicitly reports `Hardware acceleration unknown` and refines estimates using live playback FPS and frame-drop telemetry.
- **Browser Codec Support**: Local browser preview & MediaRecorder export depend on host browser codecs (H.264/MP4 and VP9/WebM are widely supported; AVI, ProRes, and some HEVC/MKV files require converting to MP4 H.264/AAC first).
- **Large Media Blobs Stay Local**: Portable `.frameforge.json` backups and Firestore cloud sync store timeline metadata and media manifests, not multi-gigabyte raw video files.
- **Single-Instance In-Memory Rate Limiters & Local Disk State**: Rate limiters and daily AI quotas reset on server restart; uploaded media/job metadata persists to local temp disk (`server_state.json`) and expires automatically after `TEMP_FILE_TTL_HOURS`. Multi-instance horizontal scaling requires a shared store (e.g., Redis).
- **Desktop Installer Signing**: `.github/workflows/desktop-release.yml` produces unsigned draft installers unless code-signing certificates are configured in repository secrets.

---

## Security & Licensing

- See [`SECURITY.md`](./SECURITY.md) for authentication, ownership isolation, upload validation, and vulnerability reporting.
- See [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md) for third-party open-source notices.
- Licensed under the **MIT License** — see [`LICENSE`](./LICENSE).
