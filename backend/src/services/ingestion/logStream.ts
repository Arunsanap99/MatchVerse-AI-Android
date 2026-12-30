import { getFirestoreDoc, isFirestoreConfigured, setFirestoreDoc } from '../../lib/firestore.js';

export interface ScanLogEntry {
  id: number;
  timestamp: string;
  sourceId: string;
  sourceName: string;
  scanRunId: string | null;
  level: 'info' | 'warn' | 'error';
  message: string;
  meta?: Record<string, unknown>;
}

type LogListener = (entry: ScanLogEntry) => void;

const MAX_BUFFER = 500;
const MAX_PERSISTED_PER_SOURCE = 120;
const buffer: ScanLogEntry[] = [];
const listeners = new Set<LogListener>();
let nextId = 1;
const persistTimers = new Map<string, ReturnType<typeof setTimeout>>();
const hydratedSources = new Set<string>();

function schedulePersistSourceLogs(sourceId: string): void {
  if (!isFirestoreConfigured() || (sourceId !== 'hiredoor' && sourceId !== 'devsunite')) return;
  if (persistTimers.has(sourceId)) return;
  const timer = setTimeout(() => {
    persistTimers.delete(sourceId);
    const items = buffer.filter((e) => e.sourceId === sourceId).slice(-MAX_PERSISTED_PER_SOURCE);
    if (!items.length) return;
    void setFirestoreDoc('sync_checkpoints', `${sourceId}_logs`, {
      sourceId,
      items,
      updated_at: new Date().toISOString(),
    }).catch(() => {});
  }, 1500);
  if (typeof timer.unref === 'function') timer.unref();
  persistTimers.set(sourceId, timer);
}

export async function flushPersistedSourceLogs(sourceId: string): Promise<void> {
  if (!isFirestoreConfigured()) return;
  const existing = persistTimers.get(sourceId);
  if (existing) {
    clearTimeout(existing);
    persistTimers.delete(sourceId);
  }
  const items = buffer.filter((e) => e.sourceId === sourceId).slice(-MAX_PERSISTED_PER_SOURCE);
  if (!items.length) return;
  await setFirestoreDoc('sync_checkpoints', `${sourceId}_logs`, {
    sourceId,
    items,
    updated_at: new Date().toISOString(),
  }).catch(() => {});
}

export async function hydrateSourceLogsFromFirestore(sourceId: string): Promise<void> {
  if (!isFirestoreConfigured() || hydratedSources.has(sourceId)) return;
  hydratedSources.add(sourceId);
  try {
    const doc = await getFirestoreDoc<{ items?: ScanLogEntry[] }>('sync_checkpoints', `${sourceId}_logs`);
    const items = Array.isArray(doc?.data?.items) ? doc!.data.items : [];
    if (!items.length) return;
    const existingKeys = new Set(buffer.map((e) => `${e.sourceId}|${e.timestamp}|${e.message}`));
    const merged: ScanLogEntry[] = [];
    for (const item of items) {
      if (!item || typeof item.message !== 'string') continue;
      const k = `${item.sourceId || sourceId}|${item.timestamp}|${item.message}`;
      if (existingKeys.has(k)) continue;
      existingKeys.add(k);
      merged.push({
        id: nextId++,
        timestamp: item.timestamp,
        sourceId: item.sourceId || sourceId,
        sourceName: item.sourceName || sourceId,
        scanRunId: item.scanRunId ?? null,
        level: item.level === 'error' || item.level === 'warn' ? item.level : 'info',
        message: sanitizeLogText(item.message),
        meta: item.meta,
      });
    }
    if (merged.length) {
      buffer.unshift(...merged);
      buffer.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
      if (buffer.length > MAX_BUFFER) {
        buffer.splice(0, buffer.length - MAX_BUFFER);
      }
      // Reassign monotonically increasing IDs after sorting so sinceId polling works cleanly
      for (let i = 0; i < buffer.length; i++) buffer[i].id = i + 1;
      nextId = buffer.length + 1;
    }
  } catch {
    hydratedSources.delete(sourceId);
  }
}

export function sanitizeLogText(text: string): string {
  return text
    .replace(/\bBearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(
      /\b[\w-]*(?:key|token|secret|password|authorization|cookie|session)\s*[:=]\s*[^\s,;]+/gi,
      '[redacted]',
    )
    .replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '[email]')
    .replace(/(sb_secret_|sk-|gsk_|AIza|rzp_live_|rzp_test_)[A-Za-z0-9_-]+/g, '[redacted]')
    .slice(0, 600);
}

function formatClock(iso: string): string {
  try {
    return new Date(iso).toTimeString().slice(0, 8);
  } catch {
    return iso.slice(11, 19);
  }
}

export function emitScanLog(input: {
  sourceId: string;
  sourceName?: string;
  scanRunId?: string | null;
  level?: 'info' | 'warn' | 'error';
  message: string;
  meta?: Record<string, unknown>;
}): ScanLogEntry {
  const timestamp = new Date().toISOString();
  const sourceName = input.sourceName || input.sourceId;
  const level = input.level ?? 'info';
  const message = sanitizeLogText(input.message);
  const entry: ScanLogEntry = {
    id: nextId++,
    timestamp,
    sourceId: input.sourceId,
    sourceName,
    scanRunId: input.scanRunId ?? null,
    level,
    message,
    meta: input.meta,
  };

  buffer.push(entry);
  if (buffer.length > MAX_BUFFER) {
    buffer.splice(0, buffer.length - MAX_BUFFER);
  }

  const tag = entry.scanRunId ? ` [scan:${entry.scanRunId.slice(0, 8)}]` : '';
  const line = `[${formatClock(timestamp)}] [${sourceName}]${tag} ${message}`;
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.info(line);

  for (const listener of listeners) {
    try {
      listener(entry);
    } catch {
      // Never let a disconnected subscriber break scanning
    }
  }
  schedulePersistSourceLogs(entry.sourceId);
  return entry;
}

export function getRecentScanLogs(options?: {
  sourceId?: string;
  limit?: number;
  sinceId?: number;
}): ScanLogEntry[] {
  const limit = Math.min(300, Math.max(1, options?.limit ?? 120));
  const sinceId = options?.sinceId ?? 0;
  let items = buffer.filter((e) => e.id > sinceId);
  if (options?.sourceId) {
    items = items.filter((e) => e.sourceId === options.sourceId);
  }
  return items.slice(-limit);
}

export function subscribeScanLogs(listener: LogListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
