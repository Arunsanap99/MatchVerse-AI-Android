/**
 * Single source of truth for MatchVerse's 80 / 10 / 10 job discovery & ranking priority:
 * - 80% Indian technology jobs (including freshers & internships) across all 36 states/UTs & Tier 1/2/3 cities
 * - 10% Indian non-tech jobs
 * - 10% International remote jobs eligible for Indian candidates
 *
 * Strictly advisory for automatic discovery, source scheduling, and default Home recommendations.
 * Never restricts manual search filters or deletes historical records.
 */

export type DiscoverySegment =
  | 'indian_tech'
  | 'indian_non_tech'
  | 'intl_remote_eligible'
  | 'other';

export const DISCOVERY_PRIORITY_WEIGHTS = {
  indian_tech: 0.8,
  indian_non_tech: 0.1,
  intl_remote_eligible: 0.1,
} as const;

export interface TechRoleTrack {
  id: string;
  label: string;
  terms: string;
  companyStyles: string;
}

/** All 14 prioritized Indian tech tracks plus freshers & internships. */
export const INDIAN_TECH_ROLE_TRACKS: readonly TechRoleTrack[] = [
  { id: 'software_dev', label: 'Software Development', terms: 'Software Engineer Software Developer', companyStyles: 'MNC product company startup' },
  { id: 'full_stack', label: 'Full Stack', terms: 'Full Stack Developer Fullstack Engineer', companyStyles: 'startup product based' },
  { id: 'mern', label: 'MERN Stack', terms: 'MERN Stack Developer React Node.js Engineer', companyStyles: 'startup emerging tech' },
  { id: 'java', label: 'Java', terms: 'Java Developer Spring Boot Backend Engineer', companyStyles: 'MNC service based product' },
  { id: 'python', label: 'Python', terms: 'Python Developer Django FastAPI Engineer', companyStyles: 'startup product based' },
  { id: 'ai_ml', label: 'AI/ML', terms: 'AI ML Engineer Machine Learning GenAI LLM', companyStyles: 'startup product MNC' },
  { id: 'data_science', label: 'Data Science', terms: 'Data Scientist Data Engineer Analytics Engineer', companyStyles: 'MNC product startup' },
  { id: 'cybersecurity', label: 'Cybersecurity', terms: 'Cybersecurity Engineer InfoSec SOC AppSec', companyStyles: 'MNC service based' },
  { id: 'cloud', label: 'Cloud', terms: 'Cloud Engineer AWS Azure GCP Architect', companyStyles: 'MNC service based product' },
  { id: 'devops', label: 'DevOps', terms: 'DevOps Engineer SRE Kubernetes Platform Engineer', companyStyles: 'product startup MNC' },
  { id: 'qa', label: 'QA / Testing', terms: 'QA Engineer SDET Automation Testing Engineer', companyStyles: 'service based product MNC' },
  { id: 'android', label: 'Android / Mobile', terms: 'Android Developer Kotlin Flutter React Native', companyStyles: 'startup product based' },
  { id: 'ui_ux', label: 'UI/UX', terms: 'UI UX Designer Product Designer Frontend Design', companyStyles: 'startup product emerging' },
  { id: 'it_support', label: 'IT Support', terms: 'IT Support Technical Support Systems Engineer', companyStyles: 'service based MNC emerging' },
  { id: 'fresher_intern', label: 'Freshers & Internships', terms: 'Software Intern Fresher Graduate Engineer Trainee', companyStyles: 'MNC startup product service' },
] as const;

export const COMPANY_TYPES_COVERAGE = [
  'startup',
  'MNC',
  'product-based',
  'service-based',
  'emerging business',
] as const;

export const INDIAN_TECH_KEYWORDS_RE =
  /\b(software|developer|engineer(?:ing)?|sde\b|sdet\b|full[\s-]?stack|front[\s-]?end|back[\s-]?end|mern|mean\b|react(?:\.js|js|\s+native)?|next\.?js|node\.?js|angular|vue\.?js|typescript|javascript|java\b|spring\s*boot|python|django|flask|fastapi|golang|\bgo\s+developer|rust\b|c\+\+|dotnet|\.net|php|ruby|rails|ai\/ml|ai\s+engineer|ml\s+engineer|machine\s+learning|deep\s+learning|generative\s+ai|genai|llm\b|nlp\b|computer\s+vision|data\s+scien\w+|data\s+engineer|data\s+analyst|mlops|analytics\s+engineer|cyber[\s-]?security|infosec|information\s+security|soc\s+analyst|appsec|penetration\s+test\w+|vapt|cloud\s+(?:engineer|architect|ops)|aws\b|azure\b|gcp\b|devops|devsecops|site\s+reliability|sre\b|kubernetes|docker|terraform|platform\s+engineer|qa\b|quality\s+assurance|automation\s+test\w+|software\s+test\w+|selenium|playwright|cypress|android|kotlin|ios\b|swift|flutter|mobile\s+developer|ui\/?ux|ui\s+designer|ux\s+designer|product\s+designer|figma|it\s+support|tech(?:nical)?\s+support|service\s+desk|help[\s-]?desk|system(?:s)?\s+(?:engineer|admin\w*)|network\s+engineer|linux\s+admin|database\s+admin|dba\b|sql\s+developer|bi\s+developer|power\s+bi|tableau|salesforce|sap\b|servicenow|embedded|firmware|blockchain|web3|intern(?:ship)?\b.*(?:tech|software|dev|eng|data|ai|ml|cloud|qa|cyber|ui|ux|it|android)|graduate\s+engineer\s+trainee|get\b.*(?:software|it|tech))\b/i;

const NON_TECH_OVERRIDE_RE =
  /\b(civil\s+engineer|mechanical\s+engineer|chemical\s+engineer|structural\s+engineer|sales\s+(?:executive|manager|representative|officer)|account\s+(?:executive|manager)|business\s+development|human\s+resource|\bhr\s+(?:executive|manager|generalist|specialist|intern|recruiter)|recruiter|talent\s+acquisition|marketing\s+(?:manager|executive|specialist)|digital\s+marketing|seo\s+specialist|content\s+writer|copywriter|finance\s+(?:manager|analyst|executive)|accountant|chartered\s+accountant|audit(?:or)?|tax\s+analyst|supply\s+chain|logistics|procurement|customer\s+(?:support|success|care|service)|telecaller|bpo\b|legal\s+counsel|compliance\s+officer|operations\s+(?:manager|executive)|teacher|professor|nurse|doctor|pharmacist|store\s+manager|retail\s+executive|field\s+executive|driver|warehouse)\b/i;

const INDIA_GEO_RE =
  /\b(india|bengaluru|bangalore|hyderabad|pune|mumbai|navi\s+mumbai|thane|chennai|kolkata|noida|greater\s+noida|gurugram|gurgaon|delhi|ncr|ahmedabad|gandhinagar|surat|vadodara|rajkot|jaipur|udaipur|jodhpur|kota|lucknow|kanpur|varanasi|agra|prayagraj|ghaziabad|meerut|indore|bhopal|gwalior|jabalpur|kochi|cochin|thiruvananthapuram|trivandrum|kozhikode|coimbatore|madurai|trichy|tiruchirappalli|salem|vellore|visakhapatnam|vizag|vijayawada|tirupati|guntur|bhubaneswar|cuttack|rourkela|patna|ranchi|jamshedpur|raipur|bhilai|bilaspur|guwahati|dehradun|haridwar|roorkee|panaji|goa|shimla|chandigarh|mohali|ludhiana|amritsar|jalandhar|srinagar|jammu|nagpur|nashik|aurangabad|kolhapur|jalgaon|mysuru|mysore|mangaluru|hubballi|belagavi|warangal|secunderabad|puducherry|pondicherry|agartala|shillong|imphal|aizawl|kohima|gangtok|itanagar|port\s+blair|silvassa|daman|leh|maharashtra|karnataka|telangana|tamil\s+nadu|gujarat|rajasthan|uttar\s+pradesh|haryana|west\s+bengal|kerala|madhya\s+pradesh|andhra\s+pradesh|punjab|odisha|bihar|chhattisgarh|jharkhand|assam|uttarakhand|himachal\s+pradesh)\b/i;

const FOREIGN_LOCKED_REMOTE_RE =
  /\b(us\s+only|u\.s\.?\s+only|usa\s+only|united\s+states\s+only|north\s+america\s+only|canada\s+only|uk\s+only|u\.k\.?\s+only|united\s+kingdom\s+only|eu\s+only|europe\s+only|emea\s+only|latam\s+only|australia\s+only|germany\s+only|france\s+only|poland\s+only|must\s+(?:be\s+located|reside)\s+in\s+(?:the\s+)?(?:us|usa|united\s+states|uk|canada|eu|europe))\b/i;

const INDIA_ELIGIBLE_GLOBAL_REMOTE_RE =
  /\b(worldwide|anywhere|global|international|apac|asia[\s-]?pacific|remote\s*[-–—,/]\s*(?:global|worldwide|anywhere|apac|india)|work\s+from\s+anywhere)\b/i;

export interface ClassifiableJob {
  title?: unknown;
  country?: unknown;
  location?: unknown;
  remote?: unknown;
  skills?: unknown;
  descriptionText?: unknown;
  description_text?: unknown;
  source?: unknown;
  sourceId?: unknown;
  source_id?: unknown;
}

export function isIndiaJob(job: ClassifiableJob): boolean {
  const country = String(job.country ?? '').trim().toLowerCase();
  if (country === 'in' || country === 'india') return true;
  const loc = String(job.location ?? '').trim();
  return INDIA_GEO_RE.test(loc);
}

export function isTechJob(job: ClassifiableJob): boolean {
  const title = String(job.title ?? '').trim();
  const skills = Array.isArray(job.skills) ? job.skills.map(String) : [];
  if (skills.some((s) => s.toLowerCase() === 'tech')) return true;
  if (skills.some((s) => s.toLowerCase() === 'non-tech')) return false;
  if (NON_TECH_OVERRIDE_RE.test(title) && !/\b(software|developer|data\s+scien|devops|cloud|cyber|ai\/ml|full[\s-]?stack|mern|java|python|android|qa|sdet|ui\/?ux|it\s+support|tech(?:nical)?\s+support)\b/i.test(title)) {
    return false;
  }
  return INDIAN_TECH_KEYWORDS_RE.test(title);
}

export function isInternationalRemoteEligibleForIndians(job: ClassifiableJob): boolean {
  if (isIndiaJob(job)) return false;
  const isRemote = job.remote === true || /\bremote\b/i.test(String(job.location ?? ''));
  if (!isRemote) return false;
  const loc = String(job.location ?? '');
  const country = String(job.country ?? '');
  const desc = String(job.descriptionText ?? job.description_text ?? '').slice(0, 600);
  const combined = `${country} ${loc} ${desc}`;
  if (FOREIGN_LOCKED_REMOTE_RE.test(combined)) return false;
  if (INDIA_ELIGIBLE_GLOBAL_REMOTE_RE.test(combined)) return true;
  // Country-locked foreign remote postings without explicit global eligibility are excluded.
  if (country && !['global', 'worldwide', 'anywhere', 'in', 'india', 'apac'].includes(country.toLowerCase())) {
    return false;
  }
  return /\bremote\b/i.test(loc) && !/\b(us|usa|uk|eu|europe|canada|germany|france|sweden|poland|brazil|mexico|australia)\b/i.test(loc);
}

export function classifyDiscoverySegment(job: ClassifiableJob): DiscoverySegment {
  if (isIndiaJob(job)) {
    return isTechJob(job) ? 'indian_tech' : 'indian_non_tech';
  }
  if (isInternationalRemoteEligibleForIndians(job)) {
    return 'intl_remote_eligible';
  }
  return 'other';
}

export function discoveryPriorityRank(job: ClassifiableJob): number {
  const seg = classifyDiscoverySegment(job);
  if (seg === 'indian_tech') return 0;
  if (seg === 'indian_non_tech') return 1;
  if (seg === 'intl_remote_eligible') return 2;
  return 3;
}

/**
 * Computes exact integer slot targets summing to `limit` for the 80 / 10 / 10 split.
 * Example: limit=50 -> { indian_tech: 40, indian_non_tech: 5, intl_remote_eligible: 5 }.
 */
export function allocateDiscoverySlots(limit: number): {
  indian_tech: number;
  indian_non_tech: number;
  intl_remote_eligible: number;
} {
  const safeLimit = Math.max(0, Math.floor(limit));
  if (safeLimit === 0) return { indian_tech: 0, indian_non_tech: 0, intl_remote_eligible: 0 };
  if (safeLimit < 10) {
    const nonTech = safeLimit >= 5 ? 1 : 0;
    const intl = safeLimit >= 8 ? 1 : 0;
    return { indian_tech: safeLimit - nonTech - intl, indian_non_tech: nonTech, intl_remote_eligible: intl };
  }
  const indian_non_tech = Math.max(1, Math.round(safeLimit * DISCOVERY_PRIORITY_WEIGHTS.indian_non_tech));
  const intl_remote_eligible = Math.max(1, Math.round(safeLimit * DISCOVERY_PRIORITY_WEIGHTS.intl_remote_eligible));
  const indian_tech = Math.max(0, safeLimit - indian_non_tech - intl_remote_eligible);
  return { indian_tech, indian_non_tech, intl_remote_eligible };
}

export type SourcePriorityTier = 'indian_tech' | 'intl_remote' | 'regional_non_india';

const INDIAN_TECH_PRIORITY_SOURCES = new Set([
  'pan_india_discovery',
  'hiredoor',
  'devsunite',
  'linkedin_public_search',
  'freshershunt',
  'freshersvoice',
  'talentd',
  'weekday',
  'greenhouse',
  'lever',
  'ashby',
  'smartrecruiters',
  'workable',
  'workday',
  'bamboohr',
  'recruitee',
  'rippling',
  'breezy',
  'pinpoint',
  'adzuna',
  'jooble',
  'jsearch',
  'careerjet',
  'company_careers_jsonld',
]);

const INTL_REMOTE_SOURCES = new Set([
  'remotive',
  'remoteok',
  'himalayas',
  'himalayas_search',
  'jobicy',
  'weworkremotely',
  'workingnomads',
  'jobspresso',
  'nodesk',
  'arbeitnow',
  'cryptojobslist',
  'hackernews',
]);

const REGIONAL_NON_INDIA_SOURCES = new Set([
  'jobbank_canada',
  'jobtech_sweden',
]);

export function classifySourcePriorityTier(sourceId: string): SourcePriorityTier {
  const id = String(sourceId || '').toLowerCase().trim();
  if (INDIAN_TECH_PRIORITY_SOURCES.has(id)) return 'indian_tech';
  if (INTL_REMOTE_SOURCES.has(id)) return 'intl_remote';
  if (REGIONAL_NON_INDIA_SOURCES.has(id)) return 'regional_non_india';
  // ATS board IDs such as greenhouse_xxx, lever_xxx, etc. default to indian_tech priority
  if (/^(greenhouse|lever|ashby|workable|smartrecruiters|workday|rippling|bamboohr|recruitee|breezy|pinpoint|icims|taleo|successfactors)_/.test(id)) {
    return 'indian_tech';
  }
  return 'indian_tech';
}

/**
 * Schedules sources with an 80/10/10 Indian-tech-first interleave while keeping
 * oldest-scanned-first fairness inside each tier. Never disables any source.
 */
export function sortSourcesByDiscoveryPriority(
  rows: Array<{ id: string; last_scan_at?: string | null }>,
): string[] {
  const byOldest = (a: { id: string; last_scan_at?: string | null }, b: { id: string; last_scan_at?: string | null }) => {
    const ta = a.last_scan_at ? Date.parse(a.last_scan_at) : 0;
    const tb = b.last_scan_at ? Date.parse(b.last_scan_at) : 0;
    const va = Number.isFinite(ta) ? ta : 0;
    const vb = Number.isFinite(tb) ? tb : 0;
    if (va !== vb) return va - vb;
    return String(a.id).localeCompare(String(b.id));
  };

  const indian = rows.filter((r) => classifySourcePriorityTier(r.id) === 'indian_tech').sort(byOldest);
  const remote = rows.filter((r) => classifySourcePriorityTier(r.id) === 'intl_remote').sort(byOldest);
  const regional = rows.filter((r) => classifySourcePriorityTier(r.id) === 'regional_non_india').sort(byOldest);

  // Interleave in chunks of ~9 Indian-tech/India sources : 1 international remote source,
  // with regional non-India sources appended at the end so Indian discovery always goes first.
  const out: string[] = [];
  let i = 0;
  let r = 0;
  while (i < indian.length || r < remote.length) {
    for (let k = 0; k < 9 && i < indian.length; k++) out.push(String(indian[i++].id));
    if (r < remote.length) out.push(String(remote[r++].id));
    if (i >= indian.length && r < remote.length) {
      while (r < remote.length) out.push(String(remote[r++].id));
    }
  }
  for (const reg of regional) out.push(String(reg.id));
  return out;
}

/**
 * Exact 20-slot (16 : 2 : 2 = 80% / 10% / 10%) discovery rotation helper.
 */
export function buildWeightedRotation<T>(
  indianTech: readonly T[],
  indianNonTech: readonly T[],
  intlRemote: readonly T[],
): T[] {
  const ring: T[] = [];
  // 16 Indian tech slots (80%)
  for (let i = 0; i < 16; i++) ring.push(indianTech[i % indianTech.length]);
  // 2 Indian non-tech slots (10%)
  for (let i = 0; i < 2; i++) ring.push(indianNonTech[i % indianNonTech.length]);
  // 2 International remote eligible for Indians slots (10%)
  for (let i = 0; i < 2; i++) ring.push(intlRemote[i % intlRemote.length]);
  return ring;
}
