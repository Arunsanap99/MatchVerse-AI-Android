import {
  batchGetFirestoreDocs,
  commitFirestoreWrites,
  firestoreQuota,
  FirestoreApiError,
  FirestoreQuotaError,
  isFirestoreConfigured,
  runFirestoreQuery,
  type FirestoreWriteOp,
} from '../../lib/firestore.js';
import { appendExternalSpillQueue, upsertCompaniesIncremental, type CatalogWriteAdapter } from './catalogProvider.js';
import {
  computeContentHash,
  deterministicUuidLikeId,
  normalizeSupabaseCompanyToFirestore,
  type FirestoreCompanyRecord,
} from './catalogSchema.js';

export interface DiscoveredBoardRecord {
  type: string;
  slug: string;
  name: string;
  evidence: string;
  boardUrl?: string | null;
  activeVacancies?: number;
  sampleJobTitle?: string | null;
  sampleApplyUrl?: string | null;
  companyWebsiteUrl?: string | null;
  companyCareersUrl?: string | null;
  companyLogoUrl?: string | null;
  companyDescription?: string | null;
  companyHeadquarters?: string | null;
  companyIndustry?: string | null;
  companyLinkedinUrl?: string | null;
  ownershipEvidence?: 'embedded_on_official_site' | 'board_name_match' | 'api_company_match' | null;
  discoveredFrom?: string | null;
  verifiedAt?: string | null;
}

export interface DiscoveryFirestoreSyncResult {
  boardsInserted: number;
  boardsUpdated: number;
  boardsSkippedUnchanged: number;
  companiesInserted: number;
  companiesUpdated: number;
  companiesSkippedUnchanged: number;
  quotaBlocked: boolean;
  queuedPending: number;
  errors: string[];
}

export const AGGREGATOR_BOARD_SLUGS = new Set([
  'jobgether',
  'remoteok',
  'remotive',
  'arbeitnow',
  'himalayas',
  'jobicy',
  'weworkremotely',
  'workingnomads',
  'devsunite',
  'hiredoor',
  'internshala',
  'unstop',
  'naukri',
  'indeed',
  'glassdoor',
  'wellfound',
  'cutshort',
]);

export interface EmbeddedAtsMatch {
  type:
    | 'greenhouse'
    | 'lever'
    | 'ashby'
    | 'workable'
    | 'smartrecruiters'
    | 'recruitee'
    | 'rippling'
    | 'breezy'
    | 'pinpoint'
    | 'workday'
    | 'successfactors'
    | 'oraclecloud'
    | 'eightfold'
    | 'phenom'
    | 'icims'
    | 'darwinbox'
    | 'zohorecruit';
  slug: string;
  boardUrl: string;
}

const EMBEDDED_ATS_PATTERNS: Array<{ type: EmbeddedAtsMatch['type']; re: RegExp; toUrl: (slug: string) => string }> = [
  { type: 'greenhouse', re: /https?:\/\/(?:job-boards|boards)(?:\.eu)?\.greenhouse\.io\/([a-z0-9_-]{2,64})/gi, toUrl: (s) => `https://job-boards.greenhouse.io/${s}` },
  { type: 'lever', re: /https?:\/\/jobs\.lever\.co\/([a-z0-9_-]{2,64})/gi, toUrl: (s) => `https://jobs.lever.co/${s}` },
  { type: 'ashby', re: /https?:\/\/jobs\.ashbyhq\.com\/([a-z0-9_-]{2,64})/gi, toUrl: (s) => `https://jobs.ashbyhq.com/${s}` },
  { type: 'workable', re: /https?:\/\/apply\.workable\.com\/([a-z0-9_-]{2,64})/gi, toUrl: (s) => `https://apply.workable.com/${s}` },
  { type: 'smartrecruiters', re: /https?:\/\/jobs\.smartrecruiters\.com\/([a-z0-9_-]{2,64})/gi, toUrl: (s) => `https://jobs.smartrecruiters.com/${s}` },
  { type: 'recruitee', re: /https?:\/\/([a-z0-9-]{2,64})\.recruitee\.com/gi, toUrl: (s) => `https://${s}.recruitee.com` },
  { type: 'rippling', re: /https?:\/\/ats\.rippling\.com\/([a-z0-9_-]{2,64})\/jobs/gi, toUrl: (s) => `https://ats.rippling.com/${s}/jobs` },
  { type: 'breezy', re: /https?:\/\/([a-z0-9-]{2,64})\.breezy\.hr/gi, toUrl: (s) => `https://${s}.breezy.hr` },
  { type: 'pinpoint', re: /https?:\/\/([a-z0-9-]{2,64})\.pinpointhq\.com/gi, toUrl: (s) => `https://${s}.pinpointhq.com` },
  { type: 'workday', re: /https?:\/\/([a-z0-9-]{2,64}\.wd\d+\.myworkdayjobs\.com)/gi, toUrl: (s) => `https://${s}` },
  { type: 'successfactors', re: /https?:\/\/([a-z0-9.-]{3,64}\.successfactors\.(?:com|eu))/gi, toUrl: (s) => `https://${s}` },
  { type: 'oraclecloud', re: /https?:\/\/([a-z0-9-]{2,64}\.fa\.[a-z0-9-]+\.oraclecloud\.com)/gi, toUrl: (s) => `https://${s}/hcmUI/CandidateExperience` },
  { type: 'eightfold', re: /https?:\/\/([a-z0-9-]{2,64})\.eightfold\.ai/gi, toUrl: (s) => `https://${s}.eightfold.ai` },
  { type: 'phenom', re: /https?:\/\/([a-z0-9-]{2,64})\.phenompeople\.com/gi, toUrl: (s) => `https://${s}.phenompeople.com` },
  { type: 'icims', re: /https?:\/\/([a-z0-9-]{2,64})\.icims\.com/gi, toUrl: (s) => `https://${s}.icims.com` },
  { type: 'darwinbox', re: /https?:\/\/([a-z0-9-]{2,64})\.darwinbox\.(?:in|com)/gi, toUrl: (s) => `https://${s}.darwinbox.in` },
  { type: 'zohorecruit', re: /https?:\/\/([a-z0-9-]{2,64})\.zohorecruit\.(?:in|com)/gi, toUrl: (s) => `https://${s}.zohorecruit.in` },
];

const IGNORED_ATS_SLUGS = new Set(['embed', 'api', 'v1', 'v0', 'j', 'jobs', 'careers', 'www', 'app', 'help', 'docs', 'blog']);

/**
 * Extracts verified embedded ATS board links from official company websites or careers HTML,
 * moving discovery beyond guessed company slugs.
 */
export function extractEmbeddedAtsLinks(html: string): EmbeddedAtsMatch[] {
  if (!html) return [];
  const seen = new Set<string>();
  const matches: EmbeddedAtsMatch[] = [];
  for (const { type, re, toUrl } of EMBEDDED_ATS_PATTERNS) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(html)) !== null) {
      const slug = (m[1] || '').trim().toLowerCase();
      if (!slug || slug.length < 2 || IGNORED_ATS_SLUGS.has(slug) || isAggregatorBoardSlug(slug)) continue;
      const key = `${type}:${slug}`;
      if (seen.has(key)) continue;
      seen.add(key);
      matches.push({ type, slug, boardUrl: toUrl(slug) });
    }
  }
  return matches;
}

export function isAggregatorBoardSlug(slug: string, name?: string): boolean {
  const s = (slug || '').trim().toLowerCase();
  const n = (name || '').trim().toLowerCase();
  return AGGREGATOR_BOARD_SLUGS.has(s) || AGGREGATOR_BOARD_SLUGS.has(n.replace(/[^a-z0-9]/g, ''));
}

function boardDocId(type: string, slug: string): string {
  return `${type.toLowerCase().replace(/[^a-z0-9_]/g, '_')}_${slug.toLowerCase().replace(/[^a-z0-9_-]/g, '_')}`;
}

function slugifyCompany(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80) || 'unknown-company'
  );
}

/**
 * Persists verified newly discovered ATS boards and company intelligence
 * directly to Firebase Firestore (independent of Supabase availability).
 * Uses content-hash deduplication (0 writes for unchanged docs) and spills
 * durably outside Firestore if daily free-tier quota is exhausted.
 */
export async function syncDiscoveredBoardsToFirestore(
  boards: DiscoveredBoardRecord[],
  adapter?: CatalogWriteAdapter,
  options?: { boardsOnly?: boolean },
): Promise<DiscoveryFirestoreSyncResult> {
  const result: DiscoveryFirestoreSyncResult = {
    boardsInserted: 0,
    boardsUpdated: 0,
    boardsSkippedUnchanged: 0,
    companiesInserted: 0,
    companiesUpdated: 0,
    companiesSkippedUnchanged: 0,
    quotaBlocked: false,
    queuedPending: 0,
    errors: [],
  };
  if (!boards.length) return result;
  if (!adapter && !isFirestoreConfigured()) {
    result.errors.push('Firestore not configured');
    return result;
  }

  const nowIso = new Date().toISOString();
  const uniqueBoards = new Map<string, DiscoveredBoardRecord & { id: string }>();
  const companiesBySlug = new Map<string, FirestoreCompanyRecord>();

  for (const b of boards) {
    const type = (b.type || '').trim().toLowerCase();
    const slug = (b.slug || '').trim().toLowerCase();
    const name = (b.name || '').trim();
    if (!type || !slug || !name) continue;
    if (isAggregatorBoardSlug(slug, name)) continue;
    const id = boardDocId(type, slug);
    uniqueBoards.set(id, { ...b, type, slug, name, id });

    const cSlug = slugifyCompany(name);
    if (!companiesBySlug.has(cSlug)) {
      companiesBySlug.set(
        cSlug,
        normalizeSupabaseCompanyToFirestore({
          id: deterministicUuidLikeId(`company:${cSlug}`),
          slug: cSlug,
          name,
          website: b.companyWebsiteUrl ?? null,
          careers_url: b.companyCareersUrl ?? b.boardUrl ?? null,
          logo_url: b.companyLogoUrl ?? null,
          logo_source: b.companyLogoUrl ? 'universal_discovery' : null,
          description: b.companyDescription ?? null,
          headquarters: b.companyHeadquarters ?? null,
          industry: b.companyIndustry ?? null,
          linkedin_url: b.companyLinkedinUrl ?? null,
          ats_type: type,
          ats_identifier: slug,
          verified: true,
          updated_at: b.verifiedAt ?? nowIso,
        }),
      );
    }
  }

  const boardList = Array.from(uniqueBoards.values());
  // Reconcile migrated company UUIDs by slug so we never duplicate an already-migrated company
  const existingCompanyIdBySlug = new Map<string, string>();
  if (!adapter && !options?.boardsOnly) {
    const slugs = Array.from(companiesBySlug.keys());
    for (let i = 0; i < slugs.length; i += 30) {
      const batchSlugs = slugs.slice(i, i + 30);
      try {
        const docs = await runFirestoreQuery<{ slug?: string }>(
          {
            from: [{ collectionId: 'companies' }],
            select: { fields: [{ fieldPath: 'slug' }] },
            where: {
              fieldFilter: {
                field: { fieldPath: 'slug' },
                op: 'IN',
                value: { arrayValue: { values: batchSlugs.map((s) => ({ stringValue: s })) } },
              },
            },
            limit: batchSlugs.length,
          },
          batchSlugs.length,
        );
        for (const d of docs) {
          if (typeof d.data.slug === 'string') existingCompanyIdBySlug.set(d.data.slug, d.id);
        }
      } catch {
        // Non-fatal: falls back to deterministic UUID-shaped ID
      }
    }
    for (const [cSlug, rec] of companiesBySlug) {
      const migratedId = existingCompanyIdBySlug.get(cSlug);
      if (migratedId && migratedId !== rec.id) {
        rec.id = migratedId;
      }
    }
  }

  const companyList = Array.from(companiesBySlug.values());

  // 1. Upsert companies incrementally (optional: skip when registering static ATS boards to conserve free-tier writes)
  if (!options?.boardsOnly) {
    const compRes = await upsertCompaniesIncremental(companyList, adapter);
    result.companiesInserted = compRes.inserted;
    result.companiesUpdated = compRes.updated;
    result.companiesSkippedUnchanged = compRes.skippedUnchanged;
    if (compRes.quotaBlocked) {
      result.quotaBlocked = true;
      result.queuedPending += compRes.queuedPending;
      result.errors.push(...compRes.errors);
      return result;
    }
  }

  // 2. Upsert ats_boards incrementally by content_hash
  try {
    const ids = boardList.map((b) => b.id);
    const existingHashes = adapter
      ? await adapter.batchGetHashes('ats_boards', ids)
      : (() => {
          return batchGetFirestoreDocs<{ content_hash?: string }>('ats_boards', ids, ['content_hash']).then((docs) => {
            const m = new Map<string, string>();
            for (const [id, d] of docs) {
              if (typeof d.data.content_hash === 'string') m.set(id, d.data.content_hash);
            }
            return m;
          });
        })();
    const resolvedHashes = await existingHashes;

    const ops: FirestoreWriteOp[] = [];
    for (const b of boardList) {
      const payload: Record<string, unknown> = {
        id: b.id,
        type: b.type,
        slug: b.slug,
        name: b.name,
        evidence: b.evidence,
        board_url: b.boardUrl ?? null,
        active_vacancies: typeof b.activeVacancies === 'number' ? b.activeVacancies : null,
        sample_job_title: b.sampleJobTitle ?? null,
        sample_apply_url: b.sampleApplyUrl ?? null,
        company_website_url: b.companyWebsiteUrl ?? null,
        company_logo_url: b.companyLogoUrl ?? null,
        ownership_evidence: b.ownershipEvidence ?? null,
        discovered_from: b.discoveredFrom ?? 'universal_discovery',
        verified_at: b.verifiedAt ?? nowIso,
        enabled: true,
      };
      const hash = computeContentHash({
        id: b.id,
        type: b.type,
        slug: b.slug,
        name: b.name,
        evidence: b.evidence,
        board_url: b.boardUrl ?? null,
        active_vacancies: typeof b.activeVacancies === 'number' ? b.activeVacancies : null,
        sample_job_title: b.sampleJobTitle ?? null,
        sample_apply_url: b.sampleApplyUrl ?? null,
        company_website_url: b.companyWebsiteUrl ?? null,
        company_logo_url: b.companyLogoUrl ?? null,
        ownership_evidence: b.ownershipEvidence ?? null,
        discovered_from: b.discoveredFrom ?? 'universal_discovery',
        enabled: true,
      });
      const prev = resolvedHashes.get(b.id);
      if (prev && prev === hash) {
        result.boardsSkippedUnchanged++;
        continue;
      }
      ops.push({
        type: 'set',
        collection: 'ats_boards',
        id: b.id,
        data: { ...payload, content_hash: hash, updated_at: nowIso },
      });
      if (prev) result.boardsUpdated++;
      else result.boardsInserted++;
    }

    if (ops.length) {
      if (adapter) await adapter.commit(ops);
      else await commitFirestoreWrites(ops);
    }
  } catch (err) {
    if (err instanceof FirestoreQuotaError || (err instanceof FirestoreApiError && err.status === 429)) {
      result.quotaBlocked = true;
      result.boardsInserted = 0;
      result.boardsUpdated = 0;
      result.queuedPending += boardList.length;
      appendExternalSpillQueue(
        boardList.map((b) => ({
          id: `board_${b.id}`,
          kind: 'source',
          source_id: b.type,
          content_hash: computeContentHash(b as unknown as Record<string, unknown>),
          payload: b as unknown as Record<string, unknown>,
          status: 'pending',
          attempts: 0,
          next_try_at: new Date(Date.now() + 30 * 60_000).toISOString(),
          last_error: err.message.slice(0, 200),
          updated_at: nowIso,
        })),
      );
    }
    result.errors.push(err instanceof Error ? err.message : String(err));
  }

  // Record snapshot only as side effect metadata
  void firestoreQuota.snapshot();
  return result;
}
