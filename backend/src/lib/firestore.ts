import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { JWT } from 'google-auth-library';

export type FirestoreValue =
  | { nullValue: null }
  | { booleanValue: boolean }
  | { integerValue: string }
  | { doubleValue: number }
  | { timestampValue: string }
  | { stringValue: string }
  | { arrayValue: { values?: FirestoreValue[] } }
  | { mapValue: { fields?: Record<string, FirestoreValue> } };

export interface FirestoreDocument<T = Record<string, unknown>> {
  id: string;
  path: string;
  data: T;
  createTime?: string;
  updateTime?: string;
}

export interface FirestoreWriteOp {
  type: 'set' | 'update' | 'delete';
  collection: string;
  id: string;
  data?: Record<string, unknown>;
  updateFields?: string[];
}

export interface QuotaSnapshot {
  dayUtc: string;
  reads: number;
  writes: number;
  deletes: number;
  readLimit: number;
  writeLimit: number;
  deleteLimit: number;
  readPct: number;
  writePct: number;
  deletePct: number;
  throttled: boolean;
  remoteQuotaExhausted?: boolean;
  remoteQuotaBlockedUntil?: string | null;
  remoteQuotaReason?: string | null;
  persistedDayPt?: string | null;
  lastSyncedAt?: string | null;
  operations?: Record<string, number>;
}

export class FirestoreQuotaError extends Error {
  readonly code = 'QUOTA_EXCEEDED';
  readonly status = 429;
  readonly operation: 'read' | 'write' | 'delete';
  readonly snapshot: QuotaSnapshot;

  constructor(operation: 'read' | 'write' | 'delete', message: string, snapshot: QuotaSnapshot) {
    super(message);
    this.name = 'FirestoreQuotaError';
    this.operation = operation;
    this.snapshot = snapshot;
  }
}

export class FirestoreApiError extends Error {
  readonly status: number;
  readonly grpcStatus?: string;

  constructor(status: number, message: string, grpcStatus?: string) {
    super(message);
    this.name = 'FirestoreApiError';
    this.status = status;
    this.grpcStatus = grpcStatus;
  }
}

function parseIntEnv(raw: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number.parseInt((raw ?? '').trim(), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function pacificDayKey(now = new Date()): string {
  // Firebase/Firestore Spark free-tier quotas reset daily at midnight Pacific Time (America/Los_Angeles).
  // Intl handles PST (-08:00) and PDT (-07:00) daylight-saving transitions automatically.
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

/**
 * Tracks daily Pacific-time Firestore free-tier consumption with safety headroom.
 * Spark Free Tier: 50,000 reads/day | 20,000 writes/day | 20,000 deletes/day.
 * Resets at midnight America/Los_Angeles (handles PST/PDT automatically).
 */
export class FirestoreQuotaGuard {
  private dayUtc = pacificDayKey();
  private reads = 0;
  private writes = 0;
  private deletes = 0;
  private readLimit: number;
  private writeLimit: number;
  private deleteLimit: number;
  private remoteBlockedUntilMs = 0;
  private remoteBlockedReason: string | null = null;
  private persistedDayPt: string | null = null;
  private lastSyncedAt: string | null = null;
  private pendingDelta = { reads: 0, writes: 0, deletes: 0 };
  private operations: Record<string, number> = {};

  constructor(limits?: { readLimit?: number; writeLimit?: number; deleteLimit?: number }) {
    this.readLimit = limits?.readLimit ?? parseIntEnv(process.env.FIRESTORE_DAILY_READ_LIMIT, 45_000, 100, 50_000);
    this.writeLimit = limits?.writeLimit ?? parseIntEnv(process.env.FIRESTORE_DAILY_WRITE_LIMIT, 19_500, 50, 20_000);
    this.deleteLimit = limits?.deleteLimit ?? parseIntEnv(process.env.FIRESTORE_DAILY_DELETE_LIMIT, 18_000, 50, 20_000);
  }

  private rollIfNeeded(now = new Date()) {
    const key = pacificDayKey(now);
    if (key !== this.dayUtc) {
      this.dayUtc = key;
      this.reads = 0;
      this.writes = 0;
      this.deletes = 0;
      this.remoteBlockedUntilMs = 0;
      this.remoteBlockedReason = null;
      this.pendingDelta = { reads: 0, writes: 0, deletes: 0 };
      this.operations = {};
    }
  }

  markRemoteExhausted(reason: string, cooldownMs = 5 * 60_000, nowMs = Date.now()): void {
    this.remoteBlockedUntilMs = Math.max(this.remoteBlockedUntilMs, nowMs + Math.max(10_000, cooldownMs));
    this.remoteBlockedReason = reason.slice(0, 200);
  }

  clearRemoteExhausted(): void {
    this.remoteBlockedUntilMs = 0;
    this.remoteBlockedReason = null;
  }

  isRemoteExhausted(nowMs = Date.now()): boolean {
    return this.remoteBlockedUntilMs > nowMs;
  }

  consumePendingDelta(): { reads: number; writes: number; deletes: number } {
    const out = { ...this.pendingDelta };
    this.pendingDelta = { reads: 0, writes: 0, deletes: 0 };
    return out;
  }

  restorePendingDelta(delta: { reads: number; writes: number; deletes: number }): void {
    this.pendingDelta.reads += delta.reads;
    this.pendingDelta.writes += delta.writes;
    this.pendingDelta.deletes += delta.deletes;
  }

  applyLedgerState(state: { dayPt: string; reads: number; writes: number; deletes: number; updatedAt?: string | null }): void {
    const today = pacificDayKey();
    if (state.dayPt !== today) return;
    this.rollIfNeeded();
    this.reads = Math.max(this.reads, Math.max(0, state.reads));
    this.writes = Math.max(this.writes, Math.max(0, state.writes));
    this.deletes = Math.max(this.deletes, Math.max(0, state.deletes));
    this.persistedDayPt = state.dayPt;
    this.lastSyncedAt = state.updatedAt ?? new Date().toISOString();
  }

  snapshot(now = new Date()): QuotaSnapshot {
    this.rollIfNeeded(now);
    const readPct = Math.round((this.reads / Math.max(1, this.readLimit)) * 1000) / 10;
    const writePct = Math.round((this.writes / Math.max(1, this.writeLimit)) * 1000) / 10;
    const deletePct = Math.round((this.deletes / Math.max(1, this.deleteLimit)) * 1000) / 10;
    const remoteQuotaExhausted = this.isRemoteExhausted(now.getTime());
    return {
      dayUtc: this.dayUtc,
      reads: this.reads,
      writes: this.writes,
      deletes: this.deletes,
      readLimit: this.readLimit,
      writeLimit: this.writeLimit,
      deleteLimit: this.deleteLimit,
      readPct,
      writePct,
      deletePct,
      throttled:
        remoteQuotaExhausted ||
        this.reads >= this.readLimit ||
        this.writes >= this.writeLimit ||
        this.deletes >= this.deleteLimit,
      remoteQuotaExhausted,
      remoteQuotaBlockedUntil: remoteQuotaExhausted ? new Date(this.remoteBlockedUntilMs).toISOString() : null,
      remoteQuotaReason: remoteQuotaExhausted ? this.remoteBlockedReason : null,
      persistedDayPt: this.persistedDayPt,
      lastSyncedAt: this.lastSyncedAt,
      operations: { ...this.operations },
    };
  }

  recordOp(operation: string, count = 1, now = new Date()): void {
    this.rollIfNeeded(now);
    if (count <= 0) return;
    this.operations[operation] = (this.operations[operation] ?? 0) + count;
  }

  assertCan(op: 'read' | 'write' | 'delete', count = 1, now = new Date()): void {
    this.rollIfNeeded(now);
    if (count <= 0) return;
    if (this.isRemoteExhausted(now.getTime())) {
      throw new FirestoreQuotaError(
        op,
        `Firestore remote quota cooldown active (${this.remoteBlockedReason ?? 'RESOURCE_EXHAUSTED'})`,
        this.snapshot(now),
      );
    }
    if (op === 'read' && this.reads + count > this.readLimit) {
      throw new FirestoreQuotaError(op, `Firestore daily read budget reached (${this.reads}/${this.readLimit})`, this.snapshot(now));
    }
    if (op === 'write' && this.writes + count > this.writeLimit) {
      throw new FirestoreQuotaError(op, `Firestore daily write budget reached (${this.writes}/${this.writeLimit})`, this.snapshot(now));
    }
    if (op === 'delete' && this.deletes + count > this.deleteLimit) {
      throw new FirestoreQuotaError(op, `Firestore daily delete budget reached (${this.deletes}/${this.deleteLimit})`, this.snapshot(now));
    }
  }

  record(op: 'read' | 'write' | 'delete', count = 1, now = new Date()): void {
    this.rollIfNeeded(now);
    if (count <= 0) return;
    if (op === 'read') {
      this.reads += count;
      this.pendingDelta.reads += count;
    } else if (op === 'write') {
      this.writes += count;
      this.pendingDelta.writes += count;
    } else {
      this.deletes += count;
      this.pendingDelta.deletes += count;
    }
  }

  setLimits(limits: { readLimit?: number; writeLimit?: number; deleteLimit?: number }): void {
    if (limits.readLimit !== undefined) this.readLimit = Math.max(0, limits.readLimit);
    if (limits.writeLimit !== undefined) this.writeLimit = Math.max(0, limits.writeLimit);
    if (limits.deleteLimit !== undefined) this.deleteLimit = Math.max(0, limits.deleteLimit);
  }

  seed(state: { dayUtc: string; reads?: number; writes?: number; deletes?: number }): void {
    this.dayUtc = state.dayUtc;
    this.reads = Math.max(0, state.reads ?? 0);
    this.writes = Math.max(0, state.writes ?? 0);
    this.deletes = Math.max(0, state.deletes ?? 0);
  }

  reset(dayKey?: string): void {
    this.dayUtc = dayKey ?? pacificDayKey();
    this.reads = 0;
    this.writes = 0;
    this.deletes = 0;
    this.remoteBlockedUntilMs = 0;
    this.remoteBlockedReason = null;
    this.pendingDelta = { reads: 0, writes: 0, deletes: 0 };
  }
}

export type QuotaSubsystem = 'migration' | 'ingestion' | 'discovery' | 'enrichment' | 'url_resolution';

const SUBSYSTEM_WRITE_SHARE: Record<QuotaSubsystem, number> = {
  ingestion: 0.2,
  discovery: 0.1,
  enrichment: 0.15,
  url_resolution: 0.1,
  migration: 0.45,
};

// When historical migration is paused (default), dynamically redistribute its 45% share
// proportionally across live ingestion, enrichment, discovery, and URL resolution.
const SUBSYSTEM_WRITE_SHARE_MIGRATION_PAUSED: Record<QuotaSubsystem, number> = {
  ingestion: 0.4,
  enrichment: 0.25,
  discovery: 0.2,
  url_resolution: 0.15,
  migration: 0,
};

export function isFirestoreMigrationActive(): boolean {
  return process.env.FIRESTORE_MIGRATION_ACTIVE === 'true';
}

export function getEffectiveSubsystemWriteShare(
  subsystem: QuotaSubsystem,
  migrationActive = isFirestoreMigrationActive(),
): number {
  return migrationActive ? SUBSYSTEM_WRITE_SHARE[subsystem] : SUBSYSTEM_WRITE_SHARE_MIGRATION_PAUSED[subsystem];
}

export interface SharedQuotaState {
  dayUtc: string;
  reads: number;
  writes: number;
  deletes: number;
  bySubsystem: Partial<Record<QuotaSubsystem, { reads: number; writes: number }>>;
}

const DEFAULT_QUOTA_LEDGER_PATH = resolve(
  process.env.FIRESTORE_QUOTA_STATE_PATH?.trim() || resolve(process.cwd(), '../artifacts/firestore-quota-ledger.json'),
);

/**
 * Shared cross-process quota coordinator backed by a JSON ledger file.
 * Keeps migration, ingestion, discovery, enrichment, and URL resolution
 * within the Spark free-tier daily limits (50k reads / 20k writes / 20k deletes).
 */
export function loadSharedQuotaLedger(filePath = DEFAULT_QUOTA_LEDGER_PATH, now = new Date()): SharedQuotaState {
  const today = pacificDayKey(now);
  if (existsSync(filePath)) {
    try {
      const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as SharedQuotaState;
      if (parsed.dayUtc === today) {
        return {
          dayUtc: today,
          reads: Math.max(0, parsed.reads ?? 0),
          writes: Math.max(0, parsed.writes ?? 0),
          deletes: Math.max(0, parsed.deletes ?? 0),
          bySubsystem: parsed.bySubsystem ?? {},
        };
      }
    } catch {
      // fall through to fresh daily ledger
    }
  }
  return { dayUtc: today, reads: 0, writes: 0, deletes: 0, bySubsystem: {} };
}

export function saveSharedQuotaLedger(state: SharedQuotaState, filePath = DEFAULT_QUOTA_LEDGER_PATH): void {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, JSON.stringify(state, null, 2));
}

export function getSubsystemRemainingWrites(
  subsystem: QuotaSubsystem,
  guard = firestoreQuota,
  filePath = DEFAULT_QUOTA_LEDGER_PATH,
  now = new Date(),
): number {
  const snap = guard.snapshot(now);
  const ledger = loadSharedQuotaLedger(filePath, now);
  const globalRemaining = Math.max(0, snap.writeLimit - Math.max(snap.writes, ledger.writes));
  const shareCap = Math.floor(snap.writeLimit * getEffectiveSubsystemWriteShare(subsystem));
  const usedBySubsystem = ledger.bySubsystem[subsystem]?.writes ?? 0;
  return Math.max(0, Math.min(globalRemaining, shareCap - usedBySubsystem));
}

export function recordSubsystemQuotaUsage(
  subsystem: QuotaSubsystem,
  usage: { reads?: number; writes?: number },
  filePath = DEFAULT_QUOTA_LEDGER_PATH,
  now = new Date(),
): SharedQuotaState {
  const ledger = loadSharedQuotaLedger(filePath, now);
  const r = Math.max(0, usage.reads ?? 0);
  const w = Math.max(0, usage.writes ?? 0);
  ledger.reads += r;
  ledger.writes += w;
  const prev = ledger.bySubsystem[subsystem] ?? { reads: 0, writes: 0 };
  ledger.bySubsystem[subsystem] = { reads: prev.reads + r, writes: prev.writes + w };
  saveSharedQuotaLedger(ledger, filePath);
  return ledger;
}

export const firestoreQuota = new FirestoreQuotaGuard();

export function toFirestoreValue(value: unknown): FirestoreValue {
  if (value === null || value === undefined) return { nullValue: null };
  if (typeof value === 'boolean') return { booleanValue: value };
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return { nullValue: null };
    if (Number.isInteger(value) && Number.isSafeInteger(value)) {
      return { integerValue: String(value) };
    }
    return { doubleValue: value };
  }
  if (typeof value === 'string') return { stringValue: value };
  if (value instanceof Date) return { timestampValue: value.toISOString() };
  if (Array.isArray(value)) {
    return {
      arrayValue: {
        values: value.filter((v) => v !== undefined).map((v) => toFirestoreValue(v)),
      },
    };
  }
  if (typeof value === 'object') {
    const fields: Record<string, FirestoreValue> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined) continue;
      fields[k] = toFirestoreValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(value) };
}

export function fromFirestoreValue(value: FirestoreValue | undefined): unknown {
  if (!value) return null;
  if ('nullValue' in value) return null;
  if ('booleanValue' in value) return value.booleanValue;
  if ('integerValue' in value) return Number(value.integerValue);
  if ('doubleValue' in value) return value.doubleValue;
  if ('timestampValue' in value) return value.timestampValue;
  if ('stringValue' in value) return value.stringValue;
  if ('arrayValue' in value) {
    return (value.arrayValue.values ?? []).map((v) => fromFirestoreValue(v));
  }
  if ('mapValue' in value) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value.mapValue.fields ?? {})) {
      out[k] = fromFirestoreValue(v);
    }
    return out;
  }
  return null;
}

export function toFirestoreFields(data: Record<string, unknown>): Record<string, FirestoreValue> {
  const fields: Record<string, FirestoreValue> = {};
  for (const [k, v] of Object.entries(data)) {
    if (v === undefined) continue;
    fields[k] = toFirestoreValue(v);
  }
  return fields;
}

export function fromFirestoreFields<T = Record<string, unknown>>(
  fields?: Record<string, FirestoreValue>,
): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields ?? {})) {
    out[k] = fromFirestoreValue(v);
  }
  return out as T;
}

interface ServiceAccountKey {
  type?: string;
  project_id?: string;
  client_email?: string;
  private_key?: string;
}

let cachedServiceAccount: ServiceAccountKey | null | undefined;
let cachedJwt: JWT | null = null;
let cachedToken: { token: string; expiresAtMs: number } | null = null;

function loadServiceAccount(): ServiceAccountKey | null {
  if (cachedServiceAccount !== undefined) return cachedServiceAccount;

  const inlineJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
  if (inlineJson) {
    try {
      const parsed = JSON.parse(inlineJson) as ServiceAccountKey;
      if (parsed.type === 'service_account' && parsed.client_email && parsed.private_key) {
        cachedServiceAccount = parsed;
        return cachedServiceAccount;
      }
    } catch {
      cachedServiceAccount = null;
      return null;
    }
  }

  const credPath = process.env.GOOGLE_APPLICATION_CREDENTIALS?.trim();
  if (credPath) {
    try {
      const abs = resolve(process.cwd(), credPath);
      const parsed = JSON.parse(readFileSync(abs, 'utf8')) as ServiceAccountKey;
      if (parsed.type === 'service_account' && parsed.client_email && parsed.private_key) {
        cachedServiceAccount = parsed;
        return cachedServiceAccount;
      }
    } catch {
      cachedServiceAccount = null;
      return null;
    }
  }

  cachedServiceAccount = null;
  return null;
}

export function getFirebaseProjectId(): string | null {
  const envId = process.env.FIREBASE_PROJECT_ID?.trim();
  if (envId) return envId;
  return loadServiceAccount()?.project_id ?? null;
}

export function getFirestoreDatabaseId(): string {
  return process.env.FIRESTORE_DATABASE_ID?.trim() || '(default)';
}

export function isFirestoreConfigured(): boolean {
  return Boolean(getFirebaseProjectId() && loadServiceAccount());
}

let quotaFlushHook: (() => Promise<void>) | null = null;

export function registerFirestoreQuotaFlushHook(hook: (() => Promise<void>) | null): void {
  quotaFlushHook = hook;
}

export function resetFirestoreAuthCache(): void {
  cachedServiceAccount = undefined;
  cachedJwt = null;
  cachedToken = null;
}

async function getAccessToken(forceRefresh = false): Promise<string> {
  if (!forceRefresh && cachedToken && cachedToken.expiresAtMs > Date.now() + 60_000) {
    return cachedToken.token;
  }
  if (forceRefresh) {
    cachedToken = null;
  }
  const key = loadServiceAccount();
  if (!key?.client_email || !key?.private_key) {
    throw new FirestoreApiError(503, 'Firebase service account credentials not configured.');
  }
  if (!cachedJwt) {
    cachedJwt = new JWT({
      email: key.client_email,
      key: key.private_key,
      scopes: ['https://www.googleapis.com/auth/datastore'],
    });
  }
  const res = await cachedJwt.getAccessToken();
  if (!res.token) {
    throw new FirestoreApiError(503, 'Unable to mint Firebase access token.');
  }
  cachedToken = {
    token: res.token,
    expiresAtMs: Date.now() + 50 * 60_000,
  };
  return res.token;
}

function documentsRoot(): string {
  const project = getFirebaseProjectId();
  if (!project) throw new FirestoreApiError(503, 'FIREBASE_PROJECT_ID not configured.');
  const db = encodeURIComponent(getFirestoreDatabaseId());
  return `projects/${encodeURIComponent(project)}/databases/${db}/documents`;
}

function apiBaseUrl(): string {
  return `https://firestore.googleapis.com/v1/${documentsRoot()}`;
}

function encodeDocPath(collection: string, id: string): string {
  const cleanCol = collection.split('/').filter(Boolean).map(encodeURIComponent).join('/');
  return `${cleanCol}/${encodeURIComponent(id)}`;
}

async function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function firestoreFetch(
  url: string,
  init: RequestInit,
  retries = 3,
): Promise<Response> {
  let lastErr: unknown;
  let refreshedOn401 = false;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const token = await getAccessToken(refreshedOn401);
      const res = await fetch(url, {
        ...init,
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          ...(init.headers ?? {}),
        },
        signal: init.signal ?? AbortSignal.timeout(15_000),
      });
      if (res.status === 401 && !refreshedOn401) {
        refreshedOn401 = true;
        cachedToken = null;
        continue;
      }
      if ((res.status === 503 || res.status === 504) && attempt < retries) {
        const delay = 350 * 2 ** attempt + Math.floor(Math.random() * 250);
        await sleep(delay);
        continue;
      }
      if (res.status === 429) {
        firestoreQuota.markRemoteExhausted('Firestore HTTP 429 RESOURCE_EXHAUSTED');
        return res;
      }
      if (res.ok && firestoreQuota.isRemoteExhausted()) {
        firestoreQuota.clearRemoteExhausted();
      }
      return res;
    } catch (err) {
      lastErr = err;
      if (attempt < retries) {
        await sleep(300 * 2 ** attempt + Math.floor(Math.random() * 200));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

async function assertOk(res: Response): Promise<void> {
  if (res.ok) return;
  let msg = `Firestore HTTP ${res.status}`;
  let grpcStatus: string | undefined;
  try {
    const body = (await res.json()) as { error?: { message?: string; status?: string } };
    if (body.error?.message) msg = body.error.message;
    grpcStatus = body.error?.status;
  } catch {
    // ignore json parse failure
  }
  if (res.status === 429 || grpcStatus === 'RESOURCE_EXHAUSTED') {
    firestoreQuota.markRemoteExhausted(msg);
  }
  throw new FirestoreApiError(res.status, msg, grpcStatus);
}

function docIdFromName(name: string): string {
  const parts = name.split('/');
  return decodeURIComponent(parts[parts.length - 1] || '');
}

export async function getFirestoreDoc<T = Record<string, unknown>>(
  collection: string,
  id: string,
): Promise<FirestoreDocument<T> | null> {
  firestoreQuota.assertCan('read', 1);
  const res = await firestoreFetch(`${apiBaseUrl()}/${encodeDocPath(collection, id)}`, { method: 'GET' });
  firestoreQuota.record('read', 1);
  if (res.status === 404) return null;
  await assertOk(res);
  const raw = (await res.json()) as {
    name: string;
    fields?: Record<string, FirestoreValue>;
    createTime?: string;
    updateTime?: string;
  };
  return {
    id: docIdFromName(raw.name),
    path: raw.name,
    data: fromFirestoreFields<T>(raw.fields),
    createTime: raw.createTime,
    updateTime: raw.updateTime,
  };
}

export async function batchGetFirestoreDocs<T = Record<string, unknown>>(
  collection: string,
  ids: string[],
  selectFields?: string[],
): Promise<Map<string, FirestoreDocument<T>>> {
  const uniqueIds = Array.from(new Set(ids.filter(Boolean)));
  const result = new Map<string, FirestoreDocument<T>>();
  if (!uniqueIds.length) return result;

  const root = documentsRoot();
  for (let i = 0; i < uniqueIds.length; i += 100) {
    const chunk = uniqueIds.slice(i, i + 100);
    firestoreQuota.assertCan('read', chunk.length);
    const body: Record<string, unknown> = {
      documents: chunk.map((id) => `${root}/${collection}/${id}`),
    };
    if (selectFields?.length) {
      body.mask = { fieldPaths: selectFields };
    }
    const res = await firestoreFetch(`${apiBaseUrl()}:batchGet`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
    await assertOk(res);
    const rows = (await res.json()) as Array<{
      found?: {
        name: string;
        fields?: Record<string, FirestoreValue>;
        createTime?: string;
        updateTime?: string;
      };
      missing?: string;
    }>;
    // Firestore bills 1 read per found doc, or minimum 1 read for missing docs lookup
    const foundCount = rows.filter((r) => Boolean(r.found)).length;
    firestoreQuota.record('read', Math.max(1, foundCount));
    for (const row of rows) {
      if (!row.found) continue;
      const id = docIdFromName(row.found.name);
      result.set(id, {
        id,
        path: row.found.name,
        data: fromFirestoreFields<T>(row.found.fields),
        createTime: row.found.createTime,
        updateTime: row.found.updateTime,
      });
    }
  }
  return result;
}

export async function setFirestoreDoc(
  collection: string,
  id: string,
  data: Record<string, unknown>,
): Promise<void> {
  firestoreQuota.assertCan('write', 1);
  const res = await firestoreFetch(`${apiBaseUrl()}/${encodeDocPath(collection, id)}`, {
    method: 'PATCH',
    body: JSON.stringify({ fields: toFirestoreFields(data) }),
  });
  await assertOk(res);
  firestoreQuota.record('write', 1);
}

export async function updateFirestoreDoc(
  collection: string,
  id: string,
  patch: Record<string, unknown>,
): Promise<void> {
  const keys = Object.keys(patch).filter((k) => patch[k] !== undefined);
  if (!keys.length) return;
  firestoreQuota.assertCan('write', 1);
  const maskParams = keys.map((k) => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join('&');
  const res = await firestoreFetch(`${apiBaseUrl()}/${encodeDocPath(collection, id)}?${maskParams}`, {
    method: 'PATCH',
    body: JSON.stringify({ fields: toFirestoreFields(patch) }),
  });
  await assertOk(res);
  firestoreQuota.record('write', 1);
}

export async function deleteFirestoreDoc(collection: string, id: string): Promise<void> {
  firestoreQuota.assertCan('delete', 1);
  const res = await firestoreFetch(`${apiBaseUrl()}/${encodeDocPath(collection, id)}`, {
    method: 'DELETE',
  });
  if (res.status !== 404) await assertOk(res);
  firestoreQuota.record('delete', 1);
}

export async function commitFirestoreWrites(ops: FirestoreWriteOp[]): Promise<number> {
  if (!ops.length) return 0;
  const root = documentsRoot();
  let committed = 0;

  for (let i = 0; i < ops.length; i += 400) {
    const chunk = ops.slice(i, i + 400);
    const writeCount = chunk.filter((o) => o.type !== 'delete').length;
    const deleteCount = chunk.filter((o) => o.type === 'delete').length;
    firestoreQuota.assertCan('write', writeCount);
    firestoreQuota.assertCan('delete', deleteCount);

    const writes = chunk.map((op) => {
      const name = `${root}/${op.collection}/${op.id}`;
      if (op.type === 'delete') {
        return { delete: name };
      }
      const base: Record<string, unknown> = {
        update: {
          name,
          fields: toFirestoreFields(op.data ?? {}),
        },
      };
      if (op.type === 'update') {
        const fields = op.updateFields ?? Object.keys(op.data ?? {}).filter((k) => op.data?.[k] !== undefined);
        base.updateMask = { fieldPaths: fields };
      }
      return base;
    });

    const res = await firestoreFetch(`${apiBaseUrl()}:commit`, {
      method: 'POST',
      body: JSON.stringify({ writes }),
    });
    await assertOk(res);
    firestoreQuota.record('write', writeCount);
    firestoreQuota.record('delete', deleteCount);
    if (quotaFlushHook && (writeCount > 0 || deleteCount > 0)) {
      await quotaFlushHook().catch(() => {});
    }
    committed += chunk.length;
  }
  return committed;
}

export function computeQueryPreflightReads(
  structuredQuery: Record<string, unknown>,
  estimatedMaxReads = 25,
): number {
  const rawLimit = structuredQuery.limit;
  const limitNum =
    typeof rawLimit === 'number' && Number.isFinite(rawLimit) && rawLimit > 0
      ? Math.floor(rawLimit)
      : rawLimit && typeof rawLimit === 'object' && 'value' in rawLimit
        ? Math.max(0, Number((rawLimit as { value?: unknown }).value) || 0)
        : 0;
  return Math.max(1, Math.floor(estimatedMaxReads) || 1, limitNum);
}

const inflightQueries = new Map<string, Promise<FirestoreDocument<unknown>[]>>();

export async function runFirestoreQuery<T = Record<string, unknown>>(
  structuredQuery: Record<string, unknown>,
  estimatedMaxReads = 25,
): Promise<FirestoreDocument<T>[]> {
  const preflightReads = computeQueryPreflightReads(structuredQuery, estimatedMaxReads);
  firestoreQuota.assertCan('read', preflightReads);

  const queryKey = JSON.stringify(structuredQuery);
  const existing = inflightQueries.get(queryKey);
  if (existing) {
    firestoreQuota.recordOp('runQuery_dedup_hit', 1);
    return (await existing) as FirestoreDocument<T>[];
  }

  const run = (async (): Promise<FirestoreDocument<unknown>[]> => {
    const res = await firestoreFetch(`${apiBaseUrl()}:runQuery`, {
      method: 'POST',
      body: JSON.stringify({ structuredQuery }),
    });
    await assertOk(res);
    const rows = (await res.json()) as Array<{
      document?: {
        name: string;
        fields?: Record<string, FirestoreValue>;
        createTime?: string;
        updateTime?: string;
      };
    }>;
    const docs: FirestoreDocument<unknown>[] = [];
    for (const row of rows) {
      if (!row.document) continue;
      docs.push({
        id: docIdFromName(row.document.name),
        path: row.document.name,
        data: fromFirestoreFields<unknown>(row.document.fields),
        createTime: row.document.createTime,
        updateTime: row.document.updateTime,
      });
    }
    const billed = Math.max(1, docs.length);
    firestoreQuota.record('read', billed);
    firestoreQuota.recordOp('runQuery', billed);
    return docs;
  })();

  inflightQueries.set(queryKey, run);
  try {
    return (await run) as FirestoreDocument<T>[];
  } finally {
    inflightQueries.delete(queryKey);
  }
}

export async function countFirestoreQuery(structuredQuery: Record<string, unknown>): Promise<number> {
  // Firestore bills 1 read per 1,000 index entries scanned (minimum 1 read).
  firestoreQuota.assertCan('read', 1);
  const res = await firestoreFetch(`${apiBaseUrl()}:runAggregationQuery`, {
    method: 'POST',
    body: JSON.stringify({
      structuredAggregationQuery: {
        structuredQuery,
        aggregations: [{ alias: 'total', count: {} }],
      },
    }),
  });
  await assertOk(res);
  const rows = (await res.json()) as Array<{
    result?: { aggregateFields?: { total?: FirestoreValue } };
  }>;
  const totalVal = rows[0]?.result?.aggregateFields?.total;
  const count = Number(fromFirestoreValue(totalVal) ?? 0);
  firestoreQuota.record('read', Math.max(1, Math.ceil(count / 1000)));
  return Number.isFinite(count) ? count : 0;
}

export async function probeFirestoreConnection(): Promise<{
  ok: boolean;
  status: number;
  message: string;
  projectId: string | null;
  databaseId: string;
}> {
  const projectId = getFirebaseProjectId();
  const databaseId = getFirestoreDatabaseId();
  if (!isFirestoreConfigured()) {
    return { ok: false, status: 503, message: 'Firebase service account not configured', projectId, databaseId };
  }
  try {
    const token = await getAccessToken();
    const res = await fetch(
      `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId!)}/databases/${encodeURIComponent(databaseId)}`,
      {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (res.ok) {
      return { ok: true, status: res.status, message: 'Connected', projectId, databaseId };
    }
    const text = await res.text();
    let message = `HTTP ${res.status}`;
    try {
      message = (JSON.parse(text) as { error?: { message?: string } }).error?.message || message;
    } catch {
      // ignore
    }
    return { ok: false, status: res.status, message, projectId, databaseId };
  } catch (err) {
    return {
      ok: false,
      status: 503,
      message: err instanceof Error ? err.message : String(err),
      projectId,
      databaseId,
    };
  }
}

export function getPacificDayKey(now = new Date()): string {
  return pacificDayKey(now);
}
