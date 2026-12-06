# Security Policy — FrameForge Studio

FrameForge Studio is designed with defence-in-depth practices to protect user media, project files, and optional self-hosted AI credentials. No internet-connected system can be guaranteed unhackable; security is an ongoing engineering process of minimizing attack surface, validating all inputs, enforcing quotas, and auditing dependencies.

---

## 1. Secret Management & Key Isolation

- **Server-Only Secrets**: `GEMINI_API_KEY`, `AI_BACKEND_ACCESS_TOKEN`, `CLOUDFLARE_WORKER_SHARED_TOKEN`, and `CLOUDFLARE_R2_SECRET_ACCESS_KEY` are read **exclusively** by the Node.js backend (`server.ts`, `src/server/*`) from runtime environment variables.
- **Zero Secrets in Client Bundles**: Web bundles (`dist/`), PWA service worker caches, and Tauri desktop installers never embed private API keys.
- **Public Firebase Web Config Notice**: `firebase-applet-config.json` contains Firebase's public web project configuration identifier (intended by Google Firebase to live in client apps). Data access is enforced server-side by `firestore.rules` (requiring authenticated Firebase UID ownership checks on `/users/{userId}` and `/projects/{projectId}`), not by hiding the Firebase web config.
- **Automated Secret Scanning**: Run `npm run security:scan` (also enforced in `.github/workflows/ci.yml` and `.github/workflows/desktop-release.yml`) to scan both source files and built `dist/` bundles for accidental key leaks or forbidden `VITE_*` secret variables.

---

## 2. Backend Abuse & Quota Controls (`src/server/securityMiddleware.ts`)

| Control | Implementation |
| --- | --- |
| **Sliding-Window Rate Limiting** | Bounded-memory per-client rate limiters on `/api/*` (180/min), `/api/uploads/*` (120/min), `/api/media/generate-sample` (8/min), `/api/render` (12/15m), `/api/ai/edit` (10/min), and `/api/ai/transcribe` (6/min). |
| **Daily AI Cost/Abuse Guard** | Configurable UTC daily ceilings per client (`AI_DAILY_USER_LIMIT`, default 40) and globally (`AI_DAILY_GLOBAL_LIMIT`, default 250) on Gemini endpoints. |
| **Optional Shared Backend Access Token** | Setting `AI_BACKEND_ACCESS_TOKEN` requires `Authorization: Bearer <token>` (verified with constant-time comparison) on AI endpoints for private self-hosted deployments. |
| **Strict CORS Allowlist** | Cross-origin requests to `/api/*` are blocked (`403`) unless the `Origin` matches the host origin, `APP_URL`, `ALLOWED_ORIGINS`, local dev ports, or Tauri desktop origins (`tauri://localhost`, `https://tauri.localhost`). Wildcard `*` CORS is never used. |
| **Strict Input Validation** | AI payloads enforce bounded instruction lengths, history sizes, frame snapshot sizes, and timeline clip/track caps; upload filenames and path parameters are sanitized against traversal. |
| **Error Redaction & Security Headers** | Public API errors strip stack traces, file paths, and key patterns before returning JSON. Responses set `X-Content-Type-Options: nosniff`, `Referrer-Policy`, and `Permissions-Policy`, with `X-Powered-By` disabled. |

---

## 3. Desktop Security (Tauri v2)

- `src-tauri/tauri.conf.json` enforces a Content Security Policy (CSP) and disables `withGlobalTauri`.
- `src-tauri/capabilities/default.json` grants only `core:default` least-privilege permissions.
- Desktop releases connect to an optional self-hosted backend only when `VITE_API_BASE_URL` is configured at build time (`https://` or `http://` only; unsafe URL schemes are rejected by `resolveApiUrl`).

---

## 4. Dependency Audit Transparency

Periodic audits (`npm audit` / `bun audit`) are tracked honestly:
- Transitive advisories in optional Firebase SDK sub-dependencies (`@grpc/grpc-js` via `firebase`) and build-time dev/tooling packages (`glob`/`minimatch` via `vite-plugin-pwa`/`eslint`) do not execute inside the browser video editing engine or public Express request pipeline, and should be upgraded as upstream releases land.

---

## 5. Reporting a Vulnerability

If you discover a security issue in FrameForge Studio:
1. Do **not** open a public issue with exploit details or leaked credentials.
2. Report privately to the project maintainer via GitHub Security Advisories (once enabled on the repository) or directly to the repository owner.
3. Include reproduction steps, affected endpoint/component, and expected vs actual behavior.
