import { createHash } from 'node:crypto';
import { getFirestoreDoc, isFirestoreConfigured, setFirestoreDoc } from '../../../lib/firestore.js';
import { sharedDiscoveryQueue } from '../discoveryQueue.js';
import { discoverExactJobUrl, getConfiguredSearchProviders } from '../exactJobSearch.js';
import type { RawJobCandidate } from '../types.js';

export const INDEPENDENT_LEAD_SOURCE_IDS = [
  'talentd',
  'freshershunt',
  'freshersvoice',
  'weekday',
] as const;

export type IndependentLeadSourceId = (typeof INDEPENDENT_LEAD_SOURCE_IDS)[number];

const SOURCE_QUERIES: Record<IndependentLeadSourceId, string[]> = {
  talentd: [
    'site:talentd.in fresher OR intern OR software engineer hiring India 2026',
    'site:talentd.in developer OR analyst OR off campus drive India 2026',
  ],
  freshershunt: [
    'site:freshershunt.in off campus drive OR fresher hiring India 2026',
    'site:freshershunt.in internship OR software engineer recruitment India 2026',
  ],
  freshersvoice: [
    'site:freshersvoice.com off campus OR fresher recruitment India 2026',
    'site:freshersvoice.com software engineer OR intern hiring India 2026',
  ],
  weekday: [
    'site:jobs.weekday.works software engineer OR developer India',
    'site:jobs.weekday.works backend OR frontend OR fullstack OR AI India',
  ],
};

const INTERNAL_ONLY_URL_RE = /\/(?:[a-z0-9_-]*internal[a-z0-9_-]*)\/job\/|\/internal[-_]careers?\//i;

export function isInternalOnlyApplyUrl(rawUrl: string): boolean {
  return INTERNAL_ONLY_URL_RE.test(rawUrl);
}

export function parseIndependentLeadTitle(title: string): { companyName: string; jobTitle: string } | null {
  const clean = String(title || '')
    .replace(/\s*\|\s*(Talentd|Freshershunt|FreshersVoice|Weekday).*$/i, '')
    .trim();
  if (!clean) return null;

  let company = '';
  let role = '';
  const m1 = clean.match(
    /^([A-Za-z0-9&.\s-]{2,40}?)\s+(?:is\s+)?(?:hiring|recruitment|off[\s-]?campus(?:\s+drive)?(?:\s+20\d{2})?)\s*[:|-]?\s*(.+?)(?:\s+in\s+.+|\s*\|.*|$)/i,
  );
  if (m1) {
    company = m1[1].trim();
    role = m1[2];
  } else {
    const m2 = clean.match(/^(.+?)\s+at\s+([A-Za-z0-9&.\s-]{2,40}?)(?:\s+[—–-]\s+.*|\s*\(|$)/i);
    if (m2) {
      role = m2[1];
      company = m2[2].trim();
    }
  }
  if (!company || !role) return null;
  const cleanedRole = role
    .replace(/^(?:for|to|of)\s+/i, '')
    .replace(/\b(202[4-7]|for freshers?|drive|apply online|apply now|notification)\b/gi, '')
    .replace(/[:|-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleanedRole.length < 3 || company.length < 2) return null;
  return { companyName: company, jobTitle: cleanedRole };
}

async function queryAuthorizedIndex(
  provider: 'tavily' | 'exa',
  query: string,
  maxResults = 8,
): Promise<Array<{ url: string; title: string; snippet?: string }>> {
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
        max_results: maxResults,
        include_answer: false,
        include_raw_content: false,
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) throw new Error(`Tavily HTTP ${r.status}`);
    const data = (await r.json()) as { results?: Array<{ url?: string; title?: string; content?: string }> };
    return (data.results ?? []).filter((x) => x.url && x.title).map((x) => ({ url: x.url!, title: x.title!, snippet: x.content }));
  }
  const key = process.env.EXA_API_KEY?.trim();
  if (!key) return [];
  const r = await fetch('https://api.exa.ai/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'x-api-key': key },
    body: JSON.stringify({ query, type: 'lite', numResults: maxResults, contents: { highlights: { numSentences: 2 } } }),
    signal: AbortSignal.timeout(10000),
  });
  if (!r.ok) throw new Error(`Exa HTTP ${r.status}`);
  const data = (await r.json()) as { results?: Array<{ url?: string; title?: string; highlights?: string[]; text?: string }> };
  return (data.results ?? []).filter((x) => x.url && x.title).map((x) => ({
    url: x.url!,
    title: x.title!,
    snippet: Array.isArray(x.highlights) && x.highlights.length ? x.highlights.join(' ') : x.text,
  }));
}

export async function fetchIndependentLeadSource(sourceId: IndependentLeadSourceId): Promise<RawJobCandidate[]> {
  const providers = getConfiguredSearchProviders().filter((p): p is 'tavily' | 'exa' => p === 'tavily' || p === 'exa');
  if (!providers.length) return [];

  const cpDoc = isFirestoreConfigured()
    ? await getFirestoreDoc<{ cursor?: number }>('sync_checkpoints', `lead_${sourceId}`).catch(() => null)
    : null;
  const queries = SOURCE_QUERIES[sourceId];
  const cursor = typeof cpDoc?.data?.cursor === 'number' && cpDoc.data.cursor >= 0 ? cpDoc.data.cursor % queries.length : 0;
  const query = queries[cursor];

  let hits: Array<{ url: string; title: string; snippet?: string }> = [];
  for (const p of providers) {
    const host = p === 'tavily' ? 'api.tavily.com' : 'api.exa.ai';
    if (sharedDiscoveryQueue.isDomainCoolingDown(host)) continue;
    try {
      hits = await queryAuthorizedIndex(p, query, 10);
      if (hits.length > 0) break;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/HTTP\s+(402|429|432)\b/i.test(msg)) {
        sharedDiscoveryQueue.setDomainCooldown(host, /432|402/.test(msg) ? 6 * 60 * 60 * 1000 : 5 * 60 * 1000);
      }
    }
  }

  const jobs: RawJobCandidate[] = [];
  const seenUrls = new Set<string>();
  for (const row of hits) {
    const lead = parseIndependentLeadTitle(row.title);
    if (!lead) continue;
    const resolved = await discoverExactJobUrl({
      companyName: lead.companyName,
      title: lead.jobTitle,
      location: 'India',
      sourceId,
    }).catch(() => null);

    if (!resolved || resolved.status !== 'matched' || !resolved.url || isInternalOnlyApplyUrl(resolved.url)) {
      if (isFirestoreConfigured()) {
        const key = `${sourceId}:${createHash('sha256').update(`${lead.companyName}|${lead.jobTitle}`.toLowerCase()).digest('hex').slice(0, 20)}`;
        await sharedDiscoveryQueue.enqueueDurable(key, 'application_url', {
          sourceId,
          companyName: lead.companyName,
          payload: {
            companyName: lead.companyName,
            title: lead.jobTitle,
            location: 'India',
            country: 'IN',
            descriptionText: row.snippet || `${lead.jobTitle} at ${lead.companyName} (India)`,
          },
        }).catch(() => {});
      }
      continue;
    }

    if (seenUrls.has(resolved.url)) continue;
    seenUrls.add(resolved.url);
    const extId = resolved.linkedinJobId
      ? `li-${resolved.linkedinJobId}`
      : `${sourceId}-${createHash('sha256').update(resolved.url).digest('hex').slice(0, 20)}`;

    jobs.push({
      sourceId,
      externalId: extId,
      companyName: lead.companyName,
      title: lead.jobTitle,
      location: 'India',
      country: 'IN',
      remote: /\bremote\b/i.test(`${lead.jobTitle} ${row.snippet ?? ''}`),
      descriptionText: row.snippet || `${lead.jobTitle} at ${lead.companyName} in India`,
      applyUrl: resolved.url,
      jobDetailsUrl: resolved.url,
    });
  }

  if (isFirestoreConfigured()) {
    await setFirestoreDoc('sync_checkpoints', `lead_${sourceId}`, {
      sourceId,
      cursor: (cursor + 1) % queries.length,
      indexHits: hits.length,
      verifiedJobs: jobs.length,
      lastRunAt: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }).catch(() => {});
  }

  return jobs;
}
