import { extractVerifiedDomain, isRasterLogoUrl, parseCompanyHtmlMetadata, safeFetch, fetchWikidataByDomain } from '../companyBrand.js';
import { extractEmbeddedAtsLinks, isAggregatorBoardSlug, type EmbeddedAtsMatch } from './firestoreDiscoverySync.js';
import { isAggregatorListingHost } from '../ingestion/directApply.js';
import { employerIdentity, matchingOrganizationNodes } from '../ingestion/discoveryIntegrity.js';
import type { FirestoreCompanyRecord } from './catalogSchema.js';

const COMPANY_FIELDS = ['website', 'domain', 'careers_url', 'logo_url', 'description', 'headquarters', 'industry', 'founded_year', 'employee_size', 'company_type', 'linkedin_url'] as const;

export function needsCompanyIntelligence(c: FirestoreCompanyRecord): boolean {
  return COMPANY_FIELDS.some((key) => !c[key]) || !c.ats_type || !c.ats_identifier || !isRasterLogoUrl(c.logo_url);
}

type CompanyPatch = Partial<FirestoreCompanyRecord>;
type Result = { patch: CompanyPatch; boardCandidates: EmbeddedAtsMatch[]; evidence: string | null };
const cache = new Map<string, { expires: number; result: Result }>();
const pending = new Map<string, Promise<Result>>();
const MISS: Result = { patch: {}, boardCandidates: [], evidence: null };

/** Public registry is a candidate source, never a name-only assertion of ownership. */
async function registryWebsite(name: string): Promise<string | null> {
  if (!name.trim() || name.length > 150) return null;
  const label = JSON.stringify(name.trim());
  const query = 'SELECT DISTINCT ?item ?site WHERE { ?item rdfs:label ' + label + '@en; wdt:P856 ?site. } LIMIT 6';
  const response = await safeFetch('https://query.wikidata.org/sparql?format=json&query=' + encodeURIComponent(query), {
    accept: 'application/sparql-results+json', maxBytes: 64_000, timeoutMs: 4_000,
  });
  if (!response || response.status !== 200) return null;
  try {
    const rows = JSON.parse(response.body).results.bindings as Array<{ item: { value: string }; site: { value: string } }>;
    if (new Set(rows.map((r) => r.item.value)).size !== 1) return null;
    const domains = [...new Set(rows.map((r) => extractVerifiedDomain(r.site.value)).filter(Boolean))];
    return domains.length === 1 ? 'https://' + domains[0] + '/' : null;
  } catch { return null; }
}

function officialBoardMatch(c: FirestoreCompanyRecord, boards: EmbeddedAtsMatch[]): boolean {
  return Boolean(c.ats_type && c.ats_identifier && boards.some((b) =>
    b.type === c.ats_type && b.slug.toLowerCase() === c.ats_identifier?.toLowerCase()));
}

async function validateLogo(url: string | null | undefined): Promise<string | null> {
  if (!url || !isRasterLogoUrl(url)) return null;
  let response = await safeFetch(url, { method: 'HEAD', accept: 'image/*', timeoutMs: 3_000 });
  if (!response || response.status === 405 || !response.contentType) response = await safeFetch(url, { accept: 'image/*', maxBytes: 1024, timeoutMs: 3_000 });
  if (!response || response.status < 200 || response.status >= 300 || !/^image\/(?:png|jpeg|webp|gif|x-icon|vnd\.microsoft\.icon)(?:;|$)/i.test(response.contentType)) return null;
  if (!isRasterLogoUrl(response.finalUrl) || isAggregatorListingHost(new URL(response.finalUrl).hostname)) return null;
  return response.finalUrl;
}

async function discover(c: FirestoreCompanyRecord): Promise<Result> {
  const existingDomain = extractVerifiedDomain(c.website) ?? extractVerifiedDomain(c.domain) ?? extractVerifiedDomain(c.careers_url);
  const candidates: Array<{ url: string; source: 'existing' | 'registry' | 'candidate' }> = [];
  if (existingDomain) candidates.push({ url: 'https://' + existingDomain + '/', source: 'existing' });
  const base = employerIdentity(c.name);
  if (base.length >= 3 && base.length <= 40 && /^[a-z0-9]+$/.test(base)) {
    for (const suffix of ['com', 'in', 'io', 'ai']) candidates.push({ url: 'https://' + base + '.' + suffix + '/', source: 'candidate' });
  }
  let registryChecked = false;
  const wanted = async () => {
    if (registryChecked) return;
    registryChecked = true;
    const website = await registryWebsite(c.name);
    if (website) candidates.unshift({ url: website, source: 'registry' });
  };
  // Registry search only when no known employer domain; known domains get first chance.
  if (!existingDomain || !c.verified) await wanted();
  const tried = new Set<string>();
  for (let i = 0; i < Math.min(candidates.length, 6); i++) {
    const item = candidates[i];
    if (tried.has(item.url)) continue;
    tried.add(item.url);
    const response = await safeFetch(item.url, { accept: 'text/html', maxBytes: 160_000, timeoutMs: 4_000 });
    if (!response || response.status !== 200 || !response.contentType.includes('text/html')) continue;
    const domain = extractVerifiedDomain(response.finalUrl);
    if (!domain) continue;
    const organizations = matchingOrganizationNodes(response.body, c.name);
    const embedded = extractEmbeddedAtsLinks(response.body).filter((b) => !isAggregatorBoardSlug(b.slug, c.name));
    const retained = item.source === 'existing' && c.verified && domain === existingDomain && organizations.length > 0;
    const boardConfirmed = organizations.length > 0 && officialBoardMatch(c, embedded);
    // Guessed domains or matching titles alone are insufficient. Require an independent
    // public registry + exact Organization name, existing verified identity, or prior ATS ownership.
    if (!(retained || boardConfirmed || (item.source === 'registry' && organizations.length))) continue;
    // Avoid reading metadata from unrelated Organization nodes.
    const cleanHtml = response.body.replace(/<script[^>]*type=["']application\/ld\+json["'][^>]*>[\s\S]*?<\/script>/gi, '');
    const verifiedHtml = cleanHtml + organizations.map((node) => '<script type="application/ld+json">' + JSON.stringify(node) + '</script>').join('');
    const meta = parseCompanyHtmlMetadata(verifiedHtml, response.finalUrl);
    if (meta.careersUrl && extractVerifiedDomain(meta.careersUrl) === domain && meta.careersUrl !== response.finalUrl) {
      const careers = await safeFetch(meta.careersUrl, { accept: 'text/html', maxBytes: 160_000, timeoutMs: 4_000 });
      if (careers?.status === 200 && extractVerifiedDomain(careers.finalUrl) === domain) {
        for (const board of extractEmbeddedAtsLinks(careers.body)) {
          if (!isAggregatorBoardSlug(board.slug, c.name) && !embedded.some((b) => b.type === board.type && b.slug === board.slug)) embedded.push(board);
        }
      }
    }
    const wiki = (!c.description || !c.industry || !c.headquarters || !c.founded_year || !c.employee_size || !c.linkedin_url || !c.logo_url) ? await fetchWikidataByDomain(domain).catch(() => null) : null;
    const patch: CompanyPatch = {};
    if (!c.website || !c.verified) patch.website = response.finalUrl;
    if (!c.domain || !c.verified) patch.domain = domain;
    patch.verified = true;
    if (!c.careers_url && meta.careersUrl) patch.careers_url = meta.careersUrl;
    if (!c.logo_url || !isRasterLogoUrl(c.logo_url)) {
      const logo = await validateLogo(meta.logoUrl) ?? await validateLogo(wiki?.logoUrl);
      if (logo) { patch.logo_url = logo; patch.logo_source = meta.logoUrl && logo === meta.logoUrl ? (meta.logoSource ?? 'official_website') : 'verified_company_reference'; }
      else if (c.logo_url && !isRasterLogoUrl(c.logo_url)) { patch.logo_url = null; patch.logo_source = null; }
    }
    if (!c.description && (meta.description || wiki?.description)) patch.description = (meta.description ?? wiki?.description ?? '').slice(0, 800);
    if (!c.industry && (meta.industry || wiki?.industry)) patch.industry = meta.industry ?? wiki?.industry;
    if (!c.headquarters && (meta.headquarters || wiki?.headquarters)) patch.headquarters = meta.headquarters ?? wiki?.headquarters;
    if (!c.founded_year && (meta.foundedYear || wiki?.foundedYear)) patch.founded_year = meta.foundedYear ?? wiki?.foundedYear;
    if (!c.employee_size && (meta.employeeSize || wiki?.employeeSize)) patch.employee_size = meta.employeeSize ?? wiki?.employeeSize;
    if (!c.company_type && (meta.companyType || wiki?.companyType)) patch.company_type = meta.companyType ?? wiki?.companyType;
    if (!c.linkedin_url && (meta.linkedinUrl || wiki?.linkedinUrl)) patch.linkedin_url = meta.linkedinUrl ?? wiki?.linkedinUrl;
    if (patch.verified === c.verified) delete patch.verified;
    return { patch, boardCandidates: embedded, evidence: retained ? 'existing_verified_domain' : boardConfirmed ? 'existing_ats_reference' : 'registry_and_organization' };
  }
  return MISS;
}

export async function discoverCompanyIntelligence(c: FirestoreCompanyRecord): Promise<Result> {
  const key = [c.id, c.website, c.domain, c.ats_type, c.ats_identifier].join('|');
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.result;
  const running = pending.get(key);
  if (running) return running;
  const task = discover(c).catch(() => MISS).then((result) => {
    if (cache.size >= 512) { const first = cache.keys().next().value; if (first) cache.delete(first); }
    cache.set(key, { expires: Date.now() + (result.evidence ? 3600_000 : 15 * 60_000), result });
    return result;
  }).finally(() => pending.delete(key));
  pending.set(key, task);
  return task;
}
