import { isValidPublicJobTitle } from './feedRanking.js';

const COMPANY_ALIASES: Record<string, string> = {
  saigroup: 'SAIGroup',
  thenielsencompany: 'The Nielsen Company',
  koireadertechnologies: 'KoiReader Technologies',
  nitorinfotech1: 'Nitor Infotech',
  nitorinfotech: 'Nitor Infotech',
  hitachisolutions: 'Hitachi Solutions',
  rsconsultants: 'R.S. Consultants',
  qadinc: 'QAD, Inc.',
  definitivehcindia: 'Definitive Healthcare India',
  genzsrecruitmentsolutions: 'GenZ Recruitment Solutions',
  weqtechnologies: 'WeQ Technologies',
  lingarogroup: 'Lingaro Group',
  telefonicatech: 'Telefónica Tech',
  tradingtechnologies: 'Trading Technologies',
  beghouconsulting: 'Beghou Consulting',
  revenuebaseinc: 'RevenueBase Inc.',
  'aura-technologies': 'Aura Technologies',
  'ai-accountant': 'AI Accountant',
};

const TITLE_BRAND_SUFFIX_RE =
  /\s*(?:\||-|–|—)\s*(?:greenhouse|lever|ashby|workable|smartrecruiters|workday|rippling|careers?|jobs?|hiring|apply now|official site|linkedin|indeed|naukri|devsunite|hiredoor)\s*$/i;

const TITLE_AT_COMPANY_RE = /\s+@\s+[^@]{2,80}$/;

function normalizeKey(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Cleans raw ATS slug / display company names while preserving genuine official branding.
 */
export function normalizeCompanyDisplayName(rawName: unknown): string {
  if (typeof rawName !== 'string') return '';
  let name = rawName.replace(/\s+/g, ' ').trim();
  if (!name) return '';

  const lowerKey = name.toLowerCase();
  const compactKey = normalizeKey(name);
  if (COMPANY_ALIASES[lowerKey]) return COMPANY_ALIASES[lowerKey];
  if (COMPANY_ALIASES[compactKey]) return COMPANY_ALIASES[compactKey];

  // Strip trailing single digit on raw SmartRecruiters slug-like names (e.g. "NitorInfotech1")
  if (/^[A-Za-z]+\d$/.test(name) && name.length >= 6) {
    name = name.slice(0, -1);
  }

  // Convert hyphen/underscore slugs (e.g. "aura-technologies")
  if (/^[a-z0-9]+(?:[-_][a-z0-9]+)+$/i.test(name)) {
    return name
      .split(/[-_]+/)
      .map((w) => {
        if (/^(ai|ml|it|hr|qa|ui|ux|io|llp|inc|pvt|ltd)$/i.test(w)) return w.toUpperCase();
        return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
      })
      .join(' ');
  }

  // Split glued PascalCase slug with no spaces (e.g. "KoiReaderTechnologies", "HitachiSolutions")
  if (!name.includes(' ') && /^[A-Z][a-z]+(?:[A-Z][a-z]+)+$/.test(name)) {
    return name.replace(/(?<=[a-z])(?=[A-Z])/g, ' ');
  }

  return name;
}

/**
 * Cleans job titles by removing redundant company prefixes, `@ Company` suffixes,
 * website/ATS branding, and duplicate whitespace — without altering genuine role names.
 * Returns null if the title is invalid/placeholder (never fabricates titles).
 */
export function cleanJobTitle(rawTitle: unknown, rawCompany?: unknown): string | null {
  if (typeof rawTitle !== 'string') return null;
  let title = rawTitle.replace(/\s+/g, ' ').trim();
  if (!isValidPublicJobTitle(title)) return null;

  // Remove `@ Company` suffix (e.g. "Software Development Engineer 2 @ Sarvam")
  title = title.replace(TITLE_AT_COMPANY_RE, '').trim();

  // Remove ATS/website branding suffixes
  title = title.replace(TITLE_BRAND_SUFFIX_RE, '').trim();

  // Remove redundant leading company name (exact or compact-normalized match)
  const companyVariants = new Set<string>();
  if (typeof rawCompany === 'string' && rawCompany.trim()) {
    companyVariants.add(rawCompany.trim());
    companyVariants.add(normalizeCompanyDisplayName(rawCompany));
  }
  for (const comp of companyVariants) {
    if (!comp || comp.length < 3) continue;
    const escaped = comp.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // Also match dot/space-optional prefix (e.g. "R.S.Consultants" vs "R.S. Consultants")
    const flexPattern = comp
      .split(/\s+/)
      .filter(Boolean)
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('\\s*');
    const prefixRe = new RegExp(`^(?:${escaped}|${flexPattern})\\s*(?:[-–—:|]\\s*|\\s+)`, 'i');
    const stripped = title.replace(prefixRe, '').trim();
    if (stripped && stripped.length >= 4 && isValidPublicJobTitle(stripped)) {
      title = stripped;
    }
    // Also remove trailing " - CompanyName" or " | CompanyName"
    const suffixRe = new RegExp(`\\s*[-–—:|]\\s*(?:${escaped}|${flexPattern})$`, 'i');
    const strippedTail = title.replace(suffixRe, '').trim();
    if (strippedTail && strippedTail.length >= 4 && isValidPublicJobTitle(strippedTail)) {
      title = strippedTail;
    }
  }

  // Strip leftover generic prefix like "Software Development|"
  if (/^Software Development\s*\|\s*(.+)$/i.test(title)) {
    const after = title.replace(/^Software Development\s*\|\s*/i, '').trim();
    if (after.length >= 4 && isValidPublicJobTitle(after)) title = after;
  }

  title = title.replace(/\s+/g, ' ').replace(/^[\s\-–—:|]+|[\s\-–—:|]+$/g, '').trim();
  if (!isValidPublicJobTitle(title)) return null;
  return title;
}
