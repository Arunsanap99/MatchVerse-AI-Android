import { isFirestoreConfigured } from '../../lib/firestore.js';
import { listFirestoreJobs } from '../catalog/catalogProvider.js';
import { getPersistentRecentFirebaseJobs } from '../catalog/persistentCatalogCache.js';
import { getSupabaseAdminClient } from '../../lib/supabase.js';

export interface PushDispatchInput {
  userId: string;
  title: string;
  body: string;
  kind: 'job_match' | 'interview' | 'application' | 'system';
  jobId?: string;
  dedupKey?: string;
}

const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';

export async function createNotificationAndPush(input: PushDispatchInput): Promise<{
  stored: boolean;
  pushed: number;
  skippedDuplicate: boolean;
}> {
  const admin = getSupabaseAdminClient();
  if (!admin) {
    throw new Error('SUPABASE_SERVICE_ROLE_KEY is required to dispatch notifications.');
  }

  // Deduplicate by dedup_key if provided
  const { error: insErr } = await admin.from('notifications').insert({
    user_id: input.userId,
    title: input.title,
    body: input.body,
    kind: input.kind,
    job_id: input.jobId ?? null,
    dedup_key: input.dedupKey ?? null,
    read: false,
  });

  if (insErr) {
    if (insErr.code === '23505') {
      return { stored: false, pushed: 0, skippedDuplicate: true };
    }
    throw new Error(insErr.message);
  }

  // The database trigger enqueues each device once in the notification transaction.
  return { stored: true, pushed: 0, skippedDuplicate: false };
}
import { scoreJobMatch, eligible } from '../matching/matchingEngine.js';
export async function reminders(now = new Date()) {
  const db = getSupabaseAdminClient()!;
  const { data, error } = await db
    .from('interviews')
    .select('id,user_id,scheduled_at,company_name,role_title')
    .in('status', ['scheduled', 'rescheduled'])
    .eq('reminder_sent', false)
    .gt('scheduled_at', now.toISOString())
    .lte('scheduled_at', new Date(+now + 3600000).toISOString())
    .limit(100);
  if (error) throw error;
  for (const i of data || []) {
    const p = await db
      .from('candidate_preferences')
      .select('interview_reminders_enabled')
      .eq('user_id', i.user_id)
      .maybeSingle();
    if (p.error || p.data?.interview_reminders_enabled === false) continue;
    await createNotificationAndPush({
      userId: i.user_id,
      title: 'Interview in the next hour',
      body: i.role_title + ' - ' + i.company_name,
      kind: 'interview',
      dedupKey: ['interview', i.user_id, i.id, i.scheduled_at].join(':'),
    });
    await db
      .from('interviews')
      .update({ reminder_sent: true })
      .eq('id', i.id)
      .eq('scheduled_at', i.scheduled_at);
  }
}
export async function deadlines(now = new Date()) {
  const db = getSupabaseAdminClient()!;
  const until = new Date(+now + 86400000).toISOString();
  for (let start = 0; ; start += 100) {
    const r = await db
      .from('saved_jobs')
      .select('user_id,job_id,jobs!inner(title,expires_at)')
      .eq('jobs.status', 'published')
      .gt('jobs.expires_at', now.toISOString())
      .lte('jobs.expires_at', until)
      .order('id')
      .range(start, start + 99);
    if (r.error) throw r.error;
    if (!r.data.length) break;
    const users = Array.from(new Set(r.data.map((x) => x.user_id)));
    const p = await db
      .from('candidate_preferences')
      .select('user_id')
      .in('user_id', users)
      .eq('deadline_alerts', false);
    if (p.error) throw p.error;
    const off = new Set(p.data.map((x) => x.user_id));
    for (const row of r.data) {
      const job = (Array.isArray(row.jobs) ? row.jobs[0] : row.jobs) as { title: string; expires_at: string };
      if (!job || off.has(row.user_id)) continue;
      await createNotificationAndPush({
        userId: row.user_id,
        jobId: row.job_id,
        kind: 'system',
        title: 'Saved job closes within 24 hours',
        body: job.title,
        dedupKey: ['deadline', row.user_id, row.job_id, job.expires_at].join(':'),
      });
    }
    if (r.data.length < 100) break;
  }
}
interface AlertJobRow {
  id: string;
  title: string;
  company_name: string;
  skills: string[];
  location: string | null;
  remote: boolean;
  description_text: string | null;
  min_years: number | null;
}

async function loadRecentAlertJobs(now: Date): Promise<AlertJobRow[]> {
  const since = new Date(now.getTime() - 86400000).toISOString();
  const byId = new Map<string, AlertJobRow>();

  // 1. Firebase Firestore primary (quota-aware bounded read)
  if (isFirestoreConfigured()) {
    try {
      const fb = await listFirestoreJobs({
        market: 'india',
        postedWithinDays: 1,
        page: 1,
        limit: 50,
      });
      for (const j of fb.items) {
        if (j.status !== 'published') continue;
        byId.set(j.id, {
          id: j.id,
          title: j.title,
          company_name: j.company_name,
          skills: Array.isArray(j.skills) ? j.skills : [],
          location: j.location,
          remote: Boolean(j.remote),
          description_text: j.description_text,
          min_years: j.min_years,
        });
      }
    } catch (err) {
      console.warn('[pushSender.jobAlerts] Firestore read skipped:', err instanceof Error ? err.message : String(err));
    }
  }

  // 2. Supabase fallback/merge (single bounded page to prevent timeout storms)
  const db = getSupabaseAdminClient();
  if (db) {
    const res = await db
      .from('jobs')
      .select('id,title,company_name,skills,location,remote,description_text,min_years')
      .eq('status', 'published')
      .gte('created_at', since)
      .lte('created_at', now.toISOString())
      .or('expires_at.is.null,expires_at.gt.' + now.toISOString())
      .order('id')
      .limit(200);
    if (!res.error) {
      for (const row of res.data ?? []) {
        if (!byId.has(String(row.id))) {
          byId.set(String(row.id), row as AlertJobRow);
        }
      }
    } else if (byId.size === 0) {
      throw res.error;
    }
  }

  return Array.from(byId.values());
}

export async function jobAlerts() {
  const db = getSupabaseAdminClient()!;
  const now = new Date();
  const jobs = await loadRecentAlertJobs(now);
  if (!jobs.length) return;
  for (let offset = 0; ; offset += 50) {
    const prefs = await db
      .from('candidate_preferences')
      .select('*')
      .eq('job_alerts_enabled', true)
      .order('user_id')
      .range(offset, offset + 49);
    if (prefs.error) throw prefs.error;
    if (!prefs.data.length) break;
    const profiles = await db
      .from('current_analysis')
      .select('user_id,parsed_data')
      .in(
        'user_id',
        prefs.data.map((p) => p.user_id),
      );
    if (profiles.error) throw profiles.error;
    for (const p of prefs.data) {
      const profile = profiles.data.find((x) => x.user_id === p.user_id)?.parsed_data;
      if (profile?.validated !== true || profile.analyzed !== true || !profile?.skills?.length) continue;
      const candidate = {
        skills: profile.skills,
        experienceYears: Number(profile.experienceYears) || 0,
        preferredLocations: p.preferred_locations,
        targetRoles: p.target_roles,
        remoteOnly: p.remote_only,
      };
      const ranked = jobs
        .filter((x) =>
          eligible(
            candidate.experienceYears,
            p.remote_only,
            x.remote,
            x.description_text || '',
            x.title,
            profile.education || [],
            x.min_years || 0,
          ),
        )
        .map((x) => ({
          job: x,
          match: scoreJobMatch(candidate, {
            ...x,
            companyName: x.company_name,
            descriptionText: x.description_text,
          }),
        }))
        .sort((a, b) => b.match.score - a.match.score);
      const previous = await db
        .from('notifications')
        .select('job_id')
        .eq('user_id', p.user_id)
        .eq('kind', 'job_match')
        .gte('created_at', new Date(Date.now() - 86400000).toISOString());
      if (previous.error || previous.data.length >= 3) continue;
      const top = ranked.find((x) => !previous.data.some((y) => y.job_id === x.job.id));
      if (top && top.match.score >= p.minimum_score)
        await createNotificationAndPush({
          userId: p.user_id,
          jobId: top.job.id,
          kind: 'job_match',
          title: top.match.score + '% match - ' + top.job.title,
          body: top.job.company_name,
          dedupKey: ['job', p.user_id, top.job.id].join(':'),
        });
    }
  }
}
export async function drain() {
  const db = getSupabaseAdminClient()!;
  const queue = await db
    .from('push_queue')
    .select('*,notifications(*),user_devices(*)')
    .is('finished_at', null)
    .lte('next_try', new Date().toISOString())
    .order('next_try')
    .limit(25);
  if (queue.error) throw queue.error;
  for (const item of queue.data) {
    const n = item.notifications,
      d = item.user_devices;
    const claim = await db
      .from('push_queue')
      .update({
        attempts: item.attempts + 1,
        next_try: new Date(Date.now() + Math.min(3600, 120 * 2 ** item.attempts) * 1000).toISOString(),
      })
      .eq('notification_id', item.notification_id)
      .eq('device_id', item.device_id)
      .eq('attempts', item.attempts)
      .is('finished_at', null)
      .select('attempts')
      .maybeSingle();
    if (!claim.data) continue;
    const finish = async (ticket: string) => {
      const result = await db
        .from('push_queue')
        .update({ ticket, finished_at: new Date().toISOString() })
        .eq('notification_id', item.notification_id)
        .eq('device_id', item.device_id);
      if (result.error) throw result.error;
    };
    if (
      !d?.enabled ||
      !n ||
      n.user_id !== d.user_id ||
      !/^Expo(nent)?PushToken\[[a-zA-Z0-9_-]+\]$/.test(d.push_token)
    ) {
      await finish('skipped');
      continue;
    }
    const p = await db.from('candidate_preferences').select('*').eq('user_id', n.user_id).maybeSingle();
    if (p.error) {
      if (item.attempts >= 4) await finish('failed');
      continue;
    }
    if (
      (n.kind === 'job_match' && !p.data?.job_alerts_enabled) ||
      (n.dedup_key?.startsWith('announcement:') && p.data?.announcements === false) ||
      (n.dedup_key?.startsWith('latest:') && !p.data?.latest_hiring) ||
      (n.dedup_key?.startsWith('followup:')
        ? !p.data?.follow_up_alerts
        : n.kind === 'application' && p.data?.application_alerts === false) ||
      (n.kind === 'system' && n.dedup_key?.startsWith('deadline:') && p.data?.deadline_alerts === false) ||
      (n.kind === 'interview' && p.data?.interview_reminders_enabled === false)
    ) {
      await finish('disabled');
      continue;
    }
    try {
      const r = await fetch(EXPO_PUSH_URL, {
        method: 'POST',
        headers: expoHeaders(),
        body: JSON.stringify([
          {
            to: d.push_token,
            channelId: 'default',
            title: n.title,
            body: n.body,
            sound: 'default',
            data: n.dedup_key?.startsWith('app_update:')
              ? {
                  kind: 'app_update',
                  releaseCode: Number(n.dedup_key.split(':')[2]) || undefined,
                  url: '/app-update',
                }
              : { kind: n.kind, jobId: n.job_id },
          },
        ]),
        signal: AbortSignal.timeout(10000),
      });
      const ticket = r.ok
        ? ((await r.json()) as { data?: { status: string; id: string; details?: { error: string } }[] })
            .data?.[0]
        : null;
      if (ticket?.status === 'ok' && ticket.id) {
        await finish('pending:' + ticket.id);
        continue;
      }
      if (ticket?.details?.error === 'DeviceNotRegistered') {
        await db.from('user_devices').update({ enabled: false }).eq('id', d.id);
        await finish('unregistered');
        continue;
      }
    } catch {
      /* bounded retries via next_try */
    }
    if (item.attempts >= 4) await finish('failed');
  }
}
function expoHeaders(): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    ...(process.env.EXPO_ACCESS_TOKEN ? { Authorization: 'Bearer ' + process.env.EXPO_ACCESS_TOKEN } : {}),
  };
}
export async function checkReceipts() {
  const db = getSupabaseAdminClient()!;
  const result = await db
    .from('push_queue')
    .select('notification_id,device_id,ticket,finished_at')
    .like('ticket', 'pending:%')
    .lt('finished_at', new Date(Date.now() - 900000).toISOString())
    .order('finished_at')
    .limit(100);
  if (result.error) throw result.error;
  if (!result.data.length) return;
  const ids = result.data.map((r) => r.ticket.slice(8));
  const response = await fetch('https://exp.host/--/api/v2/push/getReceipts', {
    method: 'POST',
    headers: expoHeaders(),
    body: JSON.stringify({ ids }),
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw Error('Receipt service unavailable');
  const { data } = (await response.json()) as {
    data: Record<string, { status: string; details?: { error: string } }>;
  };
  for (const row of result.data) {
    const receipt = data?.[row.ticket.slice(8)];
    if (!receipt && Date.now() - Date.parse(row.finished_at) < 86400000) continue;
    const status = receipt?.status === 'ok' ? 'accepted' : receipt?.details?.error || 'unknown';
    if (status === 'DeviceNotRegistered')
      await db.from('user_devices').update({ enabled: false }).eq('id', row.device_id);
    await db
      .from('push_queue')
      .update({ ticket: status })
      .eq('notification_id', row.notification_id)
      .eq('device_id', row.device_id)
      .eq('ticket', row.ticket);
  }
}
export async function discoveryAlerts(now = new Date()) {
  const db = getSupabaseAdminClient()!;
  const since = new Date(now.getTime() - 86400000).toISOString();
  let latestJob: { id: string; title: string; company_name: string } | null = null;

  // 1. Firebase Firestore primary (India-first, 1 read cached)
  if (isFirestoreConfigured()) {
    try {
      const fb = await listFirestoreJobs({ market: 'india', postedWithinDays: 1, page: 1, limit: 1 });
      if (fb.items[0]) {
        latestJob = {
          id: fb.items[0].id,
          title: fb.items[0].title,
          company_name: fb.items[0].company_name,
        };
      }
    } catch (err) {
      console.warn('[pushSender.discoveryAlerts] Firestore read skipped:', err instanceof Error ? err.message : String(err));
    }
  }

  // 2. Durable persistent catalog cache fallback (instant, zero Supabase view load)
  if (!latestJob) {
    try {
      const cached = getPersistentRecentFirebaseJobs({ market: 'india' });
      const top = cached[0];
      if (top && top.id && top.title) {
        latestJob = {
          id: String(top.id),
          title: String(top.title),
          company_name: String(top.companyName ?? top.company_name ?? 'Employer'),
        };
      }
    } catch (err) {
      console.warn('[pushSender.discoveryAlerts] persistent cache read skipped:', err instanceof Error ? err.message : String(err));
    }
  }

  // 3. Supabase fallback when neither Firestore nor persistent cache has a recent job
  if (!latestJob) {
    const jobs = await db
      .from('active_listings')
      .select('id,title,company_name')
      .gte('created_at', since)
      .order('created_at', { ascending: false })
      .limit(1);
    if (!jobs.error && jobs.data?.[0]) {
      latestJob = jobs.data[0];
    } else if (jobs.error) {
      console.warn('[pushSender.discoveryAlerts] active_listings fallback skipped:', jobs.error.message);
    }
  }

  for (let offset = 0; ; offset += 100) {
    const prefs = await db
      .from('candidate_preferences')
      .select('user_id,latest_hiring,follow_up_alerts')
      .or('latest_hiring.eq.true,follow_up_alerts.eq.true')
      .order('user_id')
      .range(offset, offset + 99);
    if (prefs.error) throw prefs.error;
    for (const pref of prefs.data) {
      if (latestJob && pref.latest_hiring)
        await createNotificationAndPush({
          userId: pref.user_id,
          title: 'Latest hiring',
          body: latestJob.title + ' at ' + latestJob.company_name,
          jobId: latestJob.id,
          kind: 'system',
          dedupKey: 'latest:' + pref.user_id + ':' + now.toISOString().slice(0, 10),
        });
      if (!pref.follow_up_alerts) continue;
      const follow = await db
        .from('job_applications')
        .select('id,job_id')
        .eq('user_id', pref.user_id)
        .eq('status', 'applied')
        .lte('applied_at', new Date(now.getTime() - 7 * 86400000).toISOString())
        .gte('applied_at', new Date(now.getTime() - 8 * 86400000).toISOString());
      if (follow.error) throw follow.error;
      for (const a of follow.data)
        await createNotificationAndPush({
          userId: pref.user_id,
          title: 'Review your application',
          body: 'It has been a week. Check your email or the employer portal for updates.',
          kind: 'application',
          jobId: a.job_id,
          dedupKey: 'followup:' + a.id,
        });
    }
    if (prefs.data.length < 100) break;
  }
}
export async function runAlertStages(stages: Record<string, () => Promise<unknown>>) {
  const failed: string[] = [];
  for (const [name, run] of Object.entries(stages)) {
    try {
      await run();
    } catch (err) {
      failed.push(name);
      const msg =
        err instanceof Error
          ? err.message
          : typeof err === 'object' && err !== null && 'message' in err
            ? `${'code' in err && err.code ? `${String(err.code)}: ` : ''}${String((err as { message?: unknown }).message)}`
            : String(err);
      console.warn(`[pushSender] stage ${name} failed:`, msg);
    }
  }
  return failed;
}
export interface AppUpdateReleaseInfo {
  code: number;
  version: string;
  minimum: number;
  notes: string;
  url: string;
  sha256: string;
  size_bytes?: number | null;
  runtime_version?: string | null;
}

export interface AppUpdatePushResult {
  eligible: number;
  sent: number;
  skippedDuplicate: number;
  unregistered: number;
  failed: number;
}

export interface AppUpdateDeviceRow {
  id: string;
  user_id: string;
  push_token: string;
  platform: string;
  enabled: boolean;
  app_version_code?: number | null;
}

export interface AppUpdatePushDeps {
  listAndroidDevices?: () => Promise<AppUpdateDeviceRow[]>;
  hasBeenSent?: (releaseCode: number, deviceId: string) => Promise<boolean>;
  recordPush?: (releaseCode: number, device: AppUpdateDeviceRow, status: 'sent' | 'unregistered' | 'failed' | 'skipped', ticket?: string) => Promise<void>;
  disableDevice?: (deviceId: string) => Promise<void>;
  createInAppNotification?: (release: AppUpdateReleaseInfo, userId: string) => Promise<boolean>;
  markNotified?: (releaseCode: number) => Promise<void>;
  fetchFn?: typeof fetch;
}

export async function dispatchAppUpdatePush(
  release: AppUpdateReleaseInfo,
  deps: AppUpdatePushDeps = {},
): Promise<AppUpdatePushResult> {
  const result: AppUpdatePushResult = { eligible: 0, sent: 0, skippedDuplicate: 0, unregistered: 0, failed: 0 };
  const db = getSupabaseAdminClient();
  const fetchFn = deps.fetchFn ?? fetch;

  const listDevices =
    deps.listAndroidDevices ??
    (async () => {
      if (!db) return [];
      const rows: AppUpdateDeviceRow[] = [];
      for (let offset = 0; ; offset += 250) {
        const q = await db
          .from('user_devices')
          .select('id,user_id,push_token,platform,enabled,app_version_code')
          .eq('enabled', true)
          .eq('platform', 'android')
          .order('id')
          .range(offset, offset + 249);
        let pageData: AppUpdateDeviceRow[] | null = q.data as AppUpdateDeviceRow[] | null;
        if (q.error && /app_version_code/i.test(q.error.message || '')) {
          const fallback = await db
            .from('user_devices')
            .select('id,user_id,push_token,platform,enabled')
            .eq('enabled', true)
            .eq('platform', 'android')
            .order('id')
            .range(offset, offset + 249);
          if (fallback.error) throw fallback.error;
          pageData = fallback.data as AppUpdateDeviceRow[] | null;
        } else if (q.error) {
          throw q.error;
        }
        rows.push(...(pageData || []));
        if (!pageData || pageData.length < 250) break;
      }
      return rows;
    });

  const hasBeenSent =
    deps.hasBeenSent ??
    (async (releaseCode, deviceId) => {
      if (!db) return false;
      const r = await db
        .from('mv_release_push_log')
        .select('status')
        .eq('release_code', releaseCode)
        .eq('device_id', deviceId)
        .maybeSingle();
      if (r.error) return false;
      return Boolean(r.data && r.data.status !== 'failed');
    });

  const recordPush =
    deps.recordPush ??
    (async (releaseCode, device, status, ticket) => {
      if (!db) return;
      await db
        .from('mv_release_push_log')
        .upsert(
          {
            release_code: releaseCode,
            device_id: device.id,
            user_id: device.user_id,
            status,
            ticket: ticket ?? null,
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'release_code,device_id' },
        )
        .then(() => undefined, () => undefined);
    });

  const disableDevice =
    deps.disableDevice ??
    (async (deviceId) => {
      if (!db) return;
      await db.from('user_devices').update({ enabled: false }).eq('id', deviceId);
    });

  const createInApp =
    deps.createInAppNotification ??
    (async (rel, userId) => {
      if (!db) return false;
      const dedupKey = `app_update:${userId}:${rel.code}`;
      const { error } = await db.from('notifications').insert({
        user_id: userId,
        title: `MatchVerse ${rel.version} is available`,
        body: rel.notes.slice(0, 180),
        kind: 'system',
        dedup_key: dedupKey,
        read: false,
      });
      if (error?.code === '23505') return false;
      if (error) return false;
      return true;
    });

  const devices = await listDevices();
  const seenUsers = new Set<string>();
  for (const d of devices) {
    if (!d.enabled || d.platform !== 'android') continue;
    // Skip devices already running the target or newer APK version
    if (typeof d.app_version_code === 'number' && d.app_version_code >= release.code) continue;
    if (!/^Expo(nent)?PushToken\[[a-zA-Z0-9_-]+\]$/.test(d.push_token)) {
      await recordPush(release.code, d, 'skipped');
      continue;
    }
    result.eligible++;
    if (await hasBeenSent(release.code, d.id)) {
      result.skippedDuplicate++;
      continue;
    }
    // Create one in-app notification per eligible user (dedup_key guarantees uniqueness across retries/devices)
    if (!seenUsers.has(d.user_id)) {
      seenUsers.add(d.user_id);
      await createInApp(release, d.user_id);
    }

    let sent = false;
    let unregistered = false;
    let ticketId: string | undefined;
    for (let attempt = 1; attempt <= 3 && !sent && !unregistered; attempt++) {
      try {
        const resp = await fetchFn(EXPO_PUSH_URL, {
          method: 'POST',
          headers: expoHeaders(),
          body: JSON.stringify([
            {
              to: d.push_token,
              channelId: 'default',
              title: `MatchVerse ${release.version} is available`,
              body: release.notes.slice(0, 180),
              sound: 'default',
              data: {
                kind: 'app_update',
                releaseCode: release.code,
                version: release.version,
                url: '/app-update',
              },
            },
          ]),
          signal: AbortSignal.timeout(10000),
        });
        const ticket = resp.ok
          ? ((await resp.json()) as { data?: { status: string; id?: string; details?: { error?: string } }[] })
              .data?.[0]
          : null;
        if (ticket?.status === 'ok') {
          sent = true;
          ticketId = ticket.id;
        } else if (ticket?.details?.error === 'DeviceNotRegistered') {
          unregistered = true;
        }
      } catch {
        // bounded retry
      }
    }

    if (sent) {
      result.sent++;
      await recordPush(release.code, d, 'sent', ticketId);
    } else if (unregistered) {
      result.unregistered++;
      await disableDevice(d.id);
      await recordPush(release.code, d, 'unregistered');
    } else {
      result.failed++;
      await recordPush(release.code, d, 'failed');
    }
  }

  if (deps.markNotified) {
    await deps.markNotified(release.code);
  } else if (db && result.sent > 0) {
    await db
      .from('mv_releases')
      .update({ notified_at: new Date().toISOString() })
      .eq('code', release.code)
      .then(() => undefined, () => undefined);
  }
  return result;
}

export function startAlerts() {
  let busy = false;
  let last = 0;
  let retryAfter = 0;
  let failureStreak = 0;
  async function run() {
    if (busy) return;
    busy = true;
    try {
      const now = Date.now();
      const due = now - last > 1_800_000 && now >= retryAfter;
      const failed = await runAlertStages({
        reminders,
        ...(process.env.ENABLE_PUSH_WORKER === 'true' ? { drain, checkReceipts } : {}),
        ...(due ? { deadlines, jobAlerts, discoveryAlerts } : {}),
      });
      if (due) {
        const dueFailed = failed.some(
          (name) => name === 'deadlines' || name === 'jobAlerts' || name === 'discoveryAlerts',
        );
        if (!dueFailed) {
          last = Date.now();
          failureStreak = 0;
          retryAfter = 0;
        } else {
          // Exponential retry backoff: 1m -> 2m -> 4m -> 8m -> 16m -> 30m cap
          failureStreak++;
          const backoffMs = Math.min(30 * 60_000, 60_000 * 2 ** (failureStreak - 1));
          retryAfter = Date.now() + backoffMs;
          console.error(
            `Alert stages will retry in ${Math.round(backoffMs / 60_000)}m (attempt ${failureStreak}):`,
            failed.join(', '),
          );
        }
      } else if (failed.length) {
        console.error('Alert stages will retry', failed.join(', '));
      }
    } finally {
      busy = false;
    }
  }
  setInterval(run, 60000).unref();
  void run();
}
