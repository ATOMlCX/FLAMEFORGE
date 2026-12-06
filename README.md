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
  - Local browser export (WebM/MP4 depending on browser MediaRecorder codec support) with container magic-byte and metadata verification.

### FrameForge CloudBoost — Bring Your Own Compute (Optional BYOC)
- **Smart Device Performance Detection (`src/cloudboost/deviceAssessor.ts`)**: Evaluates hardware concurrency, memory, WebGL/GPU, WebCodecs, decode benchmarks, live preview FPS, timeline latency, heap memory pressure, project complexity (simultaneous video/audio tracks and active effects/transitions), and network conditions into `High performance`, `Medium performance`, `Low performance`, or `Unknown capability`. Surfaces a non-intrusive warning on struggling devices with `Configure CloudBoost`, `Optimize local preview`, `Not now`, and `Don't show this warning again`.
- **Provider-Independent BYOC Adapters (`src/cloudboost/adapters.ts`, `providerManager.ts`)**: Connects user-owned self-hosted FrameForge Node+FFmpeg servers or user-owned cloud VPS deployments behind HTTPS via a 5-mode scheduler (`automatic`, `local`, `user_owned_cloud`, `self_hosted`, `cached_proxy`) with automatic local/cached-proxy fallback on outages, offline status, or quota exhaustion.
- **Guided 8-Step Setup Wizard (`src/components/CloudBoostWizardModal.tsx`)**: Walks users through Device Assessment, Honest Provider Discovery, 5 Setup Methods, WHAT/WHERE/WHY/COPY/PASTE/VERIFY instructions, placeholder-only configuration templates, real 9-point connection verification (`/api/cloudboost/self-test`), and completion with Pause & Resume.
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

## Deployment & Environment Configuration

See [`.env.example`](./.env.example) for all optional server-side variables:
- `PORT`: HTTP port (default `3000`).
- `REQUIRE_FIREBASE_AUTH`: Set to `"true"` in multi-user production deployments to require verified Firebase ID tokens (`Authorization: Bearer <idToken>`) on protected backend endpoints.
- `FIREBASE_PROJECT_ID`: Optional override (auto-detected from `firebase-applet-config.json` when present).
- `TRUST_PROXY`: Express reverse-proxy trust setting (`"1"`, `"loopback"`, `"false"`) used for non-spoofable rate limiting.
- `TEMP_FILE_TTL_HOURS`: Automatic expiration TTL for temporary server uploads, proxies, and render files (default `6` hours).
- `ALLOWED_ORIGINS` / `APP_URL`: Strict CORS origin allowlist for `/api/*`.
- `GEMINI_API_KEY` / `AI_BACKEND_ACCESS_TOKEN` / `AI_DAILY_USER_LIMIT` / `AI_DAILY_GLOBAL_LIMIT`: Optional server-side AI configuration and abuse ceilings.
- `CLOUDFLARE_WORKER_COORDINATOR_URL` / `CLOUDFLARE_WORKER_SHARED_TOKEN`: Optional lightweight job status coordinator (**never** used for FFmpeg rendering).

---

## Known Limitations (Honest Disclosure)

- **No Free Cloud GPU / Video Rendering Provider**: There is no genuinely free, zero-billing cloud GPU rendering service. Heavy FFmpeg server rendering runs only on your local/self-hosted Node+FFmpeg instance and is capped by free-tier quotas; otherwise FrameForge automatically renders locally in the browser.
- **Browser Codec Support**: Local browser preview & MediaRecorder export depend on the host browser's built-in codecs (H.264/MP4 and VP9/WebM are widely supported; AVI, ProRes, and some HEVC/MKV files require converting to MP4 H.264/AAC first).
- **Large Media Blobs Stay Local**: Portable `.frameforge.json` backups and Firestore cloud sync store timeline metadata and media manifests, not multi-gigabyte raw video files. Opening a restored project on another device prompts you to relink local media files in the Media bin.
- **Single-Instance In-Memory Rate Limiters & Local Disk State**: Rate limiters and daily AI quotas reset on server restart; uploaded media/job metadata persists to local temp disk (`server_state.json`) and expires automatically after `TEMP_FILE_TTL_HOURS`. Multi-instance horizontal scaling would require a shared store (e.g. Redis).
- **Desktop Installer Signing**: `.github/workflows/desktop-release.yml` produces unsigned draft installers unless code-signing certificates are configured in repository secrets.

---

## Security & Licensing

- See [`SECURITY.md`](./SECURITY.md) for authentication, ownership isolation, upload validation, and vulnerability reporting.
- See [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md) for third-party open-source notices.
- Licensed under the **MIT License** — see [`LICENSE`](./LICENSE).
