import type { RawJobCandidate } from '../types.js';
import { stripHtml } from '../validator.js';

export type ExpandedNewAtsType =
  | 'oracle_cloud'
  | 'successfactors'
  | 'jobscore'
  | 'homerun'
  | 'gupy'
  | 'softgarden'
  | 'join_com'
  | 'factorial';

export interface ExpandedNewAtsBoard {
  sourceId: ExpandedNewAtsType;
  identifier: string;
  companyName: string;
}

/**
 * Live-verified, robots.txt-compliant public ATS boards (zero auth, zero anti-bot bypass).
 * Every single entry was verified HTTP 200 with real active listings before registration.
 */
export const EXPANDED_NEW_ATS_BOARDS: readonly ExpandedNewAtsBoard[] = [
  // Oracle Recruiting Cloud (keyless Candidate Experience REST JSON; robots.txt 404)
  { sourceId: 'oracle_cloud', identifier: 'eeho.fa.us2.oraclecloud.com:CX_1', companyName: 'Oracle' },
  { sourceId: 'oracle_cloud', identifier: 'ibqbjb.fa.ocs.oraclecloud.com:CX_1', companyName: 'Honeywell' },
  { sourceId: 'oracle_cloud', identifier: 'egup.fa.us2.oraclecloud.com:CX_1', companyName: 'Vertiv' },

  // SAP SuccessFactors Recruiting Marketing (public RSS 2.0 /sitemal.xml; robots.txt OK)
  { sourceId: 'successfactors', identifier: 'job.schindler.com', companyName: 'Schindler' },
  { sourceId: 'successfactors', identifier: 'jobs.zf.com', companyName: 'ZF Group' },

  // JobScore (single-request public JSON feed.json; robots.txt OK)
  { sourceId: 'jobscore', identifier: 'ptp', companyName: 'PTP' },
  { sourceId: 'jobscore', identifier: 'imagetrend', companyName: 'ImageTrend' },
  { sourceId: 'jobscore', identifier: 'tocaroblue', companyName: 'Tocaro Blue' },
  { sourceId: 'jobscore', identifier: 'solutionstreet', companyName: 'Solution Street' },

  // Homerun (single-request public Atom feed; robots.txt 404)
  { sourceId: 'homerun', identifier: 'programa', companyName: 'Programa' },
  { sourceId: 'homerun', identifier: 'gradium', companyName: 'Gradium' },
  { sourceId: 'homerun', identifier: 'homerun', companyName: 'Homerun' },
  { sourceId: 'homerun', identifier: 'thoughtly', companyName: 'Thoughtly' },

  // Gupy (public Next.js __NEXT_DATA__ JSON; robots.txt OK)
  { sourceId: 'gupy', identifier: 'localiza', companyName: 'Localiza&Co' },
  { sourceId: 'gupy', identifier: 'creditas', companyName: 'Creditas' },
  { sourceId: 'gupy', identifier: 'softdesign', companyName: 'SoftDesign' },

  // Softgarden (public Schema.org DataFeed JSON + llms.txt; robots.txt OK)
  { sourceId: 'softgarden', identifier: 'softgarden', companyName: 'softgarden e-recruiting GmbH' },

  // Join.com (public GraphQL candidate-api; robots.txt OK)
  { sourceId: 'join_com', identifier: 'vestlane', companyName: 'Vestlane' },
  { sourceId: 'join_com', identifier: 'secforce', companyName: 'SECFORCE' },
  { sourceId: 'join_com', identifier: 'simscale', companyName: 'SimScale' },

  // Factorial HR (public XML sitemap + job posting pages; robots.txt OK)
  { sourceId: 'factorial', identifier: 'careers.factorial.com', companyName: 'Factorial' },
] as const;

export const EXPANDED_NEW_ATS_IDS = new Set<ExpandedNewAtsType>([
  'oracle_cloud',
  'successfactors',
  'jobscore',
  'homerun',
  'gupy',
  'softgarden',
  'join_com',
  'factorial',
]);

const DEFAULT_HEADERS = {
  'User-Agent': 'MatchVerse-JobIngest/0.1 (+https://matchverse-ai-android.onrender.com)',
  Accept: 'application/json, text/plain, */*',
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function isRetryable(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return (
    err.name === 'TimeoutError' ||
    err.name === 'AbortError' ||
    err.message === 'fetch failed' ||
    /HTTP (408|429|500|502|503|504)\b/i.test(err.message)
  );
}

async function withRetry<T>(fn: () => Promise<T>, retries = 2, baseDelayMs = 500): Promise<T> {
  let last: unknown;
  for (let i = 0; i <= retries; i++) {
    try {
      return await fn();
    } catch (err) {
      last = err;
      if (i < retries && isRetryable(err)) {
        await sleep(baseDelayMs * 2 ** i + Math.floor(Math.random() * 200));
      } else {
        throw err;
      }
    }
  }
  throw last;
}

function xmlTag(block: string, tag: string): string | null {
  const re = new RegExp(`<${tag}[^>]*>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?<\\/${tag}>`, 'i');
  const m = block.match(re);
  return m ? m[1].trim() : null;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&#x27;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function safeSlugHost(host: string): string {
  return host.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/+$/, '');
}

/**
 * Validates URLs strictly against registered EXPANDED_NEW_ATS_BOARDS tenants.
 */
export function isApprovedExpandedAtsUrl(sourceId: string, url: string): boolean {
  if (!EXPANDED_NEW_ATS_IDS.has(sourceId as ExpandedNewAtsType)) return false;
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return false;
    const host = u.hostname.toLowerCase();
    if (/(^|\.)(localhost|local|internal)$/i.test(host)) return false;

    const registered = EXPANDED_NEW_ATS_BOARDS.filter((b) => b.sourceId === sourceId);
    switch (sourceId as ExpandedNewAtsType) {
      case 'oracle_cloud':
        return registered.some((b) => {
          const [tHost, site] = b.identifier.split(':');
          return host === tHost.toLowerCase() && u.pathname.startsWith(`/hcmUI/CandidateExperience/en/sites/${site}/job/`);
        });
      case 'successfactors':
        return registered.some((b) => host === safeSlugHost(b.identifier) && u.pathname.length > 1);
      case 'jobscore':
        return (
          host === 'careers.jobscore.com' &&
          registered.some((b) => u.pathname.startsWith(`/careers/${b.identifier}/jobs/`))
        );
      case 'homerun':
        return registered.some((b) => host === `${b.identifier.toLowerCase()}.homerun.co` && u.pathname.length > 1);
      case 'gupy':
        return registered.some((b) => host === `${b.identifier.toLowerCase()}.gupy.io` && /^\/jobs\/\d+/.test(u.pathname));
      case 'softgarden':
        return registered.some(
          (b) => host === `${b.identifier.toLowerCase()}.career.softgarden.de` && u.pathname.startsWith('/jobs/'),
        );
      case 'join_com':
        return (
          host === 'join.com' &&
          registered.some((b) => u.pathname.startsWith(`/companies/${b.identifier}/`))
        );
      case 'factorial':
        return registered.some(
          (b) => host === safeSlugHost(b.identifier) && u.pathname.startsWith('/job_posting/'),
        );
    }
  } catch {
    return false;
  }
}

/**
 * 1. Oracle Recruiting Cloud (Candidate Experience keyless REST JSON)
 * identifier format: "eeho.fa.us2.oraclecloud.com:CX_1"
 */
export async function fetchOracleCloudBoard(
  identifier: string,
  companyName?: string,
  options: { maxJobs?: number; enrichDetails?: number; fetchFn?: typeof fetch } = {},
): Promise<RawJobCandidate[]> {
  const [rawHost, site] = identifier.split(':');
  const host = safeSlugHost(rawHost || '');
  if (!host || !site) throw new Error(`Invalid Oracle Cloud identifier: ${identifier}`);
  const doFetch = options.fetchFn ?? fetch;
  const maxJobs = Math.min(500, Math.max(1, options.maxJobs ?? Number(process.env.ORACLE_CLOUD_MAX_JOBS_PER_TENANT || 100)));
  const enrichLimit = Math.min(maxJobs, Math.max(0, options.enrichDetails ?? 20));
  const pageSize = 25;
  const jobs: RawJobCandidate[] = [];

  for (let offset = 0; offset < maxJobs; offset += pageSize) {
    if (offset > 0) await sleep(250);
    const limit = Math.min(pageSize, maxJobs - offset);
    const url =
      `https://${host}/hcmRestApi/resources/latest/recruitingCEJobRequisitions` +
      `?onlyData=true&expand=requisitionList.secondaryLocations` +
      `&finder=findReqs;siteNumber=${encodeURIComponent(site)},limit=${limit},offset=${offset},sortBy=POSTING_DATES_DESC`;
    const data = await withRetry(async () => {
      const r = await doFetch(url, { headers: DEFAULT_HEADERS, signal: AbortSignal.timeout(15_000) });
      if (!r.ok) throw new Error(`HTTP ${r.status} fetching Oracle Cloud ${host}`);
      return (await r.json()) as {
        items?: Array<{ TotalJobsCount?: number; requisitionList?: Array<Record<string, unknown>> }>;
      };
    });
    const root = data.items?.[0];
    const batch = Array.isArray(root?.requisitionList) ? root.requisitionList : [];
    if (!batch.length) break;

    for (const j of batch) {
      const id = String(j.Id ?? '').trim();
      const title = String(j.Title ?? '').trim();
      if (!id || !title) continue;
      const loc = typeof j.PrimaryLocation === 'string' ? j.PrimaryLocation.trim() : null;
      const country = typeof j.PrimaryLocationCountry === 'string' ? j.PrimaryLocationCountry.trim() : null;
      const shortDesc = typeof j.ShortDescriptionStr === 'string' ? stripHtml(j.ShortDescriptionStr) : null;
      const remote = /\bremote\b/i.test(`${title} ${loc ?? ''} ${String(j.WorkplaceType ?? '')}`);
      jobs.push({
        sourceId: 'oracle_cloud',
        externalId: `${host}:${site}:${id}`,
        companyName: companyName || host,
        title,
        location: loc,
        country,
        remote,
        employmentType: typeof j.JobType === 'string' ? j.JobType : null,
        descriptionText: shortDesc,
        applyUrl: `https://${host}/hcmUI/CandidateExperience/en/sites/${encodeURIComponent(site)}/job/${encodeURIComponent(id)}`,
        postedAt: typeof j.PostedDate === 'string' ? j.PostedDate : null,
      });
    }
    if (batch.length < limit) break;
    if (typeof root?.TotalJobsCount === 'number' && offset + batch.length >= root.TotalJobsCount) break;
  }

  // Enrich top N postings with full description, qualifications & dates
  for (let i = 0; i < Math.min(enrichLimit, jobs.length); i++) {
    const extId = jobs[i].externalId?.split(':').pop();
    if (!extId) continue;
    try {
      await sleep(150);
      const detUrl = `https://${host}/hcmRestApi/resources/latest/recruitingCEJobRequisitionDetails/${encodeURIComponent(extId)}?onlyData=true`;
      const detRes = await doFetch(detUrl, { headers: DEFAULT_HEADERS, signal: AbortSignal.timeout(12_000) });
      if (!detRes.ok) continue;
      const d = (await detRes.json()) as Record<string, unknown>;
      const descParts = [d.ExternalDescriptionStr, d.ExternalQualificationsStr]
        .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
        .map((x) => decodeHtmlEntities(stripHtml(x) || ''));
      if (descParts.length) jobs[i].descriptionText = descParts.join('\n\n').slice(0, 12_000);
      if (typeof d.ExternalPostedStartDate === 'string') jobs[i].postedAt = d.ExternalPostedStartDate;
      if (typeof d.ExternalPostedEndDate === 'string') jobs[i].expiresAt = d.ExternalPostedEndDate;
      if (typeof d.ContractType === 'string' && d.ContractType.trim()) jobs[i].employmentType = d.ContractType.trim();
      if (typeof d.WorkplaceType === 'string' && /remote/i.test(d.WorkplaceType)) jobs[i].remote = true;
    } catch {
      // Keep listing-level candidate on detail fetch error
    }
  }
  return jobs;
}

/**
 * 2. SAP SuccessFactors Recruiting Marketing (public RSS 2.0 /sitemal.xml)
 */
export async function fetchSuccessFactorsBoard(
  hostOrIdentifier: string,
  companyName?: string,
  options: { maxJobs?: number; fetchFn?: typeof fetch } = {},
): Promise<RawJobCandidate[]> {
  const host = safeSlugHost(hostOrIdentifier);
  if (!host) throw new Error(`Invalid SuccessFactors host: ${hostOrIdentifier}`);
  const doFetch = options.fetchFn ?? fetch;
  const maxJobs = Math.min(500, Math.max(1, options.maxJobs ?? Number(process.env.SUCCESSFACTORS_MAX_JOBS_PER_TENANT || 150)));
  const xml = await withRetry(async () => {
    const r = await doFetch(`https://${host}/sitemal.xml`, {
      headers: { ...DEFAULT_HEADERS, Accept: 'application/rss+xml, application/xml, text/xml' },
      signal: AbortSignal.timeout(15_000),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status} fetching SuccessFactors ${host}`);
    return r.text();
  });

  const items = xml.match(/<item>[\s\S]*?<\/item>/gi) ?? [];
  const jobs: RawJobCandidate[] = [];
  for (const item of items.slice(0, maxJobs)) {
    const rawTitle = decodeHtmlEntities(xmlTag(item, 'title') ?? '');
    const link = (xmlTag(item, 'link') ?? '').trim();
    const guid = (xmlTag(item, 'guid') ?? link).trim();
    if (!rawTitle || !link) continue;
    const locMatch = /\(([^()]+)\)\s*$/.exec(rawTitle);
    const location = locMatch ? locMatch[1].trim() : xmlTag(item, 'g:location');
    const title = locMatch ? rawTitle.slice(0, locMatch.index).trim() : rawTitle;
    const descRaw = xmlTag(item, 'description');
    const desc = descRaw ? decodeHtmlEntities(stripHtml(decodeHtmlEntities(descRaw)) || '') : null;
    jobs.push({
      sourceId: 'successfactors',
      externalId: `${host}:${guid.split('/').filter(Boolean).pop() || guid}`,
      companyName: companyName || host,
      title,
      location: location || null,
      remote: /\bremote\b/i.test(`${title} ${location ?? ''}`),
      descriptionText: desc ? desc.slice(0, 12_000) : null,
      applyUrl: link.replace(/\?.*$/, ''),
      postedAt: xmlTag(item, 'pubDate'),
    });
  }
  return jobs;
}

/**
 * 3. JobScore (single-request public JSON feed.json)
 */
export async function fetchJobScoreBoard(
  slug: string,
  companyName?: string,
  options: { fetchFn?: typeof fetch } = {},
): Promise<RawJobCandidate[]> {
  const doFetch = options.fetchFn ?? fetch;
  const data = await withRetry(async () => {
    const r = await doFetch(`https://careers.jobscore.com/jobs/${encodeURIComponent(slug)}/feed.json`, {
      headers: DEFAULT_HEADERS,
      signal: AbortSignal.timeout(15_000),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status} fetching JobScore ${slug}`);
    return (await r.json()) as {
      company?: string | { name?: string };
      jobs?: Array<Record<string, unknown>>;
    };
  });
  const orgName =
    companyName ||
    (typeof data.company === 'string' ? data.company : data.company?.name) ||
    slug;

  return (data.jobs ?? []).map((j) => {
    const id = String(j.id ?? '').trim();
    const detailUrl = typeof j.detail_url === 'string' ? j.detail_url.split('?')[0] : null;
    const loc =
      [j.city, j.state, j.country].filter((x) => typeof x === 'string' && x.trim()).join(', ') ||
      (typeof j.location === 'string' ? j.location.trim() : null);
    const remoteFlag = /yes|remote|telecommute/i.test(String(j.remote ?? '') + ' ' + String(j.location ?? ''));
    return {
      sourceId: 'jobscore',
      externalId: `${slug}:${id}`,
      companyName: (typeof j.company_name === 'string' && j.company_name.trim()) || orgName,
      title: String(j.title ?? '').trim(),
      location: loc || null,
      country: typeof j.country === 'string' ? j.country : null,
      remote: remoteFlag,
      employmentType: typeof j.job_type === 'string' ? j.job_type : null,
      experienceLevel: typeof j.experience_level === 'string' ? j.experience_level : null,
      descriptionText: typeof j.description === 'string' ? stripHtml(j.description) : null,
      applyUrl: detailUrl,
      postedAt: typeof j.opened_date === 'string' ? j.opened_date : typeof j.created_on === 'string' ? j.created_on : null,
    };
  });
}

/**
 * 4. Homerun (single-request public Atom XML feed)
 */
export async function fetchHomerunBoard(
  company: string,
  companyName?: string,
  options: { fetchFn?: typeof fetch } = {},
): Promise<RawJobCandidate[]> {
  const doFetch = options.fetchFn ?? fetch;
  const xml = await withRetry(async () => {
    const r = await doFetch(`https://feed.homerun.co/${encodeURIComponent(company)}`, {
      headers: { ...DEFAULT_HEADERS, Accept: 'application/atom+xml, application/xml, text/xml' },
      signal: AbortSignal.timeout(15_000),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status} fetching Homerun ${company}`);
    return r.text();
  });
  const feedTitle = decodeHtmlEntities(xmlTag(xml, 'title') ?? '');
  const entries = xml.match(/<entry[\s>][\s\S]*?<\/entry>/gi) ?? [];
  const jobs: RawJobCandidate[] = [];
  for (const entry of entries) {
    const id = (xmlTag(entry, 'id') ?? '').trim();
    const title = decodeHtmlEntities(xmlTag(entry, 'title') ?? '');
    if (!title || /open application|spontaneous/i.test(title)) continue;
    const linkMatch = /<link[^>]+href=["']([^"']+)["']/i.exec(entry);
    const applyUrl = linkMatch?.[1]?.trim() || null;
    const descRaw = xmlTag(entry, 'description') ?? xmlTag(entry, 'content') ?? xmlTag(entry, 'summary');
    const descriptionText = descRaw ? decodeHtmlEntities(stripHtml(descRaw) || '') : null;
    const authorName = decodeHtmlEntities(xmlTag(entry, 'name') ?? '');
    jobs.push({
      sourceId: 'homerun',
      externalId: `${company}:${id || applyUrl || title}`,
      companyName: companyName || authorName || feedTitle || company,
      title,
      remote: /\bremote\b/i.test(`${title} ${descriptionText?.slice(0, 400) ?? ''}`),
      descriptionText: descriptionText ? descriptionText.slice(0, 12_000) : null,
      applyUrl,
      postedAt: xmlTag(entry, 'updated') ?? xmlTag(entry, 'published'),
    });
  }
  return jobs;
}

/**
 * 5. Gupy (public Next.js __NEXT_DATA__ JSON payload)
 */
export async function fetchGupyBoard(
  slug: string,
  companyName?: string,
  options: { maxJobs?: number; fetchFn?: typeof fetch } = {},
): Promise<RawJobCandidate[]> {
  const doFetch = options.fetchFn ?? fetch;
  const maxJobs = Math.min(300, Math.max(1, options.maxJobs ?? Number(process.env.GUPY_MAX_JOBS_PER_TENANT || 100)));
  const html = await withRetry(async () => {
    const r = await doFetch(`https://${encodeURIComponent(slug)}.gupy.io/`, {
      headers: { ...DEFAULT_HEADERS, Accept: 'text/html' },
      signal: AbortSignal.timeout(15_000),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status} fetching Gupy ${slug}`);
    return r.text();
  });
  const m = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i.exec(html);
  if (!m?.[1]) throw new Error(`Gupy ${slug}: missing __NEXT_DATA__`);
  const parsed = JSON.parse(m[1]) as {
    props?: { pageProps?: { jobs?: Array<Record<string, unknown>> } };
  };
  const rows = Array.isArray(parsed.props?.pageProps?.jobs) ? parsed.props.pageProps.jobs : [];
  return rows.slice(0, maxJobs).map((j) => {
    const id = String(j.id ?? '').trim();
    const wp = j.workplace as { workplaceType?: string; address?: { city?: string; state?: string; country?: string } } | undefined;
    const addr = wp?.address;
    const loc = [addr?.city, addr?.state, addr?.country].filter(Boolean).join(', ') || null;
    const remote = /remote/i.test(String(wp?.workplaceType ?? '') + ' ' + String(j.title ?? ''));
    return {
      sourceId: 'gupy',
      externalId: `${slug}:${id}`,
      companyName: companyName || slug,
      title: String(j.title ?? '').trim(),
      location: loc,
      country: addr?.country || null,
      remote,
      employmentType: typeof j.type === 'string' ? j.type.replace(/^vacancy_type_/, '') : null,
      applyUrl: id ? `https://${slug}.gupy.io/jobs/${encodeURIComponent(id)}` : null,
      postedAt: typeof j.publishedDate === 'string' ? j.publishedDate : null,
    };
  });
}

/**
 * 6. Softgarden (public Schema.org DataFeed JSON)
 */
export async function fetchSoftgardenBoard(
  tenant: string,
  companyName?: string,
  options: { fetchFn?: typeof fetch } = {},
): Promise<RawJobCandidate[]> {
  const doFetch = options.fetchFn ?? fetch;
  const data = await withRetry(async () => {
    const r = await doFetch(`https://${encodeURIComponent(tenant)}.career.softgarden.de/jobs.feed.json`, {
      headers: DEFAULT_HEADERS,
      signal: AbortSignal.timeout(15_000),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status} fetching Softgarden ${tenant}`);
    return (await r.json()) as { dataFeedElement?: Array<{ item?: Record<string, unknown> }> };
  });
  const items = Array.isArray(data.dataFeedElement) ? data.dataFeedElement : [];
  const jobs: RawJobCandidate[] = [];
  for (const el of items) {
    const item = el?.item;
    if (!item) continue;
    const org = item.hiringOrganization as { name?: string; url?: string; sameAs?: string } | undefined;
    const ident = item.identifier as { value?: string } | undefined;
    const rawLoc = Array.isArray(item.jobLocation) ? item.jobLocation[0] : item.jobLocation;
    const addr = (rawLoc as { address?: { addressLocality?: string; addressCountry?: string } } | undefined)?.address;
    const loc = [addr?.addressLocality, addr?.addressCountry].filter(Boolean).join(', ') || null;
    const url = typeof item.url === 'string' ? item.url : null;
    jobs.push({
      sourceId: 'softgarden',
      externalId: `${tenant}:${String(ident?.value ?? item['@id'] ?? url ?? '')}`,
      companyName: companyName || org?.name || tenant,
      companyWebsiteUrl: org?.url || org?.sameAs,
      title: String(item.title ?? '').trim(),
      location: loc,
      country: addr?.addressCountry || null,
      remote: /\bremote\b/i.test(`${String(item.title ?? '')} ${loc ?? ''}`),
      employmentType: typeof item.employmentType === 'string' ? item.employmentType : Array.isArray(item.employmentType) ? item.employmentType.join(', ') : null,
      descriptionText: typeof item.description === 'string' ? stripHtml(item.description) : null,
      applyUrl: url,
      postedAt: typeof item.datePosted === 'string' ? item.datePosted : null,
      expiresAt: typeof item.validThrough === 'string' ? item.validThrough : null,
    });
  }
  return jobs;
}

/**
 * 7. Join.com (resolve company ID from company page, then public GraphQL API)
 */
export async function fetchJoinComBoard(
  slug: string,
  companyName?: string,
  options: { fetchFn?: typeof fetch } = {},
): Promise<RawJobCandidate[]> {
  const doFetch = options.fetchFn ?? fetch;
  const html = await withRetry(async () => {
    const r = await doFetch(`https://join.com/companies/${encodeURIComponent(slug)}`, {
      headers: { ...DEFAULT_HEADERS, Accept: 'text/html' },
      signal: AbortSignal.timeout(15_000),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status} fetching Join.com company ${slug}`);
    return r.text();
  });
  const idMatch = /"companyId"\s*:\s*(\d+)|"company"\s*:\s*\{\s*"id"\s*:\s*(\d+)/i.exec(html);
  const companyId = Number(idMatch?.[1] || idMatch?.[2] || 0);
  if (!companyId) throw new Error(`Join.com ${slug}: could not resolve companyId`);

  await sleep(300);
  const gqlRes = await withRetry(async () => {
    const r = await doFetch('https://join.com/candidate-api/graphql', {
      method: 'POST',
      headers: { ...DEFAULT_HEADERS, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query:
          'query PublicJobsList($input: PublicJobsQueryInput!) { publicJobs(input: $input) { items { id idParam title createdAt workplaceType remoteType city { cityName countryName } category { name } employmentType { name } } pageInfo { pageCount rowCount } } }',
        variables: {
          input: {
            companyId,
            paginationPage: { page: 1, pageSize: 50 },
            sort: [{ name: 'title', direction: 'ASC' }, { name: 'id', direction: 'ASC' }],
          },
        },
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status} fetching Join.com GraphQL for ${slug}`);
    return (await r.json()) as {
      data?: { publicJobs?: { items?: Array<Record<string, unknown>> } };
      errors?: Array<{ message?: string }>;
    };
  });
  if (gqlRes.errors?.length) {
    throw new Error(`Join.com GraphQL error: ${gqlRes.errors[0].message || 'unknown'}`);
  }
  const items = gqlRes.data?.publicJobs?.items ?? [];
  return items.map((j) => {
    const idParam = String(j.idParam ?? j.id ?? '').trim();
    const city = j.city as { cityName?: string; countryName?: string } | undefined;
    const empType = j.employmentType as { name?: string } | undefined;
    const loc = [city?.cityName, city?.countryName].filter(Boolean).join(', ') || null;
    const remote = /remote/i.test(`${String(j.workplaceType ?? '')} ${String(j.remoteType ?? '')} ${String(j.title ?? '')}`);
    return {
      sourceId: 'join_com',
      externalId: `${slug}:${String(j.id ?? idParam)}`,
      companyName: companyName || slug,
      title: String(j.title ?? '').trim(),
      location: loc,
      country: city?.countryName || null,
      remote,
      employmentType: empType?.name || null,
      applyUrl: idParam ? `https://join.com/companies/${encodeURIComponent(slug)}/${encodeURIComponent(idParam)}` : null,
      postedAt: typeof j.createdAt === 'string' ? j.createdAt : null,
    };
  });
}

/**
 * 8. Factorial HR (public XML sitemap + lightweight HTML title/description extraction)
 */
export async function fetchFactorialBoard(
  hostOrIdentifier: string,
  companyName?: string,
  options: { maxJobs?: number; fetchFn?: typeof fetch } = {},
): Promise<RawJobCandidate[]> {
  const host = safeSlugHost(hostOrIdentifier);
  const doFetch = options.fetchFn ?? fetch;
  const maxJobs = Math.min(50, Math.max(1, options.maxJobs ?? 25));
  const xml = await withRetry(async () => {
    const r = await doFetch(`https://${host}/sitemap.xml`, {
      headers: { ...DEFAULT_HEADERS, Accept: 'application/xml, text/xml' },
      signal: AbortSignal.timeout(15_000),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status} fetching Factorial sitemap ${host}`);
    return r.text();
  });

  const urls = Array.from(
    xml.matchAll(/<loc>(https?:\/\/[^<]*\/job_posting\/[^<]+)<\/loc>/gi),
    (m) => m[1].trim(),
  ).slice(0, maxJobs);

  const jobs: RawJobCandidate[] = [];
  for (const jobUrl of urls) {
    try {
      await sleep(150);
      const r = await doFetch(jobUrl, { headers: { ...DEFAULT_HEADERS, Accept: 'text/html' }, signal: AbortSignal.timeout(12_000) });
      if (!r.ok) continue;
      const html = await r.text();
      const h1 = decodeHtmlEntities(stripHtml(/<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html)?.[1] ?? '') || '');
      const bodyMatch = /<div[^>]+class=["'][^"']*styledText[^"']*["'][^>]*>([\s\S]*?)<\/div>/i.exec(html);
      const desc = bodyMatch?.[1] ? decodeHtmlEntities(stripHtml(bodyMatch[1]) || '') : null;
      const slugPart = jobUrl.split('/job_posting/')[1]?.split('?')[0] || jobUrl;
      if (!h1) continue;
      jobs.push({
        sourceId: 'factorial',
        externalId: `${host}:${slugPart}`,
        companyName: companyName || host,
        title: h1,
        remote: /\bremote\b/i.test(`${h1} ${desc?.slice(0, 300) ?? ''}`),
        descriptionText: desc ? desc.slice(0, 12_000) : null,
        applyUrl: jobUrl.split('?')[0],
      });
    } catch {
      // Isolate individual posting failures
    }
  }
  return jobs;
}

export async function fetchExpandedNewAtsBoard(
  target: ExpandedNewAtsBoard,
): Promise<RawJobCandidate[]> {
  switch (target.sourceId) {
    case 'oracle_cloud':
      return fetchOracleCloudBoard(target.identifier, target.companyName);
    case 'successfactors':
      return fetchSuccessFactorsBoard(target.identifier, target.companyName);
    case 'jobscore':
      return fetchJobScoreBoard(target.identifier, target.companyName);
    case 'homerun':
      return fetchHomerunBoard(target.identifier, target.companyName);
    case 'gupy':
      return fetchGupyBoard(target.identifier, target.companyName);
    case 'softgarden':
      return fetchSoftgardenBoard(target.identifier, target.companyName);
    case 'join_com':
      return fetchJoinComBoard(target.identifier, target.companyName);
    case 'factorial':
      return fetchFactorialBoard(target.identifier, target.companyName);
  }
}
