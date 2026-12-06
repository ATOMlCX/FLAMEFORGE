# FrameForge Studio

**FrameForge Studio** is an open-source, multi-platform, local-first nonlinear video editor with a shared editing engine across **Web**, **Progressive Web App (PWA)**, and **Desktop (Tauri v2)**.

It is engineered to work independently anywhere — including India — with zero VPN requirements, zero mandatory subscriptions, and a strict **₹0 limited-free-cloud / local-first** architecture.

---

## Multi-Platform Architecture (One Shared Core)

All three distribution targets share a single TypeScript editing engine (`src/engine/`, `src/store/`, `src/types/project.ts`):

| Platform | Distribution | Offline Local Editing | How It Runs |
| --- | --- | --- | --- |
| **Web Application** | Browser (Desktop, Tablet, Mobile) | Yes (IndexedDB via Dexie) | Direct URL access, no install needed |
| **Progressive Web App (PWA)** | Installable on Android, ChromeOS, macOS, Windows, iOS Safari | Yes (Workbox app-shell + IndexedDB + auto-sync on reconnect) | Built via `vite-plugin-pwa` with in-app install button |
| **Desktop Application** | Windows (`.msi`/`.exe`), macOS (`.dmg`), Linux (`.AppImage`/`.deb`) | Yes (Native local webview + IndexedDB) | Packaged with **Tauri v2** (`src-tauri/`) via GitHub Releases |

### Why Tauri v2 Instead of Electron?

We evaluated **Tauri v2** and **Electron** for the desktop wrapper:
- **Installer size**: Tauri v2 produces ~8–15 MB installers (vs ~120–160 MB for Electron bundling Chromium + Node.js).
- **Idle RAM footprint**: Tauri v2 uses the OS native WebView (~50–80 MB idle vs ~300–450 MB for Electron), leaving maximum RAM available for multi-track video decoding, proxy caching, and local rendering.
- **Security**: Tauri v2 uses least-privilege capability manifests (`src-tauri/capabilities/default.json`) and strict CSP (`src-tauri/tauri.conf.json`).
- **Shared Core**: Tauri v2 directly bundles the same `dist/` frontend output and project format used by the Web and PWA builds.

---

## Responsive Workstation Interfaces

FrameForge Studio adapts automatically (`src/platform/platformAdapter.ts`) based on screen dimensions, orientation, and touch capability:
- **Desktop (`>= 1024px`)**: Full 3-column professional NLE layout — Tools & AI sidebar, real-time Preview Canvas, Clip Inspector, and Multitrack Timeline.
- **Tablet (`768px – 1023px`)**: Adaptive workspace with a slim docked rail and collapsible Tools / Inspector drawer so preview and timeline stay spacious.
- **Mobile (`< 768px`)**: CapCut-inspired touch-first layout — live Preview + Timeline visible together, a compact hybrid bottom toolbar with contextual clip actions (`Split`, `Delete`), horizontally scrolling editing categories, and an expandable contextual bottom sheet.

---

## Local-First & Optional AI / Free-Cloud Design

- **100% Local Core Editing**: Importing media, timeline editing, splitting, ripple delete, keyframe animation, colour grading, audio mixing, beat detection, subtitles/SRT export, and local browser video rendering work completely without any API key or cloud account.
- **Intelligent Hybrid Processing (₹0 Budget)**: Automatically detects device capabilities (`LOW` / `MEDIUM` / `HIGH`), adapts preview quality (`360p` / `480p` / `720p` / `1080p`), schedules heavy tasks safely, monitors free quotas, and falls back locally with zero paid cloud fallback.
- **Optional AI Film Editor (Server-Side Only)**: Natural-language timeline editing and speech-to-subtitle transcription run through the Express backend (`/api/ai/edit`, `/api/ai/transcribe`). `GEMINI_API_KEY` is read **strictly on the server** and is never bundled into web, PWA, or desktop builds.
- **Self-Hosted Backend for Desktop/PWA**: Desktop or static web builds can optionally point to your own backend via the public build-time variable `VITE_API_BASE_URL` (never put secret keys in `VITE_*` variables).

---

## Getting Started

### Prerequisites
- **Node.js 20+**
- **FFmpeg** (optional, required only if running server-side FFmpeg render/proxy endpoints)
- **Rust toolchain (`rustup` / `cargo`)** (only required when compiling native Tauri v2 desktop installers locally)

### Local Development (Web + Backend)
```bash
cp .env.example .env
npm install
npm run dev
```
Open `http://localhost:3000`.

### Build, Typecheck, Tests & Security Scan
```bash
npm run lint
npm test
npm run build
npm run security:scan
```

### Desktop Development & Packaging (Tauri v2)
```bash
# Requires Rust toolchain + platform Tauri system prerequisites
npm run desktop:dev
npm run desktop:build
```
Automated cross-platform desktop builds are configured in `.github/workflows/desktop-release.yml` and publish draft installers to GitHub Releases whenever a `v*` tag is pushed.

---

## Security & Licensing

- See [`SECURITY.md`](./SECURITY.md) for our backend security controls, rate limiting, secret-handling rules, and vulnerability disclosure policy.
- See [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md) for open-source library attributions and licenses.
- Licensed under the **MIT License**.
