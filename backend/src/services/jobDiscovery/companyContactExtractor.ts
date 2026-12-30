import { isExactCanonicalLinkedInJobUrl, isAggregatorListingHost, sanitizeHttpUrl } from '../ingestion/directApply.js';

const BLOCKED_EMAIL_PREFIXES = /^(?:support|help|helpdesk|customerservice|customer-service|info|sales|billing|accounts|invoice|noreply|no-reply|donotreply|do-not-reply|privacy|legal|compliance|admin|webmaster|press|media|pr|marketing|abuse|security|dpo|feedback|contact|enquiries|inquiries|hello|hi|team|office|accommodations?|accessibility|ada|eeo|benefits|application-?assistance|recruiting-?support|hr-?support|scam|fraud|phishing|ethics|whistleblower|integrity)$/i;
const RECRUITING_EMAIL_PREFIXES = /^(?:careers?|jobs?|hiring|hr|talent|recruit|recruiting|recruitment|people|peopleops|apply|applications?|intern|internships?|campus|university|earlycareers?|staffing|ta)$/i;
const RECRUITING_CONTEXT_RE = /\b(?:hr|human\s+resources|recruit(?:er|ing|ment)?|hiring|talent|career(?:s)?|job(?:s)?|apply|application|interview|resume|cv|ansprechpartner(?:in)?|bellen|rückfragen)\b/i;
const NON_RECRUITING_CONTEXT_RE = /\b(?:customer\s+support|technical\s+support|system(?:ets)?\s+support|it\s+support|help\s*desk|billing|refund|sales\s+inquiry|press\s+inquiry|media\s+inquiry|general\s+inquiries|accommodation(?:s)?|disabilit(?:y|ies)|religious\s+observance|reasonable\s+adjustment|application\s+assistance|assistance\s+(?:in|with|completing)\s+(?:applying|the\s+application|our\s+online)|equal\s+pay\s+and\s+opportunities|pay\s+transparency|report\s+(?:the|an?)\s+issue|vigilant|phishing|scam|fraud|will\s+be\s+reaching\s+out)\b/i;
const PHONE_ID_PREFIX_RE = /(?:req(?:uisition)?\s*id|job\s*(?:id|code|number|no\.?)|c[oó]digo\s*da\s*vaga|ref(?:erence)?\s*(?:id|no\.?|code)|opening\s*id|posting\s*id|id)\s*[:#-]?\s*[a-z]?$/i;

function getContextWindow(text: string, idx: number, len: number, radius = 140): string {
  return text.slice(Math.max(0, idx - radius), Math.min(text.length, idx + len + radius));
}

export function extractRecruitmentEmails(htmlOrText: string | null | undefined, verifiedDomain?: string | null): string[] {
  if (!htmlOrText || typeof htmlOrText !== 'string') return [];
  const seen = new Set<string>();
  const out: string[] = [];
  const domainLower = verifiedDomain?.trim().toLowerCase() || null;
  const segments = htmlOrText.split(/<\/(?:p|div|li|tr|h[1-6])>|<br\s*\/?>|\n/i);

  for (const seg of segments) {
    const text = seg.replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ');
    const matches = text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) ?? [];
    for (const raw of matches) {
      const email = raw.toLowerCase().replace(/[.,;:)>\]'"]+$/, '');
      if (seen.has(email)) continue;
      const atIdx = email.indexOf('@');
      if (atIdx <= 0) continue;
      const local = email.slice(0, atIdx);
      const domain = email.slice(atIdx + 1);
      if (/\.(?:png|jpg|jpeg|webp|gif|svg)$/i.test(domain)) continue;
      if (BLOCKED_EMAIL_PREFIXES.test(local)) continue;
      if (isAggregatorListingHost(domain)) continue;
      if (domainLower && domain !== domainLower && !domain.endsWith(`.${domainLower}`)) continue;

      const idx = text.toLowerCase().indexOf(email);
      const window = idx >= 0 ? getContextWindow(text, idx, email.length) : '';
      if (window && NON_RECRUITING_CONTEXT_RE.test(window)) continue;
      if (!RECRUITING_EMAIL_PREFIXES.test(local) && !RECRUITING_CONTEXT_RE.test(window)) continue;

      seen.add(email);
      out.push(email);
    }
  }
  return out;
}

export function extractRecruitmentPhones(htmlOrText: string | null | undefined): string[] {
  if (!htmlOrText || typeof htmlOrText !== 'string') return [];
  const out: string[] = [];
  const seen = new Set<string>();
  const segments = htmlOrText.split(/<\/(?:p|div|li|tr|h[1-6])>|<br\s*\/?>|\n/i);

  for (const seg of segments) {
    // Strip HTML tags and URLs so slugs like dec2026-026327 are never parsed as phone numbers.
    const segPlain = seg
      .replace(/<[^>]+>/g, ' ')
      .replace(/https?:\/\/[^\s<>"')]+/gi, ' ')
      .replace(/\bwww\.[^\s<>"')]+/gi, ' ');
    if (!RECRUITING_CONTEXT_RE.test(segPlain) || NON_RECRUITING_CONTEXT_RE.test(segPlain)) continue;

    for (const m of seg.matchAll(/href=["']tel:([^"']+)["']/gi)) {
      const cleaned = (m[1] ?? '').replace(/[^\d+]/g, '');
      if (cleaned.replace(/\D/g, '').length >= 7 && cleaned.replace(/\D/g, '').length <= 15 && !seen.has(cleaned)) {
        seen.add(cleaned);
        out.push(cleaned);
      }
    }

    for (const m of segPlain.matchAll(/(?:\+\d{1,3}[\s.-]?)?(?:\(?\d{2,5}\)?[\s.-]?){2,4}\d{2,5}/g)) {
      const rawMatch = m[0];
      const matchStart = m.index ?? 0;
      const before = segPlain.slice(Math.max(0, matchStart - 25), matchStart);
      if (PHONE_ID_PREFIX_RE.test(before)) continue;
      // Reject unseparated 10-15 digit IDs when preceded by a single letter (e.g. A70096121865)
      if (matchStart > 0 && /[a-zA-Z]/.test(segPlain[matchStart - 1] ?? '') && !rawMatch.trim().startsWith('+')) continue;

      const digits = rawMatch.replace(/\D/g, '');
      if (digits.length < 10 || digits.length > 15) continue;
      const normalized = rawMatch.trim().startsWith('+') ? `+${digits}` : digits;
      if (!seen.has(normalized)) {
        seen.add(normalized);
        out.push(normalized);
      }
    }
  }
  return out;
}

export type ApplicationChannel = 'official_apply' | 'linkedin_job' | 'email_apply' | 'contact_hr' | 'draft_retry';

export interface ResolvedApplicationChannel {
  channel: ApplicationChannel;
  label: 'Apply Now' | 'Apply on LinkedIn' | 'Email Apply' | 'Contact HR' | 'Unavailable';
  url: string | null;
  shouldPublish: boolean;
}

/**
 * Deterministic 5-tier application destination priority:
 * 1. Verified official company/ATS vacancy URL -> Apply Now
 * 2. Verified exact canonical LinkedIn job URL -> Apply Now
 * 3. Verified recruitment email -> Email Apply
 * 4. Verified recruitment phone -> Contact HR
 * 5. Otherwise -> draft_retry (never published in public feeds)
 */
export function resolveApplicationChannel(input: {
  officialOrAtsUrl?: string | null;
  linkedinJobUrl?: string | null;
  recruitmentEmail?: string | null;
  recruitmentPhone?: string | null;
}): ResolvedApplicationChannel {
  const official = sanitizeHttpUrl(input.officialOrAtsUrl);
  if (official) {
    try {
      const host = new URL(official).hostname;
      if (!isAggregatorListingHost(host)) {
        return { channel: 'official_apply', label: 'Apply Now', url: official, shouldPublish: true };
      }
    } catch {
      // fall through
    }
  }

  const linkedin = sanitizeHttpUrl(input.linkedinJobUrl);
  if (linkedin && isExactCanonicalLinkedInJobUrl(linkedin)) {
    return { channel: 'linkedin_job', label: 'Apply on LinkedIn', url: linkedin, shouldPublish: true };
  }

  const email = input.recruitmentEmail?.trim().toLowerCase() ?? '';
  if (email && /^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(email)) {
    const local = email.slice(0, email.indexOf('@'));
    if (!BLOCKED_EMAIL_PREFIXES.test(local) && !isAggregatorListingHost(email.slice(email.indexOf('@') + 1))) {
      return { channel: 'email_apply', label: 'Email Apply', url: `mailto:${email}`, shouldPublish: true };
    }
  }

  const phone = input.recruitmentPhone?.replace(/[^\d+]/g, '') ?? '';
  if (/^\+?\d{7,15}$/.test(phone)) {
    return { channel: 'contact_hr', label: 'Contact HR', url: `tel:${phone}`, shouldPublish: true };
  }

  return { channel: 'draft_retry', label: 'Unavailable', url: null, shouldPublish: false };
}
