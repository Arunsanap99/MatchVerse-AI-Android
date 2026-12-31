import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getSupabaseAdminClient } from '../../lib/supabase.js';
import { isJobWithinFreshnessWindow } from './jobFreshness.js';
import { isIndiaEligibleLocation } from './catalogProvider.js';
import { isTechJob } from '../ingestion/discoveryPriority.js';

export const PERSISTENT_SNAPSHOT_MAX_AGE_MS = 6 * 60 * 60 * 1000; // 6h bounded staleness for cold-start recovery
export const PERSISTENT_RECENT_JOBS_MAX = 5_000; // High ceiling so fresh eligible jobs are never clipped at 250
const SUPABASE_CACHE_TABLE = 'mv_catalog_cache';
const SUPABASE_CACHE_KEY = 'hybrid_catalog_cache:v1';
const SUPABASE_FLUSH_DEBOUNCE_MS = 2_000;

interface PersistentSnapshotEntry {
  key: string;
  savedAt: number;
  payload: Record<string, unknown>;
}

interface PersistentCacheDiskShape {
  version: 1;
  updatedAt: string;
  recentJobs: Array<Record<string, unknown>>;
  snapshots: Record<string, PersistentSnapshotEntry>;
}

export interface PersistentFilterInput {
  q?: string;
  location?: string;
  company?: string;
  source?: string;
  companyId?: string;
  workMode?: string;
  experience?: string;
  category?: string;
  market?: string;
  remote?: boolean;
}

const cacheFilePath = () =>
  process.env.CATALOG_CACHE_PATH?.trim() || join(tmpdir(), 'mv-hybrid-catalog-cache.json');

let loaded = false;
let supabaseHydrated = false;
let supabaseTableAvailable = true;
let recentJobs: Array<Record<string, unknown>> = [];
let snapshots: Record<string, PersistentSnapshotEntry> = {};
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let supabaseFlushTimer: ReturnType<typeof setTimeout> | null = null;
let supabaseFlushInflight = false;

function hydrateOnce(): void {
  if (loaded) return;
  loaded = true;
  const p = cacheFilePath();
  if (!existsSync(p)) return;
  try {
    const raw = JSON.parse(readFileSync(p, 'utf8')) as Partial<PersistentCacheDiskShape>;
    if (raw && raw.version === 1) {
      if (Array.isArray(raw.recentJobs)) {
        recentJobs = raw.recentJobs.slice(0, PERSISTENT_RECENT_JOBS_MAX);
      }
      if (raw.snapshots && typeof raw.snapshots === 'object') {
        snapshots = raw.snapshots;
      }
    }
  } catch {
    // Corrupt local mirror is safely ignored and rebuilt from Supabase or live writes.
  }
}

function scheduleFlush(): void {
  if (!flushTimer) {
    flushTimer = setTimeout(() => {
      flushTimer = null;
      flushPersistentCatalogCacheSync();
    }, 500);
    if (typeof flushTimer.unref === 'function') flushTimer.unref();
  }
  if (!supabaseFlushTimer) {
    supabaseFlushTimer = setTimeout(() => {
      supabaseFlushTimer = null;
      void flushPersistentCatalogCacheToSupabase();
    }, SUPABASE_FLUSH_DEBOUNCE_MS);
    if (typeof supabaseFlushTimer.unref === 'function') supabaseFlushTimer.unref();
  }
}

export function flushPersistentCatalogCacheSync(): void {
  try {
    const p = cacheFilePath();
    const tmp = `${p}.tmp`;
    const body: PersistentCacheDiskShape = {
      version: 1,
      updatedAt: new Date().toISOString(),
      recentJobs: recentJobs.slice(0, PERSISTENT_RECENT_JOBS_MAX),
      snapshots,
    };
    writeFileSync(tmp, JSON.stringify(body), 'utf8');
    renameSync(tmp, p);
  } catch {
    // Non-fatal on ephemeral/read-only filesystems; Supabase durable layer is primary.
  }
}

function compactCardForStorage(item: Record<string, unknown>): Record<string, unknown> {
  // Keep every field needed for rendering, exact filtering, deduplication, and freshness
  // while omitting multi-KB HTML descriptions so thousands of jobs fit comfortably in one JSONB row.
  return {
    id: item.id,
    title: item.title,
    companyId: item.companyId ?? null,
    companyName: item.companyName,
    companyLogoUrl: item.companyLogoUrl ?? (item.company && typeof item.company === 'object' ? (item.company as { logo_url?: string | null }).logo_url ?? null : null),
    companyWebsiteUrl: item.companyWebsiteUrl ?? (item.company && typeof item.company === 'object' ? (item.company as { website?: string | null }).website ?? null : null),
    companyCareersUrl: item.companyCareersUrl ?? (item.company && typeof item.company === 'object' ? (item.company as { careers_url?: string | null }).careers_url ?? null : null),
    company: item.company && typeof item.company === 'object' ? item.company : null,
    location: item.location ?? null,
    country: item.country ?? null,
    remote: Boolean(item.remote),
    employmentType: item.employmentType ?? null,
    experienceLevel: item.experienceLevel ?? null,
    salaryText: item.salaryText ?? item.salary ?? null,
    applyUrl: item.applyUrl ?? null,
    applyUrlKind: item.applyUrlKind ?? 'direct',
    jobDetailsUrl: item.jobDetailsUrl ?? null,
    source: item.source ?? item.sourceId ?? null,
    sourceId: item.sourceId ?? item.source ?? null,
    skills: Array.isArray(item.skills) ? item.skills.slice(0, 12) : [],
    postedAt: item.postedAt ?? null,
    firstDiscoveredAt: item.firstDiscoveredAt ?? null,
    addedLabel: item.addedLabel ?? null,
    expiresAt: item.expiresAt ?? item.deadline ?? null,
  };
}

/**
 * Durable cross-restart hydration from dedicated service-role table `public.mv_catalog_cache`
 * (migration 0039). Zero extra Firestore reads; gracefully falls back to memory/local mirror
 * if migration 0039 has not yet been applied.
 */
export async function hydratePersistentCatalogCacheFromSupabase(force = false): Promise<{
  hydrated: boolean;
  recentJobsCount: number;
  snapshotsCount: number;
}> {
  hydrateOnce();
  if (supabaseHydrated && !force) {
    return { hydrated: true, recentJobsCount: recentJobs.length, snapshotsCount: Object.keys(snapshots).length };
  }
  const admin = getSupabaseAdminClient();
  if (!admin) {
    return { hydrated: false, recentJobsCount: recentJobs.length, snapshotsCount: Object.keys(snapshots).length };
  }
  try {
    const { data, error } = await admin
      .from(SUPABASE_CACHE_TABLE)
      .select('payload')
      .eq('cache_key', SUPABASE_CACHE_KEY)
      .maybeSingle();
    if (error) {
      if (error.code === '42P01' || error.code === 'PGRST205') {
        supabaseTableAvailable = false;
      }
      supabaseHydrated = true;
      return { hydrated: false, recentJobsCount: recentJobs.length, snapshotsCount: Object.keys(snapshots).length };
    }
    supabaseTableAvailable = true;
    if (!data) {
      supabaseHydrated = true;
      return { hydrated: false, recentJobsCount: recentJobs.length, snapshotsCount: Object.keys(snapshots).length };
    }
    const payload = (data.payload ?? {}) as Partial<PersistentCacheDiskShape>;
    const nowMs = Date.now();
    if (Array.isArray(payload.recentJobs)) {
      const merged = new Map<string, Record<string, unknown>>();
      for (const j of [...payload.recentJobs, ...recentJobs]) {
        const id = typeof j?.id === 'string' ? j.id.trim() : '';
        if (!id || isCardExpired(j, nowMs)) continue;
        const existing = merged.get(id);
        merged.set(id, existing ? mergeCachedJobRecords(existing, j) : j);
      }
      recentJobs = Array.from(merged.values())
        .sort((a, b) => (Date.parse(String(b.firstDiscoveredAt ?? b.postedAt ?? '')) || 0) - (Date.parse(String(a.firstDiscoveredAt ?? a.postedAt ?? '')) || 0))
        .slice(0, PERSISTENT_RECENT_JOBS_MAX);
    }
    if (payload.snapshots && typeof payload.snapshots === 'object') {
      for (const [k, v] of Object.entries(payload.snapshots)) {
        if (!v || typeof v !== 'object' || nowMs - Number(v.savedAt ?? 0) > PERSISTENT_SNAPSHOT_MAX_AGE_MS) continue;
        if (!snapshots[k] || snapshots[k].savedAt < v.savedAt) {
          snapshots[k] = v;
        }
      }
    }
    supabaseHydrated = true;
    return { hydrated: true, recentJobsCount: recentJobs.length, snapshotsCount: Object.keys(snapshots).length };
  } catch {
    return { hydrated: false, recentJobsCount: recentJobs.length, snapshotsCount: Object.keys(snapshots).length };
  }
}

import { getApplicationUrlPriority } from './feedRanking.js';

/**
 * Merges two cached representations of the same job ID without losing verified logos,
 * higher-priority application URLs, richer descriptions/skills, or immutable discovery timestamps.
 */
export function mergeCachedJobRecords(
  a: Record<string, unknown>,
  b: Record<string, unknown>,
): Record<string, unknown> {
  const prioA = getApplicationUrlPriority(a);
  const prioB = getApplicationUrlPriority(b);
  const bestUrlSource = prioB < prioA ? b : a;

  const logoA = (typeof a.companyLogoUrl === 'string' && a.companyLogoUrl.trim()) ||
    ((a.company as Record<string, unknown> | undefined)?.logo_url as string | undefined) || '';
  const logoB = (typeof b.companyLogoUrl === 'string' && b.companyLogoUrl.trim()) ||
    ((b.company as Record<string, unknown> | undefined)?.logo_url as string | undefined) || '';
  const bestLogo = logoB || logoA || null;

  const descA = typeof a.descriptionText === 'string' ? a.descriptionText : '';
  const descB = typeof b.descriptionText === 'string' ? b.descriptionText : '';
  const bestDesc = descB.length > descA.length ? descB : descA || null;

  const skillsA = Array.isArray(a.skills) ? a.skills : [];
  const skillsB = Array.isArray(b.skills) ? b.skills : [];
  const bestSkills = skillsB.length > skillsA.length ? skillsB : skillsA;

  const da = Date.parse(String(a.firstDiscoveredAt ?? ''));
  const db = Date.parse(String(b.firstDiscoveredAt ?? ''));
  const earliestDiscovered =
    !Number.isNaN(da) && !Number.isNaN(db)
      ? da <= db
        ? a.firstDiscoveredAt
        : b.firstDiscoveredAt
      : a.firstDiscoveredAt ?? b.firstDiscoveredAt ?? null;

  const website = (b.companyWebsiteUrl || a.companyWebsiteUrl || null) as string | null;
  const careers = (b.companyCareersUrl || a.companyCareersUrl || null) as string | null;

  const ea = Date.parse(String(a.expiresAt ?? ''));
  const eb = Date.parse(String(b.expiresAt ?? ''));
  const earliestExpiry =
    !Number.isNaN(ea) && !Number.isNaN(eb)
      ? ea <= eb
        ? a.expiresAt
        : b.expiresAt
      : a.expiresAt ?? b.expiresAt ?? null;

  return {
    ...a,
    ...b,
    expiresAt: earliestExpiry,
    applyUrl: bestUrlSource.applyUrl ?? b.applyUrl ?? a.applyUrl,
    applyUrlKind: bestUrlSource.applyUrlKind ?? b.applyUrlKind ?? a.applyUrlKind ?? 'direct',
    applyLabel: bestUrlSource.applyLabel ?? b.applyLabel ?? a.applyLabel ?? null,
    jobDetailsUrl: bestUrlSource.jobDetailsUrl ?? b.jobDetailsUrl ?? a.jobDetailsUrl ?? null,
    companyLogoUrl: bestLogo,
    companyWebsiteUrl: website,
    companyCareersUrl: careers,
    company: bestLogo || website || careers
      ? {
          ...((a.company as Record<string, unknown> | undefined) ?? {}),
          ...((b.company as Record<string, unknown> | undefined) ?? {}),
          ...(bestLogo ? { logo_url: bestLogo } : {}),
          ...(website ? { website } : {}),
          ...(careers ? { careers_url: careers } : {}),
        }
      : b.company ?? a.company ?? null,
    descriptionText: bestDesc,
    skills: bestSkills,
    firstDiscoveredAt: earliestDiscovered,
  };
}

/**
 * Persists the compact durable hybrid catalog cache (recent Firebase jobs + last-known-good
 * list snapshots) to Supabase using atomic read-merge + optimistic concurrency control
 * (`updated_at` CAS retry loop) so stale Render instances NEVER overwrite newer jobs,
 * verified application URLs, or company logos.
 */
export async function flushPersistentCatalogCacheToSupabase(): Promise<boolean> {
  if (supabaseFlushInflight || !supabaseTableAvailable) return false;
  const admin = getSupabaseAdminClient();
  if (!admin) return false;
  if (!supabaseHydrated) {
    await hydratePersistentCatalogCacheFromSupabase();
  }
  supabaseFlushInflight = true;
  try {
    const MAX_RETRIES = 3;
    for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
      const nowMs = Date.now();
      const { data: remoteRow, error: readErr } = await admin
        .from(SUPABASE_CACHE_TABLE)
        .select('payload, updated_at')
        .eq('cache_key', SUPABASE_CACHE_KEY)
        .maybeSingle();

      if (readErr) {
        if (readErr.code === '42P01' || readErr.code === 'PGRST205') {
          supabaseTableAvailable = false;
        }
        return false;
      }

      const remotePayload = (remoteRow?.payload ?? {}) as Partial<PersistentCacheDiskShape>;
      const remoteUpdatedAt = typeof remoteRow?.updated_at === 'string' ? remoteRow.updated_at : null;

      // Merge remote + local recentJobs preserving best URLs, logos, descriptions, skills & immutable timestamps
      const mergedMap = new Map<string, Record<string, unknown>>();
      for (const j of [...(Array.isArray(remotePayload.recentJobs) ? remotePayload.recentJobs : []), ...recentJobs]) {
        const id = typeof j?.id === 'string' ? j.id.trim() : '';
        if (!id || isCardExpired(j, nowMs)) continue;
        const existing = mergedMap.get(id);
        mergedMap.set(id, existing ? mergeCachedJobRecords(existing, j) : j);
      }

      const mergedRecent = Array.from(mergedMap.values())
        .sort((a, b) => (Date.parse(String(b.firstDiscoveredAt ?? b.postedAt ?? '')) || 0) - (Date.parse(String(a.firstDiscoveredAt ?? a.postedAt ?? '')) || 0))
        .slice(0, PERSISTENT_RECENT_JOBS_MAX)
        .map(compactCardForStorage);

      // Merge snapshots keeping whichever entry is newer (never wipe fresh remote snapshots)
      const mergedSnapshots: Record<string, PersistentSnapshotEntry> = {};
      const allSnapSources = [
        remotePayload.snapshots && typeof remotePayload.snapshots === 'object' ? remotePayload.snapshots : {},
        snapshots,
      ];
      for (const src of allSnapSources) {
        for (const [k, v] of Object.entries(src)) {
          if (!v || typeof v !== 'object' || nowMs - Number(v.savedAt ?? 0) > PERSISTENT_SNAPSHOT_MAX_AGE_MS) continue;
          if (!mergedSnapshots[k] || mergedSnapshots[k].savedAt < v.savedAt) {
            mergedSnapshots[k] = {
              key: k,
              savedAt: v.savedAt,
              payload: {
                ...v.payload,
                items: Array.isArray(v.payload.items)
                  ? (v.payload.items as Array<Record<string, unknown>>).map(compactCardForStorage)
                  : [],
              },
            };
          }
        }
      }

      const nextUpdatedAt = new Date(Math.max(nowMs, remoteUpdatedAt ? Date.parse(remoteUpdatedAt) + 1 : 0)).toISOString();
      const body: PersistentCacheDiskShape = {
        version: 1,
        updatedAt: nextUpdatedAt,
        recentJobs: mergedRecent,
        snapshots: mergedSnapshots,
      };

      if (!remoteRow) {
        const { error: insErr } = await admin
          .from(SUPABASE_CACHE_TABLE)
          .insert({ cache_key: SUPABASE_CACHE_KEY, payload: body, updated_at: nextUpdatedAt });
        if (!insErr) {
          recentJobs = mergedRecent;
          snapshots = mergedSnapshots;
          return true;
        }
        continue; // raced with another insert -> retry merge
      }

      // Optimistic Concurrency Control (CAS on exact `updated_at`)
      const { data: updatedRows, error: upErr } = await admin
        .from(SUPABASE_CACHE_TABLE)
        .update({ payload: body, updated_at: nextUpdatedAt })
        .eq('cache_key', SUPABASE_CACHE_KEY)
        .eq('updated_at', remoteUpdatedAt!)
        .select('cache_key');

      if (upErr) {
        if (upErr.code === '42P01' || upErr.code === 'PGRST205') {
          supabaseTableAvailable = false;
        }
        return false;
      }

      if (Array.isArray(updatedRows) && updatedRows.length > 0) {
        // Keep in-memory state synchronized with the merged authoritative cache
        recentJobs = mergedRecent;
        snapshots = mergedSnapshots;
        return true;
      }
      // 0 rows matched -> concurrent writer updated first; loop and re-merge cleanly
    }
    return false;
  } catch {
    return false;
  } finally {
    supabaseFlushInflight = false;
  }
}

function isCardExpired(item: Record<string, unknown>, nowMs: number): boolean {
  const exp = typeof item.deadline === 'string' ? item.deadline : typeof item.expiresAt === 'string' ? item.expiresAt : null;
  if (exp) {
    const t = Date.parse(exp);
    if (Number.isFinite(t) && t <= nowMs) return true;
  }
  const postedAt = typeof item.postedAt === 'string' ? item.postedAt : null;
  const firstDisc = typeof item.firstDiscoveredAt === 'string' ? item.firstDiscoveredAt : null;
  return !isJobWithinFreshnessWindow(postedAt, firstDisc, nowMs);
}

/**
 * Records newly persisted published Firebase jobs into the durable shared cache
 * so they remain visible even when Firestore reads hit >= 80%, quota is exhausted,
 * or Render restarts. Zero extra Firestore reads required.
 */
export function recordRecentlySavedFirebaseJobs(cards: Array<Record<string, unknown>>): void {
  hydrateOnce();
  if (!cards.length) return;
  const nowMs = Date.now();
  const byId = new Map<string, Record<string, unknown>>();
  for (const c of cards) {
    const id = typeof c.id === 'string' ? c.id.trim() : '';
    if (!id || isCardExpired(c, nowMs)) continue;
    byId.set(id, compactCardForStorage(c));
  }
  for (const existing of recentJobs) {
    const id = typeof existing.id === 'string' ? existing.id.trim() : '';
    if (!id || byId.has(id) || isCardExpired(existing, nowMs)) continue;
    byId.set(id, existing);
  }
  recentJobs = Array.from(byId.values())
    .sort((a, b) => {
      const da = Date.parse(String(a.firstDiscoveredAt ?? a.postedAt ?? '')) || 0;
      const db = Date.parse(String(b.firstDiscoveredAt ?? b.postedAt ?? '')) || 0;
      return db - da;
    })
    .slice(0, PERSISTENT_RECENT_JOBS_MAX);
  scheduleFlush();
}

export function getPersistentRecentFirebaseJobs(
  filter: PersistentFilterInput = {},
  nowMs = Date.now(),
): Array<Record<string, unknown>> {
  hydrateOnce();
  const q = (filter.q ?? '').trim().toLowerCase();
  const location = (filter.location ?? '').trim().toLowerCase();
  const company = (filter.company ?? '').trim().toLowerCase();
  const source = (filter.source ?? '').trim().toLowerCase();
  const companyId = (filter.companyId ?? '').trim();
  const category = (filter.category ?? '').trim().toLowerCase();
  const experience = (filter.experience ?? '').trim().toLowerCase();
  const market = (filter.market ?? '').trim().toLowerCase();

  return recentJobs.filter((item) => {
    if (isCardExpired(item, nowMs)) return false;
    if (source && String(item.source ?? item.sourceId ?? '').toLowerCase() !== source) return false;
    if (companyId && String(item.companyId ?? '') !== companyId) return false;
    if (company && !String(item.companyName ?? '').toLowerCase().includes(company)) return false;
    if (location && !String(item.location ?? '').toLowerCase().includes(location)) return false;
    if (filter.remote !== undefined && Boolean(item.remote) !== filter.remote) return false;
    if (filter.workMode === 'hybrid' && !String(item.location ?? '').toLowerCase().includes('hybrid')) return false;
    if (market === 'india' && !isIndiaEligibleLocation(String(item.country ?? ''), String(item.location ?? ''))) return false;
    if (category === 'tech' && !isTechJob(item)) return false;
    if ((category === 'non-tech' || category === 'nontech') && isTechJob(item)) return false;
    if (experience === 'fresher') {
      const t = `${String(item.title ?? '')} ${String(item.experienceLevel ?? '')}`;
      if (!/\b(fresher|graduate|entry|junior|trainee)\b/i.test(t)) return false;
    } else if (experience === 'intern' || experience === 'internship') {
      const t = `${String(item.title ?? '')} ${String(item.employmentType ?? '')}`;
      if (!/\bintern/i.test(t)) return false;
    } else if (experience === 'experienced') {
      if (!/\b(senior|staff|lead|principal|manager|architect)\b/i.test(String(item.title ?? ''))) return false;
    }
    if (q) {
      const hay = `${String(item.title ?? '')} ${String(item.companyName ?? '')} ${String(item.location ?? '')} ${(Array.isArray(item.skills) ? item.skills.join(' ') : '')}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function savePersistentListSnapshot(key: string, payload: Record<string, unknown>, nowMs = Date.now()): void {
  hydrateOnce();
  const keys = Object.keys(snapshots);
  if (keys.length >= 25 && !snapshots[key]) {
    const oldestKey = keys.sort((a, b) => snapshots[a].savedAt - snapshots[b].savedAt)[0];
    if (oldestKey) delete snapshots[oldestKey];
  }
  snapshots[key] = { key, savedAt: nowMs, payload };
  scheduleFlush();
}

export function getPersistentListSnapshot(
  key: string,
  nowMs = Date.now(),
  maxAgeMs = PERSISTENT_SNAPSHOT_MAX_AGE_MS,
): Record<string, unknown> | null {
  hydrateOnce();
  const entry = snapshots[key];
  if (!entry) return null;
  if (nowMs - entry.savedAt > maxAgeMs) {
    delete snapshots[key];
    return null;
  }
  const items = Array.isArray(entry.payload.items) ? (entry.payload.items as Array<Record<string, unknown>>) : [];
  const validItems = items.filter((it) => !isCardExpired(it, nowMs));
  if (!validItems.length) return null;
  return { ...entry.payload, items: validItems };
}

export function getPersistentJobById(jobId: string, nowMs = Date.now()): Record<string, unknown> | null {
  hydrateOnce();
  const target = jobId.trim();
  if (!target) return null;
  const fromRecent = recentJobs.find((j) => String(j.id ?? '') === target);
  if (fromRecent && !isCardExpired(fromRecent, nowMs)) return fromRecent;
  for (const snap of Object.values(snapshots)) {
    const items = Array.isArray(snap?.payload?.items) ? (snap.payload.items as Array<Record<string, unknown>>) : [];
    const found = items.find((j) => String(j.id ?? '') === target);
    if (found && !isCardExpired(found, nowMs)) return found;
  }
  return null;
}

export function getPersistentCatalogCacheStats() {
  hydrateOnce();
  return {
    recentJobsCount: recentJobs.length,
    maxRecentJobs: PERSISTENT_RECENT_JOBS_MAX,
    snapshotsCount: Object.keys(snapshots).length,
    supabaseHydrated,
    supabaseTableAvailable,
    filePath: cacheFilePath(),
  };
}

/** Test-only reset helper. */
export function _resetPersistentCatalogCacheForTest(): void {
  loaded = true;
  supabaseHydrated = true;
  supabaseTableAvailable = true;
  recentJobs = [];
  snapshots = {};
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (supabaseFlushTimer) {
    clearTimeout(supabaseFlushTimer);
    supabaseFlushTimer = null;
  }
}
