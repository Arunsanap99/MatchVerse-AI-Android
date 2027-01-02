import type { RawJobCandidate } from '../types.js';

const DEFAULT_HEADERS = {
  'User-Agent': 'MatchVerse-JobIngest/0.1 (+https://matchverse.app)',
  Accept: 'application/json',
};

async function fetchJson<T>(url: string, timeoutMs = 15_000): Promise<T> {
  const res = await fetch(url, {
    headers: DEFAULT_HEADERS,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} fetching ${url}`);
  }
  return (await res.json()) as T;
}

async function fetchText(url: string, timeoutMs = 15_000): Promise<string> {
  const res = await fetch(url, {
    headers: { ...DEFAULT_HEADERS, Accept: 'application/rss+xml, application/xml, text/xml' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} fetching ${url}`);
  }
  return res.text();
}

function extractXmlTag(block: string, tag: string): string | null {
  const re = new RegExp(`<${tag}[^>]*>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?<\\/${tag}>`, 'i');
  const match = block.match(re);
  return match ? match[1].trim() : null;
}

function parseRssItems(xml: string, sourceId: string, maxItems = 200): RawJobCandidate[] {
  const items = xml.match(/<item\b[\s\S]*?<\/item>/gi) ?? [];
  return items.slice(0, maxItems).map((item) => {
    const rawTitle = extractXmlTag(item, 'title') ?? '';
    const link = extractXmlTag(item, 'link');
    const pubDate = extractXmlTag(item, 'pubDate');
    const description = extractXmlTag(item, 'description');
    const guid = extractXmlTag(item, 'guid') ?? link ?? undefined;

    // Many RSS job feeds format title as "Company: Role" or "Role at Company"
    let companyName = sourceId;
    let title = rawTitle;
    if (rawTitle.includes(': ')) {
      const idx = rawTitle.indexOf(': ');
      companyName = rawTitle.slice(0, idx).trim();
      title = rawTitle.slice(idx + 2).trim();
    } else if (/ at /i.test(rawTitle)) {
      const idx = rawTitle.search(/ at /i);
      title = rawTitle.slice(0, idx).trim();
      companyName = rawTitle.slice(idx + 4).trim();
    }

    return {
      sourceId,
      externalId: guid,
      companyName,
      title,
      location: 'Remote',
      remote: true,
      descriptionText: description,
      applyUrl: link,
      postedAt: pubDate,
    };
  });
}

export async function fetchRemotive(): Promise<RawJobCandidate[]> {
  const data = await fetchJson<{ jobs?: Array<Record<string, unknown>> }>(
    'https://remotive.com/api/remote-jobs?limit=250'
  );
  return (data.jobs ?? []).map((j) => ({
    sourceId: 'remotive',
    externalId: String(j.id ?? ''),
    companyName: String(j.company_name ?? ''),
    title: String(j.title ?? ''),
    location: String(j.candidate_required_location ?? 'Remote'),
    remote: true,
    employmentType: typeof j.job_type === 'string' ? j.job_type : null,
    salaryText: typeof j.salary === 'string' && j.salary ? j.salary : null,
    descriptionText: typeof j.description === 'string' ? j.description : null,
    applyUrl: typeof j.url === 'string' ? j.url : null,
    skills: Array.isArray(j.tags) ? j.tags.map(String) : [],
    postedAt: typeof j.publication_date === 'string' ? j.publication_date : null,
  }));
}

export async function fetchArbeitnow(): Promise<RawJobCandidate[]> {
  const data = await fetchJson<{ data?: Array<Record<string, unknown>> }>(
    'https://www.arbeitnow.com/api/job-board-api'
  );
  return (data.data ?? []).map((j) => ({
    sourceId: 'arbeitnow',
    externalId: String(j.slug ?? ''),
    companyName: String(j.company_name ?? ''),
    title: String(j.title ?? ''),
    location: typeof j.location === 'string' ? j.location : null,
    remote: Boolean(j.remote),
    employmentType: Array.isArray(j.job_types) ? j.job_types.map(String).join(', ') : null,
    descriptionText: typeof j.description === 'string' ? j.description : null,
    applyUrl: typeof j.url === 'string' ? j.url : null,
    skills: Array.isArray(j.tags) ? j.tags.map(String) : [],
    postedAt:
      typeof j.created_at === 'number' ? new Date(j.created_at * 1000).toISOString() : null,
  }));
}

export async function fetchHimalayas(): Promise<RawJobCandidate[]> {
  const collected: RawJobCandidate[] = [];
  const seen = new Set<string>();
  for (let offset = 0; offset < 400; offset += 20) {
    let data: { jobs?: Array<Record<string, unknown>> };
    try {
      data = await fetchJson<{ jobs?: Array<Record<string, unknown>> }>(
        `https://himalayas.app/jobs/api?limit=20&offset=${offset}`,
        12_000,
      );
    } catch (err) {
      // Preserve already-fetched valid pages instead of discarding hundreds of jobs on a late-page timeout.
      if (collected.length > 0) break;
      throw err;
    }
    const batch = data.jobs ?? [];
    if (!batch.length) break;
    for (const j of batch) {
      const id = String(j.guid ?? j.applicationLink ?? '');
      if (id && seen.has(id)) continue;
      if (id) seen.add(id);
      collected.push({
        sourceId: 'himalayas',
        externalId: id,
        companyName: String(j.companyName ?? ''),
        title: String(j.title ?? ''),
        location:
          Array.isArray(j.locationRestrictions) && j.locationRestrictions.length > 0
            ? j.locationRestrictions.map(String).join(', ')
            : 'Remote Worldwide',
        remote: true,
        employmentType: typeof j.employmentType === 'string' ? j.employmentType : null,
        experienceLevel: Array.isArray(j.seniority) ? j.seniority.map(String).join(', ') : null,
        salaryText:
          j.minSalary || j.maxSalary
            ? `${j.currency ?? ''}${j.minSalary ?? ''}-${j.maxSalary ?? ''}`.trim()
            : null,
        descriptionText: typeof j.description === 'string' ? j.description : null,
        applyUrl: typeof j.applicationLink === 'string' ? j.applicationLink : null,
        skills: Array.isArray(j.categories) ? j.categories.map(String) : [],
        postedAt:
          typeof j.pubDate === 'number' ? new Date(j.pubDate * 1000).toISOString() : null,
        expiresAt:
          typeof j.expiryDate === 'number' ? new Date(j.expiryDate * 1000).toISOString() : null,
      });
    }
    if (batch.length < 20) break;
  }
  return collected;
}

export async function fetchHackerNewsWhoIsHiring(): Promise<RawJobCandidate[]> {
  const storyRes = await fetchJson<{ hits?: Array<{ objectID?: string; title?: string }> }>(
    'https://hn.algolia.com/api/v1/search_by_date?query=Who+is+hiring&tags=story,author_whoishiring&hitsPerPage=3',
  );
  const thread = (storyRes.hits ?? []).find((h) => /who is hiring/i.test(h.title ?? ''));
  if (!thread?.objectID) return [];
  const commentsRes = await fetchJson<{
    hits?: Array<{ objectID?: string; comment_text?: string; created_at?: string }>;
  }>(
    `https://hn.algolia.com/api/v1/search_by_date?tags=comment,story_${encodeURIComponent(
      thread.objectID,
    )}&hitsPerPage=50`,
  );
  const results: RawJobCandidate[] = [];
  for (const c of commentsRes.hits ?? []) {
    const raw = (c.comment_text ?? '').replace(/<p>/gi, '\n').replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&#x2F;/g, '/').replace(/&amp;/g, '&').trim();
    if (!raw || !raw.includes('|')) continue;
    const header = raw.split(/\n/)[0] ?? raw.slice(0, 180);
    const parts = header.split('|').map((p) => p.trim()).filter(Boolean);
    const companyName = (parts[0] ?? '').slice(0, 80);
    const title = (parts[1] ?? '').slice(0, 120);
    const location = (parts[2] ?? 'Remote').slice(0, 100);
    const urlMatch = raw.match(/https?:\/\/[^\s<>"')]+/i);
    if (!companyName || title.length < 3 || !urlMatch) continue;
    results.push({
      sourceId: 'hackernews',
      externalId: String(c.objectID ?? ''),
      companyName,
      title,
      location,
      remote: /remote/i.test(header),
      descriptionText: raw.slice(0, 6000),
      applyUrl: urlMatch[0],
      postedAt: typeof c.created_at === 'string' ? c.created_at : null,
    });
  }
  return results;
}

export async function fetchHimalayasSearch(): Promise<RawJobCandidate[]> {
  const data = await fetchJson<{ jobs?: Array<Record<string, unknown>> }>(
    'https://himalayas.app/jobs/api/search?q=engineer&limit=20',
  );
  return (data.jobs ?? []).map((j) => ({
    sourceId: 'himalayas_search',
    externalId: String(j.guid ?? j.applicationLink ?? ''),
    companyName: String(j.companyName ?? ''),
    title: String(j.title ?? ''),
    location:
      Array.isArray(j.locationRestrictions) && j.locationRestrictions.length > 0
        ? j.locationRestrictions.map(String).join(', ')
        : 'Remote Worldwide',
    remote: true,
    employmentType: typeof j.employmentType === 'string' ? j.employmentType : null,
    experienceLevel: Array.isArray(j.seniority) ? j.seniority.map(String).join(', ') : null,
    salaryText:
      j.minSalary || j.maxSalary
        ? `${j.currency ?? ''}${j.minSalary ?? ''}-${j.maxSalary ?? ''}`.trim()
        : null,
    descriptionText: typeof j.description === 'string' ? j.description : null,
    applyUrl: typeof j.applicationLink === 'string' ? j.applicationLink : null,
    skills: Array.isArray(j.categories) ? j.categories.map(String) : [],
    postedAt:
      typeof j.pubDate === 'number' ? new Date(j.pubDate * 1000).toISOString() : null,
    expiresAt:
      typeof j.expiryDate === 'number' ? new Date(j.expiryDate * 1000).toISOString() : null,
  }));
}

export async function fetchJobspresso(): Promise<RawJobCandidate[]> {
  const xml = await fetchText('https://jobspresso.co/feed/?post_type=job_listing');
  return parseRssItems(xml, 'jobspresso');
}

export async function fetchNoDesk(): Promise<RawJobCandidate[]> {
  const xml = await fetchText('https://nodesk.co/remote-jobs/index.xml');
  return parseRssItems(xml, 'nodesk');
}

export async function fetchJobicy(): Promise<RawJobCandidate[]> {
  const data = await fetchJson<{ jobs?: Array<Record<string, unknown>> }>(
    'https://jobicy.com/api/v2/remote-jobs?count=50'
  );
  return (data.jobs ?? []).map((j) => ({
    sourceId: 'jobicy',
    externalId: String(j.id ?? ''),
    companyName: String(j.companyName ?? ''),
    title: String(j.jobTitle ?? ''),
    location: typeof j.jobGeo === 'string' ? j.jobGeo : 'Remote',
    remote: true,
    employmentType: Array.isArray(j.jobType) ? j.jobType.map(String).join(', ') : null,
    experienceLevel: typeof j.jobLevel === 'string' ? j.jobLevel : null,
    salaryText:
      j.annualSalaryMin || j.annualSalaryMax
        ? `${j.salaryCurrency ?? ''}${j.annualSalaryMin ?? ''}-${j.annualSalaryMax ?? ''}`.trim()
        : null,
    descriptionText: typeof j.jobDescription === 'string' ? j.jobDescription : null,
    applyUrl: typeof j.url === 'string' ? j.url : null,
    skills: Array.isArray(j.jobIndustry) ? j.jobIndustry.map(String) : [],
    postedAt: typeof j.pubDate === 'string' ? j.pubDate : null,
  }));
}

export async function fetchRemoteOk(): Promise<RawJobCandidate[]> {
  const data = await fetchJson<Array<Record<string, unknown>>>('https://remoteok.com/api');
  return (Array.isArray(data) ? data : [])
    .filter((j) => j && typeof j.position === 'string' && typeof j.company === 'string')
    .slice(0, 150)
    .map((j) => ({
      sourceId: 'remoteok',
      externalId: String(j.id ?? ''),
      companyName: String(j.company ?? ''),
      title: String(j.position ?? ''),
      location: typeof j.location === 'string' && j.location ? j.location : 'Remote',
      remote: true,
      salaryText:
        j.salary_min || j.salary_max ? `$${j.salary_min ?? ''}-$${j.salary_max ?? ''}` : null,
      descriptionText: typeof j.description === 'string' ? j.description : null,
      applyUrl: typeof j.apply_url === 'string' ? j.apply_url : typeof j.url === 'string' ? j.url : null,
      skills: Array.isArray(j.tags) ? j.tags.map(String) : [],
      postedAt: typeof j.date === 'string' ? j.date : null,
    }));
}

export async function fetchWeWorkRemotely(): Promise<RawJobCandidate[]> {
  const xml = await fetchText('https://weworkremotely.com/remote-jobs.rss');
  return parseRssItems(xml, 'weworkremotely');
}

export async function fetchWorkingNomads(): Promise<RawJobCandidate[]> {
  const data = await fetchJson<Array<Record<string, unknown>>>(
    'https://www.workingnomads.com/api/exposed_jobs/'
  );
  return (Array.isArray(data) ? data : []).slice(0, 150).map((j) => ({
    sourceId: 'workingnomads',
    externalId: String(j.id ?? j.url ?? ''),
    companyName: String(j.company_name ?? ''),
    title: String(j.title ?? ''),
    location: typeof j.location === 'string' && j.location ? j.location : 'Remote',
    remote: true,
    descriptionText: typeof j.description === 'string' ? j.description : null,
    applyUrl: typeof j.url === 'string' ? j.url : null,
    skills: typeof j.tags === 'string' ? j.tags.split(',').map((t) => t.trim()).filter(Boolean) : [],
    postedAt: typeof j.pub_date === 'string' ? j.pub_date : null,
  }));
}

export async function fetchCryptoJobsList(): Promise<RawJobCandidate[]> {
  const xml = await fetchText('https://cryptojobslist.com/jobs.rss?jobLocation=Remote');
  return parseRssItems(xml, 'cryptojobslist');
}

export async function fetchJobTechSweden(): Promise<RawJobCandidate[]> {
  const data = await fetchJson<{ hits?: Array<Record<string, unknown>> }>(
    'https://jobsearch.api.jobtechdev.se/search?limit=50'
  );
  return (data.hits ?? []).map((j) => {
    const employer = j.employer as { name?: string; url?: string } | undefined;
    const addr = j.workplace_address as { municipality?: string; country?: string } | undefined;
    const desc = j.description as { text?: string } | undefined;
    const details = j.application_details as { url?: string } | undefined;
    return {
      sourceId: 'jobtech_sweden',
      externalId: String(j.id ?? ''),
      companyName: employer?.name ?? '',
      companyWebsiteUrl: employer?.url,
      title: String(j.headline ?? ''),
      location: [addr?.municipality, addr?.country].filter(Boolean).join(', ') || 'Sweden',
      country: addr?.country ?? 'Sweden',
      remote: false,
      descriptionText: desc?.text ?? null,
      applyUrl: details?.url ?? (typeof j.webpage_url === 'string' ? j.webpage_url : null),
      postedAt: typeof j.publication_date === 'string' ? j.publication_date : null,
      expiresAt: typeof j.application_deadline === 'string' ? j.application_deadline : null,
    };
  });
}

export function parseCanadaAtom(xml:string):RawJobCandidate[] {
  const jobs:RawJobCandidate[]=[];
  for(const [block] of xml.matchAll(/<entry>[\s\S]*?<\/entry>/g)){
    const link=/href="(https:\/\/www\.jobbank\.gc\.ca\/jobsearch\/jobposting\/(\d+))"/.exec(block);
    const title=/<title[^>]*><!\[CDATA\[([^\]]+)\]\]><\/title>/.exec(block)?.[1]?.trim();
    const companyName=/Employer:<\/strong>\s*([^<\]]+)/i.exec(block)?.[1]?.trim();
    if(!link||!companyName||!title)continue;
    jobs.push({sourceId:'jobbank_canada',externalId:link[2],title,companyName,applyUrl:link[1],
      location:/Location:<\/strong>\s*([^<\]]+)/i.exec(block)?.[1]?.trim(),country:'Canada',
      postedAt:/<updated>([^<]+)<\/updated>/.exec(block)?.[1]});
  }
  if(!jobs.length)throw Error('Empty or invalid Job Bank Atom response');
  return jobs;
}
export async function fetchCanadaAtom(){
  let lastStatus = 0;
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch('https://www.jobbank.gc.ca/jobsearch/feed/jobSearchRSSfeed?sort=M', {
      redirect: 'error',
      headers: { Accept: 'application/atom+xml', 'User-Agent': 'MatchVerse-Bot/0.1' },
      signal: AbortSignal.timeout(25000),
    });
    if (res.ok) return parseCanadaAtom(await res.text());
    lastStatus = res.status;
    if (![429, 502, 503, 504].includes(res.status) || attempt === 1) break;
    await new Promise((r) => setTimeout(r, 1500));
  }
  throw Error('HTTP ' + lastStatus + ' fetching Job Bank feed');
}
