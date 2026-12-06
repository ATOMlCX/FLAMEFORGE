/**
 * FrameForge CloudBoost — Honest Provider Discovery Catalog & Configuration Generator
 *
 * Strict Honesty Rules:
 * - Never invent provider capabilities or claim free persistent GPUs exist.
 * - Clearly label every provider's availability status.
 * - Clearly note that Cloudflare Workers is lightweight job coordination only
 *   (never FFmpeg or GPU rendering) and Cloudflare R2 is storage only.
 * - Generated templates use placeholders only — never real secrets.
 */

import type {
  CloudBoostProviderId,
  CloudBoostTaskCategory,
  GuidedActionStep,
  ProviderCatalogEntry,
  ProviderConfigTemplates,
} from './types';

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
    availability: 'Available',
    officialWebsite: 'https://github.com/ATOMlCX/FLAMEFORGE',
    docsUrl: 'https://github.com/ATOMlCX/FLAMEFORGE#readme',
    summary:
      'Runs 100% on your browser and device hardware using WebCodecs, Canvas 2D, Web Audio, and local IndexedDB proxies. No account or internet needed.',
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
    gpuAvailability: 'Device browser GPU (WebGL2 / hardware decode if supported)',
    cpuAvailability: 'Local device CPU + Web Workers',
    freeTierEligibility: 'Always free (₹0 forever)',
    quotasAndRestrictions: 'Limited only by your device RAM, CPU/GPU speed, and local browser storage.',
    billingRequirement: 'None — no credit card or cloud account required.',
    isPaidOrOptInBilling: false,
    authenticationRequirement: 'None required for local editing.',
    dataRetentionPolicy: 'Media and projects stay strictly on your device in IndexedDB.',
    supportsMobileSetup: true,
    isConnectableCompute: true,
    roleNote: 'Always available baseline engine and automatic fallback whenever cloud compute is unavailable.',
  },
  {
    id: 'self_hosted_frameforge',
    name: 'Self-Hosted FrameForge Compute Server (BYOC)',
    category: 'self_hosted',
    availability: 'Available',
    officialWebsite: 'https://github.com/ATOMlCX/FLAMEFORGE',
    docsUrl: 'https://github.com/ATOMlCX/FLAMEFORGE#readme',
    summary:
      'Connect your own PC, home server, or self-hosted FrameForge Node.js + FFmpeg instance to offload proxy creation and final video rendering while keeping full ownership of your media.',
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
    gpuAvailability: 'Depends on your host machine (CPU FFmpeg by default; optional hardware encoder on your host)',
    cpuAvailability: 'Your own PC, home lab, or self-hosted server CPU',
    freeTierEligibility: 'Free on hardware you already own (₹0 software license, MIT)',
    quotasAndRestrictions: 'Controlled by your server limits (defaults: 5–25 jobs/day cap, configurable TTL cleanup).',
    billingRequirement: 'None if running on your own computer or existing server.',
    isPaidOrOptInBilling: false,
    authenticationRequirement: 'Firebase ID token, Bearer access token, or isolated session token.',
    dataRetentionPolicy: 'Temporary uploads and exports auto-expire (default 6h TTL) with 1-click deletion.',
    supportsMobileSetup: true,
    isConnectableCompute: true,
    roleNote: 'Verified working BYOC adapter using the standard FrameForge Node + FFmpeg API contract.',
  },
  {
    id: 'user_cloud_vps',
    name: 'User-Owned Cloud VPS / Docker Host (BYOC)',
    category: 'user_owned_cloud',
    availability: 'Requires manual configuration',
    officialWebsite: 'https://docs.docker.com/get-started/',
    docsUrl: 'https://github.com/ATOMlCX/FLAMEFORGE#readme',
    summary:
      'Deploy the open-source FrameForge compute backend on your own Linux VPS (such as Oracle Cloud Always Free ARM VM, Hetzner, DigitalOcean, or AWS/GCP VM) behind HTTPS, then connect its URL here.',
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
    gpuAvailability: 'CPU-only on standard free/budget VMs (no verified always-free persistent GPU tier)',
    cpuAvailability: 'User-provisioned cloud VM vCPUs (e.g., 2–4 ARM/x86 vCPUs)',
    freeTierEligibility: 'Some cloud providers offer limited Always Free CPU VMs (identity/card verification often required by provider).',
    quotasAndRestrictions: 'Bounded by your chosen VPS RAM, disk space, bandwidth, and FrameForge quota env vars.',
    billingRequirement: 'Opt-in on your own cloud account; FrameForge never enables billing automatically.',
    isPaidOrOptInBilling: true,
    authenticationRequirement: 'HTTPS reverse proxy + REQUIRE_FIREBASE_AUTH=true or Bearer token.',
    dataRetentionPolicy: 'You control the server disk and TEMP_FILE_TTL_HOURS retention.',
    supportsMobileSetup: true,
    isConnectableCompute: true,
    roleNote: 'Uses the same verified FrameForge Compute API once deployed on your HTTPS domain.',
  },
  {
    id: 'cloudflare_coordinator',
    name: 'Cloudflare Workers Job Coordinator (Metadata Only)',
    category: 'shared_service',
    availability: 'Available',
    officialWebsite: 'https://workers.cloudflare.com/',
    docsUrl: 'https://developers.cloudflare.com/workers/platform/limits/',
    summary:
      'Existing lightweight job-status coordinator (JOB_STATUS KV binding). Synchronizes small JSON job status records only — it does NOT run FFmpeg or GPU video rendering.',
    supportedWorkloads: [],
    supportsVideoRendering: false,
    gpuAvailability: 'None (CPU-only edge JS isolate, no GPU, no FFmpeg binary)',
    cpuAvailability: '10 ms CPU time per request on Workers Free',
    freeTierEligibility: 'Cloudflare Workers Free: 100,000 requests/day, 10 ms CPU/request, no credit card required.',
    quotasAndRestrictions: 'Strictly metadata/status coordination only. Cannot decode, transcode, or render video.',
    billingRequirement: 'None for Workers Free tier.',
    isPaidOrOptInBilling: false,
    authenticationRequirement: 'Server-side CLOUDFLARE_WORKER_SHARED_TOKEN environment variable (backend-only).',
    dataRetentionPolicy: 'Stores minimal JSON job status records (jobId, task, status, progress, timestamp) in KV — never raw media.',
    supportsMobileSetup: true,
    isConnectableCompute: false,
    roleNote: 'Preserved existing integration (frameforge-coordinator.jkmukesh1806.workers.dev). Coordinates job state only.',
  },
  {
    id: 'cloudflare_r2_storage',
    name: 'Cloudflare R2 Object Storage (Storage Only)',
    category: 'user_owned_cloud',
    availability: 'Requires manual configuration',
    officialWebsite: 'https://www.cloudflare.com/developer-platform/products/r2/',
    docsUrl: 'https://developers.cloudflare.com/r2/pricing/',
    summary:
      'Optional temporary object storage adapter for uploaded assets within R2’s free monthly allowance. Storage only — provides zero video rendering or transcoding.',
    supportedWorkloads: [],
    supportsVideoRendering: false,
    gpuAvailability: 'None (object storage only)',
    cpuAvailability: 'None (object storage only)',
    freeTierEligibility: '10 GB-month storage, 1M Class A ops, 10M Class B ops, ₹0 egress (Cloudflare requires a payment method to activate R2).',
    quotasAndRestrictions: 'Storage only; disabled by default unless backend R2 env vars are explicitly configured.',
    billingRequirement: 'Cloudflare requires a payment method on file to activate R2 (opt-in only).',
    isPaidOrOptInBilling: true,
    authenticationRequirement: 'Backend-only S3/R2 env variables — never entered in browser.',
    dataRetentionPolicy: 'Temporary files should use lifecycle expiry rules on your R2 bucket.',
    supportsMobileSetup: false,
    isConnectableCompute: false,
    roleNote: 'Optional storage layer only; never advertised as video rendering infrastructure.',
  },
  {
    id: 'custom_gpu_provider',
    name: 'Third-Party Paid GPU Compute (Adapter Ready)',
    category: 'third_party',
    availability: 'Unsupported',
    officialWebsite: 'https://github.com/ATOMlCX/FLAMEFORGE',
    docsUrl: 'https://github.com/ATOMlCX/FLAMEFORGE#readme',
    summary:
      'Placeholder for future user-paid third-party GPU compute adapters (such as RunPod, Modal, or custom FFmpeg GPU workers). Not enabled by default to preserve FrameForge’s ₹0 zero-budget guarantee.',
    supportedWorkloads: [],
    supportsVideoRendering: false,
    gpuAvailability: 'Paid opt-in only — no verified permanent free GPU provider is bundled',
    cpuAvailability: 'Depends on future custom adapter',
    freeTierEligibility: 'No verified permanent free GPU tier.',
    quotasAndRestrictions: 'Requires implementing a custom CloudBoostProviderAdapter and user-owned paid provider billing.',
    billingRequirement: 'Paid third-party account required (strictly opt-in; never auto-activated).',
    isPaidOrOptInBilling: true,
    authenticationRequirement: 'Provider-specific OAuth or server-side secret vault.',
    dataRetentionPolicy: 'Governed by the chosen third-party provider’s retention policy.',
    supportsMobileSetup: false,
    isConnectableCompute: false,
    roleNote: 'Honest status: adapter interface is ready in src/cloudboost/types.ts, but no unverified third-party GPU provider is faked.',
  },
];

export function getProviderCatalogEntry(id: CloudBoostProviderId): ProviderCatalogEntry {
  return (
    CLOUDBOOST_PROVIDER_CATALOG.find((p) => p.id === id) ||
    CLOUDBOOST_PROVIDER_CATALOG[0]
  );
}

/**
 * Generates clear, non-technical WHAT / WHERE / WHY / COPY / PASTE / VERIFY steps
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
        why: 'Zero cost (₹0), works offline, and your video files never leave your device.',
        howToVerify: 'Click "Run Connection Verification" in Step 7 to confirm browser WebCodecs / MediaRecorder support.',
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
        why: 'Your stronger PC or home server will run native FFmpeg for proxy creation and final rendering.',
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
        what: 'Create a .env file in the FrameForge folder using placeholder tokens you generate yourself.',
        where: 'Inside the cloned FLAMEFORGE directory on your host computer.',
        why: 'Protects your server so only authorized requests from your FrameForge editor can submit jobs, and automatically deletes temp files.',
        copyLabel: 'Copy .env template',
        copyContent: [
          'PORT=3000',
          'NODE_ENV=production',
          'TRUST_PROXY=1',
          'ALLOWED_ORIGINS=https://your-frameforge-ui.example',
          'AI_BACKEND_ACCESS_TOKEN=replace_with_long_random_token',
          'REQUIRE_FIREBASE_AUTH=false',
          'TEMP_FILE_TTL_HOURS=6',
          'FREE_CLOUD_DAILY_JOBS=10',
          'FREE_CLOUD_STORAGE_MB=512',
        ].join('\n'),
        pasteTarget: 'Paste into a new file named .env inside FLAMEFORGE and replace replace_with_long_random_token with your own random token.',
        howToVerify: 'Never commit .env to Git. Keep your random token ready to enter into FrameForge Step 7 (held in browser memory only).',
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
        howToVerify: 'You should see "FrameForge Studio server listening on http://0.0.0.0:3000". Expose over HTTPS (e.g., Cloudflare Tunnel or Caddy) if connecting from another device, or test the current server origin directly.',
        officialUrl: 'https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/',
        officialUrlLabel: 'Cloudflare Tunnel Docs (Free HTTPS)',
      },
    ];
  }

  if (providerId === 'user_cloud_vps') {
    return [
      {
        id: 'vps_1_create',
        title: '1. Provision a Linux VM on Your Chosen Cloud Provider',
        what: 'Create a lightweight Ubuntu 24.04 VM (2+ vCPU, 2+ GB RAM) with ports 80 and 443 open.',
        where: 'Your own cloud provider dashboard (e.g., Oracle Cloud, Hetzner, DigitalOcean, AWS Lightsail).',
        why: 'FrameForge cannot create cloud accounts or provision billing resources for you — you stay 100% in control of costs and limits.',
        howToVerify: 'SSH into your new VM and confirm internet connectivity.',
        officialUrl: 'https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm',
        officialUrlLabel: 'Oracle Cloud Always Free Docs',
      },
      {
        id: 'vps_2_install',
        title: '2. Install Node.js 22, Bun, FFmpeg, and Caddy (Automatic HTTPS)',
        what: 'Install required runtime tools and FFmpeg on the Ubuntu VM.',
        where: 'Inside your VM SSH terminal.',
        why: 'FFmpeg performs real video encoding and Caddy automatically provisions free Let’s Encrypt HTTPS certificates.',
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
        title: '3. Point Your Domain & Start FrameForge Compute Behind HTTPS',
        what: 'Configure Caddy reverse proxy to forward HTTPS traffic to port 3000 and set your backend .env secrets.',
        where: 'Edit /etc/caddy/Caddyfile and FLAMEFORGE/.env on your VM.',
        why: 'Remote CloudBoost connections require HTTPS and strict CORS + authentication so nobody else can use your compute.',
        copyLabel: 'Copy Caddyfile snippet',
        copyContent: `${endpointPlaceholder.replace(/^https?:\/\//, '')} {\n  reverse_proxy 127.0.0.1:3000\n}`,
        pasteTarget: 'Paste into /etc/caddy/Caddyfile (replace domain with yours), then run "sudo systemctl reload caddy" and "npm run start".',
        howToVerify: `Open ${endpointPlaceholder}/api/health or click "Run Connection Verification" in Step 7.`,
      },
    ];
  }

  if (providerId === 'cloudflare_coordinator') {
    return [
      {
        id: 'cf_1_role',
        title: '1. Verify Existing Cloudflare Workers Job Coordinator (Metadata Only)',
        what: 'Check your backend server environment variables for the optional Cloudflare Worker URL and shared token.',
        where: 'Your FrameForge server environment settings (never inside browser code or Firestore).',
        why: 'Cloudflare Workers Free coordinates lightweight job-status JSON updates in JOB_STATUS KV. It does NOT run FFmpeg or GPU rendering.',
        copyLabel: 'Copy server env template',
        copyContent: [
          'CLOUDFLARE_WORKER_COORDINATOR_URL=https://frameforge-coordinator.jkmukesh1806.workers.dev',
          'CLOUDFLARE_WORKER_SHARED_TOKEN=replace_with_worker_shared_token',
        ].join('\n'),
        pasteTarget: 'Paste into your server environment / Secrets panel (never in public chat or Git).',
        howToVerify: 'Check /api/health -> adapters.coordinator.configured === true.',
        officialUrl: 'https://developers.cloudflare.com/workers/platform/limits/',
        officialUrlLabel: 'Cloudflare Workers Free Limits',
      },
    ];
  }

  return [
    {
      id: 'generic_manual',
      title: 'Manual Provider Configuration Required',
      what: 'Review this provider’s official documentation before enabling any opt-in storage or paid infrastructure.',
      where: 'Your provider’s official dashboard.',
      why: 'FrameForge enforces a ₹0 default policy and never activates paid billing or unverified GPU providers automatically.',
      howToVerify: 'Keep Local Device or Self-Hosted FrameForge Compute selected for verified zero-budget rendering.',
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

  const envTemplate = [
    '# FrameForge CloudBoost Server Configuration (Placeholders Only — Never Commit Real Secrets)',
    'PORT=3000',
    'NODE_ENV=production',
    'TRUST_PROXY=1',
    `ALLOWED_ORIGINS=${typeof window !== 'undefined' ? window.location.origin : 'https://your-frameforge-app.example'}`,
    'REQUIRE_FIREBASE_AUTH=true',
    'FIREBASE_PROJECT_ID=replace_with_your_firebase_project_id',
    'AI_BACKEND_ACCESS_TOKEN=replace_with_generated_32_char_secret',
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
          '# 2. Start FrameForge Compute Server',
          'NODE_ENV=production node dist-server/server.mjs',
        ].join('\n')
      : [
          '# Start your self-hosted FrameForge Compute Server locally',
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
        endpointUrl: safeEndpoint,
        authMode: 'bearer_token',
        credentialsStorage: 'volatile-memory-only',
        requireExplicitUploadConsent: true,
        tempFileTtlHours: 6,
        paidFallbackAllowed: false,
      },
    },
    null,
    2
  );

  const selfHostedGuide = [
    `Provider: ${entry.name}`,
    `Endpoint: ${safeEndpoint}`,
    'Health endpoint: GET /api/health',
    'Self-test endpoint: POST /api/cloudboost/self-test',
    'Quota endpoint: GET /api/cloud/quota',
    'Cleanup endpoint: POST /api/cloud/storage/cleanup',
    'Note: Never store access tokens in Firestore, localStorage, or Git repositories.',
  ].join('\n');

  const connectionSummary = `Endpoint: ${safeEndpoint} | Category: ${entry.category} | Auth: Token in volatile memory only | Billing: ${entry.billingRequirement}`;

  return {
    envTemplate,
    deployCommands,
    configJson,
    selfHostedGuide,
    connectionSummary,
  };
}
