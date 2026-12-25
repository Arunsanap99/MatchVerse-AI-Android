import { Router } from 'express';
import { z } from 'zod';
import { getSupabaseAdminClient } from '../lib/supabase.js';
import { change, flag, freeSettings, item } from '../services/billing.js';

export const billing = Router();
billing.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
billing.get('/', async (req, res) => {
  const db = getSupabaseAdminClient();
  const page = z.coerce
    .number()
    .int()
    .min(0)
    .max(100000)
    .safeParse(req.query.page ?? 0);
  if (!page.success) return void res.status(400).json({ error: 'Invalid page' });
  if (!db) return void res.status(503).json({ error: 'Billing storage unavailable' });
  const offset = page.data * 50;
  const [settings, items, revenue, audit, subscriptions, plans] = await Promise.all([
    db.from('billing_settings').select('monetization_enabled,revision').single(),
    db
      .from('billing_items')
      .select('*', { count: 'exact' })
      .order('starts_at', { ascending: false })
      .order('id')
      .range(offset, offset + 49),
    db.from('billing_revenue').select('*').single(),
    db
      .from('billing_audit')
      .select('actor,target,action,created_at')
      .order('id', { ascending: false })
      .limit(10),
    db
      .from('billing_subscriptions')
      .select('user_id,status,ends_at,provider', { count: 'exact' })
      .order('ends_at', { ascending: false })
      .range(offset, offset + 49),
    db.from('billing_items').select('id,name').eq('kind', 'plan').order('name').limit(1000),
  ]);
  if ([settings, items, revenue, audit, subscriptions, plans].some((x) => x.error))
    return void res.status(503).json({ error: 'Billing data unavailable. Check migration 0008.' });
  res.json({
    settings: { ...freeSettings(settings.data!.monetization_enabled), revision: settings.data!.revision },
    items: items.data,
    total: items.count,
    revenue: revenue.data,
    audit: audit.data,
    subscriptions: subscriptions.data,
    subscriptionCount: subscriptions.count,
    plans: plans.data,
  });
});
billing.put('/settings', async (req, res) => {
  const parsed = flag.safeParse(req.body);
  if (!parsed.success)
    return void res.status(400).json({ error: 'Only the preparation flag may be changed.' });
  const result = await getSupabaseAdminClient()
    ?.from('billing_settings')
    .update({ monetization_enabled: parsed.data.monetization_enabled, changed_by: req.user!.id })
    .eq('id', true)
    .eq('revision', parsed.data.revision)
    .select('revision')
    .maybeSingle();
  if (!result || result.error) return void res.status(503).json({ error: 'Could not save settings' });
  if (!result.data) return void res.status(409).json({ error: 'Settings changed. Refresh first.' });
  res.json(result.data);
});
billing.post('/items', async (req, res) => {
  const parsed = item.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: parsed.error.issues[0].message });
  const r = await getSupabaseAdminClient()
    ?.from('billing_items')
    .insert({ ...parsed.data, changed_by: req.user!.id })
    .select('id')
    .single();
  if (!r || r.error)
    return void res
      .status(r?.error?.code === '23505' ? 409 : 400)
      .json({ error: 'Check unique coupon code, plan and user.' });
  res.status(201).json(r.data);
});
billing.patch('/items/:id', async (req, res) => {
  const parsed = change.safeParse(req.body);
  if (!parsed.success || !z.string().uuid().safeParse(req.params.id).success)
    return void res.status(400).json({ error: 'Invalid item or date range' });
  const r = await getSupabaseAdminClient()
    ?.from('billing_items')
    .update({ ...parsed.data.item, changed_by: req.user!.id })
    .eq('id', req.params.id)
    .eq('kind', parsed.data.item.kind)
    .eq('revision', parsed.data.revision)
    .select('id')
    .maybeSingle();
  if (!r || r.error) return void res.status(400).json({ error: 'Check unique coupon code, plan and user.' });
  if (!r.data) return void res.status(409).json({ error: 'Item changed. Refresh first.' });
  res.json(r.data);
});
