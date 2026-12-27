import { getAccessToken } from './supabase';
export const base = (process.env.EXPO_PUBLIC_ADMIN_API || process.env.EXPO_PUBLIC_API_BASE_URL || '').replace(
  /\/+$/,
  '',
);
export const isAdminApiConfigured = /^https:\/\/[a-z\d.-]+(:\d+)?$/i.test(base);
export const sections = [
  ['overview', 'Overview', 'overview', 'Insights'],
  ['reports', 'Reports', 'reports', 'Insights'],
  ['health', 'System health', 'diagnostics', 'Insights'],
  ['jobs', 'Jobs', 'jobs', 'Hiring'],
  ['sources', 'Job sources', 'sources', 'Hiring'],
  ['live', 'Live scraping', 'scans', 'Hiring'],
  ['automation', 'Automation', 'scans', 'Hiring'],
  ['users', 'Users', 'users', 'People'],
  ['roles', 'Roles & permissions', 'permissions', 'People'],
  ['tickets', 'Support tickets', 'support', 'People'],
  ['ai', 'Matchy & ranking', 'intelligence', 'Intelligence'],
  ['notifications', 'Notifications', 'content', 'Publishing'],
  ['content', 'Companies & content', 'content', 'Publishing'],
  ['promotions', 'Promotions', 'content', 'Publishing'],
  ['updates', 'APK updates', 'releases', 'Publishing'],
  ['payments', 'Test payments', 'transactions', 'Finance'],
  ['subscriptions', 'Subscriptions', 'billing', 'Finance'],
  ['coupons', 'Coupons & offers', 'billing', 'Finance'],
  ['security', 'Security', 'permissions', 'System'],
  ['audit', 'Audit logs', 'events', 'System'],
  ['settings', 'Settings', 'releases', 'System'],
] as const;
export type Section = (typeof sections)[number][0];
export type Data = Record<string, any>;
export type Action = {
  label: string;
  route: string;
  method: string;
  body?: Data;
  fields?: string[];
  secret?: boolean;
  kind?: string;
};
export type Row = { title: string; info: string; actions: Action[]; metric?: number };
const inflightGets = new Map<string, Promise<Data>>();
const getCache = new Map<string, { data: Data; expiresAt: number }>();
let cachedSession: string | null = null;
export function clearAdminReads() {
  getCache.clear();
  inflightGets.clear();
}
function cacheLifetime(path: string) {
  if (path === 'request-id') return 0;
  if (path === 'permissions') return 60_000;
  if (path === 'catalog' || path === 'sources') return 60_000;
  if (path === 'overview') return 20_000;
  if (path.startsWith('scans') || path.startsWith('hiredoor') || path === 'cron') return 4_000;
  if (path.startsWith('reports') || path === 'diagnostics' || path.startsWith('content') || path === 'intelligence' || path === 'releases' || path.startsWith('billing')) return 30_000;
  return 12_000;
}

async function performRequest(
  path: string,
  method: string,
  body?: Data,
  retriedAuth = false,
  rateRetry = 0,
): Promise<Data> {
  if (!isAdminApiConfigured)
    throw Error('Admin HTTPS endpoint missing (set EXPO_PUBLIC_ADMIN_API in build .env).');
  const token = await getAccessToken();
  if (!token) throw Error('Session expired. Sign in again.');
  const abort = new AbortController(),
    timer = setTimeout(() => abort.abort(), method === 'GET' ? 20000 : 90000);
  try {
    const res = await fetch(base + '/api/v1/admin/' + path, {
      method,
      redirect: 'error',
      signal: abort.signal,
      headers: {
        Authorization: 'Bearer ' + token,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
    }).catch(() => {
      throw Error(
        'Cannot reach ' +
          base +
          '. Check your internet connection and backend service status. Refresh before retrying a change.',
      );
    });
    if (res.status === 401 && !retriedAuth) {
      const fresh = await getAccessToken(true);
      if (fresh) return performRequest(path, method, body, true, rateRetry);
    }
    if (res.status === 429 && rateRetry < 2) {
      const retryAfterSec = Number(res.headers.get('Retry-After')) || 0;
      const delayMs = Math.min(8000, Math.max(1200, retryAfterSec * 1000 || 1500 * 2 ** rateRetry));
      await new Promise((r) => setTimeout(r, delayMs));
      return performRequest(path, method, body, retriedAuth, rateRetry + 1);
    }
    const result = await res.json().catch(() => null);
    if (!res.ok || !result)
      throw Error(
        res.status === 401
          ? 'Session expired. Sign in again.'
          : res.status === 403
            ? 'Access denied. Check your admin role or source authorization.'
            : res.status === 409
              ? 'Conflict. Refresh before retrying.'
              : res.status === 429
                ? 'Rate limit reached. Try again shortly.'
                : res.status === 422
                  ? 'Official application could not be verified.'
                  : res.status === 503 && ['releases', 'transactions'].includes(path)
                    ? 'Backend storage unavailable. Check migration 0012.'
                    : res.status === 400
                      ? 'Check all fields, dates and allowed values.'
                      : 'Admin service unavailable (' + res.status + ').',
      );
    return result as Data;
  } finally {
    clearTimeout(timer);
  }
}

export async function request(path: string, method = 'GET', body?: Data): Promise<Data> {
  if (method === 'GET') {
    const token = await getAccessToken();
    if (token !== cachedSession) {
      clearAdminReads();
      cachedSession = token;
    }
    if (!token) throw Error('Session expired. Sign in again.');
    if (path === 'request-id') return performRequest(path, 'GET');
    const cached = getCache.get(path);
    if (cached && cached.expiresAt > Date.now()) return cached.data;
    const existing = inflightGets.get(path);
    if (existing) return existing;
    const task: Promise<Data> = performRequest(path, 'GET')
      .then((data) => {
        if (inflightGets.get(path) === task) {
          const now = Date.now();
          for (const [key, value] of getCache) if (value.expiresAt <= now) getCache.delete(key);
          getCache.set(path, { data, expiresAt: now + cacheLifetime(path) });
        }
        return data;
      })
      .finally(() => {
        if (inflightGets.get(path) === task) inflightGets.delete(path);
      });
    inflightGets.set(path, task);
    return task;
  }
  clearAdminReads();
  try { return await performRequest(path, method, body); }
  finally { clearAdminReads(); }
}
export function visible(permissions: string[], right: string) {
  return right === 'permissions' || permissions.includes('*') || permissions.includes(right);
}
export async function execute(action: Action, fields: Record<string, string>) {
  let body = { ...action.body };
  for (const [key, value] of Object.entries(fields)) {
    if (
      [
        'minutes',
        'intervalMinutes',
        'hour_ist',
        'minute_ist',
        'interval_minutes',
        'priority',
        'duration',
        'gap_threshold',
        'code',
        'minimum',
        'amount_minor',
        'discount_percent',
        'trial_days',
      ].includes(key) &&
      !(key === 'code' && body.kind === 'coupon') &&
      !(key === 'priority' && action.route.startsWith('support/'))
    ) {
      if (!/^\d+$/.test(value)) throw Error('Enter a whole number for ' + key);
      if(key === 'intervalMinutes' && Number(value)!==0 && (Number(value)<30 || Number(value)>10080))throw Error('Use 0 or 30 to 10080 minutes');
      body[key] = Number(value);
    } else if (key === 'placements') body[key] = value.split(',').map((t) => t.trim());
    else if (key === 'starts_at' || key === 'ends_at')
      body[key] = value ? new Date(value).toISOString() : null;
    else body[key] = value.trim();
  }
  if (action.kind === 'billing') body = { revision: body.revision, item: body.item };
  if (action.kind === 'promo')
    body.creative = body.destination === 'https://skillverse.web.app' ? 'skillverse' : 'custom';
  if (body.id === 'auto') throw Error('Missing request identifier');
  return request(action.route, action.method, body);
}
export async function loadSection(key: Section, page: number, q: string, days: number, filter: string) {
  const rows: Row[] = [];
  const add = (title: string, info: string, ...actions: Action[]) => {
    rows.push({ title, info, actions });
  };
  const btn = (
    label: string,
    route: string,
    method = 'POST',
    body: Data = {},
    fields?: string[],
    kind?: string,
  ): Action => ({ label, route, method, body, fields, kind });
  const when = (t: string) => (t ? new Date(t).toLocaleString() : 'Not recorded');
  const line = (...args: unknown[]) =>
    args.filter((x) => x !== null && x !== undefined && x !== '').join(' · ');
  const access = await request('permissions');
  const def = sections.find((s) => s[0] === key);
  if (!def || !visible(access.permissions, def[2])) throw Error('Permission denied');
  const owner = access.role === 'super_admin';
  let more = false;
  const uid = async () => String((await request('request-id')).id);
  if (key === 'overview') {
    const r = await request('overview');
    for (const [label, n] of Object.entries({
      'Registered users': r.totalUsers,
      'Published jobs': r.totalJobs,
      Companies: r.totalCompanies,
      'Enabled sources': r.activeSources,
      'Push devices': r.devices,
    }))
      add(label, String(n ?? 'Unavailable'));
    add('Latest scan', when(r.lastScanAt));
  }
  if (key === 'reports') {
    const r = await request('reports?days=' + days);
    for (const a of r.items)
      rows.push({
        title: a.label,
        info: line(a.count ?? 'Unavailable', a.period),
        metric: a.count,
        actions: [],
      });
  }
  if (key === 'users') {
    const r = await request('users?offset=' + page * 100 + '&q=' + encodeURIComponent(q));
    more = r.items.length === 100;
    for (const u of r.items)
      add(
        u.full_name || u.email || 'Account',
        line(u.email, u.role, when(u.created_at)),
        ...(u.role === 'candidate'
          ? [
              btn('Suspend 30 days', 'users/' + u.id + '/access', 'PATCH', { suspend: true }),
              btn('Restore', 'users/' + u.id + '/access', 'PATCH', { suspend: false }),
            ]
          : []),
      );
  }
  if (key === 'roles' || key === 'security') {
    add('Your access', access.role.replaceAll('_', ' '));
    for (const [role, rights] of Object.entries(access.roles))
      add(role.replaceAll('_', ' '), (rights as string[]).join(', '));
    if (key === 'security') add('Connection', base + ' · Supabase user verification and server role checks');
  }
  if (key === 'jobs') {
    const r = await request('jobs?offset=' + page * 50 + '&status=' + filter + '&q=' + encodeURIComponent(q));
    more = r.items.length === 50;
    add(
      'Official posting',
      'Verified employer boards only · Run link verification to check apply URLs',
      btn('New draft', 'jobs', 'POST', {}, [
        'companyName',
        'title',
        'location',
        'sourceId',
        'applyUrl',
        'descriptionText',
      ]),
      btn('Verify Links', 'scans/revalidate'),
    );
    for (const j of r.items) {
      let applyHost = '';
      try { applyHost = j.apply_url ? new URL(j.apply_url).hostname : ''; } catch { applyHost = ''; }
      add(
        j.title,
        line(
          j.company_name,
          j.status,
          j.remote ? 'Remote' : j.location || 'On-site',
          j.salary_text || 'Not disclosed',
          j.source_id,
          applyHost,
        ),
        btn(
          'Edit',
          'content/jobs/' + j.id,
          'PUT',
          { location: j.location || '', salary_text: j.salary_text || '' },
          ['location', 'salary_text'],
        ),
        ...['published', 'hidden', 'expired', 'draft']
          .filter((v) => v !== j.status)
          .map((status) =>
            btn(
              status === 'published'
                ? 'Verify & publish'
                : status === 'hidden'
                  ? 'Hide'
                  : status === 'expired'
                    ? 'Expire'
                    : 'Move to draft',
              'jobs/' + j.id + '/status',
              'PATCH',
              { status },
            ),
          ),
      );
    }
  }
  if (key === 'sources') {
    const [r, c] = await Promise.all([request('sources'), request('catalog')]);
    for (const s of r.items) {
      const m = c.items.find((i: Data) => i.id === s.id);
      if (
        (filter === 'operational' && m?.classification !== 'operational') ||
        (filter === 'failed' && s.last_status !== 'failed') ||
        (filter === 'ready' && !(m?.available && s.enabled)) ||
        (filter === 'blocked' && m?.available) ||
        (filter === 'disabled' && s.enabled)
      )
        continue;
      const actions: Action[] = [];
      if (s.enabled || m?.available)
        actions.push(
          btn(s.enabled ? 'Disable' : 'Enable', 'sources/' + s.id, 'PATCH', { enabled: !s.enabled }),
        );
      if (s.enabled && m?.available)
        actions.push(btn('Start scan', 'scans/start', 'POST', { sourceId: s.id }));
      if (m?.available) actions.push(btn('Scan interval', 'sources/'+s.id, 'PATCH', {intervalMinutes:s.config?.intervalMinutes||0}, ['intervalMinutes']));
      if (owner && m?.envKeys?.length && m.integrationStatus !== 'restricted_or_partner' && m.permitsAutomatedFetch !== 'no')
        actions.push({
          ...btn('Set credentials', 'sources/' + s.id + '/credentials', 'PUT', {}, m.envKeys),
          secret: true,
        });
      add(
        s.name,
        line(
          s.id,
          s.kind,
          s.enabled ? 'Enabled' : 'Disabled',
          m?.classification,
          m?.blocker,
          m?.fetched != null ? m.fetched+' fetched, '+m.inserted+' inserted, '+m.errors+' errors' : '',
          s.last_error?.slice(0,160),
          m?.available ? (s.config?.intervalMinutes ? 'Minimum '+s.config.intervalMinutes+' min' : 'Global schedule') : '',
          s.last_status,
          when(s.last_scan_at),
        ),
        ...actions,
      );
    }
  }
  if (key === 'live' || key === 'automation') {
    const [c, logs, cronData] = await Promise.all([
      request('scans/control'),
      request('scans'),
      key === 'automation' ? request('cron').catch(() => null) : Promise.resolve(null),
    ]);
    const running = ['running', 'queued', 'verifying'].includes(c.phase);
    if (key === 'automation') {
      if (cronData && Array.isArray(cronData.schedules) && cronData.schedules.length > 0) {
        for (const cs of cronData.schedules) {
          const timing =
            cs.schedule_kind === 'daily_ist'
              ? `${String(cs.hour_ist ?? 0).padStart(2, '0')}:${String(cs.minute_ist ?? 0).padStart(2, '0')} IST`
              : `Every ${cs.interval_minutes ?? 180} min`;
          const nextIst = cs.next_run_at
            ? new Date(cs.next_run_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: true })
            : 'N/A';
          const infoLines = [
            `${cs.enabled ? 'Enabled' : 'Disabled'} · ${timing} · Next: ${nextIst}`,
            `Status: ${cs.last_status}${cs.last_run_at ? ' · Last: ' + when(cs.last_run_at) : ''}`,
            cs.last_summary || cs.description || '',
          ]
            .filter(Boolean)
            .join('\n');
          const actions: Action[] = [];
          if (cs.last_status !== 'running') {
            actions.push(btn('Run Now', `cron/${cs.id}/run`, 'POST'));
          }
          actions.push(btn(cs.enabled ? 'Disable' : 'Enable', `cron/${cs.id}`, 'PATCH', { enabled: !cs.enabled }));
          if (cs.schedule_kind === 'daily_ist') {
            actions.push(
              btn(
                'Edit Time (IST)',
                `cron/${cs.id}`,
                'PATCH',
                { schedule_kind: 'daily_ist', hour_ist: cs.hour_ist ?? 6, minute_ist: cs.minute_ist ?? 0 },
                ['hour_ist', 'minute_ist'],
              ),
            );
          } else {
            actions.push(
              btn(
                'Edit Interval',
                `cron/${cs.id}`,
                'PATCH',
                { schedule_kind: 'interval', interval_minutes: cs.interval_minutes ?? 180 },
                ['interval_minutes'],
              ),
            );
          }
          add(`Cron: ${cs.name}`, infoLines, ...actions);
        }
        for (const ex of (cronData.executions || []).slice(0, 10)) {
          add(
            `Run: ${ex.schedule_id} (${ex.trigger_type})`,
            `${ex.status} · ${when(ex.started_at)} · proc ${ex.jobs_processed} / ins ${ex.jobs_inserted} / upd ${ex.jobs_updated} / exp ${ex.jobs_expired}${ex.error_count ? ' · err ' + ex.error_count : ''}\n${ex.summary || ex.error_message || ''}`.trim(),
          );
        }
      } else {
        add(
          'Centralized Cron Scheduler (IST)',
          'Apply migration 0014_cron_schedules.sql in Supabase SQL Editor to activate 6 AM / 7 AM / 11 PM IST & 3h retry schedules.',
        );
      }
    }
    add(
      'Schedule',
      c.enabled ? 'Every ' + c.minutes + ' min · Next: ' + when(c.next_at) : 'Schedule disabled',
      btn('Set Frequency', 'scans/schedule', 'PUT', { enabled: true, minutes: c.minutes }, ['minutes']),
      ...(c.enabled
        ? [btn('Disable Schedule', 'scans/schedule', 'PUT', { enabled: false, minutes: c.minutes })]
        : []),
    );
    if (!running)
      add(
        'Maintenance',
        'Check for expired jobs',
        btn('Expiry Sweep', 'scans/expire'),
      );
    for (const e of logs.errors.slice(0, 3)) add('Previous error · ' + e.source_id, line(e.stage, when(e.created_at)));
    for (const l of logs.runs) {
      const reasons = l.meta?.rejectionReasons
        ? Object.entries(l.meta.rejectionReasons)
            .filter(([k]) => !k.startsWith('duplicate_'))
            .map(([k, v]) => k + '=' + v)
            .join(', ')
        : '';
      const activeRun = running && c.leaseActive && c.current_source === l.source_id && logs.runs.find((r: Data) => r.source_id === l.source_id)?.id === l.id;
      const interrupted = l.status === 'running' && !activeRun;
      const dur =
        l.meta?.durationMs != null
          ? (l.meta.durationMs / 1000).toFixed(1) + 's'
          : l.finished_at
            ? Math.max(0, Math.round((Date.parse(l.finished_at) - Date.parse(l.started_at)) / 1000)) + 's'
            : interrupted ? 'no finish recorded' : 'running';
      add(
        l.source_id + ' · ' + (interrupted ? 'Interrupted' : l.status) + ' (' + dur + ')',
        line(
          when(l.started_at),
          'Fetched ' + l.jobs_fetched,
          'Inserted ' + l.jobs_inserted,
          'Updated ' + l.jobs_updated,
          'Expired ' + l.jobs_expired,
          'Duplicates ' + (l.meta?.duplicates ?? 0),
          'Rejected ' + ((l.meta?.rejectedUrls ?? 0) + (l.meta?.invalidRows ?? 0)),
          reasons ? 'Reasons: ' + reasons : '',
          'Errors ' + l.error_count,
        ),
        ...(!running && l.source_id && (l.status === 'failed' || interrupted)
          ? [btn('Retry ' + l.source_id, 'scans/start', 'POST', { sourceId: l.source_id })]
          : []),
      );
    }
  }
  if (key === 'tickets') {
    const [r, mail] = await Promise.all([
      request('support?offset=' + page * 40 + '&status=' + filter),
      visible(access.permissions, 'email') ? request('email').catch(() => null) : Promise.resolve(null),
    ]);
    more = r.items.length === 40;
    if (mail) {
      add(
        'SMTP Email Status',
        line('State: ' + mail.state, mail.reason || (mail.queueAvailable ? 'Queue available' : 'Queue unavailable')),
        btn('Verify SMTP', 'email/verify'),
      );
    }
    for (const t of r.items)
      add(
        t.subject,
        line(t.status, t.category, t.priority, when(t.created_at)) +
          '\n' +
          t.body +
          '\n' +
          t.support_replies.map((v: Data) => v.body).join('\n'),
        btn('Reply', 'support/' + t.id + '/reply', 'POST', { id: 'auto' }, ['body']),
        ...['open', 'in_progress', 'resolved']
          .filter((x) => x !== t.status)
          .map((status) => btn(status, 'support/' + t.id, 'PATCH', { status, priority: t.priority })),
        btn('Priority', 'support/' + t.id, 'PATCH', { status: t.status, priority: t.priority }, ['priority']),
      );
  }
  if (key === 'ai') {
    const [r, diag] = await Promise.all([
      request('intelligence'),
      visible(access.permissions, 'diagnostics') ? request('diagnostics').catch(() => null) : Promise.resolve(null),
    ]);
    const s = r.settings;
    if (diag && Array.isArray(diag.ai)) {
      for (const p of diag.ai) {
        add('Provider · ' + p.name, line('Model: ' + p.model, 'State: ' + p.state));
      }
    }
    const cfg = { gap_threshold: s.gap_threshold, semantic_tiebreak: s.semantic_tiebreak };
    add(
      'Matching settings',
      line('Gap threshold ' + s.gap_threshold, 'Semantic tie-break ' + s.semantic_tiebreak),
      btn('Edit threshold', 'intelligence/settings', 'PUT', cfg, ['gap_threshold']),
      btn('Toggle semantic tie-break', 'intelligence/settings', 'PUT', {
        ...cfg,
        semantic_tiebreak: !s.semantic_tiebreak,
      }),
    );
    add(
      'Knowledge base',
      r.votes.filter((v: Data) => v.helpful).length +
        ' helpful votes from ' +
        r.votes.length +
        ' recent ratings',
      btn('New article', 'intelligence/notes', 'PUT', { id: await uid(), enabled: false }, [
        'topic',
        'answer',
      ]),
    );
    for (const a of r.notes) {
      const article = { id: a.id, enabled: a.enabled, topic: a.topic, answer: a.answer };
      add(
        a.topic,
        a.answer,
        btn('Edit', 'intelligence/notes', 'PUT', article, ['topic', 'answer']),
        btn(a.enabled ? 'Disable' : 'Enable', 'intelligence/notes', 'PUT', {
          ...article,
          enabled: !a.enabled,
        }),
      );
    }
  }
  if (['notifications', 'content', 'promotions'].includes(key)) {
    const r = await request('content?page=' + page);
    if (key === 'content') {
      more = r.companies.length === 30;
      for (const c of r.companies) {
        let host = '';
        try { host = c.website ? new URL(c.website).hostname : ''; } catch { host = ''; }
        add(
          c.name,
          line(c.industry, c.location, host),
          btn(
            'Edit company',
            'content/companies/' + c.id,
            'PUT',
            { industry: c.industry || '', location: c.location || '' },
            ['industry', 'location'],
          ),
        );
      }
    }
    if (key === 'notifications') {
      add(
        'Hiring announcements',
        'Review before sending to all eligible users.',
        btn('New announcement', 'content/announcements', 'POST', { id: await uid(), confirmed: true }, [
          'title',
          'body',
        ]),
      );
      if (visible(access.permissions, 'delivery')) {
        const d = await request('delivery');
        for (const [status, n] of Object.entries(d.counts)) add('Push · ' + status, String(n));
      }
      for (const h of r.history) add(h.title, when(h.created_at));
    }
    if (key === 'promotions') {
      const fields = [
        'title',
        'body',
        'cta',
        'destination',
        'placements',
        'duration',
        'priority',
        'starts_at',
        'ends_at',
      ];
      add(
        'Campaigns',
        'Placements: home, resume, profile, interview',
        btn(
          'Create disabled campaign',
          'content/promotions/' + (await uid()),
          'PUT',
          {
            destination: 'https://skillverse.web.app',
            placements: ['home'],
            creative: 'skillverse',
            duration: 4,
            priority: 1,
            image_path: null,
            enabled: false,
            starts_at: new Date().toISOString(),
            ends_at: null,
          },
          fields,
          'promo',
        ),
      );
      for (const p of r.promos) {
        const data = Object.fromEntries(
          [...fields, 'creative', 'enabled', 'image_path'].map((k) => [k, p[k]]),
        );
        const path = 'content/promotions/' + p.id;
        add(
          p.title,
          line(
            p.enabled ? 'Enabled' : 'Disabled',
            p.placements.join(', '),
            when(p.starts_at),
            p.impressions != null ? p.impressions + ' impressions' : '',
            p.clicks != null ? p.clicks + ' clicks' : '',
          ),
          btn('Edit campaign', path, 'PUT', data, fields, 'promo'),
          btn(p.enabled ? 'Disable' : 'Enable', path, 'PUT', { ...data, enabled: !p.enabled }),
        );
      }
    }
  }
  if (key === 'payments') {
    const r = await request('transactions');
    add('Test ledger', 'Live payments disabled');
    for (const o of r.orders)
      add(
        o.verified_at ? 'Verified test order' : 'Unverified order',
        line('INR ' + o.amount / 100, when(o.created_at)),
      );
    for (const e of r.events) add(e.kind, when(e.received_at));
  }
  if (key === 'subscriptions' || key === 'coupons') {
    const r = await request('billing?page=' + page);
    more = r.items.length === 50 || (key === 'subscriptions' && r.subscriptions.length === 50);
    const create = (kind: string, initial: Data, fields: string[]) =>
      btn(
        'New ' + kind,
        'billing/items',
        'POST',
        { kind, enabled: false, starts_at: new Date().toISOString(), ends_at: null, ...initial },
        ['name', ...fields, 'starts_at', 'ends_at'],
      );
    if (key === 'subscriptions') {
      add(
        'Memberships',
        line(
          r.subscriptionCount + ' records',
          'Net INR ' + r.revenue.net / 100,
          'Refunds INR ' + r.revenue.refunds / 100,
          'Payments off',
        ),
        create('plan', { cadence: 'monthly' }, ['cadence', 'amount_minor']),
        create('grant', {}, ['user_id']),
        create('trial', { plan_id: null }, ['trial_days']),
      );
      for (const s of r.subscriptions) add(s.provider, line(s.status, when(s.ends_at)));
    } else
      add(
        'Offers',
        'New items start disabled',
        create('coupon', { plan_id: null }, ['code', 'discount_percent']),
        create('campaign', { plan_id: null }, ['discount_percent']),
      );
    for (const i of r.items) {
      if (['campaign', 'coupon'].includes(i.kind) !== (key === 'coupons')) continue;
      const fields: Record<string, string[]> = {
        plan: ['cadence', 'amount_minor'],
        coupon: ['plan_id', 'code', 'discount_percent'],
        trial: ['plan_id', 'trial_days'],
        campaign: ['plan_id', 'discount_percent'],
        grant: ['user_id'],
      };
      const item = Object.fromEntries(
        ['name', 'kind', 'starts_at', 'ends_at', ...fields[i.kind]].map((k) => [k, i[k]]),
      );
      item.enabled = !i.enabled;
      add(
        i.name,
        line(
          i.kind,
          i.enabled ? 'Enabled' : 'Disabled',
          i.code,
          i.cadence,
          i.discount_percent && i.discount_percent + '%',
          i.ends_at && when(i.ends_at),
        ),
        btn(
          i.enabled ? 'Disable' : 'Enable',
          'billing/items/' + i.id,
          'PATCH',
          { item, revision: i.revision },
          undefined,
          'billing',
        ),
      );
    }
  }
  if (key === 'settings') {
    const ov = visible(access.permissions, 'overview') ? await request('overview').catch(() => null) : null;
    if (ov) {
      add(
        'System Configuration',
        line(
          'Service role: ' + (ov.serviceRoleConfigured ? 'configured' : 'missing'),
          'Push: ' + (ov.pushEnabled ? 'enabled' : 'disabled'),
          'Uptime: ' + (ov.uptimeSeconds ?? 0) + 's',
        ),
      );
      add(
        'Email Service',
        line('SMTP: ' + (ov.email?.state || 'unknown'), ov.email?.reason || ''),
        ...(visible(access.permissions, 'email') ? [btn('Verify SMTP', 'email/verify')] : []),
      );
    }
    add('Help & Support', 'Open Help & Support in Settings to contact the team.');
  }
  if (key === 'updates') {
    const r = await request('releases');
    add(
      'Android releases',
      'Drafts only. No APK or OTA will be published.',
      btn('Save APK draft', 'releases', 'POST', {}, [
        'version',
        'code',
        'minimum',
        'url',
        'sha256',
        'notes',
      ]),
    );
    for (const a of r.items) {
      let host = '';
      try { host = a.url ? new URL(a.url).hostname : ''; } catch { host = ''; }
      add(
        a.version,
        line('Code ' + a.code, a.minimum ? 'Min ' + a.minimum : '', a.enabled ? 'Available' : 'Draft', host, a.created_at ? when(a.created_at) : '', a.notes),
      );
    }
  }
  if (key === 'health') {
    const r = await request('diagnostics');
    add('Database', line(r.database, r.latency + ' ms'));
    add('API uptime', r.uptime + ' seconds');
    add(
      'Scan worker',
      line(r.worker?.phase, r.worker?.enabled ? 'Scheduled' : 'Schedule off', when(r.worker?.next_at)),
    );
    add(
      'Delivery',
      line('SMTP ' + r.email, r.push ? 'Push configured' : 'Push off'),
      ...(visible(access.permissions, 'email') ? [btn('Verify SMTP', 'email/verify')] : []),
    );
    add(
      'Payments',
      line(
        r.razorpay,
        r.webhook ? 'Webhook configured' : 'Webhook unconfigured',
        'Flag ' + String(r.billing),
      ),
    );
    for (const a of r.ai) add(a.name, line(a.model, a.state));
    if (visible(access.permissions, 'scans')) {
      const cron = await request('cron').catch(() => null);
      if (cron && Array.isArray(cron.schedules)) {
        add(
          'Centralized Cron Scheduler',
          line(
            cron.schedulerRunning ? 'Running' : 'Idle',
            cron.schedules.filter((s: Data) => s.enabled).length + '/' + cron.schedules.length + ' enabled',
            'Worker: ' + (cron.workerId || 'N/A'),
          ),
        );
      }
    }
  }
  if (key === 'audit') {
    const r = await request('events');
    for (const a of r.items)
      add(a.action + ' · ' + a.outcome, line(a.target, when(a.created_at), a.actor?.slice(0, 8)));
  }
  return { rows, more, access };
}
