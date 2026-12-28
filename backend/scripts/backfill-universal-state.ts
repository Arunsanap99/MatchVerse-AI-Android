import fs from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import { normalizeJobApplicationUrls } from '../src/services/ingestion/directApply.js';
import { resolveUniversalDestination } from '../src/services/ingestion/universalResolver.js';
import {
  classifyVacancyFromSignals,
  isVerificationStale,
} from '../src/services/ingestion/activeVacancyVerifier.js';

const AUTHORIZED_ATS_SOURCES = new Set([
  'greenhouse',
  'lever',
  'ashby',
  'workable',
  'smartrecruiters',
  'workday',
  'recruitee',
  'personio',
  'breezy',
  'pinpoint',
  'jazzhr',
  'bamboohr',
  'dover',
  'rippling',
  'teamtailor',
  'manatal',
  'oracle_cloud',
  'successfactors',
  'factorial',
  'jobscore',
  'homerun',
  'gupy',
  'softgarden',
  'join_com',
]);

function loadEnv(envPath: string) {
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, 'utf8');
  for (const line of content.split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m && !process.env[m[1]]) {
      process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
    }
  }
}

const envArgIdx = process.argv.indexOf('--env');
loadEnv(envArgIdx >= 0 && process.argv[envArgIdx + 1] ? process.argv[envArgIdx + 1] : '.env');
const maxArgIdx = process.argv.indexOf('--max');
const MAX_ROWS = maxArgIdx >= 0 && process.argv[maxArgIdx + 1] ? Number(process.argv[maxArgIdx + 1]) : Infinity;

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY;
if (!supabaseUrl || !supabaseKey) {
  console.error('Missing SUPABASE_URL or service role key');
  process.exit(1);
}

const sb = createClient(supabaseUrl, supabaseKey, { auth: { persistSession: false } });
const PAGE_SIZE = 500;
const CHECKPOINT_FILE = '.universal-backfill-checkpoint.json';
let concurrency = 4;
let cleanStreak = 0;

interface JobRow {
  id: string;
  source_id: string | null;
  apply_url: string | null;
  job_details_url: string | null;
  company_website_url: string | null;
  company_careers_url: string | null;
  apply_url_kind: string | null;
  expires_at: string | null;
  last_seen_at: string | null;
}

async function main() {
  const started = Date.now();
  const nowMs = Date.now();
  let lastId = '';
  let scanned = 0;
  let updated = 0;
  let errors = 0;
  const kindCounts: Record<string, number> = {};
  const stateCounts: Record<string, number> = {};

  while (scanned < MAX_ROWS) {
    const remaining = Number.isFinite(MAX_ROWS) ? Math.min(PAGE_SIZE, MAX_ROWS - scanned) : PAGE_SIZE;
    let q = sb
      .from('jobs')
      .select(
        'id, source_id, apply_url, job_details_url, company_website_url, company_careers_url, apply_url_kind, expires_at, last_seen_at',
      )
      .eq('status', 'published')
      .is('apply_url_kind', null)
      .order('id', { ascending: true })
      .limit(remaining);
    if (lastId) q = q.gt('id', lastId);

    const { data, error } = await q;
    if (error) {
      console.error('Fetch error:', error.message);
      errors++;
      break;
    }
    const rows = (data ?? []) as JobRow[];
    if (rows.length === 0) break;
    lastId = rows[rows.length - 1].id;
    scanned += rows.length;

    const updates: Array<{ id: string; patch: Record<string, unknown> }> = [];
    for (const row of rows) {
      const norm = normalizeJobApplicationUrls({
        applyUrl: row.apply_url,
        jobDetailsUrl: row.job_details_url,
        companyWebsiteUrl: row.company_website_url,
        companyCareersUrl: row.company_careers_url,
        sourceId: row.source_id,
      });
      const resolved = resolveUniversalDestination({
        officialEmployerUrl: norm.applyUrlKind === 'direct' ? norm.applyUrl : null,
        atsUrl: norm.applyUrlKind === 'direct' ? norm.applyUrl : null,
        originalSourceUrl: row.apply_url,
        sourceId: row.source_id,
      });
      const isAts = row.source_id ? AUTHORIZED_ATS_SOURCES.has(row.source_id) : false;
      const recentlySeen = !isVerificationStale(row.last_seen_at, nowMs);
      const isVerifiedAts = isAts && recentlySeen && norm.applyUrlKind === 'direct';

      const evidence = classifyVacancyFromSignals({
        sourceId: row.source_id,
        applyUrl: resolved.selectedUrl ?? norm.applyUrl,
        expiresAt: row.expires_at,
        presentInCompleteAtsFeed: isVerifiedAts ? true : undefined,
        feedWasComplete: isVerifiedAts ? true : undefined,
        nowMs,
      });

      kindCounts[norm.applyUrlKind] = (kindCounts[norm.applyUrlKind] ?? 0) + 1;
      stateCounts[evidence.state] = (stateCounts[evidence.state] ?? 0) + 1;

      updates.push({
        id: row.id,
        patch: {
          company_website_url: norm.companyWebsiteUrl,
          company_careers_url: norm.companyCareersUrl,
          job_details_url: norm.jobDetailsUrl,
          apply_url_kind: norm.applyUrlKind,
          vacancy_verification_evidence: evidence,
          vacancy_verified_at: isVerifiedAts ? row.last_seen_at : null,
        },
      });
    }

    // Adaptive bounded concurrent updates with retry & exact error logging (does NOT touch identity columns)
    for (let i = 0; i < updates.length; ) {
      const step = concurrency;
      const slice = updates.slice(i, i + step);
      i += slice.length;
      let sawTimeout = false;
      const results = await Promise.all(
        slice.map(async (u) => {
          for (let attempt = 0; attempt <= 2; attempt++) {
            const res = await sb.from('jobs').update(u.patch).eq('id', u.id);
            if (!res.error) return { ok: true as const };
            if (res.error.code === '57014') sawTimeout = true;
            if (attempt === 2) {
              return { ok: false as const, id: u.id, message: res.error.message, code: res.error.code };
            }
            await new Promise((r) => setTimeout(r, 350 * 2 ** attempt));
          }
          return { ok: false as const, id: u.id, message: 'exhausted retries' };
        }),
      );
      for (const r of results) {
        if (r.ok) {
          updated++;
          cleanStreak++;
        } else {
          errors++;
          cleanStreak = 0;
          if (errors <= 20) console.error('UPDATE_ERROR', JSON.stringify(r));
        }
      }
      if (sawTimeout) {
        concurrency = Math.max(2, concurrency - 2);
        cleanStreak = 0;
        await new Promise((r) => setTimeout(r, 1500));
      } else if (cleanStreak >= 200 && concurrency < 6) {
        concurrency = Math.min(6, concurrency + 1);
        cleanStreak = 0;
      }
    }

    const snap = {
      lastId,
      scanned,
      updated,
      errors,
      concurrency,
      elapsedSec: Math.round((Date.now() - started) / 1000),
      updatedAt: new Date().toISOString(),
      kindCounts,
      stateCounts,
    };
    fs.writeFileSync(CHECKPOINT_FILE, JSON.stringify(snap, null, 2));

    if (scanned % 2000 === 0 || rows.length < PAGE_SIZE) {
      console.log(JSON.stringify(snap));
    }
  }

  console.log(
    'BACKFILL_COMPLETE',
    JSON.stringify({
      scanned,
      updated,
      errors,
      elapsedSec: Math.round((Date.now() - started) / 1000),
      kindCounts,
      stateCounts,
    }),
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
