import { getFirestoreDoc, setFirestoreDoc } from '../../../lib/firestore.js';
import { discoverExactJobUrl, getConfiguredSearchProviders } from '../exactJobSearch.js';
import { discoverGoogleJobs, isProviderAvailable as isGoogleJobsProviderAvailable } from '../googleJobsSearchProviders.js';
import { extractExactLinkedInJob } from '../universalResolver.js';
import { INDIA_STATES_AND_UTS } from './panIndiaDiscovery.js';
import { buildWeightedRotation, INDIAN_TECH_ROLE_TRACKS } from '../discoveryPriority.js';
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
  regionsScanned: string[];
  profilesScanned: string[];
}

interface LinkedInSearchProfile {
  id: string;
  label: string;
  terms: string;
  weight: number; // Higher weight = appears more often in Tech/Intern/Fresher-first rotation
}

const TECH_PROFILES: LinkedInSearchProfile[] = INDIAN_TECH_ROLE_TRACKS.map((t) => ({
  id: t.id,
  label: t.label,
  terms: t.terms,
  weight: 1,
}));

const NON_TECH_PROFILES: LinkedInSearchProfile[] = [
  { id: 'non_tech', label: 'Non-Tech / Business', terms: 'Marketing HR Finance Sales Operations', weight: 1 },
  { id: 'core_eng', label: 'Core Engineering & Ops', terms: 'Mechanical Civil Electrical Engineer', weight: 1 },
];

const INTL_REMOTE_PROFILES: LinkedInSearchProfile[] = [
  { id: 'intl_remote_swe', label: 'International Remote Software (India Eligible)', terms: 'Remote Worldwide APAC Software Engineer Full Stack', weight: 1 },
  { id: 'intl_remote_ai', label: 'International Remote AI/Cloud (India Eligible)', terms: 'Remote Global Anywhere AI ML Cloud DevOps', weight: 1 },
];

const SEARCH_PROFILES: LinkedInSearchProfile[] = [
  ...TECH_PROFILES,
  ...NON_TECH_PROFILES,
  ...INTL_REMOTE_PROFILES,
];

// Exact 20-slot 80 / 10 / 10 rotation ring: 16 Indian Tech : 2 Indian Non-Tech : 2 Intl Remote eligible for Indians.
const ROTATION_RING: LinkedInSearchProfile[] = buildWeightedRotation(
  TECH_PROFILES,
  NON_TECH_PROFILES,
  INTL_REMOTE_PROFILES,
);

const CHECKPOINT_ID = 'linkedin_public_search';

interface LinkedInCheckpointState {
  regionCursor: number;
  hubCursor: number;
  profileCursor: number;
  totalRuns: number;
  totalDiscovered: number;
  totalUpgradedToOfficial: number;
  lastRunAt: string | null;
  lastRegion: string | null;
  lastProfile: string | null;
  lastError: string | null;
  loaded: boolean;
}

const state: LinkedInCheckpointState = {
  regionCursor: 0,
  hubCursor: 0,
  profileCursor: 0,
  totalRuns: 0,
  totalDiscovered: 0,
  totalUpgradedToOfficial: 0,
  lastRunAt: null,
  lastRegion: null,
  lastProfile: null,
  lastError: null,
  loaded: false,
};

async function loadCheckpointOnce(): Promise<void> {
  if (state.loaded) return;
  state.loaded = true;
  try {
    const doc = await getFirestoreDoc<Partial<LinkedInCheckpointState>>('sync_checkpoints', CHECKPOINT_ID);
    if (doc?.data) {
      if (typeof doc.data.regionCursor === 'number') state.regionCursor = doc.data.regionCursor;
      if (typeof doc.data.hubCursor === 'number') state.hubCursor = doc.data.hubCursor;
      if (typeof doc.data.profileCursor === 'number') state.profileCursor = doc.data.profileCursor;
      if (typeof doc.data.totalRuns === 'number') state.totalRuns = doc.data.totalRuns;
      if (typeof doc.data.totalDiscovered === 'number') state.totalDiscovered = doc.data.totalDiscovered;
      if (typeof doc.data.totalUpgradedToOfficial === 'number') state.totalUpgradedToOfficial = doc.data.totalUpgradedToOfficial;
      if (typeof doc.data.lastRunAt === 'string') state.lastRunAt = doc.data.lastRunAt;
      if (typeof doc.data.lastRegion === 'string') state.lastRegion = doc.data.lastRegion;
      if (typeof doc.data.lastProfile === 'string') state.lastProfile = doc.data.lastProfile;
    }
  } catch {
    // non-fatal; starts from cursor 0
  }
}

async function saveCheckpoint(): Promise<void> {
  await setFirestoreDoc('sync_checkpoints', CHECKPOINT_ID, {
    regionCursor: state.regionCursor,
    hubCursor: state.hubCursor,
    profileCursor: state.profileCursor,
    totalRuns: state.totalRuns,
    totalDiscovered: state.totalDiscovered,
    totalUpgradedToOfficial: state.totalUpgradedToOfficial,
    lastRunAt: state.lastRunAt,
    lastRegion: state.lastRegion,
    lastProfile: state.lastProfile,
    lastError: state.lastError,
    updated_at: new Date().toISOString(),
  }).catch(() => {});
}

export function getLinkedInPublicDiscoveryStatus() {
  return {
    ...state,
    totalRegions: INDIA_STATES_AND_UTS.length,
    profiles: SEARCH_PROFILES.map((p) => ({ id: p.id, label: p.label, weight: p.weight })),
    providersConfigured: getConfiguredSearchProviders().filter((p) => p === 'tavily' || p === 'exa'),
  };
}

const BAD_LI_COMPANY_RE =
  /(\b(?:division|maharashtra|karnataka|telangana|tamil nadu|gujarat|kerala|india|delhi|pune|bengaluru|hyderabad|chennai|mumbai|noida|gurugram|trabaho|linkedin|sde\s*\d|golang|python developer|software engineer|full\s*stack)\b|\|)/i;

function isValidLinkedInCompany(name: string): boolean {
  const clean = name.trim();
  if (clean.length < 2 || clean.length > 90) return false;
  if (BAD_LI_COMPANY_RE.test(clean)) return false;
  return /[a-zA-Z]/.test(clean);
}

function parseLinkedInResultTitle(rawTitle: string): { title: string; companyName: string; location: string | null } | null {
  // Reject non-English localized LinkedIn index titles (e.g. "Mga Trabaho sa LinkedIn", "di ... Pvt Ltd")
  if (/\b(?:mga trabaho sa|lowongan kerja|emplois?|stellenangebote)\b/i.test(rawTitle)) return null;
  // Typical indexed LinkedIn titles:
  // 1. "Company hiring Role Title in Location | LinkedIn"
  // 2. "Role Title at Company - Location | LinkedIn"
  // 3. "Role Title - Company - Location | LinkedIn"
  const cleaned = rawTitle.replace(/\s*\|\s*LinkedIn.*$/i, '').trim();
  if (!cleaned) return null;

  const hiringMatch = cleaned.match(/^(.+?)\s+hiring\s+(.+?)\s+in\s+(.+)$/i);
  if (hiringMatch) {
    const companyName = hiringMatch[1].trim();
    if (!isValidLinkedInCompany(companyName)) return null;
    return {
      companyName,
      title: hiringMatch[2].trim(),
      location: hiringMatch[3].trim(),
    };
  }

  const atMatch = cleaned.match(/^(.+?)\s+at\s+(.+?)(?:\s+[—–-]\s+(.+))?$/i);
  if (atMatch) {
    const title = atMatch[1].trim();
    const companyName = atMatch[2].replace(/\s*\((?:trusted by|hiring|we are)[^)]*\)/gi, '').trim();
    const location = atMatch[3]?.trim() || null;
    if (title && isValidLinkedInCompany(companyName)) return { title, companyName, location };
  }

  const dashParts = cleaned.split(/\s+[—–-]\s+/);
  if (dashParts.length >= 2) {
    const last = dashParts[dashParts.length - 1].trim();
    const title = dashParts.slice(0, dashParts.length - 1).join(' - ').trim();
    if (dashParts.length >= 3) {
      const companyName = dashParts[1].trim();
      if (!isValidLinkedInCompany(companyName)) return null;
      return {
        title: dashParts[0].trim(),
        companyName,
        location: dashParts.slice(2).join(', ').trim(),
      };
    }
    if (title && isValidLinkedInCompany(last)) return { title, companyName: last, location: null };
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

function buildRotatingQueries(queriesPerRun: number): Array<{ query: string; regionLabel: string; profileId: string }> {
  const plan: Array<{ query: string; regionLabel: string; profileId: string }> = [];
  for (let i = 0; i < queriesPerRun; i += 1) {
    const region = INDIA_STATES_AND_UTS[state.regionCursor % INDIA_STATES_AND_UTS.length];
    const hub = region.hubs[state.hubCursor % region.hubs.length] || region.name;
    const profile = ROTATION_RING[state.profileCursor % ROTATION_RING.length];
    state.regionCursor = (state.regionCursor + 1) % INDIA_STATES_AND_UTS.length;
    if (state.regionCursor === 0) state.hubCursor += 1;
    state.profileCursor = (state.profileCursor + 1) % ROTATION_RING.length;

    plan.push({
      query: `${profile.terms} ${hub} India site:linkedin.com/jobs/view`,
      regionLabel: `${hub}, ${region.name}`,
      profileId: profile.id,
    });
  }
  return plan;
}

/**
 * Comprehensive PAN India public-index LinkedIn job discovery source using Tavily/Exa.
 * Rotates persistently across all 28 Indian states, 8 UTs, hubs, startups, experience levels,
 * and categories (Tech, internships, and freshers weighted higher without excluding Non-Tech).
 * Never uses LinkedIn login cookies, restricted APIs, private profiles, or direct scraping.
 * Always upgrades to an independently verified official employer/ATS apply URL when available.
 */
export async function fetchLinkedInPublicJobs(options?: {
  queries?: string[];
  queriesPerRun?: number;
  maxJobs?: number;
  resolveOfficialUrls?: boolean;
}): Promise<{ jobs: RawJobCandidate[]; stats: LinkedInPublicDiscoveryStats }> {
  await loadCheckpointOnce();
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
    regionsScanned: [],
    profilesScanned: [],
  };
  if (!providers.length) return { jobs: [], stats };

  const queriesPerRun = Math.max(1, Math.min(8, options?.queriesPerRun ?? 4));
  const plan = options?.queries?.length
    ? options.queries.map((q) => ({ query: q, regionLabel: 'India', profileId: 'custom' }))
    : buildRotatingQueries(queriesPerRun);
  const maxJobs = Math.max(1, Math.min(100, options?.maxJobs ?? 30));
  const resolveOfficial = options?.resolveOfficialUrls ?? true;

  const seenIds = new Set<string>();
  const jobs: RawJobCandidate[] = [];

  for (const item of plan) {
    if (jobs.length >= maxJobs) break;
    stats.queriesRun += 1;
    if (!stats.regionsScanned.includes(item.regionLabel)) stats.regionsScanned.push(item.regionLabel);
    if (!stats.profilesScanned.includes(item.profileId)) stats.profilesScanned.push(item.profileId);

    const beforeCount = jobs.length;
    for (const provider of providers) {
      let rows: Array<{ url: string; title: string; snippet?: string }> = [];
      try {
        rows = await runSearchQuery(provider, item.query);
      } catch (err) {
        stats.errors += 1;
        state.lastError = err instanceof Error ? err.message : String(err);
        continue;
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
            location: parsed.location || item.regionLabel,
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

        const loc = parsed.location || item.regionLabel;
        const isRemote = /\bremote\b/i.test(`${parsed.title} ${loc} ${row.snippet || ''}`);

        jobs.push({
          sourceId: 'linkedin_public_search',
          externalId: `li-${li.jobId}`,
          title: parsed.title,
          companyName: parsed.companyName,
          location: loc,
          country: 'IN',
          remote: isRemote,
          applyUrl: officialUrl ?? li.canonicalUrl,
          jobDetailsUrl: li.canonicalUrl,
          descriptionText: row.snippet || `${parsed.title} at ${parsed.companyName} (${loc})`,
        });
        stats.discovered += 1;
      }

      // Fall back to Exa Lite if Tavily yielded 0 canonical LinkedIn jobs for this query
      if (jobs.length > beforeCount) break;
    }

    // Credit-safe SearchAPI.io -> SerpApi Google Jobs fallback when Tavily/Exa yield 0
    if (
      jobs.length < maxJobs &&
      stats.discovered === 0 &&
      (isGoogleJobsProviderAvailable('searchapi') || isGoogleJobsProviderAvailable('serpapi'))
    ) {
      try {
        const gj = await discoverGoogleJobs({
          query: item.query.replace(/site:linkedin\.com\/jobs\/view/i, '').trim(),
          location: item.regionLabel,
          maxResults: Math.min(10, maxJobs - jobs.length),
        });
        for (const row of gj.items) {
          if (jobs.length >= maxJobs) break;
          const li = extractExactLinkedInJob(row.applyUrl);
          const extId = li ? `li-${li.jobId}` : `gj-${row.provider}-${Buffer.from(row.applyUrl).toString('base64url').slice(0, 18)}`;
          if (seenIds.has(extId)) {
            stats.duplicatesSkipped += 1;
            continue;
          }
          seenIds.add(extId);
          if (li) stats.linkedinOnly += 1;
          else stats.upgradedToOfficial += 1;
          jobs.push({
            sourceId: 'linkedin_public_search',
            externalId: extId,
            title: row.title,
            companyName: row.companyName,
            location: row.location || item.regionLabel,
            country: 'IN',
            remote: /\bremote\b/i.test(`${row.title} ${row.location ?? ''} ${row.description ?? ''}`),
            applyUrl: row.applyUrl,
            jobDetailsUrl: row.applyUrl,
            descriptionText: row.description || `${row.title} at ${row.companyName}`,
            companyLogoUrl: row.logoUrl ?? undefined,
          });
          stats.discovered += 1;
        }
      } catch (err) {
        stats.errors += 1;
        state.lastError = err instanceof Error ? err.message : String(err);
      }
    }
  }

  state.totalRuns += 1;
  state.totalDiscovered += stats.discovered;
  state.totalUpgradedToOfficial += stats.upgradedToOfficial;
  state.lastRunAt = new Date().toISOString();
  state.lastRegion = stats.regionsScanned.join(', ');
  state.lastProfile = stats.profilesScanned.join(', ');
  await saveCheckpoint();

  return { jobs, stats };
}
