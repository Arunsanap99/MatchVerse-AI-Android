import { boards } from './urlVerifier.js';
import {
  findVerifiedBoardsForCompany,
  matchJobAgainstAtsList,
  normalizeCompanyIdentity,
  resolveViaLiveVerifiedAtsBoards,
  tokenizeRoleTitle,
} from './devsuniteResolver.js';

export interface IndexedAtsBoard {
  type: string;
  slug: string;
  name: string;
  normName: string;
  rawSlug: string;
}

export interface LocalAtsResolution {
  url: string;
  method: 'local_ats_board' | 'career_page_jsonld';
  provider: string;
  matchedTitle: string;
  confidence: number;
}

/**
 * Zero-API-credit in-memory searchable index over all verified employer ATS boards.
 */
const boardsByNorm = new Map<string, IndexedAtsBoard[]>();
const boardsByToken = new Map<string, IndexedAtsBoard[]>();

function buildLocalAtsIndex(): void {
  if (boardsByNorm.size > 0) return;
  for (const [type, slug, name] of boards) {
    const entry: IndexedAtsBoard = {
      type,
      slug,
      name,
      normName: normalizeCompanyIdentity(name),
      rawSlug: slug.toLowerCase().replace(/[^a-z0-9]+/g, ''),
    };
    if (entry.normName) {
      const list = boardsByNorm.get(entry.normName) ?? [];
      list.push(entry);
      boardsByNorm.set(entry.normName, list);
    }
    if (entry.rawSlug && entry.rawSlug !== entry.normName) {
      const list = boardsByNorm.get(entry.rawSlug) ?? [];
      list.push(entry);
      boardsByNorm.set(entry.rawSlug, list);
    }
    for (const tok of entry.name.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/)) {
      if (tok.length < 4) continue;
      const list = boardsByToken.get(tok) ?? [];
      list.push(entry);
      boardsByToken.set(tok, list);
    }
  }
}

export function getLocalAtsIndexStats(): { totalBoards: number; uniqueKeys: number; tokenKeys: number } {
  buildLocalAtsIndex();
  return {
    totalBoards: boards.length,
    uniqueKeys: boardsByNorm.size,
    tokenKeys: boardsByToken.size,
  };
}

export function lookupLocalAtsBoards(companyName: string): IndexedAtsBoard[] {
  buildLocalAtsIndex();
  const norm = normalizeCompanyIdentity(companyName);
  const direct = (norm ? boardsByNorm.get(norm) : undefined) ?? [];
  if (direct.length > 0) return direct;

  // Fallback to exact verified board matcher (handles slug variants)
  const verified = findVerifiedBoardsForCompany(companyName).map(([type, slug, name]) => ({
    type,
    slug,
    name,
    normName: normalizeCompanyIdentity(name),
    rawSlug: slug.toLowerCase().replace(/[^a-z0-9]+/g, ''),
  }));
  return verified;
}

/**
 * Extracts structured Schema.org `JobPosting` apply URLs from an official employer career page.
 * Zero search API credits consumed.
 */
export async function resolveFromOfficialCareerJsonLd(
  careerUrl: string,
  title: string,
  location?: string | null,
): Promise<LocalAtsResolution | null> {
  if (!careerUrl || !/^https:\/\//i.test(careerUrl)) return null;
  try {
    const res = await fetch(careerUrl, {
      headers: { 'User-Agent': 'MatchVerse-Bot/0.1' },
      signal: AbortSignal.timeout(6_000),
    });
    if (!res.ok) return null;
    const html = await res.text();
    const scripts = [...html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
    const candidates: Array<{ title: string; applyUrl: string; location?: string | null }> = [];
    for (const m of scripts) {
      try {
        const parsed = JSON.parse(m[1].trim());
        const items = Array.isArray(parsed) ? parsed : parsed?.['@graph'] ?? [parsed];
        for (const it of items) {
          if (it?.['@type'] !== 'JobPosting') continue;
          const t = typeof it.title === 'string' ? it.title.trim() : '';
          const u = typeof it.url === 'string' ? it.url.trim() : careerUrl;
          const loc =
            typeof it.jobLocation?.address?.addressLocality === 'string'
              ? it.jobLocation.address.addressLocality
              : null;
          if (t && /^https:\/\//i.test(u)) candidates.push({ title: t, applyUrl: u, location: loc });
        }
      } catch {
        // skip malformed JSON-LD block
      }
    }
    if (!candidates.length) return null;
    const hit = matchJobAgainstAtsList(title, location, candidates);
    if (!hit) return null;
    return {
      url: hit.applyUrl,
      method: 'career_page_jsonld',
      provider: 'jsonld',
      matchedTitle: hit.matchedTitle,
      confidence: hit.score,
    };
  } catch {
    return null;
  }
}

/**
 * Quota-efficient zero-credit resolver executed BEFORE calling Exa/Tavily:
 *   1. Local verified ATS board index (company + normalized title + location)
 *   2. Official company career page JSON-LD `JobPosting` metadata (when website/careers URL exists)
 */
export async function resolveZeroCreditFirst(input: {
  companyName: string;
  title: string;
  location?: string | null;
  requisitionId?: string | null;
  careersUrl?: string | null;
}): Promise<LocalAtsResolution | null> {
  if (!input.companyName.trim() || tokenizeRoleTitle(input.title).length === 0) return null;

  // 1) Local verified ATS board index
  const hit = await resolveViaLiveVerifiedAtsBoards(input.companyName, input.title, input.location);
  if (hit) {
    return {
      url: hit.applyUrl,
      method: 'local_ats_board',
      provider: hit.provider,
      matchedTitle: hit.matchedTitle,
      confidence: hit.score,
    };
  }

  // 2) Structured JobPosting JSON-LD on official employer careers page
  if (input.careersUrl) {
    const jsonLdHit = await resolveFromOfficialCareerJsonLd(input.careersUrl, input.title, input.location);
    if (jsonLdHit) return jsonLdHit;
  }

  return null;
}
