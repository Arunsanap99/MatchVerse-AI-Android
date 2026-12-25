import type { RawJobCandidate } from './types.js';

export interface JobLead {
  companyName: string;
  title: string;
  location?: string | null;
}

function normCompany(value: string | null | undefined): string {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function normTitle(value: string | null | undefined): string {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Resolves a job discovery lead (company + title) to a verified official ATS/employer
 * apply URL from an already-verified catalog. Never returns aggregator domains.
 * Ported (pure function only) from SkillVerse recruitment lead resolution.
 */
export function resolveOfficialApplyUrlFromAtsJobs(
  lead: JobLead,
  verifiedJobs: Array<{ companyName?: string | null; title?: string | null; applyUrl?: string | null; sourceId?: string | null }>,
): string {
  const leadComp = normCompany(lead.companyName);
  const leadTitle = normTitle(lead.title);
  if (!leadComp || !leadTitle) return '';

  for (const job of verifiedJobs) {
    if (!job || !job.applyUrl) continue;
    if (/hiredoor\.in|linkedin\.com|naukri\.com|indeed\.com|internshala\.com|whatsapp\.com|wa\.me|t\.me/i.test(job.applyUrl)) {
      continue;
    }
    const jComp = normCompany(job.companyName);
    if (!jComp || (jComp !== leadComp && !jComp.includes(leadComp) && !leadComp.includes(jComp))) {
      continue;
    }
    const jTitle = normTitle(job.title);
    if (jTitle === leadTitle || (leadTitle.length >= 8 && (jTitle.includes(leadTitle) || leadTitle.includes(jTitle)))) {
      return job.applyUrl;
    }
  }
  return '';
}

/**
 * Converts relative timestamps such as "9h ago", "2d ago", "3w ago" into ISO timestamps.
 */
export function parseRelativePostedAt(text: string | null | undefined, nowMs = Date.now()): string | null {
  const raw = String(text ?? '').trim();
  if (!raw) return null;
  if (/just now|today/i.test(raw)) return new Date(nowMs).toISOString();
  if (/yesterday/i.test(raw)) return new Date(nowMs - 86_400_000).toISOString();
  const match = raw.match(/(\d+)\s*([mhdw])\s*ago/i);
  if (!match) return null;
  const n = Number(match[1]) || 0;
  const unit = match[2].toLowerCase();
  const mult = unit === 'm' ? 60_000 : unit === 'h' ? 3_600_000 : unit === 'd' ? 86_400_000 : 7 * 86_400_000;
  return new Date(nowMs - n * mult).toISOString();
}

/**
 * Lightweight classification helper for fresher, internship, remote, hybrid, and employment type.
 */
export function classifyJobMetadata(candidate: Pick<RawJobCandidate, 'title' | 'location' | 'descriptionText' | 'remote' | 'employmentType' | 'experienceLevel'>) {
  const combined = `${candidate.title ?? ''} ${candidate.location ?? ''} ${candidate.employmentType ?? ''} ${candidate.experienceLevel ?? ''}`.toLowerCase();
  const employmentType =
    candidate.employmentType ||
    (combined.includes('intern') ? 'internship' : combined.includes('contract') ? 'contract' : 'full-time');
  const workMode: 'remote' | 'hybrid' | 'onsite' =
    candidate.remote || combined.includes('remote') || combined.includes('work from home')
      ? 'remote'
      : combined.includes('hybrid')
        ? 'hybrid'
        : 'onsite';
  const experienceLevel =
    candidate.experienceLevel ||
    (combined.includes('intern')
      ? 'internship'
      : /fresher|graduate|entry[\s-]level|0[\s–-]+1|0[\s–-]+2/.test(combined)
        ? 'fresher'
        : /junior|1[\s–-]+3/.test(combined)
          ? 'junior'
          : 'experienced');
  return { employmentType, workMode, experienceLevel };
}
