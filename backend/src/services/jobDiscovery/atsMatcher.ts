/**
 * Direct TypeScript port of AlloteMeTech's `server/src/services/atsScraperService.js`.
 *
 * Source: https://github.com/shivam222343/AlloteMeTech (commit 9d6522e)
 * Reused with owner permission confirmed by the user.
 *
 * Preserves exact original regexes, thresholds (0.72 / 0.85, 0.65 containment + 0.35 jaccard,
 * locBonus 0.15), COUNTRY_MAP, parsers, filters, and ATS provider fetchers.
 * Only replaces axios with native fetch and decouples Mongoose Company lookup via an
 * injected resolver callback so it runs natively against Supabase or Firestore.
 */

export const SUPPORTED_ATS_PLATFORMS = [
  'greenhouse',
  'ashby',
  'lever',
  'workable',
  'smartrecruiters',
  'workday',
  'recruitee',
  'rippling',
] as const;

export const DEFAULT_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  Accept: 'application/json, text/plain, */*',
};

export interface AlloteMeAtsCompany {
  _id: string;
  name: string;
  slug: string;
  platform: string;
  token?: string;
  boardUrl?: string;
  apiUrl?: string;
  region?: string;
}

export interface AlloteMeRawJob {
  externalId: string;
  title: string;
  postedAt: Date;
  applyLink: string;
  location: string;
  workMode: string;
  jobType: string;
  salary?: string;
  department: string;
  description: string;
  rawHtml?: string;
}

export function decodeHtmlEntities(str: string | null | undefined): string {
  if (!str || typeof str !== 'string') return '';
  let prev = '';
  let curr = str;
  for (let i = 0; i < 3 && prev !== curr; i++) {
    prev = curr;
    curr = curr
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#0*39;|&#x0*27;|&apos;/gi, "'")
      .replace(/&amp;/g, '&')
      .replace(/&nbsp;/g, ' ')
      .replace(/&#(\d+);/g, (_, num: string) => {
        const code = parseInt(num, 10);
        return code > 0 && code < 0x10ffff ? String.fromCodePoint(code) : _;
      })
      .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
        const code = parseInt(hex, 16);
        return code > 0 && code < 0x10ffff ? String.fromCodePoint(code) : _;
      });
  }
  return curr;
}

export function htmlToStructuredText(html: string | null | undefined): string {
  if (!html || typeof html !== 'string') return '';
  let text = decodeHtmlEntities(html);
  text = text
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<li>/gi, '\n● ')
    .replace(/<\/li>/gi, '\n')
    .replace(/<(?:p|div|h[1-6]|tr)>/gi, '\n')
    .replace(/<\/(?:p|div|h[1-6]|tr)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, ' \n ')
    .replace(/<\/?[^>]+(>|$)/g, ' ');
  return text;
}

export function stripHtml(html: string | null | undefined): string {
  if (!html || typeof html !== 'string') return '';
  return htmlToStructuredText(html).replace(/\s+/g, ' ').trim();
}

export function parseJobDescription(rawInput: string | null | undefined, title = '') {
  const plainText = htmlToStructuredText(rawInput);
  if (!plainText) {
    return { description: '', responsibilities: [] as string[], requirements: [] as string[], tags: [] as string[] };
  }

  const rawLines = plainText.split('\n').map((l) => l.trim()).filter(Boolean);
  let currentSection = 'description';
  const descParagraphs: string[] = [];
  const respItems: string[] = [];
  const reqItems: string[] = [];

  const respHeaders = /^(?:key\s+)?responsibilities|what\s+you(?:'ll|\s+will)\s+do|duties|your\s+role|role\s+(?:&|and)\s+responsibilities|scope\s+of\s+work$/i;
  const reqHeaders = /^(?:basic\s+|minimum\s+|preferred\s+)?(?:qualifications|requirements|what\s+we(?:'re|\s+are)\s+looking\s+for|what\s+you(?:'ll|\s+will)\s+need|who\s+you\s+are|skills|ideal\s+candidate|experience)$/i;
  const overviewHeaders = /^(?:position\s+overview|overview|about\s+(?:the\s+)?role|job\s+summary|the\s+opportunity)$/i;
  const companyHeaders = /^(?:about\s+(?:us|[a-z0-9_\s]+)|who\s+we\s+are|company\s+overview|our\s+mission)$/i;

  let currentItem = '';
  const flushItem = () => {
    if (!currentItem) return;
    const clean = currentItem
      .replace(/^[●•\*\-\u2022\u2023\u25E6\u2043\u2219\d\.\)]\s*/, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (clean && clean.length > 3) {
      if (currentSection === 'responsibilities') respItems.push(clean);
      else if (currentSection === 'requirements') reqItems.push(clean);
    }
    currentItem = '';
  };

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    const cleanHeader = line.replace(/^[#*_\-:\s]+|[#*_\-:\s]+$/g, '').trim();

    if (cleanHeader.length <= 65) {
      if (overviewHeaders.test(cleanHeader)) {
        flushItem();
        currentSection = 'description';
        continue;
      } else if (respHeaders.test(cleanHeader)) {
        flushItem();
        currentSection = 'responsibilities';
        continue;
      } else if (reqHeaders.test(cleanHeader)) {
        flushItem();
        currentSection = 'requirements';
        continue;
      } else if (companyHeaders.test(cleanHeader)) {
        flushItem();
        currentSection = 'about_company';
        continue;
      }
    }

    const isBulletStart = /^[●•\*\-\u2022\u2023\u25E6\u2043\u2219]/.test(line);
    if (currentSection === 'responsibilities' || currentSection === 'requirements') {
      if (isBulletStart) {
        flushItem();
        currentItem = line;
      } else if (currentItem) {
        currentItem += ' ' + line;
      } else {
        flushItem();
        currentItem = line;
      }
    } else if (currentSection === 'description') {
      if (!/equal\s+opportunity|diversity\s+and\s+inclusion|all\s+qualified\s+applicants/i.test(line)) {
        descParagraphs.push(line);
      }
    }
  }
  flushItem();

  const allText = `${title} ${plainText}`.toLowerCase();
  const knownTags = [
    'Python', 'JavaScript', 'TypeScript', 'React', 'Node.js', 'Java', 'C++', 'Golang',
    'AWS', 'Azure', 'Docker', 'Kubernetes', 'SQL', 'MongoDB', 'PostgreSQL',
    'Machine Learning', 'AI/ML', 'Deep Learning', 'Data Science', 'Data Analytics',
    'DevOps', 'CI/CD', 'REST API', 'GraphQL', 'Next.js', 'Tailwind CSS',
    'Problem Solving', 'CS Fundamentals', 'Communication', 'Fitness', 'Personal Training',
    'Strength Training', 'CPR/AED', 'Agile', 'Scrum', 'Git', 'Linux',
  ];

  const extractedTags: string[] = [];
  for (const t of knownTags) {
    const escaped = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`\\b${escaped}\\b`, 'i').test(allText)) {
      extractedTags.push(t);
    }
  }

  return {
    description: descParagraphs.join('\n\n').replace(/\n{3,}/g, '\n\n').trim(),
    responsibilities: respItems,
    requirements: reqItems,
    tags: extractedTags,
  };
}

export function normalizeJobType(val?: string | null): string {
  if (!val) return 'Full-time';
  const v = val.toLowerCase().trim();
  if (v.includes('part')) return 'Part-time';
  if (v.includes('intern')) return 'Internship';
  if (v.includes('contract') || v.includes('temp')) return 'Contract';
  if (v.includes('free')) return 'Freelance';
  return 'Full-time';
}

export function normalizeWorkMode(val?: string | null): string {
  if (!val) return 'Remote';
  const v = val.toLowerCase().trim();
  if (v.includes('remote') || v.includes('virtual') || v.includes('wfh')) return 'Remote';
  if (v.includes('hybrid')) return 'Hybrid';
  return 'On-site';
}

export function classifyCategory(title = '', department = '', description = ''): 'Tech' | 'Non-Tech' {
  const t = (title || '').toLowerCase();
  const dep = (department || '').toLowerCase();
  const text = `${t} ${dep}`;

  const nonTechKeywords = [
    'personal trainer', 'strength training', 'fitness', 'instructor', 'nurse', 'nursing',
    'pharmacy', 'pharmacist', 'store manager', 'sales associate', 'cashier', 'driver',
    'warehouse', 'cook', 'chef', 'barista', 'receptionist', 'customer service',
    'human resources', 'recruiter', 'talent acquisition', 'accountant', 'accounting',
    'legal counsel', 'attorney', 'paralegal', 'sales representative', 'account executive',
    'business development representative', 'therapist', 'physician', 'medical assistant',
    'retail associate', 'custodian', 'janitor', 'security guard', 'housekeeper',
  ];
  for (const nkw of nonTechKeywords) {
    if (text.includes(nkw)) return 'Non-Tech';
  }

  const techKeywords = [
    'software', 'engineer', 'developer', 'frontend', 'front-end', 'backend', 'back-end',
    'full stack', 'fullstack', 'web', 'mobile', 'ios', 'android', 'react', 'node', 'python',
    'java', 'golang', 'c++', 'rust', 'devops', 'cloud', 'aws', 'azure', 'docker', 'kubernetes',
    'sre', 'infrastructure', 'data engineer', 'data scientist', 'data analyst', 'machine learning',
    'ai', 'deep learning', 'qa', 'quality assurance', 'test', 'automation', 'security',
    'cyber', 'architect', 'tech lead', 'product manager', 'ux', 'ui', 'designer',
    'embedded', 'firmware', 'tech intern', 'software intern', 'developer intern',
    'programmer', 'sde', 'swe', 'database', 'systems engineer', 'network engineer',
    'solutions architect', 'it specialist', 'it support', 'information technology',
    'computer science', 'artificial intelligence', 'big data', 'bi analyst', 'business intelligence',
  ];
  for (const kw of techKeywords) {
    if (text.includes(kw)) return 'Tech';
  }

  if (/\b(?:coding|javascript|typescript|python|react|golang|node\.js|sql|database|api|backend|frontend|software development|git|aws|ci\/cd)\b/i.test(description)) {
    return 'Tech';
  }

  return 'Non-Tech';
}

export function filterByExperience(title = '', description = '', experienceFilter = 'all'): boolean {
  if (!experienceFilter || experienceFilter === 'all') return true;
  const t = (title || '').toLowerCase();
  const d = (description || '').toLowerCase();
  const combined = `${t} ${d}`;

  const isSeniorOrLead = /\b(?:sr\.?|senior|lead|principal|staff|director|head|vp|vice\s+president|manager|architect|partner|chief)\b/i.test(t);
  const requiresHigherExperience =
    /\b(?:[2-9]|\d{2})\s*(?:\+|-|\s*to\s*\d+)?\s*(?:years?|yrs?)(?:\s+of)?\s+(?:relevant\s+|work\s+|professional\s+|software\s+)?experience\b/i.test(d) ||
    /\b(?:minimum|at\s+least)\s+(?:[2-9]|\d{2})\s*(?:years?|yrs?)\b/i.test(d) ||
    /\b(?:[2-9]|\d{2})\+\s*(?:years?|yrs?)\b/i.test(d);

  if (experienceFilter === 'fresher_intern') {
    if (isSeniorOrLead || requiresHigherExperience) return false;
    return (
      /\b(?:intern|internship|fresher|graduate\s+trainee|apprentice|entry[\s-]level|campus|college\s+grad|new\s+grad)\b/i.test(t) ||
      /\b(?:0\s*(?:years?|yrs?)|no\s+prior\s+experience|fresher|internship|apprentice)\b/i.test(d)
    );
  }
  if (experienceFilter === '0_1') {
    if (isSeniorOrLead || requiresHigherExperience) return false;
    const has01InTitle = /\b(?:intern|internship|fresher|junior|jr\.?|associate|entry[\s-]level|trainee|apprentice|graduate|new\s+grad|campus|sde[\s-]?1|sde[\s-]?i\b|engineer[\s-]?1|engineer[\s-]?i\b|developer[\s-]?1|developer[\s-]?i\b|analyst[\s-]?1|analyst[\s-]?i\b)\b/i.test(t);
    const has01InDesc = /\b(?:0\s*-\s*1|0\s*to\s*1|0\s*-\s*2|0\s*to\s*2|0\s*yr|0\s*year|1\s*yr|1\s*year|fresher|intern|internship|entry[\s-]level|recent\s+grad|new\s+grad|college\s+grad|apprentice|trainee|no\s+experience\s+required|0\s*years?\s+of\s+experience|1\s*year\s+of\s+experience)\b/i.test(d);
    return has01InTitle || has01InDesc;
  }
  if (experienceFilter === '1_3') {
    if (isSeniorOrLead) return false;
    return /\b(?:1\s*-\s*3|1\s*to\s*3|2\s*-\s*3|2\s*to\s*3|1\s*\+|2\s*\+|mid[\s-]level|intermediate)\b/i.test(combined);
  }
  if (experienceFilter === '3_plus') {
    return isSeniorOrLead || requiresHigherExperience;
  }
  return true;
}

export const COUNTRY_MAP: Record<string, { names: string[]; cities: string[]; stateCodes?: string[] }> = {
  india: {
    names: ['india', 'bharat'],
    cities: [
      'bengaluru', 'bangalore', 'hyderabad', 'pune', 'mumbai', 'delhi', 'new delhi',
      'noida', 'gurgaon', 'gurugram', 'chennai', 'kolkata', 'ahmedabad', 'kochi',
      'cochin', 'indore', 'jaipur', 'chandigarh', 'mysore', 'mysuru', 'trivandrum',
      'thiruvananthapuram', 'coimbatore', 'bhubaneswar', 'nagpur', 'vadodara', 'surat',
      'visakhapatnam', 'lucknow', 'kanpur', 'andhra pradesh', 'telangana', 'karnataka',
      'maharashtra', 'tamil nadu', 'gujarat', 'uttar pradesh', 'haryana', 'kerala',
    ],
  },
  us: {
    names: ['united states', 'usa', 'u.s.a.', 'u.s.'],
    stateCodes: [
      'AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'FL', 'GA', 'HI', 'ID', 'IL',
      'IN', 'IA', 'KS', 'KY', 'LA', 'ME', 'MD', 'MA', 'MI', 'MN', 'MS', 'MO', 'MT',
      'NE', 'NV', 'NH', 'NJ', 'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA', 'RI',
      'SC', 'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA', 'WV', 'WI', 'WY', 'DC',
    ],
    cities: [
      'san francisco', 'new york', 'nyc', 'seattle', 'austin', 'chicago', 'los angeles',
      'boston', 'denver', 'atlanta', 'san jose', 'sunnyvale', 'mountain view', 'palo alto',
      'san diego', 'dallas', 'houston', 'miami', 'phoenix', 'philadelphia', 'portland',
      'washington dc', 'salt lake city', 'minneapolis', 'raleigh', 'charlotte', 'california',
      'texas', 'washington', 'colorado', 'massachusetts', 'illinois',
    ],
  },
  uk: {
    names: ['united kingdom', 'great britain', 'england', 'scotland', 'wales', 'northern ireland'],
    cities: ['london', 'manchester', 'birmingham', 'edinburgh', 'glasgow', 'bristol', 'cambridge', 'oxford', 'leeds', 'liverpool', 'belfast', 'sheffield'],
  },
  canada: {
    names: ['canada'],
    stateCodes: ['ON', 'QC', 'BC', 'AB', 'MB', 'SK', 'NS', 'NB'],
    cities: ['toronto', 'vancouver', 'montreal', 'ottawa', 'calgary', 'edmonton', 'waterloo', 'halifax', 'ontario', 'quebec', 'british columbia', 'alberta'],
  },
  germany: {
    names: ['germany', 'deutschland'],
    cities: ['berlin', 'munich', 'münchen', 'frankfurt', 'hamburg', 'cologne', 'köln', 'stuttgart', 'düsseldorf', 'leipzig'],
  },
};

export function filterByLocation(
  jobLocation = '',
  jobWorkMode = '',
  selectedCountry = 'all',
  customLocations = '',
  includeRemote = true,
): boolean {
  if (!selectedCountry || selectedCountry === 'all' || selectedCountry === 'worldwide') return true;
  const loc = (jobLocation || '').trim();
  const locLower = loc.toLowerCase();
  const isJobRemote = jobWorkMode === 'Remote' || /\bremote\b|\banywhere\b|\bwfh\b/i.test(loc);

  if (selectedCountry === 'remote' || selectedCountry === 'remote_only') return isJobRemote;
  if (includeRemote && (locLower === 'remote' || locLower === 'remote / worldwide' || locLower === 'work from anywhere')) return true;

  const presetKey = selectedCountry.toLowerCase().replace(/[^a-z]/g, '');
  const preset =
    COUNTRY_MAP[presetKey] ||
    (selectedCountry.toLowerCase() === 'united states' ? COUNTRY_MAP.us : null) ||
    (selectedCountry.toLowerCase() === 'united kingdom' ? COUNTRY_MAP.uk : null);

  if (preset) {
    for (const name of preset.names) {
      if (new RegExp(`\\b${name}\\b`, 'i').test(locLower)) return true;
    }
    for (const city of preset.cities) {
      if (new RegExp(`\\b${city}\\b`, 'i').test(locLower)) return true;
    }
    if (preset.stateCodes) {
      if (new RegExp(`(?:,|\\/|\\-|\\s)\\s*(${preset.stateCodes.join('|')})(?:\\s|;|,|\\/|$|\\d)`, 'i').test(loc)) return true;
    }
  }
  if (customLocations && typeof customLocations === 'string') {
    for (const cl of customLocations.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)) {
      if (locLower.includes(cl)) return true;
    }
  }
  if (!preset && selectedCountry !== 'custom' && locLower.includes(selectedCountry.toLowerCase())) return true;
  return false;
}

export function normalizeCompanyKey(name = ''): string {
  return String(name)
    .toLowerCase()
    .replace(/\s+-\s+.*$/, '')
    .replace(/™|®|©/g, '')
    .replace(/\b(?:in india|india|inc\.?|llc|ltd\.?|pvt\.?\s*ltd\.?|private limited|corp\.?|corporation|limited|technologies|technology|group|se|gmbh|&\s*company|&\s*co\.?)\b/gi, ' ')
    .replace(/[^a-z0-9]/g, '');
}

export function toHyphenSlug(name = ''): string {
  return String(name)
    .toLowerCase()
    .replace(/\s+-\s+.*$/, '')
    .replace(/™|®|©/g, '')
    .replace(/&/g, ' ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
}

export function tokenizeTitle(str = ''): string[] {
  const cleaned = String(str)
    .toLowerCase()
    .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
    .replace(/[^a-z0-9+#.\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const stopWords = new Set(['the', 'and', 'or', 'for', 'of', 'in', 'at', 'to', 'a', 'an', 'with']);
  return cleaned.split(' ').filter((w) => w && !stopWords.has(w));
}

export function extractLocationTokens(loc = ''): string[] {
  return String(loc)
    .toLowerCase()
    .replace(/\bbangalore\b/g, 'bengaluru bangalore')
    .replace(/\bbengaluru\b/g, 'bengaluru bangalore')
    .replace(/\bgurgaon\b/g, 'gurugram gurgaon')
    .replace(/\bgurugram\b/g, 'gurugram gurgaon')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2);
}

async function fetchJson<T = unknown>(url: string, init: RequestInit = {}, timeout = 15000): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { ...DEFAULT_HEADERS, ...(init.headers as Record<string, string> | undefined) },
    signal: AbortSignal.timeout(timeout),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return (await res.json()) as T;
}

export async function fetchGreenhouseJobs(company: AlloteMeAtsCompany, timeout = 15000): Promise<AlloteMeRawJob[]> {
  const token = company.token || company.slug;
  const data = await fetchJson<{ jobs?: Array<Record<string, unknown>> }>(
    `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(token)}/jobs?content=true`,
    {},
    timeout,
  );
  return (data.jobs || []).map((j) => {
    const loc = (j.location as { name?: string } | undefined)?.name || 'Remote';
    const content = String(j.content || '');
    return {
      externalId: String(j.id),
      title: String(j.title || '').trim() || 'Open Position',
      postedAt: j.updated_at ? new Date(String(j.updated_at)) : new Date(),
      applyLink: String(j.absolute_url || `https://job-boards.greenhouse.io/${token}/jobs/${j.id}`),
      location: loc,
      workMode: /remote/i.test(loc) ? 'Remote' : 'On-site',
      jobType: 'Full-time',
      department: String((j.departments as Array<{ name?: string }> | undefined)?.[0]?.name || ''),
      description: stripHtml(content),
      rawHtml: content,
    };
  });
}

export async function fetchAshbyJobs(company: AlloteMeAtsCompany, timeout = 15000): Promise<AlloteMeRawJob[]> {
  const token = company.token || company.slug;
  const data = await fetchJson<{ jobs?: Array<Record<string, unknown>> }>(
    `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(token)}?includeCompensation=true`,
    {},
    timeout,
  );
  return (data.jobs || []).map((j) => {
    const comp = j.compensation as { compensationTierSummary?: string; min?: number; max?: number; currency?: string } | undefined;
    let salary = '';
    if (comp?.compensationTierSummary) salary = comp.compensationTierSummary;
    else if (comp?.min && comp?.max) salary = `${comp.currency || '$'}${comp.min.toLocaleString()} - ${comp.currency || '$'}${comp.max.toLocaleString()}`;
    const descHtml = String(j.descriptionHtml || j.descriptionPlain || '');
    return {
      externalId: String(j.id),
      title: String(j.title || '').trim() || 'Open Position',
      postedAt: j.publishedAt ? new Date(String(j.publishedAt)) : new Date(),
      applyLink: String(j.applyUrl || j.jobUrl || `https://jobs.ashbyhq.com/${token}/${j.id}`),
      location: String(j.location || (j.isRemote ? 'Remote' : 'On-site')),
      workMode: j.isRemote ? 'Remote' : 'On-site',
      jobType: String(j.employmentType || 'Full-time'),
      salary,
      department: String(j.department || ''),
      description: stripHtml(descHtml),
      rawHtml: String(j.descriptionHtml || ''),
    };
  });
}

export async function fetchLeverJobs(company: AlloteMeAtsCompany, timeout = 15000): Promise<AlloteMeRawJob[]> {
  const token = company.token || company.slug;
  const baseUrl = company.region === 'EU' || company.apiUrl?.includes('api.eu.lever.co')
    ? `https://api.eu.lever.co/v0/postings/${encodeURIComponent(token)}?mode=json`
    : `https://api.lever.co/v0/postings/${encodeURIComponent(token)}?mode=json`;
  const raw = await fetchJson<Array<Record<string, unknown>>>(baseUrl, {}, timeout);
  return (Array.isArray(raw) ? raw : []).map((j) => {
    const cats = j.categories as { location?: string; commitment?: string; team?: string; department?: string } | undefined;
    const loc = cats?.location || 'Remote';
    return {
      externalId: String(j.id),
      title: String(j.text || '').trim() || 'Open Position',
      postedAt: j.createdAt ? new Date(Number(j.createdAt)) : new Date(),
      applyLink: String(j.applyUrl || j.hostedUrl || `https://jobs.lever.co/${token}/${j.id}`),
      location: loc,
      workMode: /remote/i.test(loc) ? 'Remote' : 'On-site',
      jobType: cats?.commitment || 'Full-time',
      department: cats?.team || cats?.department || '',
      description: stripHtml(String(j.descriptionPlain || j.description || '')),
      rawHtml: String(j.description || ''),
    };
  });
}

export async function fetchWorkableJobs(company: AlloteMeAtsCompany, timeout = 15000): Promise<AlloteMeRawJob[]> {
  const token = company.token || company.slug;
  const data = await fetchJson<{ jobs?: Array<Record<string, unknown>> }>(
    `https://apply.workable.com/api/v1/widget/accounts/${encodeURIComponent(token)}?details=true`,
    {},
    timeout,
  );
  return (data.jobs || []).map((j) => ({
    externalId: String(j.shortcode || j.id),
    title: String(j.title || '').trim() || 'Open Position',
    postedAt: j.published ? new Date(String(j.published)) : new Date(),
    applyLink: String(j.url || j.shortlink || `https://apply.workable.com/${token}/j/${j.shortcode}/`),
    location: [j.city, j.country].filter(Boolean).join(', ') || 'Remote',
    workMode: j.telecommuting ? 'Remote' : 'On-site',
    jobType: String(j.type || 'Full-time'),
    department: String(j.department || ''),
    description: stripHtml(String(j.description || '')),
    rawHtml: String(j.description || ''),
  }));
}

export async function fetchSmartRecruitersJobs(company: AlloteMeAtsCompany, timeout = 15000): Promise<AlloteMeRawJob[]> {
  const token = company.token || company.slug;
  const data = await fetchJson<{ content?: Array<Record<string, unknown>> }>(
    `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(token)}/postings?limit=100&offset=0`,
    {},
    timeout,
  );
  return (data.content || []).map((j) => {
    const loc = j.location as { city?: string; country?: string; remote?: boolean } | undefined;
    return {
      externalId: String(j.id),
      title: String(j.name || '').trim() || 'Open Position',
      postedAt: j.releasedDate ? new Date(String(j.releasedDate)) : new Date(),
      applyLink: `https://jobs.smartrecruiters.com/${token}/${j.id}`,
      location: [loc?.city, loc?.country].filter(Boolean).join(', ') || 'Remote',
      workMode: loc?.remote ? 'Remote' : 'On-site',
      jobType: String((j.typeOfEmployment as { label?: string } | undefined)?.label || 'Full-time'),
      department: String((j.department as { label?: string } | undefined)?.label || ''),
      description: '',
    };
  });
}

export async function fetchWorkdayJobs(
  company: AlloteMeAtsCompany,
  timeout = 15000,
  options: { searchText?: string; skipWorkdayDetails?: boolean } = {},
): Promise<AlloteMeRawJob[]> {
  if (!company.apiUrl) throw new Error('Workday requires a valid apiUrl');
  const data = await fetchJson<{ jobPostings?: Array<Record<string, unknown>> }>(
    company.apiUrl,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appliedFacets: {}, limit: 20, offset: 0, searchText: options.searchText || '' }),
    },
    timeout,
  );
  const rawJobs = data.jobPostings || [];
  const baseDetailUrl = company.apiUrl.replace(/\/jobs\/?$/, '');
  const results: AlloteMeRawJob[] = [];
  for (const j of rawJobs) {
    let applyLink = company.boardUrl || '';
    if (j.externalPath) {
      if (applyLink.endsWith('/')) applyLink = applyLink.slice(0, -1);
      applyLink += String(j.externalPath);
    }
    const bullets = Array.isArray(j.bulletFields) ? j.bulletFields.map(String) : [];
    let detailHtml = '';
    if (!options.skipWorkdayDetails && j.externalPath && results.length < 20) {
      try {
        const detail = await fetchJson<{ jobPostingInfo?: { jobDescription?: string } }>(
          `${baseDetailUrl}${j.externalPath}`,
          { headers: { Accept: 'application/json' } },
          5000,
        );
        detailHtml = detail.jobPostingInfo?.jobDescription || '';
      } catch {
        detailHtml = bullets.join('\n');
      }
    } else {
      detailHtml = bullets.join('\n');
    }
    const loc = String(j.locationsText || 'Remote');
    results.push({
      externalId: String(bullets[0] || j.title || Math.random()),
      title: String(j.title || '').trim() || 'Open Position',
      postedAt: new Date(),
      applyLink: applyLink || company.boardUrl || '',
      location: loc,
      workMode: /remote/i.test(loc) ? 'Remote' : 'On-site',
      jobType: String(j.timeType || 'Full-time'),
      department: '',
      description: detailHtml,
      rawHtml: detailHtml,
    });
  }
  return results;
}

export async function fetchRecruiteeJobs(company: AlloteMeAtsCompany, timeout = 15000): Promise<AlloteMeRawJob[]> {
  const token = company.token || company.slug;
  const data = await fetchJson<{ offers?: Array<Record<string, unknown>> }>(
    `https://${encodeURIComponent(token)}.recruitee.com/api/offers/`,
    {},
    timeout,
  );
  return (data.offers || []).map((j) => ({
    externalId: String(j.id),
    title: String(j.title || '').trim() || 'Open Position',
    postedAt: j.created_at ? new Date(String(j.created_at)) : new Date(),
    applyLink: String(j.careers_url || `https://${token}.recruitee.com/o/${j.slug}`),
    location: [j.city, j.country].filter(Boolean).join(', ') || 'Remote',
    workMode: j.remote ? 'Remote' : 'On-site',
    jobType: String(j.employment_type_code || 'Full-time'),
    department: String(j.department || ''),
    description: stripHtml(String(j.description || '')),
    rawHtml: String(j.description || ''),
  }));
}

export async function fetchRipplingJobs(company: AlloteMeAtsCompany, timeout = 15000): Promise<AlloteMeRawJob[]> {
  const token = company.token || company.slug;
  const raw = await fetchJson<Array<Record<string, unknown>>>(
    `https://api.rippling.com/platform/api/ats/v1/board/${encodeURIComponent(token)}/jobs`,
    {},
    timeout,
  );
  return (Array.isArray(raw) ? raw : []).map((j) => {
    const loc = String(j.workLocation || 'Remote');
    return {
      externalId: String(j.id || j.uuid),
      title: String(j.name || '').trim() || 'Open Position',
      postedAt: j.updatedAt ? new Date(String(j.updatedAt)) : new Date(),
      applyLink: String(j.url || `https://ats.rippling.com/${token}/jobs/${j.id}`),
      location: loc,
      workMode: /remote/i.test(loc) ? 'Remote' : 'On-site',
      jobType: 'Full-time',
      department: String((j.department as { name?: string } | undefined)?.name || ''),
      description: stripHtml(String(j.description || '')),
      rawHtml: String(j.description || ''),
    };
  });
}

export async function scrapeJobsForCompanyRaw(
  company: AlloteMeAtsCompany,
  options: { searchText?: string; skipWorkdayDetails?: boolean } = {},
): Promise<AlloteMeRawJob[]> {
  const platform = (company.platform || '').toLowerCase().trim();
  switch (platform) {
    case 'greenhouse': return fetchGreenhouseJobs(company);
    case 'ashby': return fetchAshbyJobs(company);
    case 'lever': return fetchLeverJobs(company);
    case 'workable': return fetchWorkableJobs(company);
    case 'smartrecruiters': return fetchSmartRecruitersJobs(company);
    case 'workday': return fetchWorkdayJobs(company, 15000, options);
    case 'recruitee': return fetchRecruiteeJobs(company);
    case 'rippling': return fetchRipplingJobs(company);
    default:
      if (company.apiUrl?.includes('greenhouse.io')) return fetchGreenhouseJobs(company);
      if (company.apiUrl?.includes('ashbyhq.com')) return fetchAshbyJobs(company);
      if (company.apiUrl?.includes('lever.co')) return fetchLeverJobs(company);
      if (company.apiUrl?.includes('workable.com')) return fetchWorkableJobs(company);
      throw new Error(`Unsupported or unconfigured ATS platform: ${platform || 'unknown'}`);
  }
}

export interface MatchedAtsApplyLink {
  applyLink: string;
  platform: string;
  matchedTitle: string;
  matchedLocation: string;
}

/**
 * Exact 1:1 port of AlloteMeTech's `findMatchingAtsApplyLink` with an injected
 * `findCompaniesBySlugs` callback so it works with Supabase or Firestore.
 */
export async function findMatchingAtsApplyLink(
  companyName: string,
  title: string,
  location = '',
  atsCache: Map<string, unknown> = new Map(),
  findCompaniesBySlugs: (slugs: string[]) => Promise<AlloteMeAtsCompany[]>,
  scrapeFn: typeof scrapeJobsForCompanyRaw = scrapeJobsForCompanyRaw,
): Promise<MatchedAtsApplyLink | null> {
  if (!companyName || !title) return null;

  const rawSlug = companyName.toLowerCase().replace(/[^a-z0-9]/g, '');
  const baseSlug = normalizeCompanyKey(companyName);
  const rawHyphenSlug = toHyphenSlug(companyName);
  const baseHyphenSlug = toHyphenSlug(
    companyName.replace(/\b(?:in india|india|inc\.?|llc|ltd\.?|pvt\.?\s*ltd\.?|private limited|corp\.?|corporation|limited)\b/gi, ' '),
  );
  const candidateSlugs = Array.from(new Set([rawSlug, baseSlug, rawHyphenSlug, baseHyphenSlug].filter((s) => s && s.length >= 2)));
  if (candidateSlugs.length === 0) return null;

  const cacheCompanyKey = `co:${rawSlug}`;
  let atsCompanies = atsCache.get(cacheCompanyKey) as AlloteMeAtsCompany[] | undefined;
  if (atsCompanies === undefined) {
    atsCompanies = await findCompaniesBySlugs(candidateSlugs);
    atsCache.set(cacheCompanyKey, atsCompanies);
  }
  if (!atsCompanies || atsCompanies.length === 0) return null;

  const targetTokens = tokenizeTitle(title);
  if (targetTokens.length === 0) return null;
  const normalizedTarget = targetTokens.join(' ');
  const targetLocTokens = new Set(extractLocationTokens(location));

  let bestMatch: MatchedAtsApplyLink | null = null;
  let bestScore = 0;

  for (const co of atsCompanies) {
    const jobsCacheKey = `jobs:${co._id}:${co.platform === 'workday' ? normalizedTarget : 'all'}`;
    let rawJobs = atsCache.get(jobsCacheKey) as AlloteMeRawJob[] | null | undefined;
    if (rawJobs === undefined) {
      try {
        rawJobs = await scrapeFn(co, {
          skipWorkdayDetails: true,
          searchText: co.platform === 'workday' ? targetTokens.slice(0, 4).join(' ') : '',
        });
      } catch {
        rawJobs = null;
      }
      atsCache.set(jobsCacheKey, rawJobs);
    }
    if (!Array.isArray(rawJobs) || rawJobs.length === 0) continue;

    for (const rj of rawJobs) {
      if (!rj.applyLink || !rj.title) continue;
      const candTokens = tokenizeTitle(rj.title);
      if (candTokens.length === 0) continue;

      const normalizedCand = candTokens.join(' ');
      let titleScore = 0;
      if (normalizedCand === normalizedTarget) {
        titleScore = 1.0;
      } else {
        const candSet = new Set(candTokens);
        const intersection = targetTokens.filter((t) => candSet.has(t));
        const containment = intersection.length / targetTokens.length;
        const jaccard = intersection.length / (new Set([...targetTokens, ...candTokens]).size || 1);
        // Prevent generic single-word titles like "Intern" from falsely matching unrelated roles
        if (targetTokens.length < 2 && containment < 1) continue;
        titleScore = containment * 0.65 + jaccard * 0.35;
      }

      if (titleScore < 0.72) continue;

      let locBonus = 0;
      if (targetLocTokens.size > 0 && rj.location) {
        const candLocTokens = extractLocationTokens(rj.location);
        if (candLocTokens.some((w) => targetLocTokens.has(w))) locBonus = 0.15;
      }

      if (targetTokens.length === 1 && locBonus === 0 && titleScore < 1.0) continue;
      if (targetTokens.length === 1 && targetTokens[0] === 'intern' && locBonus === 0) continue;

      const totalScore = titleScore + locBonus;
      if (totalScore > bestScore && (titleScore >= 0.85 || (titleScore >= 0.72 && locBonus > 0))) {
        bestScore = totalScore;
        bestMatch = {
          applyLink: rj.applyLink,
          platform: co.platform,
          matchedTitle: rj.title,
          matchedLocation: rj.location,
        };
      }
    }
  }

  return bestMatch;
}
