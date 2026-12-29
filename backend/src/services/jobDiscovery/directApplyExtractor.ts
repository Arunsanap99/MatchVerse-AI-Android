/**
 * Direct TypeScript port of AlloteMeTech's `server/src/controllers/jobController.js`
 * direct application URL extraction helpers and `server/src/services/companyJobSync.js`
 * logo validator.
 *
 * Source: https://github.com/shivam222343/AlloteMeTech (commit 9d6522e)
 * Reused with owner permission confirmed by the user.
 */

export function decodeSerializedJsonString(str: string | null | undefined): string {
  if (!str) return '';
  return str
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\\//g, '/')
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, '\\')
    .trim();
}

export function extractDirectApplyLinkFromHtml(html: string | null | undefined): string | null {
  if (!html || typeof html !== 'string') return null;

  // 1. Look for applicationLink in Next.js / React serialized stream:
  // e.g. \"applicationLink\":\"https://...\" or "applicationLink":"https://..."
  const appLinkMatch = html.match(/\\*"applicationLink\\*"\s*:\s*\\*"((?:\\.|[^"\\])*?)(?:\\*"|")/i);
  if (appLinkMatch && appLinkMatch[1]) {
    const raw = decodeSerializedJsonString(appLinkMatch[1]);
    if ((raw.startsWith('http://') || raw.startsWith('https://')) && !raw.toLowerCase().includes('hiredoor.in')) {
      return raw;
    }
  }

  // 2. Look for externalUrl / applyUrl / applyLink in stream
  const altMatch = html.match(/\\*"(?:applyUrl|externalApplyUrl|directApplyUrl|externalUrl)\\*"\s*:\s*\\*"((?:\\.|[^"\\])*?)(?:\\*"|")/i);
  if (altMatch && altMatch[1]) {
    const raw = decodeSerializedJsonString(altMatch[1]);
    if ((raw.startsWith('http://') || raw.startsWith('https://')) && !raw.toLowerCase().includes('hiredoor.in')) {
      return raw;
    }
  }

  // 3. Scan for Google Forms in HTML / stream
  const gFormMatch = html.match(/https?:\/\/(?:docs\.google\.com\/forms\/d\/[a-zA-Z0-9_\-\/]+|forms\.gle\/[a-zA-Z0-9_\-]+)/i);
  if (gFormMatch) {
    const found = decodeSerializedJsonString(gFormMatch[0]);
    if (!found.includes('1FAIpQLSfQWc_lv_mvwR3mbksJyjCTUjiOgEFjty8N36em97v2diOP_w')) {
      return found;
    }
  }

  return null;
}

export function isValidCompanyLogo(url: string | null | undefined): boolean {
  if (!url || typeof url !== 'string') return false;
  const clean = url.trim().toLowerCase();
  if (!clean.startsWith('http://') && !clean.startsWith('https://') && !clean.startsWith('data:image/')) return false;
  if (clean.includes('google.com/s2/favicons') && clean.includes('sz=16')) return false;
  return true;
}
