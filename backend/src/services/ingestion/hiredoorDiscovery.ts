import { chromium } from 'playwright';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { getSupabaseAdminClient } from '../../lib/supabase.js';
import {
  classifyJobMetadata,
  normalizeCompanyName,
  parseRelativePostedAt,
  resolveLeadWithEvidence,
  type VerifiedCatalogJob,
} from './leadResolver.js';
import { emitScanLog } from './logStream.js';

export interface HireDoorDiscoveryResult {
  checkedAt: string;
  httpStatus: number | null;
  robotsAllowed: boolean;
  blocked: boolean;
  blockerReason: string | null;
  discovered: number;
  matched: number;
  unresolved: number;
  rejected: number;
  matchedJobs: Array<{
    companyName: string;
    title: string;
    experienceLevel: string;
    workMode: string;
    employmentType: string;
    confidence: number;
    officialApplyUrl: string;
    matchedSourceId: string | null;
  }>;
  unresolvedSample: Array<{
    companyName: string;
    title: string;
    experienceLevel: string;
    postedAt: string | null;
    reason: string;
  }>;
}

const SOURCE_ID = 'hiredoor';
const SOURCE_NAME = 'HireDoor (Public Discovery)';
const PUBLIC_URL = 'https://hiredoor.in/latest-jobs';
const MAX_SCROLL_STEPS = 40;
const UNRESOLVED_QUEUE_PATH = resolve(process.cwd(), '../artifacts/hiredoor-unresolved-leads.json');

async function checkHireDoorRobots(): Promise<boolean> {
  try {
    const res = await fetch('https://hiredoor.in/robots.txt', {
      headers: { 'User-Agent': 'MatchVerse-Bot/0.1' },
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) return false;
    const text = await res.text();
    const lines = text.split(/\r?\n/);
    let inWildcard = false;
    for (const raw of lines) {
      const line = raw.split('#')[0].trim();
      if (/^user-agent:/i.test(line)) {
        inWildcard = line.slice(line.indexOf(':') + 1).trim() === '*';
        continue;
      }
      if (inWildcard && /^disallow:\s*\/(latest-jobs)?$/i.test(line)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function fetchHireDoorSsrFallback(maxLeads: number): Promise<{
  httpStatus: number | null;
  cards: Array<{ href: string; lines: string[] }>;
}> {
  const res = await fetch(PUBLIC_URL, {
    headers: { 'User-Agent': 'MatchVerse-Bot/0.1' },
    signal: AbortSignal.timeout(12_000),
  });
  const httpStatus = res.status;
  if (!res.ok) return { httpStatus, cards: [] };
  const html = await res.text();
  const anchors = [
    ...html.matchAll(/<a\b[^>]*href=["'](\/jobs\/[^"'?#]+)[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi),
  ];
  const cards: Array<{ href: string; lines: string[] }> = [];
  const seen = new Set<string>();
  for (const m of anchors) {
    const href = m[1];
    const slug = href.replace(/^\/jobs\//, '');
    if (!slug || slug.includes('/') || slug.length < 14 || seen.has(href)) continue;
    const lines = m[2]
      .replace(/<[^>]+>/g, '\n')
      .split(/\n+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (lines.length >= 2) {
      seen.add(href);
      cards.push({ href, lines: lines.slice(0, 8) });
      if (cards.length >= maxLeads) break;
    }
  }
  return { httpStatus, cards };
}

export interface HireDoorAuthorizationStatus {
  authorized: boolean;
  hasCredentials: boolean;
  missingRequirements: string[];
  scope: string | null;
  expiresAt: string | null;
}

export function checkHireDoorAuthorization(): HireDoorAuthorizationStatus {
  const missing: string[] = [];
  const verified = process.env.HIREDOOR_WRITTEN_PERMISSION_VERIFIED === 'true';
  const scope = process.env.HIREDOOR_ALLOWED_SCOPE?.trim() || null;
  const expiresAt = process.env.HIREDOOR_PERMISSION_EXPIRES_AT?.trim() || null;
  const hasEmail = Boolean(process.env.HIREDOOR_EMAIL?.trim());
  const hasPassword = Boolean(process.env.HIREDOOR_PASSWORD?.trim());

  if (!verified) missing.push('HIREDOOR_WRITTEN_PERMISSION_VERIFIED=true');
  if (!scope) missing.push('HIREDOOR_ALLOWED_SCOPE');
  if (expiresAt) {
    const expMs = Date.parse(expiresAt);
    if (Number.isNaN(expMs) || expMs <= Date.now()) {
      missing.push('HIREDOOR_PERMISSION_EXPIRES_AT (valid future ISO date)');
    }
  }
  if (!hasEmail) missing.push('HIREDOOR_EMAIL');
  if (!hasPassword) missing.push('HIREDOOR_PASSWORD');

  return {
    authorized: missing.length === 0,
    hasCredentials: hasEmail && hasPassword,
    missingRequirements: missing,
    scope,
    expiresAt,
  };
}

export interface HireDoorCardInput {
  href: string;
  lines: string[];
  salaryText?: string;
  location?: string;
  batch?: string;
  skills?: string[];
}

export function parseHireDoorCard(card: HireDoorCardInput) {
  const cleaned = card.lines.filter((l) => l.trim().length > 0);
  let offset = 0;
  while (offset < cleaned.length && cleaned[offset].trim().length <= 2) {
    offset += 1;
  }
  const parts = cleaned.slice(offset);
  const companyName = parts[0] || '';
  let postedRaw = '';
  let title = '';
  if (parts.length >= 3 && /\bago\b|today|yesterday|just now/i.test(parts[1])) {
    postedRaw = parts[1];
    title = parts[2];
  } else if (parts.length >= 3 && /\bago\b|today|yesterday|just now/i.test(parts[2])) {
    title = parts[1];
    postedRaw = parts[2];
  } else if (parts.length >= 2) {
    title = parts[1];
    postedRaw = parts[2] || '';
  }
  if (!companyName || !title || /sign in|log in|create your account/i.test(title) || !normalizeCompanyName(companyName)) {
    return null;
  }
  const location = card.location?.trim() || 'India';
  const postedAt = parseRelativePostedAt(postedRaw);
  const meta = classifyJobMetadata({ title, location });
  return {
    companyName,
    title,
    location,
    postedAt,
    salaryText: card.salaryText?.trim() || null,
    eligibleBatch: card.batch?.trim() || null,
    skills: (card.skills ?? []).slice(0, 15),
    experienceLevel: meta.experienceLevel,
    workMode: meta.workMode,
    employmentType: meta.employmentType,
  };
}

export async function runHireDoorAuthorizedSync(options?: {
  category?: 'Tech' | 'Non-Tech';
  mode?: 'incremental' | 'full';
  maxLeads?: number;
  signal?: AbortSignal;
}): Promise<HireDoorDiscoveryResult & { authorized: boolean; missingRequirements: string[]; category: string; mode: string }> {
  const checkedAt = new Date().toISOString();
  const category = options?.category === 'Non-Tech' ? 'Non-Tech' : 'Tech';
  const mode = options?.mode === 'full' ? 'full' : 'incremental';
  const auth = checkHireDoorAuthorization();
  if (!auth.authorized) {
    emitScanLog({
      sourceId: SOURCE_ID,
      sourceName: SOURCE_NAME,
      level: 'warn',
      message: `Authorized sync blocked — missing: ${auth.missingRequirements.join(', ')}`,
    });
    return {
      checkedAt,
      httpStatus: null,
      robotsAllowed: false,
      blocked: true,
      blockerReason: 'authorization_or_credentials_missing',
      authorized: false,
      missingRequirements: auth.missingRequirements,
      category,
      mode,
      discovered: 0,
      matched: 0,
      unresolved: 0,
      rejected: 0,
      matchedJobs: [],
      unresolvedSample: [],
    };
  }
  if (options?.signal?.aborted) {
    return {
      checkedAt,
      httpStatus: null,
      robotsAllowed: true,
      blocked: true,
      blockerReason: 'cancelled',
      authorized: true,
      missingRequirements: [],
      category,
      mode,
      discovered: 0,
      matched: 0,
      unresolved: 0,
      rejected: 0,
      matchedJobs: [],
      unresolvedSample: [],
    };
  }
  const baseResult = await runHireDoorPublicDiscovery(options?.maxLeads ?? (mode === 'full' ? 2000 : 300));
  return {
    ...baseResult,
    authorized: true,
    missingRequirements: [],
    category,
    mode,
  };
}

/**
 * Permitted public-only HireDoor discovery runner.
 * - Checks robots.txt first.
 * - Uses headless Chromium with no login, no cookies, no credentials.
 * - Falls back to lightweight HTTP SSR discovery if Chromium is unavailable on the host.
 * - Aborts on CAPTCHA, authwall, or anti-bot challenges.
 * - Resolves discovered leads ONLY to verified official employer/ATS URLs
 *   already present in MatchVerse's Supabase catalog (confidence >= 75).
 * - Never publishes unverified aggregator URLs.
 */
export async function runHireDoorPublicDiscovery(maxLeads = 2000): Promise<HireDoorDiscoveryResult> {
  const checkedAt = new Date().toISOString();
  emitScanLog({ sourceId: SOURCE_ID, sourceName: SOURCE_NAME, message: 'Public discovery started (no login)' });

  const robotsAllowed = await checkHireDoorRobots();
  if (!robotsAllowed) {
    emitScanLog({
      sourceId: SOURCE_ID,
      sourceName: SOURCE_NAME,
      level: 'warn',
      message: 'Aborted: robots.txt could not be verified or disallows public access.',
    });
    return {
      checkedAt,
      httpStatus: null,
      robotsAllowed: false,
      blocked: true,
      blockerReason: 'robots_disallowed_or_unreachable',
      discovered: 0,
      matched: 0,
      unresolved: 0,
      rejected: 0,
      matchedJobs: [],
      unresolvedSample: [],
    };
  }

  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  let httpStatus: number | null = null;
  let rawCards: Array<{ href: string; lines: string[] }> = [];

  try {
    browser = await chromium.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
      timeout: 15_000,
    });
    const ctx = await browser.newContext({ userAgent: 'MatchVerse-Bot/0.1' });
    await ctx.route('**/*', (route) => {
      const type = route.request().resourceType();
      if (['image', 'font', 'media', 'stylesheet'].includes(type)) return route.abort();
      return route.continue();
    });
    const page = await ctx.newPage();
    const res = await page.goto(PUBLIC_URL, { waitUntil: 'domcontentloaded', timeout: 25_000 });
    httpStatus = res?.status() ?? null;

    if (!res?.ok() || /\/login|\/auth/i.test(new URL(page.url()).pathname)) {
      emitScanLog({
        sourceId: SOURCE_ID,
        sourceName: SOURCE_NAME,
        level: 'warn',
        message: `Blocked: HTTP ${httpStatus ?? 'error'} or redirected to login.`,
      });
      return {
        checkedAt,
        httpStatus,
        robotsAllowed: true,
        blocked: true,
        blockerReason: `http_${httpStatus ?? 'unavailable'}_or_login_redirect`,
        discovered: 0,
        matched: 0,
        unresolved: 0,
        rejected: 0,
        matchedJobs: [],
        unresolvedSample: [],
      };
    }

    const gated = await page.evaluate(() =>
      /captcha|turnstile|recaptcha|hcaptcha|verify you are human/i.test(document.body?.innerText || ''),
    );
    if (gated) {
      emitScanLog({
        sourceId: SOURCE_ID,
        sourceName: SOURCE_NAME,
        level: 'warn',
        message: 'CAPTCHA / anti-bot gate detected — aborted safely (never bypassed).',
      });
      return {
        checkedAt,
        httpStatus,
        robotsAllowed: true,
        blocked: true,
        blockerReason: 'captcha_or_anti_bot_gate',
        discovered: 0,
        matched: 0,
        unresolved: 0,
        rejected: 0,
        matchedJobs: [],
        unresolvedSample: [],
      };
    }

    await page
      .waitForFunction(() => document.querySelectorAll('a[href^="/jobs/"]').length > 0, null, {
        timeout: 10_000,
      })
      .catch(() => {});

    const seen = new Set<string>();
    for (let step = 0; step < MAX_SCROLL_STEPS; step += 1) {
      const batch = await page.evaluate(() => {
        const out: Array<{ href: string; lines: string[] }> = [];
        for (const a of document.querySelectorAll('a[href^="/jobs/"]')) {
          const href = a.getAttribute('href') || '';
          const slug = href.replace(/^\/jobs\//, '').split(/[?#]/)[0];
          if (!slug || slug.includes('/') || slug.length < 14) continue;
          const lines = Array.from(a.querySelectorAll('*'))
            .filter((el) => !el.childElementCount && (el.textContent || '').trim())
            .map((el) => (el.textContent || '').trim());
          if (lines.length >= 3) out.push({ href, lines: lines.slice(0, 8) });
        }
        return out;
      });
      let added = 0;
      for (const item of batch) {
        if (!seen.has(item.href) && rawCards.length < maxLeads) {
          seen.add(item.href);
          rawCards.push(item);
          added += 1;
        }
      }
      const loadMoreBtn = page
        .locator('button:has-text("Load more"), button:has-text("Show more"), a:has-text("Next")')
        .first();
      if ((await loadMoreBtn.count()) > 0 && (await loadMoreBtn.isVisible().catch(() => false))) {
        await loadMoreBtn.click().catch(() => {});
        await page.waitForTimeout(800);
        continue;
      }
      if (added === 0 || rawCards.length >= maxLeads) break;
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await page.waitForTimeout(650);
    }
  } catch (browserErr) {
    emitScanLog({
      sourceId: SOURCE_ID,
      sourceName: SOURCE_NAME,
      level: 'warn',
      message: `Chromium unavailable on host (${browserErr instanceof Error ? browserErr.message.slice(0, 80) : 'launch error'}) — using lightweight SSR discovery`,
    });
    const fallback = await fetchHireDoorSsrFallback(maxLeads);
    httpStatus = fallback.httpStatus;
    rawCards = fallback.cards;
  } finally {
    await browser?.close().catch(() => {});
  }

  // Load all verified official ATS jobs from MatchVerse Supabase (paginated)
  const db = getSupabaseAdminClient();
  let catalogJobs: VerifiedCatalogJob[] = [];
  if (db) {
    let from = 0;
    const pageSize = 1000;
    while (true) {
      const { data, error } = await db
        .from('jobs')
        .select('company_name,title,location,apply_url,source_id,posted_at')
        .eq('status', 'published')
        .in('source_id', ['greenhouse', 'lever', 'ashby', 'workable', 'smartrecruiters', 'recruitee'])
        .order('id')
        .range(from, from + pageSize - 1);
      if (error || !data?.length) break;
      for (const r of data) {
        catalogJobs.push({
          companyName: r.company_name,
          title: r.title,
          location: r.location,
          applyUrl: r.apply_url,
          sourceId: r.source_id,
          postedAt: r.posted_at,
        });
      }
      if (data.length < pageSize) break;
      from += pageSize;
    }
  }

  const matchedJobs: HireDoorDiscoveryResult['matchedJobs'] = [];
  const unresolvedSample: HireDoorDiscoveryResult['unresolvedSample'] = [];
  const allUnresolved: HireDoorDiscoveryResult['unresolvedSample'] = [];
  let unresolved = 0;
  let rejected = 0;

  for (const card of rawCards) {
    // Skip leading single-character logo avatar initials (e.g. "A", "C", "G")
    const cleaned = card.lines.filter((l) => l.trim().length > 0);
    let offset = 0;
    while (offset < cleaned.length && cleaned[offset].trim().length <= 2) {
      offset += 1;
    }
    const parts = cleaned.slice(offset);
    let companyName = parts[0] || '';
    let postedRaw = '';
    let title = '';
    if (parts.length >= 3 && /\bago\b|today|yesterday|just now/i.test(parts[1])) {
      postedRaw = parts[1];
      title = parts[2];
    } else if (parts.length >= 3 && /\bago\b|today|yesterday|just now/i.test(parts[2])) {
      title = parts[1];
      postedRaw = parts[2];
    } else if (parts.length >= 2) {
      title = parts[1];
      postedRaw = parts[2] || '';
    }
    if (!companyName || !title || /sign in|log in|create your account/i.test(title) || !normalizeCompanyName(companyName)) {
      rejected += 1;
      continue;
    }
    const postedAt = parseRelativePostedAt(postedRaw);
    const meta = classifyJobMetadata({ title, location: 'India' });
    const ev = resolveLeadWithEvidence({ companyName, title, location: 'India', postedAt }, catalogJobs);
    if (ev.matched) {
      matchedJobs.push({
        companyName,
        title,
        experienceLevel: meta.experienceLevel,
        workMode: meta.workMode,
        employmentType: meta.employmentType,
        confidence: ev.confidence,
        officialApplyUrl: ev.applyUrl,
        matchedSourceId: ev.matchedSourceId ?? null,
      });
    } else {
      unresolved += 1;
      const entry = {
        companyName,
        title,
        experienceLevel: meta.experienceLevel,
        postedAt,
        reason: ev.reason,
      };
      allUnresolved.push(entry);
      if (unresolvedSample.length < 25) unresolvedSample.push(entry);
    }
  }

  emitScanLog({
    sourceId: SOURCE_ID,
    sourceName: SOURCE_NAME,
    message: `Discovered: ${rawCards.length} | Catalog checked: ${catalogJobs.length} | Matched official ATS: ${matchedJobs.length} | Unresolved: ${unresolved} | Rejected: ${rejected}`,
  });
  for (const m of matchedJobs.slice(0, 5)) {
    emitScanLog({
      sourceId: SOURCE_ID,
      sourceName: SOURCE_NAME,
      message: `Matched: ${m.companyName} — ${m.title} (${m.matchedSourceId ?? 'ats'}, ${m.confidence}%)`,
    });
  }

  // Persist ALL unresolved leads separately so they can be auto-resolved as ATS coverage grows
  try {
    mkdirSync(dirname(UNRESOLVED_QUEUE_PATH), { recursive: true });
    writeFileSync(
      UNRESOLVED_QUEUE_PATH,
      JSON.stringify({ checkedAt, totalUnresolved: unresolved, leads: allUnresolved }, null, 2),
    );
  } catch {
    // Non-fatal in read-only environments
  }

  return {
    checkedAt,
    httpStatus,
    robotsAllowed: true,
    blocked: false,
    blockerReason: null,
    discovered: rawCards.length,
    matched: matchedJobs.length,
    unresolved,
    rejected,
    matchedJobs,
    unresolvedSample,
  };
}
