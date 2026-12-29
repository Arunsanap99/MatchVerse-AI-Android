import { chromium, type Browser, type BrowserContext, type Page, type Route } from 'playwright';
import { getSupabaseAdminClient } from '../../../lib/supabase.js';
import { clearPublicJobsCache } from '../../../routes/recruitment.routes.js';
import { deduplicateJobs } from '../dedup.js';
import { emitScanLog } from '../logStream.js';
import { persistJobs } from '../runner.js';
import { MASTER_SOURCE_CATALOG } from '../sourceCatalog.js';
import type { NormalizedJob, RawJobCandidate } from '../types.js';
import {
  isValidCompanyLogoUrl,
  makeFingerprint,
  stripHtml,
  validateAndNormalizeJobWithReason,
} from '../validator.js';

export const HIREDOOR_SOURCE_ID = 'hiredoor';
export const HIREDOOR_SOURCE_NAME = 'HireDoor';
export const DEFAULT_HIREDOOR_BASE_URL = 'https://hiredoor.in';

const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const ROBOTS_USER_AGENT = 'MatchVerse-Bot/0.1 (+https://matchverse-ai-android.onrender.com)';

const BLOCKED_RESOURCE_TYPES = new Set(['image', 'media', 'font']);
const BLOCKED_TRACKER_HOSTS = [
  'google-analytics.com',
  'googletagmanager.com',
  'clarity.ms',
  'mixpanel.com',
  'connect.facebook.net',
  'sentry.io',
  'doubleclick.net',
  'hotjar.com',
];

const CATEGORY_SLUGS = new Set([
  'internships',
  'freshers',
  'remote',
  'bangalore',
  'bengaluru',
  'hyderabad',
  'pune',
  'delhi',
  'mumbai',
  'chennai',
  'noida',
  'gurgaon',
  'gurugram',
  'kolkata',
  'ahmedabad',
  'full-time',
  'part-time',
  'contract',
  'freelance',
  'work-from-home',
  'hybrid',
  'onsite',
]);

const ATS_LINK_PATTERNS = [
  'docs.google.com/forms',
  'forms.gle',
  'forms.office.com',
  'typeform.com',
  'tally.so',
  'keka.com',
  'greenhouse.io',
  'lever.co',
  'workday',
  'myworkdayjobs',
  'darwinbox',
  'smartrecruiters',
  'bamboohr',
  'ashbyhq',
  'job-boards',
  'recruitee',
  'taleo',
  'zohorecruit',
  'rippling',
  'turbohire.co',
  'wellfound.com',
  'internshala.com',
  'unstop.com',
  'naukri.com',
  'linkedin.com/jobs',
  'indeed.',
];

const EXCLUDED_GOOGLE_FORM_IDS = new Set([
  '1FAIpQLSfQWc_lv_mvwR3mbksJyjCTUjiOgEFjty8N36em97v2diOP_w',
]);

const JOB_HASH_SLUG_RE = /-[a-f0-9]{4,10}$/i;
const WORKER_RECYCLE_EVERY = 8;

export type HireDoorCategory = 'Tech' | 'Non-Tech' | 'both';
export type HireDoorVertical = 'Tech' | 'Non-Tech';
export type HireDoorScanMode = 'incremental' | 'full' | 'pages';

export interface HireDoorScanOptions {
  category?: HireDoorCategory;
  mode?: HireDoorScanMode;
  limit?: number;
  maxPages?: number;
  pages?: number[];
}

export interface HireDoorConfig {
  baseUrl: string;
  email: string;
  password: string;
  dailyEnabled: boolean;
  intervalMinutes: number;
  maxJobsPerScan: number;
  maxPages: number;
  batchSize: number;
  navigationTimeoutMs: number;
  detailCooldownMs: number;
}

export interface HireDoorScanState {
  status: 'idle' | 'running' | 'stopped' | 'completed' | 'failed';
  isActive: boolean;
  scanRunId: string | null;
  category: HireDoorCategory;
  mode: HireDoorScanMode;
  startedAt: string | null;
  endedAt: string | null;
  currentStep: string;
  message: string;
  currentCategory: HireDoorVertical | null;
  currentPage: number;
  totalPagesScanned: number;
  maxPages: number;
  newUrlsFound: number;
  totalToScrape: number;
  processedCount: number;
  savedCount: number;
  updatedCount: number;
  duplicateCount: number;
  skippedNoApplyCount: number;
  errorsCount: number;
  durationMs: number;
  jobsPerMinute: number;
  stoppedAtDuplicate: boolean;
  canResume: boolean;
  remainingCount: number;
  lastError: string | null;
}

export interface HireDoorStatus {
  sourceId: string;
  baseUrl: string;
  authorized: boolean;
  unavailable?: boolean;
  credentialsConfigured: boolean;
  accountMasked: string | null;
  publishedJobs: number;
  config: {
    maxJobsPerScan: number;
    maxPages: number;
    batchSize: number;
    dailyEnabled: boolean;
    intervalMinutes: number;
  };
  dailySchedulerEnabled: boolean;
  nextDailyRunAt: string | null;
  state: HireDoorScanState;
}

interface QueuedJobTarget {
  url: string;
  category: HireDoorVertical;
}

interface ScrapedJobDetail {
  title: string;
  companyName: string;
  companyLogo?: string;
  location: string;
  workMode: string;
  jobType: string;
  salary: string;
  eligibleBatch: string;
  experience: string;
  description: string;
  responsibilities: string[];
  requirements: string[];
  tags: string[];
  postedTime: string;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const cleanEnvVal = (raw?: string) => (raw ?? '').trim().replace(/^["']+|["']+$/g, '').trim();

const parseIntEnv = (raw: string | undefined, fallback: number, min: number, max: number) => {
  const n = Number.parseInt(cleanEnvVal(raw), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
};

export function getHireDoorConfig(): HireDoorConfig {
  const rawBase = cleanEnvVal(process.env.HIREDOOR_BASE_URL) || DEFAULT_HIREDOOR_BASE_URL;
  let baseUrl = DEFAULT_HIREDOOR_BASE_URL;
  try {
    const parsed = new URL(rawBase);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      baseUrl = parsed.origin;
    }
  } catch {
    baseUrl = DEFAULT_HIREDOOR_BASE_URL;
  }

  return {
    baseUrl,
    email: cleanEnvVal(process.env.HIREDOOR_EMAIL),
    password: cleanEnvVal(process.env.HIREDOOR_PASSWORD),
    dailyEnabled: cleanEnvVal(process.env.HIREDOOR_DAILY_SCAN_ENABLED).toLowerCase() === 'true',
    intervalMinutes: parseIntEnv(process.env.HIREDOOR_SCAN_INTERVAL_MINUTES, 1440, 15, 10_080),
    maxJobsPerScan: parseIntEnv(process.env.HIREDOOR_MAX_JOBS_PER_SCAN, 150, 1, 500),
    maxPages: parseIntEnv(process.env.HIREDOOR_MAX_PAGES, 25, 1, 100),
    batchSize: parseIntEnv(process.env.HIREDOOR_BATCH_SIZE, 15, 1, 50),
    navigationTimeoutMs: 28_000,
    detailCooldownMs: 350,
  };
}

export function maskEmail(email: string): string | null {
  const trimmed = email.trim();
  if (!trimmed || !trimmed.includes('@')) return null;
  const [local, domain] = trimmed.split('@');
  if (!local || !domain) return null;
  const visible = local.length <= 2 ? local[0] : local.slice(0, 2);
  return `${visible}${'*'.repeat(Math.min(5, Math.max(2, local.length - visible.length)))}@${domain}`;
}

export function sanitizeHireDoorText(input: string | null | undefined): string {
  if (!input) return '';
  return input
    .replace(/https?:\/\/(?:www\.)?hiredoor\.in[^\s]*/gi, '')
    .replace(/\bhiredoor\.in\b/gi, '')
    .replace(/\bhire\s*door\b/gi, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function decodeSerializedJsonString(raw: string): string {
  if (!raw) return '';
  return raw
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)))
    .replace(/\\\//g, '/')
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, '\\')
    .trim();
}

export function unwrapRedirectUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  try {
    const parsed = new URL(trimmed);
    if (parsed.hostname.includes('accounts.google.com')) {
      const target = parsed.searchParams.get('continue') || parsed.searchParams.get('followup');
      if (target) return decodeURIComponent(target);
    }
  } catch {
    return trimmed;
  }
  return trimmed;
}

export function cleanApplyUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const candidate = unwrapRedirectUrl(
    decodeSerializedJsonString(raw).replace(/[\"'\\)\]>]+$/, ''),
  );
  if (!candidate) return null;
  try {
    const u = new URL(candidate);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    if (u.username || u.password || u.port) return null;
    const host = u.hostname.toLowerCase();
    if (!host.includes('.') || /(^|\.)(localhost|local|internal)$/i.test(host)) return null;
    if (host.includes('hiredoor')) return null;
    if (host.includes('whatsapp.com') && u.pathname.includes('/channel/')) return null;
    if (host.includes('linkedin.com') && u.pathname.startsWith('/company/')) return null;
    for (const badFormId of EXCLUDED_GOOGLE_FORM_IDS) {
      if (u.href.includes(badFormId)) return null;
    }
    return u.href;
  } catch {
    return null;
  }
}

export function extractDirectApplyLinkFromHtml(html: string): string | null {
  if (!html) return null;

  const patterns = [
    /\\*"applicationLink\\*"\s*:\s*\\*"((?:\\.|[^"\\])*?)\\*"/i,
    /\\*"(?:externalApplyUrl|directApplyUrl|applyUrl|externalUrl)\\*"\s*:\s*\\*"((?:\\.|[^"\\])*?)\\*"/i,
  ];
  for (const re of patterns) {
    const m = re.exec(html);
    if (m?.[1]) {
      const clean = cleanApplyUrl(m[1]);
      if (clean) return clean;
    }
  }

  const gFormMatch = /https?:\/\/(?:docs\.google\.com\/forms\/d\/[A-Za-z0-9_/-]+|forms\.gle\/[A-Za-z0-9_-]+)/i.exec(
    html,
  );
  if (gFormMatch?.[0]) {
    const clean = cleanApplyUrl(gFormMatch[0]);
    if (clean) return clean;
  }
  return null;
}

export function isValidHireDoorJobUrl(rawUrl: string, baseUrl = DEFAULT_HIREDOOR_BASE_URL): boolean {
  try {
    const baseOrigin = new URL(baseUrl).origin;
    const u = new URL(rawUrl, baseOrigin);
    if (u.origin !== baseOrigin) return false;
    const match = /^\/jobs\/([a-z0-9_-]+)\/?$/i.exec(u.pathname);
    if (!match) return false;
    const slug = match[1].toLowerCase();
    if (CATEGORY_SLUGS.has(slug) || CATEGORY_SLUGS.has(slug.replace(/-jobs$/, ''))) return false;
    if (slug.startsWith('jobs-in-')) return false;
    return JOB_HASH_SLUG_RE.test(slug);
  } catch {
    return false;
  }
}

export function normalizeHireDoorJobUrl(rawUrl: string, baseUrl = DEFAULT_HIREDOOR_BASE_URL): string | null {
  if (!isValidHireDoorJobUrl(rawUrl, baseUrl)) return null;
  const baseOrigin = new URL(baseUrl).origin;
  const u = new URL(rawUrl, baseOrigin);
  u.search = '';
  u.hash = '';
  u.pathname = u.pathname.replace(/\/+$/, '').toLowerCase();
  return u.href;
}

export function extractHireDoorJobLinksFromHtml(html: string, baseUrl = DEFAULT_HIREDOOR_BASE_URL): string[] {
  if (!html) return [];
  const baseOrigin = new URL(baseUrl).origin;
  const seen = new Set<string>();
  const results: string[] = [];
  const re = /(?:href=["']|(?<=[\s"'\\]))((?:https?:\/\/(?:www\.)?hiredoor\.in)?\/jobs\/[a-z0-9_-]+)/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html)) !== null) {
    const normalized = normalizeHireDoorJobUrl(match[1], baseOrigin);
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized);
      results.push(normalized);
    }
  }
  return results;
}

export function parseRelativePostedAt(raw: string | null | undefined, now = new Date()): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().toLowerCase();
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed) && !Number.isNaN(Date.parse(trimmed))) {
    return new Date(trimmed).toISOString();
  }
  const m = /^(\d+)\s*(mo|m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days|w|week|weeks|month|months|y|year|years)\b/i.exec(
    trimmed,
  );
  if (!m) return null;
  const amount = Number.parseInt(m[1], 10);
  if (!Number.isFinite(amount) || amount < 0) return null;
  const unit = m[2];
  let offsetMs = 0;
  if (unit === 'mo' || unit.startsWith('month')) offsetMs = amount * 30 * 86_400_000;
  else if (unit === 'm' || unit.startsWith('min')) offsetMs = amount * 60_000;
  else if (unit.startsWith('h')) offsetMs = amount * 3_600_000;
  else if (unit.startsWith('d')) offsetMs = amount * 86_400_000;
  else if (unit.startsWith('w')) offsetMs = amount * 7 * 86_400_000;
  else if (unit.startsWith('y')) offsetMs = amount * 365 * 86_400_000;
  return new Date(now.getTime() - offsetMs).toISOString();
}

export function isHireDoorRobotsAllowed(robotsTxt: string, path: string): boolean {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const lines = robotsTxt.split(/\r?\n/);
  let inWildcard = false;
  let rulesStarted = false;
  let matchedDisallow = '';
  let matchedAllow = '';

  for (const raw of lines) {
    const line = raw.split('#')[0].trim();
    if (!line) continue;
    if (/^user-agent:/i.test(line)) {
      if (rulesStarted) inWildcard = false;
      rulesStarted = false;
      const agent = line.slice(line.indexOf(':') + 1).trim().toLowerCase();
      if (agent === '*' || agent === 'matchverse-bot') inWildcard = true;
      continue;
    }
    if (!inWildcard) continue;
    if (/^disallow:/i.test(line)) {
      rulesStarted = true;
      const rule = line.slice(line.indexOf(':') + 1).trim();
      if (rule && normalizedPath.startsWith(rule) && rule.length > matchedDisallow.length) {
        matchedDisallow = rule;
      }
    } else if (/^allow:/i.test(line)) {
      rulesStarted = true;
      const rule = line.slice(line.indexOf(':') + 1).trim();
      if (rule && normalizedPath.startsWith(rule) && rule.length > matchedAllow.length) {
        matchedAllow = rule;
      }
    }
  }
  if (!matchedDisallow) return true;
  return matchedAllow.length >= matchedDisallow.length;
}

function detectAntiBotChallenge(status: number, html: string): string | null {
  if (status === 429) return 'HTTP 429 rate limited by HireDoor';
  if (/cf-browser-verification|challenges\.cloudflare\.com|attention required/i.test(html)) {
    return 'Cloudflare / anti-bot challenge detected — aborting without bypass';
  }
  if (/g-recaptcha|hcaptcha|turnstile|verify you are human/i.test(html)) {
    return 'CAPTCHA challenge detected — aborting without bypass';
  }
  return null;
}

export function extractHireDoorSlug(rawUrl: string): string {
  try {
    const u = new URL(rawUrl, DEFAULT_HIREDOOR_BASE_URL);
    const m = /^\/jobs\/([a-z0-9_-]+)\/?$/i.exec(u.pathname);
    return m ? m[1].toLowerCase() : rawUrl.replace(/\/+$/, '').toLowerCase();
  } catch {
    return rawUrl.replace(/\/+$/, '').toLowerCase();
  }
}

export function mapHireDoorDetailToCandidate(
  detail: ScrapedJobDetail,
  jobUrl: string,
  vertical: HireDoorVertical,
  applyUrl: string,
  now = new Date(),
): RawJobCandidate {
  const title = sanitizeHireDoorText(detail.title);
  const companyName = sanitizeHireDoorText(detail.companyName) || 'Unknown Company';
  const rawLocation = sanitizeHireDoorText(detail.location);
  const workMode = sanitizeHireDoorText(detail.workMode);
  const remote = /remote/i.test(`${workMode} ${rawLocation} ${title}`);
  const location = rawLocation || (remote ? 'Remote' : 'India');
  const country = /\bindia\b|bengaluru|bangalore|hyderabad|pune|mumbai|delhi|noida|gurgaon|gurugram|chennai|kolkata/i.test(
    location,
  )
    ? 'India'
    : null;

  const sections: string[] = [];
  const mainDesc = sanitizeHireDoorText(stripHtml(detail.description));
  if (mainDesc) sections.push(mainDesc);
  const cleanResp = detail.responsibilities.map(sanitizeHireDoorText).filter(Boolean);
  if (cleanResp.length) sections.push(`Responsibilities:\n- ${cleanResp.join('\n- ')}`);
  const cleanReq = detail.requirements.map(sanitizeHireDoorText).filter(Boolean);
  if (cleanReq.length) sections.push(`Requirements:\n- ${cleanReq.join('\n- ')}`);

  const skills = Array.from(
    new Set(
      [vertical, ...detail.tags.map(sanitizeHireDoorText)].map((s) => s.trim()).filter((s) => s.length >= 2 && s.length <= 40),
    ),
  ).slice(0, 30);

  const experienceLevel = sanitizeHireDoorText(detail.experience || detail.eligibleBatch) || null;
  const salaryText = sanitizeHireDoorText(detail.salary) || null;
  const employmentType = sanitizeHireDoorText(detail.jobType) || 'Full-time';
  const postedAt = parseRelativePostedAt(detail.postedTime, now) ?? now.toISOString();

  return {
    sourceId: HIREDOOR_SOURCE_ID,
    externalId: extractHireDoorSlug(jobUrl),
    companyName,
    companyLogoUrl: isValidCompanyLogoUrl(detail.companyLogo) ? detail.companyLogo.trim() : null,
    title,
    location,
    country,
    remote,
    employmentType,
    experienceLevel,
    salaryText,
    descriptionText: sections.join('\n\n').slice(0, 12_000) || null,
    applyUrl,
    skills,
    postedAt,
    expiresAt: null,
  };
}

// ── Shared runtime state & resume queue ───────────────────────────────────────
let activeRun: Promise<void> | null = null;
let stopRequested = false;
let resumeQueue: QueuedJobTarget[] = [];
let resumeMeta: { category: HireDoorCategory; mode: HireDoorScanMode; maxPages: number } | null = null;

const scanState: HireDoorScanState = {
  status: 'idle',
  isActive: false,
  scanRunId: null,
  category: 'both',
  mode: 'incremental',
  startedAt: null,
  endedAt: null,
  currentStep: 'Idle',
  message: 'Ready to scan HireDoor.',
  currentCategory: null,
  currentPage: 0,
  totalPagesScanned: 0,
  maxPages: getHireDoorConfig().maxPages,
  newUrlsFound: 0,
  totalToScrape: 0,
  processedCount: 0,
  savedCount: 0,
  updatedCount: 0,
  duplicateCount: 0,
  skippedNoApplyCount: 0,
  errorsCount: 0,
  durationMs: 0,
  jobsPerMinute: 0,
  stoppedAtDuplicate: false,
  canResume: false,
  remainingCount: 0,
  lastError: null,
};

function log(level: 'info' | 'warn' | 'error', message: string, patch?: Partial<HireDoorScanState>) {
  if (patch) Object.assign(scanState, patch);
  emitScanLog({
    sourceId: HIREDOOR_SOURCE_ID,
    sourceName: HIREDOOR_SOURCE_NAME,
    scanRunId: scanState.scanRunId,
    level,
    message,
  });
}

function updateThroughput(startedMs: number) {
  const durationMs = Math.max(1, Date.now() - startedMs);
  scanState.durationMs = durationMs;
  scanState.jobsPerMinute =
    scanState.processedCount > 0 ? Math.round((scanState.processedCount / (durationMs / 60_000)) * 10) / 10 : 0;
}

async function launchChromium(): Promise<Browser> {
  const baseArgs = [
    '--disable-background-networking',
    '--disable-extensions',
    '--disable-dev-shm-usage',
    '--disable-gpu',
  ];
  if (process.platform === 'linux' && process.env.RENDER_GIT_COMMIT) {
    const sparticuz = (await import('@sparticuz/chromium')).default;
    sparticuz.setGraphicsMode = false;
    return chromium.launch({
      headless: true,
      executablePath: await sparticuz.executablePath(),
      args: [...baseArgs, '--no-zygote'],
      timeout: 60_000,
    });
  }
  return chromium.launch({
    headless: true,
    args: baseArgs,
    timeout: 45_000,
  });
}

async function installFastRouteFilter(context: BrowserContext) {
  await context.route('**/*', (route: Route) => {
    const req = route.request();
    const type = req.resourceType();
    if (BLOCKED_RESOURCE_TYPES.has(type)) {
      return route.abort().catch(() => { });
    }
    const url = req.url().toLowerCase();
    if (BLOCKED_TRACKER_HOSTS.some((h) => url.includes(h))) {
      return route.abort().catch(() => { });
    }
    return route.continue().catch(() => { });
  });
}

async function installApplyHook(page: Page) {
  await page.addInitScript(() => {
    const win = window as unknown as { __mvCapturedApplyUrl: string | null };
    win.__mvCapturedApplyUrl = null;
    const origOpen = window.open.bind(window);
    window.open = function (url?: string | URL, target?: string, features?: string) {
      if (url) win.__mvCapturedApplyUrl = String(url);
      return origOpen(url, target, features);
    };
  });
}

async function verifyRobots(baseUrl: string): Promise<void> {
  try {
    const res = await fetch(`${baseUrl}/robots.txt`, {
      headers: { 'User-Agent': ROBOTS_USER_AGENT },
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) return;
    const text = await res.text();
    for (const path of ['/login', '/jobs', '/non-tech']) {
      if (!isHireDoorRobotsAllowed(text, path)) {
        throw new Error(`HireDoor robots.txt disallows automated access to ${path}`);
      }
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('robots.txt disallows')) throw err;
    log('warn', `Could not verify robots.txt (${err instanceof Error ? err.message : String(err)}); continuing conservatively.`);
  }
}

async function ensureHireDoorSourceRegistered(): Promise<void> {
  const admin = getSupabaseAdminClient();
  if (!admin) return;
  const entry = MASTER_SOURCE_CATALOG.find((s) => s.id === HIREDOOR_SOURCE_ID);
  await admin.from('job_sources').upsert(
    {
      id: HIREDOOR_SOURCE_ID,
      name: entry?.name || HIREDOOR_SOURCE_NAME,
      kind: 'aggregator_api',
      enabled: true,
      requires_key: true,
    },
    { onConflict: 'id', ignoreDuplicates: true },
  );
}

async function loadExistingHireDoorKeys(): Promise<{ fingerprints: Set<string>; sourceUrls: Set<string> }> {
  const admin = getSupabaseAdminClient();
  const fingerprints = new Set<string>();
  const sourceUrls = new Set<string>();
  if (!admin) return { fingerprints, sourceUrls };

  const pageSize = 500;
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await admin
      .from('jobs')
      .select('fingerprint, sources')
      .eq('source_id', HIREDOOR_SOURCE_ID)
      .range(offset, offset + pageSize - 1);
    if (error || !data?.length) break;
    for (const row of data) {
      if (typeof row.fingerprint === 'string') fingerprints.add(row.fingerprint);
      if (Array.isArray(row.sources)) {
        for (const ref of row.sources as Array<{ sourceId?: string; externalId?: string }>) {
          if (ref?.sourceId === HIREDOOR_SOURCE_ID && typeof ref.externalId === 'string') {
            sourceUrls.add(ref.externalId.replace(/\/+$/, '').toLowerCase());
          }
        }
      }
    }
    if (data.length < pageSize) break;
  }
  return { fingerprints, sourceUrls };
}

function isKnownJobUrl(url: string, existing: { fingerprints: Set<string>; sourceUrls: Set<string> }): boolean {
  const norm = url.replace(/\/+$/, '').toLowerCase();
  const slug = extractHireDoorSlug(url);
  if (existing.sourceUrls.has(norm) || existing.sourceUrls.has(slug)) return true;
  if (existing.fingerprints.has(makeFingerprint(HIREDOOR_SOURCE_ID, url, slug))) return true;
  return existing.fingerprints.has(makeFingerprint(HIREDOOR_SOURCE_ID, url, url));
}

async function loginToHireDoor(page: Page, cfg: HireDoorConfig): Promise<boolean> {
  if (!cfg.email || !cfg.password) {
    log('warn', 'HIREDOOR_EMAIL / HIREDOOR_PASSWORD not set in backend .env; using public access only.');
    return false;
  }

  const masked = maskEmail(cfg.email) ?? '[account]';
  const maxAttempts = 2;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let loginApiError: { status: number; message: string } | null = null;
    const onAuthResponse = (res: import('playwright').Response) => {
      if (!/\/api\/auth\/login\b/i.test(res.url())) return;
      if (res.status() >= 400) {
        void res
          .json()
          .then((body: unknown) => {
            const msg =
              body && typeof body === 'object' && 'error' in body && typeof (body as { error?: unknown }).error === 'string'
                ? (body as { error: string }).error
                : `HTTP ${res.status()}`;
            loginApiError = { status: res.status(), message: msg };
          })
          .catch(() => {
            loginApiError = { status: res.status(), message: `HTTP ${res.status()}` };
          });
      }
    };
    page.on('response', onAuthResponse);

    try {
      log('info', `Authenticating at ${cfg.baseUrl}/login (attempt ${attempt}/${maxAttempts}, account: ${masked})`, {
        currentStep: 'Logging in to HireDoor',
      });
      const response = await page.goto(`${cfg.baseUrl}/login`, {
        waitUntil: 'domcontentloaded',
        timeout: cfg.navigationTimeoutMs,
      });
      const html = await page.content().catch(() => '');
      const challenge = detectAntiBotChallenge(response?.status() ?? 200, html);
      if (challenge) throw new Error(challenge);

      await sleep(1_200);

      // Switch to Sign in tab if tabs exist
      await page
        .evaluate(() => {
          const candidates = Array.from(document.querySelectorAll('button, [role="tab"]'));
          const tab = candidates.find(
            (el) => el instanceof HTMLElement && el.innerText.trim().toLowerCase() === 'sign in' && el.getAttribute('type') === 'button',
          );
          if (tab instanceof HTMLElement) tab.click();
        })
        .catch(() => { });
      await sleep(400);

      const emailInput = page.locator('input[type="email"]').first();
      const passInput = page.locator('input[type="password"]').first();
      await emailInput.waitFor({ state: 'visible', timeout: 15_000 });
      await emailInput.fill(cfg.email);
      await passInput.fill(cfg.password);

      // Scope submit button to the actual password form (header also has a "Login" submit button)
      const form = passInput.locator('xpath=ancestor::form[1]');
      const submitBtn = form.locator('button[type="submit"]').first();

      await Promise.all([
        submitBtn.count().then((n) => (n > 0 ? submitBtn.click() : passInput.press('Enter'))),
        page.waitForURL((u) => !/\/login\b/i.test(u.pathname), { timeout: 15_000 }).catch(() => { }),
      ]);

      await sleep(1_200);

      const currentUrl = page.url();
      const cookies = await page.context().cookies(cfg.baseUrl);
      const hasSessionCookie = cookies.some((c) => /hd_session|session|token|auth/i.test(c.name));
      const leftLogin = !/\/login\b/i.test(currentUrl);

      if (leftLogin || hasSessionCookie) {
        log('info', `Authenticated HireDoor session established for ${masked}.`);
        return true;
      }

      if (loginApiError) {
        const errInfo = loginApiError as { status: number; message: string };
        const msg = `HireDoor login rejected (HTTP ${errInfo.status}): ${errInfo.message.slice(0, 220)}`;
        log('error', msg);
        scanState.lastError = msg;
        if (errInfo.status === 401 || errInfo.status === 403) {
          log('warn', 'Skipping login retry for 401/403 rejection. Set a password in HireDoor dashboard (or update backend .env).');
          return false;
        }
        throw new Error(msg);
      }

      const alertText = await page
        .locator('[role="alert"], .text-destructive, .text-red-500')
        .first()
        .innerText()
        .catch(() => '');
      throw new Error(alertText ? `HireDoor login rejected: ${alertText.trim().slice(0, 180)}` : 'Still on /login after submit.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/captcha|cloudflare|anti-bot/i.test(msg)) throw err;
      log(attempt < maxAttempts ? 'warn' : 'error', `Login attempt ${attempt} failed: ${msg}`);
      if (attempt < maxAttempts) await sleep(2_000);
    } finally {
      page.off('response', onAuthResponse);
    }
  }
  log('warn', 'Could not establish authenticated session; continuing with permitted public pages.');
  return false;
}

async function extractJobLinksFromListingPage(page: Page, baseUrl: string): Promise<string[]> {
  const rawLinks = await page
    .evaluate(() => {
      const excluded = new Set(
        Array.from(document.querySelectorAll('footer a, nav a, header a')).map((a) => (a as HTMLAnchorElement).href),
      );
      return Array.from(document.querySelectorAll('a[href*="/jobs/"]'))
        .map((a) => (a as HTMLAnchorElement).href)
        .filter((href) => href && !excluded.has(href));
    })
    .catch(() => [] as string[]);

  const seen = new Set<string>();
  const results: string[] = [];
  for (const href of rawLinks) {
    const normalized = normalizeHireDoorJobUrl(href, baseUrl);
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized);
      results.push(normalized);
    }
  }
  return results;
}

async function selectVerticalOnPage(page: Page, vertical: HireDoorVertical, baseUrl: string) {
  const domain = new URL(baseUrl).hostname;
  const val = vertical === 'Non-Tech' ? 'non-tech' : 'tech';
  const label = vertical === 'Non-Tech' ? 'non-tech' : 'tech';
  await page
    .evaluate(
      ({ storageVal, host, btnLabel }) => {
        try {
          localStorage.setItem('hd-vertical', storageVal);
          document.cookie = `hd-vertical=${storageVal}; path=/; domain=${host}`;
          const btn = Array.from(document.querySelectorAll('button')).find(
            (b) => b.innerText.trim().toLowerCase() === btnLabel,
          );
          if (btn) btn.click();
        } catch {
          // ignore
        }
      },
      { storageVal: val, host: domain, btnLabel: label },
    )
    .catch(() => { });
}

async function collectVerticalUrls(
  page: Page,
  context: BrowserContext,
  cfg: HireDoorConfig,
  vertical: HireDoorVertical,
  mode: HireDoorScanMode,
  limit: number,
  maxPages: number,
  targetPages: number[],
  existing: { fingerprints: Set<string>; sourceUrls: Set<string> },
  seenOverall: Set<string>,
): Promise<QueuedJobTarget[]> {
  const listingBase = vertical === 'Non-Tech' ? `${cfg.baseUrl}/non-tech` : `${cfg.baseUrl}/jobs`;
  const queued: QueuedJobTarget[] = [];
  const pagesToCrawl =
    mode === 'pages'
      ? targetPages
      : Array.from({ length: maxPages }, (_, idx) => idx + 1);

  scanState.currentCategory = vertical;
  log('info', `Scanning ${vertical} vertical at ${listingBase} (mode=${mode}, maxPages=${pagesToCrawl.length})`, {
    currentStep: `Listing ${vertical} pages`,
  });

  for (const pageNum of pagesToCrawl) {
    if (stopRequested) break;
    if (mode !== 'pages' && queued.length >= limit) break;

    const pageUrl = pageNum === 1 ? listingBase : `${listingBase}?page=${pageNum}`;
    scanState.currentPage = pageNum;
    scanState.totalPagesScanned++;
    scanState.currentStep = `Scanning ${vertical} page ${pageNum}`;

    let urls: string[] = [];
    try {
      const response = await page.goto(pageUrl, {
        waitUntil: 'domcontentloaded',
        timeout: cfg.navigationTimeoutMs,
      });
      await sleep(900);
      await selectVerticalOnPage(page, vertical, cfg.baseUrl);
      await sleep(900);

      const html = await page.content().catch(() => '');
      const challenge = detectAntiBotChallenge(response?.status() ?? 200, html);
      if (challenge) throw new Error(challenge);

      urls = await extractJobLinksFromListingPage(page, cfg.baseUrl);
      if (!urls.length && html) {
        urls = extractHireDoorJobLinksFromHtml(html, cfg.baseUrl);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/captcha|cloudflare|anti-bot/i.test(msg)) throw err;
      log('warn', `Playwright listing note on ${pageUrl}: ${msg}. Trying cookie-authenticated HTML fallback.`);
      try {
        const cookies = await context.cookies(cfg.baseUrl);
        const cookieHeader = cookies.map((c) => `${c.name}=${c.value}`).join('; ');
        const res = await fetch(pageUrl, {
          headers: { 'User-Agent': BROWSER_USER_AGENT, Cookie: cookieHeader, Accept: 'text/html' },
          signal: AbortSignal.timeout(15_000),
        });
        if (res.ok) {
          const html = await res.text();
          const challenge = detectAntiBotChallenge(res.status, html);
          if (challenge) throw new Error(challenge);
          urls = extractHireDoorJobLinksFromHtml(html, cfg.baseUrl);
        }
      } catch (fallbackErr) {
        const fmsg = fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr);
        if (/captcha|cloudflare|anti-bot/i.test(fmsg)) throw fallbackErr;
        log('error', `Listing fallback failed for ${pageUrl}: ${fmsg}`);
      }
    }

    if (!urls.length) {
      log('info', `[${vertical}] Page ${pageNum}: no job cards found — stopping pagination for vertical.`);
      if (mode !== 'pages') break;
      continue;
    }

    let pageNew = 0;
    let pageDup = 0;
    let hitExistingInIncremental = false;

    for (const url of urls) {
      if (stopRequested) break;
      if (seenOverall.has(url)) continue;
      seenOverall.add(url);

      if (isKnownJobUrl(url, existing)) {
        pageDup++;
        scanState.duplicateCount++;
        if (mode === 'incremental') {
          hitExistingInIncremental = true;
          scanState.stoppedAtDuplicate = true;
          log('info', `[${vertical}] Reached existing DB job on page ${pageNum}; stopping incremental crawl.`);
          break;
        }
        continue;
      }

      queued.push({ url, category: vertical });
      pageNew++;
      scanState.newUrlsFound++;
      if (mode !== 'pages' && queued.length >= limit) break;
    }

    log('info', `[${vertical}] Page ${pageNum}: ${urls.length} cards (${pageNew} new queued, ${pageDup} duplicates).`);
    if (hitExistingInIncremental) break;
  }

  return queued;
}

async function scrapeJobDetail(
  context: BrowserContext,
  getWorkerPage: () => Promise<Page>,
  target: QueuedJobTarget,
  cfg: HireDoorConfig,
): Promise<{ candidate: RawJobCandidate | null; noApplyUrl: boolean; title: string }> {
  const page = await getWorkerPage();
  let capturedApplyUrl: string | null = null;
  let popupPageHandler: ((popup: Page) => void) | null = null;
  let responseHandler: ((res: import('playwright').Response) => void) | null = null;

  try {
    await page
      .evaluate(() => {
        (window as unknown as { __mvCapturedApplyUrl: string | null }).__mvCapturedApplyUrl = null;
      })
      .catch(() => { });

    popupPageHandler = (popup: Page) => {
      void (async () => {
        try {
          await popup.waitForLoadState('domcontentloaded', { timeout: 6_000 }).catch(() => { });
          const url = popup.url();
          if (url && url !== 'about:blank') {
            const clean = cleanApplyUrl(url);
            if (clean && !capturedApplyUrl) capturedApplyUrl = clean;
          }
        } finally {
          await popup.close().catch(() => { });
        }
      })();
    };
    context.on('page', popupPageHandler);

    // Passive listener for apply link emitted in response to user-equivalent Apply click inside browser session
    responseHandler = (res) => {
      const url = res.url();
      if (!url.includes('/api/apply/')) return;
      void res
        .json()
        .then((json: unknown) => {
          if (json && typeof json === 'object' && 'applicationLink' in json) {
            const raw = (json as { applicationLink?: unknown }).applicationLink;
            if (typeof raw === 'string') {
              const clean = cleanApplyUrl(raw);
              if (clean && !capturedApplyUrl) capturedApplyUrl = clean;
            }
          }
        })
        .catch(() => { });
    };
    page.on('response', responseHandler);

    const response = await page.goto(target.url, {
      waitUntil: 'domcontentloaded',
      timeout: cfg.navigationTimeoutMs,
    });
    await sleep(900);

    const html = await page.content().catch(() => '');
    const challenge = detectAntiBotChallenge(response?.status() ?? 200, html);
    if (challenge) throw new Error(challenge);

    // 1. Check serialized HTML/Next.js payload first (fastest, zero extra click latency)
    const fromHtml = extractDirectApplyLinkFromHtml(html);
    if (fromHtml) capturedApplyUrl = fromHtml;

    // 2. Extract structured details from DOM + JSON-LD fallback
    // NOTE: Use plain string evaluation to avoid tsx/esbuild keepNames injecting `__name(...)` into browser scope.
    const detail = (await page.evaluate(`(() => {
      let title = document.querySelector('h1')?.innerText?.trim() || '';
      let companyName = '';

      const ldScripts = Array.from(document.querySelectorAll('script[type="application/ld+json"]'));
      for (const s of ldScripts) {
        try {
          const parsed = JSON.parse(s.textContent || '{}');
          if (parsed['@type'] === 'JobPosting') {
            if (!title && typeof parsed.title === 'string') title = parsed.title.trim();
            if (!companyName && typeof parsed.hiringOrganization?.name === 'string') {
              companyName = parsed.hiringOrganization.name.trim();
            }
            break;
          }
        } catch {}
      }

      if (!title && document.title) {
        const first = document.title.split('|')[0].split('-')[0].trim();
        if (first && !/hiredoor|login|404|not found/i.test(first)) title = first;
      }

      if (!companyName) {
        const compEl = document.querySelector('h1')?.previousElementSibling || document.querySelector('a[href*="/companies/"]');
        companyName = compEl ? (compEl.innerText || '').trim() : '';
      }

      // Extract company logo strictly from the job header container (never social icons, avatars, or recommendation cards)
      let companyLogo = '';
      const h1El = document.querySelector('h1');
      const headerBox = h1El?.closest('header, section, div.grid, div.flex, div[class*="header"], div[class*="hero"], div[class*="banner"]') || h1El?.parentElement?.parentElement;
      if (headerBox) {
        const imgs = Array.from(headerBox.querySelectorAll('img'));
        const picked = imgs.find((img) => {
          const src = (img.src || '').toLowerCase();
          const alt = (img.alt || '').toLowerCase();
          if (!src || src.startsWith('data:') || !src.startsWith('https://')) return false;
          if (src.includes('hiredoor-logo') || src.includes('hiredoor_logo') || src.includes('googleusercontent') || src.includes('avatar')) return false;
          if (/linkedin|instagram|whatsapp|facebook|twitter|youtube|discord|telegram/.test(src) || /linkedin|instagram|whatsapp|facebook|twitter|youtube|discord|telegram/.test(alt)) return false;
          return src.includes('/companies/') || src.includes('/company/') || src.includes('/employers/') || alt.includes('logo') || src.includes('logo');
        });
        if (picked) companyLogo = picked.src;
      }

      const bodyText = document.body?.innerText || '';
      function getSection(heading) {
        const els = Array.from(document.querySelectorAll('h2, h3, h4, div, span'));
        const found = els.find((el) => (el.innerText || '').trim().toLowerCase() === heading.toLowerCase());
        if (!found) return '';
        const next = found.nextElementSibling;
        if (next && (next.innerText || '').trim()) return next.innerText.trim();
        if (found.parentElement) return (found.parentElement.innerText || '').replace(found.innerText || '', '').trim();
        return '';
      }
      function splitLines(text) {
        return text
          ? text.split('\\n').map((l) => l.replace(/^[•\\-*\\d.)\\s]+/, '').trim()).filter((l) => l.length > 2 && l.length < 300)
          : [];
      }

      const workModeRaw = (/Work mode\\s*\\n*([A-Za-z-]+)/i.exec(bodyText)?.[1] || '').trim();
      const workMode = /remote/i.test(workModeRaw) ? 'Remote' : /hybrid/i.test(workModeRaw) ? 'Hybrid' : workModeRaw ? 'On-site' : 'Remote';

      let jobType = 'Full-time';
      if (/\\bInternship\\b/i.test(bodyText)) jobType = 'Internship';
      else if (/\\bContract\\b/i.test(bodyText)) jobType = 'Contract';
      else if (/\\bPart-time\\b/i.test(bodyText)) jobType = 'Part-time';

      const salary = (/(?:Salary|Stipend)\\s*\\n*([₹$€£][^\\n]+)/i.exec(bodyText)?.[1] || '').trim();
      const location = (/Location\\s*\\n*([^\\n]+)/i.exec(bodyText)?.[1] || '').trim();
      const eligibleBatch = (/Eligible batch\\s*\\n*([^\\n]+)/i.exec(bodyText)?.[1] || '').trim();
      const experience = (/Experience:\\s*([^\\n]+)/i.exec(bodyText)?.[1] || '').trim() || eligibleBatch;
      const postedTime = /(\\d+\\s*(?:m|h|d|w|mo|y|min|mins|minute|minutes|hour|hours|day|days|week|weeks|month|months|year|years)\\s*ago)/i.exec(bodyText)?.[1] || '';

      return {
        title,
        companyName,
        companyLogo,
        location,
        workMode,
        jobType,
        salary,
        eligibleBatch,
        experience,
        description: getSection('About the role') || bodyText.slice(0, 600),
        responsibilities: splitLines(getSection('Responsibilities')),
        requirements: splitLines(getSection('Requirements')),
        tags: splitLines(getSection('Required Skills')),
        postedTime,
      };
    })()`)) as ScrapedJobDetail;

    // 3. If not found in HTML payload, check for HireDoor early-access countdown gate (do NOT click through / bypass).
    // Otherwise click the VISIBLE Apply Now button inside authenticated session.
    // (HireDoor renders a hidden mobile button before the visible desktop button.)
    if (!capturedApplyUrl) {
      const isTimeGated = await page
        .evaluate(() => /free in\s+\d+\s*[hms]/i.test(document.body?.innerText || ''))
        .catch(() => false);
      if (isTimeGated) {
        return { candidate: null, noApplyUrl: true, title: detail.title };
      }

      const applyBtn = page
        .locator('button:visible, a:visible')
        .filter({ hasText: /apply\s*now|apply\s*for\s*this\s*job/i })
        .first();
      if ((await applyBtn.count().catch(() => 0)) > 0) {
        await applyBtn
          .evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'center' }))
          .catch(() => { });
        await applyBtn.click({ timeout: 5_000 }).catch(() => { });
        await sleep(2_000);
        const hookUrl = await page
          .evaluate(() => (window as unknown as { __mvCapturedApplyUrl?: string | null }).__mvCapturedApplyUrl ?? null)
          .catch(() => null);
        if (hookUrl) {
          const clean = cleanApplyUrl(hookUrl);
          if (clean && !capturedApplyUrl) capturedApplyUrl = clean;
        }
      }
    }

    // 4. Fallback: inspect explicit ATS / careers / Google Form anchors in DOM
    if (!capturedApplyUrl) {
      const domLinks = await page
        .evaluate((atsPatterns: string[]) => {
          const found: string[] = [];
          for (const a of Array.from(document.querySelectorAll('a[href]'))) {
            const href = (a as HTMLAnchorElement).href?.trim() || '';
            const text = (a as HTMLElement).innerText?.trim().toLowerCase() || '';
            if (!href || !/^https?:/i.test(href)) continue;
            if (/official website|website|homepage|^home$/i.test(text)) continue;
            const low = href.toLowerCase();
            if (atsPatterns.some((p) => low.includes(p)) || low.includes('/careers/') || low.includes('/apply/')) {
              found.push(href);
            }
          }
          return found;
        }, ATS_LINK_PATTERNS)
        .catch(() => [] as string[]);

      for (const link of domLinks) {
        const clean = cleanApplyUrl(link);
        if (clean) {
          capturedApplyUrl = clean;
          break;
        }
      }
    }

    if (!capturedApplyUrl) {
      return { candidate: null, noApplyUrl: true, title: detail.title };
    }

    return {
      candidate: mapHireDoorDetailToCandidate(detail, target.url, target.category, capturedApplyUrl),
      noApplyUrl: false,
      title: detail.title,
    };
  } finally {
    if (popupPageHandler) context.off('page', popupPageHandler);
    if (responseHandler) page.off('response', responseHandler);
  }
}

async function flushBatch(
  batch: RawJobCandidate[],
  existing: { fingerprints: Set<string>; sourceUrls: Set<string> },
): Promise<string[]> {
  if (!batch.length) return [];
  const admin = getSupabaseAdminClient();
  const normalized: NormalizedJob[] = [];
  for (const raw of batch) {
    const check = validateAndNormalizeJobWithReason(raw);
    if (check.job) normalized.push(check.job);
    else if (check.reason === 'invalid_url') scanState.skippedNoApplyCount++;
    else scanState.duplicateCount++;
  }
  const deduped = deduplicateJobs(normalized);
  scanState.duplicateCount += normalized.length - deduped.length;

  for (const job of deduped) {
    existing.fingerprints.add(job.fingerprint);
    if (job.externalId) existing.sourceUrls.add(job.externalId.replace(/\/+$/, '').toLowerCase());
  }

  if (!admin || !deduped.length) return [];

  const result = await persistJobs(admin, deduped);
  scanState.savedCount += result.inserted;
  scanState.updatedCount += result.updated;
  scanState.duplicateCount += result.skipped;
  if (result.inserted > 0 || result.updated > 0) {
    clearPublicJobsCache();
  }
  log(
    'info',
    `Batch persisted: ${result.inserted} inserted, ${result.updated} updated, ${result.skipped} skipped${result.errors.length ? `, ${result.errors.length} error(s)` : ''}.`,
  );
  return result.errors;
}

async function runHireDoorInternal(
  options: HireDoorScanOptions,
  resumingTargets?: QueuedJobTarget[],
): Promise<void> {
  const cfg = getHireDoorConfig();
  const admin = getSupabaseAdminClient();
  const startedMs = Date.now();
  const isResume = Boolean(resumingTargets?.length);
  const category = options.category ?? resumeMeta?.category ?? 'both';
  const mode = options.mode ?? resumeMeta?.mode ?? 'incremental';
  const maxPages = Math.min(100, Math.max(1, options.maxPages ?? resumeMeta?.maxPages ?? cfg.maxPages));
  const limit = Math.min(500, Math.max(1, options.limit ?? cfg.maxJobsPerScan));
  const targetPages =
    mode === 'pages' && Array.isArray(options.pages) && options.pages.length
      ? Array.from(new Set(options.pages.filter((p) => Number.isInteger(p) && p > 0))).sort((a, b) => a - b)
      : [1];

  stopRequested = false;
  let browser: Browser | null = null;
  let context: BrowserContext | null = null;
  const workerRef: { page: Page | null } = { page: null };
  const runErrors: string[] = [];

  await ensureHireDoorSourceRegistered();

  let scanRunId: string | null = isResume ? scanState.scanRunId : null;
  if (admin && !scanRunId) {
    const { data } = await admin
      .from('scan_runs')
      .insert({ source_id: HIREDOOR_SOURCE_ID, status: 'running' })
      .select('id')
      .single();
    scanRunId = data?.id ? String(data.id) : null;
  }

  if (!isResume) {
    resumeQueue = [];
    resumeMeta = { category, mode, maxPages };
    Object.assign(scanState, {
      status: 'running',
      isActive: true,
      scanRunId,
      category,
      mode,
      startedAt: new Date(startedMs).toISOString(),
      endedAt: null,
      currentStep: 'Initializing HireDoor scanner',
      message: `Starting HireDoor ${category} scan (${mode})`,
      currentCategory: null,
      currentPage: 0,
      totalPagesScanned: 0,
      maxPages,
      newUrlsFound: 0,
      totalToScrape: 0,
      processedCount: 0,
      savedCount: 0,
      updatedCount: 0,
      duplicateCount: 0,
      skippedNoApplyCount: 0,
      errorsCount: 0,
      durationMs: 0,
      jobsPerMinute: 0,
      stoppedAtDuplicate: false,
      canResume: false,
      remainingCount: 0,
      lastError: null,
    });
  } else {
    Object.assign(scanState, {
      status: 'running',
      isActive: true,
      endedAt: null,
      currentStep: `Resuming ${resumingTargets!.length} queued job(s)`,
      message: `Resuming HireDoor scan with ${resumingTargets!.length} remaining URLs`,
      canResume: false,
    });
  }

  try {
    await verifyRobots(cfg.baseUrl);
    log(
      'info',
      `${isResume ? 'RESUMING' : 'STARTING'} HireDoor scan [vertical=${category}, mode=${mode}, maxPages=${maxPages}, limit=${limit}, batchSize=${cfg.batchSize}]`,
    );

    const existing = await loadExistingHireDoorKeys();
    log('info', `Preloaded ${existing.fingerprints.size} existing HireDoor job fingerprint(s) for O(1) dedup.`);

    browser = await launchChromium();
    context = await browser.newContext({
      userAgent: BROWSER_USER_AGENT,
      viewport: { width: 1280, height: 800 },
      serviceWorkers: 'block',
      acceptDownloads: false,
    });
    await installFastRouteFilter(context);

    const authPage = await context.newPage();
    authPage.setDefaultNavigationTimeout(cfg.navigationTimeoutMs);
    await loginToHireDoor(authPage, cfg);

    let queue: QueuedJobTarget[];
    if (isResume && resumingTargets) {
      queue = [...resumingTargets];
      resumeQueue = [];
    } else {
      queue = [];
      const seenOverall = new Set<string>();
      const verticals: HireDoorVertical[] =
        category === 'both' ? ['Tech', 'Non-Tech'] : [category];
      for (const vertical of verticals) {
        if (stopRequested) break;
        const found = await collectVerticalUrls(
          authPage,
          context,
          cfg,
          vertical,
          mode,
          limit,
          maxPages,
          targetPages,
          existing,
          seenOverall,
        );
        queue.push(...found);
      }
      scanState.totalToScrape = queue.length;
    }

    // Close listing/auth page to free renderer memory before detail scraping
    await authPage.close().catch(() => { });

    log('info', `Queued ${queue.length} new unique job URL(s) for detail & official apply URL extraction.`, {
      currentStep: queue.length ? `Extracting ${queue.length} job(s)` : 'No new jobs found',
    });

    const getWorkerPage = async (): Promise<Page> => {
      if (workerRef.page && !workerRef.page.isClosed()) return workerRef.page;
      workerRef.page = await context!.newPage();
      workerRef.page.setDefaultNavigationTimeout(cfg.navigationTimeoutMs);
      workerRef.page.setDefaultTimeout(cfg.navigationTimeoutMs);
      await installApplyHook(workerRef.page);
      return workerRef.page;
    };

    const batchBuffer: RawJobCandidate[] = [];
    for (let i = 0; i < queue.length; i++) {
      if (stopRequested) {
        resumeQueue = queue.slice(i);
        scanState.canResume = resumeQueue.length > 0;
        scanState.remainingCount = resumeQueue.length;
        log('warn', `Stop requested — saved ${resumeQueue.length} URL(s) for resume.`);
        break;
      }

      if (i > 0 && i % WORKER_RECYCLE_EVERY === 0 && workerRef.page) {
        await workerRef.page.close().catch(() => { });
        workerRef.page = null;
      }

      const target = queue[i];
      scanState.currentCategory = target.category;
      scanState.processedCount++;
      scanState.remainingCount = Math.max(0, queue.length - i - 1);
      scanState.currentStep = `Scraping ${target.category} job ${scanState.processedCount}/${scanState.totalToScrape}`;

      try {
        const extracted = await scrapeJobDetail(context, getWorkerPage, target, cfg);
        if (extracted.noApplyUrl) {
          scanState.skippedNoApplyCount++;
          log('warn', `[Skip: no external apply URL] ${extracted.title || target.url}`);
        } else if (extracted.candidate) {
          batchBuffer.push(extracted.candidate);
          log(
            'info',
            `[${scanState.processedCount}/${scanState.totalToScrape}] ${extracted.candidate.title} @ ${extracted.candidate.companyName} [${target.category}]`,
          );
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        scanState.errorsCount++;
        scanState.lastError = msg.slice(0, 300);
        runErrors.push(`${target.url}: ${msg}`);
        log('error', `Job extraction failed (${target.url}): ${msg}`);
        if (/captcha|cloudflare|anti-bot/i.test(msg)) {
          resumeQueue = queue.slice(i + 1);
          scanState.canResume = false;
          stopRequested = false;
          throw err;
        }
        if (/target closed|session closed|crashed/i.test(msg) && workerRef.page) {
          await workerRef.page.close().catch(() => { });
          workerRef.page = null;
        }
      }

      if (batchBuffer.length >= cfg.batchSize) {
        const errs = await flushBatch(batchBuffer.splice(0, batchBuffer.length), existing);
        for (const e of errs) {
          scanState.errorsCount++;
          scanState.lastError = e.slice(0, 300);
          runErrors.push(e);
        }
      }

      updateThroughput(startedMs);
      if (cfg.detailCooldownMs > 0) await sleep(cfg.detailCooldownMs);
    }

    if (batchBuffer.length > 0) {
      const errs = await flushBatch(batchBuffer.splice(0, batchBuffer.length), existing);
      for (const e of errs) {
        scanState.errorsCount++;
        scanState.lastError = e.slice(0, 300);
        runErrors.push(e);
      }
    }

    updateThroughput(startedMs);
    const finalStatus = stopRequested ? 'stopped' : 'completed';
    if (!stopRequested) {
      resumeQueue = [];
      scanState.canResume = false;
      scanState.remainingCount = 0;
    }

    const summary =
      finalStatus === 'stopped'
        ? `Paused by admin: ${scanState.savedCount} saved, ${scanState.updatedCount} updated, ${scanState.remainingCount} remaining for resume.`
        : `Completed ${category} scan: ${scanState.savedCount} saved, ${scanState.updatedCount} updated, ${scanState.duplicateCount} duplicates, ${scanState.skippedNoApplyCount} without apply URL, ${scanState.errorsCount} errors.`;

    Object.assign(scanState, {
      status: finalStatus,
      endedAt: new Date().toISOString(),
      currentStep: finalStatus === 'stopped' ? 'Stopped (resumable)' : 'Completed',
      message: summary,
    });

    if (admin && scanRunId) {
      await admin
        .from('scan_runs')
        .update({
          status: finalStatus === 'stopped' ? 'cancelled' : 'completed',
          jobs_fetched: scanState.processedCount,
          jobs_inserted: scanState.savedCount,
          jobs_updated: scanState.updatedCount,
          error_count: runErrors.length,
          meta: {
            category,
            mode,
            pagesScanned: scanState.totalPagesScanned,
            duplicates: scanState.duplicateCount,
            skippedNoApplyUrl: scanState.skippedNoApplyCount,
            jobsPerMinute: scanState.jobsPerMinute,
            durationMs: scanState.durationMs,
            stoppedAtDuplicate: scanState.stoppedAtDuplicate,
          },
          finished_at: scanState.endedAt,
        })
        .eq('id', scanRunId);
      if (runErrors.length) {
        await admin.from('scan_errors').insert(
          runErrors.slice(0, 50).map((m) => ({
            scan_run_id: scanRunId,
            source_id: HIREDOOR_SOURCE_ID,
            stage: 'scrape',
            message: m.slice(0, 1000),
          })),
        );
      }
      await admin
        .from('job_sources')
        .update({
          last_scan_at: scanState.endedAt,
          last_status: finalStatus === 'stopped' ? 'cancelled' : 'completed',
          last_error: scanState.lastError,
        })
        .eq('id', HIREDOOR_SOURCE_ID);
    }

    log('info', summary);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    updateThroughput(startedMs);
    scanState.errorsCount++;
    scanState.lastError = msg.slice(0, 300);
    scanState.status = 'failed';
    scanState.endedAt = new Date().toISOString();
    scanState.currentStep = 'Failed';
    scanState.message = `HireDoor scan failed: ${msg}`;
    log('error', scanState.message);

    if (admin && scanRunId) {
      await admin
        .from('scan_runs')
        .update({
          status: 'failed',
          jobs_fetched: scanState.processedCount,
          jobs_inserted: scanState.savedCount,
          jobs_updated: scanState.updatedCount,
          error_count: scanState.errorsCount,
          finished_at: scanState.endedAt,
        })
        .eq('id', scanRunId);
      await admin
        .from('job_sources')
        .update({
          last_scan_at: scanState.endedAt,
          last_status: 'failed',
          last_error: scanState.lastError,
        })
        .eq('id', HIREDOOR_SOURCE_ID);
    }
  } finally {
    scanState.isActive = false;
    await workerRef.page?.close().catch(() => { });
    await context?.close().catch(() => { });
    await browser?.close().catch(() => { });
    activeRun = null;
  }
}

export function startHireDoorScan(options: HireDoorScanOptions = {}): HireDoorScanState {
  if (activeRun) throw new Error('A HireDoor scan is already running.');
  activeRun = runHireDoorInternal(options).catch(() => { });
  return { ...scanState, isActive: true, status: 'running' };
}

export function stopHireDoorScan(): HireDoorScanState {
  if (activeRun) {
    stopRequested = true;
    scanState.currentStep = 'Stopping...';
    scanState.message = 'Stop requested; finishing current job and saving batch.';
  }
  return { ...scanState };
}

export function resumeHireDoorScan(): HireDoorScanState {
  if (activeRun) throw new Error('A HireDoor scan is already running.');
  if (!resumeQueue.length) throw new Error('No queued HireDoor URLs available to resume.');
  const targets = [...resumeQueue];
  activeRun = runHireDoorInternal({}, targets).catch(() => { });
  return { ...scanState, isActive: true, status: 'running' };
}

export async function getHireDoorStatus(): Promise<HireDoorStatus> {
  const cfg = getHireDoorConfig();
  const credentialsConfigured = Boolean(cfg.email && cfg.password);
  let publishedJobs = 0;
  let nextDailyRunAt: string | null = null;
  let dailySchedulerEnabled = cfg.dailyEnabled;

  const admin = getSupabaseAdminClient();
  if (admin) {
    const [jobsRes, cronRes] = await Promise.all([
      admin
        .from('jobs')
        .select('id', { count: 'exact', head: true })
        .eq('source_id', HIREDOOR_SOURCE_ID)
        .eq('status', 'published'),
      admin
        .from('cron_schedules')
        .select('enabled, next_run_at')
        .eq('id', 'hiredoor_incremental')
        .maybeSingle(),
    ]);
    publishedJobs = jobsRes.count ?? 0;
    if (cronRes.data) {
      dailySchedulerEnabled = Boolean(cronRes.data.enabled);
      nextDailyRunAt = typeof cronRes.data.next_run_at === 'string' ? cronRes.data.next_run_at : null;
    }
  }

  return {
    sourceId: HIREDOOR_SOURCE_ID,
    baseUrl: cfg.baseUrl,
    authorized: credentialsConfigured,
    credentialsConfigured,
    accountMasked: maskEmail(cfg.email),
    publishedJobs,
    config: {
      maxJobsPerScan: cfg.maxJobsPerScan,
      maxPages: cfg.maxPages,
      batchSize: cfg.batchSize,
      dailyEnabled: cfg.dailyEnabled,
      intervalMinutes: cfg.intervalMinutes,
    },
    dailySchedulerEnabled,
    nextDailyRunAt,
    state: { ...scanState },
  };
}

/**
 * Standard runner entry point when triggered via MatchVerse's centralized queue.
 */
export async function fetchHireDoorJobs(config?: Record<string, unknown>): Promise<RawJobCandidate[]> {
  const cfg = getHireDoorConfig();
  const category = (config?.category as HireDoorCategory) ?? 'both';
  const mode = (config?.mode as HireDoorScanMode) ?? 'incremental';
  const limit = typeof config?.limit === 'number' ? config.limit : cfg.maxJobsPerScan;
  const maxPages = typeof config?.maxPages === 'number' ? config.maxPages : cfg.maxPages;
  const pages = Array.isArray(config?.pages)
    ? config.pages.filter((p): p is number => typeof p === 'number' && Number.isInteger(p) && p > 0)
    : undefined;
  await runHireDoorInternal({ category, mode, limit, maxPages, pages });
  return [];
}
