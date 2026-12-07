#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  '.playwright-cli',
  '.aistudio',
  'dev-dist',
  'target',
  '.vite',
]);
const BINARY_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.ico',
  '.mp4',
  '.webm',
  '.mov',
  '.mp3',
  '.wav',
  '.woff',
  '.woff2',
  '.ttf',
  '.eot',
  '.pdf',
  '.zip',
  '.gz',
]);

// Read Firebase's public web client config identifier (governed by firestore.rules, not a private server secret)
let allowedPublicFirebaseApiKey = null;
const firebaseConfigPath = path.join(ROOT, 'firebase-applet-config.json');
if (fs.existsSync(firebaseConfigPath)) {
  try {
    const parsed = JSON.parse(fs.readFileSync(firebaseConfigPath, 'utf8'));
    if (typeof parsed.apiKey === 'string' && parsed.apiKey.startsWith('AIza')) {
      allowedPublicFirebaseApiKey = parsed.apiKey;
    }
  } catch {
    // ignore malformed json here; lint/build handles it
  }
}

const RULES = [
  {
    name: 'Private cryptographic key block',
    regex: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/g,
  },
  {
    name: 'GitHub personal access token',
    regex: /\b(?:ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{22,})\b/g,
  },
  {
    name: 'AWS access key ID',
    regex: /\bAKIA[0-9A-Z]{16}\b/g,
  },
  {
    name: 'OpenAI / Stripe style secret key',
    regex: /\b(?:sk-live-[A-Za-z0-9]{20,}|sk-proj-[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9]{32,})\b/g,
  },
  {
    name: 'Google / Gemini API key',
    regex: /\bAIza[0-9A-Za-z_-]{35}\b/g,
    allowMatch: (match) => Boolean(allowedPublicFirebaseApiKey && match === allowedPublicFirebaseApiKey),
  },
  {
    name: 'Forbidden VITE_ client-exposed private secret variable',
    regex: /\bVITE_(?:GEMINI_API_KEY|CLOUDFLARE_WORKER_SHARED_TOKEN|CLOUDFLARE_R2_SECRET_ACCESS_KEY|AI_BACKEND_ACCESS_TOKEN|ADMIN_API_TOKEN|FIREBASE_SERVICE_ACCOUNT_JSON)\b/g,
    ignorePaths: ['scripts/secret-scan.mjs', 'SECURITY.md', 'README.md'],
  },
  {
    name: 'Hardcoded private server secret assignment',
    regex: /\b(?:GEMINI_API_KEY|CLOUDFLARE_WORKER_SHARED_TOKEN|CLOUDFLARE_R2_SECRET_ACCESS_KEY|AI_BACKEND_ACCESS_TOKEN|ADMIN_API_TOKEN)\s*[:=]\s*["']?(?!your_|replace_|example|placeholder|process\.env)[A-Za-z0-9_\-.[\]]{16,}["']?/g,
    ignorePaths: ['.env.example', 'scripts/secret-scan.mjs', 'src/server/securityMiddleware.test.ts', 'src/server/firebaseAuth.test.ts'],
  },
];

const findings = [];
let scannedFiles = 0;

function walk(dirPath) {
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const fullPath = path.join(dirPath, entry.name);
    const relPath = path.relative(ROOT, fullPath).replaceAll('\\', '/');

    if (entry.isDirectory()) {
      walk(fullPath);
      continue;
    }

    // Warn if unignored local .env files exist in workspace root
    if (entry.name === '.env' || (entry.name.startsWith('.env.') && entry.name !== '.env.example')) {
      findings.push({
        file: relPath,
        line: 1,
        rule: 'Local .env secret file present in workspace (must stay ignored and never be committed)',
      });
      continue;
    }

    const ext = path.extname(entry.name).toLowerCase();
    if (BINARY_EXTENSIONS.has(ext)) continue;

    let content;
    try {
      const stat = fs.statSync(fullPath);
      if (stat.size > 4 * 1024 * 1024) continue;
      content = fs.readFileSync(fullPath, 'utf8');
    } catch {
      continue;
    }

    scannedFiles += 1;
    for (const rule of RULES) {
      if (rule.ignorePaths?.includes(relPath)) continue;
      rule.regex.lastIndex = 0;
      let match;
      while ((match = rule.regex.exec(content)) !== null) {
        if (rule.allowMatch?.(match[0], relPath)) continue;
        const line = content.slice(0, match.index).split('\n').length;
        findings.push({
          file: relPath,
          line,
          rule: rule.name,
        });
      }
    }
  }
}

walk(ROOT);

if (findings.length > 0) {
  console.error(`\n[secret-scan] FAILED — ${findings.length} potential secret exposure(s) found across ${scannedFiles} scanned files:\n`);
  for (const f of findings) {
    console.error(`  - ${f.file}:${f.line} -> ${f.rule}`);
  }
  console.error('\nRemove or move all secrets to server-side environment variables before committing or releasing.\n');
  process.exit(1);
}

console.log(`[secret-scan] PASS — scanned ${scannedFiles} source & build files with 0 leaked secrets.`);
process.exit(0);
