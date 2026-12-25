const entities: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '\u2013',
  mdash: '\u2014',
  rsquo: '\u2019',
  bull: '\u2022',
};
export function cleanPosting(raw: string | null | undefined) {
  let body = raw || '';
  for (let i = 0; i < 3; i++) {
    const decoded = body.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (full, k: string) => {
      if (!k.startsWith('#')) return entities[k.toLowerCase()] ?? full;
      const n = k[1].toLowerCase() === 'x' ? parseInt(k.slice(2), 16) : Number(k.slice(1));
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : full;
    });
    if (decoded === body) break;
    body = decoded;
  }
  return body
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<li\b[^>]*>/gi, '\n\u2022 ')
    .replace(/<\/?(?:p|div|ul|ol|br|h[1-6]|section|tr)\b[^>]*>/gi, '\n')
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
