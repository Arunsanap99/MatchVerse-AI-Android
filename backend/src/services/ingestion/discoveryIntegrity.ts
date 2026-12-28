/** Conservative, deterministic identity checks shared by company and vacancy discovery. */
export function employerIdentity(value: unknown): string {
  return typeof value === 'string'
    ? value.normalize('NFKC').toLowerCase().replace(/&/g, ' and ')
        .replace(/\b(?:incorporated|inc|llc|llp|ltd|limited|pvt|private|corporation|corp|gmbh|plc)\b/g, '')
        .replace(/[^\p{L}\p{N}]/gu, '')
    : '';
}

export function sameEmployer(a: unknown, b: unknown): boolean {
  const left = employerIdentity(a);
  return left.length >= 2 && left === employerIdentity(b);
}

export function structuredNodes(html: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  function visit(node: unknown) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(visit); return; }
    const obj = node as Record<string, unknown>;
    out.push(obj);
    if (obj['@graph']) visit(obj['@graph']);
  }
  for (const match of html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try { visit(JSON.parse(match[1])); } catch { /* malformed structured data */ }
  }
  return out;
}

export function hasSchemaType(node: Record<string, unknown>, type: RegExp): boolean {
  return (Array.isArray(node['@type']) ? node['@type'] : [node['@type']]).some((value) => type.test(String(value)));
}

export function matchingOrganizationNodes(html: string, company: string): Record<string, unknown>[] {
  return structuredNodes(html).filter((node) =>
    hasSchemaType(node, /^(?:Organization|Corporation|LocalBusiness|NGO|EducationalOrganization)$/i) &&
    (sameEmployer(node.name, company) || sameEmployer(node.legalName, company)));
}

export function isResolutionCandidate(job: { status: string; apply_url_kind?: string | null; apply_url?: string | null }, isAggregator: boolean, isLinkedIn: boolean): boolean {
  return (job.status === 'draft' || job.status === 'published') &&
    (job.status === 'draft' || !job.apply_url || job.apply_url_kind !== 'direct' || isAggregator || isLinkedIn);
}

/** Never advance past an unhandled failure. A normally evaluated unresolved record can be revisited next cycle. */
export function advanceDiscoveryCursor(previous: string | null, id: string, outcome: 'handled' | 'retry'): string | null {
  return outcome === 'handled' ? id : previous;
}

export function chooseLatestCheckpoint<T extends { updatedAt: string }>(local: T, remote: T | null | undefined): T {
  return remote && Date.parse(remote.updatedAt) >= Date.parse(local.updatedAt) ? remote : local;
}

export function isDeadlineOpen(value: unknown, now = Date.now()): boolean {
  if (!value) return true;
  if (typeof value !== 'string') return false;
  const ts = Date.parse(value);
  return Number.isFinite(ts) && ts > now;
}

export interface OfficialPostingReference {
  title: string;
  employer: string;
  location: string;
  validThrough?: unknown;
  urls: string[];
}

/** Extract explicit JobPosting URLs only, not arbitrary hyperlinks on a careers page. */
export function officialPostingReferences(html: string, baseUrl: string): OfficialPostingReference[] {
  return structuredNodes(html).filter((n) => hasSchemaType(n, /^JobPosting$/i)).flatMap((n) => {
    const org = n.hiringOrganization as Record<string, unknown> | undefined;
    if (typeof n.title !== 'string' || typeof org?.name !== 'string') return [];
    const urls = [n.url, n.sameAs, n.mainEntityOfPage].flat().flatMap((v) => {
      const raw = typeof v === 'string' ? v : v && typeof v === 'object' ? (v as Record<string, unknown>)['@id'] : null;
      if (typeof raw !== 'string') return [];
      try { return [new URL(raw, baseUrl).href]; } catch { return []; }
    });
    const location = n.jobLocationType === 'TELECOMMUTE' ? 'remote' :
      [n.jobLocation].flat().map((v) => {
        if (typeof v === 'string') return v;
        const address = (v as Record<string, unknown> | undefined)?.address;
        return address && typeof address === 'object' ? Object.values(address).filter((part) => typeof part === 'string').join(' ') : String(address ?? '');
      }).join(' ').trim();
    return [{ title: n.title, employer: org.name, location, validThrough: n.validThrough, urls }];
  });
}
