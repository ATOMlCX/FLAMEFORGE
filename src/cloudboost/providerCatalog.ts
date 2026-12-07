/**
 * FrameForge CloudBoost — Honest Provider Discovery Catalog & Configuration Generator
 *
 * Strict Honesty & Billing Transparency Rules:
 * - Static provider documentation is strictly separated from live availability.
 * - Never claim a free GPU or free persistent cloud rendering resource unless verified live.
 * - Never advertise Oracle Cloud or any third-party cloud free tier as guaranteed for every user.
 * - Never label a paid VPS as "free" just because FrameForge's software license is MIT open-source.
 * - Never interpret a free API or metadata tier as free video/GPU rendering.
 * - Clearly disclose payment method, billing account, quotas, storage, bandwidth, and auto-billing risk.
 * - Generated templates use placeholders only — never real secrets.
 */

import {
  PROVIDER_BILLING_CATEGORY_LABELS,
  type CloudBoostProviderId,
  type CloudBoostTaskCategory,
  type GuidedActionStep,
  type ProviderCatalogEntry,
  type ProviderConfigTemplates,
} from './types';

export const CATALOG_LAST_VERIFIED_DATE = '2026-12-06';

export const TASK_CATEGORY_LABELS: Record<CloudBoostTaskCategory, string> = {
  proxy_generation: 'Proxy generation',
  video_decoding: 'Video decoding & processing',
  effects_processing: 'Effects processing',
  transitions: 'Transitions',
  color_grading: 'Color grading',
  motion_blur: 'Motion blur',
  glow_vfx: 'Glow & visual effects',
  text_animations: 'Text & title animations',
  multi_layer_compositing: 'Multi-layer compositing',
  audio_processing: 'Audio processing',
  waveform_generation: 'Waveform generation',
  thumbnail_generation: 'Thumbnail generation',
  ai_assisted_editing: 'AI-assisted editing tasks',
  final_rendering: 'Final rendering',
};

export const CLOUDBOOST_PROVIDER_CATALOG: readonly ProviderCatalogEntry[] = [
  {
    id: 'local_device',
    name: 'Local Device Processing (Built-In)',
    category: 'local_only',
    availability: 'Available and verified',
    liveVerificationSupported: true,
    requiresOfficialDashboardCheck: false,
    dashboardCheckNotice: 'Runs locally inside your browser — no external cloud dashboard required.',
    lastVerifiedDate: CATALOG_LAST_VERIFIED_DATE,
    officialWebsite: 'https://github.com/ATOMlCX/FLAMEFORGE',
    docsUrl: 'https://github.com/ATOMlCX/FLAMEFORGE#readme',
    summary:
      'Runs 100% on your own browser and device hardware using WebCodecs, Canvas 2D, Web Audio, and local IndexedDB proxies. No external account or internet required.',
    supportedWorkloads: [
      'proxy_generation',
      'video_decoding',
      'effects_processing',
      'transitions',
      'color_grading',
      'motion_blur',
      'glow_vfx',
      'text_animations',
      'multi_layer_compositing',
      'audio_processing',
      'waveform_generation',
      'thumbnail_generation',
      'final_rendering',
    ],
    supportsVideoRendering: true,
    gpuAvailability: 'Device browser GPU (probed live via WebGPU/WebGL; hardware acceleration reported honestly or UNKNOWN)',
    cpuAvailability: 'Local device CPU + Web Workers',
    freeTierEligibility: 'Category E — Your own device hardware (₹0 provider compute charges).',
    quotasAndRestrictions: 'Limited only by your device RAM, CPU/GPU speed, browser codec support, and local storage quota.',
    billingRequirement: 'None — no credit card, billing account, or cloud subscription required.',
    isPaidOrOptInBilling: false,
    billing: {
      category: 'E',
      categoryLabel: PROVIDER_BILLING_CATEGORY_LABELS.E,
      freeProcessingAvailable: 'Yes',
      freeGpuAvailable: 'Unknown',
      freeCpuAvailable: 'Yes',
      paymentMethodRequired: 'No',
      billingAccountRequired: 'No',
      trialOrPromoCredits: 'No',
      automaticBillingRisk: 'None — runs exclusively on your local device.',
      usageQuotas: 'No artificial job limits; constrained only by your device hardware.',
      storageLimitations: 'Bounded by browser IndexedDB storage quota (typically a percentage of free disk space).',
      bandwidthLimitations: 'Zero media upload or cloud egress bandwidth required.',
      suspensionAndAvailabilityConditions: 'Always available offline; browser tab memory limits apply to very large timelines.',
      officialDocsUrl: 'https://github.com/ATOMlCX/FLAMEFORGE#readme',
      lastVerifiedDate: CATALOG_LAST_VERIFIED_DATE,
    },
    authenticationRequirement: 'None required for local editing.',
    dataRetentionPolicy: 'Media and projects stay strictly on your device in IndexedDB.',
    supportsMobileSetup: true,
    isConnectableCompute: true,
    roleNote: 'Always-available baseline engine and automatic fallback whenever remote compute is unavailable.',
  },
  {
    id: 'self_hosted_frameforge',
    name: 'Self-Hosted FrameForge Compute Server (Your Own PC / LAN)',
    category: 'self_hosted',
    availability: 'Requires manual configuration',
    liveVerificationSupported: true,
    requiresOfficialDashboardCheck: false,
    dashboardCheckNotice:
      'Live availability is verified directly against your own server URL via /api/health and /api/cloudboost/self-test.',
    lastVerifiedDate: CATALOG_LAST_VERIFIED_DATE,
    officialWebsite: 'https://github.com/ATOMlCX/FLAMEFORGE',
    docsUrl: 'https://github.com/ATOMlCX/FLAMEFORGE#readme',
    summary:
      'Run the MIT open-source FrameForge Node.js + FFmpeg server on your own desktop PC, laptop, or home lab server to offload proxy generation and final video rendering.',
    supportedWorkloads: [
      'proxy_generation',
      'video_decoding',
      'effects_processing',
      'transitions',
      'color_grading',
      'text_animations',
      'multi_layer_compositing',
      'audio_processing',
      'final_rendering',
    ],
    supportsVideoRendering: true,
    gpuAvailability: 'Depends on your host hardware (CPU FFmpeg by default; hardware encoder only if configured on your host)',
    cpuAvailability: 'Your own PC or home server CPU',
    freeTierEligibility: 'Category E — User-owned hardware (no cloud provider compute fees; your own hardware/power/internet apply).',
    quotasAndRestrictions: 'Controlled by your server environment limits (default 5–25 jobs/day cap, configurable TTL cleanup).',
    billingRequirement: 'None when hosted on hardware you already own.',
    isPaidOrOptInBilling: false,
    billing: {
      category: 'E',
      categoryLabel: PROVIDER_BILLING_CATEGORY_LABELS.E,
      freeProcessingAvailable: 'Yes',
      freeGpuAvailable: 'Unknown',
      freeCpuAvailable: 'Yes',
      paymentMethodRequired: 'No',
      billingAccountRequired: 'No',
      trialOrPromoCredits: 'No',
      automaticBillingRisk: 'None from cloud billing (you own and operate the host machine).',
      usageQuotas: 'Self-configured via FREE_CLOUD_DAILY_JOBS and MAX_CONCURRENT_RENDERS.',
      storageLimitations: 'Self-configured via FREE_CLOUD_STORAGE_MB and your host disk capacity.',
      bandwidthLimitations: 'Subject to your home/office ISP or LAN bandwidth when uploading source clips.',
      suspensionAndAvailabilityConditions: 'Available only while your host machine is powered on and reachable over HTTPS or local network.',
      officialDocsUrl: 'https://github.com/ATOMlCX/FLAMEFORGE#readme',
      lastVerifiedDate: CATALOG_LAST_VERIFIED_DATE,
    },
    authenticationRequirement:
      'Firebase ID token (production default) or SELF_HOSTED_SINGLE_USER=true + AI_BACKEND_ACCESS_TOKEN for private single-user hosts.',
    dataRetentionPolicy: 'Temporary uploads and exports auto-expire (default 6h TTL) with 1-click deletion.',
    supportsMobileSetup: true,
    isConnectableCompute: true,
    roleNote: 'Verified BYOC adapter using the standard FrameForge Node + FFmpeg API contract once your server is running.',
  },
  {
    id: 'user_cloud_vps',
    name: 'User-Provisioned Cloud VPS / Docker Host (Paid BYOC)',
    category: 'user_owned_cloud',
    availability: 'Paid',
    liveVerificationSupported: true,
    requiresOfficialDashboardCheck: true,
    dashboardCheckNotice:
      'Live cloud pricing, regional capacity, and any promotional/free-tier eligibility cannot be verified by FrameForge. Check your chosen VPS provider’s official dashboard before creating a server.',
    lastVerifiedDate: CATALOG_LAST_VERIFIED_DATE,
    officialWebsite: 'https://docs.docker.com/get-started/',
    docsUrl: 'https://github.com/ATOMlCX/FLAMEFORGE#readme',
    summary:
      'Deploy the open-source FrameForge compute server on a Linux VPS you rent and manage yourself (e.g., Hetzner, DigitalOcean, Linode/Akamai, AWS, GCP, or similar). FrameForge software is free MIT open-source, but cloud VPS infrastructure is a PAID service billed by your provider.',
    supportedWorkloads: [
      'proxy_generation',
      'video_decoding',
      'effects_processing',
      'transitions',
      'color_grading',
      'text_animations',
      'multi_layer_compositing',
      'audio_processing',
      'final_rendering',
    ],
    supportsVideoRendering: true,
    gpuAvailability: 'CPU-only on standard VPS plans (GPU VMs are paid add-ons; no guaranteed free GPU tier exists)',
    cpuAvailability: 'User-rented cloud VM vCPUs (paid plan)',
    freeTierEligibility:
      'Category D (Paid service). Although some providers occasionally offer limited regional free tiers or temporary trials, availability is NOT guaranteed for all users and typically requires identity/card verification.',
    quotasAndRestrictions:
      'Bounded by your rented VM CPU/RAM/disk/egress plan and FrameForge server limits. Requires explicit paid-resource approval before connecting.',
    billingRequirement: 'Paid cloud account and payment method required by your VPS provider. FrameForge never creates infrastructure or enables billing automatically.',
    isPaidOrOptInBilling: true,
    billing: {
      category: 'D',
      categoryLabel: PROVIDER_BILLING_CATEGORY_LABELS.D,
      freeProcessingAvailable: 'No',
      freeGpuAvailable: 'No',
      freeCpuAvailable: 'No',
      paymentMethodRequired: 'Yes',
      billingAccountRequired: 'Yes',
      trialOrPromoCredits: 'No',
      automaticBillingRisk:
        'High — cloud VPS providers bill hourly/monthly and may charge egress overages unless you set hard spending alerts/caps in your provider dashboard.',
      usageQuotas: 'Determined by the VM plan you purchase; verify quotas on your provider dashboard.',
      storageLimitations: 'Bounded by your rented VPS SSD volume (plus any paid snapshot/block storage).',
      bandwidthLimitations: 'Monthly outbound transfer caps vary by provider (overage fees may apply).',
      suspensionAndAvailabilityConditions:
        'Provider may throttle, reclaim promotional capacity, or suspend instances on payment failure or acceptable-use policy violations.',
      officialDocsUrl: 'https://docs.docker.com/get-started/',
      lastVerifiedDate: CATALOG_LAST_VERIFIED_DATE,
    },
    authenticationRequirement: 'HTTPS reverse proxy + REQUIRE_FIREBASE_AUTH=true (default in production) or private single-user token.',
    dataRetentionPolicy: 'You control the server disk and TEMP_FILE_TTL_HOURS retention.',
    supportsMobileSetup: true,
    isConnectableCompute: true,
    roleNote:
      'Requires explicit user paid-resource approval. Uses the standard FrameForge Compute API once deployed by you over HTTPS.',
  },
  {
    id: 'cloudflare_coordinator',
    name: 'Cloudflare Workers Job Coordinator (Metadata Only)',
    category: 'shared_service',
    availability: 'Documentation verified, availability unknown',
    liveVerificationSupported: true,
    requiresOfficialDashboardCheck: true,
    dashboardCheckNotice:
      'Workers Free quotas and account limits are documented by Cloudflare, but real account availability must be verified in your Cloudflare dashboard (and backend /api/health).',
    lastVerifiedDate: CATALOG_LAST_VERIFIED_DATE,
    officialWebsite: 'https://workers.cloudflare.com/',
    docsUrl: 'https://developers.cloudflare.com/workers/platform/limits/',
    summary:
      'Existing lightweight job-status coordinator (JOB_STATUS KV binding). Stores small JSON job-status metadata ONLY — a free Workers API tier does NOT provide video transcoding, FFmpeg, or GPU rendering.',
    supportedWorkloads: [],
    supportsVideoRendering: false,
    gpuAvailability: 'None (edge JS isolate — zero GPU, zero FFmpeg binary)',
    cpuAvailability: 'Metadata JSON coordination only (10 ms CPU/request on Workers Free — cannot render video)',
    freeTierEligibility:
      'Category A (Metadata coordination ONLY): Cloudflare Workers Free documents 100,000 requests/day and 10 ms CPU/request with no payment method for basic Workers Free, subject to Cloudflare limits.',
    quotasAndRestrictions:
      'Strictly metadata/status coordination only. Zero video decoding, transcoding, proxy generation, or rendering.',
    billingRequirement: 'None for documented Workers Free limits (upgrading to Workers Paid is opt-in in your Cloudflare dashboard).',
    isPaidOrOptInBilling: false,
    billing: {
      category: 'A',
      categoryLabel: PROVIDER_BILLING_CATEGORY_LABELS.A,
      freeProcessingAvailable: 'No',
      freeGpuAvailable: 'No',
      freeCpuAvailable: 'No',
      paymentMethodRequired: 'No',
      billingAccountRequired: 'No',
      trialOrPromoCredits: 'No',
      automaticBillingRisk:
        'Low on Workers Free (requests fail closed with HTTP 429/limit errors when daily cap is exceeded unless you explicitly upgrade to Workers Paid).',
      usageQuotas: 'Documented Workers Free limits: 100,000 requests/day, 10 ms CPU time/request; KV Free: 100k reads/day, 1k writes/day, 1 GB storage.',
      storageLimitations: 'Workers KV Free is limited to 1 GB total key-value JSON metadata (never used for raw video files).',
      bandwidthLimitations: 'JSON metadata responses only; no media upload/download streaming.',
      suspensionAndAvailabilityConditions:
        'Daily limits reset at 00:00 UTC; requests exceeding free quotas are rejected by Cloudflare until reset. Verify live usage in Cloudflare Dashboard.',
      officialDocsUrl: 'https://developers.cloudflare.com/workers/platform/limits/',
      lastVerifiedDate: CATALOG_LAST_VERIFIED_DATE,
    },
    authenticationRequirement: 'Server-side CLOUDFLARE_WORKER_SHARED_TOKEN environment variable (backend-only).',
    dataRetentionPolicy: 'Stores minimal JSON job status records (jobId, task, status, progress, timestamp) in KV — never raw media.',
    supportsMobileSetup: true,
    isConnectableCompute: false,
    roleNote: 'Preserved existing integration (frameforge-coordinator.jkmukesh1806.workers.dev). Coordinates job state only — never a video render engine.',
  },
  {
    id: 'cloudflare_r2_storage',
    name: 'Cloudflare R2 Object Storage (Storage Only)',
    category: 'user_owned_cloud',
    availability: 'Requires payment method',
    liveVerificationSupported: false,
    requiresOfficialDashboardCheck: true,
    dashboardCheckNotice:
      'Live R2 bucket quota and billing status cannot be queried from the browser. Check your Cloudflare R2 dashboard for current storage, operations, and payment settings.',
    lastVerifiedDate: CATALOG_LAST_VERIFIED_DATE,
    officialWebsite: 'https://www.cloudflare.com/developer-platform/products/r2/',
    docsUrl: 'https://developers.cloudflare.com/r2/pricing/',
    summary:
      'Optional temporary object storage adapter for uploaded assets within Cloudflare R2’s documented monthly free allowance. Storage ONLY — provides zero video rendering or transcoding and requires a payment method to activate.',
    supportedWorkloads: [],
    supportsVideoRendering: false,
    gpuAvailability: 'None (object storage only)',
    cpuAvailability: 'None (object storage only)',
    freeTierEligibility:
      'Category B — Documented monthly free allowance (10 GB-month storage, 1M Class A ops, 10M Class B ops, zero egress fees), but Cloudflare REQUIRES a valid payment method on file to enable R2.',
    quotasAndRestrictions: 'Storage only; disabled by default unless backend R2 env vars are explicitly configured.',
    billingRequirement: 'Payment method and Cloudflare billing account required to activate R2. Usage above free allowance is billed automatically.',
    isPaidOrOptInBilling: true,
    billing: {
      category: 'B',
      categoryLabel: PROVIDER_BILLING_CATEGORY_LABELS.B,
      freeProcessingAvailable: 'No',
      freeGpuAvailable: 'No',
      freeCpuAvailable: 'No',
      paymentMethodRequired: 'Yes',
      billingAccountRequired: 'Yes',
      trialOrPromoCredits: 'No',
      automaticBillingRisk:
        'Medium-High — because a payment method is required to activate R2, exceeding 10 GB-month or free monthly operation counts triggers automatic Cloudflare overage billing.',
      usageQuotas: 'Documented free tier: 10 GB-month storage, 1,000,000 Class A operations/month, 10,000,000 Class B operations/month.',
      storageLimitations: '10 GB-month free cap; configure bucket lifecycle expiration rules to auto-delete temporary media.',
      bandwidthLimitations: 'Documented $0 egress fees, subject to Cloudflare Terms of Service.',
      suspensionAndAvailabilityConditions:
        'Requires active payment method; Cloudflare may suspend access on billing failure or ToS violations. Verify live limits in Cloudflare Dashboard.',
      officialDocsUrl: 'https://developers.cloudflare.com/r2/pricing/',
      lastVerifiedDate: CATALOG_LAST_VERIFIED_DATE,
    },
    authenticationRequirement: 'Backend-only S3/R2 env variables — never entered in browser.',
    dataRetentionPolicy: 'Temporary files should use lifecycle expiry rules on your R2 bucket.',
    supportsMobileSetup: false,
    isConnectableCompute: false,
    roleNote: 'Optional storage layer only; never advertised as video rendering infrastructure.',
  },
  {
    id: 'custom_gpu_provider',
    name: 'Third-Party Paid GPU Compute (Unsupported / Adapter Slot)',
    category: 'third_party',
    availability: 'Unsupported',
    liveVerificationSupported: false,
    requiresOfficialDashboardCheck: true,
    dashboardCheckNotice:
      'No third-party GPU compute provider is integrated or verified. Check any third-party GPU provider’s official pricing and quota dashboard independently before building a custom adapter.',
    lastVerifiedDate: CATALOG_LAST_VERIFIED_DATE,
    officialWebsite: 'https://github.com/ATOMlCX/FLAMEFORGE',
    docsUrl: 'https://github.com/ATOMlCX/FLAMEFORGE#readme',
    summary:
      'Extensibility slot for future user-implemented paid third-party GPU adapters. No permanent free GPU rendering provider is bundled or faked.',
    supportedWorkloads: [],
    supportsVideoRendering: false,
    gpuAvailability: 'Unsupported — paid opt-in only if you build a custom adapter (no verified free persistent GPU provider)',
    cpuAvailability: 'Unsupported until custom adapter is implemented',
    freeTierEligibility: 'Category D — Paid third-party GPU compute only (no verified free persistent GPU tier).',
    quotasAndRestrictions: 'Not connectable in current build; requires implementing CloudBoostProviderAdapter and user-managed paid billing.',
    billingRequirement: 'Paid third-party account and payment method required (strictly unsupported/disabled by default).',
    isPaidOrOptInBilling: true,
    billing: {
      category: 'D',
      categoryLabel: PROVIDER_BILLING_CATEGORY_LABELS.D,
      freeProcessingAvailable: 'No',
      freeGpuAvailable: 'No',
      freeCpuAvailable: 'No',
      paymentMethodRequired: 'Yes',
      billingAccountRequired: 'Yes',
      trialOrPromoCredits: 'No',
      automaticBillingRisk: 'High — third-party GPU providers bill per GPU-second/hour once enabled.',
      usageQuotas: 'Depends on third-party provider; not verified by FrameForge.',
      storageLimitations: 'Depends on third-party provider.',
      bandwidthLimitations: 'Depends on third-party provider.',
      suspensionAndAvailabilityConditions: 'Not implemented in FrameForge; GPU spot/on-demand capacity is subject to third-party availability.',
      officialDocsUrl: 'https://github.com/ATOMlCX/FLAMEFORGE#readme',
      lastVerifiedDate: CATALOG_LAST_VERIFIED_DATE,
    },
    authenticationRequirement: 'Provider-specific server-side credentials (not bundled).',
    dataRetentionPolicy: 'Governed by the chosen third-party provider’s retention policy.',
    supportsMobileSetup: false,
    isConnectableCompute: false,
    roleNote: 'Honest status: adapter interface exists in src/cloudboost/types.ts, and no unverified or fake GPU provider is advertised.',
  },
];

export function getProviderCatalogEntry(id: CloudBoostProviderId): ProviderCatalogEntry {
  return (
    CLOUDBOOST_PROVIDER_CATALOG.find((p) => p.id === id) ||
    CLOUDBOOST_PROVIDER_CATALOG[0]
  );
}

/**
 * Generates clear WHAT / WHERE / WHY / COPY / PASTE / VERIFY steps
 * grounded in FrameForge's real server scripts and official documentation.
 */
export function buildGuidedSetupSteps(
  providerId: CloudBoostProviderId,
  endpointPlaceholder = 'https://compute.yourdomain.com'
): GuidedActionStep[] {
  if (providerId === 'local_device') {
    return [
      {
        id: 'local_ready',
        title: 'Local Processing Ready',
        what: 'Keep all editing, adaptive previews, cached proxies, and exports on this device.',
        where: 'Directly inside FrameForge Studio (no external website needed).',
        why: 'Zero provider compute charges, works offline, and your video files never leave your device.',
        howToVerify: 'Click "Run Connection Verification" in Step 7 to probe real browser WebGPU/WebGL, WebCodecs, and MediaRecorder support.',
      },
    ];
  }

  if (providerId === 'self_hosted_frameforge') {
    return [
      {
        id: 'sh_1_clone',
        title: '1. Install FrameForge Compute Server on Your PC or Home Server',
        what: 'Download the open-source FrameForge repository and install dependencies on the computer that has FFmpeg.',
        where: 'Open Terminal (macOS/Linux) or PowerShell (Windows) on your host computer.',
        why: 'Your stronger PC or home server will run native FFmpeg for proxy creation and final rendering with no cloud compute bills.',
        copyLabel: 'Copy install command',
        copyContent: 'git clone https://github.com/ATOMlCX/FLAMEFORGE.git && cd FLAMEFORGE && bun install --frozen-lockfile',
        pasteTarget: 'Paste into Terminal / PowerShell on your host computer and press Enter.',
        howToVerify: 'Ensure "ffmpeg -version" prints an FFmpeg version and installation completes without errors.',
        officialUrl: 'https://github.com/ATOMlCX/FLAMEFORGE',
        officialUrlLabel: 'FrameForge GitHub Repository',
      },
      {
        id: 'sh_2_env',
        title: '2. Configure Security & Quota Environment Variables',
        what: 'Create a .env file in the FrameForge folder for private single-user hosting (or set FIREBASE_PROJECT_ID for multi-user production).',
        where: 'Inside the cloned FLAMEFORGE directory on your host computer.',
        why: 'Production mode fails closed by default. Setting SELF_HOSTED_SINGLE_USER=true with a strong 24+ char Bearer token (or Firebase Auth) secures your server.',
        copyLabel: 'Copy .env template',
        copyContent: [
          'PORT=3000',
          'NODE_ENV=production',
          'TRUST_PROXY=1',
          'ALLOWED_ORIGINS=https://your-frameforge-ui.example',
          '# Private single-user self-hosting (or set FIREBASE_PROJECT_ID for multi-user auth)',
          'SELF_HOSTED_SINGLE_USER=true',
          'AI_BACKEND_ACCESS_TOKEN=replace_with_32_char_random_token',
          'ADMIN_API_TOKEN=replace_with_separate_admin_token',
          'TEMP_FILE_TTL_HOURS=6',
          'FREE_CLOUD_DAILY_JOBS=10',
          'FREE_CLOUD_STORAGE_MB=512',
        ].join('\n'),
        pasteTarget: 'Paste into a new file named .env inside FLAMEFORGE and replace all replace_with_* placeholders with your own generated secrets.',
        howToVerify: 'Never commit .env to Git. Keep your Bearer token ready to enter into Step 7 (held in browser memory only).',
      },
      {
        id: 'sh_3_run',
        title: '3. Build and Start the Compute Server',
        what: 'Build the production Node server bundle and start it.',
        where: 'In the same Terminal / PowerShell inside the FLAMEFORGE folder.',
        why: 'Starts the verified FrameForge API endpoints (/api/health, /api/uploads, /api/render, /api/cloudboost/self-test).',
        copyLabel: 'Copy build & start command',
        copyContent: 'npm run build && npm run start',
        pasteTarget: 'Paste into Terminal on your host computer.',
        howToVerify: 'You should see "FrameForge Studio server listening on http://0.0.0.0:3000". Expose over HTTPS (e.g., Cloudflare Tunnel or Caddy) if connecting remotely.',
        officialUrl: 'https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/',
        officialUrlLabel: 'Cloudflare Tunnel Docs (HTTPS)',
      },
    ];
  }

  if (providerId === 'user_cloud_vps') {
    return [
      {
        id: 'vps_1_create',
        title: '1. Review Pricing & Provision a Paid Linux VM on Your Chosen Cloud Provider',
        what: 'Check your provider’s official pricing and spending alerts, then create an Ubuntu 24.04 VM (2+ vCPU, 2+ GB RAM) with ports 80 and 443 open.',
        where: 'Your own cloud provider dashboard (paid infrastructure billed directly by your provider).',
        why: 'Cloud VPS hosting is a paid service even though FrameForge software is free MIT open-source. FrameForge never creates cloud accounts or enables billing for you.',
        howToVerify: 'Verify billing alerts on your provider dashboard, then SSH into your new VM.',
        officialUrl: 'https://docs.docker.com/get-started/',
        officialUrlLabel: 'Docker / Linux Self-Hosting Reference',
      },
      {
        id: 'vps_2_install',
        title: '2. Install Node.js 22, Bun, FFmpeg, and Caddy (Automatic HTTPS)',
        what: 'Install required runtime tools and FFmpeg on the Ubuntu VM.',
        where: 'Inside your VM SSH terminal.',
        why: 'FFmpeg performs real CPU video encoding and Caddy automatically provisions Let’s Encrypt HTTPS certificates.',
        copyLabel: 'Copy VM setup commands',
        copyContent: [
          'sudo apt-get update && sudo apt-get install -y ffmpeg caddy git curl unzip',
          'curl -fsSL https://bun.sh/install | bash',
          'git clone https://github.com/ATOMlCX/FLAMEFORGE.git && cd FLAMEFORGE',
          '~/.bun/bin/bun install --frozen-lockfile && npm run build',
        ].join('\n'),
        pasteTarget: 'Paste into your Linux VM SSH session.',
        howToVerify: 'Run "ffmpeg -version" and confirm dist-server/server.mjs exists.',
        officialUrl: 'https://caddyserver.com/docs/quick-starts/reverse-proxy',
        officialUrlLabel: 'Caddy HTTPS Reverse Proxy Docs',
      },
      {
        id: 'vps_3_https',
        title: '3. Configure Production Auth, HTTPS Reverse Proxy & Start Server',
        what: 'Configure Caddy reverse proxy to forward HTTPS traffic to port 3000 and set REQUIRE_FIREBASE_AUTH=true + FIREBASE_PROJECT_ID (or private single-user token) in .env.',
        where: 'Edit /etc/caddy/Caddyfile and FLAMEFORGE/.env on your VM.',
        why: 'Public cloud servers require Firebase ID-token authentication by default in production and fail closed if unconfigured.',
        copyLabel: 'Copy Caddyfile snippet',
        copyContent: `${endpointPlaceholder.replace(/^https?:\/\//, '')} {\n  reverse_proxy 127.0.0.1:3000\n}`,
        pasteTarget: 'Paste into /etc/caddy/Caddyfile (replace domain with yours), then run "sudo systemctl reload caddy" and "npm run start".',
        howToVerify: `Open ${endpointPlaceholder}/api/health, check explicit paid-provider approval in Step 7, and click "Run Connection Verification".`,
      },
    ];
  }

  if (providerId === 'cloudflare_coordinator') {
    return [
      {
        id: 'cf_1_role',
        title: '1. Verify Existing Cloudflare Workers Job Coordinator (Metadata Only)',
        what: 'Check your backend server environment variables for the optional Cloudflare Worker URL and shared token, and check live quota in your Cloudflare Dashboard.',
        where: 'Your FrameForge server environment settings (never inside browser code or Firestore).',
        why: 'Cloudflare Workers Free coordinates lightweight job-status JSON updates in JOB_STATUS KV. It does NOT run FFmpeg or GPU rendering.',
        copyLabel: 'Copy server env template',
        copyContent: [
          'CLOUDFLARE_WORKER_COORDINATOR_URL=https://frameforge-coordinator.jkmukesh1806.workers.dev',
          'CLOUDFLARE_WORKER_SHARED_TOKEN=replace_with_worker_shared_token',
        ].join('\n'),
        pasteTarget: 'Paste into your server environment / Secrets panel (never in public chat or Git).',
        howToVerify: 'Check /api/health -> adapters.coordinator.configured === true and verify daily request usage in your Cloudflare Dashboard.',
        officialUrl: 'https://developers.cloudflare.com/workers/platform/limits/',
        officialUrlLabel: 'Cloudflare Workers Free Limits',
      },
    ];
  }

  return [
    {
      id: 'generic_manual',
      title: 'Check Provider Official Dashboard & Billing Terms',
      what: 'Review this provider’s official documentation, billing requirements, and quotas directly on its dashboard before enabling any storage or paid service.',
      where: 'Your provider’s official dashboard.',
      why: 'FrameForge never enables paid billing automatically and never assumes external quotas are available without live verification.',
      howToVerify: 'Keep Local Device or Self-Hosted FrameForge Compute selected for user-owned hardware processing.',
      officialUrl: getProviderCatalogEntry(providerId).docsUrl,
      officialUrlLabel: 'Official Documentation',
    },
  ];
}

/**
 * Generates copy-ready configuration templates containing strictly placeholders (never real secrets).
 */
export function generateProviderConfigTemplates(
  providerId: CloudBoostProviderId,
  endpointUrl: string
): ProviderConfigTemplates {
  const safeEndpoint = endpointUrl.trim() || 'https://compute.yourdomain.com';
  const entry = getProviderCatalogEntry(providerId);

  const authBlock =
    providerId === 'self_hosted_frameforge'
      ? [
          '# Private single-user self-hosting (requires a 24+ char secret token)',
          'SELF_HOSTED_SINGLE_USER=true',
          'AI_BACKEND_ACCESS_TOKEN=replace_with_generated_32_char_secret',
          '# Or for multi-user deployments, omit SELF_HOSTED_SINGLE_USER and set:',
          '# REQUIRE_FIREBASE_AUTH=true',
          '# FIREBASE_PROJECT_ID=replace_with_your_firebase_project_id',
        ]
      : [
          '# Public multi-user production default (fails closed if FIREBASE_PROJECT_ID is missing)',
          'REQUIRE_FIREBASE_AUTH=true',
          'FIREBASE_PROJECT_ID=replace_with_your_firebase_project_id',
          '# Optional separate admin token for /api/admin/* endpoints',
        ];

  const envTemplate = [
    '# FrameForge CloudBoost Server Configuration (Placeholders Only — Never Commit Real Secrets)',
    'PORT=3000',
    'NODE_ENV=production',
    'TRUST_PROXY=1',
    `ALLOWED_ORIGINS=${typeof window !== 'undefined' ? window.location.origin : 'https://your-frameforge-app.example'}`,
    ...authBlock,
    'ADMIN_API_TOKEN=replace_with_generated_admin_token',
    'TEMP_FILE_TTL_HOURS=6',
    'FREE_CLOUD_DAILY_JOBS=10',
    'FREE_CLOUD_STORAGE_MB=512',
    '# Optional Cloudflare Workers Coordinator (Metadata/KV Only — No FFmpeg Rendering)',
    'CLOUDFLARE_WORKER_COORDINATOR_URL=https://frameforge-coordinator.jkmukesh1806.workers.dev',
    'CLOUDFLARE_WORKER_SHARED_TOKEN=replace_with_optional_worker_token',
  ].join('\n');

  const deployCommands =
    providerId === 'user_cloud_vps'
      ? [
          '# 1. Install dependencies & build production server bundle',
          'bun install --frozen-lockfile',
          'npm run build',
          '# 2. Start FrameForge Compute Server (production auth fails closed unless configured)',
          'NODE_ENV=production node dist-server/server.mjs',
        ].join('\n')
      : [
          '# Start your self-hosted FrameForge Compute Server',
          'bun install --frozen-lockfile',
          'npm run build',
          'npm run start',
        ].join('\n');

  const configJson = JSON.stringify(
    {
      cloudBoost: {
        providerId,
        providerName: entry.name,
        category: entry.category,
        billingCategory: entry.billing.category,
        endpointUrl: safeEndpoint,
        authMode: providerId === 'user_cloud_vps' ? 'firebase_id_token' : 'bearer_token',
        credentialsStorage: 'volatile-memory-only',
        requireExplicitUploadConsent: true,
        requireExplicitPaidApproval: entry.isPaidOrOptInBilling,
        tempFileTtlHours: 6,
        paidFallbackAllowed: false,
      },
    },
    null,
    2
  );

  const selfHostedGuide = [
    `Provider: ${entry.name}`,
    `Billing Category: ${entry.billing.category} (${entry.billing.categoryLabel})`,
    `Endpoint: ${safeEndpoint}`,
    'Health endpoint: GET /api/health',
    'Self-test endpoint: POST /api/cloudboost/self-test',
    'Quota endpoint: GET /api/cloud/quota',
    'Cleanup endpoint: POST /api/cloud/storage/cleanup',
    'Admin diagnostics (ADMIN_API_TOKEN only): GET /api/admin/diagnostics',
    'Note: Never store access tokens in Firestore, localStorage, or Git repositories.',
  ].join('\n');

  const connectionSummary = `Endpoint: ${safeEndpoint} | Billing Cat ${entry.billing.category}: ${entry.billing.categoryLabel} | Auth: Token in volatile memory only`;

  return {
    envTemplate,
    deployCommands,
    configJson,
    selfHostedGuide,
    connectionSummary,
  };
}
