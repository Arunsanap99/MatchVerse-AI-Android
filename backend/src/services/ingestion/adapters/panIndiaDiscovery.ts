import { setFirestoreDoc } from '../../../lib/firestore.js';
import { isAggregatorListingHost, sanitizeHttpUrl } from '../directApply.js';
import { getConfiguredSearchProviders } from '../exactJobSearch.js';
import { extractExactLinkedInJob, resolveUniversalDestination } from '../universalResolver.js';
import type { RawJobCandidate } from '../types.js';

export interface IndiaRegion {
  code: string;
  name: string;
  kind: 'state' | 'ut';
  hubs: string[];
}

/** Complete coverage: all 28 Indian States + 8 Union Territories (36 regions). */
export const INDIA_STATES_AND_UTS: IndiaRegion[] = [
  // 28 States
  { code: 'AP', name: 'Andhra Pradesh', kind: 'state', hubs: ['Visakhapatnam', 'Vijayawada', 'Tirupati', 'Guntur'] },
  { code: 'AR', name: 'Arunachal Pradesh', kind: 'state', hubs: ['Itanagar', 'Naharlagun'] },
  { code: 'AS', name: 'Assam', kind: 'state', hubs: ['Guwahati', 'Silchar', 'Dibrugarh', 'Jorhat'] },
  { code: 'BR', name: 'Bihar', kind: 'state', hubs: ['Patna', 'Gaya', 'Bhagalpur', 'Muzaffarpur'] },
  { code: 'CG', name: 'Chhattisgarh', kind: 'state', hubs: ['Raipur', 'Bhilai', 'Bilaspur'] },
  { code: 'GA', name: 'Goa', kind: 'state', hubs: ['Panaji', 'Margao', 'Vasco da Gama'] },
  { code: 'GJ', name: 'Gujarat', kind: 'state', hubs: ['Ahmedabad', 'Surat', 'Vadodara', 'Rajkot', 'Gandhinagar'] },
  { code: 'HR', name: 'Haryana', kind: 'state', hubs: ['Gurugram', 'Faridabad', 'Panipat', 'Karnal', 'Hisar'] },
  { code: 'HP', name: 'Himachal Pradesh', kind: 'state', hubs: ['Shimla', 'Dharamshala', 'Solan', 'Baddi'] },
  { code: 'JH', name: 'Jharkhand', kind: 'state', hubs: ['Ranchi', 'Jamshedpur', 'Dhanbad', 'Bokaro'] },
  { code: 'KA', name: 'Karnataka', kind: 'state', hubs: ['Bengaluru', 'Mysuru', 'Mangaluru', 'Hubballi', 'Belagavi'] },
  { code: 'KL', name: 'Kerala', kind: 'state', hubs: ['Kochi', 'Thiruvananthapuram', 'Kozhikode', 'Thrissur'] },
  { code: 'MP', name: 'Madhya Pradesh', kind: 'state', hubs: ['Indore', 'Bhopal', 'Gwalior', 'Jabalpur'] },
  { code: 'MH', name: 'Maharashtra', kind: 'state', hubs: ['Mumbai', 'Pune', 'Nagpur', 'Nashik', 'Aurangabad', 'Thane'] },
  { code: 'MN', name: 'Manipur', kind: 'state', hubs: ['Imphal'] },
  { code: 'ML', name: 'Meghalaya', kind: 'state', hubs: ['Shillong'] },
  { code: 'MZ', name: 'Mizoram', kind: 'state', hubs: ['Aizawl'] },
  { code: 'NL', name: 'Nagaland', kind: 'state', hubs: ['Kohima', 'Dimapur'] },
  { code: 'OD', name: 'Odisha', kind: 'state', hubs: ['Bhubaneswar', 'Cuttack', 'Rourkela'] },
  { code: 'PB', name: 'Punjab', kind: 'state', hubs: ['Mohali', 'Ludhiana', 'Amritsar', 'Jalandhar'] },
  { code: 'RJ', name: 'Rajasthan', kind: 'state', hubs: ['Jaipur', 'Udaipur', 'Jodhpur', 'Kota'] },
  { code: 'SK', name: 'Sikkim', kind: 'state', hubs: ['Gangtok'] },
  { code: 'TN', name: 'Tamil Nadu', kind: 'state', hubs: ['Chennai', 'Coimbatore', 'Madurai', 'Tiruchirappalli', 'Salem'] },
  { code: 'TS', name: 'Telangana', kind: 'state', hubs: ['Hyderabad', 'Warangal', 'Nizamabad'] },
  { code: 'TR', name: 'Tripura', kind: 'state', hubs: ['Agartala'] },
  { code: 'UP', name: 'Uttar Pradesh', kind: 'state', hubs: ['Noida', 'Lucknow', 'Kanpur', 'Varanasi', 'Agra', 'Prayagraj'] },
  { code: 'UK', name: 'Uttarakhand', kind: 'state', hubs: ['Dehradun', 'Haridwar', 'Roorkee', 'Haldwani'] },
  { code: 'WB', name: 'West Bengal', kind: 'state', hubs: ['Kolkata', 'Siliguri', 'Durgapur', 'Asansol'] },
  // 8 Union Territories
  { code: 'AN', name: 'Andaman and Nicobar Islands', kind: 'ut', hubs: ['Port Blair'] },
  { code: 'CH', name: 'Chandigarh', kind: 'ut', hubs: ['Chandigarh'] },
  { code: 'DN', name: 'Dadra and Nagar Haveli and Daman and Diu', kind: 'ut', hubs: ['Silvassa', 'Daman'] },
  { code: 'DL', name: 'Delhi', kind: 'ut', hubs: ['New Delhi', 'Delhi NCR'] },
  { code: 'JK', name: 'Jammu and Kashmir', kind: 'ut', hubs: ['Srinagar', 'Jammu'] },
  { code: 'LA', name: 'Ladakh', kind: 'ut', hubs: ['Leh'] },
  { code: 'LD', name: 'Lakshadweep', kind: 'ut', hubs: ['Kavaratti'] },
  { code: 'PY', name: 'Puducherry', kind: 'ut', hubs: ['Puducherry'] },
];

export const PAN_INDIA_CATEGORIES = [
  { id: 'software_it', label: 'Software / IT / AI / Cybersecurity', terms: 'Software Engineer Developer Data' },
  { id: 'non_tech', label: 'Non-Tech / HR / Marketing / Finance / Sales', terms: 'Marketing HR Finance Sales Operations' },
  { id: 'core_eng', label: 'Mechanical / Civil / Electrical / Manufacturing', terms: 'Mechanical Civil Electrical Engineer' },
  { id: 'services', label: 'Healthcare / Banking / Education / Retail / Logistics', terms: 'Operations Retail Banking Logistics' },
  { id: 'fresher_intern', label: 'Freshers / Internships / Graduate / Off-Campus', terms: 'Intern Fresher Graduate Trainee' },
  { id: 'startup', label: 'Startups & Emerging Companies', terms: 'Product Engineer Designer Startup' },
] as const;

const ATS_INCLUDE_DOMAINS = [
  'boards.greenhouse.io',
  'job-boards.greenhouse.io',
  'jobs.lever.co',
  'jobs.ashbyhq.com',
  'apply.workable.com',
  'jobs.smartrecruiters.com',
  'bamboohr.com',
  'recruitee.com',
  'ats.rippling.com',
  'breezy.hr',
  'pinpointhq.com',
  'linkedin.com',
];

const SPAM_EXCLUDE_DOMAINS = ['youtube.com', 'medium.com', 'substack.com', 'reddit.com', 'quora.com', 'facebook.com', 'instagram.com'];

interface PanIndiaState {
  regionCursor: number;
  categoryCursor: number;
  totalRuns: number;
  totalDiscovered: number;
  totalAtsBoardsRegistered: number;
  lastRunAt: string | null;
  lastRegion: string | null;
  lastCategory: string | null;
  lastError: string | null;
}

const state: PanIndiaState = {
  regionCursor: 0,
  categoryCursor: 0,
  totalRuns: 0,
  totalDiscovered: 0,
  totalAtsBoardsRegistered: 0,
  lastRunAt: null,
  lastRegion: null,
  lastCategory: null,
  lastError: null,
};

export function getPanIndiaDiscoveryStatus() {
  return {
    ...state,
    statesCount: INDIA_STATES_AND_UTS.filter((r) => r.kind === 'state').length,
    unionTerritoriesCount: INDIA_STATES_AND_UTS.filter((r) => r.kind === 'ut').length,
    totalRegions: INDIA_STATES_AND_UTS.length,
    categoriesCount: PAN_INDIA_CATEGORIES.length,
    providersConfigured: getConfiguredSearchProviders().filter((p) => p === 'tavily' || p === 'exa'),
  };
}

export function detectAtsBoardFromUrl(url: string): { type: string; slug: string; name: string } | null {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    const parts = u.pathname.split('/').filter(Boolean);
    if ((host === 'job-boards.greenhouse.io' || host === 'boards.greenhouse.io') && parts[0]) {
      return { type: 'greenhouse', slug: parts[0], name: parts[0].replace(/[-_]+/g, ' ') };
    }
    if (host === 'jobs.lever.co' && parts[0]) {
      return { type: 'lever', slug: parts[0], name: parts[0].replace(/[-_]+/g, ' ') };
    }
    if (host === 'jobs.ashbyhq.com' && parts[0]) {
      return { type: 'ashby', slug: parts[0], name: parts[0].replace(/[-_]+/g, ' ') };
    }
    if (host === 'jobs.smartrecruiters.com' && parts[0]) {
      return { type: 'smartrecruiters', slug: parts[0], name: parts[0].replace(/[-_]+/g, ' ') };
    }
    if (host === 'ats.rippling.com' && parts[0]) {
      return { type: 'rippling', slug: parts[0], name: parts[0].replace(/[-_]+/g, ' ') };
    }
    const subMatch = host.match(/^([a-z0-9-]+)\.(recruitee\.com|breezy\.hr|pinpointhq\.com)$/i);
    if (subMatch) {
      const slug = subMatch[1];
      const type = subMatch[2].startsWith('recruitee') ? 'recruitee' : subMatch[2].startsWith('breezy') ? 'breezy' : 'pinpoint';
      return { type, slug, name: slug.replace(/[-_]+/g, ' ') };
    }
  } catch {
    return null;
  }
  return null;
}

function cleanCompanyFromTitle(raw: string, fallbackHost: string): string {
  const cleaned = raw.replace(/\s*\|\s*(LinkedIn|Greenhouse|Lever|Ashby|Workable|SmartRecruiters).*$/i, '').trim();
  const atMatch = cleaned.match(/\bat\s+(.+?)(?:\s+[—–-]\s+|$)/i);
  if (atMatch?.[1]) return atMatch[1].replace(/\s*\([^)]*\)\s*$/g, '').trim();
  const dash = cleaned.split(/\s+[—–-]\s+/);
  if (dash.length >= 2 && dash[1].trim().length >= 2 && dash[1].trim().length <= 60) {
    return dash[1].trim();
  }
  const slug = fallbackHost.replace(/^www\./, '').split('.')[0] || 'Employer';
  return slug.charAt(0).toUpperCase() + slug.slice(1);
}

function cleanJobTitle(raw: string): string {
  return raw
    .replace(/\s*\|\s*(LinkedIn|Greenhouse|Lever|Ashby|Workable|SmartRecruiters).*$/i, '')
    .replace(/\s+at\s+.+$/i, '')
    .trim()
    .slice(0, 140);
}

async function runProviderQuery(provider: 'tavily' | 'exa', query: string, maxResults = 8): Promise<Array<{ url: string; title: string; snippet?: string }>> {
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
        include_domains: ATS_INCLUDE_DOMAINS,
        exclude_domains: SPAM_EXCLUDE_DOMAINS,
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
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'x-api-key': key },
    body: JSON.stringify({
      query,
      type: 'lite',
      numResults: maxResults,
      includeDomains: ATS_INCLUDE_DOMAINS,
      excludeDomains: SPAM_EXCLUDE_DOMAINS,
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

export interface PanIndiaDiscoveryOptions {
  state?: string;
  city?: string;
  category?: string;
  keyword?: string;
  mode?: 'jobs' | 'startups' | 'companies';
  regionsPerRun?: number;
  registerAtsBoards?: boolean;
}

export interface PanIndiaDiscoveryResult {
  jobs: RawJobCandidate[];
  regionsScanned: string[];
  categoriesScanned: string[];
  atsBoardsDiscovered: Array<{ type: string; slug: string; name: string }>;
  rejected: number;
  errors: number;
}

export async function fetchPanIndiaJobs(options?: PanIndiaDiscoveryOptions): Promise<PanIndiaDiscoveryResult> {
  const providers = getConfiguredSearchProviders().filter((p): p is 'tavily' | 'exa' => p === 'tavily' || p === 'exa');
  const out: PanIndiaDiscoveryResult = {
    jobs: [],
    regionsScanned: [],
    categoriesScanned: [],
    atsBoardsDiscovered: [],
    rejected: 0,
    errors: 0,
  };
  if (!providers.length) return out;

  const targetedRegion = options?.state
    ? INDIA_STATES_AND_UTS.find((r) => r.name.toLowerCase() === options.state!.toLowerCase() || r.code.toLowerCase() === options.state!.toLowerCase())
    : undefined;
  const regionsPerRun = targetedRegion || options?.city ? 1 : Math.max(1, Math.min(4, options?.regionsPerRun ?? 2));
  const selectedRegions: IndiaRegion[] = [];
  if (targetedRegion) {
    selectedRegions.push(targetedRegion);
  } else {
    for (let i = 0; i < regionsPerRun; i += 1) {
      const idx = (state.regionCursor + i) % INDIA_STATES_AND_UTS.length;
      selectedRegions.push(INDIA_STATES_AND_UTS[idx]);
    }
    state.regionCursor = (state.regionCursor + regionsPerRun) % INDIA_STATES_AND_UTS.length;
  }

  const targetedCat = options?.category
    ? PAN_INDIA_CATEGORIES.find((c) => c.id === options.category || c.label.toLowerCase().includes(options.category!.toLowerCase()))
    : undefined;
  const category = targetedCat ?? (options?.mode === 'startups'
    ? PAN_INDIA_CATEGORIES.find((c) => c.id === 'startup')!
    : PAN_INDIA_CATEGORIES[state.categoryCursor % PAN_INDIA_CATEGORIES.length]);
  if (!targetedCat && options?.mode !== 'startups') {
    state.categoryCursor = (state.categoryCursor + 1) % PAN_INDIA_CATEGORIES.length;
  }

  const seenUrls = new Set<string>();
  const seenBoards = new Set<string>();
  const registerBoards = options?.registerAtsBoards ?? true;

  for (const region of selectedRegions) {
    const locTerm = options?.city?.trim() || region.hubs[0] || region.name;
    const q = options?.keyword?.trim()
      ? `${options.keyword.trim()} ${locTerm} India job`
      : `${category.terms} ${locTerm} India job`;
    out.regionsScanned.push(options?.city?.trim() ? `${options.city.trim()}, ${region.name}` : region.name);
    if (!out.categoriesScanned.includes(category.id)) out.categoriesScanned.push(category.id);

    const registerBoardsFor = async (finalUrl: string, code: string) => {
      const board = detectAtsBoardFromUrl(finalUrl);
      if (board && !seenBoards.has(`${board.type}:${board.slug}`)) {
        seenBoards.add(`${board.type}:${board.slug}`);
        out.atsBoardsDiscovered.push(board);
        if (registerBoards) {
          await setFirestoreDoc('ats_boards', `${board.type}__${board.slug.toLowerCase()}`, {
            id: `${board.type}__${board.slug.toLowerCase()}`,
            type: board.type,
            slug: board.slug,
            name: board.name,
            enabled: true,
            evidence: finalUrl,
            discovered_via: 'pan_india_discovery',
            region_code: code,
            updated_at: new Date().toISOString(),
          }).catch(() => {});
          state.totalAtsBoardsRegistered += 1;
        }
      }
      return board;
    };

    const regionStartCount = out.jobs.length;
    for (const provider of providers) {
      let rows: Array<{ url: string; title: string; snippet?: string }> = [];
      try {
        rows = await runProviderQuery(provider, q, 10);
      } catch (err) {
        out.errors += 1;
        state.lastError = err instanceof Error ? err.message : String(err);
        continue;
      }

      for (const row of rows) {
        const clean = sanitizeHttpUrl(row.url);
        if (!clean || seenUrls.has(clean)) {
          out.rejected += 1;
          continue;
        }
        let host = '';
        try {
          host = new URL(clean).hostname.toLowerCase();
        } catch {
          out.rejected += 1;
          continue;
        }
        if (isAggregatorListingHost(host) || /\.(png|jpe?g|webp|gif|svg|ico)(\?|#|$)/i.test(clean)) {
          out.rejected += 1;
          continue;
        }

        const li = extractExactLinkedInJob(clean);
        const dest = li ? null : resolveUniversalDestination({ atsUrl: clean, sourceId: 'pan_india_discovery' });
        const isOfficial = Boolean(dest?.selectedUrl && (dest.destinationType === 'official_direct_apply' || dest.destinationType === 'official_ats_apply'));
        if (!li && !isOfficial) {
          out.rejected += 1;
          continue;
        }

        seenUrls.add(clean);
        const finalUrl = li ? li.canonicalUrl : dest!.selectedUrl!;
        const board = !li ? await registerBoardsFor(finalUrl, region.code) : null;

        const title = cleanJobTitle(row.title);
        const companyName = board?.name
          ? board.name.replace(/\b\w/g, (c) => c.toUpperCase())
          : cleanCompanyFromTitle(row.title, host);
        if (!title || !companyName) {
          out.rejected += 1;
          continue;
        }

        const isRemote = /\bremote\b/i.test(`${row.title} ${row.snippet || ''}`);
        out.jobs.push({
          sourceId: 'pan_india_discovery',
          externalId: li ? `li-${li.jobId}` : `pan-${Buffer.from(finalUrl).toString('base64url').slice(0, 32)}`,
          title,
          companyName,
          location: options?.city?.trim() ? `${options.city.trim()}, ${region.name}, India` : `${region.name}, India`,
          country: 'IN',
          remote: isRemote,
          applyUrl: finalUrl,
          jobDetailsUrl: finalUrl,
          descriptionText: row.snippet || `${title} at ${companyName} in ${region.name}, India`,
        });
      }

      // Move to next provider (e.g., Exa Lite) if this provider yielded 0 accepted verified jobs
      if (out.jobs.length > regionStartCount) break;
    }
  }

  state.totalRuns += 1;
  state.totalDiscovered += out.jobs.length;
  state.lastRunAt = new Date().toISOString();
  state.lastRegion = out.regionsScanned.join(', ');
  state.lastCategory = out.categoriesScanned.join(', ');
  return out;
}
