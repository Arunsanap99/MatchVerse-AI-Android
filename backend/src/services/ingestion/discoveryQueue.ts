import { existsSync, readFileSync, writeFileSync } from 'node:fs';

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
    opts?: { sourceId?: string; companyName?: string; maxAttempts?: number; nowMs?: number },
  ): DiscoveryQueueEntry {
    const existing = this.state.queue[key];
    if (existing && (existing.status === 'resolved' || existing.status === 'pending')) {
      if (opts?.sourceId && !existing.sourceId) {
        existing.sourceId = opts.sourceId;
        this.dirty = true;
      }
      return existing;
    }
    const nowIso = new Date(opts?.nowMs ?? Date.now()).toISOString();
    const entry: DiscoveryQueueEntry = {
      key,
      kind,
      sourceId: opts?.sourceId,
      companyName: opts?.companyName,
      attempts: existing?.attempts ?? 0,
      maxAttempts: opts?.maxAttempts ?? 4,
      nextRetryAt: nowIso,
      lastError: null,
      status: 'pending',
      resolvedValue: null,
      updatedAt: nowIso,
    };
    this.state.queue[key] = entry;
    this.dirty = true;
    return entry;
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

export const sharedDiscoveryQueue = new PersistentDiscoveryQueue(
  process.env.DISCOVERY_QUEUE_PATH || null,
);
