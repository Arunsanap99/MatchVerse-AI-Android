/**
 * Direct TypeScript port of AlloteMeTech's `server/src/services/logoFinderService.js`.
 *
 * Source: https://github.com/shivam222343/AlloteMeTech (commit 9d6522e)
 * Reused with owner permission confirmed by the user.
 *
 * Compatibility note:
 * - Preserves the exact ATS_DOMAINS, extractDomain, cleanCompanyName, verifyImageUrl,
 *   query order, relevance/trash filters, and WebP -> SVG/PNG -> SimpleIcons -> Clearbit
 *   -> Google Favicon (t2.gstatic.com/faviconV2) fallback hierarchy.
 * - Optional `rejectSvgForMobile` (default `true` for React Native Android `<Image>`
 *   compatibility) skips `.svg` candidates when storing logos for the mobile app.
 *   Set `rejectSvgForMobile: false` for exact raw parity with the JS original.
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
  'alloteme.com',
] as const;

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

export function extractDomain(website?: string | null, slug?: string | null): string {
  if (website && typeof website === 'string') {
    try {
      let host = website.replace(/^https?:\/\//i, '').split('/')[0].toLowerCase();
      host = host.replace(/^www\./, '').split(':')[0];
      const isAts = ATS_DOMAINS.some((d) => host.includes(d));
      if (!isAts && host.includes('.')) {
        return host;
      }
    } catch {
      // fall through
    }
  }
  const cleanSlug = (slug || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]/g, '');
  return `${cleanSlug}.com`;
}

export function cleanCompanyName(name?: string | null): string {
  if (!name || typeof name !== 'string') return '';
  return name
    .replace(/\b(inc|corp|llc|ltd|limited|corporation|technologies|solutions|group|gmbh|pvt|co)\b\.?/gi, '')
    .trim();
}

export async function verifyImageUrl(url: string | null | undefined, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  if (!url || typeof url !== 'string') return false;
  try {
    const res = await fetchImpl(url, {
      method: 'HEAD',
      redirect: 'follow',
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'image/avif,image/webp,image/*,*/*;q=0.8',
      },
      signal: AbortSignal.timeout(3500),
    });
    const ctype = (res.headers.get('content-type') || '').toLowerCase();
    const clen = parseInt(res.headers.get('content-length') || '0', 10);
    if (res.status === 200 && (!clen || clen > 200) && (!ctype || ctype.includes('image') || ctype.includes('octet-stream'))) {
      return true;
    }
  } catch {
    // unreachable
  }
  return false;
}

export interface FindCompanyLogoInput {
  name?: string | null;
  slug?: string | null;
  website?: string | null;
  platform?: string | null;
  preferWebp?: boolean;
  /** RN Android `<Image>` compatibility guard; set `false` for exact raw JS parity. */
  rejectSvgForMobile?: boolean;
}

export interface FoundCompanyLogo {
  url: string;
  format: string;
  source: string;
}

export async function findCompanyLogo({
  name,
  slug,
  website,
  preferWebp = true,
  rejectSvgForMobile = true,
}: FindCompanyLogoInput): Promise<FoundCompanyLogo> {
  const cleanName = cleanCompanyName(name) || name || slug || '';
  const cleanSlug = (slug || '').toLowerCase().trim();
  const domain = extractDomain(website, cleanSlug);

  // Search queries targeting webp format (exact original order)
  const queries = [
    `"${cleanName}" company logo webp`,
    `"${cleanSlug}" logo webp`,
    `"${cleanName}" logo format:webp`,
    `"${cleanName}" logo site:wikimedia.org`,
    `"${cleanName}" company logo vector`,
    `"${cleanName}" company logo png`,
  ];

  for (const q of queries) {
    try {
      const res = await fetch(`https://www.bing.com/images/search?q=${encodeURIComponent(q)}&first=1`, {
        headers: {
          'User-Agent': USER_AGENT,
          'Accept-Language': 'en-US,en;q=0.9',
        },
        signal: AbortSignal.timeout(4500),
      });
      if (!res.ok) continue;
      const html = await res.text();
      const mMatches = html.match(/murl&quot;:&quot;(https?:[^&]+)&quot;/g);
      if (!mMatches || mMatches.length === 0) continue;

      const urls = mMatches
        .map((m) => {
          try {
            return decodeURIComponent(m.replace(/^murl&quot;:&quot;/, '').replace(/&quot;$/, ''));
          } catch {
            return '';
          }
        })
        .filter(Boolean);

      // 1. If preferWebp, check for webp candidates first
      if (preferWebp) {
        for (const u of urls) {
          const lower = u.toLowerCase();
          const isWebp = lower.includes('.webp') || lower.includes('format=webp');
          const isRelevant =
            lower.includes('logo') ||
            lower.includes('icon') ||
            lower.includes('brand') ||
            lower.includes(cleanSlug);
          const isTrash =
            lower.includes('placeholder') ||
            lower.includes('banner') ||
            lower.includes('1x1') ||
            lower.includes('dummy') ||
            lower.includes('stock');

          if (isWebp && isRelevant && !isTrash) {
            const ok = await verifyImageUrl(u);
            if (ok) {
              return { url: u, format: 'webp', source: 'bing-webp' };
            }
          }
        }
      }

      // 2. Check for clean SVG or PNG from results
      for (const u of urls) {
        const lower = u.toLowerCase();
        const isSvg = lower.includes('.svg');
        const isPng = lower.includes('.png');
        const isSvgOrPng = isSvg || isPng;
        if (rejectSvgForMobile && isSvg) continue;
        const isRelevant = lower.includes('logo') || lower.includes('icon') || lower.includes(cleanSlug);
        const isTrash =
          lower.includes('placeholder') ||
          lower.includes('banner') ||
          lower.includes('1x1') ||
          lower.includes('dummy') ||
          lower.includes('stock');

        if (isSvgOrPng && isRelevant && !isTrash) {
          const ok = await verifyImageUrl(u);
          if (ok) {
            const format = isSvg ? 'svg' : 'png';
            return { url: u, format, source: `bing-${format}` };
          }
        }
      }
    } catch {
      // try next query
    }
  }

  // Fallback 1: SimpleIcons SVG (skipped when rejectSvgForMobile is true)
  if (!rejectSvgForMobile) {
    try {
      const simpleUrl = `https://cdn.simpleicons.org/${cleanSlug}`;
      const ok = await verifyImageUrl(simpleUrl);
      if (ok) {
        return { url: simpleUrl, format: 'svg', source: 'simpleicons' };
      }
    } catch {
      // next fallback
    }
  }

  // Fallback 2: Clearbit
  try {
    const clearbitUrl = `https://logo.clearbit.com/${domain}`;
    const ok = await verifyImageUrl(clearbitUrl);
    if (ok) {
      return { url: clearbitUrl, format: 'png', source: 'clearbit' };
    }
  } catch {
    // next fallback
  }

  // Fallback 3: Google Favicon High-Res (128px)
  const gfav = `https://t2.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=http://${domain}&size=128`;
  return { url: gfav, format: 'png', source: 'google-favicon' };
}
