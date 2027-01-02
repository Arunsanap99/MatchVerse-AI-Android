import { createHash } from 'node:crypto';
import { getFirestoreDoc, setFirestoreDoc } from '../../../lib/firestore.js';
import { isAggregatorListingHost, sanitizeHttpUrl } from '../directApply.js';
import { getConfiguredSearchProviders } from '../exactJobSearch.js';
import { discoverGoogleJobs, isProviderAvailable as isGoogleJobsProviderAvailable } from '../googleJobsSearchProviders.js';
import { extractExactLinkedInJob, resolveUniversalDestination } from '../universalResolver.js';
import {
  buildWeightedRotation,
  DISCOVERY_PRIORITY_WEIGHTS,
  INDIAN_TECH_ROLE_TRACKS,
} from '../discoveryPriority.js';
import type { RawJobCandidate } from '../types.js';

export interface IndiaRegion {
  code: string;
  name: string;
  kind: 'state' | 'ut';
  hubs: string[];
}

/** Complete coverage: all 28 Indian States + 8 Union Territories (36 regions), expanding across metros, districts, towns, industrial areas, and IT parks. */
export const INDIA_STATES_AND_UTS: IndiaRegion[] = [
  { code: 'MH', name: 'Maharashtra', kind: 'state', hubs: ['Pune', 'Mumbai', 'Nashik', 'Thane', 'Nagpur', 'Aurangabad', 'Jalgaon', 'Navi Mumbai', 'Kolhapur', 'Solapur', 'Amravati', 'Nanded', 'Sangli', 'Satara', 'Ahmednagar', 'Latur', 'Hinjawadi', 'MIDC Chakan'] },
  { code: 'KA', name: 'Karnataka', kind: 'state', hubs: ['Bengaluru', 'Mysuru', 'Mangaluru', 'Hubballi', 'Belagavi', 'Kalaburagi', 'Davanagere', 'Ballari', 'Shivamogga', 'Tumakuru', 'Udupi', 'Manipal', 'Electronic City', 'Whitefield'] },
  { code: 'TS', name: 'Telangana', kind: 'state', hubs: ['Hyderabad', 'Warangal', 'Nizamabad', 'Karimnagar', 'Khammam', 'Secunderabad', 'HITEC City', 'Gachibowli', 'Mahbubnagar'] },
  { code: 'TN', name: 'Tamil Nadu', kind: 'state', hubs: ['Chennai', 'Coimbatore', 'Madurai', 'Tiruchirappalli', 'Salem', 'Tirunelveli', 'Erode', 'Vellore', 'Hosur', 'Thoothukudi', 'Thanjavur', 'Kanchipuram', 'OMR IT Corridor'] },
  { code: 'DL', name: 'Delhi', kind: 'ut', hubs: ['New Delhi', 'Delhi NCR', 'South Delhi', 'Dwarka', 'Okhla Industrial Area', 'Connaught Place', 'Saket'] },
  { code: 'GJ', name: 'Gujarat', kind: 'state', hubs: ['Ahmedabad', 'Surat', 'Vadodara', 'Rajkot', 'Gandhinagar', 'GIFT City', 'Bhavnagar', 'Jamnagar', 'Junagadh', 'Anand', 'Bharuch', 'Vapi', 'Mehsana'] },
  { code: 'RJ', name: 'Rajasthan', kind: 'state', hubs: ['Jaipur', 'Udaipur', 'Jodhpur', 'Kota', 'Ajmer', 'Bikaner', 'Alwar', 'Bhilwara', 'Bhiwadi', 'Sikar'] },
  { code: 'UP', name: 'Uttar Pradesh', kind: 'state', hubs: ['Noida', 'Greater Noida', 'Lucknow', 'Kanpur', 'Varanasi', 'Agra', 'Prayagraj', 'Ghaziabad', 'Meerut', 'Bareilly', 'Aligarh', 'Gorakhpur', 'Moradabad', 'Jhansi'] },
  { code: 'HR', name: 'Haryana', kind: 'state', hubs: ['Gurugram', 'Faridabad', 'Panipat', 'Karnal', 'Hisar', 'Rohtak', 'Ambala', 'Sonipat', 'Manesar', 'Cyber City'] },
  { code: 'WB', name: 'West Bengal', kind: 'state', hubs: ['Kolkata', 'Salt Lake Sector V', 'New Town', 'Siliguri', 'Durgapur', 'Asansol', 'Howrah', 'Kharagpur', 'Haldia'] },
  { code: 'KL', name: 'Kerala', kind: 'state', hubs: ['Kochi', 'Infopark Kochi', 'Thiruvananthapuram', 'Technopark', 'Kozhikode', 'Thrissur', 'Kollam', 'Kannur', 'Kottayam', 'Palakkad'] },
  { code: 'MP', name: 'Madhya Pradesh', kind: 'state', hubs: ['Indore', 'Bhopal', 'Gwalior', 'Jabalpur', 'Ujjain', 'Sagar', 'Dewas', 'Satna', 'Rewa', 'Pithampur'] },
  { code: 'AP', name: 'Andhra Pradesh', kind: 'state', hubs: ['Visakhapatnam', 'Vijayawada', 'Amaravati', 'Tirupati', 'Guntur', 'Nellore', 'Kurnool', 'Kakinada', 'Rajahmundry', 'Anantapur', 'Sri City'] },
  { code: 'PB', name: 'Punjab', kind: 'state', hubs: ['Mohali', 'Ludhiana', 'Amritsar', 'Jalandhar', 'Patiala', 'Bathinda', 'Zirakpur', 'Pathankot'] },
  { code: 'OD', name: 'Odisha', kind: 'state', hubs: ['Bhubaneswar', 'Cuttack', 'Rourkela', 'Sambalpur', 'Berhampur', 'Balasore', 'Puri', 'Infocity'] },
  { code: 'BR', name: 'Bihar', kind: 'state', hubs: ['Patna', 'Gaya', 'Bhagalpur', 'Muzaffarpur', 'Darbhanga', 'Purnia', 'Begusarai', 'Bihar Sharif'] },
  { code: 'CG', name: 'Chhattisgarh', kind: 'state', hubs: ['Raipur', 'Nava Raipur', 'Bhilai', 'Bilaspur', 'Korba', 'Durg', 'Raigarh'] },
  { code: 'JH', name: 'Jharkhand', kind: 'state', hubs: ['Ranchi', 'Jamshedpur', 'Dhanbad', 'Bokaro', 'Deoghar', 'Hazaribagh'] },
  { code: 'AS', name: 'Assam', kind: 'state', hubs: ['Guwahati', 'Silchar', 'Dibrugarh', 'Jorhat', 'Tezpur', 'Nagaon'] },
  { code: 'UK', name: 'Uttarakhand', kind: 'state', hubs: ['Dehradun', 'Haridwar', 'Roorkee', 'Haldwani', 'Rudrapur', 'Rishikesh', 'Kashipur'] },
  { code: 'GA', name: 'Goa', kind: 'state', hubs: ['Panaji', 'Margao', 'Vasco da Gama', 'Mapusa', 'Verna Industrial Estate'] },
  { code: 'HP', name: 'Himachal Pradesh', kind: 'state', hubs: ['Shimla', 'Dharamshala', 'Solan', 'Baddi', 'Kangra', 'Mandi', 'Kullu'] },
  { code: 'AR', name: 'Arunachal Pradesh', kind: 'state', hubs: ['Itanagar', 'Naharlagun', 'Pasighat', 'Tawang'] },
  { code: 'MN', name: 'Manipur', kind: 'state', hubs: ['Imphal', 'Thoubal', 'Bishnupur'] },
  { code: 'ML', name: 'Meghalaya', kind: 'state', hubs: ['Shillong', 'Tura', 'Jowai'] },
  { code: 'MZ', name: 'Mizoram', kind: 'state', hubs: ['Aizawl', 'Lunglei'] },
  { code: 'NL', name: 'Nagaland', kind: 'state', hubs: ['Kohima', 'Dimapur', 'Mokokchung'] },
  { code: 'SK', name: 'Sikkim', kind: 'state', hubs: ['Gangtok', 'Namchi', 'Gyalshing'] },
  { code: 'TR', name: 'Tripura', kind: 'state', hubs: ['Agartala', 'Udaipur', 'Dharmanagar'] },
  { code: 'CH', name: 'Chandigarh', kind: 'ut', hubs: ['Chandigarh', 'IT Park Chandigarh'] },
  { code: 'JK', name: 'Jammu and Kashmir', kind: 'ut', hubs: ['Srinagar', 'Jammu', 'Anantnag', 'Baramulla'] },
  { code: 'PY', name: 'Puducherry', kind: 'ut', hubs: ['Puducherry', 'Karaikal'] },
  { code: 'AN', name: 'Andaman and Nicobar Islands', kind: 'ut', hubs: ['Port Blair'] },
  { code: 'DN', name: 'Dadra and Nagar Haveli and Daman and Diu', kind: 'ut', hubs: ['Silvassa', 'Daman', 'Diu'] },
  { code: 'LA', name: 'Ladakh', kind: 'ut', hubs: ['Leh', 'Kargil'] },
  { code: 'LD', name: 'Lakshadweep', kind: 'ut', hubs: ['Kavaratti'] },
];

/**
 * 80 / 10 / 10 discovery categories:
 * - 80% Indian technology jobs (all 14 tech tracks + freshers & internships, startups/MNCs/product/service/emerging)
 * - 10% Indian non-tech jobs
 * - 10% International remote jobs eligible for Indians
 */
export interface PanIndiaCategory {
  id: string;
  label: string;
  terms: string;
  segment: 'indian_tech' | 'indian_non_tech' | 'intl_remote_eligible';
}

export const PAN_INDIA_TECH_CATEGORIES: readonly PanIndiaCategory[] = INDIAN_TECH_ROLE_TRACKS.map((t) => ({
  id: t.id,
  label: t.label,
  // Concise high-recall query terms (avoid over-constraining Tavily/Exa with company-style noise)
  terms: t.terms.split(/\s+/).slice(0, 4).join(' '),
  segment: 'indian_tech' as const,
}));

export const PAN_INDIA_NON_TECH_CATEGORIES: readonly PanIndiaCategory[] = [
  { id: 'non_tech_biz', label: 'Non-Tech / HR / Marketing / Finance / Sales', terms: 'Marketing HR Finance Sales Business Development Operations', segment: 'indian_non_tech' },
  { id: 'non_tech_core', label: 'Core Engineering & Services', terms: 'Mechanical Civil Electrical Healthcare Banking Logistics', segment: 'indian_non_tech' },
];

export const PAN_INDIA_INTL_REMOTE_CATEGORIES: readonly PanIndiaCategory[] = [
  { id: 'intl_remote_tech', label: 'International Remote Eligible for Indians', terms: 'Remote Worldwide APAC Software Engineer Developer Full Stack', segment: 'intl_remote_eligible' },
  { id: 'intl_remote_ai_cloud', label: 'International Remote AI/Cloud/DevOps', terms: 'Remote Global Anywhere AI ML Cloud DevOps Python', segment: 'intl_remote_eligible' },
];

export const PAN_INDIA_CATEGORIES: readonly PanIndiaCategory[] = [
  ...PAN_INDIA_TECH_CATEGORIES,
  ...PAN_INDIA_NON_TECH_CATEGORIES,
  ...PAN_INDIA_INTL_REMOTE_CATEGORIES,
];

/** Exact 20-slot weighted rotation ring: 16 Indian Tech (80%) : 2 Indian Non-Tech (10%) : 2 Intl Remote (10%). */
export const PAN_INDIA_ROTATION_RING: readonly PanIndiaCategory[] = buildWeightedRotation(
  PAN_INDIA_TECH_CATEGORIES,
  PAN_INDIA_NON_TECH_CATEGORIES,
  PAN_INDIA_INTL_REMOTE_CATEGORIES,
);

const ATS_ONLY_DOMAINS = [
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
];

const SPAM_EXCLUDE_DOMAINS = ['youtube.com', 'medium.com', 'substack.com', 'reddit.com', 'quora.com', 'facebook.com', 'instagram.com'];
const CHECKPOINT_ID = 'pan_india_discovery';

interface PanIndiaState {
  regionCursor: number;
  hubCursor: number;
  categoryCursor: number;
  totalRuns: number;
  totalDiscovered: number;
  totalAtsBoardsRegistered: number;
  providerStats: {
    tavily: { calls: number; hits: number };
    exa: { calls: number; hits: number };
  };
  stateStats: Record<string, { scans: number; discovered: number }>;
  lastRunAt: string | null;
  lastRegion: string | null;
  lastCategory: string | null;
  lastError: string | null;
  loadedFromFirestore: boolean;
}

const state: PanIndiaState = {
  regionCursor: 0,
  hubCursor: 0,
  categoryCursor: 0,
  totalRuns: 0,
  totalDiscovered: 0,
  totalAtsBoardsRegistered: 0,
  providerStats: {
    tavily: { calls: 0, hits: 0 },
    exa: { calls: 0, hits: 0 },
  },
  stateStats: {},
  lastRunAt: null,
  lastRegion: null,
  lastCategory: null,
  lastError: null,
  loadedFromFirestore: false,
};

async function loadCheckpointOnce(): Promise<void> {
  if (state.loadedFromFirestore) return;
  state.loadedFromFirestore = true;
  try {
    const doc = await getFirestoreDoc<Partial<PanIndiaState>>('sync_checkpoints', CHECKPOINT_ID);
    if (doc?.data) {
      if (typeof doc.data.regionCursor === 'number') state.regionCursor = doc.data.regionCursor;
      if (typeof doc.data.hubCursor === 'number') state.hubCursor = doc.data.hubCursor;
      if (typeof doc.data.categoryCursor === 'number') state.categoryCursor = doc.data.categoryCursor;
      if (doc.data.providerStats) {
        state.providerStats = {
          tavily: doc.data.providerStats.tavily ?? state.providerStats.tavily,
          exa: doc.data.providerStats.exa ?? state.providerStats.exa,
        };
      }
      if (doc.data.stateStats && typeof doc.data.stateStats === 'object') {
        state.stateStats = doc.data.stateStats;
      }
      if (typeof doc.data.totalRuns === 'number') state.totalRuns = doc.data.totalRuns;
      if (typeof doc.data.totalDiscovered === 'number') state.totalDiscovered = doc.data.totalDiscovered;
      if (typeof doc.data.totalAtsBoardsRegistered === 'number') state.totalAtsBoardsRegistered = doc.data.totalAtsBoardsRegistered;
      if (typeof doc.data.lastRunAt === 'string') state.lastRunAt = doc.data.lastRunAt;
      if (typeof doc.data.lastRegion === 'string') state.lastRegion = doc.data.lastRegion;
      if (typeof doc.data.lastCategory === 'string') state.lastCategory = doc.data.lastCategory;
    }
  } catch {
    // non-fatal; starts from cursor 0
  }
}

async function saveCheckpoint(): Promise<void> {
  await setFirestoreDoc('sync_checkpoints', CHECKPOINT_ID, {
    regionCursor: state.regionCursor,
    hubCursor: state.hubCursor,
    categoryCursor: state.categoryCursor,
    totalRuns: state.totalRuns,
    totalDiscovered: state.totalDiscovered,
    totalAtsBoardsRegistered: state.totalAtsBoardsRegistered,
    providerStats: state.providerStats,
    stateStats: state.stateStats,
    lastRunAt: state.lastRunAt,
    lastRegion: state.lastRegion,
    lastCategory: state.lastCategory,
    lastError: state.lastError,
    updated_at: new Date().toISOString(),
  }).catch(() => {});
}

export function getPanIndiaDiscoveryStatus() {
  return {
    ...state,
    statesCount: INDIA_STATES_AND_UTS.filter((r) => r.kind === 'state').length,
    unionTerritoriesCount: INDIA_STATES_AND_UTS.filter((r) => r.kind === 'ut').length,
    totalRegions: INDIA_STATES_AND_UTS.length,
    totalHubs: INDIA_STATES_AND_UTS.reduce((sum, r) => sum + r.hubs.length, 0),
    categoriesCount: PAN_INDIA_CATEGORIES.length,
    rotationRingSize: PAN_INDIA_ROTATION_RING.length,
    priorityWeights: DISCOVERY_PRIORITY_WEIGHTS,
    providersConfigured: getConfiguredSearchProviders().filter((p) => p === 'tavily' || p === 'exa'),
  };
}

const BAD_SLUG_RE = /^(?:[a-z]{2}-[a-z]{2}|[a-z]{2}-\d{3}|jobs|careers|en|fr|de|es|pt|apply|about|search)$/i;

export function detectAtsBoardFromUrl(url: string): { type: string; slug: string; name: string } | null {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    const parts = u.pathname.split('/').filter(Boolean);
    const validSlug = (s?: string) => Boolean(s && /^[a-z0-9][a-z0-9_-]{1,60}$/i.test(s) && !BAD_SLUG_RE.test(s));
    if ((host === 'job-boards.greenhouse.io' || host === 'boards.greenhouse.io') && validSlug(parts[0])) {
      return { type: 'greenhouse', slug: parts[0], name: parts[0].replace(/[-_]+/g, ' ') };
    }
    if (host === 'jobs.lever.co' && validSlug(parts[0])) {
      return { type: 'lever', slug: parts[0], name: parts[0].replace(/[-_]+/g, ' ') };
    }
    if (host === 'jobs.ashbyhq.com' && validSlug(parts[0])) {
      return { type: 'ashby', slug: parts[0], name: parts[0].replace(/[-_]+/g, ' ') };
    }
    if (host === 'jobs.smartrecruiters.com' && validSlug(parts[0])) {
      return { type: 'smartrecruiters', slug: parts[0], name: parts[0].replace(/[-_]+/g, ' ') };
    }
    if (host === 'apply.workable.com' && parts[0] && parts[0].toLowerCase() !== 'j' && validSlug(parts[0])) {
      return { type: 'workable', slug: parts[0], name: parts[0].replace(/[-_]+/g, ' ') };
    }
    if (host === 'ats.rippling.com' && validSlug(parts[0])) {
      return { type: 'rippling', slug: parts[0], name: parts[0].replace(/[-_]+/g, ' ') };
    }
    const subMatch = host.match(/^([a-z0-9-]+)\.(recruitee\.com|breezy\.hr|pinpointhq\.com)$/i);
    if (subMatch && validSlug(subMatch[1])) {
      const slug = subMatch[1];
      const type = subMatch[2].startsWith('recruitee') ? 'recruitee' : subMatch[2].startsWith('breezy') ? 'breezy' : 'pinpoint';
      return { type, slug, name: slug.replace(/[-_]+/g, ' ') };
    }
  } catch {
    return null;
  }
  return null;
}

function parseIndexedJobTitle(raw: string, fallbackHost: string, isLinkedIn: boolean): { title: string; companyName: string } | null {
  const cleaned = raw.replace(/\s*\|\s*(LinkedIn|Greenhouse|Lever|Ashby|Workable|SmartRecruiters).*$/i, '').trim();
  if (!cleaned) return null;

  if (isLinkedIn) {
    const hiring = cleaned.match(/^(.+?)\s+hiring\s+(.+?)\s+in\s+.+$/i);
    if (hiring) return { companyName: hiring[1].trim(), title: hiring[2].trim() };

    const atMatch = cleaned.match(/^(.+?)\s+at\s+(.+?)(?:\s+[—–-]\s+.*)?$/i);
    if (atMatch) {
      return {
        title: atMatch[1].trim(),
        companyName: atMatch[2].replace(/\s*\((?:trusted by|hiring|we are)[^)]*\)/gi, '').trim(),
      };
    }

    const dash = cleaned.split(/\s+[—–-]\s+/);
    if (dash.length >= 2) {
      return { title: dash[0].trim(), companyName: dash[1].trim() };
    }
    return null;
  }

  const atMatch = cleaned.match(/^(.+?)\s+at\s+(.+?)(?:\s+[—–-]\s+.*)?$/i);
  if (atMatch) {
    return { title: atMatch[1].trim().slice(0, 140), companyName: atMatch[2].replace(/\s*\([^)]*\)\s*$/g, '').trim() };
  }
  const dash = cleaned.split(/\s+[—–-]\s+/);
  if (dash.length >= 2 && dash[1].trim().length >= 2 && dash[1].trim().length <= 60) {
    return { title: dash[0].trim().slice(0, 140), companyName: dash[1].trim() };
  }
  const GENERIC_SUBDOMAINS = new Set(['apply', 'jobs', 'job', 'careers', 'career', 'boards', 'job-boards', 'ats', 'hire', 'www']);
  const hostParts = fallbackHost.replace(/^www\./, '').split('.');
  const slug = hostParts.find((p) => p && !GENERIC_SUBDOMAINS.has(p.toLowerCase())) || hostParts[0] || 'Employer';
  return { title: cleaned.slice(0, 140), companyName: slug.charAt(0).toUpperCase() + slug.slice(1) };
}

async function runProviderQuery(
  provider: 'tavily' | 'exa',
  query: string,
  includeDomains: string[],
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
        include_domains: includeDomains,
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
      includeDomains,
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
  includeLinkedInFallback?: boolean;
}

export interface PanIndiaDiscoveryResult {
  jobs: RawJobCandidate[];
  regionsScanned: string[];
  categoriesScanned: string[];
  atsBoardsDiscovered: Array<{ type: string; slug: string; name: string }>;
  officialJobsCount: number;
  linkedinFallbackCount: number;
  rejected: number;
  errors: number;
}

function extractCanonicalExternalId(finalUrl: string, liJobId?: string | null): string {
  if (liJobId) return `li-${liJobId}`;
  try {
    const u = new URL(finalUrl);
    const host = u.hostname.toLowerCase();
    const p = u.pathname;
    const gh = host.includes('greenhouse.io') && p.match(/\/jobs\/(\d+)/);
    if (gh) return `gh-${gh[1]}`;
    const sr = host.includes('smartrecruiters.com') && p.match(/\/(\d{8,})(?:-|$|\/)/);
    if (sr) return `sr-${sr[1]}`;
    const lv = (host.includes('lever.co') || host.includes('ashbyhq.com') || host.includes('rippling.com'))
      && p.match(/\/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})/i);
    if (lv) return `ats-${lv[1].toLowerCase()}`;
    const wk = host.includes('workable.com') && p.match(/\/(?:j|view)\/([A-Za-z0-9]+)/);
    if (wk) return `wk-${wk[1]}`; // preserve case-sensitive Workable shortcode
    const bb = host.includes('bamboohr.com') && p.match(/\/careers\/(\d+)/);
    if (bb) return `bb-${bb[1]}`;
    // Fallback: hash scheme-less host (lowercase) + EXACT case-sensitive pathname
    return `pan-${createHash('sha256').update(`${host}${p}`).digest('hex').slice(0, 24)}`;
  } catch {
    return `pan-${createHash('sha256').update(finalUrl).digest('hex').slice(0, 24)}`;
  }
}

export async function fetchPanIndiaJobs(options?: PanIndiaDiscoveryOptions): Promise<PanIndiaDiscoveryResult> {
  await loadCheckpointOnce();
  const providers = getConfiguredSearchProviders().filter((p): p is 'tavily' | 'exa' => p === 'tavily' || p === 'exa');
  const out: PanIndiaDiscoveryResult = {
    jobs: [],
    regionsScanned: [],
    categoriesScanned: [],
    atsBoardsDiscovered: [],
    officialJobsCount: 0,
    linkedinFallbackCount: 0,
    rejected: 0,
    errors: 0,
  };
  if (!providers.length && !isGoogleJobsProviderAvailable('searchapi') && !isGoogleJobsProviderAvailable('serpapi')) return out;
  let googleJobsCallsThisRun = 0;

  const targetedRegion = options?.state
    ? INDIA_STATES_AND_UTS.find((r) => r.name.toLowerCase() === options.state!.toLowerCase() || r.code.toLowerCase() === options.state!.toLowerCase())
    : undefined;
  const regionsPerRun = targetedRegion || options?.city ? 1 : Math.max(1, Math.min(12, options?.regionsPerRun ?? 6));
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
    ? PAN_INDIA_TECH_CATEGORIES.find((c) => c.id === 'full_stack')!
    : PAN_INDIA_ROTATION_RING[state.categoryCursor % PAN_INDIA_ROTATION_RING.length]);
  if (!targetedCat && options?.mode !== 'startups') {
    state.categoryCursor = (state.categoryCursor + 1) % PAN_INDIA_ROTATION_RING.length;
  }

  const seenUrls = new Set<string>();
  const seenBoards = new Set<string>();
  const registerBoards = options?.registerAtsBoards ?? true;
  const useLinkedInFallback = options?.includeLinkedInFallback ?? true;

  const acceptRows = async (
    rows: Array<{ url: string; title: string; snippet?: string }>,
    region: IndiaRegion,
    cityLabel: string,
    linkedInOnly: boolean,
  ): Promise<number> => {
    let accepted = 0;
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
      if (linkedInOnly && !li) {
        out.rejected += 1;
        continue;
      }
      const dest = li ? null : resolveUniversalDestination({ atsUrl: clean, sourceId: 'pan_india_discovery' });
      const isOfficial = Boolean(dest?.selectedUrl && (dest.destinationType === 'official_direct_apply' || dest.destinationType === 'official_ats_apply'));
      if (!li && !isOfficial) {
        out.rejected += 1;
        continue;
      }

      const parsed = parseIndexedJobTitle(row.title, host, Boolean(li));
      if (!parsed || !parsed.title || !parsed.companyName) {
        out.rejected += 1;
        continue;
      }

      seenUrls.add(clean);
      const finalUrl = li ? li.canonicalUrl : dest!.selectedUrl!;
      let companyName = parsed.companyName;

      if (!li) {
        const board = detectAtsBoardFromUrl(finalUrl);
        if (board) {
          companyName = board.name.replace(/\b\w/g, (c) => c.toUpperCase());
          const boardKey = `${board.type}:${board.slug.toLowerCase()}`;
          if (!seenBoards.has(boardKey)) {
            seenBoards.add(boardKey);
            out.atsBoardsDiscovered.push({ ...board, slug: board.slug.toLowerCase() });
            if (registerBoards) {
              await setFirestoreDoc('ats_boards', `${board.type}__${board.slug.toLowerCase()}`, {
                id: `${board.type}__${board.slug.toLowerCase()}`,
                type: board.type,
                slug: board.slug.toLowerCase(),
                name: board.name,
                enabled: true,
                evidence: finalUrl,
                discovered_via: 'pan_india_discovery',
                region_code: region.code,
                updated_at: new Date().toISOString(),
              }).catch(() => {});
              state.totalAtsBoardsRegistered += 1;
            }
          }
        }
        out.officialJobsCount += 1;
      } else {
        out.linkedinFallbackCount += 1;
      }

      // Never assign the discovery search location as the employer's actual location.
      // Use only an explicitly stated city in the title/snippet; otherwise leave undefined.
      const explicitCityMatch = `${parsed.title} ${row.snippet || ''}`.match(
        /\b(bangalore|bengaluru|hyderabad|pune|mumbai|navi mumbai|thane|chennai|noida|gurgaon|gurugram|delhi|new delhi|kolkata|ahmedabad|jaipur|kochi|indore|nashik|nagpur|surat|vadodara|tiruchirappalli|gift city|bhubaneswar|visakhapatnam|coimbatore|chandigarh)\b/i,
      );
      const resolvedLocation = explicitCityMatch ? `${explicitCityMatch[1]}, India` : undefined;
      const resolvedCountry = explicitCityMatch ? 'IN' : undefined;

      const isRemote = /\bremote\b/i.test(`${row.title} ${row.snippet || ''}`);
      out.jobs.push({
        sourceId: 'pan_india_discovery',
        externalId: extractCanonicalExternalId(finalUrl, li?.jobId),
        title: parsed.title,
        companyName,
        location: resolvedLocation,
        country: resolvedCountry,
        remote: isRemote,
        applyUrl: finalUrl,
        jobDetailsUrl: finalUrl,
        descriptionText: row.snippet || `${parsed.title} at ${companyName}${resolvedLocation ? ` in ${resolvedLocation}` : ''}`,
      });
      accepted += 1;
    }
    return accepted;
  };

  for (const region of selectedRegions) {
    const cityLabel = options?.city?.trim() || region.hubs[state.hubCursor % region.hubs.length] || region.name;
    if (!options?.city?.trim()) state.hubCursor += 1;
    const baseQuery = options?.keyword?.trim()
      ? `${options.keyword.trim()} ${cityLabel} India`
      : category.segment === 'intl_remote_eligible'
        ? `${category.terms} India eligible`
        : `${category.terms} ${cityLabel} India`;

    out.regionsScanned.push(`${cityLabel}, ${region.name}`);
    if (!out.categoriesScanned.includes(category.id)) out.categoriesScanned.push(category.id);
    const regionStartJobs = out.jobs.length;

    // Pass 1: Official ATS boards ONLY — query ALL configured providers (Tavily + Exa) for maximum India coverage
    let atsHits = 0;
    for (const provider of providers) {
      try {
        state.providerStats[provider].calls += 1;
        const rows = await runProviderQuery(provider, baseQuery, ATS_ONLY_DOMAINS, 12);
        const hits = await acceptRows(rows, region, cityLabel, false);
        atsHits += hits;
        if (hits > 0) {
          state.providerStats[provider].hits += hits;
        }
      } catch (err) {
        out.errors += 1;
        state.lastError = err instanceof Error ? err.message : String(err);
      }
    }

    // Pass 1b: Credit-safe SearchAPI.io -> SerpApi Google Jobs fallback when Tavily/Exa return 0
    // (capped to 1 query per scan run to protect monthly free-tier credits while discovering new companies & ATS boards).
    if (
      atsHits === 0 &&
      googleJobsCallsThisRun < 1 &&
      (isGoogleJobsProviderAvailable('searchapi') || isGoogleJobsProviderAvailable('serpapi'))
    ) {
      googleJobsCallsThisRun += 1;
      try {
        const gj = await discoverGoogleJobs({ query: baseQuery, location: `${cityLabel}, India`, maxResults: 10 });
        for (const item of gj.items) {
          if (seenUrls.has(item.applyUrl)) {
            out.rejected += 1;
            continue;
          }
          seenUrls.add(item.applyUrl);
          const board = detectAtsBoardFromUrl(item.applyUrl);
          if (board && registerBoards) {
            const bKey = `${board.type}:${board.slug.toLowerCase()}`;
            if (!seenBoards.has(bKey)) {
              seenBoards.add(bKey);
              out.atsBoardsDiscovered.push({ ...board, slug: board.slug.toLowerCase() });
            }
          }
          if (item.applyPriority === 4) out.linkedinFallbackCount += 1;
          else out.officialJobsCount += 1;

          out.jobs.push({
            sourceId: 'pan_india_discovery',
            externalId: extractCanonicalExternalId(item.applyUrl),
            title: item.title,
            companyName: item.companyName,
            location: item.location ?? undefined,
            country: item.location && /\bindia\b/i.test(item.location) ? 'IN' : undefined,
            remote: /\bremote\b/i.test(`${item.title} ${item.location ?? ''} ${item.description ?? ''}`),
            applyUrl: item.applyUrl,
            jobDetailsUrl: item.applyUrl,
            descriptionText: item.description ?? `${item.title} at ${item.companyName}`,
            companyLogoUrl: item.logoUrl ?? undefined,
          });
          atsHits += 1;
        }
      } catch (err) {
        out.errors += 1;
        state.lastError = err instanceof Error ? err.message : String(err);
      }
    }

    // Pass 2: Canonical LinkedIn /jobs/view/ fallback when ATS yields < 5 verified jobs for this city/region
    if (useLinkedInFallback && atsHits < 5) {
      const liQuery = `${baseQuery} site:linkedin.com/jobs/view`;
      for (const provider of providers) {
        try {
          state.providerStats[provider].calls += 1;
          const rows = await runProviderQuery(provider, liQuery, ['linkedin.com'], 12);
          const liHits = await acceptRows(rows, region, cityLabel, true);
          if (liHits > 0) {
            state.providerStats[provider].hits += liHits;
          }
        } catch (err) {
          out.errors += 1;
          state.lastError = err instanceof Error ? err.message : String(err);
        }
      }
    }
    // Record persistent per-state coverage metrics
    const prev = state.stateStats[region.code] ?? { scans: 0, discovered: 0 };
    state.stateStats[region.code] = {
      scans: prev.scans + 1,
      discovered: prev.discovered + (out.jobs.length - regionStartJobs),
    };
  }

  state.totalRuns += 1;
  state.totalDiscovered += out.jobs.length;
  state.lastRunAt = new Date().toISOString();
  state.lastRegion = out.regionsScanned.join(', ');
  state.lastCategory = out.categoriesScanned.join(', ');
  await saveCheckpoint();
  return out;
}
