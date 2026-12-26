import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { getSupabaseAdminClient } from '../lib/supabase.js';
import { verifier } from '../services/ingestion/urlVerifier.js';
import { validateAndNormalizeJob } from '../services/ingestion/validator.js';
import { mailStatus } from '../services/notifications/mail.js';
import { providerStatus } from '../services/matching/providers.js';
export const policy: Record<string, string[]> = {
  super_admin: ['*'],
  administrator: [
    'overview',
    'jobs',
    'sources',
    'catalog',
    'scans',
    'linkedin',
    'hiredoor',
    'cron',
    'users',
    'support',
    'email',
    'delivery',
    'intelligence',
    'content',
    'events',
    'reports',
    'diagnostics',
  ],
  job_manager: ['jobs', 'scans/expire', 'scans/revalidate'],
  scraping_manager: ['sources', 'catalog', 'scans', 'linkedin', 'hiredoor', 'cron'],
  support_manager: ['support', 'email'],
  finance_manager: ['billing', 'transactions'],
  content_manager: ['content'],
  analyst: ['overview', 'reports'],
};
export function scope(id: string) {
  if (process.env.MV_OWNER_ID === id) return 'super_admin';
  const json = process.env.MV_ADMIN_ROLES;
  if (!json) return 'administrator';
  try {
    const role = JSON.parse(json)[id];
    return typeof role === 'string' && Object.hasOwn(policy, role) && role !== 'super_admin'
      ? role
      : 'analyst';
  } catch {
    return 'analyst';
  }
}
export function allowed(role: string, method: string, path: string) {
  if (role === 'super_admin') return true;
  if (method === 'GET' && ['/me', '/permissions', '/request-id'].includes(path)) return true;
  if (role === 'analyst' && method !== 'GET') return false;
  if (path.includes('%') || path.includes('..') || path.includes('//')) return false;
  if (/^\/sources\/[^/]+\/credentials\/?$/i.test(path)) return false;
  if(role==='job_manager'&&/^\/content\/jobs\/[0-9a-f-]+$/i.test(path))return method==='PUT';
  return (policy[role] || []).some((k) => path === '/' + k || path.startsWith('/' + k + '/'));
}
export const operations = Router();
operations.get('/permissions', (req, res) => {
  const role = scope(req.user!.id);
  res.json({
    role,
    permissions: policy[role],
    roles: role === 'super_admin' ? policy : { [role]: policy[role] },
  });
});
operations.get('/request-id', (_, res) => {
  res.json({ id: randomUUID() });
});
operations.get('/reports', async (req, res) => {
  const db = getSupabaseAdminClient();
  if (!db) return void res.sendStatus(503);
  const days = Number(req.query.days || 7);
  if (![1, 7, 30, 90].includes(days)) return void res.sendStatus(400);
  const since = new Date(Date.now() - days * 86400000).toISOString();
  const measures = [
    ['Registrations', 'profiles'],
    ['Jobs discovered', 'jobs'],
    ['Resume uploads', 'resumes'],
    ['Jobs saved', 'saved_jobs'],
    ['Applications tracked', 'job_applications'],
    ['Support requests', 'support_tickets'],
    ['Published jobs', 'jobs', 'status', 'published'],
    ['Expired jobs', 'jobs', 'status', 'expired'],
    ['Draft jobs', 'jobs', 'status', 'draft'],
    ['Hidden jobs', 'jobs', 'status', 'hidden'],
    ['Open tickets', 'support_tickets', 'status', 'open'],
    ['Resolved tickets', 'support_tickets', 'status', 'resolved'],
    ['Validated uploads', 'resumes', 'parsed_data->>validated', 'true'],
  ];
  const items = await Promise.all(
    measures.map(async ([label, table, key, value]) => {
      let q = db.from(table).select('id', { count: 'exact', head: true });
      if (key) q = q.eq(key, value);
      if (!key || key.startsWith('parsed')) q = q.gte('created_at', since);
      const r = await q;
      return {
        label,
        count: r.error ? null : r.count,
        period: key === 'status' ? 'Current' : days + ' days',
      };
    }),
  );
  // Count sign-ins separately from product activity. Never export identifiers.
  if(scope(req.user!.id)==='super_admin'){
    let suspended=0, signed=0, unseen=0,complete=false;
    const now=Date.now();
    for(let page=1;page<=10;page++){
      const users=await db.auth.admin.listUsers({page,perPage:100});
      if(users.error)break;
      for(const u of users.data.users){
        if(Date.parse(u.banned_until||'')>now)suspended++;
        if(u.last_sign_in_at&&u.last_sign_in_at>=since)signed++;
        if(!u.last_sign_in_at)unseen++;
      }
      if(users.data.users.length<100){complete=true;break}
    }
    if(complete)items.push({label:'Suspended accounts',count:suspended,period:'Current'},{label:'Never signed in',count:unseen,period:'Current'},{label:'Accounts with recent sign-in',count:signed,period:days+' days'});
  }
  res.json({ items, since });
});
operations.get('/diagnostics', async (_, res) => {
  const start = Date.now(),
    db = getSupabaseAdminClient();
  if (!db) return void res.sendStatus(503);
  const r = await db
    .from('scan_control')
    .select('phase,completed,total,enabled,next_at,lease_until')
    .single();
  const settings = await db.from('billing_settings').select('monetization_enabled').single();
  res.json({
    database: r.error ? 'Unavailable' : 'Connected',
    latency: Date.now() - start,
    worker: r.data,
    email: mailStatus().state,
    ai: providerStatus().map((p) => ({ name: p.name, state: p.state, model: p.model })),
    billing: settings.data?.monetization_enabled ?? null,
    razorpay:
      process.env.PAYMENT_MODE === 'test' &&
      process.env.RAZORPAY_KEY_ID?.startsWith('rzp_test_') &&
      process.env.RAZORPAY_KEY_SECRET
        ? 'Test credentials present'
        : 'Test credentials missing',
    webhook: !!process.env.RAZORPAY_WEBHOOK_SECRET,
    push: process.env.ENABLE_PUSH_WORKER === 'true',
    uptime: Math.floor(process.uptime()),
  });
});
operations.get('/transactions', async (_, res) => {
  const db = getSupabaseAdminClient();
  if (!db) return void res.sendStatus(503);
  const [orders, events] = await Promise.all([
    db
      .from('mv_test_orders')
      .select('id,amount,created_at,verified_at')
      .order('created_at', { ascending: false })
      .limit(50),
    db.from('mv_test_events').select('kind,received_at').order('received_at', { ascending: false }).limit(50),
  ]);
  if (orders.error || events.error)
    return void res.status(503).json({ error: 'Test payment ledger requires migration 0012.' });
  res.json({ orders: orders.data, events: events.data });
});
operations.post('/jobs', async (req, res) => {
  const db = getSupabaseAdminClient();
  if (!db) return void res.sendStatus(503);
  const input = z
    .object({
      companyName: z.string().trim().min(1).max(120),
      title: z.string().trim().min(2).max(240),
      location: z.string().max(180),
      sourceId: z.string().max(64),
      applyUrl: z.string().url().max(1024),
      descriptionText: z.string().max(16000),
    })
    .strict()
    .safeParse(req.body);
  const j = input.success ? validateAndNormalizeJob(input.data) : null;
  if (!j) return void res.status(400).json({ error: 'Check company, position and official posting.' });
  const row = {
    company_name: j.companyName,
    title: j.title,
    location: j.location,remote:j.remote,
    source_id: j.sourceId,
    apply_url: j.applyUrl,
    description_text: j.descriptionText,
    fingerprint: j.fingerprint,
    canonical_key: j.canonicalKey,
    sources: j.sources,
    status: 'draft',
  };
  if ((await verifier()(row)) !== 'ok')
    return void res.status(422).json({ error: 'Official employer board could not verify this posting.' });
  const existing = await db.from('jobs').select('id').eq('apply_url', j.applyUrl).limit(1);
  if (existing.error || existing.data?.length) return void res.sendStatus(409);
  const saved = await db.from('jobs').insert(row).select('id').single();
  if (saved.error) return void res.sendStatus(saved.error.code === '23505' ? 409 : 503);
  res.status(201).json(saved.data);
});
