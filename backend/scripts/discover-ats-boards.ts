import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';
import { boards } from '../src/services/ingestion/urlVerifier.js';

dotenv.config({ path: process.env.ENV_PATH || 'D:/Matchverse ai/backend/.env' });
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  console.error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY');
  process.exit(1);
}

const sb = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
const CHECKPOINT_PATH = path.resolve(process.env.ATS_CHECKPOINT_PATH || '.ats-discovery-checkpoint.json');
const OUTPUT_PATH = path.resolve(process.env.ATS_OUTPUT_PATH || 'scripts/discovered-boards.json');
const PAGE_SIZE = 500;
const CONCURRENCY = Math.min(10, Math.max(2, Number(process.env.CONCURRENCY || 8)));
const MAX_COMPANIES = Number(process.env.BATCH_LIMIT || 0); // 0 = all remaining companies

interface DiscoveredBoard {
  type: 'greenhouse' | 'lever' | 'ashby' | 'smartrecruiters' | 'workable';
  slug: string;
  name: string;
  jobsCount: number;
  verifiedAt: string;
}

interface Checkpoint {
  checkedSlugs: string[];
  discovered: DiscoveredBoard[];
  updatedAt: string;
}

function loadCheckpoint(): Checkpoint {
  try {
    if (existsSync(CHECKPOINT_PATH)) {
      return JSON.parse(readFileSync(CHECKPOINT_PATH, 'utf8')) as Checkpoint;
    }
  } catch {
    // Start fresh
  }
  return { checkedSlugs: [], discovered: [], updatedAt: new Date().toISOString() };
}

function saveCheckpoint(cp: Checkpoint): void {
  cp.updatedAt = new Date().toISOString();
  writeFileSync(CHECKPOINT_PATH, JSON.stringify(cp, null, 2));
  writeFileSync(OUTPUT_PATH, JSON.stringify(cp.discovered, null, 2));
}

function toCandidateSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/\b(?:inc|llc|ltd|pvt|private|limited|corp|corporation|technologies|technology|solutions|india|gmbh|ag|sa|bv)\b\.?/gi, '')
    .replace(/[^a-z0-9]+/g, '')
    .trim();
}

const existingBoards = new Set(boards.map(([t, s]) => `${t}:${s.toLowerCase()}`));

async function probeEmployer(name: string, slug: string): Promise<DiscoveredBoard | null> {
  if (slug.length < 3) return null;
  const now = new Date().toISOString();

  // 1. Greenhouse
  if (!existingBoards.has(`greenhouse:${slug}`)) {
    try {
      const r = await fetch(`https://boards-api.greenhouse.io/v1/boards/${slug}/jobs`, {
        signal: AbortSignal.timeout(3500),
      });
      if (r.ok) {
        const j = (await r.json()) as { jobs?: unknown[] };
        if (Array.isArray(j.jobs) && j.jobs.length > 0) {
          return { type: 'greenhouse', slug, name, jobsCount: j.jobs.length, verifiedAt: now };
        }
      }
    } catch {}
  }

  // 2. Lever
  if (!existingBoards.has(`lever:${slug}`)) {
    try {
      const r = await fetch(`https://api.lever.co/v0/postings/${slug}?mode=json`, {
        signal: AbortSignal.timeout(3500),
      });
      if (r.ok) {
        const j = (await r.json()) as unknown[];
        if (Array.isArray(j) && j.length > 0) {
          return { type: 'lever', slug, name, jobsCount: j.length, verifiedAt: now };
        }
      }
    } catch {}
  }

  // 3. Ashby
  if (!existingBoards.has(`ashby:${slug}`)) {
    try {
      const r = await fetch(`https://api.ashbyhq.com/posting-api/job-board/${slug}`, {
        signal: AbortSignal.timeout(3500),
      });
      if (r.ok) {
        const j = (await r.json()) as { jobs?: unknown[] };
        if (Array.isArray(j.jobs) && j.jobs.length > 0) {
          return { type: 'ashby', slug, name, jobsCount: j.jobs.length, verifiedAt: now };
        }
      }
    } catch {}
  }

  // 4. SmartRecruiters
  if (!existingBoards.has(`smartrecruiters:${slug}`)) {
    try {
      const r = await fetch(`https://api.smartrecruiters.com/v1/companies/${slug}/postings?limit=1`, {
        signal: AbortSignal.timeout(3500),
      });
      if (r.ok) {
        const j = (await r.json()) as { totalFound?: number; content?: unknown[] };
        if ((j.totalFound ?? 0) > 0 || (Array.isArray(j.content) && j.content.length > 0)) {
          return { type: 'smartrecruiters', slug, name, jobsCount: j.totalFound ?? 1, verifiedAt: now };
        }
      }
    } catch {}
  }

  return null;
}

async function main() {
  const cp = loadCheckpoint();
  const checked = new Set(cp.checkedSlugs);
  const foundKeys = new Set(cp.discovered.map((b) => `${b.type}:${b.slug}`));

  const { count: totalCompanies } = await sb.from('companies').select('id', { count: 'exact', head: true });
  console.log('BASELINE:', {
    totalCompanies,
    existingVerifiedBoards: boards.length,
    alreadyChecked: checked.size,
    previouslyDiscovered: cp.discovered.length,
  });

  const t0 = Date.now();
  let runChecked = 0;
  let runFound = 0;
  let stop = false;

  for (let off = 0; !stop; off += PAGE_SIZE) {
    const { data, error } = await sb
      .from('companies')
      .select('name')
      .order('id', { ascending: true })
      .range(off, off + PAGE_SIZE - 1);
    if (error) throw error;
    if (!data?.length) break;

    const pending: Array<{ name: string; slug: string }> = [];
    for (const row of data) {
      const name = String(row.name || '').trim();
      const slug = toCandidateSlug(name);
      if (slug.length < 3 || checked.has(slug)) continue;
      checked.add(slug);
      pending.push({ name, slug });
    }

    for (let i = 0; i < pending.length; i += CONCURRENCY) {
      if (MAX_COMPANIES > 0 && runChecked >= MAX_COMPANIES) {
        stop = true;
        break;
      }
      const batch = pending.slice(i, i + CONCURRENCY);
      const results = await Promise.all(batch.map((c) => probeEmployer(c.name, c.slug)));
      for (let j = 0; j < batch.length; j++) {
        cp.checkedSlugs.push(batch[j].slug);
        runChecked++;
        const hit = results[j];
        if (hit && !foundKeys.has(`${hit.type}:${hit.slug}`)) {
          foundKeys.add(`${hit.type}:${hit.slug}`);
          cp.discovered.push(hit);
          runFound++;
        }
      }
      if (runChecked % 80 === 0) {
        saveCheckpoint(cp);
        console.log(`Progress: checked=${runChecked} found=${runFound} elapsed=${Math.round((Date.now() - t0) / 1000)}s`);
      }
    }

    if (data.length < PAGE_SIZE) break;
  }

  saveCheckpoint(cp);
  console.log(`DONE in ${Math.round((Date.now() - t0) / 1000)}s`, {
    totalCompanies,
    runChecked,
    runFound,
    totalDiscovered: cp.discovered.length,
    outputPath: OUTPUT_PATH,
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
