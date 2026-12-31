import {adminMetrics} from '../services/adminMetrics.js';
import {adminChanges} from '../services/adminChanges.js';
import {configAdmin} from './configuration.js';
import {catalog as liveCatalog} from '../services/ingestion/evidence.js';
import {operations,allowed,scope} from './operations.js';
import rateLimit from 'express-rate-limit';
import {createHash, timingSafeEqual} from 'node:crypto';
import {releases, insertDraftRelease, disableRelease} from './releases.js';
import {dispatchAppUpdatePush} from '../services/notifications/pushSender.js';
import {intelligence} from './matchy.js';
import {content} from './content.js';
import {billing} from './billing.js';
import {providerStatus} from '../services/matching/providers.js';
import { mailStatus, verifyMail } from '../services/notifications/mail.js';
import { storeKeys } from '../services/ingestion/credentials.js';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';

import { approvedPortal } from '../services/ingestion/portal.js';
import { boards } from '../services/ingestion/urlVerifier.js';
import { env } from '../config/env.js';
import { logError } from '../lib/logger.js';
import { getSupabaseAdminClient } from '../lib/supabase.js';
import { clearPublicJobsCache } from './recruitment.routes.js';
import { createAuthMiddleware, requireAdmin, type TokenVerifier } from '../middleware/auth.js';
import { workerStatus, credentialBlocker, sourceBlocker,available, queue, stop, schedule, state } from '../services/ingestion/control.js';
import { getRecentScanLogs, hydrateSourceLogsFromFirestore, subscribeScanLogs } from '../services/ingestion/logStream.js';
import { getAutoLogoFinderStatus, startAutoLogoFinder, stopAutoLogoFinder } from '../services/ingestion/autoLogoFinder.js';
import {
  getHireDoorStatus,
  hydrateHireDoorCheckpoint,
  resumeHireDoorScan,
  startHireDoorScan,
  stopHireDoorScan,
} from '../services/ingestion/adapters/hiredoor.js';
import { checkLinkedInAuthorization, runLinkedInDiscovery } from '../services/ingestion/linkedinAdapter.js';
import { getLinkedInPublicDiscoveryStatus } from '../services/ingestion/adapters/linkedinPublicSearch.js';
import {
  fetchPanIndiaJobs,
  getPanIndiaDiscoveryStatus,
  INDIA_STATES_AND_UTS,
  PAN_INDIA_CATEGORIES,
} from '../services/ingestion/adapters/panIndiaDiscovery.js';
import {
  listCronSchedulesAndHistory,
  triggerCronNow,
  updateCronSchedule,
} from '../services/ingestion/cronScheduler.js';
import { runExpirySweep, scanOnceFirestoreOnly } from '../services/ingestion/runner.js';
import { MASTER_SOURCE_CATALOG } from '../services/ingestion/sourceCatalog.js';
import {
  getCatalogProviderMode,
  getFirestoreCatalogStats,
  getSyncCheckpoint,
  readExternalSpillQueue,
} from '../services/catalog/catalogProvider.js';
import { verifyCatalogParity, verifyFirestoreSampleDocuments } from '../services/catalog/migration.js';
import { getIngestionProviderMode } from '../services/catalog/firestoreIngestion.js';
import {
  getDistributedQuotaToday,
  getDurableSpillQueueCounts,
  hydrateFirestoreQuotaFromLedger,
} from '../services/catalog/spillRecovery.js';
import { firestoreQuota, isFirestoreConfigured } from '../lib/firestore.js';
import { sharedDiscoveryQueue } from '../services/ingestion/discoveryQueue.js';
import {
  getDurableDiscoveryQueueStatus,
  retryDurableDiscoveryQueue,
} from '../services/ingestion/discoveryQueueRecovery.js';
import { verifier as jobVerifier, revalidatePublishedJobs } from '../services/ingestion/urlVerifier.js';

const updateSourceSchema = z.object({
  intervalMinutes:z.union([z.literal(0),z.number().int().min(30).max(10080)]).optional(),
  enabled: z.boolean().optional(),
  config: z
    .object({
      urls: z.array(z.string().url()).max(5).optional(),
      boards: z
        .array(
          z.object({
            identifier: z.string().regex(/^[a-zA-Z0-9_-]{1,70}$/),
            companyName: z.string().max(100),
          }),
        )
        .max(50)
        .optional(),
      maxPages: z.number().int().min(1).max(5).optional(),
    })
    .strict()
    .optional(),
});

const startScanSchema = z.object({
  sourceId: z
    .string()
    .regex(/^[a-z0-9_]+$/)
    .optional(),
});

const updateJobStatusSchema = z.object({
  status: z.enum(['published', 'expired', 'hidden', 'draft']),
});

function publicSource<T extends { config: { urls?: unknown } | null }>(source: T) {
  const urls = source.config?.urls;
  const intervalMinutes=Number((source.config as {intervalMinutes?:number}|null)?.intervalMinutes)||0;
  return { ...source, config: { intervalMinutes, urls: Array.isArray(urls)
    ? urls.filter((url: unknown) => {
        if (typeof url !== 'string' || /[?@#]/.test(url)) return false;
        try { return Boolean(approvedPortal(url)); } catch { return false; }
      }) : [] } };
}

function cleanReleaseSecret(raw?: string): string {
  return (raw || '').trim().replace(/^["']+|["']+$/g, '').trim();
}

export function isReleaseTokenConfigured(): boolean {
  return cleanReleaseSecret(process.env.ADMIN_RELEASE_TOKEN).length >= 32;
}

function looksLikeJwt(token: string): boolean {
  return /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token);
}

export function isValidReleaseToken(authHeader?: string): boolean {
  const expected = cleanReleaseSecret(process.env.ADMIN_RELEASE_TOKEN);
  if (expected.length < 32) return false;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return false;
  const provided = authHeader.slice(7).trim();
  if (!provided) return false;
  const a = createHash('sha256').update(provided).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

const CI_SYSTEM_ACTOR = '00000000-0000-0000-0000-000000000000';

export function createAdminRouter(verifier?: TokenVerifier) {
  const router = Router();
  const authenticate = createAuthMiddleware(verifier);
  const releaseAuthLimiter = rateLimit({
    windowMs: 15 * 60_000,
    max: 20,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many release authentication attempts.' },
  });

  const guardReleaseToken = (req: Request, res: Response): boolean => {
    res.set('Cache-Control', 'no-store');
    if (!isReleaseTokenConfigured()) {
      res.status(503).json({ error: 'Release token authentication is not configured.' });
      return false;
    }
    if (!isValidReleaseToken(req.get('authorization'))) {
      const db = getSupabaseAdminClient();
      if (db) {
        void db
          .from('admin_events')
          .insert({ actor: CI_SYSTEM_ACTOR, action: req.method, target: req.path.slice(0, 180), outcome: 401 })
          .then(() => undefined, () => undefined);
      }
      res.status(401).json({ error: 'Invalid release token.' });
      return false;
    }
    return true;
  };

  // Dedicated read-only auth preflight for CI release automation (never exposes secret or DB data).
  router.get('/releases/auth-check', releaseAuthLimiter, (req, res) => {
    if (!guardReleaseToken(req, res)) return;
    res.json({ ok: true, scope: 'releases:auto' });
  });

  // Automated CI endpoint: registers, activates (after CI verification), and dispatches push notifications idempotently.
  // Pass ?notify=false (or body header X-Release-Notify: false) for isolated recovery/validation without notifying users.
  router.post('/releases/publish', releaseAuthLimiter, async (req, res) => {
    if (!guardReleaseToken(req, res)) return;
    const out = await insertDraftRelease(req.body, undefined, { activate: true });
    const db = getSupabaseAdminClient();
    if (db) {
      void db
        .from('admin_events')
        .insert({ actor: CI_SYSTEM_ACTOR, action: 'POST', target: '/releases/publish', outcome: out.status })
        .then(() => undefined, () => undefined);
    }
    if (!out.data) return void res.status(out.status).json({ error: out.error || 'Release activation failed.' });
    const skipNotify = req.query.notify === 'false' || req.get('x-release-notify') === 'false';
    let push = { eligible: 0, sent: 0, skippedDuplicate: 0, unregistered: 0, failed: 0, skipped: skipNotify };
    if (!skipNotify && out.data.enabled) {
      push = { ...(await dispatchAppUpdatePush(out.data)), skipped: false };
    }
    res.status(out.status).json({
      ...out.data,
      duplicate: Boolean(out.duplicate),
      activated: Boolean(out.data.enabled),
      push,
    });
  });

  // Emergency rollback / disable endpoint (not exposed in Admin Panel UI).
  router.post('/releases/:code/disable', releaseAuthLimiter, async (req, res, next) => {
    const auth = req.get('authorization');
    if (!auth || !auth.startsWith('Bearer ') || looksLikeJwt(auth.slice(7).trim())) return next();
    if (!guardReleaseToken(req, res)) return;
    const code = Number(req.params.code);
    if (!Number.isSafeInteger(code) || code <= 0) return void res.status(400).json({ error: 'Invalid versionCode.' });
    const out = await disableRelease(code);
    const db = getSupabaseAdminClient();
    if (db) {
      void db
        .from('admin_events')
        .insert({ actor: CI_SYSTEM_ACTOR, action: 'POST', target: `/releases/${code}/disable`, outcome: out.status })
        .then(() => undefined, () => undefined);
    }
    if (!out.data) return void res.sendStatus(out.status);
    res.json(out.data);
  });

  // Restricted, revocable CI token scoped to automated APK registration (backward compatible draft route).
  router.post('/releases', releaseAuthLimiter, async (req, res, next) => {
    const auth = req.get('authorization');
    if (!auth || !auth.startsWith('Bearer ')) return next();
    const raw = auth.slice(7).trim();
    if (!raw || looksLikeJwt(raw)) return next();
    if (!guardReleaseToken(req, res)) return;

    const out = await insertDraftRelease(req.body);
    const db = getSupabaseAdminClient();
    if (db) {
      void db
        .from('admin_events')
        .insert({ actor: CI_SYSTEM_ACTOR, action: 'POST', target: '/releases', outcome: out.status })
        .then(() => undefined, () => undefined);
    }
    if (!out.data) return void res.status(out.status).json({ error: out.error || 'Release registration failed.' });
    res.status(out.status).json(out.duplicate ? { ...out.data, duplicate: true } : out.data);
  });

  router.use(authenticate, requireAdmin);
  type OverviewEntry = {value?: Record<string,unknown>; expiresAt:number; flight?:Promise<Record<string,unknown>>};
  const changes=adminChanges();
  const overviewByAccount=new Map<string,OverviewEntry>();
  const ADMIN_OVERVIEW_TTL_MS = 20_000;

  router.use((req, res, next) => {
    if(req.method!=='GET'){overviewByAccount.clear();res.once('finish',()=>{overviewByAccount.clear();if(res.statusCode>=200&&res.statusCode<300)changes.notify()})}
    if (req.method !== 'GET' || req.path==='/me')
      res.once('finish', () => {
        const db = getSupabaseAdminClient();
        if (db)
          void db
            .from('admin_events')
            .insert({
              actor: req.user!.id,
              action: req.method,
              target: req.path.replace(/[^a-zA-Z0-9_/-]/g,'').slice(0,180),
              outcome: res.statusCode,
            })
            .then(({ error }) => {
              if (error) console.error('Audit write failed');
            });
      });
    next();
  });
  router.use((req,res,next)=>{
 res.set('Cache-Control','no-store');
 if(!allowed(scope(req.user!.id),req.method,req.path))return void res.status(403).json({error:'Permission denied.'});
 next()
 });
 router.get('/configuration/changes',(req,res)=>{
   if(scope(req.user!.id)!=='super_admin')return void res.sendStatus(403);
   changes.wait(req.query.since,res);
 });
 router.use('/configuration',configAdmin);
 router.use(operations);
 router.use('/releases',releases);
  router.use('/content',content);
  router.use('/intelligence',intelligence);
  router.use('/billing',billing);
  router.get('/events', async (req, res) => {
    const db = getSupabaseAdminClient();
    if (!db) {
      res.sendStatus(503);
      return;
    }
    const action = typeof req.query.action === 'string' ? req.query.action.trim().toUpperCase() : '';
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const dateFrom = typeof req.query.dateFrom === 'string' ? req.query.dateFrom : '';
    const dateTo = typeof req.query.dateTo === 'string' ? req.query.dateTo : '';
    let query = db.from('admin_events').select('*').order('created_at', { ascending: false }).limit(100);
    if (action && ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(action)) query = query.eq('action', action);
    if (q) query = query.ilike('target', `%${q}%`);
    if (dateFrom && !Number.isNaN(Date.parse(dateFrom))) query = query.gte('created_at', new Date(dateFrom).toISOString());
    if (dateTo && !Number.isNaN(Date.parse(dateTo))) query = query.lte('created_at', new Date(dateTo).toISOString());
    const r = await query;
    if (r.error) {
      res.sendStatus(503);
      return;
    }
    res.json({ items: r.data });
  });
  router.patch('/users/:id/access', async (req, res) => {
    const db = getSupabaseAdminClient();
    const id = z.string().uuid().safeParse(req.params.id);
    if (!db || !id.success || typeof req.body?.suspend !== 'boolean' || id.data === req.user?.id) {
      res.sendStatus(400);
      return;
    }
    const p = await db.from('profiles').select('role').eq('id', id.data).single();
    if (p.data?.role !== 'candidate') {
      res.sendStatus(403);
      return;
    }
    const r = await db.auth.admin.updateUserById(id.data, {
      ban_duration: req.body.suspend ? '720h' : 'none',
    });
    if (r.error) {
      res.status(400).json({ error: 'Access change failed' });
      return;
    }
    res.json({ ok: true });
  });

  router.get('/me', (req, res) => {
    res.json({ user: req.user });
  });

  router.get('/overview', async (req, res) => {
    const account=req.user!.id;
    for(const [id,entry] of overviewByAccount)if(!entry.flight&&entry.expiresAt<=Date.now())overviewByAccount.delete(id);
    const cache:OverviewEntry=overviewByAccount.get(account)??{expiresAt:0};
    overviewByAccount.set(account,cache);
    const admin = getSupabaseAdminClient();
    if (!admin) {
      res.status(503).json({error:'Admin database unavailable'});
      return;
    }

    if (cache.value && cache.expiresAt > Date.now()) {
      res.setHeader('X-Cache', 'HIT');
      res.json(cache.value);
      return;
    }

    if (!cache.flight) {
      const istNow = new Date(Date.now() + 5.5 * 3600_000);
      const startOfDayIst = new Date(
        Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate()) - 5.5 * 3600_000,
      ).toISOString();

      cache.flight = adminMetrics(startOfDayIst)
        .then(metrics => {
          const payload:Record<string,unknown> = {
            pushEnabled: process.env.ENABLE_PUSH_WORKER === 'true',
            email: mailStatus(),
            updatedAt: new Date().toISOString(),
            serviceRoleConfigured: env.hasSupabaseAdmin,
            ai: providerStatus(),
            uptimeSeconds: Math.floor(process.uptime()),
          };
          for(const field of ['devices','totalUsers','totalJobs','totalCompanies','activeSources','hiddenJobs',
            'expiredJobs','jobsToday','remoteJobs','internJobs','techJobs','nonTechJobs','applicationsCount',
            'resumesCount','completedScans','failedScans','nextCron','lastScanAt'])payload[field]=metrics[field];
          cache.value=payload;cache.expiresAt=Date.now()+ADMIN_OVERVIEW_TTL_MS;
          return payload;
        })
        .finally(() => {
          cache.flight = undefined;
        });
    }

    try {
      const payload = await cache.flight;
      res.setHeader('X-Cache', 'MISS');
      res.json(payload);
    } catch {
      res.status(503).json({ error: 'Unable to read live overview metrics' });
    }
  });

  router.get('/users', async (req, res) => {
    const offset = Math.max(0, parseInt(String(req.query.offset)) || 0);
    const admin = getSupabaseAdminClient();
    if (!admin) {
      res.status(503).json({ error: 'SUPABASE_SERVICE_ROLE_KEY is not configured on the backend server.' });
      return;
    }

    const term=String(req.query.q||'').trim();
    const roleFilter=String(req.query.role||'').trim();
    const dateFrom=typeof req.query.dateFrom==='string'?req.query.dateFrom:'';
    const dateTo=typeof req.query.dateTo==='string'?req.query.dateTo:'';
    if(term && !/^[\p{L}\p{M}\p{N} .@+_'-]{1,90}$/u.test(term))return void res.status(400).json({error:'Search by name or email.'});
    let accounts=admin
      .from('profiles')
      .select('id, email, full_name, role, created_at, updated_at')
      .order('created_at', { ascending: false })
      .order('id')
      .range(offset, offset + 99);
    if(z.string().uuid().safeParse(term).success)accounts=accounts.eq('id',term);else if(term)accounts=accounts.or('full_name.ilike.*'+term+'*,email.ilike.*'+term+'*');
    if(roleFilter && ['candidate','admin'].includes(roleFilter))accounts=accounts.eq('role',roleFilter);
    if(dateFrom && !Number.isNaN(Date.parse(dateFrom)))accounts=accounts.gte('created_at',new Date(dateFrom).toISOString());
    if(dateTo && !Number.isNaN(Date.parse(dateTo)))accounts=accounts.lte('created_at',new Date(dateTo).toISOString());
    const {data,error}=await accounts;

    if (error) {
      logError('admin.profiles.list', error);
      res.status(500).json({ error: 'Unable to load profiles.' });
      return;
    }
    res.json({ items: data ?? [] });
  });

  router.put('/sources/:sourceId/credentials', async (req, res) => {
    const parsed = z.record(z.string(), z.string().min(1).max(4096)).safeParse(req.body);
    if (!parsed.success) {
      res.sendStatus(400);
      return;
    }
    try {
      await storeKeys(req.params.sourceId, parsed.data);
      res.json({ configured: true });
    } catch {
      res.status(400).json({ error: 'Check credential fields and server vault configuration' });
    }
  });
  router.get('/catalog', async (_req, res) => {
    const {items,counts}=await liveCatalog();
    res.json({total:items.length,items,counts});
  });

  router.get('/sources', async (_req, res) => {
    const admin = getSupabaseAdminClient();
    if (!admin) {
      res.status(503).json({ error: 'SUPABASE_SERVICE_ROLE_KEY is not configured on the backend server.' });
      return;
    }

    const { data, error } = await admin
      .from('job_sources')
      .select('id, name, kind, enabled, requires_key, config, last_scan_at, last_status, last_error')
      .order('kind')
      .order('id');

    if (error) {
      logError('admin.sources.list', error);
      res.status(500).json({ error: 'Unable to load sources.' });
      return;
    }
    res.json({
      items: (data ?? []).map(publicSource),
    });
  });

  router.patch('/sources/:sourceId', async (req, res) => {
    const admin = getSupabaseAdminClient();
    if (!admin) {
      res.status(503).json({ error: 'SUPABASE_SERVICE_ROLE_KEY is not configured on the backend server.' });
      return;
    }
    const parsed = updateSourceSchema.safeParse(req.body);
    const id = req.params.sourceId;
    const catalog = MASTER_SOURCE_CATALOG.find((s) => s.id === id);
    if (
      (req.body?.enabled && !available(id)) ||
      (req.body?.enabled &&
        (!catalog ||
          catalog.permitsAutomatedFetch === 'no' ||
          catalog.integrationStatus === 'restricted_or_partner'))
    ) {
      res.status(403).json({ error: sourceBlocker(id) || 'Provider authorization required' });
      return;
    }
    if (parsed.success && parsed.data.enabled && catalog?.requiresKey) {
      const lookup = await admin.from('source_credentials').select('source_id').eq('source_id', id);
      const reason = credentialBlocker(id, new Set(lookup.data?.map(row => row.source_id)));
      if (lookup.error || reason) {
        res.status(409).json({ error: reason || 'Cannot verify credentials' });
        return;
      }
    }
    if (parsed.success && parsed.data.config) {
      const cfg = parsed.data.config;
      if (
        cfg.boards?.some(
          (b) =>
            !boards.some(
              ([type, slug, name]) => type === id && slug === b.identifier && name === b.companyName,
            ),
        )
      ) {
        res.status(400).json({ error: 'Only approved employer boards may be configured' });
        return;
      }
      try {
        for (const url of cfg.urls || []) {
          const u = approvedPortal(url);
          if (u.search || u.hash) throw Error();
        }
      } catch {
        res
          .status(400)
          .json({ error: 'Use an authorized employer URL without credentials or query parameters' });
        return;
      }
    }
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid source update payload.' });
      return;
    }

    const {intervalMinutes,...patch}=parsed.data;
    if(intervalMinutes!==undefined){
      const current=await admin.from('job_sources').select('config').eq('id',id).single();
      if(current.error)return void res.status(409).json({error:'Cannot read source settings'});
      Object.assign(patch,{config:{...(current.data.config??{}),...patch.config,intervalMinutes}});
    }
    const { data, error } = await admin
      .from('job_sources')
      .update(patch)
      .eq('id', req.params.sourceId)
      .select('id, name, kind, enabled, config, last_scan_at, last_status, last_error')
      .maybeSingle();

    if (error) {
      logError('admin.sources.update', error, { sourceId: req.params.sourceId });
      res.status(500).json({ error: 'Unable to update source.' });
      return;
    }
    if (!data) {
      res.status(404).json({ error: 'Source not found.' });
      return;
    }
    res.json({ item: publicSource(data) });
  });

  router.get('/support', async (req, res) => {
    const db = getSupabaseAdminClient();
    if (!db) {
      res.sendStatus(503);
      return;
    }
    const start = Math.max(0, parseInt(String(req.query.offset)) || 0);
    let q = db
      .from('support_tickets')
      .select(
        'id,category,subject,body,status,priority,job_id,created_at,support_replies(id,body,created_at)',
      )
      .order('created_at', { ascending: false })
      .order('id')
      .range(start, start + 39);
    if (req.query.status && ['open','in_progress','resolved'].includes(String(req.query.status))) q = q.eq('status', String(req.query.status));
    if (req.query.priority && ['normal','high','urgent'].includes(String(req.query.priority))) q = q.eq('priority', String(req.query.priority));
    if (req.query.category) q = q.ilike('category', `%${String(req.query.category).trim()}%`);
    if (typeof req.query.q === 'string' && req.query.q.trim()) q = q.ilike('subject', `%${req.query.q.trim()}%`);
    const r = await q;
    if (r.error) {
      res.status(503).json({ error: 'Support storage unavailable' });
      return;
    }
    res.json({ items: r.data });
  });
  router.patch('/support/:id', async (req, res) => {
    const db = getSupabaseAdminClient();
    const v = z
      .object({
        status: z.enum(['open', 'in_progress', 'resolved']),
        priority: z.enum(['normal', 'high', 'urgent']),
      })
      .strict()
      .safeParse(req.body);
    if (!db || !v.success || !z.string().uuid().safeParse(req.params.id).success) {
      res.sendStatus(400);
      return;
    }
    const r = await db
      .from('support_tickets')
      .update({ ...v.data, updated_at: new Date().toISOString() })
      .eq('id', req.params.id)
      .select('id')
      .single();
    if (r.error) {
      res.status(409).json({ error: 'Unable to update ticket' });
      return;
    }
    res.json({ ok: true });
  });
  router.post('/support/:id/reply', async (req, res) => {
    const db = getSupabaseAdminClient();
    const v = z
      .object({ body: z.string().trim().min(1).max(4000), id: z.string().uuid() })
      .safeParse(req.body);
    if (!db || !v.success || !z.string().uuid().safeParse(req.params.id).success) {
      res.sendStatus(400);
      return;
    }
    const r = await db
      .from('support_replies')
      .upsert(
        { ...v.data, ticket_id: req.params.id, admin_id: req.user!.id },
        { onConflict: 'id', ignoreDuplicates: true },
      ).select('id');
    if(!r.error&&!r.data.length){
      const existing=await db.from('support_replies').select('id,body').eq('id',v.data.id).eq('admin_id',req.user!.id).eq('ticket_id',req.params.id).maybeSingle();
      if(existing.error||existing.data?.body!==v.data.body){res.status(409).json({error:'Reply reference already used. Refresh the ticket.'});return;}
    }
    if (r.error) {
      res.status(409).json({ error: 'Reply could not be saved' });
      return;
    }
    res.json({ ok: true });
  });
  router.post('/email/verify', async (_req, res) => {
    res.json(await verifyMail());
  });
  router.get('/email', async (_req, res) => {
    const db = getSupabaseAdminClient();
    if (!db) {
      res.sendStatus(503);
      return;
    }
    const r = await db
      .from('email_queue')
      .select('id,kind,status,attempts,last_error,updated_at')
      .order('updated_at', { ascending: false })
      .limit(50);
    res.json({ ...mailStatus(), items: r.data || [], queueAvailable: !r.error });
  });
  router.get('/delivery', async (_req, res) => {
    const db = getSupabaseAdminClient();
    if (!db) {
      res.sendStatus(503);
      return;
    }
    const r = await db
      .from('push_queue')
      .select('ticket,attempts,finished_at')
      .order('next_try', { ascending: false })
      .limit(1000);
    if (r.error) {
      res.sendStatus(503);
      return;
    }
    const counts: Record<string, number> = {};
    for (const item of r.data) {
      const key = !item.finished_at
        ? 'queued'
        : item.ticket?.startsWith('pending:')
          ? 'pending receipt'
          : item.ticket || 'unknown';
      counts[key] = (counts[key] || 0) + 1;
    }
    res.json({ counts });
  });

  router.get('/discovery/firestore-status', async (_req, res) => {
    try {
      const configured = isFirestoreConfigured();
      await hydrateFirestoreQuotaFromLedger().catch(() => null);
      const admin = getSupabaseAdminClient();
      const since24h = new Date(Date.now() - 24 * 3600000).toISOString();
      const [stats, checkpoint, parity, sampleAudit, durableSpillQueue, persistedQuota, recentRuns] = await Promise.all([
        configured ? getFirestoreCatalogStats().catch(() => null) : Promise.resolve(null),
        configured ? getSyncCheckpoint('supabase_catalog_migration').catch(() => null) : Promise.resolve(null),
        configured ? verifyCatalogParity().catch(() => null) : Promise.resolve(null),
        configured ? verifyFirestoreSampleDocuments(20).catch(() => null) : Promise.resolve(null),
        getDurableSpillQueueCounts().catch(() => ({ pending: 0, processing: 0, done: 0, dead_letter: 0, total: 0 })),
        getDistributedQuotaToday().catch(() => null),
        admin
          ? admin
              .from('scan_runs')
              .select('status, jobs_fetched, jobs_inserted, jobs_updated, jobs_expired, error_count, meta')
              .gte('started_at', since24h)
              .limit(500)
          : Promise.resolve({ data: null, error: null }),
      ]);
      const spillQueue = readExternalSpillQueue();
      const runRows = (recentRuns as { data?: Array<{ status?: string; jobs_fetched?: number; jobs_inserted?: number; jobs_updated?: number; jobs_expired?: number; error_count?: number; meta?: Record<string, unknown> | null }> | null })?.data ?? [];
      const recentScanSummary = {
        windowHours: 24,
        runsCount: runRows.length,
        failedRuns: runRows.filter((r) => r.status === 'failed' || Number(r.error_count ?? 0) > 0).length,
        jobsFetched: runRows.reduce((s, r) => s + Number(r.jobs_fetched ?? 0), 0),
        jobsInserted: runRows.reduce((s, r) => s + Number(r.jobs_inserted ?? 0), 0),
        jobsUpdated: runRows.reduce((s, r) => s + Number(r.jobs_updated ?? 0), 0),
        jobsDuplicates: runRows.reduce((s, r) => s + Number(r.meta?.duplicates ?? 0), 0),
        jobsUnresolved: runRows.reduce((s, r) => s + Number(r.meta?.queuedUnresolved ?? r.meta?.skippedNoApply ?? r.meta?.jobsQueuedPending ?? 0), 0),
        jobsExpired: runRows.reduce((s, r) => s + Number(r.jobs_expired ?? 0), 0),
        jobsQueuedPending: runRows.reduce((s, r) => s + Number(r.meta?.jobsQueuedPending ?? 0), 0),
      };
      res.json({
        catalogProvider: getCatalogProviderMode(),
        ingestionProvider: getIngestionProviderMode(),
        firestoreConfigured: configured,
        firestoreQuota: firestoreQuota.snapshot(),
        persistedQuota,
        catalogStats: stats,
        migrationCheckpoint: checkpoint,
        catalogParity: parity,
        sampleAudit,
        externalSpillQueueCount: spillQueue.length,
        durableSpillQueue,
        recentScanSummary,
        discoveryQueue: sharedDiscoveryQueue.stats(),
      });
    } catch (err) {
      logError('admin.discovery.firestoreStatus', err);
      res.status(500).json({ error: 'Unable to read Firestore discovery status.' });
    }
  });

  router.get('/linkedin/status', async (_req, res) => {
    const admin = getSupabaseAdminClient();
    const publishedCount = admin
      ? (await admin.from('jobs').select('id', { count: 'exact', head: true }).eq('source_id', 'linkedin').eq('status', 'published')).count ?? 0
      : 0;
    const auth = checkLinkedInAuthorization();
    res.json({
      sourceId: 'linkedin',
      status: auth.authorized ? 'IMPLEMENTED_UNVERIFIED' : 'NEEDS_AUTHORIZATION',
      ...auth,
      publishedOfficialJobs: publishedCount,
      blocker: sourceBlocker('linkedin'),
      publicIndexDiscovery: getLinkedInPublicDiscoveryStatus(),
    });
  });

  router.post('/linkedin/discover', async (req, res) => {
    const keywords = typeof req.body?.keywords === 'string' ? req.body.keywords : undefined;
    const location = typeof req.body?.location === 'string' ? req.body.location : undefined;
    const result = await runLinkedInDiscovery({ keywords, location });
    res.status(result.blocked ? 403 : 200).json(result);
  });

  router.get('/pan-india/status', (_req, res) => {
    res.json({
      ...getPanIndiaDiscoveryStatus(),
      regions: INDIA_STATES_AND_UTS,
      categories: PAN_INDIA_CATEGORIES,
    });
  });

  router.post('/pan-india/discover', async (req, res) => {
    const bodySchema = z.object({
      state: z.string().max(80).optional(),
      city: z.string().max(80).optional(),
      category: z.string().max(60).optional(),
      keyword: z.string().max(120).optional(),
      mode: z.enum(['jobs', 'startups', 'companies']).optional(),
      regionsPerRun: z.number().int().min(1).max(4).optional(),
      registerAtsBoards: z.boolean().optional(),
    });
    const parsed = bodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid PAN India discovery options' });
      return;
    }
    try {
      const result = await fetchPanIndiaJobs(parsed.data);
      let persisted = { jobsInserted: 0, jobsUpdated: 0, errorCount: 0, scanRunId: null as string | null, status: 'completed' };
      if (result.jobs.length > 0 && isFirestoreConfigured()) {
        const scan = await scanOnceFirestoreOnly('pan_india_discovery', {
          sourceConfig: parsed.data as Record<string, unknown>,
          // Reuse already-fetched results without double-fetching Tavily/Exa
          fetchRows: async () => ({
            jobs: result.jobs,
            errors: result.errors > 0 ? [`${result.errors} provider lookup note(s) during PAN India discovery`] : [],
            scanComplete: false,
          }),
        });
        persisted = {
          jobsInserted: scan.jobsInserted,
          jobsUpdated: scan.jobsUpdated,
          errorCount: scan.errorCount,
          scanRunId: scan.scanRunId,
          status: scan.status,
        };
        if (scan.jobsInserted > 0 || scan.jobsUpdated > 0) clearPublicJobsCache();
      }
      res.json({
        regionsScanned: result.regionsScanned,
        categoriesScanned: result.categoriesScanned,
        discoveredCount: result.jobs.length,
        officialJobsCount: result.officialJobsCount,
        linkedinFallbackCount: result.linkedinFallbackCount,
        atsBoardsDiscovered: result.atsBoardsDiscovered,
        rejected: result.rejected,
        errors: result.errors,
        inserted: persisted.jobsInserted,
        updated: persisted.jobsUpdated,
        persistStatus: persisted.status,
        scanRunId: persisted.scanRunId,
        sample: result.jobs.slice(0, 10),
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'PAN India discovery failed' });
    }
  });

  const hireDoorStartSchema = z.object({
    category: z.enum(['Tech', 'Non-Tech', 'both']).optional(),
    mode: z.enum(['incremental', 'full', 'pages']).optional(),
    limit: z.number().int().min(0).optional(),
    maxPages: z.number().int().min(0).optional(),
    pages: z.array(z.number().int().min(1)).optional(),
    batchSize: z.number().int().min(1).max(100).optional(),
  });

  router.get('/hiredoor/status', async (_req, res) => {
    try {
      res.json(await getHireDoorStatus());
    } catch (err) {
      logError('admin.hiredoor.status', err);
      res.status(500).json({ error: 'Unable to read HireDoor scraper status.' });
    }
  });

  router.post('/hiredoor/start', (req, res) => {
    const parsed = hireDoorStartSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid HireDoor scan options.' });
      return;
    }
    const result = startHireDoorScan(parsed.data);
    if (!result.started) {
      res.status(result.error?.includes('already running') ? 409 : 400).json({
        error: result.error || 'Could not start HireDoor scan.',
        state: result.state,
      });
      return;
    }
    clearPublicJobsCache();
    res.status(202).json({ state: result.state });
  });

  router.post('/hiredoor/stop', (_req, res) => {
    res.json({ state: stopHireDoorScan() });
  });

  router.get('/discovery-queue/status', async (_req, res) => {
    try {
      res.json(await getDurableDiscoveryQueueStatus());
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to read discovery queue status.' });
    }
  });

  router.post('/discovery-queue/recover', async (req, res) => {
    const sourceId = typeof req.body?.sourceId === 'string' ? req.body.sourceId.trim() : undefined;
    const limit = Math.min(30, Math.max(1, Number.parseInt(String(req.body?.limit ?? '10'), 10) || 10));
    const force = Boolean(req.body?.force);
    try {
      const summary = await retryDurableDiscoveryQueue({ sourceId: sourceId || undefined, limit, force });
      if (summary.inserted > 0 || summary.updated > 0) clearPublicJobsCache();
      res.json(summary);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Discovery queue recovery failed.' });
    }
  });

  router.post('/hiredoor/resume', async (_req, res) => {
    await hydrateHireDoorCheckpoint();
    const result = resumeHireDoorScan();
    if (!result.started) {
      res.status(result.error?.includes('already running') ? 409 : 400).json({
        error: result.error || 'Could not resume HireDoor scan.',
        state: result.state,
      });
      return;
    }
    res.status(202).json({ state: result.state });
  });

  const autoLogoStartSchema = z.object({
    batchSize: z.number().int().min(10).max(100).optional(),
    maxCompanies: z.number().int().min(1).max(2000).optional(),
  });

  router.get('/logos/status', (_req, res) => {
    res.json({ state: getAutoLogoFinderStatus() });
  });

  router.post('/logos/start', (req, res) => {
    const parsed = autoLogoStartSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid logo finder options.' });
      return;
    }
    const result = startAutoLogoFinder(parsed.data);
    res.status(result.started ? 202 : 409).json(result);
  });

  router.post('/logos/stop', (_req, res) => {
    res.json(stopAutoLogoFinder());
  });

  const cronPatchSchema = z
    .object({
      enabled: z.boolean().optional(),
      schedule_kind: z.enum(['daily_ist', 'interval']).optional(),
      hour_ist: z.number().int().min(0).max(23).nullable().optional(),
      minute_ist: z.number().int().min(0).max(59).nullable().optional(),
      interval_minutes: z.number().int().min(5).max(10_080).nullable().optional(),
    })
    .strict();

  router.get('/cron', async (_req, res) => {
    try {
      res.json(await listCronSchedulesAndHistory(40));
    } catch (err) {
      res.status(503).json({ error: err instanceof Error ? err.message : 'Cron schedules unavailable.' });
    }
  });

  router.patch('/cron/:id', async (req, res) => {
    const id = z.string().regex(/^[a-z0-9_]+$/).safeParse(req.params.id);
    const parsed = cronPatchSchema.safeParse(req.body ?? {});
    if (!id.success || !parsed.success) {
      res.status(400).json({ error: 'Invalid cron schedule update payload.' });
      return;
    }
    try {
      res.json({ schedule: await updateCronSchedule(id.data, parsed.data) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update schedule.' });
    }
  });

  router.post('/cron/:id/run', async (req, res) => {
    const id = z.string().regex(/^[a-z0-9_]+$/).safeParse(req.params.id);
    if (!id.success) {
      res.status(400).json({ error: 'Invalid cron schedule ID.' });
      return;
    }
    try {
      res.status(202).json(await triggerCronNow(id.data));
    } catch (err) {
      res.status(409).json({ error: err instanceof Error ? err.message : 'Unable to trigger schedule.' });
    }
  });

  router.get('/scans/logs', async (req, res) => {
    const sourceId = typeof req.query.sourceId === 'string' ? req.query.sourceId.trim() : undefined;
    const sinceId = Math.max(0, Number.parseInt(String(req.query.sinceId ?? '0'), 10) || 0);
    const limit = Math.min(300, Math.max(1, Number.parseInt(String(req.query.limit ?? '120'), 10) || 120));
    if (sourceId === 'hiredoor' || sourceId === 'devsunite') {
      await hydrateSourceLogsFromFirestore(sourceId).catch(() => {});
    } else if (!sourceId) {
      await Promise.all([
        hydrateSourceLogsFromFirestore('hiredoor').catch(() => {}),
        hydrateSourceLogsFromFirestore('devsunite').catch(() => {}),
      ]);
    }
    const items = getRecentScanLogs({ sourceId: sourceId || undefined, sinceId, limit });
    res.json({ items, lastId: items.length ? items[items.length - 1].id : sinceId });
  });

  router.get('/scans/logs/stream', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const sourceId = typeof req.query.sourceId === 'string' ? req.query.sourceId.trim() : '';
    const recent = getRecentScanLogs({ sourceId: sourceId || undefined, limit: 80 });
    for (const entry of recent) {
      res.write(`event: log\ndata: ${JSON.stringify(entry)}\n\n`);
    }

    const unsubscribe = subscribeScanLogs((entry) => {
      if (sourceId && entry.sourceId !== sourceId) return;
      res.write(`event: log\ndata: ${JSON.stringify(entry)}\n\n`);
    });
    const heartbeat = setInterval(() => {
      res.write(`event: ping\ndata: ${Date.now()}\n\n`);
    }, 15_000);

    req.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
      res.end();
    });
  });

  function scanControlErrorStatus(err: unknown): { status: number; message: string } {
    const msg = err instanceof Error ? err.message : 'Unable to update scan control.';
    if (/Another scan is running|Concurrent scan control update|No enabled and authorized sources available/i.test(msg)) {
      return { status: 409, message: msg };
    }
    if (/Unregistered source|Written authorization required|No approved adapter|No approved employer origins|Requires a licensed RapidAPI key/i.test(msg)) {
      return { status: 403, message: msg };
    }
    return { status: 500, message: 'Unable to start scan.' };
  }

  router.get('/scans/control', async (_req, res) => {
    try {
      const current = await state();
      const admin = getSupabaseAdminClient();
      const since24h = new Date(Date.now() - 24 * 3600000).toISOString();
      const [durableSpillQueue, recentRuns] = await Promise.all([
        getDurableSpillQueueCounts().catch(() => ({ pending: 0, processing: 0, done: 0, dead_letter: 0, total: 0 })),
        admin
          ? admin
              .from('scan_runs')
              .select('status, jobs_fetched, jobs_inserted, jobs_updated, jobs_expired, error_count, meta')
              .gte('started_at', since24h)
              .limit(500)
          : Promise.resolve({ data: null, error: null }),
      ]);
      const runRows = (recentRuns as { data?: Array<{ status?: string; jobs_fetched?: number; jobs_inserted?: number; jobs_updated?: number; jobs_expired?: number; error_count?: number; meta?: Record<string, unknown> | null }> | null })?.data ?? [];
      const recentScanSummary = {
        windowHours: 24,
        runsCount: runRows.length,
        failedRuns: runRows.filter((r) => r.status === 'failed' || Number(r.error_count ?? 0) > 0).length,
        jobsFetched: runRows.reduce((s, r) => s + Number(r.jobs_fetched ?? 0), 0),
        jobsInserted: runRows.reduce((s, r) => s + Number(r.jobs_inserted ?? 0), 0),
        jobsUpdated: runRows.reduce((s, r) => s + Number(r.jobs_updated ?? 0), 0),
        jobsDuplicates: runRows.reduce((s, r) => s + Number(r.meta?.duplicates ?? 0), 0),
        jobsUnresolved: runRows.reduce((s, r) => s + Number(r.meta?.queuedUnresolved ?? r.meta?.skippedNoApply ?? r.meta?.jobsQueuedPending ?? 0), 0),
        jobsExpired: runRows.reduce((s, r) => s + Number(r.jobs_expired ?? 0), 0),
        jobsQueuedPending: runRows.reduce((s, r) => s + Number(r.meta?.jobsQueuedPending ?? 0), 0),
      };
      const quotaSnap = firestoreQuota.snapshot();
      res.json({
        ...current,
        ...workerStatus(current),
        durableSpillQueue,
        recentScanSummary,
        quotaBlocked: Boolean(quotaSnap.remoteQuotaExhausted || quotaSnap.throttled),
        quotaDayPt: quotaSnap.persistedDayPt ?? quotaSnap.dayUtc,
      });
    } catch (err) {
      logError('admin.scans.control', err);
      res.status(500).json({ error: 'Unable to read scan control status.' });
    }
  });
  router.post('/scans/stop', async (_req, res) => {
    try {
      res.json(await stop());
    } catch (err) {
      const mapped = scanControlErrorStatus(err);
      logError('admin.scans.stop', err);
      res.status(mapped.status).json({ error: mapped.message });
    }
  });
  router.post('/scans/retry', async (_req, res) => {
    try {
      res.json(await queue(undefined, true));
    } catch (err) {
      const mapped = scanControlErrorStatus(err);
      logError('admin.scans.retry', err);
      res.status(mapped.status).json({ error: mapped.message });
    }
  });
  router.put('/scans/schedule', async (req, res) => {
    const v = z
      .object({ enabled: z.boolean(), minutes: z.number().int().min(15).max(1440) })
      .safeParse(req.body);
    if (!v.success) {
      res.sendStatus(400);
      return;
    }
    try {
      res.json(await schedule(v.data.enabled, v.data.minutes));
    } catch (err) {
      const mapped = scanControlErrorStatus(err);
      logError('admin.scans.schedule', err);
      res.status(mapped.status).json({ error: mapped.message });
    }
  });
  router.post('/scans/start', async (req, res) => {
    const admin = getSupabaseAdminClient();
    if (!admin) {
      res.status(503).json({ error: 'SUPABASE_SERVICE_ROLE_KEY is not configured on the backend server.' });
      return;
    }
    const parsed = startScanSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid scan request payload.' });
      return;
    }

    try {
      res.status(202).json(await queue(parsed.data.sourceId));
    } catch (err) {
      const mapped = scanControlErrorStatus(err);
      logError('admin.scans.queue', err, { sourceId: parsed.data.sourceId, status: mapped.status });
      res.status(mapped.status).json({ error: mapped.message });
    }
  });

  router.post('/scans/expire', async (_req, res) => {
    const admin = getSupabaseAdminClient();
    if (!admin) {
      res.status(503).json({ error: 'SUPABASE_SERVICE_ROLE_KEY is not configured on the backend server.' });
      return;
    }
    const expired = await runExpirySweep();
    if (expired > 0) clearPublicJobsCache();
    res.json({ expired });
  });

  router.post('/scans/revalidate', async (_req, res) => {
    const admin = getSupabaseAdminClient();
    if (!admin) {
      res.status(503).json({ error: 'SUPABASE_SERVICE_ROLE_KEY is not configured on the backend server.' });
      return;
    }
    try {
      const summary = await revalidatePublishedJobs({ applyStatusUpdates: true });
      clearPublicJobsCache();
      res.json({ summary });
    } catch (err) {
      logError('admin.scans.revalidate', err);
      res.status(500).json({ error: 'Unable to revalidate jobs.' });
    }
  });

  router.get('/scans', async (_req, res) => {
    const admin = getSupabaseAdminClient();
    if (!admin) {
      res.status(503).json({ error: 'SUPABASE_SERVICE_ROLE_KEY is not configured on the backend server.' });
      return;
    }
    const [runsRes, errorsRes] = await Promise.all([
      admin
        .from('scan_runs')
        .select(
          'id, source_id, status, jobs_fetched, jobs_inserted, jobs_updated, jobs_expired, meta, error_count, started_at, finished_at',
        )
        .order('started_at', { ascending: false })
        .limit(30),
      admin
        .from('scan_errors')
        .select('id, scan_run_id, source_id, stage, message, created_at')
        .order('created_at', { ascending: false })
        .limit(30),
    ]);

    if(runsRes.error||errorsRes.error)return void res.status(503).json({error:'Scan history unavailable'});
    res.json({ runs: runsRes.data ?? [], errors: (errorsRes.data ?? []).map(e=>({...e,message:'Source failure. Check authorized worker diagnostics.'})) });
  });

  router.get('/jobs/:id/details',async(req,res)=>{
    if(!z.string().uuid().safeParse(req.params.id).success)return void res.sendStatus(400);
    const r=await getSupabaseAdminClient()!.from('jobs').select('title,company_name,location,remote,salary_text,experience_level,min_years,max_years,employment_type,description_text,skills,source_id,posted_at,expires_at,apply_url,companies(industry,website,logo_url)').eq('id',req.params.id).maybeSingle();
    if(r.error)return void res.sendStatus(503);
    if(!r.data)return void res.sendStatus(404);
    res.json(r.data);
  });
  router.get('/jobs', async (req, res) => {
    const offset = Math.max(0, parseInt(String(req.query.offset)) || 0);
    const admin = getSupabaseAdminClient();
    if (!admin) {
      res.status(503).json({ error: 'SUPABASE_SERVICE_ROLE_KEY is not configured on the backend server.' });
      return;
    }
    const status = typeof req.query.status === 'string' ? req.query.status : '';
    const source = typeof req.query.source === 'string' ? req.query.source.trim() : '';
    const company = typeof req.query.company === 'string' ? req.query.company.trim() : '';
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const dateFrom = typeof req.query.dateFrom === 'string' ? req.query.dateFrom : '';
    const dateTo = typeof req.query.dateTo === 'string' ? req.query.dateTo : '';
    const sort = typeof req.query.sort === 'string' ? req.query.sort : 'newest';

    let query = admin
      .from('jobs')
      .select(
        'id, title, company_name, salary_text, location, remote, source_id, sources, status, posted_at, expires_at, apply_url',
      )
      .order(sort === 'company' ? 'company_name' : sort === 'title' ? 'title' : 'created_at', {
        ascending: sort === 'company' || sort === 'title' || sort === 'oldest',
      })
      .order('id')
      .range(offset, offset + 49);

    if (status && ['published', 'expired', 'hidden', 'draft'].includes(status)) {
      query = query.eq('status', status);
    }
    if (req.query.pay==='listed') query=query.not('salary_text','is',null).neq('salary_text','');
    if (source) query = query.eq('source_id', source);
    const esc = (s: string) => s.replace(/[\\%_]/g, '\\$&');
    if (company) query = query.ilike('company_name', `%${esc(company.slice(0, 80))}%`);
    if (q) {
      const safeQ = esc(q.slice(0, 100));
      query = query.or(`title.ilike.%${safeQ}%,company_name.ilike.%${safeQ}%`);
    }
    if (dateFrom && !Number.isNaN(Date.parse(dateFrom))) query = query.gte('created_at', new Date(dateFrom).toISOString());
    if (dateTo && !Number.isNaN(Date.parse(dateTo))) query = query.lte('created_at', new Date(dateTo).toISOString());

    const { data, error } = await query;
    if (error) {
      logError('admin.jobs.list', error);
      res.status(500).json({ error: 'Unable to load jobs.' });
      return;
    }
    res.json({ items: data ?? [] });
  });

  router.patch('/jobs/:jobId/status', async (req, res) => {
    const admin = getSupabaseAdminClient();
    if (!admin) {
      res.status(503).json({ error: 'SUPABASE_SERVICE_ROLE_KEY is not configured on the backend server.' });
      return;
    }
    const parsed = updateJobStatusSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid status payload.' });
      return;
    }

    let update = admin.from('jobs').update({ status: parsed.data.status }).eq('id', req.params.jobId);
    if (parsed.data.status === 'published') {
      const { data: job } = await admin
        .from('jobs')
        .select('source_id,company_name,apply_url,title,expires_at,updated_at')
        .eq('id', req.params.jobId)
        .maybeSingle();
      if (!job || (await jobVerifier()(job)) !== 'ok') {
        res.status(422).json({ error: 'Official board verification required' });
        return;
      }
      update = update.eq('updated_at', job.updated_at);
    }
    const { data, error } = await update.select('id, title, status').maybeSingle();

    if (error) {
      logError('admin.jobs.status', error, { jobId: req.params.jobId });
      res.status(500).json({ error: 'Unable to update job status.' });
      return;
    }
    if (!data) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }
    clearPublicJobsCache();
    res.json({ item: data });
  });

  return router;
}
