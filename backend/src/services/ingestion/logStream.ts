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
const buffer: ScanLogEntry[] = [];
const listeners = new Set<LogListener>();
let nextId = 1;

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
