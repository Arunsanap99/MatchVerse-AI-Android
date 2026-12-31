import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import {
  deleteFirestoreDoc,
  isFirestoreConfigured,
  runFirestoreQuery,
  setFirestoreDoc,
} from '../../lib/firestore.js';
import { getSupabaseAdminClient } from '../../lib/supabase.js';

const SHARED_OVERFLOW_TABLE = 'mv_catalog_cache';
const SHARED_OVERFLOW_KEY = 'discovery_queue_overflow:v1';

export interface DiscoveryQueueEntry {
  key: string;
  kind: 'company_domain' | 'ats_board' | 'application_url' | 'company_logo';
  sourceId?: string;
  companyName?: string;
  attempts: number;
  maxAttempts: number;
  nextRetryAt: string;
  lastError?: string | null;
  status: 'pending' | 'resolved' | 'negative_cached' | 'exhausted';
  resolvedValue?: string | null;
  payload?: Record<string, unknown> | null;
  updatedAt: string;
}

interface CacheEntry {
  value: string | null;
  negative: boolean;
  expiresAt: number;
}

interface PersistedDiscoveryState {
  version: 1;
  updatedAt: string;
  cache: Record<string, CacheEntry>;
  cooldowns: Record<string, number>;
  queue: Record<string, DiscoveryQueueEntry>;
}

const DEFAULT_POSITIVE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const DEFAULT_NEGATIVE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

export class PersistentDiscoveryQueue {
  private state: PersistedDiscoveryState;
  private readonly filePath: string | null;
  private dirty = false;

  constructor(filePath: string | null = null) {
    this.filePath = filePath;
    this.state = {
      version: 1,
      updatedAt: new Date().toISOString(),
      cache: {},
      cooldowns: {},
      queue: {},
    };
    if (filePath && existsSync(filePath)) {
      try {
        const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<PersistedDiscoveryState>;
        if (parsed && parsed.version === 1) {
          this.state = {
            version: 1,
            updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
            cache: parsed.cache && typeof parsed.cache === 'object' ? parsed.cache : {},
            cooldowns: parsed.cooldowns && typeof parsed.cooldowns === 'object' ? parsed.cooldowns : {},
            queue: parsed.queue && typeof parsed.queue === 'object' ? parsed.queue : {},
          };
        }
      } catch {
        // Corrupt state file resets cleanly without crashing ingestion
      }
    }
  }

  getCached(key: string, nowMs = Date.now()): { hit: true; value: string | null; negative: boolean } | { hit: false } {
    const entry = this.state.cache[key];
    if (!entry) return { hit: false };
    if (nowMs >= entry.expiresAt) {
      delete this.state.cache[key];
      this.dirty = true;
      return { hit: false };
    }
    return { hit: true, value: entry.value, negative: entry.negative };
  }

  setPositiveCache(key: string, value: string, ttlMs = DEFAULT_POSITIVE_TTL_MS, nowMs = Date.now()): void {
    this.state.cache[key] = { value, negative: false, expiresAt: nowMs + ttlMs };
    this.dirty = true;
  }

  setNegativeCache(key: string, ttlMs = DEFAULT_NEGATIVE_TTL_MS, nowMs = Date.now()): void {
    this.state.cache[key] = { value: null, negative: true, expiresAt: nowMs + ttlMs };
    this.dirty = true;
  }

  setDomainCooldown(domain: string, durationMs: number, nowMs = Date.now()): void {
    const d = domain.toLowerCase();
    this.state.cooldowns[d] = nowMs + Math.max(1000, durationMs);
    this.dirty = true;
  }

  isDomainCoolingDown(domain: string, nowMs = Date.now()): boolean {
    const d = domain.toLowerCase();
    const until = this.state.cooldowns[d];
    if (!until) return false;
    if (nowMs >= until) {
      delete this.state.cooldowns[d];
      this.dirty = true;
      return false;
    }
    return true;
  }

  enqueue(
    key: string,
    kind: DiscoveryQueueEntry['kind'],
    opts?: {
      sourceId?: string;
      companyName?: string;
      maxAttempts?: number;
      nowMs?: number;
      payload?: Record<string, unknown> | null;
    },
  ): DiscoveryQueueEntry {
    const existing = this.state.queue[key];
    if (existing && (existing.status === 'resolved' || existing.status === 'pending')) {
      if (opts?.sourceId && !existing.sourceId) {
        existing.sourceId = opts.sourceId;
        this.dirty = true;
      }
      if (opts?.payload && Object.keys(opts.payload).length > 0) {
        existing.payload = { ...(existing.payload ?? {}), ...opts.payload };
        this.dirty = true;
      }
      return existing;
    }
    const nowIso = new Date(opts?.nowMs ?? Date.now()).toISOString();
    const payloadError =
      opts?.payload && typeof opts.payload.lastError === 'string' && opts.payload.lastError.trim()
        ? opts.payload.lastError.trim().slice(0, 200)
        : null;
    const entry: DiscoveryQueueEntry = {
      key,
      kind,
      sourceId: opts?.sourceId,
      companyName: opts?.companyName,
      attempts: existing?.attempts ?? 0,
      maxAttempts: opts?.maxAttempts ?? 4,
      nextRetryAt: nowIso,
      lastError: payloadError,
      status: 'pending',
      resolvedValue: null,
      payload: opts?.payload ?? existing?.payload ?? null,
      updatedAt: nowIso,
    };
    this.state.queue[key] = entry;
    this.dirty = true;
    return entry;
  }

  async enqueueDurable(
    key: string,
    kind: DiscoveryQueueEntry['kind'],
    opts?: {
      sourceId?: string;
      companyName?: string;
      maxAttempts?: number;
      nowMs?: number;
      payload?: Record<string, unknown> | null;
    },
  ): Promise<DiscoveryQueueEntry> {
    const entry = this.enqueue(key, kind, opts);
    if (isFirestoreConfigured()) {
      const docId = toFirestoreQueueDocId(key);
      await setFirestoreDoc('discovery_queue', docId, {
        ...entry,
        kind: entry.kind,
        source_id: entry.sourceId ?? null,
        updated_at: entry.updatedAt,
      }).catch(() => {});
    }
    return entry;
  }

  /**
   * Persists unresolved jobs into the shared Supabase `mv_catalog_cache` overflow row
   * (`discovery_queue_overflow:v1`) when Firebase quota is exhausted so zero entries are
   * lost on Render Free Tier restarts.
   */
  async enqueueSharedOverflow(
    key: string,
    kind: DiscoveryQueueEntry['kind'],
    opts?: {
      sourceId?: string;
      companyName?: string;
      maxAttempts?: number;
      nowMs?: number;
      payload?: Record<string, unknown> | null;
    },
  ): Promise<DiscoveryQueueEntry> {
    const entry = this.enqueue(key, kind, opts);
    const admin = getSupabaseAdminClient();
    if (!admin) return entry;
    try {
      const { data } = await admin
        .from(SHARED_OVERFLOW_TABLE)
        .select('payload')
        .eq('cache_key', SHARED_OVERFLOW_KEY)
        .maybeSingle();
      const existingMap = (data?.payload && typeof data.payload === 'object' ? (data.payload as { items?: Record<string, DiscoveryQueueEntry> }).items : null) ?? {};
      existingMap[key] = entry;
      await admin
        .from(SHARED_OVERFLOW_TABLE)
        .upsert(
          {
            cache_key: SHARED_OVERFLOW_KEY,
            payload: { version: 1, updatedAt: new Date().toISOString(), items: existingMap },
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'cache_key' },
        );
    } catch {
      // In-memory entry remains queued as fallback.
    }
    return entry;
  }

  /**
   * Drains shared Supabase overflow entries back into Firestore `discovery_queue` once quota recovers.
   */
  async drainSharedOverflowToFirestore(limit = 50): Promise<number> {
    if (!isFirestoreConfigured()) return 0;
    const admin = getSupabaseAdminClient();
    if (!admin) return 0;
    try {
      const { data, error } = await admin
        .from(SHARED_OVERFLOW_TABLE)
        .select('payload')
        .eq('cache_key', SHARED_OVERFLOW_KEY)
        .maybeSingle();
      if (error || !data?.payload) return 0;
      const items = ((data.payload as { items?: Record<string, DiscoveryQueueEntry> }).items) ?? {};
      const keys = Object.keys(items);
      if (!keys.length) return 0;
      let moved = 0;
      for (const k of keys.slice(0, limit)) {
        const entry = items[k];
        if (!entry) {
          delete items[k];
          continue;
        }
        const docId = toFirestoreQueueDocId(k);
        await setFirestoreDoc('discovery_queue', docId, {
          ...entry,
          kind: entry.kind,
          source_id: entry.sourceId ?? null,
          updated_at: new Date().toISOString(),
        });
        delete items[k];
        moved++;
      }
      await admin
        .from(SHARED_OVERFLOW_TABLE)
        .upsert(
          {
            cache_key: SHARED_OVERFLOW_KEY,
            payload: { version: 1, updatedAt: new Date().toISOString(), items },
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'cache_key' },
        );
      return moved;
    } catch {
      return 0;
    }
  }

  async acknowledgeDurable(key: string, resolvedValue?: string | null): Promise<void> {
    if (resolvedValue) {
      this.markResolved(key, resolvedValue);
    } else {
      delete this.state.queue[key];
      this.dirty = true;
    }
    if (isFirestoreConfigured()) {
      const docId = toFirestoreQueueDocId(key);
      await deleteFirestoreDoc('discovery_queue', docId).catch(() => {});
    }
  }

  async loadDurableDueItems(sourceId?: string, limit = 50): Promise<DiscoveryQueueEntry[]> {
    if (!isFirestoreConfigured()) return this.dueItems(limit);
    try {
      const docs = await runFirestoreQuery<DiscoveryQueueEntry & { source_id?: string }>(
        {
          from: [{ collectionId: 'discovery_queue' }],
          where: {
            fieldFilter: {
              field: { fieldPath: 'status' },
              op: 'EQUAL',
              value: { stringValue: 'pending' },
            },
          },
          limit: Math.min(200, Math.max(limit * 2, 50)),
        },
        200,
      );
      const nowMs = Date.now();
      const out: DiscoveryQueueEntry[] = [];
      for (const d of docs) {
        const data = d.data;
        if (!data?.key || !data?.kind) continue;
        if (sourceId && data.sourceId !== sourceId && data.source_id !== sourceId) continue;
        if (data.nextRetryAt && Date.parse(data.nextRetryAt) > nowMs) continue;
        const entry: DiscoveryQueueEntry = {
          key: data.key,
          kind: data.kind,
          sourceId: data.sourceId ?? data.source_id ?? undefined,
          companyName: data.companyName,
          attempts: typeof data.attempts === 'number' ? data.attempts : 0,
          maxAttempts: typeof data.maxAttempts === 'number' ? data.maxAttempts : 4,
          nextRetryAt: data.nextRetryAt ?? new Date(nowMs).toISOString(),
          lastError: data.lastError ?? null,
          status: 'pending',
          resolvedValue: data.resolvedValue ?? null,
          payload: data.payload ?? null,
          updatedAt: data.updatedAt ?? new Date(nowMs).toISOString(),
        };
        this.state.queue[entry.key] = entry;
        out.push(entry);
        if (out.length >= limit) break;
      }
      return out;
    } catch {
      return this.dueItems(limit);
    }
  }

  markResolved(key: string, value: string, nowMs = Date.now()): void {
    const nowIso = new Date(nowMs).toISOString();
    const entry = this.state.queue[key];
    if (entry) {
      entry.status = 'resolved';
      entry.resolvedValue = value;
      entry.lastError = null;
      entry.updatedAt = nowIso;
    }
    this.setPositiveCache(key, value, DEFAULT_POSITIVE_TTL_MS, nowMs);
    this.dirty = true;
  }

  scheduleRetry(key: string, error: string, nowMs = Date.now()): DiscoveryQueueEntry | null {
    const entry = this.state.queue[key];
    if (!entry) return null;
    entry.attempts += 1;
    entry.lastError = error.slice(0, 200);
    entry.updatedAt = new Date(nowMs).toISOString();
    if (entry.attempts >= entry.maxAttempts) {
      entry.status = 'exhausted';
      this.setNegativeCache(key, DEFAULT_NEGATIVE_TTL_MS, nowMs);
    } else {
      const backoffMs = Math.min(6 * 60 * 60 * 1000, 15 * 60 * 1000 * 2 ** (entry.attempts - 1));
      entry.nextRetryAt = new Date(nowMs + backoffMs).toISOString();
      entry.status = 'pending';
    }
    this.dirty = true;
    return entry;
  }

  dueItems(limit = 50, nowMs = Date.now()): DiscoveryQueueEntry[] {
    const due = Object.values(this.state.queue)
      .filter((e) => e.status === 'pending' && Date.parse(e.nextRetryAt) <= nowMs)
      .sort((a, b) => Date.parse(a.nextRetryAt) - Date.parse(b.nextRetryAt));
    // Fair round-robin across sourceId so large sources cannot starve smaller sources.
    const buckets = new Map<string, DiscoveryQueueEntry[]>();
    for (const item of due) {
      const k = item.sourceId || 'unknown';
      const list = buckets.get(k);
      if (list) list.push(item);
      else buckets.set(k, [item]);
    }
    const keys = Array.from(buckets.keys()).sort();
    const out: DiscoveryQueueEntry[] = [];
    let round = 0;
    while (out.length < limit) {
      let added = false;
      for (const k of keys) {
        const list = buckets.get(k)!;
        if (round < list.length) {
          out.push(list[round]);
          added = true;
          if (out.length >= limit) break;
        }
      }
      if (!added) break;
      round += 1;
    }
    return out;
  }

  stats(nowMs = Date.now()) {
    const entries = Object.values(this.state.queue);
    return {
      totalQueued: entries.length,
      pending: entries.filter((e) => e.status === 'pending').length,
      resolved: entries.filter((e) => e.status === 'resolved').length,
      exhausted: entries.filter((e) => e.status === 'exhausted').length,
      activeCooldowns: Object.values(this.state.cooldowns).filter((u) => u > nowMs).length,
      cacheEntries: Object.keys(this.state.cache).length,
    };
  }

  flush(): void {
    if (!this.filePath || !this.dirty) return;
    this.state.updatedAt = new Date().toISOString();
    writeFileSync(this.filePath, JSON.stringify(this.state, null, 2));
    this.dirty = false;
  }
}

export function toFirestoreQueueDocId(key: string): string {
  return `dq_${key.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 120)}`;
}

export const sharedDiscoveryQueue = new PersistentDiscoveryQueue(
  process.env.DISCOVERY_QUEUE_PATH || null,
);
