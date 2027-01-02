const HTML_ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&apos;': "'",
  '&nbsp;': ' ',
  '&ndash;': '–',
  '&mdash;': '—',
  '&bull;': '•',
};

/**
 * Strips unnecessary HTML markup, scripts, styles, and redundant whitespace while
 * preserving the COMPLETE meaningful job description, requirements, and formatting
 * (no arbitrary character truncation).
 */
export function compactJobDescription(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  let text = raw;
  if (!text.trim()) return null;

  // Remove non-content tags completely
  text = text
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|iframe)[^>]*>[\s\S]*?<\/\1>/gi, ' ');

  // Preserve semantic line breaks & list bullets before stripping remaining HTML tags
  text = text
    .replace(/<\s*br\s*\/?\s*>/gi, '\n')
    .replace(/<\s*\/\s*(p|div|h[1-6]|tr|section|article)\s*>/gi, '\n')
    .replace(/<\s*li[^>]*>/gi, '\n• ')
    .replace(/<\s*\/\s*li\s*>/gi, '')
    .replace(/<[^>]+>/g, ' ');

  // Decode common HTML entities
  text = text.replace(/&(amp|lt|gt|quot|#39|apos|nbsp|ndash|mdash|bull);/gi, (m) => {
    return HTML_ENTITIES[m.toLowerCase()] ?? m;
  });

  // Normalize horizontal spaces and collapse excessive blank lines
  text = text
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return text || null;
}

/**
 * Evaluates configurable soft-limit capacity backpressure for Supabase storage hygiene.
 */
export function evaluateStorageBackpressure(input: {
  estimatedJobsCount: number;
  softLimit?: number;
}): { backpressure: boolean; usagePct: number; softLimit: number } {
  const softLimit =
    input.softLimit ??
    (Number.parseInt(process.env.SUPABASE_JOBS_SOFT_LIMIT ?? '', 10) || 85_000);
  const safeLimit = Math.max(1_000, softLimit);
  const usagePct = Math.round((Math.max(0, input.estimatedJobsCount) / safeLimit) * 1000) / 10;
  return {
    backpressure: input.estimatedJobsCount >= safeLimit,
    usagePct,
    softLimit: safeLimit,
  };
}
