import { discoverExactJobUrl, getConfiguredSearchProviders } from '../exactJobSearch.js';
import { extractExactLinkedInJob } from '../universalResolver.js';
import type { RawJobCandidate } from '../types.js';

export interface LinkedInPublicDiscoveryStats {
  queriesRun: number;
  candidatesSeen: number;
  rejectedNonCanonical: number;
  duplicatesSkipped: number;
  discovered: number;
  upgradedToOfficial: number;
  linkedinOnly: number;
  errors: number;
}

const DEFAULT_QUERIES = [
  'Software Engineer India site:linkedin.com/jobs/view',
  'Intern OR Fresher OR Graduate India site:linkedin.com/jobs/view',
  'Remote India engineer OR developer site:linkedin.com/jobs/view',
  'Data Analyst OR Product Manager OR Marketing India site:linkedin.com/jobs/view',
];

function parseLinkedInResultTitle(rawTitle: string): { title: string; companyName: string; location: string | null } | null {
  // Typical indexed LinkedIn titles:
  // 1. "Company hiring Role Title in Location | LinkedIn"
  // 2. "Role Title at Company - Location | LinkedIn"
  // 3. "Role Title - Company - Location | LinkedIn"
  const cleaned = rawTitle.replace(/\s*\|\s*LinkedIn.*$/i, '').trim();
  if (!cleaned) return null;

  const hiringMatch = cleaned.match(/^(.+?)\s+hiring\s+(.+?)\s+in\s+(.+)$/i);
  if (hiringMatch) {
    return {
      companyName: hiringMatch[1].trim(),
      title: hiringMatch[2].trim(),
      location: hiringMatch[3].trim(),
    };
  }

  const atMatch = cleaned.match(/^(.+?)\s+at\s+(.+?)(?:\s+[—–-]\s+(.+))?$/i);
  if (atMatch) {
    const title = atMatch[1].trim();
    const companyName = atMatch[2].replace(/\s*\((?:trusted by|hiring|we are)[^)]*\)/gi, '').trim();
    const location = atMatch[3]?.trim() || null;
    if (title && companyName) return { title, companyName, location };
  }

  const dashParts = cleaned.split(/\s+[—–-]\s+/);
  if (dashParts.length >= 2) {
    const last = dashParts[dashParts.length - 1].trim();
    const title = dashParts.slice(0, dashParts.length - 1).join(' - ').trim();
    if (dashParts.length >= 3) {
      return {
        title: dashParts[0].trim(),
        companyName: dashParts[1].trim(),
        location: dashParts.slice(2).join(', ').trim(),
      };
    }
    if (title && last) return { title, companyName: last, location: null };
  }

  return null;
}

async function runSearchQuery(provider: 'tavily' | 'exa', query: string): Promise<Array<{ url: string; title: string; snippet?: string }>> {
  if (provider === 'tavily') {
    const key = process.env.TAVILY_API_KEY?.trim();
    if (!key) return [];
    const r = await fetch('https://api.tavily.com/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        api_key: key,
        query,
        search_depth: 'basic',
        max_results: 10,
        include_domains: ['linkedin.com'],
        include_answer: false,
        include_raw_content: false,
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (r.status === 429) throw new Error('Tavily HTTP 429 rate limited');
    if (!r.ok) throw new Error(`Tavily HTTP ${r.status}`);
    const data = (await r.json()) as { results?: Array<{ url?: string; title?: string; content?: string }> };
    return (data.results ?? []).filter((x) => x.url && x.title).map((x) => ({ url: x.url!, title: x.title!, snippet: x.content }));
  }

  const key = process.env.EXA_API_KEY?.trim();
  if (!key) return [];
  const r = await fetch('https://api.exa.ai/search', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'x-api-key': key,
    },
    body: JSON.stringify({
      query,
      type: 'lite',
      numResults: 10,
      includeDomains: ['linkedin.com'],
      contents: { highlights: { numSentences: 2 } },
    }),
    signal: AbortSignal.timeout(8000),
  });
  if (r.status === 429) throw new Error('Exa HTTP 429 rate limited');
  if (!r.ok) throw new Error(`Exa HTTP ${r.status}`);
  const data = (await r.json()) as { results?: Array<{ url?: string; title?: string; highlights?: string[]; text?: string }> };
  return (data.results ?? [])
    .filter((x) => x.url && x.title)
    .map((x) => ({
      url: x.url!,
      title: x.title!,
      snippet: Array.isArray(x.highlights) && x.highlights.length ? x.highlights.join(' ') : x.text,
    }));
}

/**
 * Compliant public-index LinkedIn job discovery using existing Tavily/Exa search APIs.
 * Never uses LinkedIn login cookies, restricted APIs, private profiles, or direct scraping.
 * Always prefers an independently verified official employer/ATS apply URL when available.
 */
export async function fetchLinkedInPublicJobs(options?: {
  queries?: string[];
  maxJobs?: number;
  resolveOfficialUrls?: boolean;
}): Promise<{ jobs: RawJobCandidate[]; stats: LinkedInPublicDiscoveryStats }> {
  const providers = getConfiguredSearchProviders().filter((p): p is 'tavily' | 'exa' => p === 'tavily' || p === 'exa');
  const stats: LinkedInPublicDiscoveryStats = {
    queriesRun: 0,
    candidatesSeen: 0,
    rejectedNonCanonical: 0,
    duplicatesSkipped: 0,
    discovered: 0,
    upgradedToOfficial: 0,
    linkedinOnly: 0,
    errors: 0,
  };
  if (!providers.length) return { jobs: [], stats };

  const queries = options?.queries?.length ? options.queries : DEFAULT_QUERIES;
  const maxJobs = Math.max(1, Math.min(100, options?.maxJobs ?? 30));
  const resolveOfficial = options?.resolveOfficialUrls ?? true;

  const seenIds = new Set<string>();
  const jobs: RawJobCandidate[] = [];

  for (const query of queries) {
    if (jobs.length >= maxJobs) break;
    stats.queriesRun += 1;

    let rows: Array<{ url: string; title: string; snippet?: string }> = [];
    for (const provider of providers) {
      try {
        rows = await runSearchQuery(provider, query);
        if (rows.length > 0) break;
      } catch {
        stats.errors += 1;
      }
    }

    for (const row of rows) {
      if (jobs.length >= maxJobs) break;
      stats.candidatesSeen += 1;

      const li = extractExactLinkedInJob(row.url);
      if (!li) {
        stats.rejectedNonCanonical += 1;
        continue;
      }
      if (seenIds.has(li.jobId)) {
        stats.duplicatesSkipped += 1;
        continue;
      }
      const parsed = parseLinkedInResultTitle(row.title);
      if (!parsed) {
        stats.rejectedNonCanonical += 1;
        continue;
      }
      seenIds.add(li.jobId);

      let officialUrl: string | null = null;
      if (resolveOfficial) {
        const res = await discoverExactJobUrl({
          companyName: parsed.companyName,
          title: parsed.title,
          location: parsed.location,
          sourceId: 'linkedin_public_search',
        }).catch(() => null);
        if (res?.status === 'matched' && res.url && !extractExactLinkedInJob(res.url)) {
          officialUrl = res.url;
          stats.upgradedToOfficial += 1;
        } else {
          stats.linkedinOnly += 1;
        }
      } else {
        stats.linkedinOnly += 1;
      }

      const loc = parsed.location || 'India';
      const isIndia = /india|bengaluru|bangalore|hyderabad|pune|mumbai|delhi|noida|gurugram|chennai|kolkata/i.test(loc);
      const isRemote = /\bremote\b/i.test(`${parsed.title} ${loc} ${row.snippet || ''}`);

      jobs.push({
        sourceId: 'linkedin_public_search',
        externalId: `li-${li.jobId}`,
        title: parsed.title,
        companyName: parsed.companyName,
        location: loc,
        country: isIndia ? 'IN' : null,
        remote: isRemote,
        applyUrl: officialUrl ?? li.canonicalUrl,
        jobDetailsUrl: li.canonicalUrl,
        descriptionText: row.snippet || `${parsed.title} at ${parsed.companyName} (${loc})`,
      });
      stats.discovered += 1;
    }
  }

  return { jobs, stats };
}
