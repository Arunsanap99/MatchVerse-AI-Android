import { isAggregatorListingHost, sanitizeHttpUrl } from './directApply.js';
import { computeTitleSimilarity } from './leadResolver.js';
import { extractExactLinkedInJob, isSafePublicFetchUrl, resolveUniversalDestination } from './universalResolver.js';

const JOB_PATH_RE = /\/(job|jobs|career|careers|position|positions|opening|openings|role|roles|requisition|vacancy|apply)\//i;
let cachedCcIndex: { id: string; expiresAt: number } | null = null;
const domainUrlsCache = new Map<string, { urls: string[]; expiresAt: number }>();
const DOMAIN_CACHE_TTL_MS = 30 * 60_000;

export function extractJobUrlsFromSitemapXml(xml: string, domain: string): string[] {
  if (!xml) return [];
  const matches = xml.match(/<loc>\s*(https?:\/\/[^<\s]+)\s*<\/loc>/gi) ?? [];
  const out: string[] = [];
  const seen = new Set<string>();
  const dom = domain.toLowerCase();
  for (const raw of matches) {
    const url = raw.replace(/^<loc>\s*/i, '').replace(/\s*<\/loc>$/i, '').trim();
    const clean = sanitizeHttpUrl(url);
    if (!clean || seen.has(clean)) continue;
    try {
      const u = new URL(clean);
      const host = u.hostname.toLowerCase();
      if (isAggregatorListingHost(host)) continue;
      if (host !== dom && !host.endsWith('.' + dom)) continue;
      if (!JOB_PATH_RE.test(u.pathname)) continue;
      seen.add(clean);
      out.push(clean);
    } catch {
      continue;
    }
  }
  return out;
}

export function matchVacancyUrlByTitle(
  title: string,
  candidateUrls: string[],
  minSimilarity = 0.5,
): { url: string; similarity: number } | null {
  let best: { url: string; similarity: number } | null = null;
  for (const url of candidateUrls) {
    const clean = sanitizeHttpUrl(url);
    if (!clean) continue;
    const li = extractExactLinkedInJob(clean);
    if (li) {
      if (!best) best = { url: li.canonicalUrl, similarity: minSimilarity };
      continue;
    }
    try {
      const u = new URL(clean);
      if (isAggregatorListingHost(u.hostname)) continue;
      const dest = resolveUniversalDestination({ officialEmployerUrl: clean, atsUrl: clean });
      if (dest.destinationType !== 'official_direct_apply' && dest.destinationType !== 'official_ats_apply') continue;
      const slugText = decodeURIComponent(u.pathname).replace(/[-_/]+/g, ' ');
      const sim = computeTitleSimilarity(title, slugText);
      if (sim >= minSimilarity && (!best || sim > best.similarity) && dest.selectedUrl) {
        best = { url: dest.selectedUrl, similarity: sim };
      }
    } catch {
      continue;
    }
  }
  return best;
}

async function getLatestCommonCrawlIndex(): Promise<string | null> {
  if (cachedCcIndex && cachedCcIndex.expiresAt > Date.now()) return cachedCcIndex.id;
  try {
    const r = await fetch('https://index.commoncrawl.org/collinfo.json', {
      signal: AbortSignal.timeout(4_000),
      headers: { 'User-Agent': 'MatchVerse-Discovery/1.0' },
    });
    if (!r.ok) return null;
    const data = (await r.json()) as Array<{ id?: string }>;
    const id = data?.[0]?.id;
    if (!id) return null;
    cachedCcIndex = { id, expiresAt: Date.now() + 6 * 60 * 60_000 };
    return id;
  } catch {
    return null;
  }
}

export async function discoverUrlsViaSitemapAndCommonCrawl(
  domain: string,
  title: string,
): Promise<{ url: string; source: 'sitemap' | 'common_crawl'; similarity: number } | null> {
  const dom = domain.trim().toLowerCase().replace(/^www\./, '');
  if (!dom || !dom.includes('.')) return null;

  const cached = domainUrlsCache.get(dom);
  if (cached && cached.expiresAt > Date.now()) {
    const m = matchVacancyUrlByTitle(title, cached.urls, 0.5);
    return m ? { url: m.url, source: 'sitemap', similarity: m.similarity } : null;
  }

  const discovered: string[] = [];

  // 1. Official employer sitemap.xml
  const sitemapUrl = `https://${dom}/sitemap.xml`;
  if (isSafePublicFetchUrl(sitemapUrl)) {
    try {
      const r = await fetch(sitemapUrl, {
        redirect: 'follow',
        signal: AbortSignal.timeout(4_000),
        headers: { 'User-Agent': 'MatchVerse-Discovery/1.0' },
      });
      if (r.ok) {
        const xml = (await r.text()).slice(0, 400_000);
        discovered.push(...extractJobUrlsFromSitemapXml(xml, dom));
      }
    } catch {
      // non-fatal
    }
  }

  const sitemapMatch = matchVacancyUrlByTitle(title, discovered, 0.5);
  if (sitemapMatch) {
    domainUrlsCache.set(dom, { urls: discovered, expiresAt: Date.now() + DOMAIN_CACHE_TTL_MS });
    return { url: sitemapMatch.url, source: 'sitemap', similarity: sitemapMatch.similarity };
  }

  // 2. Free public Common Crawl CDX index (zero API key, zero billing)
  const ccUrls: string[] = [];
  const ccIndex = await getLatestCommonCrawlIndex();
  if (ccIndex) {
    const cdxUrl = `https://index.commoncrawl.org/${ccIndex}-index?url=*.${encodeURIComponent(dom)}/*job*&output=json&limit=25`;
    try {
      const r = await fetch(cdxUrl, {
        signal: AbortSignal.timeout(4_500),
        headers: { 'User-Agent': 'MatchVerse-Discovery/1.0' },
      });
      if (r.ok) {
        const text = await r.text();
        for (const line of text.split('\n').slice(0, 25)) {
          if (!line.trim()) continue;
          try {
            const row = JSON.parse(line) as { url?: string };
            if (row.url) ccUrls.push(row.url);
          } catch {
            continue;
          }
        }
      }
    } catch {
      // non-fatal
    }
  }

  const allUrls = Array.from(new Set([...discovered, ...ccUrls]));
  domainUrlsCache.set(dom, { urls: allUrls, expiresAt: Date.now() + DOMAIN_CACHE_TTL_MS });
  const ccMatch = matchVacancyUrlByTitle(title, ccUrls, 0.5);
  return ccMatch ? { url: ccMatch.url, source: 'common_crawl', similarity: ccMatch.similarity } : null;
}
