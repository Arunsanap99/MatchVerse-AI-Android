/**
 * Verified official company logo discovery engine for MatchVerse AI.
 *
 * Uses ONLY verifiable, legitimate sources:
 * 1. Official website metadata (JSON-LD Organization.logo, apple-touch-icon, brand og:image)
 * 2. Verified Wikidata P154 logo image (via Wikimedia Commons thumbnail PNG)
 * 3. Google FaviconV2 (128px) ONLY for verified non-ATS employer domains
 *
 * Explicitly REMOVED:
 * - Guessed `${slug}.com` domains
 * - Unverified Bing Image Search scraping
 * - Deprecated Clearbit Logo API (`logo.clearbit.com`)
 */

export const ATS_DOMAINS = [
  'greenhouse.io',
  'ashbyhq.com',
  'myworkdayjobs.com',
  'workable.com',
  'smartrecruiters.com',
  'lever.co',
  'rippling.com',
  'jobvite.com',
  'recruitee.com',
  'bamboohr.com',
  'hiredoor.in',
  'hiredoor.com',
  'devsunite.com',
  'alloteme.com',
  'linkedin.com',
  'naukri.com',
  'indeed.com',
  'internshala.com',
  'unstop.com',
] as const;

const USER_AGENT = 'MatchVerse-Bot/1.0 (+https://matchverse-ai-android.onrender.com)';

export function extractDomain(website?: string | null): string | null {
  if (!website || typeof website !== 'string') return null;
  try {
    const raw = website.trim();
    const parsed = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    if (!host.includes('.') || /(^|\.)(localhost|local|internal|example\.com)$/i.test(host)) return null;
    if (ATS_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`))) return null;
    return host;
  } catch {
    return null;
  }
}

export function cleanCompanyName(name?: string | null): string {
  if (!name || typeof name !== 'string') return '';
  return name
    .replace(/\b(inc|corp|llc|ltd|limited|corporation|technologies|solutions|group|gmbh|pvt|private|co)\b\.?/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function formatFromUrlOrType(url: string, contentType: string): string {
  const low = (url + ' ' + contentType).toLowerCase();
  if (low.includes('webp')) return 'webp';
  if (low.includes('svg')) return 'svg';
  if (low.includes('jpeg') || low.includes('jpg')) return 'jpg';
  if (low.includes('x-icon') || low.includes('.ico')) return 'ico';
  return 'png';
}

export async function verifyImageUrl(
  url: string | null | undefined,
  fetchImpl: typeof fetch = fetch,
  rejectSvgForMobile = true,
): Promise<{ ok: boolean; format: string }> {
  if (!url || typeof url !== 'string') return { ok: false, format: '' };
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') return { ok: false, format: '' };
    if (/hiredoor\.in|clearbit\.com/i.test(parsed.hostname)) return { ok: false, format: '' };
  } catch {
    return { ok: false, format: '' };
  }
  if (rejectSvgForMobile && /\.svg(\?|#|$)/i.test(url)) return { ok: false, format: '' };

  try {
    const res = await fetchImpl(url, {
      method: 'HEAD',
      redirect: 'follow',
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'image/webp,image/png,image/jpeg,image/*,*/*;q=0.5',
      },
      signal: AbortSignal.timeout(4000),
    });
    const ctype = (res.headers.get('content-type') || '').toLowerCase();
    const clen = Number.parseInt(res.headers.get('content-length') || '0', 10);
    if (rejectSvgForMobile && ctype.includes('svg')) return { ok: false, format: '' };
    if (
      res.status === 200 &&
      (!clen || clen > 200) &&
      (ctype.includes('image/') || ctype.includes('octet-stream'))
    ) {
      return { ok: true, format: formatFromUrlOrType(url, ctype) };
    }
  } catch {
    // unreachable
  }
  return { ok: false, format: '' };
}

export interface FindCompanyLogoInput {
  name?: string | null;
  slug?: string | null;
  website?: string | null;
  platform?: string | null;
  preferWebp?: boolean;
  /** RN Android `<Image>` compatibility guard; skips `.svg` candidates when `true`. */
  rejectSvgForMobile?: boolean;
}

export interface FoundCompanyLogo {
  url: string;
  format: string;
  source: string;
  verifiedAt: string;
}

async function discoverFromOfficialWebsite(
  domain: string,
  rejectSvgForMobile: boolean,
): Promise<FoundCompanyLogo | null> {
  try {
    const res = await fetch(`https://${domain}`, {
      redirect: 'follow',
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'text/html,application/xhtml+xml',
      },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    const html = (await res.text()).slice(0, 120_000);
    const candidates: Array<{ url: string; source: string }> = [];

    // 1. JSON-LD Organization.logo
    for (const m of html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
      try {
        const parsed = JSON.parse(m[1].trim());
        const stack: unknown[] = [parsed];
        for (let i = 0; i < stack.length && i < 60; i++) {
          const item = stack[i];
          if (Array.isArray(item)) {
            stack.push(...item);
            continue;
          }
          if (!item || typeof item !== 'object') continue;
          const obj = item as Record<string, unknown>;
          if (obj['@graph']) stack.push(obj['@graph']);
          const logo = obj.logo;
          if (typeof logo === 'string') {
            candidates.push({ url: new URL(logo, `https://${domain}`).href, source: 'official-jsonld' });
          } else if (logo && typeof logo === 'object' && typeof (logo as Record<string, unknown>).url === 'string') {
            candidates.push({
              url: new URL(String((logo as Record<string, unknown>).url), `https://${domain}`).href,
              source: 'official-jsonld',
            });
          }
        }
      } catch {
        // Ignore malformed JSON-LD
      }
    }

    // 2. Apple touch icon (high-res raster PNG, ideal for Android cards)
    for (const m of html.matchAll(/<link[^>]*rel=["'][^"']*apple-touch-icon[^"']*["'][^>]*href=["']([^"']+)["'][^>]*>/gi)) {
      try {
        candidates.push({ url: new URL(m[1], `https://${domain}`).href, source: 'apple-touch-icon' });
      } catch {
        // ignore invalid URL
      }
    }
    for (const m of html.matchAll(/<link[^>]*href=["']([^"']+)["'][^>]*rel=["'][^"']*apple-touch-icon[^"']*["'][^>]*>/gi)) {
      try {
        candidates.push({ url: new URL(m[1], `https://${domain}`).href, source: 'apple-touch-icon' });
      } catch {
        // ignore invalid URL
      }
    }

    // 3. Brand og:image (only if URL explicitly hints logo/icon/brand)
    const ogMatch = html.match(/<meta[^>]*property=["']og:image["'][^>]*content=["']([^"']+)["'][^>]*>/i);
    if (ogMatch?.[1] && /logo|icon|brand/i.test(ogMatch[1])) {
      try {
        candidates.push({ url: new URL(ogMatch[1], `https://${domain}`).href, source: 'official-og-logo' });
      } catch {
        // ignore invalid URL
      }
    }

    const seen = new Set<string>();
    for (const c of candidates) {
      if (seen.has(c.url)) continue;
      seen.add(c.url);
      const v = await verifyImageUrl(c.url, fetch, rejectSvgForMobile);
      if (v.ok) {
        return { url: c.url, format: v.format, source: c.source, verifiedAt: new Date().toISOString() };
      }
    }
  } catch {
    // Official site unreachable or blocked
  }
  return null;
}

async function discoverFromWikidata(name: string, rejectSvgForMobile: boolean): Promise<FoundCompanyLogo | null> {
  const cleaned = cleanCompanyName(name);
  if (!cleaned || cleaned.length < 3) return null;
  try {
    const searchUrl =
      `https://www.wikidata.org/w/api.php?action=wbsearchentities&format=json&language=en&limit=2&search=${encodeURIComponent(cleaned)}`;
    const sRes = await fetch(searchUrl, {
      headers: { 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(4000),
    });
    if (!sRes.ok) return null;
    const sJson = (await sRes.json()) as { search?: Array<{ id: string; label?: string; description?: string }> };
    const hit = (sJson.search ?? []).find((e) => {
      const desc = (e.description ?? '').toLowerCase();
      return (
        (e.label ?? '').toLowerCase() === cleaned.toLowerCase() &&
        /company|corporation|enterprise|software|bank|startup|firm|technology|manufacturer|retailer|airline|telecom|group/.test(desc)
      );
    });
    if (!hit?.id) return null;

    const entUrl = `https://www.wikidata.org/w/api.php?action=wbgetentities&format=json&props=claims&ids=${encodeURIComponent(hit.id)}`;
    const eRes = await fetch(entUrl, {
      headers: { 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(4000),
    });
    if (!eRes.ok) return null;
    const eJson = (await eRes.json()) as {
      entities?: Record<string, { claims?: { P154?: Array<{ mainsnak?: { datavalue?: { value?: string } } }> } }>;
    };
    const filename = eJson.entities?.[hit.id]?.claims?.P154?.[0]?.mainsnak?.datavalue?.value;
    if (!filename) return null;

    const commonsUrl = `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(filename)}?width=256`;
    const v = await verifyImageUrl(commonsUrl, fetch, rejectSvgForMobile);
    if (v.ok) {
      return { url: commonsUrl, format: v.format, source: 'wikidata-p154', verifiedAt: new Date().toISOString() };
    }
  } catch {
    // Wikidata lookup non-fatal
  }
  return null;
}

export async function findCompanyLogo({
  name,
  website,
  rejectSvgForMobile = true,
}: FindCompanyLogoInput): Promise<FoundCompanyLogo | null> {
  const domain = extractDomain(website);

  // 1. Official website metadata (JSON-LD Organization.logo, apple-touch-icon, brand og:image)
  if (domain) {
    const fromSite = await discoverFromOfficialWebsite(domain, rejectSvgForMobile);
    if (fromSite) return fromSite;
  }

  // 2. Verified Wikidata P154 logo image
  if (name) {
    const fromWiki = await discoverFromWikidata(name, rejectSvgForMobile);
    if (fromWiki) return fromWiki;
  }

  // 3. Google FaviconV2 (128px) ONLY for verified non-ATS employer domains (never guessed .com)
  if (domain) {
    const gfav = `https://t2.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=https://${domain}&size=128`;
    const v = await verifyImageUrl(gfav, fetch, rejectSvgForMobile);
    if (v.ok) {
      return { url: gfav, format: v.format || 'png', source: 'domain-favicon', verifiedAt: new Date().toISOString() };
    }
  }

  // Return null so UI shows clean initials fallback instead of a wrong/guessed logo
  return null;
}
