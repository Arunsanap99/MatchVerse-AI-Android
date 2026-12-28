import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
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

export interface LinkedInCardInput {
  externalId?: string | null;
  title: string;
  companyName: string;
  location?: string | null;
  postedRaw?: string | null;
  salaryText?: string | null;
  descriptionText?: string | null;
  href?: string | null;
}

export interface LinkedInAuthorizationStatus {
  authorized: boolean;
  missingRequirements: string[];
  scope: string | null;
  expiresAt: string | null;
  rateLimitPerMin: number;
}

export interface LinkedInDiscoveryOptions {
  keywords?: string;
  location?: string;
  maxLeads?: number;
  maxScrollSteps?: number;
}

export interface LinkedInDiscoveryResult {
  checkedAt: string;
  durationMs: number;
  authorized: boolean;
  blocked: boolean;
  blockerReason: string | null;
  missingRequirements: string[];
  httpStatus: number | null;
  discovered: number;
  matched: number;
  unresolved: number;
  rejected: number;
  matchedJobs: Array<{
    companyName: string;
    title: string;
    location: string;
    experienceLevel: string;
    workMode: string;
    employmentType: string;
    confidence: number;
    officialApplyUrl: string;
    matchedSourceId: string | null;
    postedAt: string | null;
  }>;
  unresolvedSample: Array<{
    companyName: string;
    title: string;
    location: string;
    experienceLevel: string;
    postedAt: string | null;
    reason: string;
  }>;
}

const SOURCE_ID = 'linkedin';
const SOURCE_NAME = 'LinkedIn Jobs';
const UNRESOLVED_QUEUE_PATH = resolve(process.cwd(), '../artifacts/linkedin-unresolved-leads.json');

/**
 * Checks explicit server-side authorization documentation flags before ANY
 * LinkedIn network or browser access is attempted.
 */
export function checkLinkedInAuthorization(): LinkedInAuthorizationStatus {
  const missing: string[] = [];
  const verified = process.env.LINKEDIN_WRITTEN_PERMISSION_VERIFIED === 'true';
  const scope = process.env.LINKEDIN_ALLOWED_SCOPE?.trim() || null;
  const expiresAt = process.env.LINKEDIN_PERMISSION_EXPIRES_AT?.trim() || null;
  const rateLimitPerMin = Math.max(
    1,
    Math.min(30, Number.parseInt(process.env.LINKEDIN_RATE_LIMIT_PER_MIN || '6', 10) || 6),
  );

  if (!verified) missing.push('LINKEDIN_WRITTEN_PERMISSION_VERIFIED=true');
  if (!scope) missing.push('LINKEDIN_ALLOWED_SCOPE');
  if (expiresAt && !Number.isNaN(Date.parse(expiresAt)) && Date.parse(expiresAt) <= Date.now()) {
    missing.push('LINKEDIN_PERMISSION_EXPIRES_AT (expired)');
  }

  return {
    authorized: missing.length === 0,
    missingRequirements: missing,
    scope,
    expiresAt,
    rateLimitPerMin,
  };
}

const SKILL_KEYWORDS = [
  'javascript',
  'typescript',
  'react',
  'node.js',
  'nodejs',
  'python',
  'java',
  'go',
  'sql',
  'postgresql',
  'aws',
  'docker',
  'kubernetes',
  'figma',
  'machine learning',
  'pytorch',
  'graphql',
  'rest',
  'redis',
  'next.js',
];

export function extractSkillsFromText(text: string | null | undefined): string[] {
  const lower = String(text ?? '').toLowerCase();
  if (!lower) return [];
  return SKILL_KEYWORDS.filter((kw) => new RegExp(`\\b${kw.replace(/[.+]/g, '\\$&')}\\b`, 'i').test(lower));
}

/**
 * Extracts LinkedIn job cards from a Playwright Page and optionally clicks
 * pagination ("See more jobs" / "Load more") buttons.
 * Reusable for both authorized live sessions and local Chromium fixture tests.
 */
export async function extractLinkedInCardsFromPage(
  page: import('playwright').Page,
  maxLeads = 150,
  maxClicks = 4,
): Promise<LinkedInCardInput[]> {
  for (let click = 0; click < maxClicks; click += 1) {
    const count = await page.locator('.base-search-card').count();
    if (count >= maxLeads) break;
    const loadMore = page
      .locator('button:has-text("See more jobs"), button:has-text("Load more"), button.infinite-scroller__show-more-button')
      .first();
    if ((await loadMore.count()) === 0 || !(await loadMore.isVisible().catch(() => false))) break;
    await loadMore.click().catch(() => {});
    await page.waitForTimeout(300);
  }

  const cards = await page.evaluate(() =>
    Array.from(document.querySelectorAll('.base-search-card')).map((card) => ({
      externalId: card.getAttribute('data-entity-urn') || null,
      title: card.querySelector('.base-search-card__title')?.textContent?.trim() || '',
      companyName: card.querySelector('.base-search-card__subtitle')?.textContent?.trim() || '',
      location: card.querySelector('.job-search-card__location')?.textContent?.trim() || '',
      postedRaw: card.querySelector('time')?.textContent?.trim() || '',
      salaryText: card.querySelector('.job-search-card__salary-info')?.textContent?.trim() || null,
      descriptionText: card.querySelector('.base-search-card__metadata')?.textContent?.trim() || null,
      href: (card.querySelector('a.base-card__full-link') as HTMLAnchorElement | null)?.href || null,
    })),
  );
  return cards.slice(0, maxLeads);
}

/**
 * Extracts a numeric LinkedIn job ID from a URN (`urn:li:jobPosting:1234567890`)
 * or a job posting URL (`/jobs/view/software-engineer-1234567890` or `?currentJobId=1234567890`).
 */
export function extractLinkedInJobId(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const urnMatch = /urn:li:jobPosting:(\d{6,15})/i.exec(trimmed);
  if (urnMatch) return urnMatch[1];
  try {
    const u = new URL(trimmed);
    const host = u.hostname.toLowerCase();
    if (host === 'linkedin.com' || host.endsWith('.linkedin.com')) {
      const pathMatch = /\/jobs\/view\/(?:[a-z0-9-]+-)?(\d{6,15})\/?$/i.exec(u.pathname);
      if (pathMatch) return pathMatch[1];
      const qId = u.searchParams.get('currentJobId');
      if (qId && /^\d{6,15}$/.test(qId)) return qId;
    }
  } catch {
    // not a URL
  }
  return null;
}

/**
 * Pure parser & normalizer for LinkedIn search cards (used by both the live
 * browser runner and deterministic unit/extraction tests).
 */
export function parseLinkedInJobCards(cards: LinkedInCardInput[], nowMs = Date.now()) {
  const seen = new Set<string>();
  const valid: Array<{
    externalId: string;
    companyName: string;
    normalizedCompany: string;
    title: string;
    location: string;
    salaryText: string | null;
    skills: string[];
    postedAt: string | null;
    employmentType: string;
    workMode: 'remote' | 'hybrid' | 'onsite';
    experienceLevel: string;
    sourceUrl: string | null;
  }> = [];
  let rejected = 0;

  for (const c of cards) {
    const title = String(c.title ?? '').trim();
    const companyName = String(c.companyName ?? '').trim();
    const normalizedCompany = normalizeCompanyName(companyName);
    if (title.length < 3 || !normalizedCompany || /sign in|log in|join linkedin/i.test(title)) {
      rejected += 1;
      continue;
    }
    const location = String(c.location ?? 'India').trim() || 'India';
    const jobId = extractLinkedInJobId(c.externalId) ?? extractLinkedInJobId(c.href);
    const externalId = jobId
      ? `urn:li:jobPosting:${jobId}`
      : String(c.externalId ?? `${normalizedCompany}::${title.toLowerCase()}::${location.toLowerCase()}`).trim();
    if (seen.has(externalId)) continue;
    seen.add(externalId);

    const postedAt = parseRelativePostedAt(c.postedRaw, nowMs);
    const meta = classifyJobMetadata({
      title,
      location,
      descriptionText: c.descriptionText ?? null,
    });
    const skills = extractSkillsFromText(`${title} ${c.descriptionText ?? ''}`);
    const sourceUrl = jobId
      ? `https://www.linkedin.com/jobs/view/${jobId}`
      : typeof c.href === 'string' && /^https:\/\/([a-z0-9-]+\.)?linkedin\.com\/jobs\//i.test(c.href)
        ? c.href.split('?')[0]
        : null;

    valid.push({
      externalId,
      companyName,
      normalizedCompany,
      title,
      location,
      salaryText: typeof c.salaryText === 'string' && c.salaryText.trim() ? c.salaryText.trim() : null,
      skills,
      postedAt,
      employmentType: meta.employmentType,
      workMode: meta.workMode,
      experienceLevel: meta.experienceLevel,
      sourceUrl,
    });
  }

  return { valid, rejected };
}

/**
 * Authorization-gated LinkedIn Playwright/Chromium job discovery runner.
 * - Refuses to run without explicit written-permission configuration flags.
 * - Stops immediately on authwall, checkpoint, login redirect, CAPTCHA, or HTTP 401/403/429.
 * - Resolves valid leads ONLY to verified official employer ATS URLs via leadResolver.ts.
 * - Stores unresolved leads separately; never publishes unverified aggregator URLs.
 */
export async function runLinkedInDiscovery(
  options: LinkedInDiscoveryOptions = {},
): Promise<LinkedInDiscoveryResult> {
  const startedAt = Date.now();
  const checkedAt = new Date(startedAt).toISOString();
  const auth = checkLinkedInAuthorization();

  if (!auth.authorized) {
    emitScanLog({
      sourceId: SOURCE_ID,
      sourceName: SOURCE_NAME,
      level: 'warn',
      message: `Live collection blocked — missing written authorization config: ${auth.missingRequirements.join(', ')}`,
    });
    return {
      checkedAt,
      durationMs: Date.now() - startedAt,
      authorized: false,
      blocked: true,
      blockerReason: 'missing_written_authorization_config',
      missingRequirements: auth.missingRequirements,
      httpStatus: null,
      discovered: 0,
      matched: 0,
      unresolved: 0,
      rejected: 0,
      matchedJobs: [],
      unresolvedSample: [],
    };
  }

  const keywords = options.keywords?.trim() || 'Software Engineer';
  const location = options.location?.trim() || 'India';
  const maxLeads = Math.max(1, Math.min(500, options.maxLeads ?? 150));
  const maxScrollSteps = Math.max(1, Math.min(20, options.maxScrollSteps ?? 8));
  const targetUrl = `https://www.linkedin.com/jobs/search/?keywords=${encodeURIComponent(keywords)}&location=${encodeURIComponent(location)}`;

  emitScanLog({
    sourceId: SOURCE_ID,
    sourceName: SOURCE_NAME,
    message: `Authorized discovery started (scope: ${auth.scope}, keywords: "${keywords}", location: "${location}")`,
  });

  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  let httpStatus: number | null = null;
  let rawCards: LinkedInCardInput[] = [];

  try {
    browser = await chromium.launch({ headless: true });
    const ctx = await browser.newContext({ userAgent: 'MatchVerse-Bot/0.1' });
    await ctx.route('**/*', (route) => {
      if (['image', 'font', 'media', 'stylesheet'].includes(route.request().resourceType())) {
        return route.abort();
      }
      return route.continue();
    });
    const page = await ctx.newPage();
    const res = await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 25_000 });
    httpStatus = res?.status() ?? null;

    if (!res?.ok() || /authwall|checkpoint|login|challenge/i.test(page.url())) {
      emitScanLog({
        sourceId: SOURCE_ID,
        sourceName: SOURCE_NAME,
        level: 'warn',
        message: `Stopped: HTTP ${httpStatus ?? 'error'} or authwall/checkpoint redirect.`,
      });
      return {
        checkedAt,
        durationMs: Date.now() - startedAt,
        authorized: true,
        blocked: true,
        blockerReason: `http_${httpStatus ?? 'error'}_or_authwall`,
        missingRequirements: [],
        httpStatus,
        discovered: 0,
        matched: 0,
        unresolved: 0,
        rejected: 0,
        matchedJobs: [],
        unresolvedSample: [],
      };
    }

    const gated = await page.evaluate(() =>
      /captcha|verify you are human|security verification/i.test(document.body?.innerText || ''),
    );
    if (gated) {
      emitScanLog({
        sourceId: SOURCE_ID,
        sourceName: SOURCE_NAME,
        level: 'warn',
        message: 'CAPTCHA / verification gate detected — aborted safely.',
      });
      return {
        checkedAt,
        durationMs: Date.now() - startedAt,
        authorized: true,
        blocked: true,
        blockerReason: 'captcha_or_verification_gate',
        missingRequirements: [],
        httpStatus,
        discovered: 0,
        matched: 0,
        unresolved: 0,
        rejected: 0,
        matchedJobs: [],
        unresolvedSample: [],
      };
    }

    for (let step = 0; step < maxScrollSteps; step += 1) {
      const batch = await extractLinkedInCardsFromPage(page, maxLeads, 1);
      if (batch.length >= maxLeads || (step > 0 && batch.length === rawCards.length)) {
        rawCards = batch.slice(0, maxLeads);
        break;
      }
      rawCards = batch;
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await page.waitForTimeout(Math.ceil(60_000 / auth.rateLimitPerMin));
    }
  } finally {
    await browser?.close().catch(() => {});
  }

  const { valid, rejected } = parseLinkedInJobCards(rawCards);

  const db = getSupabaseAdminClient();
  let catalogJobs: VerifiedCatalogJob[] = [];
  if (db) {
    const { data } = await db
      .from('jobs')
      .select('company_name,title,location,apply_url,source_id,posted_at')
      .eq('status', 'published')
      .in('source_id', ['greenhouse', 'lever', 'ashby', 'workable', 'smartrecruiters', 'recruitee'])
      .limit(4000);
    catalogJobs = (data ?? []).map((r) => ({
      companyName: r.company_name,
      title: r.title,
      location: r.location,
      applyUrl: r.apply_url,
      sourceId: r.source_id,
      postedAt: r.posted_at,
    }));
  }

  const matchedJobs: LinkedInDiscoveryResult['matchedJobs'] = [];
  const unresolvedSample: LinkedInDiscoveryResult['unresolvedSample'] = [];
  let unresolved = 0;

  for (const lead of valid) {
    const ev = resolveLeadWithEvidence(
      { companyName: lead.companyName, title: lead.title, location: lead.location, postedAt: lead.postedAt },
      catalogJobs,
    );
    if (ev.matched) {
      matchedJobs.push({
        companyName: lead.companyName,
        title: lead.title,
        location: lead.location,
        experienceLevel: lead.experienceLevel,
        workMode: lead.workMode,
        employmentType: lead.employmentType,
        confidence: ev.confidence,
        officialApplyUrl: ev.applyUrl,
        matchedSourceId: ev.matchedSourceId ?? null,
        postedAt: lead.postedAt,
      });
    } else {
      unresolved += 1;
      if (unresolvedSample.length < 25) {
        unresolvedSample.push({
          companyName: lead.companyName,
          title: lead.title,
          location: lead.location,
          experienceLevel: lead.experienceLevel,
          postedAt: lead.postedAt,
          reason: ev.reason,
        });
      }
    }
  }

  try {
    mkdirSync(dirname(UNRESOLVED_QUEUE_PATH), { recursive: true });
    writeFileSync(
      UNRESOLVED_QUEUE_PATH,
      JSON.stringify({ checkedAt, totalUnresolved: unresolved, leads: unresolvedSample }, null, 2),
    );
  } catch {
    // Non-fatal
  }

  emitScanLog({
    sourceId: SOURCE_ID,
    sourceName: SOURCE_NAME,
    message: `Discovered: ${valid.length} | Matched official ATS: ${matchedJobs.length} | Unresolved: ${unresolved} | Rejected: ${rejected}`,
  });

  return {
    checkedAt,
    durationMs: Date.now() - startedAt,
    authorized: true,
    blocked: false,
    blockerReason: null,
    missingRequirements: [],
    httpStatus,
    discovered: valid.length,
    matched: matchedJobs.length,
    unresolved,
    rejected,
    matchedJobs,
    unresolvedSample,
  };
}
