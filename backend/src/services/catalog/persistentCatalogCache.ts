import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isJobWithinFreshnessWindow } from './jobFreshness.js';
import { isIndiaEligibleLocation } from './catalogProvider.js';
import { isTechJob } from '../ingestion/discoveryPriority.js';

export const PERSISTENT_SNAPSHOT_MAX_AGE_MS = 6 * 60 * 60 * 1000; // 6h bounded staleness for cold-start recovery
export const PERSISTENT_RECENT_JOBS_MAX = 250;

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
let recentJobs: Array<Record<string, unknown>> = [];
let snapshots: Record<string, PersistentSnapshotEntry> = {};
let flushTimer: ReturnType<typeof setTimeout> | null = null;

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
    // Corrupt cache file is safely ignored and rebuilt on next write.
  }
}

function scheduleFlush(): void {
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    flushPersistentCatalogCacheSync();
  }, 500);
  if (typeof flushTimer.unref === 'function') flushTimer.unref();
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
    // Non-fatal in read-only or ephemeral sandboxes.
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
 * Records newly persisted published Firebase jobs into the persistent ring buffer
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
    byId.set(id, c);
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

export function getPersistentCatalogCacheStats() {
  hydrateOnce();
  return {
    recentJobsCount: recentJobs.length,
    snapshotsCount: Object.keys(snapshots).length,
    filePath: cacheFilePath(),
  };
}

/** Test-only reset helper. */
export function _resetPersistentCatalogCacheForTest(): void {
  loaded = true;
  recentJobs = [];
  snapshots = {};
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
}
