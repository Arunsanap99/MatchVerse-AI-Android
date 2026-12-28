import dns from 'node:dns/promises';
import net from 'node:net';

import { getSupabaseAdminClient, getSupabasePublicClient } from '../lib/supabase.js';

export interface CompanyBrand {
  id: string | null;
  name: string;
  domain: string | null;
  logoUrl: string | null;
  logoSource: string | null;
  website: string | null;
  careersUrl: string | null;
  verified: boolean;
  updatedAt: string;
}

export interface CompanyOverview extends CompanyBrand {
  description: string | null;
  industry: string | null;
  headquarters: string | null;
  foundedYear: number | null;
  employeeSize: string | null;
  companyType: string | null;
  linkedinUrl: string | null;
  metadataSource: string | null;
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const SHARED_NON_EMPLOYER_HOSTS = [
  'greenhouse.io',
  'lever.co',
  'ashbyhq.com',
  'workable.com',
  'smartrecruiters.com',
  'myworkdayjobs.com',
  'myworkdaysite.com',
  'workday.com',
  'recruitee.com',
  'personio.de',
  'personio.com',
  'breezy.hr',
  'pinpointhq.com',
  'jazzhr.com',
  'applytojob.com',
  'bamboohr.com',
  'dover.com',
  'rippling.com',
  'teamtailor.com',
  'jobvite.com',
  'icims.com',
  'successfactors.com',
  'successfactors.eu',
  'taleo.net',
  'oraclecloud.com',
  'zohorecruit.com',
  'zohorecruit.in',
  'comeet.co',
  'manatal.com',
  'keka.com',
  'darwinbox.in',
  'darwinbox.com',
  'turbohire.co',
  'linkedin.com',
  'indeed.com',
  'naukri.com',
  'glassdoor.com',
  'glassdoor.co.in',
  'internshala.com',
  'unstop.com',
  'wellfound.com',
  'angel.co',
  'ziprecruiter.com',
  'monster.com',
  'dice.com',
  'builtin.com',
  'remotive.com',
  'remoteok.com',
  'weworkremotely.com',
  'jobicy.com',
  'devsunite.com',
  'himalayas.app',
  'hiredoor.in',
  'workingnomads.com',
  'jobspresso.co',
  'nodesk.co',
  'cryptojobslist.com',
  'jobtechdev.se',
  'jobbank.gc.ca',
  'cutshort.io',
  'foundit.in',
  'shine.com',
  'instahyre.com',
  'hirist.tech',
  'apna.co',
  'hasjob.co',
  'ycombinator.com',
  'workatastartup.com',
  'freshteam.com',
  'arbetsformedlingen.se',
  'adzuna.com',
  'adzuna.in',
  'docs.google.com',
  'forms.gle',
  'typeform.com',
  'airtable.com',
  'notion.site',
  'notion.so',
  'bit.ly',
  'tinyurl.com',
  'linktr.ee',
  'example.com',
  'example.org',
  'example.invalid',
  'localhost',
];

const TWO_PART_TLDS = new Set([
  'co.uk',
  'org.uk',
  'ac.uk',
  'co.in',
  'net.in',
  'org.in',
  'com.au',
  'net.au',
  'org.au',
  'com.br',
  'co.jp',
  'co.nz',
  'com.sg',
  'co.za',
  'com.mx',
  'com.pe',
  'co.id',
  'com.ph',
  'com.tr',
  'com.hk',
  'com.tw',
  'co.il',
  'co.kr',
]);

const SUBDOMAIN_STRIP_PREFIXES = new Set([
  'www',
  'careers',
  'career',
  'jobs',
  'job',
  'apply',
  'talent',
  'hiring',
  'recruit',
  'recruiting',
  'people',
  'life',
  'work',
  'boards',
  'job-boards',
]);

const CACHE_HIT_TTL_MS = 6 * 60 * 60 * 1000;
const CACHE_MISS_TTL_MS = 60 * 60 * 1000;
const MAX_CACHE_ENTRIES = 800;
const FETCH_TIMEOUT_MS = 4_500;
const MAX_HTML_BYTES = 256 * 1024;
const MAX_REDIRECTS = 3;
const MAX_CONCURRENT_ENRICH = 2;
const MAX_QUEUE_SIZE = 60;

const brandCache = new Map<string, CacheEntry<CompanyOverview>>();
const inflightEnrich = new Map<string, Promise<CompanyOverview>>();
const enrichQueue: (() => Promise<void>)[] = [];
let activeEnrichCount = 0;

function setBoundedCache<T>(map: Map<string, CacheEntry<T>>, key: string, value: T, ttlMs: number): void {
  if (map.size >= MAX_CACHE_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest) map.delete(oldest);
  }
  map.set(key, { value, expiresAt: Date.now() + ttlMs });
}

export function isSharedNonEmployerHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/\.$/, '');
  if (!host || !host.includes('.')) return true;
  if (net.isIP(host) !== 0) return true;
  if (/(^|\.)arbeitnow\./i.test(host)) return true;
  return SHARED_NON_EMPLOYER_HOSTS.some((shared) => host === shared || host.endsWith('.' + shared));
}

export function normalizeEmployerDomain(hostname: string): string | null {
  const host = hostname.trim().toLowerCase().replace(/\.$/, '');
  if (isSharedNonEmployerHost(host)) return null;
  const parts = host.split('.').filter(Boolean);
  if (parts.length < 2) return null;

  const lastTwo = parts.slice(-2).join('.');
  const suffixLen = TWO_PART_TLDS.has(lastTwo) && parts.length >= 3 ? 3 : 2;
  const baseParts = parts.slice(-suffixLen);
  const subParts = parts.slice(0, -suffixLen);

  // Keep non-careers subdomains only if not a common prefix; otherwise collapse to registrable domain.
  if (subParts.length === 0 || subParts.every((p) => SUBDOMAIN_STRIP_PREFIXES.has(p))) {
    return baseParts.join('.');
  }
  // If nested careers subdomain like careers.emea.company.com, collapse cleanly.
  if (subParts.some((p) => p === 'careers' || p === 'jobs' || p === 'talent')) {
    return baseParts.join('.');
  }
  return host.replace(/^www\./, '');
}

export function extractVerifiedDomain(rawUrl?: string | null): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const u = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`);
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    return normalizeEmployerDomain(u.hostname);
  } catch {
    return null;
  }
}

export function isValidHttpsUrl(rawUrl?: string | null): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'https:' || u.username || u.password) return null;
    if (!u.hostname.includes('.') || net.isIP(u.hostname) !== 0) return null;
    const h = u.hostname.toLowerCase();
    if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) return null;
    return u.toString();
  } catch {
    return null;
  }
}

export function isRasterLogoUrl(rawUrl?: string | null): boolean {
  const valid = isValidHttpsUrl(rawUrl);
  if (!valid) return false;
  try {
    const u = new URL(valid);
    const p = u.pathname.toLowerCase();
    const h = u.hostname.toLowerCase();
    // React Native Android <Image> does not reliably decode remote .svg files.
    if (p.endsWith('.svg') || p.endsWith('.svgz')) return false;
    // Reject logos hosted directly on shared job-board/aggregator domains.
    if (isSharedNonEmployerHost(h)) return false;
    // Reject Google favicon proxy URLs pointing to shared job-board/aggregator domains.
    if ((h === 'www.google.com' || h === 'google.com') && p.startsWith('/s2/favicons')) {
      const targetDomain = u.searchParams.get('domain');
      if (!targetDomain || isSharedNonEmployerHost(targetDomain)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const norm = ip.toLowerCase();
    if (norm === '::1' || norm === '::') return true;
    if (norm.startsWith('fc') || norm.startsWith('fd') || norm.startsWith('fe80')) return true;
    if (norm.startsWith('::ffff:')) return isPrivateIp(norm.slice(7));
    return false;
  }
  return true;
}

async function assertPublicHost(hostname: string): Promise<void> {
  const clean = hostname.trim().toLowerCase();
  if (!clean || clean === 'localhost' || clean.endsWith('.local') || clean.endsWith('.internal')) {
    throw new Error('Blocked host');
  }
  if (net.isIP(clean) !== 0) {
    if (isPrivateIp(clean)) throw new Error('Blocked private IP');
    return;
  }
  const addrs = await dns.lookup(clean, { all: true, verbatim: true });
  if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) {
    throw new Error('Host resolved to private IP');
  }
}

export async function safeFetch(
  urlStr: string,
  options: { method?: 'GET' | 'HEAD'; accept?: string; maxBytes?: number; timeoutMs?: number; rejectHost?: (host: string) => boolean } = {},
  redirectsLeft = MAX_REDIRECTS,
): Promise<{ status: number; contentType: string; finalUrl: string; body: string } | null> {
  const valid = isValidHttpsUrl(urlStr);
  if (!valid) return null;
  const parsed = new URL(valid);
  if (parsed.port || options.rejectHost?.(parsed.hostname)) return null;
  try { await assertPublicHost(parsed.hostname); } catch { return null; }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), options.timeoutMs ?? FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(valid, {
      method: options.method ?? 'GET',
      redirect: 'manual',
      signal: ctrl.signal,
      headers: {
        Accept: options.accept ?? 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
        'User-Agent': 'MatchVerseBot/1.0 (+https://github.com/Arunsanap99/MatchVerse-AI-Android)',
      },
    });

    if (res.status >= 300 && res.status < 400 && redirectsLeft > 0) {
      const loc = res.headers.get('location');
      if (!loc) return null;
      const nextUrl = new URL(loc, valid).toString();
      return await safeFetch(nextUrl, options, redirectsLeft - 1);
    }

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (options.method === 'HEAD') {
      return { status: res.status, contentType, finalUrl: valid, body: '' };
    }
    if (!res.ok) return null;

    const maxBytes = options.maxBytes ?? MAX_HTML_BYTES;
    const reader = res.body?.getReader();
    if (!reader) return { status: res.status, contentType, finalUrl: valid, body: '' };
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        const remaining = maxBytes - total;
        chunks.push(value.byteLength > remaining ? value.subarray(0, remaining) : value);
        total += Math.min(value.byteLength, remaining);
      }
    }
    void reader.cancel().catch(() => {});
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return {
      status: res.status,
      contentType,
      finalUrl: valid,
      body: new TextDecoder('utf-8', { fatal: false }).decode(merged),
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_, d) => {
      const code = Number(d);
      return Number.isFinite(code) && code > 0 && code < 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/\s+/g, ' ')
    .trim();
}

function readAttr(tag: string, attr: string): string | null {
  const re = new RegExp(`\\b${attr}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>` + '`]+))', 'i');
  const m = re.exec(tag);
  const val = m ? (m[1] ?? m[2] ?? m[3] ?? '') : '';
  return val ? decodeHtmlEntities(val) : null;
}

function resolveAbsoluteHttps(raw: string | null | undefined, baseUrl: string): string | null {
  if (!raw) return null;
  try {
    return isValidHttpsUrl(new URL(raw, baseUrl).toString());
  } catch {
    return null;
  }
}

function normalizeLinkedInCompanyUrl(raw?: string | null): string | null {
  const valid = isValidHttpsUrl(raw);
  if (!valid) return null;
  try {
    const u = new URL(valid);
    const host = u.hostname.toLowerCase();
    if (host !== 'linkedin.com' && !host.endsWith('.linkedin.com')) return null;
    if (!/^\/company\/[a-zA-Z0-9._-]+\/?/.test(u.pathname)) return null;
    const slug = u.pathname.match(/^\/company\/([a-zA-Z0-9._-]+)/)?.[1];
    return slug ? `https://www.linkedin.com/company/${slug}` : null;
  } catch {
    return null;
  }
}

function parseYear(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  const s = String(raw);
  const m = s.match(/\b(1[789]\d{2}|20[0-2]\d)\b/);
  if (!m) return null;
  const y = Number(m[1]);
  return y >= 1750 && y <= new Date().getUTCFullYear() ? y : null;
}

function formatEmployeeSize(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return `${Math.round(raw).toLocaleString('en-US')} employees`;
  }
  if (typeof raw === 'object') {
    const obj = raw as { value?: unknown; minValue?: unknown; maxValue?: unknown };
    if (obj.value !== undefined) return formatEmployeeSize(obj.value);
    if (obj.minValue !== undefined && obj.maxValue !== undefined) {
      const a = Number(obj.minValue);
      const b = Number(obj.maxValue);
      if (Number.isFinite(a) && Number.isFinite(b) && a > 0 && b >= a) {
        return `${Math.round(a).toLocaleString('en-US')}–${Math.round(b).toLocaleString('en-US')} employees`;
      }
    }
  }
  const s = String(raw).trim();
  if (!s || s.length > 60) return null;
  return /employee/i.test(s) ? s : /^\d[\d,\s+-]*$/.test(s) ? `${s} employees` : null;
}

export interface ParsedHtmlMetadata {
  logoUrl: string | null;
  logoSource: string | null;
  description: string | null;
  industry: string | null;
  headquarters: string | null;
  foundedYear: number | null;
  employeeSize: string | null;
  companyType: string | null;
  linkedinUrl: string | null;
  careersUrl: string | null;
}

export function parseCompanyHtmlMetadata(html: string, pageUrl: string): ParsedHtmlMetadata {
  const result: ParsedHtmlMetadata = {
    logoUrl: null,
    logoSource: null,
    description: null,
    industry: null,
    headquarters: null,
    foundedYear: null,
    employeeSize: null,
    companyType: null,
    linkedinUrl: null,
    careersUrl: null,
  };

  if (!html) return result;

  // 1. JSON-LD Organization metadata (highest trust).
  const jsonLdMatches = html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi);
  for (const m of jsonLdMatches) {
    try {
      const parsed = JSON.parse(m[1].trim());
      const nodes: unknown[] = [];
      const collect = (node: unknown) => {
        if (!node || typeof node !== 'object') return;
        if (Array.isArray(node)) {
          node.forEach(collect);
          return;
        }
        const obj = node as Record<string, unknown>;
        nodes.push(obj);
        if (Array.isArray(obj['@graph'])) obj['@graph'].forEach(collect);
      };
      collect(parsed);

      for (const rawNode of nodes) {
        const node = rawNode as Record<string, unknown>;
        const rawType = node['@type'];
        const types = Array.isArray(rawType) ? rawType.map(String) : typeof rawType === 'string' ? [rawType] : [];
        if (!types.some((t) => /^(Organization|Corporation|LocalBusiness|NGO|EducationalOrganization)$/i.test(t))) {
          continue;
        }

        if (!result.logoUrl) {
          const logoField = node.logo;
          const rawLogo =
            typeof logoField === 'string'
              ? logoField
              : logoField && typeof logoField === 'object'
                ? String((logoField as Record<string, unknown>).url || (logoField as Record<string, unknown>).contentUrl || '')
                : '';
          const candidate = resolveAbsoluteHttps(rawLogo, pageUrl);
          if (candidate && isRasterLogoUrl(candidate)) {
            result.logoUrl = candidate;
            result.logoSource = 'official_jsonld';
          }
        }
        if (!result.description && typeof node.description === 'string') {
          const desc = decodeHtmlEntities(node.description).slice(0, 600);
          if (desc.length >= 20) result.description = desc;
        }
        if (!result.industry && typeof node.industry === 'string') {
          result.industry = decodeHtmlEntities(node.industry).slice(0, 80);
        }
        if (!result.foundedYear && node.foundingDate) {
          result.foundedYear = parseYear(node.foundingDate);
        }
        if (!result.employeeSize && node.numberOfEmployees) {
          result.employeeSize = formatEmployeeSize(node.numberOfEmployees);
        }
        if (!result.headquarters && node.address && typeof node.address === 'object') {
          const addr = node.address as Record<string, unknown>;
          const parts = [addr.addressLocality, addr.addressRegion, addr.addressCountry]
            .map((v) => (typeof v === 'string' ? decodeHtmlEntities(v) : v && typeof v === 'object' ? String((v as Record<string, unknown>).name || '') : ''))
            .filter(Boolean);
          if (parts.length) result.headquarters = [...new Set(parts)].join(', ').slice(0, 120);
        }
        if (!result.linkedinUrl && node.sameAs) {
          const sameAs = Array.isArray(node.sameAs) ? node.sameAs : [node.sameAs];
          for (const item of sameAs) {
            const li = typeof item === 'string' ? normalizeLinkedInCompanyUrl(item) : null;
            if (li) {
              result.linkedinUrl = li;
              break;
            }
          }
        }
      }
    } catch {
      // Ignore malformed JSON-LD blocks
    }
  }

  // 2. Icon <link> candidates (apple-touch-icon preferred for crisp square PNG rendering).
  if (!result.logoUrl) {
    const iconCandidates: { url: string; score: number; source: string }[] = [];
    for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
      const tag = m[0];
      const rel = (readAttr(tag, 'rel') || '').toLowerCase();
      if (!/(apple-touch-icon|icon)/i.test(rel)) continue;
      if (/mask-icon/i.test(rel)) continue;
      const href = resolveAbsoluteHttps(readAttr(tag, 'href'), pageUrl);
      if (!href || !isRasterLogoUrl(href)) continue;

      const sizes = readAttr(tag, 'sizes') || '';
      const maxDim = Math.max(
        0,
        ...[...sizes.matchAll(/(\d+)\s*x\s*(\d+)/gi)].map((d) => Math.max(Number(d[1]), Number(d[2]))),
      );
      let score = 0;
      let source = 'official_icon';
      if (rel.includes('apple-touch-icon')) {
        score = 100 + Math.min(maxDim, 512);
        source = 'official_apple_touch_icon';
      } else if (/\.png(\?|$)/i.test(href)) {
        score = 50 + Math.min(maxDim, 512);
      } else if (/\.webp(\?|$)/i.test(href)) {
        score = 45 + Math.min(maxDim, 512);
      } else {
        score = 20 + Math.min(maxDim, 128);
      }
      iconCandidates.push({ url: href, score, source });
    }
    iconCandidates.sort((a, b) => b.score - a.score);
    if (iconCandidates[0]) {
      result.logoUrl = iconCandidates[0].url;
      result.logoSource = iconCandidates[0].source;
    }
  }

  // 3. Meta description fallback.
  if (!result.description) {
    for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
      const tag = m[0];
      const name = (readAttr(tag, 'property') || readAttr(tag, 'name') || '').toLowerCase();
      if (name === 'og:description' || name === 'description') {
        const content = readAttr(tag, 'content');
        if (content && content.length >= 25) {
          result.description = content.slice(0, 600);
          if (name === 'og:description') break;
        }
      }
    }
  }

  // 4. Official LinkedIn & Careers links explicitly placed on the company's own site.
  const baseDomain = extractVerifiedDomain(pageUrl);
  for (const m of html.matchAll(/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>/gi)) {
    const rawHref = decodeHtmlEntities(m[1]);
    if (!result.linkedinUrl && /linkedin\.com\/company\//i.test(rawHref)) {
      const li = normalizeLinkedInCompanyUrl(rawHref);
      if (li) result.linkedinUrl = li;
    }
    if (!result.careersUrl && /\/(careers?|jobs?)(\/|$|\?)/i.test(rawHref)) {
      const abs = resolveAbsoluteHttps(rawHref, pageUrl);
      if (abs && baseDomain && extractVerifiedDomain(abs) === baseDomain) {
        result.careersUrl = abs;
      }
    }
    if (result.linkedinUrl && result.careersUrl) break;
  }

  return result;
}

interface WikidataEnrichment {
  description: string | null;
  industry: string | null;
  headquarters: string | null;
  foundedYear: number | null;
  employeeSize: string | null;
  companyType: string | null;
  linkedinUrl: string | null;
  logoUrl: string | null;
}

export async function fetchWikidataByDomain(domain: string): Promise<WikidataEnrichment | null> {
  const cleanDomain = domain.trim().toLowerCase();
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(cleanDomain)) return null;

  // Strictly match Wikidata official website property (P856) against verified domain — never name alone!
  const sparql = `
    SELECT ?item ?itemDescription ?industryLabel ?hqLabel ?inception ?employees ?formLabel ?linkedin ?logo WHERE {
      VALUES ?site {
        <https://${cleanDomain}/>
        <https://www.${cleanDomain}/>
        <https://${cleanDomain}>
        <https://www.${cleanDomain}>
        <http://${cleanDomain}/>
        <http://www.${cleanDomain}/>
      }
      ?item wdt:P856 ?site .
      OPTIONAL { ?item wdt:P452 ?industry . }
      OPTIONAL { ?item wdt:P159 ?hq . }
      OPTIONAL { ?item wdt:P571 ?inception . }
      OPTIONAL { ?item wdt:P1128 ?employees . }
      OPTIONAL { ?item wdt:P1454 ?form . }
      OPTIONAL { ?item wdt:P4264 ?linkedin . }
      OPTIONAL { ?item wdt:P154 ?logo . }
      SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
    } LIMIT 3
  `;
  const url = 'https://query.wikidata.org/sparql?format=json&query=' + encodeURIComponent(sparql);
  const res = await safeFetch(url, { accept: 'application/sparql-results+json', maxBytes: 64 * 1024, timeoutMs: 4_500 });
  if (!res || res.status !== 200) return null;

  try {
    const data = JSON.parse(res.body) as {
      results?: { bindings?: Record<string, { value?: string }>[] };
    };
    const bindings = data?.results?.bindings ?? [];
    if (!bindings.length || new Set(bindings.map((b) => b.item?.value)).size !== 1) return null;
    const row = bindings[0];
    const str = (k: string) => (typeof row[k]?.value === 'string' && row[k].value.trim() ? row[k].value.trim() : null);

    let logoUrl: string | null = null;
    const rawCommons = str('logo');
    if (rawCommons) {
      const filePart = rawCommons.split('/').pop();
      if (filePart) {
        // Special:FilePath with ?width=160 returns a crisp PNG thumbnail (even if source is SVG).
        logoUrl = `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(decodeURIComponent(filePart))}?width=160`;
      }
    }

    const linkedinSlug = str('linkedin');
    return {
      description: str('itemDescription'),
      industry: str('industryLabel'),
      headquarters: str('hqLabel'),
      foundedYear: parseYear(str('inception')),
      employeeSize: formatEmployeeSize(str('employees')),
      companyType: str('formLabel'),
      linkedinUrl: linkedinSlug && /^[a-zA-Z0-9._-]+$/.test(linkedinSlug) ? `https://www.linkedin.com/company/${linkedinSlug}` : null,
      logoUrl: logoUrl && isValidHttpsUrl(logoUrl) ? logoUrl : null,
    };
  } catch {
    return null;
  }
}

async function resolveAtsEmployerWebsite(applyUrl: string): Promise<string | null> {
  try {
    const u = new URL(applyUrl);
    const host = u.hostname.toLowerCase();

    // Direct employer domain hosting ATS query parameter (e.g. stripe.com/jobs/search?gh_jid=...)
    const directDomain = extractVerifiedDomain(applyUrl);
    if (directDomain) return `https://${directDomain}/`;

    // SmartRecruiters public posting API exposes official company website when present.
    if (host === 'jobs.smartrecruiters.com') {
      const m = u.pathname.match(/^\/([^/]+)\/(\d+)/);
      if (m) {
        const res = await safeFetch(
          `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(m[1])}/postings/${encodeURIComponent(m[2])}`,
          { accept: 'application/json', maxBytes: 64 * 1024, timeoutMs: 3_500 },
        );
        if (res && res.status === 200) {
          const data = JSON.parse(res.body) as { company?: { website?: string }; ref?: string };
          const w = isValidHttpsUrl(data.company?.website);
          if (w && extractVerifiedDomain(w)) return w;
        }
      }
    }
    return null;
  } catch {
    return null;
  }
}

function isMissingColumnError(err?: { code?: string; message?: string } | null): boolean {
  return Boolean(err && (err.code === '42703' || err.code === 'PGRST204' || /column .* does not exist/i.test(err.message || '')));
}

async function fetchDbCompanyRow(params: {
  companyId?: string | null;
  companyName?: string | null;
}): Promise<Record<string, unknown> | null> {
  const db = getSupabasePublicClient();
  const baseCols = 'id, slug, name, website, careers_url, logo_url, industry, location, verified, updated_at';
  const extCols =
    baseCols +
    ', domain, description, headquarters, founded_year, employee_size, company_type, linkedin_url, logo_source, metadata_source, metadata_updated_at';

  const run = async (cols: string) => {
    if (params.companyId) {
      return await db.from('companies').select(cols).eq('id', params.companyId).maybeSingle();
    }
    if (params.companyName?.trim()) {
      const name = params.companyName.trim();
      return await db.from('companies').select(cols).ilike('name', name).limit(1).maybeSingle();
    }
    return { data: null, error: null };
  };

  let res = await run(extCols);
  if (isMissingColumnError(res.error)) {
    res = await run(baseCols);
  }
  if (res.error || !res.data) return null;
  return res.data as unknown as Record<string, unknown>;
}

async function fetchCompanySampleApplyUrl(companyId: string | null, companyName?: string | null): Promise<string | null> {
  try {
    const db = getSupabasePublicClient();
    const nowIso = new Date().toISOString();
    let q = db
      .from('jobs')
      .select('apply_url')
      .eq('status', 'published')
      .or(`expires_at.is.null,expires_at.gt.${nowIso}`)
      .limit(10);
    if (companyId) q = q.eq('company_id', companyId);
    else if (companyName?.trim()) q = q.ilike('company_name', companyName.trim());
    else return null;

    const { data } = await q;
    const urls = (data ?? []).map((r) => String(r.apply_url || '')).filter(Boolean);
    // Prefer direct employer domains over shared ATS hosts.
    const direct = urls.find((u) => extractVerifiedDomain(u) !== null);
    return direct ?? urls[0] ?? null;
  } catch {
    return null;
  }
}

async function persistCompanyMetadata(companyId: string, overview: CompanyOverview): Promise<void> {
  const admin = getSupabaseAdminClient();
  if (!admin) return;
  const basePatch: Record<string, unknown> = {
    updated_at: new Date().toISOString(),
  };
  if (overview.website) basePatch.website = overview.website;
  if (overview.careersUrl) basePatch.careers_url = overview.careersUrl;
  if (overview.logoUrl) basePatch.logo_url = overview.logoUrl;
  if (overview.industry) basePatch.industry = overview.industry;
  if (overview.headquarters) basePatch.location = overview.headquarters;

  const extPatch: Record<string, unknown> = {
    ...basePatch,
    ...(overview.domain ? { domain: overview.domain } : {}),
    ...(overview.description ? { description: overview.description } : {}),
    ...(overview.headquarters ? { headquarters: overview.headquarters } : {}),
    ...(overview.foundedYear ? { founded_year: overview.foundedYear } : {}),
    ...(overview.employeeSize ? { employee_size: overview.employeeSize } : {}),
    ...(overview.companyType ? { company_type: overview.companyType } : {}),
    ...(overview.linkedinUrl ? { linkedin_url: overview.linkedinUrl } : {}),
    ...(overview.logoSource ? { logo_source: overview.logoSource } : {}),
    ...(overview.metadataSource ? { metadata_source: overview.metadataSource } : {}),
    metadata_updated_at: overview.updatedAt,
  };

  let res = await admin.from('companies').update(extPatch).eq('id', companyId);
  if (isMissingColumnError(res.error)) {
    res = await admin.from('companies').update(basePatch).eq('id', companyId);
  }
  void res;
}

function isNonHqLocation(value: string | null | undefined): boolean {
  if (!value) return true;
  return /^(remote|worldwide|global|anywhere|unspecified|hybrid|onsite|on[- ]site|work from home|wfh|n\/a|none|tbd|various|multiple)$/i.test(
    value.trim(),
  );
}

function isEmployerHttpsUrl(rawUrl?: string | null): string | null {
  const valid = isValidHttpsUrl(rawUrl);
  if (!valid) return null;
  try {
    const h = new URL(valid).hostname;
    return isSharedNonEmployerHost(h) ? null : valid;
  } catch {
    return null;
  }
}

function rowToOverview(row: Record<string, unknown> | null, fallbackName: string, fallbackId: string | null): CompanyOverview {
  const website = isEmployerHttpsUrl(typeof row?.website === 'string' ? row.website : null);
  const careersUrl = isEmployerHttpsUrl(typeof row?.careers_url === 'string' ? row.careers_url : null);
  const rawDomain = typeof row?.domain === 'string' && row.domain.trim() ? row.domain.trim().toLowerCase() : null;
  const domain =
    (rawDomain && !isSharedNonEmployerHost(rawDomain) ? rawDomain : null) ??
    extractVerifiedDomain(website) ??
    extractVerifiedDomain(careersUrl);
  const rawLogo = typeof row?.logo_url === 'string' ? row.logo_url : null;
  const logoUrl = rawLogo && isRasterLogoUrl(rawLogo) ? rawLogo : null;
  const explicitHq = typeof row?.headquarters === 'string' && row.headquarters.trim() ? row.headquarters.trim() : null;
  const fallbackLoc = typeof row?.location === 'string' && row.location.trim() ? row.location.trim() : null;
  const headquarters =
    explicitHq && !isNonHqLocation(explicitHq)
      ? explicitHq
      : fallbackLoc && !isNonHqLocation(fallbackLoc)
        ? fallbackLoc
        : null;
  return {
    id: typeof row?.id === 'string' ? row.id : fallbackId,
    name: typeof row?.name === 'string' && row.name.trim() ? row.name.trim() : fallbackName,
    domain,
    logoUrl,
    logoSource: logoUrl ? (typeof row?.logo_source === 'string' ? row.logo_source : 'database') : null,
    website,
    careersUrl,
    verified: Boolean(domain),
    updatedAt:
      (typeof row?.metadata_updated_at === 'string' && row.metadata_updated_at) ||
      (typeof row?.updated_at === 'string' && row.updated_at) ||
      new Date().toISOString(),
    description: typeof row?.description === 'string' && row.description.trim() ? row.description.trim() : null,
    industry: typeof row?.industry === 'string' && row.industry.trim() ? row.industry.trim() : null,
    headquarters,
    foundedYear: typeof row?.founded_year === 'number' ? row.founded_year : null,
    employeeSize: typeof row?.employee_size === 'string' && row.employee_size.trim() ? row.employee_size.trim() : null,
    companyType: typeof row?.company_type === 'string' && row.company_type.trim() ? row.company_type.trim() : null,
    linkedinUrl: isValidHttpsUrl(typeof row?.linkedin_url === 'string' ? row.linkedin_url : null),
    metadataSource: typeof row?.metadata_source === 'string' ? row.metadata_source : null,
  };
}

function cacheKeyFor(companyId?: string | null, companyName?: string | null, domain?: string | null): string {
  if (companyId) return `id:${companyId}`;
  if (domain) return `dom:${domain}`;
  return `name:${(companyName || '').trim().toLowerCase()}`;
}

export function toCompanyBrand(overview: CompanyOverview): CompanyBrand {
  return {
    id: overview.id,
    name: overview.name,
    domain: overview.domain,
    logoUrl: overview.logoUrl,
    logoSource: overview.logoSource,
    website: overview.website,
    careersUrl: overview.careersUrl,
    verified: overview.verified,
    updatedAt: overview.updatedAt,
  };
}

function drainEnrichQueue(): void {
  while (activeEnrichCount < MAX_CONCURRENT_ENRICH && enrichQueue.length > 0) {
    const task = enrichQueue.shift()!;
    activeEnrichCount++;
    void task().finally(() => {
      activeEnrichCount--;
      drainEnrichQueue();
    });
  }
}

export async function resolveCompanyOverview(params: {
  companyId?: string | null;
  companyName?: string | null;
  applyUrl?: string | null;
  forceRefresh?: boolean;
}): Promise<CompanyOverview> {
  const hintDomain = extractVerifiedDomain(params.applyUrl);
  const key = cacheKeyFor(params.companyId, params.companyName, hintDomain);

  if (!params.forceRefresh) {
    const cached = brandCache.get(key);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }
    const pending = inflightEnrich.get(key);
    if (pending) return pending;
  }

  const run = (async (): Promise<CompanyOverview> => {
    const dbRow = await fetchDbCompanyRow({ companyId: params.companyId, companyName: params.companyName });
    const overview = rowToOverview(dbRow, (params.companyName || '').trim() || 'Company', params.companyId ?? null);

    // Derive verified official domain from stored website/careers, apply URL, or authorized ATS posting metadata.
    let domain = overview.domain ?? hintDomain;
    if (!domain) {
      const sampleUrl = params.applyUrl || (await fetchCompanySampleApplyUrl(overview.id, overview.name));
      if (sampleUrl) {
        const fromSample = extractVerifiedDomain(sampleUrl);
        if (fromSample) {
          domain = fromSample;
        } else {
          const atsWebsite = await resolveAtsEmployerWebsite(sampleUrl);
          if (atsWebsite) {
            domain = extractVerifiedDomain(atsWebsite);
            if (!overview.website) overview.website = atsWebsite;
          }
        }
      }
    }

    const sources = new Set<string>();
    if (overview.metadataSource) {
      overview.metadataSource.split('+').map((s) => s.trim()).filter(Boolean).forEach((s) => sources.add(s));
    }

    if (domain) {
      overview.domain = domain;
      overview.verified = true;
      if (!overview.website) overview.website = `https://${domain}`;

      const needsSiteFetch =
        !overview.logoUrl || !overview.description || !overview.linkedinUrl || !overview.careersUrl;
      const needsWikiFetch =
        !overview.description ||
        !overview.industry ||
        !overview.headquarters ||
        !overview.foundedYear ||
        !overview.employeeSize ||
        !overview.companyType ||
        !overview.logoUrl;

      const [siteRes, wikiRes] = await Promise.allSettled([
        needsSiteFetch
          ? safeFetch(`https://${domain}/`, { accept: 'text/html,application/xhtml+xml' })
          : Promise.resolve(null),
        needsWikiFetch ? fetchWikidataByDomain(domain) : Promise.resolve(null),
      ]);

      if (siteRes.status === 'fulfilled' && siteRes.value && siteRes.value.status === 200) {
        const parsed = parseCompanyHtmlMetadata(siteRes.value.body, siteRes.value.finalUrl);
        if (parsed.logoUrl && !overview.logoUrl) {
          overview.logoUrl = parsed.logoUrl;
          overview.logoSource = parsed.logoSource;
        }
        if (parsed.description && !overview.description) overview.description = parsed.description;
        if (parsed.industry && !overview.industry) overview.industry = parsed.industry;
        if (parsed.headquarters && !overview.headquarters) overview.headquarters = parsed.headquarters;
        if (parsed.foundedYear && !overview.foundedYear) overview.foundedYear = parsed.foundedYear;
        if (parsed.employeeSize && !overview.employeeSize) overview.employeeSize = parsed.employeeSize;
        if (parsed.companyType && !overview.companyType) overview.companyType = parsed.companyType;
        if (parsed.linkedinUrl && !overview.linkedinUrl) overview.linkedinUrl = parsed.linkedinUrl;
        if (parsed.careersUrl && !overview.careersUrl) overview.careersUrl = parsed.careersUrl;
        sources.add('official_website');
      }

      if (wikiRes.status === 'fulfilled' && wikiRes.value) {
        const w = wikiRes.value;
        if (w.description && (!overview.description || overview.description.length < 40)) {
          overview.description = w.description;
        }
        if (w.industry && !overview.industry) overview.industry = w.industry;
        if (w.headquarters && !overview.headquarters) overview.headquarters = w.headquarters;
        if (w.foundedYear && !overview.foundedYear) overview.foundedYear = w.foundedYear;
        if (w.employeeSize && !overview.employeeSize) overview.employeeSize = w.employeeSize;
        if (w.companyType && !overview.companyType) overview.companyType = w.companyType;
        if (w.linkedinUrl && !overview.linkedinUrl) overview.linkedinUrl = w.linkedinUrl;
        if (w.logoUrl && !overview.logoUrl) {
          overview.logoUrl = w.logoUrl;
          overview.logoSource = 'wikidata_commons';
        }
        sources.add('wikidata');
      }

      // Final official-site raster touch icon probe if HTML didn't advertise one.
      if (!overview.logoUrl) {
        const probe = await safeFetch(`https://${domain}/apple-touch-icon.png`, {
          method: 'HEAD',
          accept: 'image/png,image/webp,image/jpeg,image/*',
          timeoutMs: 3_000,
        });
        if (
          probe &&
          probe.status === 200 &&
          probe.contentType.startsWith('image/') &&
          !probe.contentType.includes('svg')
        ) {
          overview.logoUrl = `https://${domain}/apple-touch-icon.png`;
          overview.logoSource = 'official_apple_touch_icon';
          sources.add('official_website');
        }
      }
    }

    overview.metadataSource = sources.size ? [...sources].join(' + ') : overview.metadataSource;
    overview.updatedAt = new Date().toISOString();

    const ttl = overview.logoUrl || overview.description || overview.industry ? CACHE_HIT_TTL_MS : CACHE_MISS_TTL_MS;
    setBoundedCache(brandCache, key, overview, ttl);
    if (overview.id) setBoundedCache(brandCache, `id:${overview.id}`, overview, ttl);
    if (overview.domain) setBoundedCache(brandCache, `dom:${overview.domain}`, overview, ttl);

    if (overview.id && (overview.logoUrl || overview.website || overview.description || overview.industry)) {
      void persistCompanyMetadata(overview.id, overview).catch(() => {});
    }

    return overview;
  })().finally(() => {
    inflightEnrich.delete(key);
  });

  inflightEnrich.set(key, run);
  return run;
}

export function enqueueCompanyEnrichment(params: {
  companyId?: string | null;
  companyName?: string | null;
  applyUrl?: string | null;
}): void {
  const hintDomain = extractVerifiedDomain(params.applyUrl);
  const key = cacheKeyFor(params.companyId, params.companyName, hintDomain);
  const cached = brandCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return;
  if (inflightEnrich.has(key)) return;
  if (enrichQueue.length >= MAX_QUEUE_SIZE) return;

  enrichQueue.push(async () => {
    await resolveCompanyOverview(params).catch(() => {});
  });
  drainEnrichQueue();
}

export async function batchResolveCompanyBrands(
  requests: { key: string; companyId?: string | null; companyName?: string | null; applyUrl?: string | null }[],
): Promise<Record<string, CompanyBrand>> {
  const items: Record<string, CompanyBrand> = {};
  const uniqueIds = [...new Set(requests.map((r) => r.companyId).filter((v): v is string => Boolean(v)))];

  // Single batched DB lookup for any IDs not already in memory cache.
  const dbRowsById = new Map<string, Record<string, unknown>>();
  const missingIds = uniqueIds.filter((id) => {
    const hit = brandCache.get(`id:${id}`);
    return !hit || hit.expiresAt <= Date.now();
  });

  if (missingIds.length > 0) {
    try {
      const db = getSupabasePublicClient();
      const baseCols = 'id, slug, name, website, careers_url, logo_url, industry, location, verified, updated_at';
      const { data, error } = await db.from('companies').select(baseCols).in('id', missingIds);
      if (!error && Array.isArray(data)) {
        for (const row of data) {
          dbRowsById.set(String(row.id), row as unknown as Record<string, unknown>);
        }
      }
    } catch {
      // Non-fatal: still serve cached items and enqueue enrichment.
    }
  }

  for (const req of requests) {
    const hintDomain = extractVerifiedDomain(req.applyUrl);
    const cacheKeys = [
      req.companyId ? `id:${req.companyId}` : null,
      hintDomain ? `dom:${hintDomain}` : null,
      req.companyName ? `name:${req.companyName.trim().toLowerCase()}` : null,
    ].filter((v): v is string => Boolean(v));

    let hit: CompanyOverview | undefined;
    for (const ck of cacheKeys) {
      const entry = brandCache.get(ck);
      if (entry && entry.expiresAt > Date.now()) {
        hit = entry.value;
        break;
      }
    }

    if (hit) {
      items[req.key] = toCompanyBrand(hit);
      continue;
    }

    const dbRow = req.companyId ? dbRowsById.get(req.companyId) ?? null : null;
    const partial = rowToOverview(dbRow, req.companyName || 'Company', req.companyId ?? null);
    if (!partial.domain && hintDomain) {
      partial.domain = hintDomain;
      partial.website = partial.website ?? `https://${hintDomain}`;
      partial.verified = true;
    }
    items[req.key] = toCompanyBrand(partial);

    // Warm missing verified brand metadata asynchronously without blocking job card rendering.
    if (!partial.logoUrl) {
      enqueueCompanyEnrichment({
        companyId: partial.id,
        companyName: partial.name,
        applyUrl: req.applyUrl,
      });
    }
  }

  return items;
}

export function clearCompanyBrandCache(): void {
  brandCache.clear();
  inflightEnrich.clear();
  enrichQueue.length = 0;
}
