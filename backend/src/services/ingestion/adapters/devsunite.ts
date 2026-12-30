import { getFirestoreDoc, setFirestoreDoc } from '../../../lib/firestore.js';
import { getSupabaseAdminClient } from '../../../lib/supabase.js';
import { shouldWriteToSupabaseTransition } from '../../catalog/firestoreIngestion.js';
import type { RawJobCandidate } from '../types.js';

const BASE_URL = 'https://devsunite.com';
const SITEMAP_URLS = ['/sitemap-jobs-1.xml', '/sitemap-jobs-2.xml'];
const HUB_FEEDS = [
  '/jobs.md',
  '/jobs-in-bangalore.md',
  '/jobs-in-mumbai-pune.md',
  '/jobs-in-hyderabad.md',
  '/jobs-in-delhi-ncr.md',
  '/jobs-in-chennai.md',
  '/jobs-in-usa.md',
  '/jobs-in-uk.md',
  '/jobs-in-canada.md',
  '/jobs-in-germany.md',
  '/jobs-in-australia.md',
];
const MAX_JOBS = (() => {
  const raw = Number.parseInt(process.env.DEVSUNITE_MAX_JOBS ?? '', 10);
  if (Number.isFinite(raw) && raw >= 0) return raw;
  return 0; // 0 = no artificial cap; process all unseen sitemap entries
})();
const CONCURRENCY = (() => {
  const raw = Number.parseInt(process.env.DEVSUNITE_CONCURRENCY ?? '', 10);
  if (Number.isFinite(raw) && raw >= 1) return Math.min(20, raw);
  return process.platform === 'linux' && process.env.RENDER_GIT_COMMIT ? 8 : 12;
})();
const BATCH_DELAY_MS = 40;
const HEADERS = {
  'User-Agent': 'MatchVerse-Bot/0.1 (+https://matchverse-ai-android.onrender.com)',
  Accept: 'text/markdown, text/html, */*',
};

const INDIA_OR_REMOTE_RE =
  /-(india|bengaluru|bangalore|hyderabad|pune|mumbai|delhi|ncr|noida|gurgaon|gurugram|chennai|kolkata|ahmedabad|jaipur|kochi|indore|chandigarh|coimbatore|remote)-/i;
const EARLY_CAREER_RE =
  /(intern|fresher|graduate|trainee|entry|junior|associate|sde-1|sde-i|0-1|0-2|new-grad)/i;
const CLOSED_TEXT_RE =
  /\b(no longer accepting applications|position has been filled|job (?:has )?expired|closed for applications|listing (?:has been )?removed)\b/i;

export interface SitemapJobEntry {
  path: string;
  lastmod: string;
}

export function extractDevsUniteSitemapEntries(xml: string): SitemapJobEntry[] {
  const entries: SitemapJobEntry[] = [];
  const seen = new Set<string>();
  for (const m of xml.matchAll(/<url>\s*<loc>([^<]+)<\/loc>(?:\s*<lastmod>([^<]+)<\/lastmod>)?/gi)) {
    const loc = m[1]?.trim();
    if (!loc) continue;
    const pathMatch = /^https:\/\/(?:www\.)?devsunite\.com(\/jobs\/[a-z0-9-]+)\/?$/i.exec(loc);
    if (!pathMatch) continue;
    const path = pathMatch[1].toLowerCase();
    if (seen.has(path)) continue;
    seen.add(path);
    entries.push({ path, lastmod: m[2]?.trim() || '' });
  }
  return entries;
}

function entryScore(entry: SitemapJobEntry): number {
  let score = 0;
  if (INDIA_OR_REMOTE_RE.test(entry.path)) score += 20;
  if (EARLY_CAREER_RE.test(entry.path)) score += 10;
  return score;
}

export function prioritizeDevsUniteEntries(
  entries: SitemapJobEntry[],
  existingSlugs: Set<string>,
  limit: number,
): string[] {
  const unseen = entries.filter((e) => {
    const slug = e.path.split('/').pop() || '';
    return slug && !existingSlugs.has(slug);
  });
  unseen.sort((a, b) => {
    const scoreDiff = entryScore(b) - entryScore(a);
    if (scoreDiff !== 0) return scoreDiff;
    const ta = a.lastmod ? Date.parse(a.lastmod) || 0 : 0;
    const tb = b.lastmod ? Date.parse(b.lastmod) || 0 : 0;
    return tb - ta;
  });
  const effectiveLimit = limit > 0 ? limit : unseen.length;
  const selected = unseen.slice(0, effectiveLimit).map((e) => e.path);
  if (limit <= 0 || selected.length >= effectiveLimit) return selected;

  // Fallback to already-seen entries (newest first) only if sitemap has fewer unseen jobs than explicit limit
  const seenPaths = entries
    .filter((e) => existingSlugs.has(e.path.split('/').pop() || ''))
    .sort((a, b) => (Date.parse(b.lastmod || '') || 0) - (Date.parse(a.lastmod || '') || 0))
    .slice(0, effectiveLimit - selected.length)
    .map((e) => e.path);
  return Array.from(new Set([...selected, ...seenPaths]));
}

export function parseDevsUniteMarkdown(md: string, canonicalUrl: string): RawJobCandidate | null {
  if (!md || CLOSED_TEXT_RE.test(md.slice(0, 2500))) return null;
  const heading = /^#\s+(.+?)\s+at\s+(.+)$/m.exec(md);
  const meta = (label: string) =>
    new RegExp(`^-\\s+\\*\\*${label}\\*\\*:\\s*(.+)$`, 'mi').exec(md)?.[1]?.trim() ?? '';

  const companyName = meta('Company') || heading?.[2]?.trim() || '';
  const title = meta('Role') || heading?.[1]?.trim() || '';
  if (!companyName || !title) return null;

  const blockquote = /^>\s*(.+)$/m.exec(md)?.[1] ?? '';
  const locationRaw = meta('Location') || undefined;
  const remote = /\bremote\b/i.test(`${locationRaw ?? ''} ${title} ${blockquote}`);
  const location = locationRaw
    ? remote && !/\bremote\b/i.test(locationRaw)
      ? `${locationRaw} (Remote)`
      : locationRaw
    : remote
      ? 'Remote'
      : undefined;

  const employmentType = meta('Employment type') || undefined;
  const experienceLevel = meta('Experience') || undefined;
  const salaryRaw = meta('Salary');
  const salaryText =
    salaryRaw && !/^(competitive|not disclosed|n\/a|tbd|unspecified|-)$/i.test(salaryRaw)
      ? salaryRaw
      : undefined;
  const postedRaw = meta('Posted');
  const postedAt =
    postedRaw && !Number.isNaN(Date.parse(postedRaw)) ? new Date(postedRaw).toISOString() : undefined;

  const skillsBlock = /##\s+Required skills\s+([\s\S]*?)(?:\n##\s|$)/i.exec(md)?.[1] ?? '';
  const skills = skillsBlock
    .split(/\r?\n/)
    .map((l) => l.replace(/^-\s+/, '').trim())
    .filter(Boolean)
    .slice(0, 20);

  const descBlock = /##\s+Job description\s+([\s\S]*)$/i.exec(md)?.[1]?.trim() ?? md;
  const slug = canonicalUrl.split('/').pop()?.toLowerCase() || canonicalUrl;
  const normalizedCanonical = canonicalUrl.replace(/\.md$/i, '').replace(/\/+$/, '');

  return {
    sourceId: 'devsunite',
    externalId: slug,
    title,
    companyName,
    location,
    remote,
    employmentType,
    experienceLevel,
    salaryText,
    skills,
    descriptionText: descBlock.slice(0, 12000),
    applyUrl: normalizedCanonical,
    postedAt,
  };
}

async function fetchExistingDevsUniteSlugs(): Promise<Set<string>> {
  const slugs = new Set<string>();
  // In Firebase-only ingestion mode, skip Supabase preload (Firestore dedups on write by fingerprint/hash).
  if (!shouldWriteToSupabaseTransition()) return slugs;
  const admin = getSupabaseAdminClient();
  if (!admin) return slugs;
  let offset = 0;
  const pageSize = 500;
  const deadline = Date.now() + 4_000;
  while (Date.now() < deadline) {
    const { data, error } = await Promise.race([
      admin
        .from('jobs')
        .select('apply_url, sources')
        .eq('source_id', 'devsunite')
        .range(offset, offset + pageSize - 1),
      new Promise<{ data: null; error: Error }>((resolve) =>
        setTimeout(() => resolve({ data: null, error: new Error('preload_timeout') }), 3_500),
      ),
    ]);
    if (error || !data?.length) break;
    for (const row of data) {
      if (typeof row.apply_url === 'string') {
        const slug = row.apply_url.split('/').pop()?.split('?')[0]?.toLowerCase();
        if (slug) slugs.add(slug);
      }
      if (Array.isArray(row.sources)) {
        for (const s of row.sources as Array<{ externalId?: string }>) {
          if (s.externalId) slugs.add(s.externalId.toLowerCase());
        }
      }
    }
    if (data.length < pageSize) break;
    offset += pageSize;
  }
  return slugs;
}

const SITEMAP_CACHE_TTL_MS = 30 * 60 * 1000;
let sitemapCache: { entries: SitemapJobEntry[]; expiresAt: number } | null = null;

async function fetchTextWithRetry(url: string, timeoutMs: number): Promise<string | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, {
        headers: HEADERS,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.ok) return await res.text();
      if (res.status < 500 && res.status !== 429) return null;
    } catch {
      // retry once on timeout / transient network error
    }
    if (attempt === 0) await new Promise((r) => setTimeout(r, 300));
  }
  return null;
}

async function discoverPathsFromSitemaps(): Promise<SitemapJobEntry[]> {
  if (sitemapCache && sitemapCache.expiresAt > Date.now() && sitemapCache.entries.length > 0) {
    return sitemapCache.entries;
  }
  const results = await Promise.all(
    SITEMAP_URLS.map(async (sm) => {
      const xml = await fetchTextWithRetry(`${BASE_URL}${sm}`, 8_000);
      return xml ? extractDevsUniteSitemapEntries(xml) : ([] as SitemapJobEntry[]);
    }),
  );
  const all: SitemapJobEntry[] = [];
  const seen = new Set<string>();
  for (const list of results) {
    for (const entry of list) {
      if (seen.has(entry.path)) continue;
      seen.add(entry.path);
      all.push(entry);
    }
  }
  if (all.length > 0) {
    sitemapCache = { entries: all, expiresAt: Date.now() + SITEMAP_CACHE_TTL_MS };
  }
  return all;
}

async function discoverPathsFromHubs(): Promise<SitemapJobEntry[]> {
  const results = await Promise.all(
    HUB_FEEDS.map(async (hub) => {
      try {
        const res = await fetch(`${BASE_URL}${hub}`, {
          headers: HEADERS,
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) return [] as string[];
        const body = await res.text();
        return Array.from(body.matchAll(/https:\/\/devsunite\.com(\/jobs\/[a-z0-9-]+)(?:\.md)?/gi), (m) =>
          m[1].toLowerCase(),
        );
      } catch {
        return [] as string[];
      }
    }),
  );
  const entries: SitemapJobEntry[] = [];
  const seen = new Set<string>();
  for (const list of results) {
    for (const path of list) {
      if (seen.has(path)) continue;
      seen.add(path);
      entries.push({ path, lastmod: '' });
    }
  }
  return entries;
}

export async function fetchDevsUnite(): Promise<RawJobCandidate[]> {
  const [sitemapEntries, existingSlugs, cpDoc] = await Promise.all([
    discoverPathsFromSitemaps(),
    fetchExistingDevsUniteSlugs(),
    getFirestoreDoc<{ cursor?: number }>('sync_checkpoints', 'devsunite').catch(() => null),
  ]);
  const entries = sitemapEntries.length > 0 ? sitemapEntries : await discoverPathsFromHubs();
  const ordered = prioritizeDevsUniteEntries(entries, existingSlugs, 0);
  const batchLimit = MAX_JOBS > 0 ? MAX_JOBS : (process.platform === 'linux' && process.env.RENDER_GIT_COMMIT ? 40 : 60);
  const startCursor = typeof cpDoc?.data?.cursor === 'number' && cpDoc.data.cursor >= 0 && cpDoc.data.cursor < ordered.length
    ? cpDoc.data.cursor
    : 0;
  const paths = ordered.slice(startCursor, startCursor + batchLimit);
  const nextCursor = startCursor + paths.length >= ordered.length ? 0 : startCursor + paths.length;

  const jobs: RawJobCandidate[] = [];
  const seenIds = new Set<string>();
  for (let i = 0; i < paths.length; i += CONCURRENCY) {
    const batch = paths.slice(i, i + CONCURRENCY);
    const results = await Promise.all(
      batch.map(async (path) => {
        const canonical = `${BASE_URL}${path}`;
        try {
          const res = await fetch(`${canonical}.md`, {
            headers: HEADERS,
            signal: AbortSignal.timeout(7_000),
          });
          if (!res.ok) return null;
          const md = await res.text();
          return parseDevsUniteMarkdown(md, canonical);
        } catch {
          return null;
        }
      }),
    );
    for (const item of results) {
      if (!item || !item.externalId || seenIds.has(item.externalId)) continue;
      seenIds.add(item.externalId);
      jobs.push(item);
    }
    if (i + CONCURRENCY < paths.length) await new Promise((r) => setTimeout(r, BATCH_DELAY_MS));
  }

  await setFirestoreDoc('sync_checkpoints', 'devsunite', {
    cursor: nextCursor,
    totalEntries: ordered.length,
    batchFetched: jobs.length,
    batchSize: batchLimit,
    failedInBatch: Math.max(0, paths.length - jobs.length),
    lastRunAt: new Date().toISOString(),
    status: nextCursor === 0 ? 'completed_cycle' : 'in_progress',
    updated_at: new Date().toISOString(),
  }).catch(() => {});

  return jobs;
}
