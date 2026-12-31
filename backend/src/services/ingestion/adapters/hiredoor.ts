import { randomUUID } from 'node:crypto';
import type { Browser, BrowserContext, Page, Response as PwResponse } from 'playwright';

import { getFirestoreDoc, isFirestoreConfigured, runFirestoreQuery, setFirestoreDoc } from '../../../lib/firestore.js';
import { getSupabaseAdminClient } from '../../../lib/supabase.js';
import {
  extractRecruitmentEmails,
  extractRecruitmentPhones,
  resolveApplicationChannel,
} from '../../jobDiscovery/companyContactExtractor.js';
import { extractDirectApplyLinkFromHtml, isValidCompanyLogo } from '../../jobDiscovery/directApplyExtractor.js';
import { deduplicateJobs } from '../dedup.js';
import { sharedDiscoveryQueue } from '../discoveryQueue.js';
import { discoverExactJobUrl } from '../exactJobSearch.js';
import { emitScanLog, flushPersistedSourceLogs, hydrateSourceLogsFromFirestore } from '../logStream.js';
import { persistJobs } from '../runner.js';
import {
  persistJobsToFirestorePrimary,
  shouldWriteToFirestoreIngestion,
  shouldWriteToSupabaseTransition,
} from '../../catalog/firestoreIngestion.js';
import { clearFirestoreCatalogCache, recordFirestoreScanRun } from '../../catalog/catalogProvider.js';
import { clearPublicJobsCache } from '../../../routes/recruitment.routes.js';
import type { NormalizedJob, RawJobCandidate } from '../types.js';
import { isValidCompanyLogoUrl, validateAndNormalizeJobWithReason } from '../validator.js';

export type HireDoorCategory = 'Tech' | 'Non-Tech' | 'both';
export type HireDoorMode = 'incremental' | 'full' | 'pages';

export interface HireDoorScanOptions {
  category?: HireDoorCategory;
  mode?: HireDoorMode;
  limit?: number;
  maxPages?: number;
  pages?: number[];
  batchSize?: number;
}

export interface HireDoorRecentSave {
  title: string;
  companyName: string;
  applyUrl: string;
  destinationType: 'official' | 'linkedin' | 'contact';
  applyChannelLabel: string;
  persistedAt: string;
}

export interface HireDoorScanState {
  status: 'idle' | 'running' | 'stopped' | 'completed' | 'failed';
  isActive: boolean;
  scanRunId: string | null;
  category: HireDoorCategory;
  mode: HireDoorMode;
  startedAt: string | null;
  endedAt: string | null;
  currentStep: string;
  message: string;
  currentCategory: 'Tech' | 'Non-Tech' | null;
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
  officialUrlsCount: number;
  linkedinFallbackCount: number;
  queuedUnresolvedCount: number;
  pendingRetryCount: number;
  draftsSavedCount: number;
  rejectedCount: number;
  sharedFormSkippedCount: number;
  globalPendingQueueCount: number;
  errorsCount: number;
  durationMs: number;
  jobsPerMinute: number;
  stoppedAtDuplicate: boolean;
  canResume: boolean;
  remainingCount: number;
  lastError: string | null;
  interrupted?: boolean;
  lastHeartbeatAt?: string | null;
  recentSaves?: HireDoorRecentSave[];
}

export interface HireDoorStatusResponse {
  sourceId: 'hiredoor';
  baseUrl: string;
  authorized: boolean;
  unavailable: boolean;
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

interface QueuedJobRef {
  url: string;
  category: 'Tech' | 'Non-Tech';
}

interface HireDoorConfig {
  baseUrl: string;
  email: string;
  password: string;
  maxJobsPerScan: number;
  maxPages: number;
  batchSize: number;
  dailyEnabled: boolean;
  intervalMinutes: number;
}

interface ExtractedJobDetail {
  title: string;
  companyName: string;
  companyLogo: string;
  workMode: 'Remote' | 'Hybrid' | 'On-site';
  jobType: string;
  salary: string;
  location: string;
  eligibleBatch: string;
  experience: string;
  description: string;
  responsibilities: string[];
  requirements: string[];
  tags: string[];
  bodyText: string;
  postedTime: string;
}

const SOURCE_ID = 'hiredoor';
const SOURCE_NAME = 'HireDoor';
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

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
];

const IS_RENDER_LINUX = process.platform === 'linux' && Boolean(process.env.RENDER_GIT_COMMIT || process.env.RENDER);
const WORKER_RECYCLE_EVERY = IS_RENDER_LINUX ? 8 : 20;
const BROWSER_RECYCLE_EVERY = IS_RENDER_LINUX ? 20 : 80;
const WORKER_POOL_SIZE = (() => {
  const raw = Number.parseInt(process.env.HIREDOOR_WORKERS ?? '', 10);
  if (Number.isFinite(raw) && raw >= 1) return Math.min(IS_RENDER_LINUX ? 2 : 8, raw);
  return IS_RENDER_LINUX ? 1 : 4;
})();
const CAPTCHA_RE = /g-recaptcha|hcaptcha|turnstile|cf-browser-verification|challenges\.cloudflare\.com|verify you are human/i;

function envInt(name: string, fallback: number, min: number, max: number): number {
  const parsed = Number.parseInt(process.env[name] ?? '', 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export function getHireDoorConfig(): HireDoorConfig {
  const rawBase = (process.env.HIREDOOR_BASE_URL || 'https://hiredoor.in').trim().replace(/\/+$/, '');
  const baseUrl = /^https?:\/\//i.test(rawBase) ? rawBase : 'https://hiredoor.in';
  return {
    baseUrl,
    email: (process.env.HIREDOOR_EMAIL || '').trim(),
    password: (process.env.HIREDOOR_PASSWORD || '').trim(),
    // 0 means unlimited (crawl until end of listings / duplicate in incremental mode / manual stop)
    maxJobsPerScan: envInt('HIREDOOR_MAX_JOBS_PER_SCAN', 0, 0, 1_000_000),
    maxPages: envInt('HIREDOOR_MAX_PAGES', 0, 0, 100_000),
    // Small incremental batches prevent lost progress on Render Free Tier restarts
    batchSize: envInt('HIREDOOR_BATCH_SIZE', IS_RENDER_LINUX ? 2 : 5, 1, 100),
    dailyEnabled: String(process.env.HIREDOOR_DAILY_SCAN_ENABLED || '').toLowerCase() === 'true',
    intervalMinutes: envInt('HIREDOOR_SCAN_INTERVAL_MINUTES', 1440, 15, 10_080),
  };
}

function maskEmail(email: string): string | null {
  if (!email) return null;
  const at = email.indexOf('@');
  if (at <= 1) return '***';
  return `${email.slice(0, 2)}***${email.slice(at)}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isHireDoorHost(rawUrl: string, baseHost: string): boolean {
  try {
    const u = new URL(rawUrl);
    const h = u.hostname.toLowerCase();
    if (h === 'hiredoor.in' || h.endsWith('.hiredoor.in') || h === baseHost) return true;
    // Reject image/CDN asset URLs accidentally matched as apply links (e.g. media.licdn.com logos)
    if (/(^|\.)(media\.licdn\.com|static\.licdn\.com|cdn\.|images\.)/i.test(h)) return true;
    if (/\.(png|jpe?g|webp|gif|svg|ico)(\?|#|$)/i.test(u.pathname)) return true;
    return false;
  } catch {
    return rawUrl.toLowerCase().includes('hiredoor.in');
  }
}

function unwrapGoogleRedirect(url: string): string {
  if (!url.includes('accounts.google.com')) return url;
  try {
    const u = new URL(url);
    const cont = u.searchParams.get('continue') || u.searchParams.get('followup');
    return cont ? decodeURIComponent(cont) : url;
  } catch {
    return url;
  }
}

function cleanApplyUrl(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/["'\\]+$/, '')
    .replace(/\\u0026/g, '&')
    .replace(/\\\//g, '/');
  return unwrapGoogleRedirect(cleaned);
}

function sanitizeText(text: string): string {
  return text
    .replace(/https?:\/\/(?:www\.)?hiredoor\.in[^\s]*/gi, '')
    .replace(/jobsinfo@hiredoor\.in/gi, '')
    .replace(/\bHireDoor\b/gi, '')
    .replace(/\bhiredoor\.in\b/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function parseRelativePostedAt(postedTime: string): string | null {
  if (!postedTime) return null;
  const m = postedTime.toLowerCase().match(/^(\d+)\s*([a-z]+)/);
  if (!m) return null;
  const n = Number.parseInt(m[1], 10);
  const unit = m[2];
  let ms = 0;
  if (unit.startsWith('mo')) ms = n * 30 * 86_400_000;
  else if (unit.startsWith('m')) ms = n * 60_000;
  else if (unit.startsWith('h')) ms = n * 3_600_000;
  else if (unit.startsWith('d')) ms = n * 86_400_000;
  else if (unit.startsWith('w')) ms = n * 7 * 86_400_000;
  else if (unit.startsWith('y')) ms = n * 365 * 86_400_000;
  if (!ms) return null;
  return new Date(Date.now() - ms).toISOString();
}

function extractExternalId(jobUrl: string): string | undefined {
  const slug = jobUrl.split('/jobs/')[1]?.split('?')[0]?.split('#')[0]?.replace(/\/+$/, '');
  return slug ? slug.toLowerCase() : undefined;
}

export function extractHireDoorJobLinksFromHtml(html: string, baseUrl: string): string[] {
  if (!html) return [];
  const normalizedBase = baseUrl.replace(/\/+$/, '');
  const escapedHost = new URL(normalizedBase).hostname.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?:href=["'])?((?:https?://(?:www\\.)?${escapedHost})?/jobs/([a-zA-Z0-9_-]+))`, 'gi');
  const out: string[] = [];
  const seen = new Set<string>();
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const slug = (m[2] ?? '').toLowerCase();
    if (!slug) continue;
    if (CATEGORY_SLUGS.has(slug) || CATEGORY_SLUGS.has(slug.replace(/-jobs$/, '')) || slug.startsWith('jobs-in-')) {
      continue;
    }
    if (!/-[a-f0-9]{4,10}$/i.test(slug)) continue;
    const full = `${normalizedBase}/jobs/${slug}`;
    if (!seen.has(full)) {
      seen.add(full);
      out.push(full);
    }
  }
  return out;
}

function isRemoteFromMode(workMode: string, location: string): boolean {
  return /remote/i.test(workMode) || /\bremote\b|\bwork from home\b|\bwfh\b/i.test(location);
}

function inferCountry(location: string): string | null {
  if (!location) return null;
  if (/india|\bIN\b|bengaluru|bangalore|hyderabad|pune|mumbai|delhi|noida|gurugram|gurgaon|chennai|kolkata|ahmedabad|jaipur|kochi|indore|chandigarh|maharashtra|karnataka|tamil nadu|telangana|gujarat|rajasthan|uttar pradesh|haryana|kerala|west bengal|madhya pradesh|bhopal|nagpur|surat|vadodara|thane|navi mumbai|mira bhayandar/i.test(location)) {
    return 'India';
  }
  if (/\busa\b|united states|new york|san francisco|seattle|austin/i.test(location)) return 'United States';
  if (/\buk\b|united kingdom|london/i.test(location)) return 'United Kingdom';
  if (/germany|berlin|munich/i.test(location)) return 'Germany';
  if (/canada|toronto|vancouver/i.test(location)) return 'Canada';
  return null;
}

function buildDescription(detail: ExtractedJobDetail, category: 'Tech' | 'Non-Tech'): string {
  const parts: string[] = [];
  const mainDesc = sanitizeText(detail.description);
  if (mainDesc) parts.push(mainDesc);
  if (detail.eligibleBatch) parts.push(`Eligible Batch: ${sanitizeText(detail.eligibleBatch)}`);
  if (detail.experience && detail.experience !== detail.eligibleBatch) {
    parts.push(`Experience: ${sanitizeText(detail.experience)}`);
  }
  if (detail.responsibilities.length) {
    parts.push(`Responsibilities:\n- ${detail.responsibilities.map(sanitizeText).filter(Boolean).join('\n- ')}`);
  }
  if (detail.requirements.length) {
    parts.push(`Requirements:\n- ${detail.requirements.map(sanitizeText).filter(Boolean).join('\n- ')}`);
  }
  parts.push(`Category: ${category}`);
  return parts.join('\n\n').slice(0, 8000);
}

// ── Shared Browser Session & Runtime State ──────────────────────────────────

let sharedBrowser: Browser | null = null;
let sharedContext: BrowserContext | null = null;
let sessionAuthenticated = false;
let sessionAuthenticatedFor: string | null = null;
let stopRequested = false;
let activePromise: Promise<HireDoorScanState> | null = null;
let remainingQueue: QueuedJobRef[] = [];
let lastRunOptions: Required<Pick<HireDoorScanOptions, 'category' | 'mode' | 'limit' | 'maxPages' | 'batchSize'>> & {
  pages: number[];
} | null = null;

let checkpointHydrated = false;
const HIREDOOR_CHECKPOINT_DOC = 'hiredoor';
const MAX_RECENT_SAVES = 40;
let recentSaves: HireDoorRecentSave[] = [];

let state: HireDoorScanState = {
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
  officialUrlsCount: 0,
  linkedinFallbackCount: 0,
  queuedUnresolvedCount: 0,
  pendingRetryCount: 0,
  draftsSavedCount: 0,
  rejectedCount: 0,
  sharedFormSkippedCount: 0,
  globalPendingQueueCount: 0,
  errorsCount: 0,
  durationMs: 0,
  jobsPerMinute: 0,
  stoppedAtDuplicate: false,
  canResume: false,
  remainingCount: 0,
  lastError: null,
  interrupted: false,
  lastHeartbeatAt: null,
  recentSaves: [],
};

function updateMetrics() {
  if (state.startedAt && state.isActive) {
    const elapsed = Math.max(0, Date.now() - Date.parse(state.startedAt));
    state.durationMs = elapsed;
    const mins = elapsed / 60_000;
    state.jobsPerMinute = mins > 0.05 && state.processedCount > 0 ? Math.round((state.processedCount / mins) * 10) / 10 : 0;
  }
  state.remainingCount = remainingQueue.length;
  state.canResume = !state.isActive && remainingQueue.length > 0 && state.status !== 'completed';
  state.recentSaves = recentSaves.slice(-MAX_RECENT_SAVES);
}

interface HireDoorCheckpointDoc {
  state?: Partial<HireDoorScanState>;
  remainingQueue?: QueuedJobRef[];
  lastRunOptions?: typeof lastRunOptions;
  recentSaves?: HireDoorRecentSave[];
  heartbeatAt?: string;
  updated_at?: string;
}

async function persistHireDoorCheckpoint(): Promise<void> {
  if (!isFirestoreConfigured()) return;
  const nowIso = new Date().toISOString();
  state.lastHeartbeatAt = nowIso;
  updateMetrics();
  await setFirestoreDoc('sync_checkpoints', HIREDOOR_CHECKPOINT_DOC, {
    state: { ...state, recentSaves: undefined },
    remainingQueue: remainingQueue.slice(0, 2000),
    lastRunOptions,
    recentSaves: recentSaves.slice(-MAX_RECENT_SAVES),
    heartbeatAt: nowIso,
    updated_at: nowIso,
  }).catch(() => {});
}

export async function hydrateHireDoorCheckpoint(force = false): Promise<void> {
  if (!isFirestoreConfigured()) return;
  if (activePromise) return;
  if (checkpointHydrated && !force) return;
  checkpointHydrated = true;
  await hydrateSourceLogsFromFirestore(SOURCE_ID);
  try {
    const doc = await getFirestoreDoc<HireDoorCheckpointDoc>('sync_checkpoints', HIREDOOR_CHECKPOINT_DOC);
    if (!doc?.data) return;
    const savedState = doc.data.state;
    const savedQueue = Array.isArray(doc.data.remainingQueue)
      ? doc.data.remainingQueue.filter((q): q is QueuedJobRef => Boolean(q?.url && (q.category === 'Tech' || q.category === 'Non-Tech')))
      : [];
    if (Array.isArray(doc.data.recentSaves)) {
      recentSaves = doc.data.recentSaves.slice(-MAX_RECENT_SAVES);
    }
    if (doc.data.lastRunOptions) {
      lastRunOptions = doc.data.lastRunOptions;
    }
    remainingQueue = savedQueue;
    if (savedState && typeof savedState === 'object') {
      const wasRunning = savedState.status === 'running' || savedState.isActive === true;
      state = {
        ...state,
        ...savedState,
        isActive: false,
        status: wasRunning ? (savedQueue.length > 0 ? 'stopped' : 'failed') : (savedState.status ?? 'idle'),
        interrupted: wasRunning,
        currentStep: wasRunning
          ? savedQueue.length > 0
            ? `Interrupted — ${savedQueue.length} queued ready to resume`
            : 'Interrupted before queue persisted'
          : (savedState.currentStep ?? state.currentStep),
        message: wasRunning
          ? `Recovered interrupted scan (${savedState.savedCount ?? 0} saved, ${savedQueue.length} remaining).`
          : (savedState.message ?? state.message),
        lastHeartbeatAt: doc.data.heartbeatAt ?? doc.data.updated_at ?? null,
      };
    }
    updateMetrics();
  } catch {
    checkpointHydrated = false;
  }
}

export async function recoverInterruptedHireDoorScan(): Promise<{ recovered: boolean; remainingCount: number }> {
  await hydrateHireDoorCheckpoint(true);
  if (state.interrupted && remainingQueue.length > 0 && !activePromise) {
    log(`Recovered interrupted HireDoor scan with ${remainingQueue.length} remaining jobs.`, 'warn');
    return { recovered: true, remainingCount: remainingQueue.length };
  }
  return { recovered: false, remainingCount: remainingQueue.length };
}

function log(
  message: string,
  level: 'info' | 'warn' | 'error' = 'info',
  patch?: Partial<HireDoorScanState>,
) {
  if (patch) Object.assign(state, patch);
  updateMetrics();
  emitScanLog({
    sourceId: SOURCE_ID,
    sourceName: SOURCE_NAME,
    scanRunId: state.scanRunId,
    level,
    message,
    meta: {
      status: state.status,
      processed: state.processedCount,
      total: state.totalToScrape,
      saved: state.savedCount,
      duplicates: state.duplicateCount,
      errors: state.errorsCount,
    },
  });
}

async function launchBrowser(): Promise<Browser> {
  if (sharedBrowser && sharedBrowser.isConnected()) return sharedBrowser;
  const { chromium } = await import('playwright');
  const args = [
    '--disable-background-networking',
    '--disable-extensions',
    '--disable-dev-shm-usage',
    '--no-sandbox',
    '--disable-setuid-sandbox',
  ];
  if (IS_RENDER_LINUX) {
    const shell = (await import('@sparticuz/chromium')).default;
    shell.setGraphicsMode = false;
    sharedBrowser = await chromium.launch({
      headless: true,
      executablePath: await shell.executablePath(),
      args: [
        ...args,
        '--disable-gpu',
        '--disable-software-rasterizer',
        '--no-zygote',
        '--disable-features=site-per-process,TranslateUI',
        '--disable-renderer-backgrounding',
        '--disable-breakpad',
        '--js-flags=--max-old-space-size=192',
      ],
    });
  } else {
    sharedBrowser = await chromium.launch({ headless: true, args });
  }
  sharedBrowser.on('disconnected', () => {
    sharedBrowser = null;
    sharedContext = null;
    sessionAuthenticated = false;
    sessionAuthenticatedFor = null;
  });
  return sharedBrowser;
}

async function ensureContext(): Promise<BrowserContext> {
  const browser = await launchBrowser();
  if (sharedContext) {
    try {
      // Probe context liveness
      sharedContext.pages();
      return sharedContext;
    } catch {
      sharedContext = null;
      sessionAuthenticated = false;
      sessionAuthenticatedFor = null;
    }
  }
  sharedContext = await browser.newContext({
    userAgent: USER_AGENT,
    viewport: { width: 1280, height: 800 },
    serviceWorkers: 'block',
  });
  return sharedContext;
}

async function setupFastPage(page: Page, blockStylesheets = true): Promise<void> {
  page.setDefaultNavigationTimeout(20_000);
  page.setDefaultTimeout(20_000);
  await page.route('**/*', (route) => {
    const req = route.request();
    const type = req.resourceType();
    const url = req.url().toLowerCase();
    if (
      type === 'image' ||
      type === 'media' ||
      type === 'font' ||
      (blockStylesheets && type === 'stylesheet') ||
      url.includes('google-analytics') ||
      url.includes('googletagmanager') ||
      url.includes('clarity.ms') ||
      url.includes('mixpanel') ||
      url.includes('connect.facebook.net') ||
      url.includes('sentry.io') ||
      url.includes('doubleclick') ||
      url.includes('hotjar')
    ) {
      return route.abort().catch(() => { });
    }
    return route.continue().catch(() => { });
  });
}

async function installWindowOpenHook(page: Page): Promise<void> {
  await page.addInitScript(() => {
    // Guard against tsx/esbuild keepNames injecting __name(...) into page.evaluate callbacks
    const g = globalThis as unknown as { __name?: <T>(fn: T) => T; __mvApplyUrl?: string | null };
    if (typeof g.__name !== 'function') {
      g.__name = <T>(fn: T) => fn;
    }
    g.__mvApplyUrl = null;
    const orig = window.open.bind(window);
    window.open = function (url?: string | URL, target?: string, features?: string) {
      if (url) {
        g.__mvApplyUrl = String(url);
      }
      return orig(url, target, features);
    };
  });
}

async function closeBrowserSession(): Promise<void> {
  sessionAuthenticated = false;
  sessionAuthenticatedFor = null;
  const ctx = sharedContext;
  const br = sharedBrowser;
  sharedContext = null;
  sharedBrowser = null;
  if (ctx) await ctx.close().catch(() => { });
  if (br) await br.close().catch(() => { });
}

async function ensureAuthenticatedSession(context: BrowserContext, cfg: HireDoorConfig): Promise<boolean> {
  if (!cfg.email || !cfg.password) {
    log('No HireDoor credentials configured in backend .env; using public access.', 'warn');
    return false;
  }
  if (sessionAuthenticated && sessionAuthenticatedFor === cfg.email) {
    const cookies = await context.cookies(cfg.baseUrl).catch(() => []);
    if (cookies.some((c) => /session|token|auth|hd_/i.test(c.name))) {
      log(`Reusing authenticated HireDoor session for ${maskEmail(cfg.email)}.`);
      return true;
    }
    sessionAuthenticated = false;
  }

  const page = await context.newPage();
  await setupFastPage(page, false);
  try {
    const maxAttempts = 2;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        log(
          `Authenticating at ${cfg.baseUrl}/login (attempt ${attempt}/${maxAttempts}, account: ${maskEmail(cfg.email)})`,
          'info',
          { currentStep: 'Logging in to HireDoor' },
        );
        await page.goto(`${cfg.baseUrl}/login`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
        await sleep(1500);

        const html = await page.content().catch(() => '');
        if (CAPTCHA_RE.test(html)) {
          throw new Error('Anti-bot / CAPTCHA challenge detected on login page — aborting.');
        }

        // Select Sign in tab if present
        await page
          .evaluate(() => {
            const candidates = Array.from(document.querySelectorAll('button, [role="tab"]'));
            const signInTab = candidates.find(
              (el) => el.textContent?.trim().toLowerCase() === 'sign in' && el.getAttribute('type') === 'button',
            );
            if (signInTab instanceof HTMLElement) signInTab.click();
          })
          .catch(() => { });
        await sleep(600);

        const emailInput = page.locator('input[type="email"]').first();
        await emailInput.waitFor({ state: 'visible', timeout: 15_000 });
        await emailInput.fill(cfg.email);

        const passInput = page.locator('input[type="password"]').first();
        await passInput.fill(cfg.password);

        await Promise.all([
          page.waitForURL((url) => !url.pathname.includes('/login'), { timeout: 20_000 }).catch(() => { }),
          page
            .evaluate(() => {
              const btn =
                document.querySelector<HTMLButtonElement>('button[type="submit"]') ||
                Array.from(document.querySelectorAll('button')).find((b) =>
                  /sign in|log in/i.test(b.innerText || ''),
                );
              btn?.click();
            })
            .catch(() => { }),
        ]);
        await sleep(2000);

        const cookies = await context.cookies(cfg.baseUrl).catch(() => []);
        const hasSessionCookie = cookies.some((c) => /hd_session|session|token|auth/i.test(c.name));
        const loggedIn = !page.url().includes('/login') || hasSessionCookie;

        if (loggedIn) {
          sessionAuthenticated = true;
          sessionAuthenticatedFor = cfg.email;
          log(`HireDoor session authenticated for ${maskEmail(cfg.email)}.`);
          return true;
        }

        const errText = await page
          .evaluate(() => {
            const el = document.querySelector('[role="alert"], .text-destructive, .text-red-500, .toast');
            return el?.textContent?.trim() || '';
          })
          .catch(() => '');
        throw new Error(errText ? `Credentials rejected: ${errText}` : 'Still on /login after submit');
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/captcha|anti-bot/i.test(msg)) throw err;
        log(`Login attempt ${attempt} failed: ${msg}`, attempt < maxAttempts ? 'warn' : 'error');
        if (attempt < maxAttempts) await sleep(2500);
      }
    }
    return false;
  } finally {
    await page.close().catch(() => { });
  }
}

async function extractLinksOnPage(page: Page, baseUrl: string): Promise<string[]> {
  const baseHost = new URL(baseUrl).hostname.toLowerCase();
  const slugs = await page.evaluate((catSlugs) => {
    const blocked = new Set<string>(catSlugs);
    const chromeLinks = new Set(
      Array.from(document.querySelectorAll('footer a, nav a, header a')).map((a) => (a as HTMLAnchorElement).href),
    );
    const seen = new Set<string>();
    const out: string[] = [];
    for (const a of Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href*="/jobs/"]'))) {
      const href = a.href;
      if (!href || seen.has(href) || chromeLinks.has(href)) continue;
      if (href.endsWith('/jobs') || href.endsWith('/jobs/')) continue;
      const slug = href.split('/jobs/')[1]?.split('?')[0]?.split('#')[0]?.replace(/\/+$/, '')?.toLowerCase();
      if (!slug) continue;
      if (blocked.has(slug) || blocked.has(slug.replace(/-jobs$/, '')) || slug.startsWith('jobs-in-')) continue;
      if (!/-[a-f0-9]{4,10}$/i.test(slug)) continue;
      seen.add(href);
      out.push(href);
    }
    return out;
  }, Array.from(CATEGORY_SLUGS));

  return slugs
    .map((u) => {
      try {
        const parsed = new URL(u);
        return parsed.hostname.toLowerCase().includes(baseHost) || isHireDoorHost(u, baseHost)
          ? `${baseUrl}/jobs/${extractExternalId(u)}`
          : u;
      } catch {
        return u;
      }
    })
    .filter((u) => Boolean(extractExternalId(u)));
}

async function fetchLinksFallback(
  context: BrowserContext,
  pageUrl: string,
  baseUrl: string,
): Promise<string[]> {
  const cookies = await context.cookies(baseUrl).catch(() => []);
  const cookieHeader = cookies.map((c) => `${c.name}=${c.value}`).join('; ');
  const res = await fetch(pageUrl, {
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'text/html,application/xhtml+xml',
      ...(cookieHeader ? { Cookie: cookieHeader } : {}),
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) return [];
  const html = await res.text();
  if (CAPTCHA_RE.test(html)) throw new Error('Anti-bot / CAPTCHA challenge detected during HTTP fetch.');
  return extractHireDoorJobLinksFromHtml(html, baseUrl);
}

async function loadExistingHireDoorExternalIds(): Promise<Set<string>> {
  const known = new Set<string>();
  // In Firebase-only ingestion mode, preload directly from Firestore (single indexed query, ~160 docs).
  if (!shouldWriteToSupabaseTransition()) {
    if (isFirestoreConfigured()) {
      try {
        const docs = await runFirestoreQuery<{ sources?: Array<{ externalId?: unknown; jobDetailsUrl?: unknown }>; job_details_url?: unknown }>(
          {
            from: [{ collectionId: 'jobs' }],
            where: { fieldFilter: { field: { fieldPath: 'source_id' }, op: 'EQUAL', value: { stringValue: SOURCE_ID } } },
            select: { fields: [{ fieldPath: 'sources' }, { fieldPath: 'job_details_url' }] },
            limit: 500,
          },
          500,
        );
        for (const d of docs) {
          if (typeof d.data.job_details_url === 'string') {
            const ext = extractExternalId(d.data.job_details_url);
            if (ext) known.add(ext);
          }
          if (Array.isArray(d.data.sources)) {
            for (const src of d.data.sources) {
              if (typeof src?.externalId === 'string' && src.externalId.trim()) {
                known.add(src.externalId.trim().toLowerCase());
              }
              if (typeof src?.jobDetailsUrl === 'string' && src.jobDetailsUrl.trim()) {
                const ext = extractExternalId(src.jobDetailsUrl);
                if (ext) known.add(ext);
              }
            }
          }
        }
      } catch (err) {
        log(`Warning: Firestore HireDoor ID preload skipped: ${err instanceof Error ? err.message : String(err)}`, 'warn');
      }
    }
    return known;
  }
  const admin = getSupabaseAdminClient();
  if (!admin) return known;
  try {
    const pageSize = 1000;
    for (let from = 0; from < 10_000; from += pageSize) {
      const { data, error } = await admin
        .from('jobs')
        .select('job_details_url, sources')
        .eq('source_id', SOURCE_ID)
        .range(from, from + pageSize - 1);
      if (error) {
        log(`Warning: could not preload existing HireDoor IDs: ${error.message}`, 'warn');
        break;
      }
      if (!data?.length) break;
      for (const row of data) {
        if (row.job_details_url) {
          const ext = extractExternalId(String(row.job_details_url));
          if (ext) known.add(ext);
        }
        if (Array.isArray(row.sources)) {
          for (const src of row.sources as Array<{ externalId?: unknown; jobDetailsUrl?: unknown }>) {
            if (typeof src?.externalId === 'string' && src.externalId.trim()) {
              known.add(src.externalId.trim().toLowerCase());
            }
            if (typeof src?.jobDetailsUrl === 'string' && src.jobDetailsUrl.trim()) {
              const ext = extractExternalId(src.jobDetailsUrl);
              if (ext) known.add(ext);
            }
          }
        }
      }
      if (data.length < pageSize) break;
    }
  } catch (err) {
    log(`Warning: existing HireDoor ID preload failed: ${err instanceof Error ? err.message : String(err)}`, 'warn');
  }
  return known;
}

async function scrapeListingPages(
  context: BrowserContext,
  cfg: HireDoorConfig,
  categories: Array<'Tech' | 'Non-Tech'>,
  mode: HireDoorMode,
  limit: number,
  maxPages: number,
  targetPages: number[],
  existingIds: Set<string>,
): Promise<QueuedJobRef[]> {
  const queued: QueuedJobRef[] = [];
  const seenUrls = new Set<string>();
  const baseHost = new URL(cfg.baseUrl).hostname;
  let totalPagesScanned = 0;

  const crawlCategory = async (category: 'Tech' | 'Non-Tech'): Promise<void> => {
    const listingPage = await context.newPage();
    await setupFastPage(listingPage, true);
    try {
      if (stopRequested) return;
      const baseListingUrl = category === 'Non-Tech' ? `${cfg.baseUrl}/non-tech` : `${cfg.baseUrl}/jobs`;
      const hasJobLimit = limit > 0;
      const hasPageLimit = maxPages > 0;
      let catQueued = 0;
      let stoppedAtDup = false;
      let consecutiveExistingDups = 0;
      const dupStopThreshold = envInt('HIREDOOR_DUP_STOP_THRESHOLD', 10, 2, 100);
      const seenPageFingerprints = new Set<string>();
      const seenCategoryUrls = new Set<string>();

      log(
        `Scanning ${category} listings (${baseListingUrl}, mode: ${mode}, limit: ${hasJobLimit ? limit : 'unlimited'}, maxPages: ${hasPageLimit ? maxPages : 'unlimited'})`,
        'info',
        {
          currentCategory: category,
          currentStep: `Scanning ${category} listings`,
        },
      );

      let pageIdx = 0;
      while (true) {
        if (stopRequested || stoppedAtDup || (mode !== 'pages' && hasJobLimit && catQueued >= limit)) break;
        const pageNum = mode === 'pages' ? (targetPages.length > 0 ? targetPages[pageIdx] : pageIdx === 0 ? 1 : 0) : pageIdx + 1;
        if (!pageNum || (mode !== 'pages' && hasPageLimit && pageNum > maxPages)) break;
        pageIdx++;
        if (mode === 'pages' && pageIdx > (targetPages.length || 1)) break;
        const pageUrl = pageNum === 1 ? baseListingUrl : `${baseListingUrl}?page=${pageNum}`;
        state.currentPage = pageNum;
        totalPagesScanned++;
        state.totalPagesScanned = totalPagesScanned;
        log(`[${category}] Page ${pageNum}: ${pageUrl}`, 'info', {
          currentStep: `Scanning ${category} page ${pageNum}`,
        });

        let urls: string[] = [];
        try {
          await listingPage.goto(pageUrl, { waitUntil: 'domcontentloaded', timeout: 18_000 });
          await listingPage.locator('a[href*="/jobs/"]').first().waitFor({ state: 'attached', timeout: 4500 }).catch(() => { });
          const html = await listingPage.content().catch(() => '');
          if (CAPTCHA_RE.test(html)) {
            throw new Error(`Anti-bot / CAPTCHA detected on ${pageUrl} — stopping scan.`);
          }

          urls = await extractLinksOnPage(listingPage, cfg.baseUrl);
          if (!urls.length) {
            // Only force vertical toggle click & wait if links weren't already rendered
            await listingPage
              .evaluate(
                ({ isNonTech, host }) => {
                  try {
                    const val = isNonTech ? 'non-tech' : 'tech';
                    localStorage.setItem('hd-vertical', val);
                    document.cookie = `hd-vertical=${val}; path=/; domain=${host}`;
                    const btn = Array.from(document.querySelectorAll('button')).find(
                      (b) => b.innerText.trim().toLowerCase() === val,
                    );
                    if (btn) btn.click();
                  } catch {
                    // Ignore toggle errors
                  }
                },
                { isNonTech: category === 'Non-Tech', host: baseHost },
              )
              .catch(() => { });
            await sleep(400);
            urls = await extractLinksOnPage(listingPage, cfg.baseUrl);
            if (!urls.length) {
              urls = extractHireDoorJobLinksFromHtml(html, cfg.baseUrl);
            }
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (/captcha|anti-bot/i.test(msg)) throw err;
          log(`Playwright navigation note on ${pageUrl}: ${msg}. Trying HTTP fetch fallback...`, 'warn');
          urls = await fetchLinksFallback(context, pageUrl, cfg.baseUrl).catch(() => []);
        }

        if (!urls.length) {
          log(`[${category}] No job links found on page ${pageNum}. Stopping vertical crawl.`, 'warn');
          break;
        }

        const pageFingerprint = Array.from(new Set(urls)).sort().join('|');
        if (seenPageFingerprints.has(pageFingerprint)) {
          state.duplicateCount += urls.length;
          log(
            `[${category}] Page ${pageNum}: ${urls.length} cards repeated previous page (0 new queued, ${urls.length} duplicates). Stopping pagination.`,
            'info',
          );
          break;
        }
        seenPageFingerprints.add(pageFingerprint);

        let pageNew = 0;
        let pageDup = 0;
        let pageSeenDup = 0;
        for (const cardUrl of urls) {
          if (stopRequested) break;
          if (seenCategoryUrls.has(cardUrl) || seenUrls.has(cardUrl)) {
            pageDup++;
            pageSeenDup++;
            state.duplicateCount++;
            continue;
          }
          seenCategoryUrls.add(cardUrl);
          seenUrls.add(cardUrl);

          const extId = extractExternalId(cardUrl);
          if (extId && existingIds.has(extId)) {
            pageDup++;
            state.duplicateCount++;
            consecutiveExistingDups++;
            if (mode === 'incremental' && consecutiveExistingDups >= dupStopThreshold) {
              log(`[${category}] Reached ${consecutiveExistingDups} consecutive existing jobs (last: ${extId}). Stopping incremental crawl.`, 'info', {
                stoppedAtDuplicate: true,
              });
              stoppedAtDup = true;
              break;
            }
            continue;
          }
          consecutiveExistingDups = 0;

          pageNew++;
          catQueued++;
          queued.push({ url: cardUrl, category });
          state.newUrlsFound = queued.length;
          if (mode !== 'pages' && hasJobLimit && catQueued >= limit) break;
        }

        log(
          `[${category}] Page ${pageNum}: ${urls.length} cards (${pageNew} new queued, ${pageDup} duplicates [${pageSeenDup} repeated/seen, ${pageDup - pageSeenDup} existing]).`,
        );
      }
    } finally {
      await listingPage.close().catch(() => { });
    }
  };

  // On Render free tier (512MB RAM), crawl sequentially to avoid dual-renderer OOM/hangs.
  if (process.platform === 'linux' && process.env.RENDER_GIT_COMMIT) {
    for (const cat of categories) {
      if (stopRequested) break;
      await crawlCategory(cat);
    }
  } else {
    await Promise.all(categories.map((cat) => crawlCategory(cat)));
  }
  return queued;
}

async function extractJobDetail(
  context: BrowserContext,
  workerPage: Page,
  jobUrl: string,
  baseHost: string,
): Promise<{ detail: ExtractedJobDetail; officialApplyUrl: string | null }> {
  let capturedApplyUrl: string | null = null;

  const responseHandler = async (res: PwResponse) => {
    try {
      if (res.url().includes('/api/apply/')) {
        const json = (await res.json().catch(() => null)) as { applicationLink?: string } | null;
        if (json?.applicationLink && typeof json.applicationLink === 'string') {
          const link = cleanApplyUrl(json.applicationLink);
          if (link && !isHireDoorHost(link, baseHost)) {
            capturedApplyUrl = link;
          }
        }
      }
    } catch {
      // Ignore response read failures
    }
  };

  const popupHandler = async (popup: Page) => {
    try {
      const opener = await popup.opener().catch(() => null);
      if (opener !== workerPage) return;
      await popup.waitForLoadState('domcontentloaded', { timeout: 6000 }).catch(() => { });
      const u = popup.url();
      if (u && u !== 'about:blank' && !isHireDoorHost(u, baseHost)) {
        capturedApplyUrl = cleanApplyUrl(u);
      }
      await popup.close().catch(() => { });
    } catch {
      // Ignore popup inspection errors
    }
  };

  workerPage.on('response', responseHandler);
  context.on('page', popupHandler);

  try {
    try {
      await workerPage.goto(jobUrl, { waitUntil: 'domcontentloaded', timeout: 15_000 });
    } catch {
      await sleep(400);
      await workerPage.goto(jobUrl, { waitUntil: 'domcontentloaded', timeout: 10_000 }).catch(() => { });
    }
    await workerPage.locator('h1').first().waitFor({ state: 'attached', timeout: 4500 }).catch(() => { });

    const html = await workerPage.content().catch(() => '');
    if (CAPTCHA_RE.test(html)) {
      throw new Error('Anti-bot / CAPTCHA detected on job detail page — aborting.');
    }

    const fromPayload = extractDirectApplyLinkFromHtml(html);
    if (fromPayload && !isHireDoorHost(fromPayload, baseHost)) {
      capturedApplyUrl = cleanApplyUrl(fromPayload);
    }

    const detail = await workerPage.evaluate(() => {
      let title = document.querySelector('h1')?.innerText?.trim() || '';
      if (!title) {
        for (const s of Array.from(document.querySelectorAll('script[type="application/ld+json"]'))) {
          try {
            const parsed = JSON.parse(s.textContent || '{}');
            if (parsed['@type'] === 'JobPosting' && typeof parsed.title === 'string') {
              title = parsed.title.trim();
              break;
            }
          } catch {
            // Ignore invalid JSON-LD
          }
        }
      }
      if (!title && document.title) {
        const t = document.title.split('|')[0]?.split('-')[0]?.trim() || '';
        if (t && !/hiredoor|login|404|not found/i.test(t)) title = t;
      }

      const companyEl =
        document.querySelector('h1')?.previousElementSibling || document.querySelector('a[href*="/companies/"]');
      const companyName = companyEl?.textContent?.trim() || '';

      let companyLogo = '';
      const header =
        document.querySelector('h1')?.closest('header, section, div.grid, div.flex, div[class*="header"], div[class*="hero"], div[class*="banner"]') ||
        document.querySelector('h1')?.parentElement?.parentElement;
      if (header) {
        const img = Array.from(header.querySelectorAll('img')).find((el) => {
          const src = (el.src || '').toLowerCase();
          const alt = (el.alt || '').toLowerCase();
          if (!src || src.startsWith('data:')) return false;
          if (/hiredoor-logo|hiredoor_logo|googleusercontent|avatar/.test(src)) return false;
          if (/linkedin|instagram|whatsapp|facebook|twitter|youtube|discord|telegram/.test(src + ' ' + alt)) return false;
          return /\/companies\/|\/company\/|\/employers\/|logo/.test(src) || alt.includes('logo');
        });
        if (img) companyLogo = img.src;
      }

      const bodyText = document.body.innerText || '';

      const headings = Array.from(document.querySelectorAll('h2, h3, h4, div, span'));
      let description = '';
      let respRaw = '';
      let reqRaw = '';
      let skillsRaw = '';
      for (const n of headings) {
        const key = (n.textContent || '').trim().toLowerCase();
        if (!key || key.length > 32) continue;
        const nextEl = n.nextElementSibling;
        const val =
          key === 'required skills' && nextEl
            ? Array.from(nextEl.querySelectorAll('li, span, a, button'))
                .map((c) => (c.textContent || '').trim())
                .filter((t) => t.length >= 2 && t.length <= 45)
                .join('\n') || (nextEl.textContent?.trim() || '')
            : (nextEl?.textContent?.trim() || '') ||
              (n.parentElement?.textContent?.replace(n.textContent || '', '').trim() || '');
        if (!val) continue;
        if (!description && key === 'about the role') description = val;
        else if (!respRaw && key === 'responsibilities') respRaw = val;
        else if (!reqRaw && key === 'requirements') reqRaw = val;
        else if (!skillsRaw && key === 'required skills') skillsRaw = val;
      }

      const wmMatch = bodyText.match(/Work mode\s*\n*([A-Za-z-]+)/i);
      const rawWm = wmMatch?.[1]?.trim() || 'Remote';
      const workMode: 'Remote' | 'Hybrid' | 'On-site' = /remote/i.test(rawWm)
        ? 'Remote'
        : /hybrid/i.test(rawWm)
          ? 'Hybrid'
          : 'On-site';

      let jobType = 'Full-time';
      if (/\bInternship\b/i.test(bodyText)) jobType = 'Internship';
      else if (/\bContract\b/i.test(bodyText)) jobType = 'Contract';
      else if (/\bPart-time\b/i.test(bodyText)) jobType = 'Part-time';

      const salary = bodyText.match(/(?:Salary|Stipend)\s*\n*([₹$€£][^\n]+)/i)?.[1]?.trim() || '';
      const location =
        bodyText.match(/Location\s*\n*([^\n]+)/i)?.[1]?.trim() || (workMode === 'Remote' ? 'Remote' : 'India');
      const eligibleBatch = bodyText.match(/Eligible batch\s*\n*([^\n]+)/i)?.[1]?.trim() || '';
      const experience = bodyText.match(/Experience:\s*([^\n]+)/i)?.[1]?.trim() || eligibleBatch;

      const postedTime =
        bodyText.match(
          /(\d+\s*(?:m|h|d|w|mo|y|min|mins|minute|minutes|hour|hours|day|days|week|weeks|month|months|year|years)\s*ago)/i,
        )?.[1] || '';

      return {
        title,
        companyName,
        companyLogo,
        workMode,
        jobType,
        salary,
        location,
        eligibleBatch,
        experience,
        description: description || bodyText.slice(0, 1200),
        responsibilities: respRaw
          ? respRaw.split('\n').map((s) => s.trim().replace(/^[•\-*]\s*/, '')).filter((s) => s.length > 2).slice(0, 40)
          : [],
        requirements: reqRaw
          ? reqRaw.split('\n').map((s) => s.trim().replace(/^[•\-*]\s*/, '')).filter((s) => s.length > 2).slice(0, 40)
          : [],
        tags: skillsRaw
          ? skillsRaw.split('\n').map((s) => s.trim().replace(/^[•\-*]\s*/, '')).filter((s) => s.length > 2).slice(0, 40)
          : [],
        bodyText: bodyText.slice(0, 8000),
        postedTime,
      };
    });

    // If not yet found in serialized payload, trigger Apply button and poll early for /api/apply/, window.open, or popup
    // Bail out immediately if HireDoor redirects to /login or /premium (no wasted wait).
    if (!capturedApplyUrl) {
      const applyBtn = workerPage.locator('button:has-text("Apply Now"), button:has-text("Apply for this job"), a:has-text("Apply Now")').first();
      const hasBtn = (await applyBtn.count().catch(() => 0)) > 0;
      if (hasBtn) {
        await applyBtn.click({ timeout: 2500 }).catch(() => { });
        const deadline = Date.now() + 1200;
        while (!capturedApplyUrl && Date.now() < deadline) {
          const curUrl = workerPage.url();
          if (/\/(login|premium)(\/|\?|$)/i.test(curUrl)) break;
          const hookNow = await workerPage
            .evaluate(() => (window as unknown as { __mvApplyUrl?: string | null }).__mvApplyUrl || null)
            .catch(() => null);
          if (hookNow && !isHireDoorHost(hookNow, baseHost)) {
            capturedApplyUrl = cleanApplyUrl(hookNow);
            break;
          }
          await sleep(80);
        }
      }
    }

    // Fallback: inspect explicit ATS / Google Form / careers apply links on page
    if (!capturedApplyUrl) {
      const fallbackLink = await workerPage
        .evaluate((patterns) => {
          const anchors = Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href]'));
          for (const a of anchors) {
            const href = (a.href || '').trim();
            const text = (a.innerText || '').trim().toLowerCase();
            if (!href || href.startsWith('javascript:')) continue;
            if (/hiredoor\.in|whatsapp\.com\/channel|linkedin\.com\/company/i.test(href)) continue;
            if (/^official website$|^website$|^home$|^homepage$/i.test(text)) continue;
            const low = href.toLowerCase();
            if (patterns.some((p) => low.includes(p)) || /\/careers\/|\/apply\/|\/jobs\//.test(low)) {
              return href;
            }
          }
          const gForm = (document.body.innerText || '').match(
            /https?:\/\/(?:docs\.google\.com\/forms\/d\/[^\s"'>)]+|forms\.gle\/[a-zA-Z0-9_-]+)/i,
          );
          if (gForm && !gForm[0].includes('1FAIpQLSfQWc_lv_mvwR3mbksJyjCTUjiOgEFjty8N36em97v2diOP_w')) {
            return gForm[0];
          }
          return null;
        }, ATS_LINK_PATTERNS)
        .catch(() => null);
      if (fallbackLink && !isHireDoorHost(fallbackLink, baseHost)) {
        capturedApplyUrl = cleanApplyUrl(fallbackLink);
      }
    }

    return { detail, officialApplyUrl: capturedApplyUrl };
  } finally {
    workerPage.off('response', responseHandler);
    context.off('page', popupHandler);
  }
}

async function flushBatch(batch: NormalizedJob[], queueKeysToAck: string[] = []): Promise<boolean> {
  if (!batch.length) return true;
  const deduped = deduplicateJobs(batch);
  let inserted = 0;
  let updated = 0;
  let skipped = 0;
  let persistedOk = false;
  const errors: string[] = [];

  if (shouldWriteToFirestoreIngestion()) {
    try {
      const fb = await persistJobsToFirestorePrimary(deduped);
      inserted = fb.jobs.inserted;
      updated = fb.jobs.updated;
      skipped = Math.max(0, deduped.length - inserted - updated);
      errors.push(...fb.companies.errors, ...fb.jobs.errors);
      if (!fb.jobs.quotaBlocked && fb.jobs.errors.length === 0) {
        persistedOk = true;
      }
    } catch (err) {
      errors.push(`firebase: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const admin = getSupabaseAdminClient();
  if (admin && shouldWriteToSupabaseTransition()) {
    try {
      const sb = await persistJobs(admin, deduped);
      if (!shouldWriteToFirestoreIngestion()) {
        inserted = sb.inserted;
        updated = sb.updated;
        skipped = sb.skipped;
        persistedOk = sb.errors.length === 0;
      }
      errors.push(...sb.errors);
    } catch (err) {
      errors.push(`supabase: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  state.savedCount += inserted;
  state.updatedCount += updated;
  state.duplicateCount += skipped;

  if (persistedOk) {
    if (inserted > 0 || updated > 0) {
      clearFirestoreCatalogCache();
      clearPublicJobsCache();
    }
    for (const j of deduped) {
      const isLi = /linkedin\.com\/jobs\/view\/\d+/i.test(j.applyUrl);
      const isContact = /^(mailto:|tel:)/i.test(j.applyUrl);
      recentSaves.push({
        title: j.title,
        companyName: j.companyName,
        applyUrl: j.applyUrl,
        destinationType: isLi ? 'linkedin' : isContact ? 'contact' : 'official',
        applyChannelLabel: isLi ? 'Apply on LinkedIn' : isContact ? 'Direct Contact' : 'Apply Now',
        persistedAt: new Date().toISOString(),
      });
    }
    if (recentSaves.length > MAX_RECENT_SAVES) {
      recentSaves = recentSaves.slice(-MAX_RECENT_SAVES);
    }
    // Acknowledge queue entries ONLY after successful Firestore persistence
    for (const k of queueKeysToAck) {
      await sharedDiscoveryQueue.acknowledgeDurable(k).catch(() => {});
    }
  }

  if (errors.length) {
    state.errorsCount += errors.length;
    state.lastError = errors[0];
    log(`Batch persist warnings: ${errors.slice(0, 3).join(' | ')}`, 'warn');
  } else {
    log(
      `Batch saved: +${inserted} inserted, ${updated} updated, ${skipped} duplicates (total saved: ${state.savedCount}).`,
    );
  }
  await persistHireDoorCheckpoint();
  return persistedOk;
}

async function recordScanRunStart(scanRunId: string): Promise<void> {
  if (shouldWriteToFirestoreIngestion()) {
    await recordFirestoreScanRun({
      id: scanRunId,
      source_id: SOURCE_ID,
      status: 'running',
      started_at: new Date().toISOString(),
    }).catch(() => {});
  }
  const admin = getSupabaseAdminClient();
  if (!admin) return;
  await admin
    .from('scan_runs')
    .insert({
      id: scanRunId,
      source_id: SOURCE_ID,
      status: 'running',
      started_at: new Date().toISOString(),
    })
    .then(
      () => { },
      () => { },
    );
}

async function recordScanRunFinish(scanRunId: string): Promise<void> {
  const now = new Date().toISOString();
  const dbStatus = state.status === 'failed' ? 'failed' : 'completed';
  if (shouldWriteToFirestoreIngestion()) {
    await recordFirestoreScanRun({
      id: scanRunId,
      source_id: SOURCE_ID,
      status: dbStatus,
      finished_at: now,
      jobs_fetched: state.processedCount,
      jobs_inserted: state.savedCount,
      jobs_updated: state.updatedCount,
      error_count: state.errorsCount,
      meta: {
        mode: state.mode,
        category: state.category,
        pagesScanned: state.totalPagesScanned,
        duplicates: state.duplicateCount,
        skippedNoApply: state.skippedNoApplyCount,
        officialUrls: state.officialUrlsCount,
        linkedinFallbacks: state.linkedinFallbackCount,
        queuedUnresolved: state.queuedUnresolvedCount,
        stoppedAtDuplicate: state.stoppedAtDuplicate,
        stoppedByUser: state.status === 'stopped',
      },
    }).catch(() => {});
  }
  const admin = getSupabaseAdminClient();
  if (!admin) return;
  await Promise.all([
    admin
      .from('scan_runs')
      .update({
        status: dbStatus,
        finished_at: now,
        jobs_fetched: state.processedCount,
        jobs_inserted: state.savedCount,
        jobs_updated: state.updatedCount,
        error_count: state.errorsCount,
        meta: {
          mode: state.mode,
          category: state.category,
          pagesScanned: state.totalPagesScanned,
          duplicates: state.duplicateCount,
          skippedNoApply: state.skippedNoApplyCount,
          stoppedAtDuplicate: state.stoppedAtDuplicate,
          stoppedByUser: state.status === 'stopped',
        },
      })
      .eq('id', scanRunId)
      .then(() => { }, () => { }),
    admin
      .from('job_sources')
      .update({
        last_scan_at: now,
        last_status: dbStatus,
        last_error: state.lastError,
      })
      .eq('id', SOURCE_ID)
      .then(() => { }, () => { }),
  ]);
}

async function runScanInternal(resume: boolean, options: HireDoorScanOptions): Promise<HireDoorScanState> {
  const cfg = getHireDoorConfig();
  const baseHost = new URL(cfg.baseUrl).hostname.toLowerCase();
  const category: HireDoorCategory = options.category ?? lastRunOptions?.category ?? 'both';
  const mode: HireDoorMode = options.mode ?? lastRunOptions?.mode ?? 'incremental';
  const limit = Math.max(0, options.limit ?? lastRunOptions?.limit ?? cfg.maxJobsPerScan);
  const maxPages = Math.max(0, options.maxPages ?? lastRunOptions?.maxPages ?? cfg.maxPages);
  const batchSize = Math.min(100, Math.max(1, options.batchSize ?? lastRunOptions?.batchSize ?? cfg.batchSize));
  const pages = Array.from(new Set((options.pages ?? lastRunOptions?.pages ?? []).filter((p) => Number.isInteger(p) && p > 0))).sort(
    (a, b) => a - b,
  );

  lastRunOptions = { category, mode, limit, maxPages, batchSize, pages };
  stopRequested = false;

  const scanRunId = randomUUID();
  state = {
    ...state,
    status: 'running',
    isActive: true,
    interrupted: false,
    scanRunId,
    category,
    mode,
    startedAt: new Date().toISOString(),
    endedAt: null,
    currentStep: resume ? 'Resuming HireDoor scan...' : 'Launching Chromium session...',
    message: resume
      ? `Resuming ${remainingQueue.length} queued HireDoor jobs`
      : `Starting HireDoor ${category} scan (mode: ${mode}, limit: ${limit || 'unlimited'}, maxPages: ${maxPages || 'unlimited'})`,
    maxPages,
    lastError: null,
    ...(!resume
      ? {
        currentCategory: null,
        currentPage: 0,
        totalPagesScanned: 0,
        newUrlsFound: 0,
        totalToScrape: 0,
        processedCount: 0,
        savedCount: 0,
        updatedCount: 0,
        duplicateCount: 0,
        skippedNoApplyCount: 0,
        officialUrlsCount: 0,
        linkedinFallbackCount: 0,
        queuedUnresolvedCount: 0,
        pendingRetryCount: 0,
        draftsSavedCount: 0,
        rejectedCount: 0,
        sharedFormSkippedCount: 0,
        errorsCount: 0,
        stoppedAtDuplicate: false,
        canResume: false,
        remainingCount: 0,
      }
      : {}),
  };

  if (!resume) recentSaves = [];
  await recordScanRunStart(scanRunId);
  await persistHireDoorCheckpoint();
  log(
    `=== HIREDOOR SCAN ${resume ? 'RESUMED' : 'STARTED'} [Category: ${category} | Mode: ${mode} | Batch: ${batchSize} | Workers: ${WORKER_POOL_SIZE}] ===`,
  );

  const workerPages: Array<Page | null> = Array.from({ length: WORKER_POOL_SIZE }, () => null);
  const seenFormUrlToCompany = new Map<string, string>();
  const batch: NormalizedJob[] = [];
  const batchQueueKeys: string[] = [];
  let flushingPromise: Promise<void> | null = null;
  let totalProcessedSinceBrowserRecycle = 0;

  const flushBatchSerialized = async (forceAll: boolean): Promise<void> => {
    if (flushingPromise) await flushingPromise;
    if (batch.length === 0) return;
    if (!forceAll && batch.length < batchSize) return;
    const toFlush = batch.splice(0, batch.length);
    const toAck = batchQueueKeys.splice(0, batchQueueKeys.length);
    flushingPromise = flushBatch(toFlush, toAck).then(() => undefined).finally(() => {
      flushingPromise = null;
    });
    await flushingPromise;
  };

  try {
    let context = await ensureContext();
    const existingIdsPromise = resume ? null : loadExistingHireDoorExternalIds();
    await ensureAuthenticatedSession(context, cfg);

    if (!resume) {
      const categories: Array<'Tech' | 'Non-Tech'> =
        category === 'both' ? ['Tech', 'Non-Tech'] : [category];
      const existingIds = await existingIdsPromise!;
      log(`Loaded ${existingIds.size} existing HireDoor job IDs for duplicate detection.`);

      remainingQueue = await scrapeListingPages(
        context,
        cfg,
        categories,
        mode,
        limit,
        maxPages,
        pages,
        existingIds,
      );
      state.totalToScrape = remainingQueue.length;
      state.remainingCount = remainingQueue.length;
      log(`Queued ${remainingQueue.length} new job detail pages to extract (workers: ${WORKER_POOL_SIZE}, batch: ${batchSize}).`);
      await persistHireDoorCheckpoint();
    }

    const runWorker = async (workerIdx: number): Promise<void> => {
      let processedSinceRecycle = 0;

      const getWorkerPage = async (): Promise<Page> => {
        const current = workerPages[workerIdx];
        if (current && !current.isClosed()) return current;
        const p = await context.newPage();
        await setupFastPage(p, true);
        await installWindowOpenHook(p);
        workerPages[workerIdx] = p;
        return p;
      };

      while (remainingQueue.length > 0) {
        if (stopRequested) {
          if (workerIdx === 0) log('Stop requested by admin. Flushing pending batch and pausing queue...', 'warn');
          break;
        }

        // Periodically recycle browser on Render Free Tier to keep RSS well under 512MB
        if (
          IS_RENDER_LINUX &&
          WORKER_POOL_SIZE === 1 &&
          totalProcessedSinceBrowserRecycle > 0 &&
          totalProcessedSinceBrowserRecycle % BROWSER_RECYCLE_EVERY === 0
        ) {
          await flushBatchSerialized(true);
          const old = workerPages[workerIdx];
          if (old && !old.isClosed()) await old.close().catch(() => {});
          workerPages[workerIdx] = null;
          await closeBrowserSession();
          context = await ensureContext();
          await ensureAuthenticatedSession(context, cfg);
          log(`Recycled Chromium browser after ${totalProcessedSinceBrowserRecycle} jobs to free memory.`);
        } else if (processedSinceRecycle > 0 && processedSinceRecycle % WORKER_RECYCLE_EVERY === 0) {
          const old = workerPages[workerIdx];
          if (old && !old.isClosed()) await old.close().catch(() => { });
          workerPages[workerIdx] = null;
        }

        const item = remainingQueue.shift();
        if (!item) break;

        state.processedCount++;
        processedSinceRecycle++;
        totalProcessedSinceBrowserRecycle++;
        state.currentCategory = item.category;
        state.remainingCount = remainingQueue.length;
        log(
          `[${state.processedCount}/${state.totalToScrape}] (${item.category}) ${item.url}`,
          'info',
          { currentStep: `Extracting ${state.processedCount}/${state.totalToScrape}` },
        );

        try {
          const page = await getWorkerPage();
          const { detail, officialApplyUrl } = await extractJobDetail(context, page, item.url, baseHost);

          const cleanTitle = sanitizeText(detail.title);
          const cleanCompany = sanitizeText(detail.companyName) || 'Unknown Company';
          if (!cleanTitle || cleanTitle.length < 3 || /^open position$/i.test(cleanTitle)) {
            state.skippedNoApplyCount++;
            log(`Skipped invalid/empty title at ${item.url}`, 'warn');
            await persistHireDoorCheckpoint();
            continue;
          }

          const extId = extractExternalId(item.url);
          const cleanLocation = sanitizeText(detail.location) || null;
          const cleanDesc = buildDescription(detail, item.category);
          const logoCandidate = detail.companyLogo?.trim() || null;
          const verifiedLogo =
            logoCandidate &&
              !isHireDoorHost(logoCandidate, baseHost) &&
              isValidCompanyLogo(logoCandidate) &&
              isValidCompanyLogoUrl(logoCandidate)
              ? logoCandidate
              : null;
          const tags = detail.tags.length
            ? detail.tags.map(sanitizeText).filter(Boolean).slice(0, 15)
            : [item.category === 'Non-Tech' ? 'Non-Tech' : 'Software'];
          const postedAt = parseRelativePostedAt(detail.postedTime);
          const emails = extractRecruitmentEmails(detail.bodyText);
          const phones = extractRecruitmentPhones(detail.bodyText);

          let finalApplyUrl: string | null = officialApplyUrl;
          let destinationKind: 'official' | 'linkedin' | 'contact' | null = finalApplyUrl ? 'official' : null;
          let resolutionError: string | null = null;

          // Reject shared/generic Google Forms reused across unrelated companies in the same scan
          // so we never publish an incorrect/generic apply link.
          if (finalApplyUrl && /docs\.google\.com\/forms\/|forms\.gle\//i.test(finalApplyUrl)) {
            const normForm = finalApplyUrl.split('?')[0].toLowerCase();
            const prevCo = seenFormUrlToCompany.get(normForm);
            const currCo = cleanCompany.toLowerCase();
            if (prevCo && prevCo !== currCo) {
              state.sharedFormSkippedCount++;
              resolutionError = `shared_form_reused_across_companies:${prevCo}`;
              log(`Rejected shared Google Form reused across "${prevCo}" and "${cleanCompany}" (${cleanTitle}).`, 'warn');
              finalApplyUrl = null;
              destinationKind = null;
            } else {
              seenFormUrlToCompany.set(normForm, currCo);
            }
          }

          // If HireDoor did not expose a direct employer URL (e.g. free-account gate), resolve independently:
          // official careers / ATS -> Tavily -> Exa -> exact canonical LinkedIn job URL
          if (!finalApplyUrl) {
            const searched = await discoverExactJobUrl({
              companyName: cleanCompany,
              title: cleanTitle,
              location: cleanLocation,
              requisitionId: null,
              sourceId: SOURCE_ID,
            }).catch((e) => ({ status: 'error' as const, url: null, destinationType: null, provider: null, reason: e instanceof Error ? e.message : String(e) }));
            if (searched?.status === 'matched' && searched.url) {
              finalApplyUrl = searched.url;
              destinationKind = searched.destinationType === 'linkedin_exact_job' ? 'linkedin' : 'official';
              log(
                `Resolved "${cleanTitle}" (${cleanCompany}) via ${searched.provider}: ${finalApplyUrl} [${destinationKind}]`,
              );
            } else {
              resolutionError = searched?.reason || searched?.status || 'no_verified_apply_url';
            }
          }

          const channel = resolveApplicationChannel({
            officialOrAtsUrl: finalApplyUrl,
            recruitmentEmail: emails[0] ?? null,
            recruitmentPhone: phones[0] ?? null,
          });

          const queueKey = `hiredoor:${extId || `${cleanCompany}|${cleanTitle}`.toLowerCase()}`;

          if (!channel.shouldPublish || !channel.url || !finalApplyUrl) {
            state.skippedNoApplyCount++;
            state.queuedUnresolvedCount++;
            state.pendingRetryCount++;
            const draftPayload = {
              externalId: extId ?? null,
              jobDetailsUrl: item.url,
              companyName: cleanCompany,
              companyLogoUrl: verifiedLogo,
              title: cleanTitle,
              location: cleanLocation,
              country: inferCountry(detail.location),
              remote: isRemoteFromMode(detail.workMode, detail.location),
              employmentType: detail.jobType || 'Full-time',
              experienceLevel: sanitizeText(detail.experience || detail.eligibleBatch) || null,
              salaryText: sanitizeText(detail.salary) || null,
              descriptionText: cleanDesc,
              skills: tags,
              postedAt,
              category: item.category,
              recruitmentEmail: emails[0] ?? null,
              recruitmentPhone: phones[0] ?? null,
              lastError: resolutionError ?? 'unresolved_apply_url',
            };
            // Persist COMPLETE job metadata + exact failure reason so background retries never lose anything
            await sharedDiscoveryQueue.enqueueDurable(queueKey, 'application_url', {
              sourceId: SOURCE_ID,
              companyName: cleanCompany,
              payload: draftPayload,
            });
            // Persist unresolved job as a private draft (NEVER published to users) so zero data is lost
            if (isFirestoreConfigured()) {
              const draftDocId = `draft_hd_${(extId || randomUUID()).replace(/[^a-z0-9_-]/gi, '_').slice(0, 80)}`;
              const nowIso = new Date().toISOString();
              const savedDraft = await setFirestoreDoc('jobs', draftDocId, {
                id: draftDocId,
                source_id: SOURCE_ID,
                status: 'draft',
                title: cleanTitle,
                company_name: cleanCompany,
                company_logo_url: verifiedLogo,
                location: cleanLocation,
                country: draftPayload.country,
                remote: draftPayload.remote,
                employment_type: draftPayload.employmentType,
                experience_level: draftPayload.experienceLevel,
                salary_text: draftPayload.salaryText,
                description_text: cleanDesc,
                skills: tags,
                apply_url: item.url,
                apply_url_kind: 'unavailable',
                job_details_url: item.url,
                posted_at: postedAt,
                first_discovered_at: nowIso,
                created_at: nowIso,
                updated_at: nowIso,
                unresolved_reason: draftPayload.lastError,
                sources: [{ sourceId: SOURCE_ID, externalId: extId ?? draftDocId, jobDetailsUrl: item.url }],
              }).then(() => true).catch(() => false);
              if (savedDraft) state.draftsSavedCount++;
            }
            log(`Queued unresolved "${cleanTitle}" (${cleanCompany}) as private draft & retry [${draftPayload.lastError}].`, 'warn');
            await persistHireDoorCheckpoint();
            continue;
          }

          if (destinationKind === 'linkedin' || /linkedin\.com\/jobs\/view\/\d+/i.test(finalApplyUrl)) {
            state.linkedinFallbackCount++;
          } else {
            state.officialUrlsCount++;
          }

          const raw: RawJobCandidate = {
            sourceId: SOURCE_ID,
            externalId: extId,
            jobDetailsUrl: item.url,
            companyName: cleanCompany,
            companyLogoUrl: verifiedLogo,
            title: cleanTitle,
            location: cleanLocation,
            country: inferCountry(detail.location),
            remote: isRemoteFromMode(detail.workMode, detail.location),
            employmentType: detail.jobType || 'Full-time',
            experienceLevel: sanitizeText(detail.experience || detail.eligibleBatch) || null,
            salaryText: sanitizeText(detail.salary) || null,
            descriptionText: cleanDesc,
            applyUrl: finalApplyUrl,
            skills: tags,
            postedAt,
          };

          const validated = validateAndNormalizeJobWithReason(raw);
          if (!validated.job) {
            state.skippedNoApplyCount++;
            state.rejectedCount++;
            log(`Rejected "${cleanTitle}" (${cleanCompany}) — validation failed: ${validated.reason}`, 'warn');
            await persistHireDoorCheckpoint();
            continue;
          }

          batch.push(validated.job);
          batchQueueKeys.push(queueKey);
          if (batch.length >= batchSize) {
            await flushBatchSerialized(false);
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          state.errorsCount++;
          state.lastError = msg;
          log(`Error extracting ${item.url}: ${msg}`, 'error');
          if (/captcha|anti-bot/i.test(msg)) {
            stopRequested = true;
            break;
          }
          if (/target closed|session closed|crashed|protocol error/i.test(msg)) {
            const dead = workerPages[workerIdx];
            if (dead) await dead.close().catch(() => { });
            workerPages[workerIdx] = null;
            await closeBrowserSession();
            context = await ensureContext();
            await ensureAuthenticatedSession(context, cfg);
          }
          await persistHireDoorCheckpoint();
        }
      }
    };

    const workersToRun = Math.min(WORKER_POOL_SIZE, Math.max(1, remainingQueue.length));
    await Promise.all(Array.from({ length: workersToRun }, (_, i) => runWorker(i)));
    await flushBatchSerialized(true);

    state.status = stopRequested ? 'stopped' : 'completed';
    state.endedAt = new Date().toISOString();
    state.currentStep = stopRequested ? 'Stopped (can resume)' : 'Completed';
    state.message = stopRequested
      ? `Stopped. Saved ${state.savedCount} new jobs (${remainingQueue.length} remaining).`
      : `Completed. Saved ${state.savedCount} new, ${state.updatedCount} updated, ${state.duplicateCount} duplicates, ${state.queuedUnresolvedCount} queued, ${state.skippedNoApplyCount} skipped.`;
    log(`=== HIREDOOR SCAN ${state.status.toUpperCase()}: ${state.message} ===`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    state.status = 'failed';
    state.endedAt = new Date().toISOString();
    state.currentStep = 'Failed';
    state.lastError = msg;
    state.message = `HireDoor scan failed: ${msg}`;
    state.errorsCount++;
    log(state.message, 'error');
  } finally {
    for (const p of workerPages) {
      if (p && !p.isClosed()) await p.close().catch(() => { });
    }
    state.isActive = false;
    updateMetrics();
    await persistHireDoorCheckpoint();
    await flushPersistedSourceLogs(SOURCE_ID);
    await recordScanRunFinish(scanRunId);
    if (!stopRequested) {
      await closeBrowserSession();
    }
  }

  return { ...state };
}

// ── Public Controls ─────────────────────────────────────────────────────────

export function startHireDoorScan(
  options: HireDoorScanOptions = {},
): { started: boolean; state: HireDoorScanState; error?: string } {
  if (activePromise) {
    return { started: false, state: { ...state }, error: 'HireDoor scan is already running.' };
  }
  const cfg = getHireDoorConfig();
  if (!cfg.email || !cfg.password) {
    return {
      started: false,
      state: { ...state },
      error: 'Configure HIREDOOR_EMAIL and HIREDOOR_PASSWORD in backend .env.',
    };
  }
  activePromise = runScanInternal(false, options).finally(() => {
    activePromise = null;
  });
  return { started: true, state: { ...state } };
}

export function resumeHireDoorScan(): { started: boolean; state: HireDoorScanState; error?: string } {
  if (activePromise) {
    return { started: false, state: { ...state }, error: 'HireDoor scan is already running.' };
  }
  if (!remainingQueue.length) {
    return { started: false, state: { ...state }, error: 'No paused HireDoor jobs remaining to resume.' };
  }
  activePromise = runScanInternal(true, {}).finally(() => {
    activePromise = null;
  });
  return { started: true, state: { ...state } };
}

export function stopHireDoorScan(): HireDoorScanState {
  if (state.isActive) {
    stopRequested = true;
    state.currentStep = 'Stopping after current job...';
    state.message = 'Cancellation requested by admin.';
    log('Admin requested to stop HireDoor scan.', 'warn');
  }
  return { ...state };
}

export async function waitForHireDoorScan(): Promise<HireDoorScanState> {
  if (activePromise) return activePromise;
  return { ...state };
}

export async function getHireDoorStatus(): Promise<HireDoorStatusResponse> {
  if (!activePromise) {
    await hydrateHireDoorCheckpoint();
  }
  const cfg = getHireDoorConfig();
  const credentialsConfigured = Boolean(cfg.email && cfg.password);
  let publishedJobs = 0;
  let nextDailyRunAt: string | null = null;
  if (shouldWriteToFirestoreIngestion()) {
    try {
      const docs = await runFirestoreQuery<{ id?: string }>(
        {
          from: [{ collectionId: 'jobs' }],
          where: {
            compositeFilter: {
              op: 'AND',
              filters: [
                { fieldFilter: { field: { fieldPath: 'source_id' }, op: 'EQUAL', value: { stringValue: SOURCE_ID } } },
                { fieldFilter: { field: { fieldPath: 'status' }, op: 'EQUAL', value: { stringValue: 'published' } } },
              ],
            },
          },
          select: { fields: [{ fieldPath: 'status' }] },
          limit: 500,
        },
        500,
      );
      publishedJobs = docs.length;
      const dqDocs = await runFirestoreQuery<{ status?: string; sourceId?: string; source_id?: string }>(
        {
          from: [{ collectionId: 'discovery_queue' }],
          where: { fieldFilter: { field: { fieldPath: 'status' }, op: 'EQUAL', value: { stringValue: 'pending' } } },
          select: { fields: [{ fieldPath: 'sourceId' }, { fieldPath: 'source_id' }] },
          limit: 200,
        },
        200,
      ).catch(() => []);
      // Track global pending queue separately so it NEVER overwrites the per-run unresolved counter
      state.globalPendingQueueCount = dqDocs.filter(
        (d) => (d.data.sourceId ?? d.data.source_id) === SOURCE_ID,
      ).length;
    } catch {
      publishedJobs = 0;
    }
  }
  const admin = getSupabaseAdminClient();
  if (admin) {
    const cronRes = await admin
      .from('cron_schedules')
      .select('enabled, next_run_at')
      .eq('id', 'hiredoor_incremental')
      .maybeSingle();
    if (cronRes.data?.enabled && cronRes.data?.next_run_at) {
      nextDailyRunAt = String(cronRes.data.next_run_at);
    }
    if (!shouldWriteToFirestoreIngestion()) {
      const countRes = await admin
        .from('jobs')
        .select('id', { count: 'exact', head: true })
        .eq('source_id', SOURCE_ID)
        .eq('status', 'published');
      publishedJobs = countRes.count ?? 0;
    }
  }
  updateMetrics();
  return {
    sourceId: SOURCE_ID,
    baseUrl: cfg.baseUrl,
    authorized: credentialsConfigured,
    unavailable: false,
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
    dailySchedulerEnabled: cfg.dailyEnabled,
    nextDailyRunAt,
    state: { ...state },
  };
}
