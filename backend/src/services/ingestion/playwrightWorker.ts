import { approvedPortal, openEmployer } from './portal.js';

import type { RawJobCandidate } from './types.js';

export interface PlaywrightSourceRequest {
  sourceId: string;
  targetUrl: string;
  companyName?: string;
  maxPages?: number;
  onPage?: (count: number) => Promise<void>;
  timeoutMs?: number;
}

export const PLAYWRIGHT_DEFAULTS = {
  maxConcurrency: 2,
  maxPagesPerRun: 15,
  timeoutMs: 25_000,
  respectRobotsTxt: true,
} as const;

let activeSessions = 0;

function portalFailure(message: string): never {
  const err = new Error(message);
  err.name = 'PortalError';
  throw err;
}
function isBlockedContent(status: number, body: string): string | null {
  if (status === 401 || status === 403) return `HTTP ${status} access denied`;
  if (status === 429) return 'HTTP 429 rate limited';
  if (/cf-browser-verification|challenges\.cloudflare\.com|attention required/i.test(body)) {
    return 'Cloudflare / anti-bot challenge detected';
  }
  if (/g-recaptcha|hcaptcha|turnstile|verify you are human/i.test(body)) {
    return 'CAPTCHA detected — aborting (never bypassed)';
  }
  return null;
}

export async function isAllowedByRobots(targetUrl: string): Promise<{ allowed: boolean; reason: string }> {
  try {
    const parsed = approvedPortal(targetUrl);
    const robotsUrl = `${parsed.origin}/robots.txt`;
    const res = await fetch(robotsUrl, {
      redirect: 'error',
      headers: { 'User-Agent': 'MatchVerse-Bot/0.1' },
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) {
      return { allowed: res.status === 404, reason: `No robots.txt (HTTP ${res.status})` };
    }
    const text = await res.text();
    const lines = text.split(/\r?\n/);
    let inWildcard = false;
    let rulesStarted = false;
    for (const raw of lines) {
      const line = raw.split('#')[0].trim();
      if (/^user-agent:/i.test(line)) {
        if (rulesStarted) inWildcard = false;
        rulesStarted = false;
        const agent = line
          .slice(line.indexOf(':') + 1)
          .trim()
          .toLowerCase();
        inWildcard ||= agent === '*' || agent === 'matchverse-bot';
        continue;
      }
      if (/^(disallow|allow):/i.test(line)) rulesStarted = true;
      if (inWildcard && /^disallow:\s*\/$/i.test(line)) {
        return { allowed: false, reason: 'Disallowed globally by robots.txt (Disallow: /)' };
      } else if (inWildcard && /^disallow:\s*(\S+)/i.test(line)) {
        const path = line.match(/^disallow:\s*(\S+)/i)?.[1] ?? '';
        if (path && decodeURIComponent(parsed.pathname).startsWith(path.split('*')[0].replace(/\$/, ''))) {
          return { allowed: false, reason: `Disallowed by robots.txt (${path})` };
        }
      }
    }
    return { allowed: true, reason: 'Permitted by robots.txt' };
  } catch (err) {
    return {
      allowed: false,
      reason: `robots.txt check failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export function extractJsonLdJobs(
  html: string,
  sourceId: string,
  fallbackUrl: string,
  companyFallback?: string,
): RawJobCandidate[] {
  const results: RawJobCandidate[] = [];
  const blocks = [
    ...html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi),
  ];
  for (const b of blocks) {
    try {
      const parsed = JSON.parse(b[1].trim());
      const items: unknown[] = [parsed];
      for (let i = 0; i < items.length && i < 1500; i++) {
        const value = items[i];
        if (Array.isArray(value)) {
          items.push(...value.slice(0, Math.max(0, 1500 - items.length)));
          continue;
        }
        if (!value || typeof value !== 'object') continue;
        const parent = value as Record<string, unknown>;
        for (const k of ['@graph', 'itemListElement', 'item', 'mainEntity'])
          if (parent[k]) items.push(parent[k]);
        {
          const node = parent as Record<string, any>;
          if (![node['@type']].flat().includes('JobPosting')) continue;
          let link: URL;
          try {
            link = new URL(typeof node.url === 'string' ? node.url : fallbackUrl, fallbackUrl);
          } catch {
            continue;
          }
          if (link.protocol !== 'https:' || link.username || link.password) continue;
          const org = node.hiringOrganization as { name?: string } | undefined;
          const loc = (Array.isArray(node.jobLocation) ? node.jobLocation[0] : node.jobLocation) as
            | { address?: { addressLocality?: string; addressCountry?: string | { name?: string } } }
            | undefined;
          const countryValue = loc?.address?.addressCountry;
          const country = typeof countryValue === 'string' ? countryValue : countryValue?.name;
          if (typeof (org?.name ?? companyFallback ?? '') !== 'string') continue;
          results.push({
            sourceId,
            externalId:
              typeof node.identifier === 'string'
                ? node.identifier
                : typeof node.identifier?.value === 'string'
                  ? node.identifier.value
                  : undefined,
            companyName: org?.name ?? companyFallback ?? '',
            title: String(node.title ?? ''),
            location: [loc?.address?.addressLocality, country].filter(Boolean).join(', ') || null,
            country: country ?? null,
            remote: node.jobLocationType === 'TELECOMMUTE',
            employmentType: Array.isArray(node.employmentType)
              ? node.employmentType.join(', ')
              : typeof node.employmentType === 'string'
                ? node.employmentType
                : null,
            descriptionText: typeof node.description === 'string' ? node.description : null,
            applyUrl: link.href,
            postedAt: typeof node.datePosted === 'string' ? node.datePosted : null,
            expiresAt: typeof node.validThrough === 'string' ? node.validThrough : null,
          });
        }
      }
    } catch {
      // Ignore malformed JSON-LD blocks.
    }
  }
  return results;
}

export async function runPlaywrightAdapter(req: PlaywrightSourceRequest): Promise<RawJobCandidate[]> {
  if (activeSessions >= PLAYWRIGHT_DEFAULTS.maxConcurrency) {
    throw new Error('Playwright concurrency limit reached (maxConcurrency=1).');
  }

  activeSessions++;
  let context: Awaited<ReturnType<typeof openEmployer>> | undefined;
  try {
    let url = approvedPortal(req.targetUrl);
    const seen = new Set<string>();
    const jobs: RawJobCandidate[] = [];
    const limit = Math.max(1, Math.min(5, req.maxPages ?? 5));
    while (!seen.has(url.href) && seen.size < limit) {
      seen.add(url.href);
      const robots = await isAllowedByRobots(url.href);
      if (!robots.allowed) portalFailure('Employer robots policy denies access or could not be verified');
      context ??= await openEmployer(url.href);
      const page = context.pages()[0] || (await context.newPage());
      const response = await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 25000 });
      if (!response?.ok()) portalFailure('Employer returned HTTP ' + (response?.status() ?? 'unavailable'));
      if (
        /\/(login|signin|sign-in|auth)(\/|$)/i.test(new URL(page.url()).pathname) ||
        (await page.locator('input[type=password]:visible').count())
      )
        portalFailure('Employer session expired. Renew via manual login');
      if (page.url() !== url.href) {
        const actual = approvedPortal(page.url());
        if (actual.origin !== url.origin || !(await isAllowedByRobots(actual.href)).allowed)
          portalFailure('Redirect outside permitted employer pages');
        url = actual;
      }
      await page
        .locator('script[type="application/ld+json"]')
        .first()
        .waitFor({ state: 'attached', timeout: 2500 })
        .catch(() => {});
      const html = await page.content();
      const blocked = isBlockedContent(response.status(), html);
      if (blocked) portalFailure(blocked);
      const rows = extractJsonLdJobs(html, req.sourceId, url.href, req.companyName);
      jobs.push(...rows);
      await req.onPage?.(rows.length);
      const next = await page
        .locator('a[rel~=next],link[rel~=next],a[aria-label="Next" i],a[aria-label="Next page" i]')
        .first()
        .getAttribute('href', { timeout: 1000 })
        .catch(() => null);
      if (!next) break;
      const candidate = approvedPortal(new URL(next, url).href);
      candidate.hash = '';
      if (candidate.origin !== url.origin) portalFailure('Pagination left approved employer origin');
      url = candidate;
    }
    if (!jobs.length) portalFailure('No structured JobPosting entries. Check the page or renew the session.');
    return [...new Map(jobs.map((j) => [JSON.stringify([j.applyUrl, j.title, j.companyName]), j])).values()];
  } finally {
    await context?.close().catch(() => {});
    activeSessions--;
  }
}
