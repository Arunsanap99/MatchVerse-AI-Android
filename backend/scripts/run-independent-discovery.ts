/**
 * Independent Universal Job Discovery Engine (Zero Heavy Supabase Writes).
 *
 * Discovers previously unknown hiring companies, verified ATS boards, official
 * domains/careers pages, active vacancies, and logos strictly from permitted
 * public APIs and saves durable checkpointed artifacts for incremental sync.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { boards } from '../src/services/ingestion/urlVerifier.js';
import {
  fetchArbeitnow,
  fetchHimalayas,
  fetchJobicy,
  fetchRemoteOk,
  fetchRemotive,
} from '../src/services/ingestion/adapters/zeroKey.js';
import { extractEmployerDomainFromUrl } from '../src/services/ingestion/companyLogos.js';
import { isRasterLogoUrl, isSharedNonEmployerHost, parseCompanyHtmlMetadata } from '../src/services/companyBrand.js';
import { PersistentDiscoveryQueue } from '../src/services/ingestion/discoveryQueue.js';
import { extractEmbeddedAtsLinks } from '../src/services/catalog/firestoreDiscoverySync.js';
import { isSafePublicFetchUrl } from '../src/services/ingestion/universalResolver.js';

interface DiscoveredEmployer {
  companyName: string;
  slug: string;
  atsType: 'greenhouse' | 'lever' | 'ashby' | 'smartrecruiters' | 'workable' | 'recruitee';
  boardUrl: string;
  activeVacancies: number;
  sampleJobTitle: string;
  sampleApplyUrl: string;
  companyWebsiteUrl: string | null;
  companyCareersUrl: string | null;
  companyLogoUrl: string | null;
  companyDescription: string | null;
  companyHeadquarters: string | null;
  companyIndustry: string | null;
  companyLinkedinUrl: string | null;
  ownershipEvidence: 'embedded_on_official_site' | 'board_name_match' | 'api_company_match';
  discoveredFrom: string;
  verifiedAt: string;
}

function namesLikelyMatch(a: string | null | undefined, b: string | null | undefined): boolean {
  const na = normalizeName(a ?? '');
  const nb = normalizeName(b ?? '');
  if (!na || !nb || na.length < 3 || nb.length < 3) return false;
  if (na === nb) return true;
  const minLen = Math.min(na.length, nb.length);
  if (minLen >= 4 && (na.includes(nb) || nb.includes(na))) return true;
  return false;
}

interface EmployerProfileMeta {
  logoUrl: string | null;
  careersUrl: string | null;
  description: string | null;
  headquarters: string | null;
  industry: string | null;
  linkedinUrl: string | null;
}

async function fetchEmployerProfileAndHtml(
  websiteHint: string | null,
  logoHint: string | null,
): Promise<{ profile: EmployerProfileMeta; html: string | null; requests: number }> {
  const empty: EmployerProfileMeta = {
    logoUrl: null,
    careersUrl: null,
    description: null,
    headquarters: null,
    industry: null,
    linkedinUrl: null,
  };
  let html: string | null = null;
  let requests = 0;

  if (websiteHint && isSafePublicFetchUrl(websiteHint)) {
    try {
      requests++;
      const r = await fetch(websiteHint, {
        redirect: 'follow',
        headers: {
          Accept: 'text/html',
          'User-Agent': 'MatchVerse-Discovery/1.0 (+https://matchverse-ai-android.onrender.com)',
        },
        signal: AbortSignal.timeout(4000),
      });
      if (r.ok && (r.headers.get('content-type') || '').toLowerCase().includes('text/html')) {
        html = (await r.text()).slice(0, 150_000);
        const meta = parseCompanyHtmlMetadata(html, r.url || websiteHint);
        empty.logoUrl = meta.logoUrl && isRasterLogoUrl(meta.logoUrl) ? meta.logoUrl : null;
        empty.careersUrl = meta.careersUrl ?? null;
        empty.description = meta.description ? meta.description.slice(0, 800) : null;
        empty.headquarters = meta.headquarters ?? null;
        empty.industry = meta.industry ?? null;
        empty.linkedinUrl = meta.linkedinUrl ?? null;
      }
    } catch {
      // Non-fatal employer site fetch error
    }
  }

  if (!empty.logoUrl && logoHint) {
    empty.logoUrl = await verifyLogo(logoHint);
  }
  return { profile: empty, html, requests };
}

const existingBoards = new Set(boards.map(([t, s]) => `${t}:${s.toLowerCase()}`));
const QUEUE_PATH = path.resolve('scripts/.independent-discovery-queue.json');
const OUTPUT_PATH = path.resolve('scripts/independent-discovery-report.json');
const queue = new PersistentDiscoveryQueue(QUEUE_PATH);

function toCandidateSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/\b(?:inc|llc|ltd|pvt|private|limited|corp|corporation|technologies|technology|solutions|india|gmbh|ag|sa|bv|co|group|labs|ai|hq)\b\.?/gi, '')
    .replace(/[^a-z0-9]+/g, '')
    .trim();
}

function normalizeName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

async function fetchJsonSafe(url: string, timeoutMs = 4500): Promise<unknown | null> {
  try {
    const r = await fetch(url, {
      headers: { 'User-Agent': 'MatchVerse-Discovery/1.0 (+https://matchverse-ai-android.onrender.com)' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  }
}

async function verifyLogo(url: string | null | undefined): Promise<string | null> {
  if (!url || !isRasterLogoUrl(url)) return null;
  try {
    const r = await fetch(url, { method: 'HEAD', redirect: 'follow', signal: AbortSignal.timeout(3500) });
    if (!r.ok) return null;
    const ct = (r.headers.get('content-type') || '').toLowerCase();
    return ct.startsWith('image/') && !ct.includes('svg') ? url : null;
  } catch {
    return null;
  }
}

async function probeNewAtsBoard(
  companyName: string,
  slug: string,
  discoveredFrom: string,
  websiteHint: string | null,
  logoHint: string | null,
  allowEmbeddedFallback = true,
): Promise<{ result: DiscoveredEmployer | null; requests: number }> {
  let requests = 0;
  if (slug.length < 3) return { result: null, requests };
  const targetKey = `ats_discovery:${slug}`;
  if (queue.getCached(targetKey).hit) return { result: null, requests };

  const normCompany = normalizeName(companyName);
  const isEmbeddedVerified = discoveredFrom.endsWith(':embedded');
  const now = new Date().toISOString();

  // 1. Greenhouse (require board-name ownership match or verified embedded link on official site)
  if (!existingBoards.has(`greenhouse:${slug}`)) {
    requests++;
    const data = (await fetchJsonSafe(`https://boards-api.greenhouse.io/v1/boards/${slug}/jobs`)) as {
      jobs?: Array<{ title?: string; absolute_url?: string }>;
    } | null;
    if (Array.isArray(data?.jobs) && data.jobs.length > 0 && data.jobs[0].absolute_url) {
      let ownershipEvidence: DiscoveredEmployer['ownershipEvidence'] | null = isEmbeddedVerified
        ? 'embedded_on_official_site'
        : null;
      if (!ownershipEvidence) {
        requests++;
        const meta = (await fetchJsonSafe(`https://boards-api.greenhouse.io/v1/boards/${slug}`)) as {
          name?: string;
        } | null;
        if (meta?.name && namesLikelyMatch(companyName, meta.name)) {
          ownershipEvidence = 'board_name_match';
        }
      }
      if (ownershipEvidence) {
        const sample = data.jobs[0];
        const result: DiscoveredEmployer = {
          companyName,
          slug,
          atsType: 'greenhouse',
          boardUrl: `https://job-boards.greenhouse.io/${slug}`,
          activeVacancies: data.jobs.length,
          sampleJobTitle: String(sample.title ?? ''),
          sampleApplyUrl: String(sample.absolute_url),
          companyWebsiteUrl: websiteHint,
          companyCareersUrl: null,
          companyLogoUrl: await verifyLogo(logoHint),
          companyDescription: null,
          companyHeadquarters: null,
          companyIndustry: null,
          companyLinkedinUrl: null,
          ownershipEvidence,
          discoveredFrom,
          verifiedAt: now,
        };
        queue.markResolved(targetKey, result.boardUrl);
        return { result, requests };
      }
    }
  }

  // 2. Lever (require embedded official-site link OR verified employer slug match on hostedUrl/companyName)
  if (!existingBoards.has(`lever:${slug}`)) {
    requests++;
    const data = (await fetchJsonSafe(`https://api.lever.co/v0/postings/${slug}?mode=json`)) as Array<{
      text?: string;
      hostedUrl?: string;
      applyUrl?: string;
    }> | null;
    if (Array.isArray(data) && data.length > 0 && (data[0].applyUrl || data[0].hostedUrl)) {
      const ownershipEvidence: DiscoveredEmployer['ownershipEvidence'] | null = isEmbeddedVerified
        ? 'embedded_on_official_site'
        : namesLikelyMatch(companyName, slug)
          ? 'board_name_match'
          : null;
      if (ownershipEvidence) {
        const sample = data[0];
        const result: DiscoveredEmployer = {
          companyName,
          slug,
          atsType: 'lever',
          boardUrl: `https://jobs.lever.co/${slug}`,
          activeVacancies: data.length,
          sampleJobTitle: String(sample.text ?? ''),
          sampleApplyUrl: String(sample.applyUrl || sample.hostedUrl),
          companyWebsiteUrl: websiteHint,
          companyCareersUrl: null,
          companyLogoUrl: await verifyLogo(logoHint),
          companyDescription: null,
          companyHeadquarters: null,
          companyIndustry: null,
          companyLinkedinUrl: null,
          ownershipEvidence,
          discoveredFrom,
          verifiedAt: now,
        };
        queue.markResolved(targetKey, result.boardUrl);
        return { result, requests };
      }
    }
  }

  // 3. Ashby (require embedded official-site link OR verified board name/slug ownership match)
  if (!existingBoards.has(`ashby:${slug}`)) {
    requests++;
    const data = (await fetchJsonSafe(`https://api.ashbyhq.com/posting-api/job-board/${slug}`)) as {
      organizationName?: string;
      jobs?: Array<{ title?: string; jobUrl?: string; applyUrl?: string }>;
    } | null;
    if (Array.isArray(data?.jobs) && data.jobs.length > 0 && (data.jobs[0].applyUrl || data.jobs[0].jobUrl)) {
      const ownershipEvidence: DiscoveredEmployer['ownershipEvidence'] | null = isEmbeddedVerified
        ? 'embedded_on_official_site'
        : data.organizationName && namesLikelyMatch(companyName, data.organizationName)
          ? 'api_company_match'
          : namesLikelyMatch(companyName, slug)
            ? 'board_name_match'
            : null;
      if (ownershipEvidence) {
        const sample = data.jobs[0];
        const result: DiscoveredEmployer = {
          companyName,
          slug,
          atsType: 'ashby',
          boardUrl: `https://jobs.ashbyhq.com/${slug}`,
          activeVacancies: data.jobs.length,
          sampleJobTitle: String(sample.title ?? ''),
          sampleApplyUrl: String(sample.applyUrl || sample.jobUrl),
          companyWebsiteUrl: websiteHint,
          companyCareersUrl: null,
          companyLogoUrl: await verifyLogo(logoHint),
          companyDescription: null,
          companyHeadquarters: null,
          companyIndustry: null,
          companyLinkedinUrl: null,
          ownershipEvidence,
          discoveredFrom,
          verifiedAt: now,
        };
        queue.markResolved(targetKey, result.boardUrl);
        return { result, requests };
      }
    }
  }

  // 4. SmartRecruiters
  if (!existingBoards.has(`smartrecruiters:${slug}`)) {
    requests++;
    const data = (await fetchJsonSafe(
      `https://api.smartrecruiters.com/v1/companies/${slug}/postings?limit=1`,
    )) as {
      totalFound?: number;
      content?: Array<{ id?: string; name?: string; company?: { name?: string } }>;
    } | null;
    const first = data?.content?.[0];
    const srName = first?.company?.name ? normalizeName(first.company.name) : '';
    const identityMatches = srName && (srName.includes(normCompany.slice(0, 4)) || normCompany.includes(srName.slice(0, 4)));
    if ((data?.totalFound ?? 0) > 0 && first?.id && (identityMatches || isEmbeddedVerified)) {
      const result: DiscoveredEmployer = {
        companyName,
        slug,
        atsType: 'smartrecruiters',
        boardUrl: `https://jobs.smartrecruiters.com/${slug}`,
        activeVacancies: Number(data?.totalFound ?? 1),
        sampleJobTitle: String(first.name ?? ''),
        sampleApplyUrl: `https://jobs.smartrecruiters.com/${slug}/${first.id}`,
        companyWebsiteUrl: websiteHint,
        companyCareersUrl: null,
        companyLogoUrl: await verifyLogo(logoHint),
        companyDescription: null,
        companyHeadquarters: null,
        companyIndustry: null,
        companyLinkedinUrl: null,
        ownershipEvidence: isEmbeddedVerified ? 'embedded_on_official_site' : 'api_company_match',
        discoveredFrom,
        verifiedAt: now,
      };
      queue.markResolved(targetKey, result.boardUrl);
      return { result, requests };
    }
  }

  // 5. Workable
  if (!existingBoards.has(`workable:${slug}`)) {
    requests++;
    const data = (await fetchJsonSafe(
      `https://apply.workable.com/api/v1/widget/accounts/${slug}`,
    )) as { name?: string; jobs?: Array<{ title?: string; url?: string; shortcode?: string }> } | null;
    const wName = data?.name ? normalizeName(data.name) : '';
    const identityMatches = wName && (wName.includes(normCompany.slice(0, 4)) || normCompany.includes(wName.slice(0, 4)));
    if (Array.isArray(data?.jobs) && data.jobs.length > 0 && (identityMatches || isEmbeddedVerified)) {
      const sample = data.jobs[0];
      const applyUrl = sample.url || `https://apply.workable.com/${slug}/j/${sample.shortcode}`;
      const result: DiscoveredEmployer = {
        companyName,
        slug,
        atsType: 'workable',
        boardUrl: `https://apply.workable.com/${slug}`,
        activeVacancies: data.jobs.length,
        sampleJobTitle: String(sample.title ?? ''),
        sampleApplyUrl: String(applyUrl),
        companyWebsiteUrl: websiteHint,
        companyCareersUrl: null,
        companyLogoUrl: await verifyLogo(logoHint),
        companyDescription: null,
        companyHeadquarters: null,
        companyIndustry: null,
        companyLinkedinUrl: null,
        ownershipEvidence: isEmbeddedVerified ? 'embedded_on_official_site' : 'api_company_match',
        discoveredFrom,
        verifiedAt: now,
      };
      queue.markResolved(targetKey, result.boardUrl);
      return { result, requests };
    }
  }

  // 6. Fallback: single SSRF-safe fetch of official website HTML for BOTH embedded ATS links & company profile
  if (allowEmbeddedFallback && websiteHint) {
    const fetched = await fetchEmployerProfileAndHtml(websiteHint, logoHint);
    requests += fetched.requests;
    if (fetched.html) {
      const embedded = extractEmbeddedAtsLinks(fetched.html);
      for (const match of embedded.slice(0, 2)) {
        if (existingBoards.has(`${match.type}:${match.slug}`)) continue;
        if (match.slug === slug) continue;
        const nested = await probeNewAtsBoard(companyName, match.slug, `${discoveredFrom}:embedded`, websiteHint, logoHint, false);
        requests += nested.requests;
        if (nested.result) {
          nested.result.companyCareersUrl = nested.result.companyCareersUrl ?? fetched.profile.careersUrl ?? nested.result.boardUrl;
          nested.result.companyLogoUrl = nested.result.companyLogoUrl ?? fetched.profile.logoUrl;
          nested.result.companyDescription = fetched.profile.description;
          nested.result.companyHeadquarters = fetched.profile.headquarters;
          nested.result.companyIndustry = fetched.profile.industry;
          nested.result.companyLinkedinUrl = fetched.profile.linkedinUrl;
          return { result: nested.result, requests };
        }
      }
    }
  }

  queue.setNegativeCache(targetKey, 24 * 60 * 60 * 1000);
  return { result: null, requests };
}

async function main() {
  const t0 = Date.now();
  const maxCandidates = Number(process.env.DISCOVERY_LIMIT || 120);
  const concurrency = Math.min(8, Math.max(2, Number(process.env.DISCOVERY_CONCURRENCY || 6)));

  const feedFetchers = [
    ['remotive', fetchRemotive],
    ['arbeitnow', fetchArbeitnow],
    ['jobicy', fetchJobicy],
    ['himalayas', fetchHimalayas],
    ['remoteok', fetchRemoteOk],
  ] as const;

  const candidates = new Map<
    string,
    { companyName: string; slug: string; source: string; websiteHint: string | null; logoHint: string | null }
  >();
  let feedRows = 0;

  for (const [source, fn] of feedFetchers) {
    try {
      const rows = await fn();
      feedRows += rows.length;
      for (const r of rows) {
        const name = (r.companyName || '').trim();
        if (!name) continue;
        const slug = toCandidateSlug(name);
        if (slug.length < 3) continue;
        if (
          existingBoards.has(`greenhouse:${slug}`) ||
          existingBoards.has(`lever:${slug}`) ||
          existingBoards.has(`ashby:${slug}`) ||
          existingBoards.has(`smartrecruiters:${slug}`) ||
          existingBoards.has(`workable:${slug}`)
        ) {
          continue;
        }
        if (!candidates.has(slug)) {
          const dom = extractEmployerDomainFromUrl(r.companyWebsiteUrl || r.applyUrl);
          const websiteHint = dom && !isSharedNonEmployerHost(dom) ? `https://${dom}` : null;
          candidates.set(slug, {
            companyName: name,
            slug,
            source,
            websiteHint,
            logoHint: r.companyLogoUrl || null,
          });
        }
      }
    } catch {
      // Skip transient public feed failures cleanly
    }
  }

  const list = Array.from(candidates.values()).slice(0, maxCandidates);
  const discovered: DiscoveredEmployer[] = [];
  let totalRequests = 0;
  let cacheHits = 0;

  for (let i = 0; i < list.length; i += concurrency) {
    const batch = list.slice(i, i + concurrency);
    const out = await Promise.all(
      batch.map((c) => {
        if (queue.getCached(`ats_discovery:${c.slug}`).hit) {
          cacheHits++;
          return Promise.resolve({ result: null, requests: 0 });
        }
        return probeNewAtsBoard(c.companyName, c.slug, c.source, c.websiteHint, c.logoHint);
      }),
    );
    for (const o of out) {
      totalRequests += o.requests;
      if (o.result) discovered.push(o.result);
    }
  }

  queue.flush();

  // Merge cumulatively with prior persisted discovery report (durable beyond 30-day CI artifacts)
  const mergedMap = new Map<string, DiscoveredEmployer>();
  if (existsSync(OUTPUT_PATH)) {
    try {
      const prev = JSON.parse(readFileSync(OUTPUT_PATH, 'utf8')) as { discoveredBoards?: DiscoveredEmployer[] };
      for (const b of prev.discoveredBoards ?? []) {
        const k = `${b.atsType}:${b.slug.toLowerCase()}`;
        if (!existingBoards.has(k)) mergedMap.set(k, b);
      }
    } catch {
      // Ignore corrupt prior file
    }
  }
  const previousCount = mergedMap.size;
  for (const b of discovered) {
    const k = `${b.atsType}:${b.slug.toLowerCase()}`;
    if (!existingBoards.has(k)) mergedMap.set(k, b);
  }
  const cumulativeBoards = Array.from(mergedMap.values());
  const totalVacanciesDiscovered = cumulativeBoards.reduce((sum, d) => sum + d.activeVacancies, 0);
  const runNewVacancies = discovered.reduce((sum, d) => sum + d.activeVacancies, 0);
  const report = {
    generatedAt: new Date().toISOString(),
    existingRegistryBoards: boards.length,
    publicFeedRowsScanned: feedRows,
    uniqueUnknownCandidatesAvailable: candidates.size,
    candidatesProbed: list.length,
    cacheHits,
    totalAtsProbeRequests: totalRequests,
    previousCumulativeBoards: previousCount,
    newlyDiscoveredThisRun: discovered.length,
    newlyDiscoveredVacanciesThisRun: runNewVacancies,
    newlyDiscoveredBoardsCount: cumulativeBoards.length,
    newlyDiscoveredActiveVacancies: totalVacanciesDiscovered,
    elapsedSec: Number(((Date.now() - t0) / 1000).toFixed(1)),
    discoveredBoards: cumulativeBoards,
    queueStats: queue.stats(),
  };

  writeFileSync(OUTPUT_PATH, JSON.stringify(report, null, 2));
  console.log(
    JSON.stringify(
      {
        ...report,
        discoveredBoards: discovered.slice(0, 15),
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
