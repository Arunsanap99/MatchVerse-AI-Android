import { keys } from '../credentials.js';
import type { RawJobCandidate } from '../types.js';

const HEADERS = {
  'User-Agent': 'MatchVerse-JobIngest/0.1 (+https://matchverse.app)',
  Accept: 'application/json',
};

export const API_KEY_SOURCE_IDS = [
  'adzuna',
  'jooble',
  'themuse',
  'usajobs',
  'reed',
  'findwork',
  'careerjet',
] as const;

export type ApiKeySourceId = (typeof API_KEY_SOURCE_IDS)[number];

export async function fetchApiKeySource(sourceId: ApiKeySourceId): Promise<RawJobCandidate[]> {
  const creds = await keys(sourceId);
  const get = (name: string) => (creds[name] || process.env[name] || '').trim();

  if (sourceId === 'adzuna') {
    const appId = get('ADZUNA_APP_ID');
    const appKey = get('ADZUNA_APP_KEY');
    if (!appId || !appKey) throw new Error('Missing ADZUNA_APP_ID or ADZUNA_APP_KEY');
    const url = `https://api.adzuna.com/v1/api/jobs/in/search/1?app_id=${encodeURIComponent(appId)}&app_key=${encodeURIComponent(appKey)}&results_per_page=30&what=software`;
    const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`Adzuna HTTP ${res.status}`);
    const data = (await res.json()) as { results?: Array<Record<string, any>> };
    return (data.results ?? []).map((j) => ({
      sourceId,
      externalId: String(j.id ?? ''),
      companyName: String(j.company?.display_name ?? ''),
      title: String(j.title ?? ''),
      location: j.location?.display_name ?? 'India',
      country: 'India',
      salaryText: j.salary_min || j.salary_max ? `${j.salary_min ?? ''}-${j.salary_max ?? ''}` : null,
      descriptionText: typeof j.description === 'string' ? j.description : null,
      applyUrl: typeof j.redirect_url === 'string' ? j.redirect_url : null,
      postedAt: typeof j.created === 'string' ? j.created : null,
    }));
  }

  if (sourceId === 'jooble') {
    const apiKey = get('JOOBLE_API_KEY');
    if (!apiKey) throw new Error('Missing JOOBLE_API_KEY');
    const res = await fetch(`https://jooble.org/api/${encodeURIComponent(apiKey)}`, {
      method: 'POST',
      headers: { ...HEADERS, 'Content-Type': 'application/json' },
      body: JSON.stringify({ keywords: 'software engineer fresher intern', location: 'India' }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`Jooble HTTP ${res.status}`);
    const data = (await res.json()) as { jobs?: Array<Record<string, any>> };
    return (data.jobs ?? []).map((j) => ({
      sourceId,
      externalId: String(j.id ?? j.link ?? ''),
      companyName: String(j.company ?? ''),
      title: String(j.title ?? ''),
      location: typeof j.location === 'string' ? j.location : 'India',
      salaryText: typeof j.salary === 'string' && j.salary ? j.salary : null,
      descriptionText: typeof j.snippet === 'string' ? j.snippet : null,
      applyUrl: typeof j.link === 'string' ? j.link : null,
      postedAt: typeof j.updated === 'string' ? j.updated : null,
    }));
  }

  if (sourceId === 'themuse') {
    const apiKey = get('THE_MUSE_API_KEY');
    if (!apiKey) throw new Error('Missing THE_MUSE_API_KEY');
    const url = `https://www.themuse.com/api/public/jobs?page=1&api_key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`TheMuse HTTP ${res.status}`);
    const data = (await res.json()) as { results?: Array<Record<string, any>> };
    return (data.results ?? []).map((j) => ({
      sourceId,
      externalId: String(j.id ?? ''),
      companyName: String(j.company?.name ?? ''),
      title: String(j.name ?? ''),
      location: Array.isArray(j.locations) ? j.locations.map((l: any) => l.name).filter(Boolean).join(', ') : null,
      descriptionText: typeof j.contents === 'string' ? j.contents : null,
      applyUrl: typeof j.refs?.landing_page === 'string' ? j.refs.landing_page : null,
      postedAt: typeof j.publication_date === 'string' ? j.publication_date : null,
    }));
  }

  if (sourceId === 'usajobs') {
    const apiKey = get('USAJOBS_API_KEY');
    if (!apiKey) throw new Error('Missing USAJOBS_API_KEY');
    const userAgent = get('USAJOBS_USER_AGENT') || 'matchverseai.support@gmail.com';
    const res = await fetch('https://data.usajobs.gov/api/Search?ResultsPerPage=25&Keyword=software', {
      headers: {
        ...HEADERS,
        'Authorization-Key': apiKey,
        'User-Agent': userAgent,
        Host: 'data.usajobs.gov',
      },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`USAJOBS HTTP ${res.status}`);
    const data = (await res.json()) as { SearchResult?: { SearchResultItems?: Array<any> } };
    return (data.SearchResult?.SearchResultItems ?? []).map((item) => {
      const d = item.MatchedObjectDescriptor ?? {};
      return {
        sourceId,
        externalId: String(item.MatchedObjectId ?? ''),
        companyName: String(d.OrganizationName ?? ''),
        title: String(d.PositionTitle ?? ''),
        location: Array.isArray(d.PositionLocation) ? d.PositionLocation[0]?.LocationName ?? null : null,
        applyUrl: typeof d.PositionURI === 'string' ? d.PositionURI : null,
        postedAt: typeof d.PublicationStartDate === 'string' ? d.PublicationStartDate : null,
        expiresAt: typeof d.ApplicationCloseDate === 'string' ? d.ApplicationCloseDate : null,
      };
    });
  }

  if (sourceId === 'reed') {
    const apiKey = get('REED_API_KEY');
    if (!apiKey) throw new Error('Missing REED_API_KEY');
    const auth = Buffer.from(`${apiKey}:`).toString('base64');
    const res = await fetch('https://www.reed.co.uk/api/1.0/search?keywords=software&resultsToTake=25', {
      headers: { ...HEADERS, Authorization: `Basic ${auth}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`Reed HTTP ${res.status}`);
    const data = (await res.json()) as { results?: Array<Record<string, any>> };
    return (data.results ?? []).map((j) => ({
      sourceId,
      externalId: String(j.jobId ?? ''),
      companyName: String(j.employerName ?? ''),
      title: String(j.jobTitle ?? ''),
      location: typeof j.locationName === 'string' ? j.locationName : null,
      salaryText: j.minimumSalary || j.maximumSalary ? `${j.currency ?? 'GBP'} ${j.minimumSalary ?? ''}-${j.maximumSalary ?? ''}` : null,
      descriptionText: typeof j.jobDescription === 'string' ? j.jobDescription : null,
      applyUrl: typeof j.jobUrl === 'string' ? j.jobUrl : null,
      postedAt: typeof j.date === 'string' ? j.date : null,
      expiresAt: typeof j.expirationDate === 'string' ? j.expirationDate : null,
    }));
  }

  if (sourceId === 'findwork') {
    const apiKey = get('FINDWORK_API_KEY');
    if (!apiKey) throw new Error('Missing FINDWORK_API_KEY');
    const res = await fetch('https://findwork.dev/api/jobs/?search=software', {
      headers: { ...HEADERS, Authorization: `Token ${apiKey}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`Findwork HTTP ${res.status}`);
    const data = (await res.json()) as { results?: Array<Record<string, any>> };
    return (data.results ?? []).map((j) => ({
      sourceId,
      externalId: String(j.id ?? ''),
      companyName: String(j.company_name ?? ''),
      title: String(j.role ?? ''),
      location: typeof j.location === 'string' ? j.location : 'Remote',
      remote: Boolean(j.remote),
      skills: Array.isArray(j.keywords) ? j.keywords.map(String) : [],
      descriptionText: typeof j.text === 'string' ? j.text : null,
      applyUrl: typeof j.url === 'string' ? j.url : null,
      postedAt: typeof j.date_posted === 'string' ? j.date_posted : null,
    }));
  }

  if (sourceId === 'careerjet') {
    const apiKey = get('CAREERJET_API_KEY');
    if (!apiKey) throw new Error('Missing CAREERJET_API_KEY');
    const url = `http://public.api.careerjet.net/search?locale_code=en_IN&keywords=software&affid=${encodeURIComponent(apiKey)}&user_ip=127.0.0.1&user_agent=MatchVerse`;
    const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`Careerjet HTTP ${res.status}`);
    const data = (await res.json()) as { jobs?: Array<Record<string, any>> };
    return (data.jobs ?? []).map((j) => ({
      sourceId,
      externalId: String(j.url ?? ''),
      companyName: String(j.company ?? ''),
      title: String(j.title ?? ''),
      location: typeof j.locations === 'string' ? j.locations : 'India',
      salaryText: typeof j.salary === 'string' && j.salary ? j.salary : null,
      descriptionText: typeof j.description === 'string' ? j.description : null,
      applyUrl: typeof j.url === 'string' ? j.url : null,
      postedAt: typeof j.date === 'string' ? j.date : null,
    }));
  }

  throw new Error(`Unsupported API-key source: ${sourceId}`);
}
