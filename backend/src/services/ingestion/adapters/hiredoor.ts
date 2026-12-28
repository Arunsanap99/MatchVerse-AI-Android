import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { getSupabaseAdminClient } from '../../../lib/supabase.js';
import { emitScanLog, sanitizeLogText, type ScanLogEntry } from '../logStream.js';
import { deduplicateJobs } from '../dedup.js';
import { persistJobs } from '../runner.js';
import { validateAndNormalizeJobWithReason } from '../validator.js';
import { MASTER_SOURCE_CATALOG } from '../sourceCatalog.js';
import type { NormalizedJob, RawJobCandidate } from '../types.js';

export type HireDoorCategory = 'Tech' | 'Non-Tech' | 'both';
export type HireDoorScanMode = 'incremental' | 'full' | 'pages';
export type HireDoorStatus = 'idle' | 'running' | 'stopped' | 'completed' | 'failed';

export interface HireDoorScanOptions {
  category?: HireDoorCategory;
  mode?: HireDoorScanMode;
  limit?: number;
  maxPages?: number;
  pages?: number[];
}

export interface HireDoorScanState {
  status: HireDoorStatus;
  isActive: boolean;
  scanRunId: string | null;
  category: HireDoorCategory;
  mode: HireDoorScanMode;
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
  errorsCount: number;
  durationMs: number;
  jobsPerMinute: number;
  stoppedAtDuplicate: boolean;
  canResume: boolean;
  remainingCount: number;
  lastError: string | null;
  workerStatus?: 'local' | 'queued' | 'dispatched' | 'awaiting_worker' | 'dispatch_failed' | 'running';
  logs?: Array<{ id: number; timestamp: string; level: 'info' | 'warn' | 'error'; message: string }>;
}

interface PersistedLogLine {
  id: number;
  timestamp: string;
  level: 'info' | 'warn' | 'error';
  message: string;
}

interface QueuedJobItem {
  url: string;
  category: 'Tech' | 'Non-Tech';
}

interface ResumeSnapshot {
  options: Required<Omit<HireDoorScanOptions, 'pages'>> & { pages: number[] };
  queue: QueuedJobItem[];
  savedCount: number;
  updatedCount: number;
  duplicateCount: number;
  skippedNoApplyCount: number;
  errorsCount: number;
  processedCount: number;
  totalPagesScanned: number;
  newUrlsFound: number;
  totalToScrape: number;
}

const DEFAULT_BASE_URL = 'https://hiredoor.in';
const SOURCE_ID = 'hiredoor';
const SOURCE_NAME = 'HireDoor';
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

const BLOCKED_HOSTS = [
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

const ATS_PATTERNS = [
  'docs.google.com/forms',
  'forms.gle',
  'forms.office.com',
  'typeform.com',
  'tally.so',
  'keka.com',
  'greenhouse.io',
  'lever.co',
  'myworkdayjobs.com',
  'workday.com',
  'darwinbox',
  'smartrecruiters.com',
  'bamboohr.com',
  'ashbyhq.com',
  'recruitee.com',
  'taleo.net',
  'zohorecruit',
  'rippling.com',
  'apply.workable.com',
  'pinpointhq.com',
  'breezy.hr',
  'applytojob.com',
  'teamtailor.com',
];

const RECYCLE_PAGE_EVERY = 12;
const HARD_MAX_LIMIT = 500;
const HARD_MAX_PAGES = 100;
const QUEUED_TTL_MS = 5 * 60_000;
const RUNNING_TTL_MS = 30 * 60_000;
const MAX_PERSISTED_LOGS = 60;
const MAX_RESUME_QUEUE = 500;
const STOP_POLL_THROTTLE_MS = 2_500;

export function getHireDoorConfig() {
  const maxJobsPerScan = Math.min(
    HARD_MAX_LIMIT,
    Math.max(1, Number.parseInt(process.env.HIREDOOR_MAX_JOBS_PER_SCAN || '150', 10) || 150),
  );
  const maxPages = Math.min(
    HARD_MAX_PAGES,
    Math.max(1, Number.parseInt(process.env.HIREDOOR_MAX_PAGES || '25', 10) || 25),
  );
  const batchSize = Math.min(
    50,
    Math.max(5, Number.parseInt(process.env.HIREDOOR_BATCH_SIZE || '15', 10) || 15),
  );
  const dailyEnabled = process.env.HIREDOOR_DAILY_SCAN_ENABLED === 'true';
  const intervalMinutes = Math.min(
    10_080,
    Math.max(60, Number.parseInt(process.env.HIREDOOR_SCAN_INTERVAL_MINUTES || '1440', 10) || 1440),
  );
  return { maxJobsPerScan, maxPages, batchSize, dailyEnabled, intervalMinutes };
}

let activeRun: Promise<void> | null = null;
let stopRequested = false;
let resumeSnapshot: ResumeSnapshot | null = null;
let dailyTimer: ReturnType<typeof setInterval> | null = null;
let nextDailyRunAt: string | null = null;
let recentLogs: PersistedLogLine[] = [];
let nextLogSeq = 1;
let lastStopCheckMs = 0;

let scanState: HireDoorScanState = {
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

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function getBaseUrl(): string {
  const raw = (process.env.HIREDOOR_BASE_URL || DEFAULT_BASE_URL).trim().replace(/\/+$/, '');
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return DEFAULT_BASE_URL;
    return parsed.origin;
  } catch {
    return DEFAULT_BASE_URL;
  }
}

function getCredentials(): { email: string; password: string; configured: boolean } {
  const email = (process.env.HIREDOOR_EMAIL || '').trim();
  const password = (process.env.HIREDOOR_PASSWORD || '').trim();
  return { email, password, configured: Boolean(email && password) };
}

function maskEmail(email: string): string {
  const [user, domain] = email.split('@');
  if (!user || !domain) return '***';
  const visible = user.length <= 2 ? user[0] : user.slice(0, 2);
  return `${visible}***@${domain}`;
}

function log(level: 'info' | 'warn' | 'error', message: string, patch?: Partial<HireDoorScanState>) {
  if (patch) Object.assign(scanState, patch);
  const entry = emitScanLog({
    sourceId: SOURCE_ID,
    sourceName: SOURCE_NAME,
    scanRunId: scanState.scanRunId,
    level,
    message,
  });
  recentLogs.push({
    id: Date.parse(entry.timestamp) + (nextLogSeq++ % 1000),
    timestamp: entry.timestamp,
    level,
    message: sanitizeLogText(message),
  });
  if (recentLogs.length > MAX_PERSISTED_LOGS) {
    recentLogs.splice(0, recentLogs.length - MAX_PERSISTED_LOGS);
  }
}

export async function dispatchHireDoorWorkflow(
  scanRunId: string,
  options: Required<Omit<HireDoorScanOptions, 'pages'>> & { pages: number[] },
): Promise<{ dispatched: boolean; status: 'dispatched' | 'awaiting_worker' | 'dispatch_failed'; reason?: string }> {
  const token = (process.env.GITHUB_WORKFLOW_TOKEN || '').trim();
  if (!token) {
    return {
      dispatched: false,
      status: 'awaiting_worker',
      reason: 'GITHUB_WORKFLOW_TOKEN not configured; awaiting local/manual worker.',
    };
  }
  const repo = (process.env.GITHUB_REPOSITORY || 'Arunsanap99/MatchVerse-AI-Android').trim();
  const ref = (process.env.GITHUB_WORKFLOW_REF || 'main').trim();
  const workflowFile = (process.env.HIREDOOR_WORKFLOW_FILE || 'hiredoor-worker.yml').trim();
  const url = `https://api.github.com/repos/${repo}/actions/workflows/${encodeURIComponent(workflowFile)}/dispatches`;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'Content-Type': 'application/json',
        'User-Agent': 'MatchVerse-Backend/1.0',
      },
      body: JSON.stringify({
        ref,
        inputs: {
          scan_run_id: scanRunId,
          category: options.category,
          mode: options.mode,
          limit: String(options.limit),
          max_pages: String(options.maxPages),
          pages: options.pages.join(','),
        },
      }),
      signal: AbortSignal.timeout(12_000),
    });
    if (res.status === 204 || res.ok) {
      return { dispatched: true, status: 'dispatched' };
    }
    return {
      dispatched: false,
      status: 'dispatch_failed',
      reason: `GitHub Actions dispatch returned HTTP ${res.status}`,
    };
  } catch (err) {
    return {
      dispatched: false,
      status: 'dispatch_failed',
      reason: err instanceof Error ? err.message : 'GitHub Actions dispatch failed',
    };
  }
}

async function cleanupStaleHireDoorRuns(admin: NonNullable<ReturnType<typeof getSupabaseAdminClient>>): Promise<void> {
  const now = Date.now();
  const { data: activeRows } = await admin
    .from('scan_runs')
    .select('id, started_at, meta')
    .eq('source_id', SOURCE_ID)
    .eq('status', 'running')
    .limit(10);
  if (!activeRows?.length) return;
  for (const row of activeRows) {
    const m = (row.meta ?? {}) as Record<string, unknown>;
    const heartbeatMs = Date.parse(String(m.heartbeatAt || row.started_at || '')) || 0;
    const isQueued = m.queued === true;
    const ageMs = now - heartbeatMs;
    if ((isQueued && ageMs > QUEUED_TTL_MS) || (!isQueued && ageMs > RUNNING_TTL_MS)) {
      const reason = isQueued
        ? 'Unclaimed queued scan expired after 5 minutes (no cloud/local worker claimed it).'
        : 'Running scan lease expired after 30 minutes without heartbeat.';
      await admin
        .from('scan_runs')
        .update({
          status: 'cancelled',
          finished_at: new Date().toISOString(),
          meta: { ...m, queued: false, currentStep: 'Expired', lastError: reason },
        })
        .eq('id', row.id)
        .eq('status', 'running');
    }
  }
}

export async function getPersistedHireDoorLogs(limit = 60): Promise<ScanLogEntry[]> {
  const admin = getSupabaseAdminClient();
  if (!admin) return [];
  const { data } = await admin
    .from('scan_runs')
    .select('id, meta')
    .eq('source_id', SOURCE_ID)
    .order('started_at', { ascending: false })
    .limit(3);
  if (!data?.length) return [];
  const collected: ScanLogEntry[] = [];
  for (const row of [...data].reverse()) {
    const meta = (row.meta ?? {}) as Record<string, unknown>;
    const lines = Array.isArray(meta.logs) ? (meta.logs as PersistedLogLine[]) : [];
    for (const line of lines) {
      if (!line || typeof line.message !== 'string' || typeof line.timestamp !== 'string') continue;
      collected.push({
        id: Number(line.id) || Date.parse(line.timestamp) || 0,
        timestamp: line.timestamp,
        sourceId: SOURCE_ID,
        sourceName: SOURCE_NAME,
        scanRunId: String(row.id),
        level: line.level === 'error' || line.level === 'warn' ? line.level : 'info',
        message: line.message,
      });
    }
  }
  return collected.slice(-Math.min(200, Math.max(1, limit)));
}

function decodeJsonEscaped(raw: string): string {
  return raw
    .replace(/\\+u0026/gi, '&')
    .replace(/\\+u003d/gi, '=')
    .replace(/\\+u002f/gi, '/')
    .replace(/\\+\//g, '/')
    .replace(/\\+"/g, '"')
    .replace(/["'\\]+$/, '')
    .trim();
}

function unwrapGoogleRedirect(rawUrl: string): string {
  if (!rawUrl.includes('accounts.google.com')) return rawUrl;
  try {
    const parsed = new URL(rawUrl);
    const target = parsed.searchParams.get('continue') || parsed.searchParams.get('followup');
    return target ? decodeURIComponent(target) : rawUrl;
  } catch {
    return rawUrl;
  }
}

function cleanExternalUrl(raw: string | null | undefined, baseHost: string): string | null {
  if (!raw) return null;
  let cleaned = unwrapGoogleRedirect(decodeJsonEscaped(raw));
  if (!/^https?:\/\//i.test(cleaned)) return null;
  try {
    const parsed = new URL(cleaned);
    const host = parsed.hostname.toLowerCase();
    if (host === baseHost || host.endsWith(`.${baseHost}`) || host.includes('hiredoor')) return null;
    if (host.includes('alloteme')) return null;
    if (parsed.pathname === '/' && !parsed.search) return null;
    if (host.includes('whatsapp.com') && parsed.pathname.includes('/channel/')) return null;
    if (host.includes('linkedin.com') && parsed.pathname.startsWith('/company/')) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

function stripBranding(text: string): string {
  return text
    .replace(/https?:\/\/(?:www\.)?hiredoor\.in[^\s]*/gi, '')
    .replace(/\bhiredoor\.in\b/gi, '')
    .replace(/\bhiredoor\b/gi, '')
    .replace(/\bhire\s*door\b/gi, '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

export function extractHireDoorLinksFromHtml(html: string, baseUrl = DEFAULT_BASE_URL): string[] {
  if (!html) return [];
  const origin = new URL(baseUrl).origin;
  const seen = new Set<string>();
  const urls: string[] = [];
  const re = new RegExp(`(?:href=["'])?((?:${origin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})?/jobs/([a-zA-Z0-9_-]+))`, 'gi');
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const slug = (m[2] || '').toLowerCase().replace(/\/+$/, '');
    if (!slug) continue;
    if (CATEGORY_SLUGS.has(slug) || CATEGORY_SLUGS.has(slug.replace(/-jobs$/, '')) || slug.startsWith('jobs-in-')) {
      continue;
    }
    if (!/-[a-f0-9]{4,10}$/i.test(slug)) continue;
    const full = `${origin}/jobs/${slug}`;
    if (!seen.has(full)) {
      seen.add(full);
      urls.push(full);
    }
  }
  return urls;
}

export function extractDirectApplyUrlFromHtml(html: string, baseHost = 'hiredoor.in'): string | null {
  if (!html) return null;
  const patterns = [
    /\\*"applicationLink\\*"\s*:\s*\\*"(.*?)\\*"/i,
    /\\*"(?:applyUrl|externalApplyUrl|directApplyUrl|externalUrl)\\*"\s*:\s*\\*"(.*?)\\*"/i,
    /(https?:\/\/(?:docs\.google\.com\/forms\/d\/[^\s"'\\<>)]+|forms\.gle\/[a-zA-Z0-9_-]+))/i,
  ];
  for (const pattern of patterns) {
    const match = html.match(pattern);
    if (match?.[1]) {
      const cleaned = cleanExternalUrl(match[1], baseHost);
      if (cleaned) return cleaned;
    }
  }
  return null;
}

function extractSlugId(jobUrl: string): string {
  const part = jobUrl.split('/jobs/')[1] || jobUrl;
  return part.split('?')[0].split('#')[0].replace(/\/+$/, '').toLowerCase();
}

function parseRelativeDate(label: string): string | null {
  const m = label.toLowerCase().match(/(\d+)\s*(min|mins|minute|minutes|m|hour|hours|h|day|days|d|week|weeks|w|month|months|mo|year|years|y)\s*ago/);
  if (!m) return null;
  const value = Number.parseInt(m[1], 10);
  if (!Number.isFinite(value) || value < 0) return null;
  const unit = m[2];
  const ms = unit.startsWith('mo')
    ? value * 30 * 86_400_000
    : unit.startsWith('m')
      ? value * 60_000
      : unit.startsWith('h')
        ? value * 3_600_000
        : unit.startsWith('d')
          ? value * 86_400_000
          : unit.startsWith('w')
            ? value * 7 * 86_400_000
            : value * 365 * 86_400_000;
  return new Date(Date.now() - ms).toISOString();
}

async function launchBrowser(): Promise<Browser> {
  const args = [
    '--disable-background-networking',
    '--disable-extensions',
    '--disable-dev-shm-usage',
    '--no-first-run',
    '--disable-sync',
  ];
  if (process.platform === 'linux' && process.env.RENDER_GIT_COMMIT) {
    const sparticuz = (await import('@sparticuz/chromium')).default;
    sparticuz.setGraphicsMode = false;
    return chromium.launch({
      headless: true,
      executablePath: await sparticuz.executablePath(),
      args: [...args, '--disable-gpu'],
    });
  }
  return chromium.launch({ headless: true, args });
}

async function applyFastRouting(page: Page) {
  await page.route('**/*', (route) => {
    const req = route.request();
    const type = req.resourceType();
    if (type === 'image' || type === 'media' || type === 'font') {
      return route.abort().catch(() => {});
    }
    const lowUrl = req.url().toLowerCase();
    if (BLOCKED_HOSTS.some((host) => lowUrl.includes(host))) {
      return route.abort().catch(() => {});
    }
    return route.continue().catch(() => {});
  });
}

async function createFastPage(context: BrowserContext, hookWindowOpen = false): Promise<Page> {
  const page = await context.newPage();
  page.setDefaultNavigationTimeout(25_000);
  page.setDefaultTimeout(25_000);
  await applyFastRouting(page);
  if (hookWindowOpen) {
    await page.addInitScript(() => {
      const w = window as unknown as { __mvCapturedApplyUrl?: string | null };
      w.__mvCapturedApplyUrl = null;
      const origOpen = window.open;
      window.open = function (url?: string | URL, target?: string, features?: string) {
        if (url) w.__mvCapturedApplyUrl = String(url);
        return origOpen ? origOpen.call(window, url, target, features) : null;
      };
    });
  }
  return page;
}

async function authenticateSession(page: Page, context: BrowserContext, baseUrl: string): Promise<boolean> {
  const creds = getCredentials();
  if (!creds.configured) {
    log('warn', 'HIREDOOR_EMAIL / HIREDOOR_PASSWORD not set in backend .env; continuing without login.', {
      currentStep: 'Continuing without login',
    });
    return false;
  }

  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      log(
        'info',
        `Signing in to HireDoor (attempt ${attempt}/2, account: ${maskEmail(creds.email)})...`,
        { currentStep: `Signing in (${attempt}/2)` },
      );
      await page.goto(`${baseUrl}/login`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
      await sleep(1_500);

      // Ensure "Sign in" tab is selected if tabs exist (not the form submit button)
      await page.evaluate(() => {
        const tabs = Array.from(document.querySelectorAll('[role="tab"], button[type="button"]'));
        const signInTab = tabs.find((el) => el.textContent?.trim().toLowerCase() === 'sign in');
        if (signInTab instanceof HTMLElement) signInTab.click();
      });
      await sleep(600);

      const emailInput = page.locator('input[type="email"]').first();
      const passInput = page.locator('input[type="password"]').first();
      await emailInput.waitFor({ state: 'visible', timeout: 15_000 });
      await emailInput.fill(creds.email);
      await passInput.fill(creds.password);

      const submitBtn = page
        .locator('form button[type="submit"]:has-text("Sign in"), button[type="submit"]:has-text("Sign in")')
        .first();
      const loginRespPromise = page
        .waitForResponse((res) => res.url().includes('/api/auth/login') && res.request().method() === 'POST', {
          timeout: 15_000,
        })
        .catch(() => null);
      await Promise.all([
        submitBtn.click(),
        page.waitForURL((url) => !url.pathname.includes('/login'), { timeout: 20_000 }).catch(() => {}),
      ]);
      const loginResp = await loginRespPromise;
      await sleep(1_500);

      const cookies = await context.cookies();
      const hasSessionCookie = cookies.some((c) => /hd_session|session|token|auth/i.test(c.name));
      const leftLogin = !page.url().includes('/login');

      if (leftLogin || hasSessionCookie) {
        log('info', `Authenticated HireDoor session for ${maskEmail(creds.email)}.`);
        return true;
      }

      if (loginResp && (loginResp.status() === 401 || loginResp.status() === 403)) {
        const body = (await loginResp.json().catch(() => null)) as { error?: string } | null;
        log(
          'error',
          `HireDoor rejected login (HTTP ${loginResp.status()}): ${body?.error || 'Invalid credentials'}. Continuing with public access.`,
        );
        return false;
      }

      const bodyLower = (await page.locator('body').innerText({ timeout: 2_000 }).catch(() => '')).toLowerCase();
      if (/verify you are human|captcha|turnstile|cloudflare/.test(bodyLower)) {
        log('warn', 'Anti-bot/CAPTCHA challenge detected on HireDoor login; stopping login attempts.');
        return false;
      }

      const alertText = await page
        .locator('[role="alert"], .text-destructive, .text-red-500')
        .first()
        .textContent({ timeout: 1_500 })
        .catch(() => '');
      throw new Error(alertText?.trim() || 'Still on /login after submitting credentials');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      log(attempt < 2 ? 'warn' : 'error', `HireDoor login attempt ${attempt} failed: ${msg}`);
      if (attempt < 2) await sleep(2_500);
    }
  }
  return false;
}

async function fetchExistingHireDoorIds(): Promise<Set<string>> {
  const admin = getSupabaseAdminClient();
  const ids = new Set<string>();
  if (!admin) return ids;

  // Bulk-load existing HireDoor external IDs from `jobs.sources` so duplicate checks are O(1)
  let offset = 0;
  const pageSize = 500;
  while (true) {
    const { data, error } = await admin
      .from('jobs')
      .select('sources, apply_url')
      .eq('source_id', SOURCE_ID)
      .range(offset, offset + pageSize - 1);
    if (error || !data?.length) break;
    for (const row of data) {
      if (typeof row.apply_url === 'string') ids.add(row.apply_url.split('?')[0].toLowerCase());
      if (Array.isArray(row.sources)) {
        for (const s of row.sources as Array<{ externalId?: string; applyUrl?: string }>) {
          if (s.externalId) ids.add(s.externalId.toLowerCase());
          if (s.applyUrl) ids.add(s.applyUrl.split('?')[0].toLowerCase());
        }
      }
    }
    if (data.length < pageSize) break;
    offset += pageSize;
  }
  return ids;
}

async function ensureHireDoorSourceRegistered(): Promise<void> {
  const admin = getSupabaseAdminClient();
  if (!admin) return;
  const catalogEntry = MASTER_SOURCE_CATALOG.find((s) => s.id === SOURCE_ID);
  await admin.from('job_sources').upsert(
    {
      id: SOURCE_ID,
      name: catalogEntry?.name || SOURCE_NAME,
      kind: 'aggregator_api',
      enabled: false,
      requires_key: true,
    },
    { onConflict: 'id', ignoreDuplicates: true },
  );
}

async function extractLinksFromListingPage(page: Page, baseUrl: string): Promise<string[]> {
  const origin = new URL(baseUrl).origin;
  return page.evaluate(
    ({ origin, categorySlugs }) => {
      const catSet = new Set(categorySlugs);
      const navLinks = new Set(
        Array.from(document.querySelectorAll('footer a, nav a, header a')).map((a) => (a as HTMLAnchorElement).href),
      );
      const seen = new Set<string>();
      const urls: string[] = [];
      for (const anchor of Array.from(document.querySelectorAll('a[href*="/jobs/"]'))) {
        const href = (anchor as HTMLAnchorElement).href;
        if (!href || seen.has(href) || navLinks.has(href)) continue;
        if (href.endsWith('/jobs') || href.endsWith('/jobs/')) continue;
        const slug = href.split('/jobs/')[1]?.split('?')[0]?.split('#')[0]?.replace(/\/+$/, '')?.toLowerCase();
        if (!slug) continue;
        if (catSet.has(slug) || catSet.has(slug.replace(/-jobs$/, '')) || slug.startsWith('jobs-in-')) continue;
        if (!/-[a-f0-9]{4,10}$/i.test(slug)) continue;
        seen.add(href);
        urls.push(href.startsWith('http') ? href : `${origin}/jobs/${slug}`);
      }
      return urls;
    },
    { origin, categorySlugs: Array.from(CATEGORY_SLUGS) },
  );
}

async function collectCategoryQueue(
  page: Page,
  context: BrowserContext,
  baseUrl: string,
  category: 'Tech' | 'Non-Tech',
  mode: HireDoorScanMode,
  limit: number,
  maxPages: number,
  pages: number[],
  existingIds: Set<string>,
  scanRunId: string | null = null,
): Promise<{ queue: QueuedJobItem[]; stoppedAtDuplicate: boolean; duplicates: number; pagesScanned: number }> {
  const baseListingUrl = category === 'Non-Tech' ? `${baseUrl}/non-tech` : `${baseUrl}/jobs`;
  const getPageUrl = (p: number) => (p === 1 ? baseListingUrl : `${baseListingUrl}?page=${p}`);

  const seen = new Set<string>();
  const queue: QueuedJobItem[] = [];
  let stoppedAtDuplicate = false;
  let duplicates = 0;
  let pagesScanned = 0;
  let consecutiveUnseenZeroPages = 0;

  const explicitPages = mode === 'pages' ? (pages.length > 0 ? pages : [1]) : null;
  const maxIter = explicitPages ? explicitPages.length : maxPages;

  for (let idx = 0; idx < maxIter; idx++) {
    if (!stopRequested && scanRunId && (await isRemoteStopRequested(scanRunId))) {
      stopRequested = true;
      log('warn', `Remote stop detected while scanning ${category} listings.`);
    }
    const pageNum = explicitPages ? explicitPages[idx] : idx + 1;
    if (stopRequested || stoppedAtDuplicate) break;
    if (mode !== 'pages' && queue.length >= limit) break;

    const pageUrl = getPageUrl(pageNum);
    log('info', `Scanning ${category} listing page ${pageNum}: ${pageUrl}`, {
      currentCategory: category,
      currentPage: pageNum,
      currentStep: `Scanning ${category} page ${pageNum}`,
    });

    let foundUrls: string[] = [];
    try {
      await page.goto(pageUrl, { waitUntil: 'domcontentloaded', timeout: 25_000 });
      await sleep(900);
      await page.evaluate(
        ({ targetCategory, host }) => {
          try {
            const isNonTech = targetCategory === 'Non-Tech';
            const value = isNonTech ? 'non-tech' : 'tech';
            localStorage.setItem('hd-vertical', value);
            document.cookie = `hd-vertical=${value}; path=/; domain=${host}`;
            const label = isNonTech ? 'non-tech' : 'tech';
            const btn = Array.from(document.querySelectorAll('button')).find(
              (b) => b.textContent?.trim().toLowerCase() === label,
            );
            if (btn) btn.click();
          } catch {
            // ignore
          }
        },
        { targetCategory: category, host: new URL(baseUrl).hostname },
      );
      await sleep(900);
      foundUrls = await extractLinksFromListingPage(page, baseUrl);
    } catch (navErr) {
      log(
        'warn',
        `Page nav issue on ${pageUrl} (${navErr instanceof Error ? navErr.message : String(navErr)}). Trying HTTP fallback.`,
      );
      try {
        const cookies = await context.cookies(baseUrl);
        const cookieHeader = cookies.map((c) => `${c.name}=${c.value}`).join('; ');
        const res = await fetch(pageUrl, {
          headers: { 'User-Agent': USER_AGENT, Cookie: cookieHeader, Accept: 'text/html' },
          signal: AbortSignal.timeout(15_000),
        });
        if (res.ok) {
          foundUrls = extractHireDoorLinksFromHtml(await res.text(), baseUrl);
        }
      } catch (fetchErr) {
        log('error', `HTTP fallback failed on ${pageUrl}: ${fetchErr instanceof Error ? fetchErr.message : String(fetchErr)}`);
      }
    }

    pagesScanned++;
    scanState.totalPagesScanned++;

    if (!foundUrls.length) {
      log('warn', `No job cards found on ${category} page ${pageNum}.`);
      if (mode !== 'pages') break;
      continue;
    }

    let pageUnseen = 0;
    let pageNew = 0;
    let pageDup = 0;
    for (const url of foundUrls) {
      if (stopRequested) break;
      if (seen.has(url)) continue;
      seen.add(url);
      pageUnseen++;

      const slugId = extractSlugId(url);
      if (existingIds.has(slugId)) {
        duplicates++;
        pageDup++;
        if (mode === 'incremental') {
          log('info', `Reached existing HireDoor job (${slugId}); stopping incremental ${category} crawl.`);
          stoppedAtDuplicate = true;
          break;
        }
        continue;
      }

      existingIds.add(slugId);
      queue.push({ url, category });
      scanState.newUrlsFound++;
      pageNew++;
      if (mode !== 'pages' && queue.length >= limit) break;
    }

    log(
      'info',
      `${category} page ${pageNum}: ${foundUrls.length} cards (${pageNew} new, ${pageDup} duplicates, ${pageUnseen} unseen).`,
    );
    if (scanRunId) await syncRunProgress(scanRunId, 'running');

    if (mode !== 'pages' && !stoppedAtDuplicate) {
      if (pageUnseen === 0) {
        consecutiveUnseenZeroPages++;
        if (consecutiveUnseenZeroPages >= 2) {
          log('info', `${category} pagination repeated previous listings for 2 consecutive pages; ending crawl cleanly.`);
          break;
        }
      } else {
        consecutiveUnseenZeroPages = 0;
      }
    }
  }

  return { queue, stoppedAtDuplicate, duplicates, pagesScanned };
}

interface ScrapedDetail {
  candidate: RawJobCandidate | null;
  reason?: 'no_apply_url' | 'invalid_title' | 'category_page';
}

async function scrapeJobDetail(
  context: BrowserContext,
  page: Page,
  item: QueuedJobItem,
  baseUrl: string,
): Promise<ScrapedDetail> {
  const baseHost = new URL(baseUrl).hostname.toLowerCase();
  let externalApplyUrl: string | null = null;
  let apiApplyUrl: string | null = null;

  const onResponse = async (res: import('playwright').Response) => {
    try {
      if (!res.url().includes('/api/apply/')) return;
      const json = (await res.json().catch(() => null)) as { applicationLink?: string } | null;
      const cleaned = cleanExternalUrl(json?.applicationLink, baseHost);
      if (cleaned) {
        apiApplyUrl = cleaned;
        if (!externalApplyUrl) externalApplyUrl = cleaned;
      }
    } catch {
      // ignore
    }
  };

  const onPopup = async (popup: Page) => {
    try {
      await popup.waitForLoadState('domcontentloaded', { timeout: 6_000 }).catch(() => {});
      const cleaned = cleanExternalUrl(popup.url(), baseHost);
      if (cleaned && !externalApplyUrl) externalApplyUrl = cleaned;
      await popup.close().catch(() => {});
    } catch {
      // ignore
    }
  };

  page.on('response', onResponse);
  context.on('page', onPopup);

  try {
    await page
      .evaluate(() => {
        (window as unknown as { __mvCapturedApplyUrl?: string | null }).__mvCapturedApplyUrl = null;
      })
      .catch(() => {});

    try {
      await page.goto(item.url, { waitUntil: 'domcontentloaded', timeout: 18_000 });
    } catch {
      await sleep(800);
      await page.goto(item.url, { waitUntil: 'domcontentloaded', timeout: 15_000 }).catch(() => {});
    }
    await sleep(1_200);

    const html = await page.content().catch(() => '');
    const fromHtml = extractDirectApplyUrlFromHtml(html, baseHost);
    if (fromHtml) externalApplyUrl = fromHtml;

    const data = await page.evaluate(() => {
      let title = document.querySelector('h1')?.textContent?.trim() || '';
      let companyName = '';
      let location = '';
      let descriptionJsonLd = '';
      let employmentType = '';
      let postedAtJsonLd = '';
      let remoteJsonLd = false;

      // JSON-LD JobPosting metadata (cleanest structured source if present)
      for (const s of Array.from(document.querySelectorAll('script[type="application/ld+json"]'))) {
        try {
          const parsed = JSON.parse(s.textContent || '{}') as Record<string, unknown>;
          if (parsed['@type'] === 'JobPosting') {
            if (!title && typeof parsed.title === 'string') title = parsed.title.trim();
            const org = parsed.hiringOrganization as { name?: string } | undefined;
            if (org?.name) companyName = org.name.trim();
            if (typeof parsed.description === 'string') descriptionJsonLd = parsed.description;
            if (typeof parsed.employmentType === 'string') employmentType = parsed.employmentType;
            if (typeof parsed.datePosted === 'string') postedAtJsonLd = parsed.datePosted;
            if (parsed.jobLocationType === 'TELECOMMUTE') remoteJsonLd = true;
            const locObj = parsed.jobLocation as
              | { address?: { addressLocality?: string; addressCountry?: string } }
              | undefined;
            if (locObj?.address) {
              location = [locObj.address.addressLocality, locObj.address.addressCountry].filter(Boolean).join(', ');
            }
            break;
          }
        } catch {
          // ignore malformed JSON-LD
        }
      }

      if (!title && document.title) {
        const t = document.title.split('|')[0].split('-')[0].trim();
        if (t && !/hiredoor|login|404|not found/i.test(t)) title = t;
      }
      if (!companyName) {
        const companyEl =
          document.querySelector('h1')?.previousElementSibling || document.querySelector('a[href*="/companies/"]');
        companyName = companyEl?.textContent?.trim() || '';
      }

      const bodyText = document.body?.innerText || '';
      const headingNodes = Array.from(document.querySelectorAll('h2, h3, h4, div, span'));
      const sectionMap: Record<string, string> = {};
      for (const label of ['about the role', 'responsibilities', 'requirements', 'required skills']) {
        const found = headingNodes.find((el) => el.textContent?.trim().toLowerCase() === label);
        const sibling = found?.nextElementSibling as HTMLElement | null;
        if (!sibling) {
          sectionMap[label] = '';
          continue;
        }
        if (label === 'required skills') {
          const badges = Array.from(sibling.querySelectorAll('span, a, li'))
            .map((el) => el.textContent?.trim() || '')
            .filter((t) => t.length > 1 && t.length < 40);
          sectionMap[label] = badges.length > 0 ? badges.join('\n') : sibling.innerText?.trim() || '';
        } else {
          sectionMap[label] = sibling.innerText?.trim() || sibling.textContent?.trim() || '';
        }
      }

      const workModeMatch = bodyText.match(/Work mode\s*\n*([A-Za-z-]+)/i);
      const workMode = workModeMatch ? workModeMatch[1].trim() : remoteJsonLd ? 'Remote' : '';
      const remote = remoteJsonLd || /remote/i.test(workMode) || /\bremote\b/i.test(title);

      if (!employmentType) {
        if (/\binternship\b/i.test(bodyText)) employmentType = 'Internship';
        else if (/\bcontract\b/i.test(bodyText)) employmentType = 'Contract';
        else if (/\bpart-time\b/i.test(bodyText)) employmentType = 'Part-time';
        else employmentType = 'Full-time';
      }

      const salaryMatch = bodyText.match(/(?:Salary|Stipend)\s*\n*([₹$][^\n]+)/i);
      const salaryText = salaryMatch ? salaryMatch[1].trim() : '';

      if (!location) {
        const locMatch = bodyText.match(/Location\s*\n*([^\n]+)/i);
        location = locMatch ? locMatch[1].trim() : remote ? 'Remote' : 'India';
      }

      const batchMatch = bodyText.match(/Eligible batch\s*\n*([^\n]+)/i);
      const expMatch = bodyText.match(/Experience:\s*([^\n]+)/i);
      const experienceLevel = (expMatch?.[1] || batchMatch?.[1] || '').trim();

      const about = sectionMap['about the role'] || '';
      const resp = sectionMap['responsibilities'] || '';
      const reqs = sectionMap['requirements'] || '';
      const skillsRaw = sectionMap['required skills'] || '';
      const skills = skillsRaw
        ? skillsRaw
            .split('\n')
            .map((s) => s.trim().replace(/^[•\-*]\s*/, ''))
            .filter((s) => s.length > 1 && s.length < 50)
        : [];

      const postedMatch = bodyText.match(
        /(\d+\s*(?:m|h|d|w|mo|y|min|mins|minute|minutes|hour|hours|day|days|week|weeks|month|months|year|years)\s*ago)/i,
      );

      const descriptionParts = [about || descriptionJsonLd, resp ? `Responsibilities:\n${resp}` : '', reqs ? `Requirements:\n${reqs}` : '']
        .filter(Boolean)
        .join('\n\n');

      return {
        title,
        companyName,
        location,
        remote,
        employmentType,
        salaryText,
        experienceLevel,
        descriptionText: descriptionParts || bodyText.slice(0, 2_000),
        skills,
        hasStructuredContent: Boolean(resp || reqs || descriptionJsonLd),
        postedAtJsonLd,
        postedRelative: postedMatch?.[1] || '',
      };
    });

    // If apply URL wasn't in the HTML payload, trigger the Apply button and capture API/window.open/popup
    if (!externalApplyUrl) {
      const applyBtn = page.locator('button:has-text("Apply"), a:has-text("Apply now"), a:has-text("Apply for this job")').first();
      if ((await applyBtn.count()) > 0) {
        await applyBtn.click({ timeout: 3_000 }).catch(() => {});
        await sleep(2_000);
      }
      if (apiApplyUrl) externalApplyUrl = apiApplyUrl;
      if (!externalApplyUrl) {
        const hooked = await page
          .evaluate(() => (window as unknown as { __mvCapturedApplyUrl?: string | null }).__mvCapturedApplyUrl ?? null)
          .catch(() => null);
        externalApplyUrl = cleanExternalUrl(hooked, baseHost);
      }
    }

    // Fallback: inspect page links matching known ATS / Google Form domains
    if (!externalApplyUrl) {
      const fallbackUrl = await page.evaluate((patterns) => {
        for (const a of Array.from(document.querySelectorAll('a[href]'))) {
          const href = ((a as HTMLAnchorElement).href || '').trim();
          const text = (a.textContent || '').trim().toLowerCase();
          if (!href || href.startsWith('javascript:') || href.startsWith('mailto:') || href.startsWith('tel:')) continue;
          if (/official website|website|homepage|^home$/i.test(text)) continue;
          const low = href.toLowerCase();
          if (patterns.some((p) => low.includes(p)) || low.includes('/careers/') || low.includes('/apply/')) {
            return href;
          }
        }
        const gform = (document.body?.innerText || '').match(
          /https?:\/\/(?:docs\.google\.com\/forms\/d\/[^\s"'>)]+|forms\.gle\/[a-zA-Z0-9_-]+)/i,
        );
        return gform?.[0] || null;
      }, ATS_PATTERNS);
      externalApplyUrl = cleanExternalUrl(fallbackUrl, baseHost);
    }

    const cleanTitle = stripBranding(data.title);
    if (!cleanTitle || cleanTitle.length < 3 || /^open position$/i.test(cleanTitle)) {
      return { candidate: null, reason: 'invalid_title' };
    }
    if (
      /internships|freshers|remote|bangalore|hyderabad|pune|mumbai|delhi|jobs in /i.test(cleanTitle) &&
      !data.hasStructuredContent
    ) {
      return { candidate: null, reason: 'category_page' };
    }
    if (!externalApplyUrl) {
      return { candidate: null, reason: 'no_apply_url' };
    }

    const postedAt = data.postedAtJsonLd
      ? data.postedAtJsonLd
      : data.postedRelative
        ? parseRelativeDate(data.postedRelative)
        : new Date().toISOString();

    const baseSkills = data.skills.map(stripBranding).filter(Boolean);
    const verticalTag = item.category === 'Non-Tech' ? 'Non-Tech' : 'Tech';
    const skills = Array.from(new Set([...baseSkills, verticalTag])).slice(0, 25);

    return {
      candidate: {
        sourceId: SOURCE_ID,
        externalId: extractSlugId(item.url),
        companyName: stripBranding(data.companyName) || 'Unknown Company',
        title: cleanTitle,
        location: stripBranding(data.location) || (data.remote ? 'Remote' : 'India'),
        country: data.remote ? null : 'India',
        remote: data.remote,
        employmentType: data.employmentType || null,
        experienceLevel: stripBranding(data.experienceLevel) || null,
        salaryText: data.salaryText || null,
        descriptionText: stripBranding(data.descriptionText).slice(0, 12_000),
        applyUrl: externalApplyUrl,
        skills,
        postedAt,
      },
    };
  } finally {
    page.off('response', onResponse);
    context.off('page', onPopup);
  }
}

async function flushBatch(candidates: RawJobCandidate[]): Promise<{ inserted: number; updated: number; skipped: number; errors: string[] }> {
  const admin = getSupabaseAdminClient();
  if (!admin || candidates.length === 0) return { inserted: 0, updated: 0, skipped: 0, errors: [] };

  const normalized: NormalizedJob[] = [];
  for (const raw of candidates) {
    const res = validateAndNormalizeJobWithReason(raw);
    if (res.job) normalized.push(res.job);
  }
  if (!normalized.length) return { inserted: 0, updated: 0, skipped: candidates.length, errors: [] };

  const deduped = deduplicateJobs(normalized);
  const result = await persistJobs(admin, deduped);
  return {
    inserted: result.inserted,
    updated: result.updated,
    skipped: result.skipped + (candidates.length - deduped.length),
    errors: result.errors,
  };
}

async function syncRunProgress(
  scanRunId: string | null,
  status: 'running' | 'completed' | 'cancelled' | 'failed',
  extraMeta: Record<string, unknown> = {},
) {
  const admin = getSupabaseAdminClient();
  if (!admin || !scanRunId) return;
  const { data: current } = await admin.from('scan_runs').select('meta').eq('id', scanRunId).maybeSingle();
  const prevMeta = (current?.meta ?? {}) as Record<string, unknown>;
  await admin
    .from('scan_runs')
    .update({
      status,
      jobs_fetched: scanState.processedCount,
      jobs_inserted: scanState.savedCount,
      jobs_updated: scanState.updatedCount,
      error_count: scanState.errorsCount,
      meta: {
        ...prevMeta,
        queued: false,
        category: scanState.category,
        mode: scanState.mode,
        pages: scanState.totalPagesScanned,
        maxPages: scanState.maxPages,
        totalToScrape: scanState.totalToScrape,
        remainingCount: scanState.remainingCount,
        currentStep: scanState.currentStep,
        message: scanState.message,
        duplicates: scanState.duplicateCount,
        skippedNoApplyUrl: scanState.skippedNoApplyCount,
        durationMs: scanState.durationMs,
        jobsPerMinute: scanState.jobsPerMinute,
        heartbeatAt: new Date().toISOString(),
        logs: recentLogs.slice(-MAX_PERSISTED_LOGS),
        ...extraMeta,
      },
      ...(status === 'running' ? {} : { finished_at: new Date().toISOString() }),
    })
    .eq('id', scanRunId);
}

async function isRemoteStopRequested(scanRunId: string | null): Promise<boolean> {
  if (!scanRunId) return false;
  const admin = getSupabaseAdminClient();
  if (!admin) return false;
  const { data } = await admin.from('scan_runs').select('meta').eq('id', scanRunId).maybeSingle();
  const meta = data?.meta as Record<string, unknown> | null | undefined;
  return meta?.stopRequested === true;
}

async function executeScan(snapshot: ResumeSnapshot, existingRunId?: string | null): Promise<void> {
  const admin = getSupabaseAdminClient();
  const baseUrl = getBaseUrl();
  const cfg = getHireDoorConfig();
  const { category, mode, limit, maxPages, pages } = snapshot.options;

  stopRequested = false;
  recentLogs = [];
  lastStopCheckMs = 0;
  await ensureHireDoorSourceRegistered();

  let scanRunId: string | null = existingRunId ?? null;
  if (admin && !scanRunId) {
    const { data } = await admin
      .from('scan_runs')
      .insert({ source_id: SOURCE_ID, status: 'running' })
      .select('id')
      .single();
    scanRunId = data?.id ? String(data.id) : null;
  }

  scanState = {
    status: 'running',
    isActive: true,
    scanRunId,
    category,
    mode,
    startedAt: new Date().toISOString(),
    endedAt: null,
    currentStep: 'Launching Chromium browser',
    message: `Starting HireDoor ${category} scan (mode: ${mode}, limit: ${limit}, maxPages: ${maxPages})`,
    currentCategory: null,
    currentPage: 0,
    totalPagesScanned: snapshot.totalPagesScanned,
    maxPages,
    newUrlsFound: snapshot.newUrlsFound,
    totalToScrape: snapshot.totalToScrape,
    processedCount: snapshot.processedCount,
    savedCount: snapshot.savedCount,
    updatedCount: snapshot.updatedCount,
    duplicateCount: snapshot.duplicateCount,
    skippedNoApplyCount: snapshot.skippedNoApplyCount,
    errorsCount: snapshot.errorsCount,
    durationMs: 0,
    jobsPerMinute: 0,
    stoppedAtDuplicate: false,
    canResume: false,
    remainingCount: snapshot.queue.length,
    lastError: null,
  };

  log('info', `=== HIREDOOR SCAN STARTED [category=${category}, mode=${mode}, limit=${limit}, maxPages=${maxPages}, batchSize=${cfg.batchSize}] ===`);

  let browser: Browser | null = null;
  let context: BrowserContext | null = null;
  let workerPage: Page | null = null;
  const startedMs = Date.now();
  const errors: string[] = [];
  let queue = [...snapshot.queue];
  const pendingPersist: RawJobCandidate[] = [];

  try {
    browser = await launchBrowser();
    context = await browser.newContext({ userAgent: USER_AGENT, acceptDownloads: false });

    const loginPage = await createFastPage(context, false);
    await authenticateSession(loginPage, context, baseUrl);

    if (queue.length === 0) {
      const existingIds = await fetchExistingHireDoorIds();
      log('info', `Loaded ${existingIds.size} existing HireDoor references for fast duplicate detection.`);
      const verticals: Array<'Tech' | 'Non-Tech'> = category === 'both' ? ['Tech', 'Non-Tech'] : [category];

      for (const vertical of verticals) {
        if (stopRequested) break;
        const collected = await collectCategoryQueue(
          loginPage,
          context,
          baseUrl,
          vertical,
          mode,
          limit,
          maxPages,
          pages,
          existingIds,
          scanRunId,
        );
        queue.push(...collected.queue);
        scanState.duplicateCount += collected.duplicates;
        if (collected.stoppedAtDuplicate) scanState.stoppedAtDuplicate = true;
      }

      scanState.totalToScrape = queue.length;
      scanState.remainingCount = queue.length;
      await syncRunProgress(scanRunId, 'running');
      log('info', `Queued ${queue.length} new job card(s) across ${category} (${scanState.totalPagesScanned} pages scanned).`, {
        currentStep: `Extracting ${queue.length} job(s)`,
      });
    } else {
      log('info', `Resuming with ${queue.length} remaining queued job card(s).`);
    }

    await loginPage.close().catch(() => {});

    let processedInSession = 0;
    while (queue.length > 0) {
      const nowMs = Date.now();
      if (!stopRequested && (processedInSession === 0 || nowMs - lastStopCheckMs >= STOP_POLL_THROTTLE_MS)) {
        lastStopCheckMs = nowMs;
        if (await isRemoteStopRequested(scanRunId)) stopRequested = true;
      }
      if (stopRequested) {
        log('warn', `Stop requested. Saving resume state with ${queue.length} job(s) remaining.`);
        break;
      }
      if (processedInSession > 0 && processedInSession % 5 === 0) {
        await syncRunProgress(scanRunId, 'running');
      }

      if (processedInSession > 0 && processedInSession % RECYCLE_PAGE_EVERY === 0) {
        await workerPage?.close().catch(() => {});
        workerPage = null;
      }
      if (!workerPage || workerPage.isClosed()) {
        workerPage = await createFastPage(context, true);
      }

      const item = queue.shift()!;
      scanState.remainingCount = queue.length;
      scanState.processedCount++;
      processedInSession++;
      scanState.currentCategory = item.category;
      const elapsedMs = Math.max(1, Date.now() - startedMs);
      scanState.durationMs = elapsedMs;
      scanState.jobsPerMinute = Math.round((processedInSession / (elapsedMs / 60_000)) * 10) / 10;
      scanState.currentStep = `Extracting ${scanState.processedCount}/${scanState.totalToScrape} (${item.category})`;

      try {
        const detail = await scrapeJobDetail(context, workerPage, item, baseUrl);
        if (detail.candidate) {
          pendingPersist.push(detail.candidate);
          log(
            'info',
            `[${scanState.processedCount}/${scanState.totalToScrape}] Extracted "${detail.candidate.title}" at ${detail.candidate.companyName} (${item.category})`,
          );
        } else {
          if (detail.reason === 'no_apply_url') scanState.skippedNoApplyCount++;
          log(
            'warn',
            `[${scanState.processedCount}/${scanState.totalToScrape}] Skipped ${extractSlugId(item.url)} (${detail.reason || 'unusable'})`,
          );
        }

        if (pendingPersist.length >= cfg.batchSize) {
          const flushed = await flushBatch(pendingPersist.splice(0, pendingPersist.length));
          scanState.savedCount += flushed.inserted;
          scanState.updatedCount += flushed.updated;
          scanState.duplicateCount += flushed.skipped;
          scanState.errorsCount += flushed.errors.length;
          errors.push(...flushed.errors);
          log(
            'info',
            `Batch persisted: +${flushed.inserted} inserted, ${flushed.updated} updated, ${flushed.skipped} skipped.`,
          );
        }
      } catch (jobErr) {
        const msg = jobErr instanceof Error ? jobErr.message : String(jobErr);
        scanState.errorsCount++;
        errors.push(`${extractSlugId(item.url)}: ${msg}`);
        log('error', `Error scraping ${extractSlugId(item.url)}: ${msg}`);
        if (/target closed|session closed|crashed|protocol error/i.test(msg)) {
          await workerPage?.close().catch(() => {});
          workerPage = null;
        }
      }

      await sleep(250);
    }

    if (pendingPersist.length > 0) {
      const flushed = await flushBatch(pendingPersist.splice(0, pendingPersist.length));
      scanState.savedCount += flushed.inserted;
      scanState.updatedCount += flushed.updated;
      scanState.duplicateCount += flushed.skipped;
      scanState.errorsCount += flushed.errors.length;
      errors.push(...flushed.errors);
      log(
        'info',
        `Final batch persisted: +${flushed.inserted} inserted, ${flushed.updated} updated, ${flushed.skipped} skipped.`,
      );
    }

    const totalMs = Math.max(1, Date.now() - startedMs);
    scanState.durationMs = totalMs;
    scanState.jobsPerMinute = Math.round((processedInSession / (totalMs / 60_000)) * 10) / 10;

    const finalStatus: HireDoorStatus = stopRequested ? 'stopped' : 'completed';
    let persistedResume: ResumeSnapshot | null = null;
    if (stopRequested && queue.length > 0) {
      persistedResume = {
        options: snapshot.options,
        queue: queue.slice(0, MAX_RESUME_QUEUE),
        savedCount: scanState.savedCount,
        updatedCount: scanState.updatedCount,
        duplicateCount: scanState.duplicateCount,
        skippedNoApplyCount: scanState.skippedNoApplyCount,
        errorsCount: scanState.errorsCount,
        processedCount: scanState.processedCount,
        totalPagesScanned: scanState.totalPagesScanned,
        newUrlsFound: scanState.newUrlsFound,
        totalToScrape: scanState.totalToScrape,
      };
      resumeSnapshot = persistedResume;
      scanState.canResume = true;
      scanState.remainingCount = persistedResume.queue.length;
    } else {
      resumeSnapshot = null;
      scanState.canResume = false;
      scanState.remainingCount = 0;
    }

    const summary =
      finalStatus === 'stopped'
        ? `Stopped with ${queue.length} remaining. Saved ${scanState.savedCount}, updated ${scanState.updatedCount}, duplicates ${scanState.duplicateCount}.`
        : `Completed in ${(totalMs / 1000).toFixed(1)}s (${scanState.totalPagesScanned} pages): saved ${scanState.savedCount} new, ${scanState.updatedCount} updated, ${scanState.duplicateCount} duplicates, ${scanState.skippedNoApplyCount} without official apply URL.`;

    log('info', `=== HIREDOOR SCAN ${finalStatus.toUpperCase()}: ${summary} ===`, {
      status: finalStatus,
      isActive: false,
      endedAt: new Date().toISOString(),
      currentStep: finalStatus === 'stopped' ? 'Stopped (resumable)' : 'Done',
      message: summary,
    });

    if (admin && scanRunId) {
      await syncRunProgress(scanRunId, finalStatus === 'stopped' ? 'cancelled' : 'completed', {
        canResume: Boolean(persistedResume),
        resumeSnapshot: persistedResume,
        stopRequested: false,
        lastError: errors[0]?.slice(0, 300) || null,
      });

      await admin
        .from('job_sources')
        .update({
          last_scan_at: new Date().toISOString(),
          last_status: finalStatus === 'stopped' ? 'cancelled' : 'completed',
          last_error: errors[0]?.slice(0, 300) || null,
        })
        .eq('id', SOURCE_ID);

      if (errors.length > 0) {
        await admin.from('scan_errors').insert(
          errors.slice(0, 30).map((message) => ({
            scan_run_id: scanRunId,
            source_id: SOURCE_ID,
            stage: 'hiredoor_scrape',
            message: message.slice(0, 500),
          })),
        );
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log('error', `HireDoor scan failed: ${message}`, {
      status: 'failed',
      isActive: false,
      endedAt: new Date().toISOString(),
      currentStep: 'Failed',
      message,
      lastError: message,
    });
    if (admin && scanRunId) {
      await syncRunProgress(scanRunId, 'failed', {
        stopRequested: false,
        canResume: false,
        lastError: message.slice(0, 500),
      });
    }
  } finally {
    scanState.isActive = false;
    await workerPage?.close().catch(() => {});
    await context?.close().catch(() => {});
    await browser?.close().catch(() => {});
    activeRun = null;
  }
}

export async function getHireDoorStatus() {
  const creds = getCredentials();
  const cfg = getHireDoorConfig();
  const admin = getSupabaseAdminClient();
  let publishedJobs = 0;
  let remoteState: Partial<HireDoorScanState> | null = null;
  if (admin) {
    await cleanupStaleHireDoorRuns(admin);
    const [{ count }, { data: latestRow }] = await Promise.all([
      admin
        .from('jobs')
        .select('id', { count: 'exact', head: true })
        .eq('source_id', SOURCE_ID)
        .eq('status', 'published'),
      !scanState.isActive
        ? admin
            .from('scan_runs')
            .select('id,status,started_at,finished_at,jobs_fetched,jobs_inserted,jobs_updated,error_count,meta')
            .eq('source_id', SOURCE_ID)
            .order('started_at', { ascending: false })
            .limit(1)
            .maybeSingle()
        : Promise.resolve({ data: null }),
    ]);
    publishedJobs = count ?? 0;
    if (latestRow) {
      const m = (latestRow.meta ?? {}) as Record<string, unknown>;
      const snap = m.resumeSnapshot as ResumeSnapshot | null | undefined;
      const resumableQueueLen = Array.isArray(snap?.queue) ? snap.queue.length : 0;
      const isRowActive = latestRow.status === 'running';
      const mappedStatus: HireDoorStatus = isRowActive
        ? 'running'
        : latestRow.status === 'failed'
          ? 'failed'
          : latestRow.status === 'cancelled'
            ? 'stopped'
            : 'completed';
      const workerStatus: HireDoorScanState['workerStatus'] = isRowActive
        ? m.queued === true
          ? ((m.dispatchStatus as HireDoorScanState['workerStatus']) || 'awaiting_worker')
          : 'running'
        : undefined;
      remoteState = {
        status: mappedStatus,
        isActive: isRowActive,
        scanRunId: String(latestRow.id),
        startedAt: latestRow.started_at ? String(latestRow.started_at) : null,
        endedAt: latestRow.finished_at ? String(latestRow.finished_at) : null,
        category: (m.category === 'Tech' || m.category === 'Non-Tech' ? m.category : 'both') as HireDoorCategory,
        mode: (m.mode === 'full' || m.mode === 'pages' ? m.mode : 'incremental') as HireDoorScanMode,
        currentStep:
          typeof m.currentStep === 'string'
            ? m.currentStep
            : isRowActive && m.queued === true
              ? 'Queued for cloud/local worker...'
              : isRowActive
                ? 'Running on worker...'
                : resumableQueueLen > 0
                  ? 'Stopped (resumable)'
                  : mappedStatus === 'failed'
                    ? 'Failed'
                    : 'Done',
        message:
          typeof m.message === 'string'
            ? m.message
            : typeof m.dispatchReason === 'string'
              ? m.dispatchReason
              : scanState.message,
        totalPagesScanned: Number(m.pages) || 0,
        maxPages: Number(m.maxPages) || cfg.maxPages,
        totalToScrape: Number(m.totalToScrape) || 0,
        remainingCount: resumableQueueLen > 0 ? resumableQueueLen : Number(m.remainingCount) || 0,
        processedCount: Number(latestRow.jobs_fetched) || 0,
        savedCount: Number(latestRow.jobs_inserted) || 0,
        updatedCount: Number(latestRow.jobs_updated) || 0,
        duplicateCount: Number(m.duplicates) || 0,
        skippedNoApplyCount: Number(m.skippedNoApplyUrl) || 0,
        errorsCount: Number(latestRow.error_count) || 0,
        durationMs: Number(m.durationMs) || 0,
        jobsPerMinute: Number(m.jobsPerMinute) || 0,
        canResume: !isRowActive && latestRow.status === 'cancelled' && resumableQueueLen > 0,
        lastError: typeof m.lastError === 'string' ? m.lastError : null,
        workerStatus,
        logs: Array.isArray(m.logs) ? (m.logs as PersistedLogLine[]).slice(-MAX_PERSISTED_LOGS) : [],
      };
    }
  }
  return {
    sourceId: SOURCE_ID,
    baseUrl: getBaseUrl(),
    authorized: process.env.HIREDOOR_AUTOMATION_APPROVED === 'true',
    credentialsConfigured: creds.configured,
    accountMasked: creds.configured ? maskEmail(creds.email) : null,
    cloudWorkerConfigured: Boolean(process.env.GITHUB_WORKFLOW_TOKEN?.trim()),
    publishedJobs,
    config: cfg,
    dailySchedulerEnabled: Boolean(dailyTimer),
    nextDailyRunAt,
    state: remoteState
      ? { ...scanState, ...remoteState }
      : { ...scanState, logs: recentLogs.slice(-MAX_PERSISTED_LOGS) },
  };
}

export function normalizeHireDoorOptions(
  options: HireDoorScanOptions = {},
): Required<Omit<HireDoorScanOptions, 'pages'>> & { pages: number[] } {
  const cfg = getHireDoorConfig();
  const category: HireDoorCategory =
    options.category === 'Tech' || options.category === 'Non-Tech' ? options.category : 'both';
  const mode: HireDoorScanMode =
    options.mode === 'full' || options.mode === 'pages' ? options.mode : 'incremental';
  const limit = Math.min(
    HARD_MAX_LIMIT,
    Math.max(1, Math.floor(Number(options.limit) || cfg.maxJobsPerScan)),
  );
  const maxPages = Math.min(
    HARD_MAX_PAGES,
    Math.max(1, Math.floor(Number(options.maxPages) || cfg.maxPages)),
  );
  const pages = Array.isArray(options.pages)
    ? Array.from(new Set(options.pages.map((p) => Math.floor(Number(p))).filter((p) => p > 0))).sort((a, b) => a - b)
    : [];
  return { category, mode, limit, maxPages, pages };
}

export async function queueHireDoorScanForWorker(
  options: HireDoorScanOptions = {},
  resumeFrom?: { runId: string; snapshot: ResumeSnapshot },
): Promise<HireDoorScanState> {
  if (process.env.HIREDOOR_AUTOMATION_APPROVED !== 'true') {
    throw Error('HireDoor authorization required');
  }
  const admin = getSupabaseAdminClient();
  if (!admin) throw new Error('Supabase admin client unavailable.');
  const normalized = resumeFrom ? resumeFrom.snapshot.options : normalizeHireDoorOptions(options);
  await ensureHireDoorSourceRegistered();
  await cleanupStaleHireDoorRuns(admin);
  const { count } = await admin
    .from('scan_runs')
    .select('id', { count: 'exact', head: true })
    .eq('source_id', SOURCE_ID)
    .eq('status', 'running');
  if ((count ?? 0) > 0) {
    throw new Error('A HireDoor scan is already queued or running.');
  }
  const initialMeta: Record<string, unknown> = {
    queued: true,
    requestedBy: 'remote',
    requestedOptions: normalized,
    category: normalized.category,
    mode: normalized.mode,
    maxPages: normalized.maxPages,
    totalToScrape: resumeFrom?.snapshot.totalToScrape ?? 0,
    remainingCount: resumeFrom?.snapshot.queue.length ?? 0,
    heartbeatAt: new Date().toISOString(),
    currentStep: resumeFrom
      ? `Queued resume (${resumeFrom.snapshot.queue.length} left)...`
      : 'Queued for cloud/local worker...',
    ...(resumeFrom ? { resumedFromRunId: resumeFrom.runId, resumeSnapshot: resumeFrom.snapshot } : {}),
  };
  const { data, error } = await admin
    .from('scan_runs')
    .insert({ source_id: SOURCE_ID, status: 'running', meta: initialMeta })
    .select('id, started_at')
    .single();
  if (error || !data) throw new Error(error?.message || 'Could not queue HireDoor scan.');
  const scanRunId = String(data.id);
  const dispatch = await dispatchHireDoorWorkflow(scanRunId, normalized);
  const stepText = dispatch.dispatched
    ? 'Dispatched to GitHub Actions cloud worker...'
    : dispatch.status === 'dispatch_failed'
      ? `Queued (${dispatch.reason || 'cloud dispatch failed'})`
      : 'Queued — awaiting cloud/local Chromium worker';
  await admin
    .from('scan_runs')
    .update({
      meta: {
        ...initialMeta,
        dispatchStatus: dispatch.status,
        dispatchReason: dispatch.reason ?? null,
        currentStep: stepText,
      },
    })
    .eq('id', scanRunId);
  log('info', `${resumeFrom ? 'Queued resume' : 'Queued'} HireDoor ${normalized.category} (${normalized.mode}): ${dispatch.status}`);
  return {
    ...scanState,
    status: 'running',
    isActive: true,
    scanRunId,
    category: normalized.category,
    mode: normalized.mode,
    maxPages: normalized.maxPages,
    totalToScrape: resumeFrom?.snapshot.totalToScrape ?? 0,
    remainingCount: resumeFrom?.snapshot.queue.length ?? 0,
    startedAt: String(data.started_at),
    currentStep: stepText,
    message: dispatch.reason || 'GitHub Actions cloud worker dispatched.',
    workerStatus: dispatch.status,
  };
}

function buildSnapshotFromMeta(meta: Record<string, unknown>): ResumeSnapshot {
  const persisted = meta.resumeSnapshot as ResumeSnapshot | undefined;
  if (persisted && Array.isArray(persisted.queue) && persisted.queue.length > 0) {
    return {
      ...persisted,
      options: normalizeHireDoorOptions(persisted.options),
      queue: persisted.queue.slice(0, MAX_RESUME_QUEUE),
    };
  }
  const rawOpts = (meta.requestedOptions ?? {}) as HireDoorScanOptions;
  return {
    options: normalizeHireDoorOptions(rawOpts),
    queue: [],
    savedCount: 0,
    updatedCount: 0,
    duplicateCount: 0,
    skippedNoApplyCount: 0,
    errorsCount: 0,
    processedCount: 0,
    totalPagesScanned: 0,
    newUrlsFound: 0,
    totalToScrape: 0,
  };
}

export async function pollQueuedHireDoorScan(claimedBy = 'windows'): Promise<boolean> {
  if (process.env.HIREDOOR_AUTOMATION_APPROVED !== 'true') return false;
  if (activeRun || scanState.isActive) return false;
  const admin = getSupabaseAdminClient();
  if (!admin) return false;
  await cleanupStaleHireDoorRuns(admin);
  const { data: queuedRow } = await admin
    .from('scan_runs')
    .select('id, meta')
    .eq('source_id', SOURCE_ID)
    .eq('status', 'running')
    .contains('meta', { queued: true })
    .order('started_at', { ascending: true })
    .limit(1)
    .maybeSingle();
  if (!queuedRow) return false;
  const meta = (queuedRow.meta ?? {}) as Record<string, unknown>;
  if (meta.stopRequested === true) {
    await admin
      .from('scan_runs')
      .update({ status: 'cancelled', finished_at: new Date().toISOString() })
      .eq('id', queuedRow.id)
      .eq('status', 'running');
    return false;
  }
  const { data: claimed } = await admin
    .from('scan_runs')
    .update({
      status: 'running',
      meta: {
        ...meta,
        queued: false,
        claimedBy,
        heartbeatAt: new Date().toISOString(),
        currentStep: `Claimed by ${claimedBy} Chromium worker`,
      },
    })
    .eq('id', queuedRow.id)
    .eq('status', 'running')
    .contains('meta', { queued: true })
    .select('id')
    .maybeSingle();
  if (!claimed) return false;
  const snapshot = buildSnapshotFromMeta(meta);
  resumeSnapshot = null;
  scanState.isActive = true;
  scanState.status = 'running';
  activeRun = executeScan(snapshot, String(queuedRow.id));
  return true;
}

export async function runHireDoorWorkerTask(
  scanRunId?: string,
  fallbackOptions: HireDoorScanOptions = {},
): Promise<HireDoorScanState> {
  if (process.env.HIREDOOR_AUTOMATION_APPROVED !== 'true') {
    throw Error('HireDoor authorization required');
  }
  if (activeRun || scanState.isActive) {
    throw new Error('A HireDoor scan is already running in this worker.');
  }
  const admin = getSupabaseAdminClient();
  if (!admin) throw new Error('Supabase admin client unavailable.');
  await cleanupStaleHireDoorRuns(admin);

  let targetRunId: string | null = null;
  let snapshot: ResumeSnapshot | null = null;

  if (scanRunId) {
    const { data: row } = await admin
      .from('scan_runs')
      .select('id, status, meta')
      .eq('id', scanRunId)
      .eq('source_id', SOURCE_ID)
      .maybeSingle();
    if (!row || row.status !== 'running') {
      throw new Error(`Queued HireDoor scan ${scanRunId} is no longer runnable.`);
    }
    const meta = (row.meta ?? {}) as Record<string, unknown>;
    if (meta.stopRequested === true) {
      await admin
        .from('scan_runs')
        .update({ status: 'cancelled', finished_at: new Date().toISOString() })
        .eq('id', row.id);
      return { ...scanState, status: 'stopped', isActive: false, scanRunId: String(row.id) };
    }
    const { data: claimed } = await admin
      .from('scan_runs')
      .update({
        status: 'running',
        meta: {
          ...meta,
          queued: false,
          claimedBy: 'github-actions',
          heartbeatAt: new Date().toISOString(),
          currentStep: 'Claimed by GitHub Actions Chromium worker',
        },
      })
      .eq('id', row.id)
      .eq('status', 'running')
      .select('id')
      .maybeSingle();
    if (!claimed) throw new Error(`Unable to claim HireDoor scan ${scanRunId}.`);
    targetRunId = String(row.id);
    snapshot = buildSnapshotFromMeta(meta);
  } else {
    const startedQueued = await pollQueuedHireDoorScan('github-actions');
    if (startedQueued && activeRun) {
      await activeRun;
      return { ...scanState };
    }
    snapshot = {
      options: normalizeHireDoorOptions(fallbackOptions),
      queue: [],
      savedCount: 0,
      updatedCount: 0,
      duplicateCount: 0,
      skippedNoApplyCount: 0,
      errorsCount: 0,
      processedCount: 0,
      totalPagesScanned: 0,
      newUrlsFound: 0,
      totalToScrape: 0,
    };
  }

  resumeSnapshot = null;
  scanState.isActive = true;
  scanState.status = 'running';
  activeRun = executeScan(snapshot, targetRunId);
  await activeRun;
  return { ...scanState };
}

export function startHireDoorScan(options: HireDoorScanOptions = {}): HireDoorScanState {
  if(process.env.HIREDOOR_AUTOMATION_APPROVED!=='true')throw Error('HireDoor authorization required');
  if (activeRun || scanState.isActive) {
    throw new Error('A HireDoor scan is already running.');
  }
  const snapshot: ResumeSnapshot = {
    options: normalizeHireDoorOptions(options),
    queue: [],
    savedCount: 0,
    updatedCount: 0,
    duplicateCount: 0,
    skippedNoApplyCount: 0,
    errorsCount: 0,
    processedCount: 0,
    totalPagesScanned: 0,
    newUrlsFound: 0,
    totalToScrape: 0,
  };

  resumeSnapshot = null;
  scanState.isActive = true;
  scanState.status = 'running';
  activeRun = executeScan(snapshot);
  return { ...scanState };
}

export function startHireDoorDailyScheduler(): ReturnType<typeof setInterval> | null {
  const cfg = getHireDoorConfig();
  if (!cfg.dailyEnabled || dailyTimer) return dailyTimer;

  const intervalMs = cfg.intervalMinutes * 60_000;
  nextDailyRunAt = new Date(Date.now() + intervalMs).toISOString();
  log('info', `HireDoor daily incremental scheduler enabled (every ${cfg.intervalMinutes} min). Next: ${nextDailyRunAt}`);

  dailyTimer = setInterval(async () => {
    nextDailyRunAt = new Date(Date.now() + intervalMs).toISOString();
    if (process.env.HIREDOOR_AUTOMATION_APPROVED !== 'true') {
      log('warn', 'Skipping scheduled HireDoor scan: HIREDOOR_AUTOMATION_APPROVED is not set to true.');
      return;
    }
    if (activeRun || scanState.isActive) {
      log('warn', 'Skipping scheduled HireDoor incremental scan because another scan is active locally.');
      return;
    }
    const admin = getSupabaseAdminClient();
    if (admin) {
      const cutoff = new Date(Date.now() - 30 * 60_000).toISOString();
      const { count } = await admin
        .from('scan_runs')
        .select('id', { count: 'exact', head: true })
        .eq('source_id', SOURCE_ID)
        .eq('status', 'running')
        .gte('started_at', cutoff);
      if ((count ?? 0) > 0) {
        log('warn', 'Skipping scheduled HireDoor incremental scan because another instance is already running one.');
        return;
      }
    }
    try {
      startHireDoorScan({
        category: 'both',
        mode: 'incremental',
        limit: cfg.maxJobsPerScan,
        maxPages: cfg.maxPages,
      });
    } catch (err) {
      log('error', `Scheduled HireDoor scan error: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, intervalMs);

  return dailyTimer;
}

export function stopHireDoorDailyScheduler(): void {
  if (dailyTimer) {
    clearInterval(dailyTimer);
    dailyTimer = null;
  }
  nextDailyRunAt = null;
}

export function stopHireDoorScan(): HireDoorScanState {
  if (!activeRun && !scanState.isActive) {
    const admin = getSupabaseAdminClient();
    if (admin) {
      const cutoff = new Date(Date.now() - 30 * 60_000).toISOString();
      void admin
        .from('scan_runs')
        .select('id, status, meta')
        .eq('source_id', SOURCE_ID)
        .eq('status', 'running')
        .gte('started_at', cutoff)
        .order('started_at', { ascending: false })
        .limit(1)
        .maybeSingle()
        .then(({ data }) => {
          if (!data) return;
          const meta = (data.meta ?? {}) as Record<string, unknown>;
          return admin
            .from('scan_runs')
            .update({
              ...(meta.queued === true
                ? { status: 'cancelled', finished_at: new Date().toISOString() }
                : {}),
              meta: { ...meta, queued: false, stopRequested: true, currentStep: 'Stop requested...' },
            })
            .eq('id', data.id);
        });
    }
    return { ...scanState };
  }
  stopRequested = true;
  scanState.currentStep = 'Stopping after current job...';
  log('warn', 'Stop signal sent to HireDoor scraper.');
  return { ...scanState };
}

export async function stopHireDoorScanRemote(): Promise<HireDoorScanState> {
  if (activeRun || scanState.isActive) {
    return stopHireDoorScan();
  }
  const admin = getSupabaseAdminClient();
  if (admin) {
    await cleanupStaleHireDoorRuns(admin);
    const { data } = await admin
      .from('scan_runs')
      .select('id, status, meta')
      .eq('source_id', SOURCE_ID)
      .eq('status', 'running')
      .order('started_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (data) {
      const meta = (data.meta ?? {}) as Record<string, unknown>;
      const isQueued = meta.queued === true;
      await admin
        .from('scan_runs')
        .update({
          ...(isQueued ? { status: 'cancelled', finished_at: new Date().toISOString() } : {}),
          meta: {
            ...meta,
            queued: false,
            stopRequested: true,
            currentStep: isQueued ? 'Cancelled before worker start' : 'Stop requested...',
          },
        })
        .eq('id', data.id);
      return {
        ...scanState,
        status: isQueued ? 'stopped' : 'running',
        isActive: !isQueued,
        scanRunId: String(data.id),
        currentStep: isQueued ? 'Cancelled before worker start' : 'Stop requested...',
      };
    }
  }
  return { ...scanState };
}

export async function resumeHireDoorScanRemote(): Promise<HireDoorScanState> {
  if (process.env.HIREDOOR_AUTOMATION_APPROVED !== 'true') {
    throw Error('HireDoor authorization required');
  }
  if (activeRun || scanState.isActive) {
    throw new Error('A HireDoor scan is already running.');
  }
  const admin = getSupabaseAdminClient();
  if (!admin) throw new Error('Supabase admin client unavailable.');
  const { data: lastStopped } = await admin
    .from('scan_runs')
    .select('id, meta')
    .eq('source_id', SOURCE_ID)
    .eq('status', 'cancelled')
    .order('started_at', { ascending: false })
    .limit(5);
  const resumable = (lastStopped || []).find((row) => {
    const snap = (row.meta as Record<string, unknown> | null)?.resumeSnapshot as ResumeSnapshot | undefined;
    return snap && Array.isArray(snap.queue) && snap.queue.length > 0;
  });
  if (!resumable) {
    throw new Error('No stopped HireDoor scan available to resume.');
  }
  const snap = (resumable.meta as Record<string, unknown>).resumeSnapshot as ResumeSnapshot;
  return queueHireDoorScanForWorker(snap.options, { runId: String(resumable.id), snapshot: snap });
}

export function resumeHireDoorScan(): HireDoorScanState {
  if(process.env.HIREDOOR_AUTOMATION_APPROVED!=='true')throw Error('HireDoor authorization required');
  if (activeRun || scanState.isActive) {
    throw new Error('A HireDoor scan is already running.');
  }
  if (!resumeSnapshot || resumeSnapshot.queue.length === 0) {
    throw new Error('No stopped HireDoor scan available to resume.');
  }
  const snapshot = resumeSnapshot;
  resumeSnapshot = null;
  scanState.isActive = true;
  scanState.status = 'running';
  activeRun = executeScan(snapshot);
  return { ...scanState };
}
