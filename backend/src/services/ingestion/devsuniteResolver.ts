import { fetchAtsBoard, type SupportedAtsType } from './adapters/ats.js';
import { isAggregatorListingHost, sanitizeHttpUrl, upgradeToDirectApplyEndpoint } from './directApply.js';
import { boards } from './urlVerifier.js';

const EXTERNAL_ATS_IN_TEXT_RE =
  /https?:\/\/(?:[a-z0-9-]+\.)*(?:greenhouse\.io|lever\.co|myworkdayjobs\.com|workday\.com|ashbyhq\.com|smartrecruiters\.com|recruitee\.com|rippling\.com|personio\.(?:de|com)|breezy\.hr|pinpointhq\.com|bamboohr\.com|applytojob\.com|teamtailor\.com|keka\.com|darwinbox\.(?:in|com)|zohorecruit\.(?:in|com)|oraclecloud\.com|docs\.google\.com\/forms|forms\.gle|typeform\.com|tally\.so)[^\s"'<>)\]]+/gi;

const CORP_SUFFIX_RE =
  /\b(?:india|in india|inc\.?|llc|ltd\.?|pvt\.?\s*ltd\.?|private limited|corp\.?|corporation|limited|technologies|technology|solutions|labs|group|gmbh|co\.?|ai)\b/gi;

const TITLE_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'in', 'at', 'of', 'to', 'on', 'a', 'an', 'remote', 'hybrid', 'onsite', 'work', 'from', 'home',
]);

export function normalizeCompanyIdentity(name: string): string {
  return name
    .toLowerCase()
    .replace(CORP_SUFFIX_RE, ' ')
    .replace(/[^a-z0-9]+/g, '')
    .trim();
}

export function tokenizeRoleTitle(title: string): string[] {
  return title
    .toLowerCase()
    .replace(/\bfront[- ]?end\b/g, 'frontend')
    .replace(/\bback[- ]?end\b/g, 'backend')
    .replace(/\bfull[- ]?stack\b/g, 'fullstack')
    .replace(/\bsde\b/g, 'software engineer')
    .replace(/\bswe\b/g, 'software engineer')
    .replace(/[^a-z0-9+#\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !TITLE_STOPWORDS.has(t));
}

export function tokenizeLocation(loc: string | null | undefined): string[] {
  if (!loc) return [];
  return loc
    .toLowerCase()
    .replace(/\bbangalore\b/g, 'bengaluru')
    .replace(/\bgurgaon\b/g, 'gurugram')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 3);
}

/**
 * Decode Next.js App Router `self.__next_f.push([1, "..."])` script payloads.
 */
export function extractNextFlightPayload(html: string): string {
  if (!html) return '';
  const chunks: string[] = [];
  const re = /self\.__next_f\.push\(\[\s*1\s*,\s*"((?:[^"\\]|\\.)*)"\s*\]\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    try {
      chunks.push(JSON.parse(`"${m[1]}"`) as string);
    } catch {
      // Ignore malformed chunk
    }
  }
  return chunks.join('');
}

/**
 * Extract a balanced JSON object starting after `key` (e.g. `"job":{`).
 */
export function extractBalancedObject(src: string, key: string): Record<string, unknown> | null {
  const idx = src.indexOf(key);
  if (idx === -1) return null;
  const start = src.indexOf('{', idx + key.length - 1);
  if (start === -1) return null;

  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < src.length; i++) {
    const ch = src[i];
    if (esc) {
      esc = false;
      continue;
    }
    if (ch === '\\' && inStr) {
      esc = true;
      continue;
    }
    if (ch === '"') {
      inStr = !inStr;
      continue;
    }
    if (!inStr) {
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          try {
            return JSON.parse(src.slice(start, i + 1)) as Record<string, unknown>;
          } catch {
            return null;
          }
        }
      }
    }
  }
  return null;
}

export function isPermittedExternalApplyUrl(raw: string | null | undefined): string | null {
  const clean = sanitizeHttpUrl(raw);
  if (!clean) return null;
  try {
    const u = new URL(clean);
    if (u.protocol !== 'https:') return null;
    const host = u.hostname.toLowerCase();
    if (isAggregatorListingHost(host)) return null;
    if (host.includes('accounts.google.com')) return null;
    return upgradeToDirectApplyEndpoint(clean).applyUrl;
  } catch {
    return null;
  }
}

export function extractPublicExternalApplyFromHtml(html: string): {
  url: string | null;
  strategy: 'next_flight' | 'json_ld' | 'description_link' | null;
  companyLogoUrl: string | null;
  requiresAuthOrPro: boolean;
} {
  let companyLogoUrl: string | null = null;
  const requiresAuthOrPro = /\/pricing|upgrade to pro|sign in to apply/i.test(html);

  // Strategy 1: Public Next.js Flight payload `"job":{...}`
  const flight = extractNextFlightPayload(html);
  if (flight) {
    const jobObj = extractBalancedObject(flight, '"job":{');
    if (jobObj) {
      const logo = typeof jobObj.companyLogo === 'string' ? jobObj.companyLogo : typeof jobObj.logo === 'string' ? jobObj.logo : null;
      if (logo && /^https:\/\//i.test(logo) && !/devsunite\.com/i.test(logo)) {
        companyLogoUrl = logo;
      }
      for (const field of ['applylink', 'applyLink', 'applyUrl', 'applicationUrl', 'externalUrl']) {
        const candidate = typeof jobObj[field] === 'string' ? (jobObj[field] as string) : null;
        const ok = isPermittedExternalApplyUrl(candidate);
        if (ok) return { url: ok, strategy: 'next_flight', companyLogoUrl, requiresAuthOrPro };
      }
    }
  }

  // Strategy 2: Schema.org JobPosting JSON-LD
  for (const m of html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const parsed = JSON.parse(m[1]) as Record<string, unknown>;
      const nodes = Array.isArray(parsed['@graph']) ? (parsed['@graph'] as Record<string, unknown>[]) : [parsed];
      for (const node of nodes) {
        if (node?.['@type'] !== 'JobPosting') continue;
        const url = typeof node.url === 'string' ? node.url : null;
        const ok = isPermittedExternalApplyUrl(url);
        if (ok) return { url: ok, strategy: 'json_ld', companyLogoUrl, requiresAuthOrPro };
      }
    } catch {
      // Ignore malformed JSON-LD
    }
  }

  // Strategy 3: Permitted external ATS / form link inside HTML text
  const textMatches = html.match(EXTERNAL_ATS_IN_TEXT_RE) ?? [];
  for (const raw of textMatches) {
    const cleaned = raw.replace(/&amp;/gi, '&').replace(/[.,;:'"]+$/, '');
    const ok = isPermittedExternalApplyUrl(cleaned);
    if (ok) return { url: ok, strategy: 'description_link', companyLogoUrl, requiresAuthOrPro };
  }

  return { url: null, strategy: null, companyLogoUrl, requiresAuthOrPro };
}

export type AtsBoardEntry = readonly [type: string, slug: string, name: string];

export function findVerifiedBoardsForCompany(companyName: string): AtsBoardEntry[] {
  const normTarget = normalizeCompanyIdentity(companyName);
  const rawTarget = companyName.toLowerCase().replace(/[^a-z0-9]+/g, '');
  if (normTarget.length < 2 && rawTarget.length < 2) return [];
  return boards.filter(([, slug, name]) => {
    const normBoard = normalizeCompanyIdentity(name);
    const rawBoard = name.toLowerCase().replace(/[^a-z0-9]+/g, '');
    const rawSlug = slug.toLowerCase().replace(/[^a-z0-9]+/g, '');
    return (
      (normTarget.length >= 2 && (normBoard === normTarget || rawSlug === normTarget)) ||
      (rawTarget.length >= 2 && (rawBoard === rawTarget || rawSlug === rawTarget))
    );
  });
}

export interface AtsBoardJobLite {
  title: string;
  applyUrl: string;
  location?: string | null;
}

export function matchJobAgainstAtsList(
  title: string,
  location: string | null | undefined,
  candidates: AtsBoardJobLite[],
): { applyUrl: string; matchedTitle: string; score: number } | null {
  const targetTokens = tokenizeRoleTitle(title);
  if (targetTokens.length === 0) return null;
  const targetStr = targetTokens.join(' ');
  const targetLoc = new Set(tokenizeLocation(location));

  let best: { applyUrl: string; matchedTitle: string; score: number } | null = null;
  for (const c of candidates) {
    const candTokens = tokenizeRoleTitle(c.title);
    if (!candTokens.length || !c.applyUrl) continue;
    const candStr = candTokens.join(' ');
    let titleScore = 0;
    if (candStr === targetStr) {
      titleScore = 1;
    } else {
      const candSet = new Set(candTokens);
      const hits = targetTokens.filter((t) => candSet.has(t)).length;
      const containment = hits / targetTokens.length;
      const union = new Set([...targetTokens, ...candTokens]).size || 1;
      const jaccard = hits / union;
      if (targetTokens.length < 2 && containment < 1) continue;
      titleScore = containment * 0.65 + jaccard * 0.35;
    }
    if (titleScore < 0.78) continue;

    let locBonus = 0;
    if (targetLoc.size > 0 && c.location) {
      const cLoc = tokenizeLocation(c.location);
      if (cLoc.some((t) => targetLoc.has(t))) locBonus = 0.15;
    }

    // Require high-confidence title match or strong title + location overlap
    if (titleScore < 0.9 && locBonus === 0) continue;
    const safe = isPermittedExternalApplyUrl(c.applyUrl);
    if (!safe) continue;

    const total = titleScore + locBonus;
    if (!best || total > best.score) {
      best = { applyUrl: safe, matchedTitle: c.title, score: total };
    }
  }
  return best;
}

const atsBoardCache = new Map<string, AtsBoardJobLite[] | null>();

export async function resolveViaLiveVerifiedAtsBoards(
  companyName: string,
  title: string,
  location: string | null | undefined,
): Promise<{ applyUrl: string; provider: string; matchedTitle: string; score: number } | null> {
  const matchedBoards = findVerifiedBoardsForCompany(companyName);
  if (!matchedBoards.length) return null;

  for (const [type, slug, name] of matchedBoards) {
    const cacheKey = `${type}:${slug}`;
    let cached = atsBoardCache.get(cacheKey);
    if (cached === undefined) {
      try {
        const fetched = await fetchAtsBoard({
          atsType: type as SupportedAtsType,
          identifier: slug,
          companyName: name,
        });
        cached = fetched
          .filter((j): j is typeof j & { title: string; applyUrl: string } => Boolean(j.title && j.applyUrl))
          .map((j) => ({ title: j.title, applyUrl: j.applyUrl, location: j.location }));
      } catch {
        cached = null;
      }
      atsBoardCache.set(cacheKey, cached ?? null);
    }
    if (!cached?.length) continue;
    const hit = matchJobAgainstAtsList(title, location, cached);
    if (hit) return { ...hit, provider: type };
  }
  return null;
}

export function clearDevsUniteResolverCache(): void {
  atsBoardCache.clear();
}
