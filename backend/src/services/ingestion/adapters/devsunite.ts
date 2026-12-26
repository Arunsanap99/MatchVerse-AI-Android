import type { RawJobCandidate } from '../types.js';

const BASE_URL = 'https://devsunite.com';
const HUB_FEEDS = [
  '/jobs.md',
  '/jobs-in-bangalore.md',
  '/jobs-in-mumbai-pune.md',
  '/jobs-in-hyderabad.md',
  '/jobs-in-delhi-ncr.md',
  '/jobs-in-chennai.md',
  '/jobs-in-usa.md',
  '/jobs-in-uk.md',
  '/jobs-in-canada.md',
  '/jobs-in-germany.md',
  '/jobs-in-australia.md',
];
const MAX_JOBS = 150;
const CONCURRENCY = 5;
const HEADERS = {
  'User-Agent': 'MatchVerse-Bot/0.1 (+https://matchverse-ai-android.onrender.com)',
  Accept: 'text/markdown, text/html, */*',
};

function parseMarkdownListing(md: string, canonicalUrl: string): RawJobCandidate | null {
  const heading = /^#\s+(.+?)\s+at\s+(.+)$/m.exec(md);
  const meta = (label: string) =>
    new RegExp(`^-\\s+\\*\\*${label}\\*\\*:\\s*(.+)$`, 'mi').exec(md)?.[1]?.trim() ?? '';

  const companyName = meta('Company') || heading?.[2]?.trim() || '';
  const title = meta('Role') || heading?.[1]?.trim() || '';
  if (!companyName || !title) return null;

  const location = meta('Location') || undefined;
  const employmentType = meta('Employment type') || undefined;
  const experienceLevel = meta('Experience') || undefined;
  const salaryRaw = meta('Salary');
  const salaryText = salaryRaw && !/^competitive$/i.test(salaryRaw) ? salaryRaw : undefined;
  const postedRaw = meta('Posted');
  const postedAt = postedRaw && !Number.isNaN(Date.parse(postedRaw)) ? new Date(postedRaw).toISOString() : undefined;

  const skillsBlock = /##\s+Required skills\s+([\s\S]*?)(?:\n##\s|$)/i.exec(md)?.[1] ?? '';
  const skills = skillsBlock
    .split(/\r?\n/)
    .map((l) => l.replace(/^-\s+/, '').trim())
    .filter(Boolean)
    .slice(0, 20);

  const descBlock = /##\s+Job description\s+([\s\S]*)$/i.exec(md)?.[1]?.trim() ?? md;
  const slug = canonicalUrl.split('/').pop() || canonicalUrl;
  const remote = /\bremote\b/i.test(`${location ?? ''} ${title} ${md.slice(0, 400)}`);

  return {
    sourceId: 'devsunite',
    externalId: slug,
    title,
    companyName,
    location,
    remote,
    employmentType,
    experienceLevel,
    salaryText,
    skills,
    descriptionText: descBlock.slice(0, 12000),
    applyUrl: canonicalUrl,
    postedAt,
  };
}

export async function fetchDevsUnite(): Promise<RawJobCandidate[]> {
  const slugs = new Set<string>();
  for (const hub of HUB_FEEDS) {
    if (slugs.size >= MAX_JOBS) break;
    try {
      const res = await fetch(`${BASE_URL}${hub}`, { headers: HEADERS, signal: AbortSignal.timeout(12_000) });
      if (!res.ok) continue;
      const body = await res.text();
      for (const m of body.matchAll(/https:\/\/devsunite\.com(\/jobs\/[a-z0-9-]+)(?:\.md)?/gi)) {
        const path = m[1];
        if (!slugs.has(path)) {
          slugs.add(path);
          if (slugs.size >= MAX_JOBS) break;
        }
      }
      await new Promise((r) => setTimeout(r, 150));
    } catch {
      // Continue across remaining hubs
    }
  }

  const paths = [...slugs].slice(0, MAX_JOBS);
  const jobs: RawJobCandidate[] = [];
  for (let i = 0; i < paths.length; i += CONCURRENCY) {
    const batch = paths.slice(i, i + CONCURRENCY);
    const results = await Promise.all(
      batch.map(async (path) => {
        const canonical = `${BASE_URL}${path}`;
        try {
          const res = await fetch(`${canonical}.md`, {
            headers: HEADERS,
            signal: AbortSignal.timeout(10_000),
          });
          if (!res.ok) return null;
          const md = await res.text();
          return parseMarkdownListing(md, canonical);
        } catch {
          return null;
        }
      }),
    );
    for (const item of results) {
      if (item) jobs.push(item);
    }
    if (i + CONCURRENCY < paths.length) await new Promise((r) => setTimeout(r, 150));
  }
  return jobs;
}
