import { getSupabaseClient, isSupabaseConfigured } from './supabase';

const configured = (import.meta.env.VITE_API_BASE_URL || '').trim();
const local = (value: string) => /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/i.test(value);
const hosted = import.meta.env.PROD && !local(window.location.origin);
export const API_BASE_URL = (hosted && (!configured || local(configured))
  ? window.location.origin
  : configured || 'http://localhost:5000').replace(
  /\/+$/,
  '',
);

export interface AdminUser {
  id: string;
  email: string | null;
  role: 'admin' | 'candidate';
  fullName: string | null;
}

export interface AdminOverview {
  totalUsers: number | null;
  devices?: number;
  pushEnabled?: boolean;
  email?: { state: string; reason?: string | null };
  totalJobs: number;
  totalCompanies: number;
  activeSources: number;
  lastScanAt: string | null;
  ai?: { name: string; state: string; model: string; lastResult: string; retrySeconds: number }[];
  uptimeSeconds?: number;
  serviceRoleConfigured: boolean;
}

export interface ProfileRow {
  id: string;
  email: string | null;
  full_name: string | null;
  role: 'admin' | 'candidate';
  created_at: string;
  updated_at: string;
}

export interface JobSourceRow {
  id: string;
  name: string;
  kind: string;
  enabled: boolean;
  requires_key: boolean;
  config: Record<string, unknown>;
  last_scan_at: string | null;
  last_status: string | null;
  last_error: string | null;
}

export interface ScanRunRow {
  id: string;
  source_id: string | null;
  status: string;
  jobs_fetched: number;
  jobs_inserted: number;
  jobs_updated: number;
  jobs_expired: number;
  meta?: {
    pages?: number;
    duplicates?: number;
    rejectedUrls?: number;
    invalidRows?: number;
    rawRows?: number;
    durationMs?: number;
    rejectionReasons?: Record<string, number>;
  };
  error_count: number;
  started_at: string;
  finished_at: string | null;
}

export interface ScanErrorRow {
  id: string;
  scan_run_id: string | null;
  source_id: string | null;
  stage: string;
  message: string;
  created_at: string;
}

export interface AdminJobRow {
  salary_text?:string|null;
  id: string;
  title: string;
  company_name: string;
  location: string | null;
  remote: boolean;
  source_id: string | null;
  sources: Array<{ sourceId?: string; applyUrl?: string }>;
  status: 'published' | 'expired' | 'hidden' | 'draft';
  posted_at: string | null;
  expires_at: string | null;
  apply_url: string;
}

export class AdminDenied extends Error {}
export async function fetchJson<T>(
  path: string,
  options?: { method?: string; body?: unknown; accessToken?: string },
): Promise<T> {
  let token = options?.accessToken;
  if (!token && isSupabaseConfigured) {
    const { data } = await getSupabaseClient().auth.getSession();
    token = data.session?.access_token;
  }

  if (!/^https:\/\//i.test(API_BASE_URL) && (hosted || !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(API_BASE_URL)))
    throw Error('Admin API requires HTTPS');
  const res = await fetch(`${API_BASE_URL}${path}`, {
    method: options?.method ?? 'GET',
    redirect: 'error',
    signal: AbortSignal.timeout(options?.method && options.method !== 'GET' ? 60000 : 20000),
    headers: {
      Accept: 'application/json',
      ...(options?.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: options?.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  if (res.status === 401 || res.status === 403)
    throw new AdminDenied(res.status === 403 ? 'Admin access required.' : 'Session expired. Sign in again.');
  if (res.status === 204) return undefined as T;
  const body = (await res.json().catch(() => {
    throw Error('Admin API returned an unreadable response (' + res.status + '). Verify the API endpoint.');
  })) as { error?: string } & T;
  if (!body || typeof body !== 'object') throw Error('Invalid admin API response');
  if (!res.ok) {
    throw new Error(body.error || `Request failed (${res.status})`);
  }
  return body;
}

export interface CatalogSourceRow {
  id: string;
  name: string;
  kind: string;
  group: string;
  requiresKey: boolean;
  envConfigured?: boolean;
  available?: boolean;
  blocker?: string | null;
  envKeys?: string[];
  integrationStatus:
    | 'implemented_verified'
    | 'implemented_unverified'
    | 'requires_key'
    | 'restricted_or_partner'
    | 'catalogued';
  permitsAutomatedFetch: string;
  accessNote: string;
}

export interface Control {
  phase: string;
  enabled: boolean;
  minutes: number;
  completed: number;
  total: number;
  current_source: string | null;
  failed: string[];
  stop_requested: boolean;
  next_at: string;
}
export interface HireDoorScanState {
  status: 'idle' | 'running' | 'stopped' | 'completed' | 'failed';
  isActive: boolean;
  scanRunId: string | null;
  category: 'Tech' | 'Non-Tech' | 'both';
  mode: 'incremental' | 'full' | 'pages';
  startedAt: string | null;
  endedAt: string | null;
  currentStep: string;
  message: string;
  currentCategory: 'Tech' | 'Non-Tech' | null;
  currentPage: number;
  totalPagesScanned: number;
  maxPages: number;
  newUrlsFound: number;
  totalToScrape: number;
  processedCount: number;
  savedCount: number;
  updatedCount: number;
  duplicateCount: number;
  skippedNoApplyCount: number;
  officialUrlsCount?: number;
  linkedinFallbackCount?: number;
  queuedUnresolvedCount?: number;
  errorsCount: number;
  durationMs: number;
  jobsPerMinute: number;
  stoppedAtDuplicate: boolean;
  canResume: boolean;
  remainingCount: number;
  lastError: string | null;
  interrupted?: boolean;
  lastHeartbeatAt?: string | null;
  recentSaves?: Array<{
    title: string;
    companyName: string;
    applyUrl: string;
    destinationType: 'official' | 'linkedin' | 'contact';
    applyChannelLabel: string;
    persistedAt: string;
  }>;
}

export interface HireDoorStatus {
  sourceId: string;
  baseUrl: string;
  authorized?: boolean;
  unavailable?: boolean;
  credentialsConfigured: boolean;
  accountMasked: string | null;
  publishedJobs: number;
  config?: {
    maxJobsPerScan: number;
    maxPages: number;
    batchSize: number;
    dailyEnabled: boolean;
    intervalMinutes: number;
  };
  dailySchedulerEnabled?: boolean;
  nextDailyRunAt?: string | null;
  state: HireDoorScanState;
}

export interface ExpiryWorkerStatus {
  active: boolean;
  running: boolean;
  intervalMinutes: number;
  lastRunAt: string | null;
  lastExpiredCount: number;
  totalExpiredCount: number;
  lastError: string | null;
}

export interface CronScheduleRow {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  schedule_kind: 'daily_ist' | 'interval';
  hour_ist: number | null;
  minute_ist: number | null;
  interval_minutes: number | null;
  next_run_at: string;
  last_run_at: string | null;
  last_finished_at: string | null;
  last_status: 'idle' | 'running' | 'completed' | 'partial' | 'failed' | 'skipped';
  last_summary: string | null;
  last_error: string | null;
  lock_owner: string | null;
  lease_until: string | null;
}

export interface CronExecutionRow {
  id: string;
  schedule_id: string;
  trigger_type: 'scheduled' | 'manual';
  status: 'running' | 'completed' | 'partial' | 'failed' | 'skipped';
  worker_id: string;
  jobs_processed: number;
  jobs_inserted: number;
  jobs_updated: number;
  jobs_expired: number;
  error_count: number;
  summary: string | null;
  error_message: string | null;
  started_at: string;
  finished_at: string | null;
}

export interface ScanLogEntry {
  id: number;
  timestamp: string;
  sourceId: string;
  sourceName: string;
  scanRunId: string | null;
  level: 'info' | 'warn' | 'error';
  message: string;
}

export interface Ticket {
  id: string;
  subject: string;
  body: string;
  category: string;
  status: string;
  priority: string;
  job_id: string | null;
  created_at: string;
  support_replies: { id: string; body: string; created_at: string }[];
}
export const adminApi = {
  tickets: (status: string, offset: number) =>
    fetchJson<{ items: Ticket[] }>(
      '/api/v1/admin/support?status=' + encodeURIComponent(status) + '&offset=' + offset,
    ),
  ticketUpdate: (id: string, status: string, priority: string) =>
    fetchJson('/api/v1/admin/support/' + id, { method: 'PATCH', body: { status, priority } }),
  reply: (id: string, body: string, key: string) =>
    fetchJson('/api/v1/admin/support/' + id + '/reply', { method: 'POST', body: { body, id: key } }),
  mail: () =>
    fetchJson<{
      state: string;
      queueAvailable: boolean;
      reason?: string | null;
      items: {
        id: string;
        status: string;
        kind: string;
        attempts: number;
        updated_at: string;
        last_error: string | null;
      }[];
    }>('/api/v1/admin/email'),
  verifyMail: () => fetchJson<{ state: string }>('/api/v1/admin/email/verify', { method: 'POST' }),
  delivery: () => fetchJson<{ counts: Record<string, number> }>('/api/v1/admin/delivery'),
  control: () => fetchJson<Control>('/api/v1/admin/scans/control'),
  command: (cmd: 'stop' | 'retry') => fetchJson<Control>('/api/v1/admin/scans/' + cmd, { method: 'POST' }),
  schedule: (enabled: boolean, minutes: number) =>
    fetchJson<Control>('/api/v1/admin/scans/schedule', { method: 'PUT', body: { enabled, minutes } }),
  credentials: (id: string, values: Record<string, string>) =>
    fetchJson('/api/v1/admin/sources/' + encodeURIComponent(id) + '/credentials', {
      method: 'PUT',
      body: values,
    }),
  events: () =>
    fetchJson<{
      items: {
        id: number;
        actor: string;
        target: string;
        action: string;
        created_at: string;
        outcome: number;
      }[];
    }>('/api/v1/admin/events'),
  access: (id: string, suspend: boolean) =>
    fetchJson('/api/v1/admin/users/' + id + '/access', { method: 'PATCH', body: { suspend } }),
  verify: () =>
    fetchJson<{ summary: { liveOk: number; totalChecked: number } }>('/api/v1/admin/scans/revalidate', {
      method: 'POST',
    }),
  getMe: (accessToken?: string) => fetchJson<{ user: AdminUser }>('/api/v1/admin/me', { accessToken }),
  getOverview: () => fetchJson<AdminOverview>('/api/v1/admin/overview'),
  getUsers: (offset = 0,q='') => fetchJson<{ items: ProfileRow[] }>('/api/v1/admin/users?offset=' + offset+'&q='+encodeURIComponent(q)),
  getCatalog: () =>
    fetchJson<{ total: number; counts: Record<string, number>; items: CatalogSourceRow[] }>(
      '/api/v1/admin/catalog',
    ),
  getSources: () => fetchJson<{ items: JobSourceRow[] }>('/api/v1/admin/sources'),
  updateSource: (sourceId: string, payload: { enabled?: boolean; config?: Record<string, unknown> }) =>
    fetchJson<{ item: JobSourceRow }>(`/api/v1/admin/sources/${encodeURIComponent(sourceId)}`, {
      method: 'PATCH',
      body: payload,
    }),
  getScans: () => fetchJson<{ runs: ScanRunRow[]; errors: ScanErrorRow[] }>('/api/v1/admin/scans'),
  linkedinStatus: () =>
    fetchJson<{
      sourceId: string;
      status: string;
      authorized: boolean;
      missingRequirements: string[];
      publishedOfficialJobs: number;
      blocker: string | null;
    }>('/api/v1/admin/linkedin/status'),
  linkedinDiscover: (keywords = 'Software Engineer', location = 'India') =>
    fetchJson<{ discovered: number; matched: number; unresolved: number; blocked: boolean; blockerReason: string | null }>(
      '/api/v1/admin/linkedin/discover',
      { method: 'POST', body: { keywords, location } },
    ),
  hireDoorStatus: () => fetchJson<HireDoorStatus>('/api/v1/admin/hiredoor/status'),
  discoveryQueueStatus: () =>
    fetchJson<{
      total: number;
      pending: number;
      exhausted: number;
      bySource: Record<string, number>;
      lastRecovery: { ranAt: string; checked: number; recovered: number; rescheduled: number; errors: number } | null;
    }>('/api/v1/admin/discovery-queue/status'),
  discoveryQueueRecover: (payload?: { sourceId?: string; limit?: number; force?: boolean }) =>
    fetchJson<{ ranAt: string; checked: number; recovered: number; inserted: number; updated: number; rescheduled: number; errors: number }>(
      '/api/v1/admin/discovery-queue/recover',
      { method: 'POST', body: payload ?? { limit: 10, force: true } },
    ),
  hireDoorStart: (payload: {
    category: 'Tech' | 'Non-Tech' | 'both';
    mode: 'incremental' | 'full' | 'pages';
    limit?: number;
    maxPages?: number;
    pages?: number[];
  }) => fetchJson<{ state: HireDoorScanState }>('/api/v1/admin/hiredoor/start', { method: 'POST', body: payload }),
  hireDoorStop: () => fetchJson<{ state: HireDoorScanState }>('/api/v1/admin/hiredoor/stop', { method: 'POST' }),
  hireDoorResume: () => fetchJson<{ state: HireDoorScanState }>('/api/v1/admin/hiredoor/resume', { method: 'POST' }),
  autoLogoStatus: () =>
    fetchJson<{
      state: {
        running: boolean;
        cancelRequested: boolean;
        startedAt: string | null;
        finishedAt: string | null;
        scanned: number;
        updated: number;
        skippedNoDomain: number;
        failed: number;
        lastError: string | null;
        lastSamples: Array<{ name: string; domain: string; logoSource: string }>;
      };
    }>('/api/v1/admin/logos/status'),
  autoLogoStart: (payload: { batchSize?: number; maxCompanies?: number }) =>
    fetchJson<{
      started: boolean;
      reason?: string;
      state?: Record<string, unknown>;
      status: {
        running: boolean;
        cancelRequested: boolean;
        startedAt: string | null;
        finishedAt: string | null;
        scanned: number;
        updated: number;
        skippedNoDomain: number;
        failed: number;
        lastError: string | null;
        lastSamples: Array<{ name: string; domain: string; logoSource: string }>;
      };
    }>('/api/v1/admin/logos/start', { method: 'POST', body: payload }),
  autoLogoStop: () =>
    fetchJson<{
      stopped: boolean;
      status: {
        running: boolean;
        cancelRequested: boolean;
        startedAt: string | null;
        finishedAt: string | null;
        scanned: number;
        updated: number;
        skippedNoDomain: number;
        failed: number;
        lastError: string | null;
        lastSamples: Array<{ name: string; domain: string; logoSource: string }>;
      };
    }>('/api/v1/admin/logos/stop', { method: 'POST' }),
  cronList: () =>
    fetchJson<{
      schedules: CronScheduleRow[];
      executions: CronExecutionRow[];
      expiryWorker?: ExpiryWorkerStatus;
      workerId: string;
      schedulerRunning: boolean;
    }>('/api/v1/admin/cron'),
  cronUpdate: (
    id: string,
    patch: {
      enabled?: boolean;
      schedule_kind?: 'daily_ist' | 'interval';
      hour_ist?: number | null;
      minute_ist?: number | null;
      interval_minutes?: number | null;
    },
  ) => fetchJson<{ schedule: CronScheduleRow }>(`/api/v1/admin/cron/${encodeURIComponent(id)}`, { method: 'PATCH', body: patch }),
  cronRunNow: (id: string) =>
    fetchJson<{ started: boolean; message: string }>(`/api/v1/admin/cron/${encodeURIComponent(id)}/run`, {
      method: 'POST',
    }),
  getScanLogs: (params?: { sourceId?: string; sinceId?: number; limit?: number }) => {
    const qs = new URLSearchParams();
    if (params?.sourceId) qs.set('sourceId', params.sourceId);
    if (params?.sinceId) qs.set('sinceId', String(params.sinceId));
    if (params?.limit) qs.set('limit', String(params.limit));
    return fetchJson<{ items: ScanLogEntry[]; lastId: number }>(
      `/api/v1/admin/scans/logs${qs.toString() ? `?${qs.toString()}` : ''}`,
    );
  },
  startScan: (sourceId?: string) =>
    fetchJson<Control>('/api/v1/admin/scans/start', {
      method: 'POST',
      body: sourceId ? { sourceId } : {},
    }),
  runExpirySweep: () => fetchJson<{ expired: number }>('/api/v1/admin/scans/expire', { method: 'POST' }),
  getJobs: (params?: { offset?: number; status?: string; q?: string }) => {
    const qs = new URLSearchParams();
    if (params?.offset) qs.set('offset', String(params.offset));
    if (params?.status) qs.set('status', params.status);
    if (params?.q) qs.set('q', params.q);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return fetchJson<{ items: AdminJobRow[] }>(`/api/v1/admin/jobs${suffix}`);
  },
  updateJobStatus: (jobId: string, status: AdminJobRow['status']) =>
    fetchJson<{ item: { id: string; title: string; status: string } }>(
      `/api/v1/admin/jobs/${encodeURIComponent(jobId)}/status`,
      { method: 'PATCH', body: { status } },
    ),
};

export interface FirestoreDiscoveryStatus {
  catalogProvider: string;
  ingestionProvider: string;
  firestoreConfigured: boolean;
  firestoreQuota: {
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
  };
  persistedQuota?: {
    day_pt: string;
    reads: number;
    writes: number;
    deletes: number;
    updated_at: string | null;
  } | null;
  durableSpillQueue?: {
    pending: number;
    processing: number;
    done: number;
    dead_letter: number;
    total: number;
  };
  recentScanSummary?: {
    windowHours: number;
    runsCount: number;
    failedRuns: number;
    jobsFetched: number;
    jobsInserted: number;
    jobsUpdated: number;
    jobsQueuedPending: number;
  };
  catalogStats: {
    total_jobs: number;
    published_jobs: number;
    expired_jobs: number;
    hidden_jobs: number;
    total_companies: number;
    total_sources: number;
  } | null;
  migrationCheckpoint: {
    status: string;
    total_migrated: number;
    pending_count: number;
    last_error: string | null;
  } | null;
  catalogParity?: {
    checkedAt: string;
    parityVerified: boolean;
    readyForAutoCutover: boolean;
    reasons: string[];
    migrationStatus: string | null;
    pendingJobs: number;
  } | null;
  externalSpillQueueCount: number;
  discoveryQueue: {
    totalQueued: number;
    pending: number;
    resolved: number;
    exhausted: number;
    activeCooldowns: number;
    cacheEntries: number;
  };
}

export function fetchFirestoreDiscoveryStatus(): Promise<FirestoreDiscoveryStatus> {
  return fetchJson<FirestoreDiscoveryStatus>('/api/v1/admin/discovery/firestore-status');
}
