import crypto from 'node:crypto';

import { normalizeJobApplicationUrls } from './directApply.js';
import type { NormalizedJob, RawJobCandidate } from './types.js';

const BLOCKED_TITLE_PATTERNS = [
  /^(home|about|careers?|jobs?|contact|login|sign\s*in|privacy|terms|blog)$/i,
  /join our talent (network|pool|community)/i,
  /registration fee/i,
  /security deposit required/i,
];

const SCAM_TEXT_PATTERNS = [
  /pay\s+(a\s+)?(registration|training|security)\s+fee/i,
  /wire\s+transfer\s+for\s+equipment/i,
  /whatsapp\s+only\s+to\s+pay/i,
];

const BARE_CAREER_PATHS = /^\/(careers?|jobs?)?\/?$/i;

export function stripHtml(input: string | null | undefined): string | null {
  if (!input) return null;
  const text = input
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text || null;
}

export function normalizeText(value: string | null | undefined): string {
  return (value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function makeCanonicalKey(companyName: string, title: string, location: string | null, remote: boolean): string {
  const company = normalizeText(companyName);
  const role = normalizeText(title)
    .replace(/\b(remote|hybrid|onsite|full time|part time)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const loc = remote ? 'remote' : normalizeText(location) || 'unspecified';
  return `${company}::${role}::${loc}`;
}

export function makeFingerprint(sourceId: string, applyUrl: string, externalId?: string): string {
  const basis = externalId ? `${sourceId}::${externalId}` : `${sourceId}::${applyUrl.split('?')[0].toLowerCase()}`;
  return crypto.createHash('sha256').update(basis).digest('hex').slice(0, 32);
}

export function isValidCompanyLogoUrl(raw: string | null | undefined): raw is string {
  if (!raw || typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith('data:')) return false;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'https:') return false;
    if (u.username || u.password || u.port) return false;
    const host = u.hostname.toLowerCase();
    const low = u.href.toLowerCase();
    if (!host.includes('.') || /(^|\.)(localhost|local|internal)$/i.test(host)) return false;
    if (low.includes('hiredoor-logo') || low.includes('hiredoor_logo') || low.includes('avatar')) return false;
    if (low.includes('google.com/s2/favicons') && low.includes('sz=16')) return false;
    if (/(^|\.)(linkedin|instagram|whatsapp|facebook|twitter|youtube|discord|telegram)\./i.test(host)) return false;
    return true;
  } catch {
    return false;
  }
}

export function isValidApplyUrl(raw: string | null | undefined): raw is string {
  if (!raw) return false;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    if (BARE_CAREER_PATHS.test(u.pathname) && !u.search) return false;
    return true;
  } catch {
    return false;
  }
}

export function isExpiredJob(expiresAt: string | null | undefined, now = new Date()): boolean {
  if (!expiresAt) return false;
  const ts = Date.parse(expiresAt);
  if (Number.isNaN(ts)) return false;
  return ts <= now.getTime();
}

export type RejectionReason =
  | 'missing_title'
  | 'missing_company'
  | 'blocked_title'
  | 'invalid_url'
  | 'scam_pattern'
  | 'expired'
  | 'unapproved_board_url'
  | 'unapproved_source_host'
  | 'duplicate_in_batch'
  | 'duplicate_existing_unchanged';

export interface ValidationResult {
  job: NormalizedJob | null;
  reason?: RejectionReason;
}

export function validateAndNormalizeJobWithReason(
  raw: RawJobCandidate,
  now = new Date(),
): ValidationResult {
  const title = raw.title?.trim() ?? '';
  const companyName = raw.companyName?.trim() ?? '';
  if (title.length < 3) return { job: null, reason: 'missing_title' };
  if (companyName.length < 2) return { job: null, reason: 'missing_company' };
  if (BLOCKED_TITLE_PATTERNS.some((re) => re.test(title))) {
    return { job: null, reason: 'blocked_title' };
  }
  if (!isValidApplyUrl(raw.applyUrl)) {
    return { job: null, reason: 'invalid_url' };
  }

  const descriptionText = stripHtml(raw.descriptionText);
  if (descriptionText && SCAM_TEXT_PATTERNS.some((re) => re.test(descriptionText))) {
    return { job: null, reason: 'scam_pattern' };
  }

  if (isExpiredJob(raw.expiresAt, now)) {
    return { job: null, reason: 'expired' };
  }

  const location = raw.location?.trim() || null;
  const remote = Boolean(raw.remote || /\bremote\b/i.test(`${title} ${location ?? ''}`));
  const seenAt = now.toISOString();
  const urls = normalizeJobApplicationUrls({
    applyUrl: raw.applyUrl,
    jobDetailsUrl: raw.jobDetailsUrl,
    companyWebsiteUrl: raw.companyWebsiteUrl,
    companyCareersUrl: raw.companyCareersUrl,
    sourceId: raw.sourceId,
  });

  return {
    job: {
      fingerprint: makeFingerprint(raw.sourceId, urls.applyUrl || raw.applyUrl, raw.externalId),
      canonicalKey: makeCanonicalKey(companyName, title, location, remote),
      companyName,
      companyLogoUrl: isValidCompanyLogoUrl(raw.companyLogoUrl) ? raw.companyLogoUrl.trim() : null,
      companyWebsiteUrl: urls.companyWebsiteUrl,
      companyCareersUrl: urls.companyCareersUrl,
      jobDetailsUrl: urls.jobDetailsUrl,
      applyUrlKind: urls.applyUrlKind,
      title,
      location,
      country: raw.country?.trim() || null,
      remote,
      employmentType: raw.employmentType?.trim() || null,
      experienceLevel: raw.experienceLevel?.trim() || null,
      salaryText: raw.salaryText?.trim() || null,
      descriptionText: descriptionText ? descriptionText.slice(0, 12_000) : null,
      applyUrl: urls.applyUrl,
      sourceId: raw.sourceId,
      externalId: raw.externalId,
      sources: [
        {
          sourceId: raw.sourceId,
          externalId: raw.externalId,
          applyUrl: urls.applyUrl,
          ...(urls.jobDetailsUrl ? { jobDetailsUrl: urls.jobDetailsUrl } : {}),
          ...(urls.companyWebsiteUrl ? { companyWebsiteUrl: urls.companyWebsiteUrl } : {}),
          ...(urls.companyCareersUrl ? { companyCareersUrl: urls.companyCareersUrl } : {}),
          applyUrlKind: urls.applyUrlKind,
          seenAt,
        },
      ],
      skills: Array.from(new Set((raw.skills ?? []).map((s) => s.trim()).filter(Boolean))).slice(0, 30),
      postedAt: raw.postedAt && !Number.isNaN(Date.parse(raw.postedAt)) ? new Date(raw.postedAt).toISOString() : null,
      expiresAt: raw.expiresAt && !Number.isNaN(Date.parse(raw.expiresAt)) ? new Date(raw.expiresAt).toISOString() : null,
      lastSeenAt: seenAt,
    },
  };
}

export function validateAndNormalizeJob(raw: RawJobCandidate, now = new Date()): NormalizedJob | null {
  return validateAndNormalizeJobWithReason(raw, now).job;
}
