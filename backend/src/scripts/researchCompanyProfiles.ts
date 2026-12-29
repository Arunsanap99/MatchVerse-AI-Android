import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import '../config/runtime.js';
import { getSupabaseAdminClient } from '../lib/supabase.js';
import { discoverCompanyIntelligence } from '../services/catalog/companyIntelligence.js';
import type { FirestoreCompanyRecord } from '../services/catalog/catalogSchema.js';
import { extractVerifiedDomain, isRasterLogoUrl } from '../services/companyBrand.js';
import { buildDomainLogoUrl, extractEmployerDomainFromUrl } from '../services/ingestion/companyLogos.js';
import { isValidCompanyLogoUrl } from '../services/ingestion/validator.js';

const CHECKPOINT_PATH = resolve(process.cwd(), '../artifacts/research-company-profiles-checkpoint.json');

interface ResearchCheckpoint {
  lastId: string | null;
  scanned: number;
  researched: number;
  updated: number;
  skippedNoDomain: number;
  failed: number;
  discoveredBoards: Array<{ company: string; type: string; slug: string; boardUrl: string }>;
  processedIds: Record<string, { status: 'verified' | 'miss' | 'error'; domain?: string | null; checkedAt: string }>;
  updatedAt: string;
}

function getArg(prefix: string): string | undefined {
  return process.argv.find((a) => a.startsWith(prefix))?.slice(prefix.length);
}

function loadCheckpoint(reset: boolean): ResearchCheckpoint {
  if (!reset && existsSync(CHECKPOINT_PATH)) {
    try {
      return JSON.parse(readFileSync(CHECKPOINT_PATH, 'utf8')) as ResearchCheckpoint;
    } catch {
      // fall through to fresh checkpoint
    }
  }
  return {
    lastId: null,
    scanned: 0,
    researched: 0,
    updated: 0,
    skippedNoDomain: 0,
    failed: 0,
    discoveredBoards: [],
    processedIds: {},
    updatedAt: new Date().toISOString(),
  };
}

function saveCheckpoint(cp: ResearchCheckpoint): void {
  cp.updatedAt = new Date().toISOString();
  mkdirSync(dirname(CHECKPOINT_PATH), { recursive: true });
  writeFileSync(CHECKPOINT_PATH, JSON.stringify(cp, null, 2));
}

function isWithinCooldown(entry: { status: string; checkedAt: string } | undefined, days = 7): boolean {
  if (!entry) return false;
  const ts = Date.parse(entry.checkedAt);
  if (Number.isNaN(ts)) return false;
  return Date.now() - ts < days * 86_400_000;
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const reset = process.argv.includes('--reset-checkpoint');
  const batchSize = Math.min(200, Math.max(10, Number.parseInt(getArg('--batch-size=') || '50', 10) || 50));
  const rawMaxBatches = getArg('--max-batches=');
  const parsedMaxBatches = rawMaxBatches !== undefined ? Number.parseInt(rawMaxBatches, 10) : 4;
  const maxBatches = Number.isFinite(parsedMaxBatches) && parsedMaxBatches >= 0 ? parsedMaxBatches : 4; // 0 = unlimited
  const concurrency = Math.min(5, Math.max(1, Number.parseInt(getArg('--concurrency=') || '3', 10) || 3));
  const t0 = Date.now();

  const admin = getSupabaseAdminClient();
  if (!admin) throw new Error('SUPABASE_SERVICE_ROLE_KEY required.');

  const cp = loadCheckpoint(reset);
  let batchesDone = 0;
  let runScanned = 0;
  let runResearched = 0;
  let runUpdated = 0;
  let runSkipped = 0;
  let runFailed = 0;
  const samples: Array<{ name: string; domain: string | null; updatedFields: string[]; evidence: string | null; boards: number }> = [];

  while (maxBatches === 0 || batchesDone < maxBatches) {
    let query = admin
      .from('companies')
      .select('id, name, slug, website, careers_url, logo_url, description, headquarters, industry, founded_year, employee_size, company_type, linkedin_url, verified')
      .or('logo_url.is.null,website.is.null,careers_url.is.null,linkedin_url.is.null')
      .order('id', { ascending: true })
      .limit(batchSize);
    if (cp.lastId) query = query.gt('id', cp.lastId);

    const { data: rows, error } = await query;
    if (error) {
      console.error(`Failed loading companies after ${cp.lastId ?? 'start'}:`, error.message);
      process.exitCode = 1;
      break;
    }
    if (!rows || rows.length === 0) {
      cp.lastId = null;
      break;
    }

    batchesDone++;
    cp.lastId = String(rows[rows.length - 1].id);
    runScanned += rows.length;
    cp.scanned += rows.length;

    // Look up published job apply_urls in one batch for employers missing website/careers_url
    const needDomainIds = rows
      .filter((r) => !extractVerifiedDomain(r.website) && !extractEmployerDomainFromUrl(r.careers_url))
      .map((r) => String(r.id));
    const domainFromJobs = new Map<string, string>();
    if (needDomainIds.length > 0) {
      const { data: jobRows } = await admin
        .from('jobs')
        .select('company_id, apply_url')
        .in('company_id', needDomainIds)
        .eq('status', 'published')
        .limit(needDomainIds.length * 3);
      for (const j of jobRows ?? []) {
        const cid = j.company_id ? String(j.company_id) : '';
        if (!cid || domainFromJobs.has(cid)) continue;
        const d = extractEmployerDomainFromUrl(j.apply_url);
        if (d) domainFromJobs.set(cid, d);
      }
    }

    const work = rows.filter((r) => {
      const id = String(r.id);
      if (isWithinCooldown(cp.processedIds[id])) {
        runSkipped++;
        cp.skippedNoDomain++;
        return false;
      }
      return true;
    });

    for (let i = 0; i < work.length; i += concurrency) {
      const chunk = work.slice(i, i + concurrency);
      await Promise.all(
        chunk.map(async (r) => {
          const id = String(r.id);
          const inferredDomain =
            extractEmployerDomainFromUrl(r.website) ??
            extractEmployerDomainFromUrl(r.careers_url) ??
            domainFromJobs.get(id) ??
            null;

          const record: FirestoreCompanyRecord = {
            id,
            slug: String(r.slug ?? ''),
            name: String(r.name ?? ''),
            name_lower: String(r.name ?? '').toLowerCase(),
            location: null,
            website: r.website ? String(r.website) : inferredDomain ? `https://${inferredDomain}` : null,
            domain: inferredDomain,
            careers_url: r.careers_url ? String(r.careers_url) : null,
            logo_url: r.logo_url ? String(r.logo_url) : null,
            logo_source: null,
            description: r.description ? String(r.description) : null,
            headquarters: r.headquarters ? String(r.headquarters) : null,
            industry: r.industry ? String(r.industry) : null,
            founded_year: typeof r.founded_year === 'number' ? r.founded_year : null,
            employee_size: r.employee_size ? String(r.employee_size) : null,
            company_type: r.company_type ? String(r.company_type) : null,
            linkedin_url: r.linkedin_url ? String(r.linkedin_url) : null,
            verified: Boolean(r.verified),
            ats_type: null,
            ats_identifier: null,
            content_hash: '',
            updated_at: new Date().toISOString(),
          };

          try {
            runResearched++;
            cp.researched++;
            const result = await discoverCompanyIntelligence(record);
            const patch: Record<string, unknown> = {};

            for (const [k, v] of Object.entries(result.patch)) {
              if (v === null || v === undefined || v === '') continue;
              if (!r[k as keyof typeof r]) patch[k] = v;
            }

            // Fallback raster logo ONLY when employer domain is verified (never guessed from company name)
            const finalDomain = extractVerifiedDomain(String(patch.website ?? r.website ?? '')) ?? inferredDomain;
            if (finalDomain) {
              patch.domain = finalDomain;
              patch.metadata_updated_at = new Date().toISOString();
            }
            if (result.evidence) {
              patch.metadata_source = result.evidence;
            }
            if (!r.logo_url && !patch.logo_url && finalDomain) {
              const fallbackLogo = buildDomainLogoUrl(finalDomain);
              if (isRasterLogoUrl(fallbackLogo) && isValidCompanyLogoUrl(fallbackLogo)) {
                patch.logo_url = fallbackLogo;
                patch.logo_source = 'verified_domain_favicon';
              }
            }

            for (const b of result.boardCandidates) {
              if (!cp.discoveredBoards.some((x) => x.type === b.type && x.slug === b.slug)) {
                cp.discoveredBoards.push({ company: record.name, type: b.type, slug: b.slug, boardUrl: b.boardUrl });
              }
            }

            const updatedFields = Object.keys(patch);
            if (updatedFields.length > 0) {
              if (!dryRun) {
                const { error: upErr } = await admin.from('companies').update(patch).eq('id', id);
                if (upErr) {
                  runFailed++;
                  cp.failed++;
                  cp.processedIds[id] = { status: 'error', domain: finalDomain, checkedAt: new Date().toISOString() };
                  return;
                }
              }
              runUpdated++;
              cp.updated++;
              cp.processedIds[id] = { status: 'verified', domain: finalDomain, checkedAt: new Date().toISOString() };
              if (samples.length < 15) {
                samples.push({
                  name: record.name,
                  domain: finalDomain,
                  updatedFields,
                  evidence: result.evidence,
                  boards: result.boardCandidates.length,
                });
              }
            } else {
              runSkipped++;
              cp.skippedNoDomain++;
              cp.processedIds[id] = { status: 'miss', domain: finalDomain, checkedAt: new Date().toISOString() };
            }
          } catch {
            runFailed++;
            cp.failed++;
            cp.processedIds[id] = { status: 'error', domain: inferredDomain, checkedAt: new Date().toISOString() };
          }
        }),
      );
    }

    if (!dryRun) saveCheckpoint(cp);
    if (rows.length < batchSize) {
      cp.lastId = null;
      if (!dryRun) saveCheckpoint(cp);
      break;
    }
  }

  console.log(
    JSON.stringify(
      {
        dryRun,
        elapsedSec: Number(((Date.now() - t0) / 1000).toFixed(1)),
        batchesDone,
        nextCursor: cp.lastId,
        run: { scanned: runScanned, researched: runResearched, updated: runUpdated, skipped: runSkipped, failed: runFailed },
        cumulative: {
          scanned: cp.scanned,
          researched: cp.researched,
          updated: cp.updated,
          skippedNoDomain: cp.skippedNoDomain,
          failed: cp.failed,
          discoveredBoards: cp.discoveredBoards.length,
        },
        discoveredBoardsSample: cp.discoveredBoards.slice(0, 15),
        samples,
      },
      null,
      2,
    ),
  );
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
