# Security Policy — FrameForge Studio

FrameForge Studio is built with defence-in-depth practices to protect user media, project timelines, and optional backend credentials. No internet-connected system can be guaranteed unhackable; security is an ongoing process of strict verification, least-privilege access control, bounded resources, and honest risk disclosure.

---

## 1. Authentication & Ownership Enforcement (`src/server/firebaseAuth.ts`, `server.ts`)

- **Fail-Closed Production Defaults**: When `NODE_ENV=production`, backend authentication defaults to **required** (`requireAuth = true`). On startup, `assertProductionAuthConfiguration()` aborts the server immediately unless either `FIREBASE_PROJECT_ID` (multi-user Firebase Auth) or explicit `SELF_HOSTED_SINGLE_USER="true"` with a 24+ character `AI_BACKEND_ACCESS_TOKEN` (private single-user hosting) is configured.
- **Official Firebase Admin SDK Verification**: Bearer Firebase ID tokens are verified using `firebase-admin/auth` (`getAuth().verifyIdToken`), checking cryptographic signature, issuer (`https://securetoken.google.com/<projectId>`), audience (`projectId`), expiration, subject (`uid`), and project identity, with optional revocation checks (`FIREBASE_CHECK_REVOKED="true"`). Missing, malformed, tampered, expired, or wrong-project tokens always fail closed with `401 Unauthorized`.
- **Zero IP-Based Identity**: FrameForge **never** uses a client's IP address as proof of user identity or resource ownership. Even in local development (`NODE_ENV !== 'production'`), protected routes without a valid Firebase ID token, configured single-user token, or explicit `X-FrameForge-Session` header receive `401 Unauthorized`.
- **Per-Owner Resource Isolation**: Every uploaded media file, resumable upload session, preview proxy, render job, download route, and cleanup operation is bound to the caller's verified owner ID (`uid:<firebaseUid>`, `service:single-user`, or local-dev `session:<hash>`). Cross-owner access is rejected with `403 Forbidden`.
- **Separate Administrative Endpoints**: Administrative routes (`/api/admin/diagnostics`, `/api/admin/storage/cleanup-all`) and global cleanup require a dedicated `ADMIN_API_TOKEN` via `createAdminOnlyMiddleware()` and fail closed (`503 Service Unavailable`) when unset. Ordinary user tokens and `AI_BACKEND_ACCESS_TOKEN` never grant admin privileges.
- **Firestore Security Rules**: `firestore.rules` enforces strict authenticated UID ownership on `/users/{userId}` and `/projects/{projectId}` with field-level schema validation and is verified by `npm run lint:rules` and `firestore.rules.test.ts`.

---

## 2. Upload Security & Resource Limits (`src/server/mediaValidation.ts`, `src/server/renderEngine.ts`)

- **Magic-Byte Signature Verification**: Both single-request (`/api/media/upload`) and resumable chunked uploads (`/api/uploads/*`) inspect binary file headers (MP4/MOV `ftyp`, WebM/MKV EBML, PNG, JPEG, RIFF WAV/WEBP, OGG, MP3, AAC) and verify extension-to-signature consistency before invoking `ffprobe`. Disguised HTML, SVG, XML, scripts, PDFs, ZIP archives, and ELF/PE executables are rejected and unlinked immediately.
- **Metadata Bounds Checking**: Probed media is validated for required audio/video streams and bounded to `<= 8192×8192` pixels and `<= 60` minutes.
- **Concurrency, Size & Timeout Ceilings**:
  - Route-tiered JSON limits: `2 MB` default, `6 MB` for timeline/AI edit, `16 MB` for base64 audio transcription.
  - Upload limits: `250 MB` max file size, `2 MB` max chunk size, max `4` concurrent resumable upload sessions per owner (`24` global).
  - Processing limits: max `2` concurrent server proxy transcodes, `5`-minute hard timeout on FFmpeg renders, `90`-second proxy timeout, `20`-second `ffprobe` timeout.
  - Automatic TTL expiration: abandoned upload sessions expire after 30 minutes and temporary workspace files expire automatically after `TEMP_FILE_TTL_HOURS` (default `6` hours).

---

## 3. Secret Management, CORS & Anti-Spoofing (`src/server/securityMiddleware.ts`)

- **Server-Only Secrets**: `GEMINI_API_KEY`, `AI_BACKEND_ACCESS_TOKEN`, `ADMIN_API_TOKEN`, `FIREBASE_SERVICE_ACCOUNT_JSON`, `CLOUDFLARE_WORKER_SHARED_TOKEN`, and `CLOUDFLARE_R2_SECRET_ACCESS_KEY` are read strictly on the Node.js server and never bundled into `dist/` or Tauri desktop builds.
- **Automated Secret Scanning**: `npm run security:scan` inspects source files and compiled `dist/` bundles for leaked keys or forbidden `VITE_*` secret names.
- **Anti-Spoofing Rate Limiting**: Client rate-limit keys use verified Firebase UIDs when signed in, or Express `req.ip` governed by `TRUST_PROXY` — never raw unvalidated `X-Forwarded-For` headers.
- **Strict CORS Allowlist**: Cross-origin API calls from unlisted origins receive `403 Forbidden`; wildcard `*` CORS is never used.
- **Security Headers & Error Redaction**: Responses disable `X-Powered-By`, set `X-Content-Type-Options: nosniff`, `Referrer-Policy`, and `Permissions-Policy`, and redact stack traces/paths/keys from public error messages.

---

## 3B. CloudBoost BYOC Security & Privacy (`src/cloudboost/`, `src/server/cloudBoostSecurity.ts`)

- **Volatile Memory-Only Credentials**: Provider Bearer/access tokens entered in CloudBoost are held strictly in browser JavaScript memory (`CloudBoostCredentialManager`), automatically wiped on tab close or disconnect, and **never** written to Firestore, `localStorage`, `sessionStorage`, IndexedDB, server logs, or `.frameforge.json` backups.
- **Outbound Endpoint Validation & DNS IP Guard**: `/api/cloudboost/verify-external` enforces HTTPS-only public hostnames, rejects embedded `user:pass@` URLs and cloud metadata hosts, resolves DNS records and blocks loopback/RFC1918/link-local/IPv6-ULA targets, disables automatic redirects (`redirect: 'error'`), and caps probe response size and timeouts.
- **Explicit Media Upload Permission**: Original media remains on-device by default; remote uploads require explicit user consent for the connected provider and are logged in the user-visible `Settings → Privacy & CloudBoost` dashboard with 1-click temporary-file deletion and disconnect.

---

## 4. Residual Security Risks (Honest Disclosure)

1. **Local Development Session Mode (`NODE_ENV !== 'production'`)**: Non-production local development accepts browser `sessionStorage` tokens (`X-FrameForge-Session`) for local editing without Firebase sign-in. Production builds (`NODE_ENV=production`) automatically require Firebase Auth (or explicit single-user Bearer token) and refuse to start if unconfigured.
2. **In-Memory Rate Limiters & Daily AI Quotas**: Rate-limit and daily AI quota counters live in process memory and reset on server restarts (and are per-instance if horizontally scaled).
3. **FFmpeg Native Media Decoding Surface**: Processing untrusted video files with native `ffmpeg`/`ffprobe` carries inherent parser risk; keep the host OS FFmpeg package updated and run production backends inside a least-privilege container.
4. **Upstream Dependency Advisories**: Transitive advisories in dev/build tooling or optional SDK sub-dependencies should be reviewed regularly via `bun audit` / `npm audit` and upgraded as upstream fixes ship.

---

## 5. Reporting a Vulnerability

1. Do **not** open a public GitHub issue containing exploit details or credentials.
2. Report privately to the maintainer via GitHub Security Advisories or direct owner contact.
3. Include reproduction steps, affected endpoint/component, and expected vs actual behavior.
