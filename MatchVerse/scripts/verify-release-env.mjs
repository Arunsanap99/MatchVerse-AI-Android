import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

function loadDotEnv(filePath) {
  if (!existsSync(filePath)) return {};
  const out = {};
  for (const raw of readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
    out[key] = val;
  }
  return out;
}

const fileEnv = loadDotEnv(resolve(process.cwd(), '.env'));
const rawUrl = (
  process.env.EXPO_PUBLIC_ADMIN_API ||
  process.env.EXPO_PUBLIC_API_BASE_URL ||
  fileEnv.EXPO_PUBLIC_ADMIN_API ||
  fileEnv.EXPO_PUBLIC_API_BASE_URL ||
  ''
).replace(/\/+$/, '');

if (!rawUrl) {
  console.error(
    'RELEASE BUILD BLOCKED: Missing EXPO_PUBLIC_ADMIN_API (or EXPO_PUBLIC_API_BASE_URL).\n' +
      'Set it to your public HTTPS MatchVerse backend URL (e.g. https://matchverse-api.onrender.com).',
  );
  process.exit(1);
}

let parsed;
try {
  parsed = new URL(rawUrl);
} catch {
  console.error(`RELEASE BUILD BLOCKED: Invalid URL "${rawUrl}".`);
  process.exit(1);
}

const host = parsed.hostname.toLowerCase();
const isPrivateHost =
  host === 'localhost' ||
  host === '127.0.0.1' ||
  /^10\./.test(host) ||
  /^192\.168\./.test(host) ||
  /^172\.(1[6-9]|2\d|3[01])\./.test(host);

if (parsed.protocol !== 'https:' || isPrivateHost || parsed.pathname !== '/') {
  console.error(
    `RELEASE BUILD BLOCKED: EXPO_PUBLIC_ADMIN_API must be a public https:// origin with no path (got "${rawUrl}").`,
  );
  process.exit(1);
}

console.log(`Release Admin API verified: ${parsed.origin}`);
