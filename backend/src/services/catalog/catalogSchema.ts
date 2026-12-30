import { createHash } from 'node:crypto';
import { isExactCanonicalLinkedInJobUrl, normalizeJobApplicationUrls } from '../ingestion/directApply.js';
import { resolveApplicationChannel } from '../jobDiscovery/companyContactExtractor.js';

export const MAX_DESCRIPTION_CHARS = 6_000;
export const MAX_COMPANY_DESC_CHARS = 800;
export const MAX_SKILLS_COUNT = 25;
export const MAX_SOURCES_COUNT = 5;

export type JobCategory = 'tech' | 'non-tech' | 'general';
export type ExperienceBucket = 'intern' | 'fresher' | 'experienced' | 'unspecified';

export interface FirestoreJobRecord {
  id: string;
  fingerprint: string;
  canonical_key: string;
  content_hash: string;
  company_id: string | null;
  company_name: string;
  company_name_lower: string;
  title: string;
  title_lower: string;
  location: string | null;
  country: string | null;
  remote: boolean;
  employment_type: string | null;
  experience_level: string | null;
  min_years: number | null;
  max_years: number | null;
  salary_min: number | null;
  salary_max: number | null;
  salary_currency: string | null;
  salary_text: string | null;
  description_text: string | null;
  apply_url: string;
  apply_url_kind: 'direct' | 'listing' | 'unavailable';
  apply_url_verified_at: string | null;
  apply_url_status: number | null;
  job_details_url: string | null;
  company_website_url: string | null;
  company_careers_url: string | null;
  source_id: string;
  sources: Array<Record<string, unknown>>;
  skills: string[];
  status: 'published' | 'expired' | 'hidden' | 'draft';
  category: JobCategory;
  experience_bucket: ExperienceBucket;
  vacancy_verified: boolean | null;
  vacancy_verified_at: string | null;
  vacancy_verification_evidence: string | null;
  posted_at: string | null;
  first_discovered_at?: string | null;
  expires_at: string | null;
  last_seen_at: string;
  created_at: string;
  updated_at: string;
}

export interface FirestoreCompanyRecord {
  id: string;
  slug: string;
  name: string;
  name_lower: string;
  website: string | null;
  careers_url: string | null;
  logo_url: string | null;
  logo_source: string | null;
  domain: string | null;
  description: string | null;
  industry: string | null;
  headquarters: string | null;
  location: string | null;
  founded_year: number | null;
  employee_size: string | null;
  company_type: string | null;
  linkedin_url: string | null;
  ats_type: string | null;
  ats_identifier: string | null;
  verified: boolean;
  content_hash: string;
  updated_at: string;
}

export interface CatalogStatsRecord {
  total_jobs: number;
  published_jobs: number;
  expired_jobs: number;
  hidden_jobs: number;
  draft_jobs: number;
  total_companies: number;
  total_sources: number;
  last_scan_at: string | null;
  updated_at: string;
}

export interface SyncCheckpointRecord {
  name: string;
  status: 'idle' | 'running' | 'paused_quota' | 'completed' | 'failed';
  last_cursor: string | null;
  total_seen: number;
  total_migrated: number;
  total_skipped_unchanged: number;
  pending_count: number;
  error_count: number;
  last_error: string | null;
  updated_at: string;
}

export function classifyCategory(title: string, skills: string[]): JobCategory {
  const skillSet = new Set(skills.map((s) => s.toLowerCase()));
  if (skillSet.has('non-tech') || skillSet.has('nontech')) return 'non-tech';
  if (skillSet.has('tech')) return 'tech';
  const t = title.toLowerCase();
  if (
    /\b(software|developer|engineer|data\s|devops|cloud|security|frontend|backend|full\s*stack|ai\/ml|machine\s+learning|qa\s|sre|architect|ios|android|mlops)\b/.test(
      t,
    )
  ) {
    return 'tech';
  }
  if (
    /\b(sales|account\s+executive|marketing|human\s+resource|recruiter|talent\s+acquisition|finance|accountant|business\s+development|operations|customer\s+support|customer\s+success|content\s+writer|copywriter|supply\s+chain|logistics|procurement|legal|compliance|hr\s)\b/.test(
      t,
    ) ||
    skillSet.has('sales') ||
    skillSet.has('marketing') ||
    skillSet.has('finance') ||
    skillSet.has('hr') ||
    skillSet.has('operations')
  ) {
    return 'non-tech';
  }
  return 'general';
}

export function classifyExperienceBucket(
  title: string,
  employmentType?: string | null,
  experienceLevel?: string | null,
): ExperienceBucket {
  const t = `${title} ${employmentType ?? ''} ${experienceLevel ?? ''}`.toLowerCase();
  if (/\bintern(ship)?\b/.test(t)) return 'intern';
  if (/\b(fresher|graduate|entry[\s-]*level|junior|trainee|apprentice)\b/.test(t)) return 'fresher';
  if (/\b(senior|staff|lead|principal|manager|director|head\s+of|vp\s)\b/.test(t)) return 'experienced';
  return 'unspecified';
}

export function capText(value: unknown, maxLen: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.length > maxLen ? trimmed.slice(0, maxLen) : trimmed;
}

export function computeContentHash(payload: Record<string, unknown>): string {
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(payload).sort()) {
    if (key === 'content_hash' || key === 'updated_at' || key === 'last_seen_at') continue;
    sorted[key] = payload[key] ?? null;
  }
  return createHash('sha256').update(JSON.stringify(sorted)).digest('hex').slice(0, 32);
}

export function normalizeSupabaseJobToFirestore(row: Record<string, unknown>): FirestoreJobRecord {
  const nowIso = new Date().toISOString();
  const id = String(row.id);
  const title = String(row.title ?? '').trim();
  const companyName = String(row.company_name ?? '').trim();
  const sourcesRaw = Array.isArray(row.sources) ? (row.sources as Array<Record<string, unknown>>) : [];
  const sources = sourcesRaw.slice(0, MAX_SOURCES_COUNT);
  const primaryRef = sources[0];
  const skills = Array.isArray(row.skills)
    ? Array.from(new Set(row.skills.map((s) => String(s).trim()).filter(Boolean))).slice(0, MAX_SKILLS_COUNT)
    : [];

  const urls = normalizeJobApplicationUrls({
    applyUrl: typeof row.apply_url === 'string' ? row.apply_url : null,
    jobDetailsUrl:
      (typeof row.job_details_url === 'string' ? row.job_details_url : null) ??
      (typeof primaryRef?.jobDetailsUrl === 'string' ? primaryRef.jobDetailsUrl : null),
    companyWebsiteUrl:
      (typeof row.company_website_url === 'string' ? row.company_website_url : null) ??
      (typeof primaryRef?.companyWebsiteUrl === 'string' ? primaryRef.companyWebsiteUrl : null),
    companyCareersUrl:
      (typeof row.company_careers_url === 'string' ? row.company_careers_url : null) ??
      (typeof primaryRef?.companyCareersUrl === 'string' ? primaryRef.companyCareersUrl : null),
    sourceId: typeof row.source_id === 'string' ? row.source_id : null,
  });

  const rawContact = typeof row.apply_url === 'string' ? row.apply_url.trim() : '';
  const contact = row.apply_url_kind === 'direct' ? resolveApplicationChannel({
    recruitmentEmail: /^mailto:[^?]+$/i.test(rawContact) ? rawContact.slice(7) : null,
    recruitmentPhone: /^tel:\+?\d{7,15}$/i.test(rawContact) ? rawContact.slice(4) : null,
  }).url : null;

  const statusRaw = typeof row.status === 'string' ? row.status : 'published';
  const status = (['published', 'expired', 'hidden', 'draft'].includes(statusRaw)
    ? statusRaw
    : 'published') as FirestoreJobRecord['status'];

  const resolvedApplyUrl = contact ?? urls.applyUrl;
  const resolvedApplyUrlKind =
    contact ? 'direct' : row.apply_url_kind === 'unavailable'
      ? 'unavailable'
      : row.apply_url_kind === 'direct' && isExactCanonicalLinkedInJobUrl(urls.applyUrl)
        ? 'direct'
        : urls.applyUrlKind;
  const syncedSources = sources.map((src) => {
    if (resolvedApplyUrlKind !== 'direct' || !resolvedApplyUrl) return src;
    const prev = typeof src.applyUrl === 'string' ? src.applyUrl : '';
    const isStale = !prev || prev !== resolvedApplyUrl;
    if (!isStale) return src;
    return {
      ...src,
      applyUrl: resolvedApplyUrl,
      ...(urls.jobDetailsUrl ? { jobDetailsUrl: urls.jobDetailsUrl } : {}),
    };
  });

  const base: Omit<FirestoreJobRecord, 'content_hash'> = {
    id,
    fingerprint: String(row.fingerprint ?? id),
    canonical_key: String(row.canonical_key ?? row.fingerprint ?? id),
    company_id: typeof row.company_id === 'string' ? row.company_id : null,
    company_name: companyName,
    company_name_lower: companyName.toLowerCase(),
    title,
    title_lower: title.toLowerCase(),
    location: capText(row.location, 180),
    country: capText(row.country, 80),
    remote: Boolean(row.remote),
    employment_type: capText(row.employment_type, 80),
    experience_level: capText(row.experience_level, 80),
    min_years: typeof row.min_years === 'number' && Number.isFinite(row.min_years) ? row.min_years : null,
    max_years: typeof row.max_years === 'number' && Number.isFinite(row.max_years) ? row.max_years : null,
    salary_min: typeof row.salary_min === 'number' && Number.isFinite(row.salary_min) ? row.salary_min : null,
    salary_max: typeof row.salary_max === 'number' && Number.isFinite(row.salary_max) ? row.salary_max : null,
    salary_currency: capText(row.salary_currency, 10),
    salary_text: capText(row.salary_text, 120),
    description_text: capText(row.description_text, MAX_DESCRIPTION_CHARS),
    apply_url: resolvedApplyUrl,
    apply_url_kind: resolvedApplyUrlKind,
    apply_url_verified_at: typeof row.apply_url_verified_at === 'string' ? row.apply_url_verified_at : null,
    apply_url_status: typeof row.apply_url_status === 'number' && Number.isFinite(row.apply_url_status) ? row.apply_url_status : null,
    job_details_url: urls.jobDetailsUrl,
    company_website_url: urls.companyWebsiteUrl,
    company_careers_url: urls.companyCareersUrl,
    source_id: typeof row.source_id === 'string' ? row.source_id : 'unknown',
    sources: syncedSources,
    skills,
    status,
    category: classifyCategory(title, skills),
    experience_bucket: classifyExperienceBucket(
      title,
      typeof row.employment_type === 'string' ? row.employment_type : null,
      typeof row.experience_level === 'string' ? row.experience_level : null,
    ),
    vacancy_verified: typeof row.vacancy_verified === 'boolean' ? row.vacancy_verified : null,
    vacancy_verified_at: typeof row.vacancy_verified_at === 'string' ? row.vacancy_verified_at : null,
    vacancy_verification_evidence: typeof row.vacancy_verification_evidence === 'string' ? row.vacancy_verification_evidence : null,
    posted_at: typeof row.posted_at === 'string' ? row.posted_at : null,
    expires_at: typeof row.expires_at === 'string' ? row.expires_at : null,
    last_seen_at: typeof row.last_seen_at === 'string' ? row.last_seen_at : nowIso,
    created_at: typeof row.created_at === 'string' ? row.created_at : nowIso,
    updated_at: typeof row.updated_at === 'string' ? row.updated_at : nowIso,
  };

  return {
    ...base,
    content_hash: computeContentHash(base as unknown as Record<string, unknown>),
  };
}

export function normalizeSupabaseCompanyToFirestore(row: Record<string, unknown>): FirestoreCompanyRecord {
  const nowIso = new Date().toISOString();
  const name = String(row.name ?? '').trim();
  const base: Omit<FirestoreCompanyRecord, 'content_hash'> = {
    id: String(row.id),
    slug: String(row.slug ?? row.id),
    name,
    name_lower: name.toLowerCase(),
    website: capText(row.website, 400),
    careers_url: capText(row.careers_url, 400),
    logo_url: capText(row.logo_url, 600),
    logo_source: capText(row.logo_source, 60),
    domain: capText(row.domain, 160),
    description: capText(row.description, MAX_COMPANY_DESC_CHARS),
    industry: capText(row.industry, 100),
    headquarters: capText(row.headquarters, 140),
    location: capText(row.location, 160),
    founded_year: typeof row.founded_year === 'number' && Number.isFinite(row.founded_year) ? row.founded_year : null,
    employee_size: capText(row.employee_size, 60),
    company_type: capText(row.company_type, 80),
    linkedin_url: capText(row.linkedin_url, 300),
    ats_type: capText(row.ats_type, 40),
    ats_identifier: capText(row.ats_identifier, 160),
    verified: Boolean(row.verified),
    updated_at: typeof row.updated_at === 'string' ? row.updated_at : nowIso,
  };
  return {
    ...base,
    content_hash: computeContentHash(base as unknown as Record<string, unknown>),
  };
}

export function deterministicUuidLikeId(fingerprint: string): string {
  const h = createHash('sha256').update(fingerprint).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const COMPANY_FIELDS = ['website', 'domain', 'careers_url', 'logo_url', 'description', 'headquarters', 'industry', 'founded_year', 'employee_size', 'company_type', 'linkedin_url'] as const;

/** Existing verified fields are authoritative: sparse ingestion must never erase or replace them. */
export function mergeCompanyIntelligence(existing: FirestoreCompanyRecord | undefined, incoming: FirestoreCompanyRecord): FirestoreCompanyRecord {
  if (!existing) return incoming;
  const merged = { ...incoming, ...existing, updated_at: incoming.updated_at };
  for (const key of [...COMPANY_FIELDS, 'logo_source', 'ats_type', 'ats_identifier', 'location'] as const) {
    if (!existing[key] && incoming[key]) Object.assign(merged, { [key]: incoming[key] });
  }
  merged.verified = existing.verified || incoming.verified;
  return merged;
}
