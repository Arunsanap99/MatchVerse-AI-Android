import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { getSupabaseAdminClient } from '../lib/supabase.js';
const promotion = z
  .object({
    title: z.string().trim().min(1).max(80),
    body: z.string().trim().min(1).max(350),
    cta: z.string().trim().min(1).max(60),
    destination: z
      .string()
      .url()
      .max(2048)
      .regex(/^https:\/\/([a-zA-Z0-9-]+\.)+[a-zA-Z]{2,63}(\/[^\s\\]*)?$/),
    placements: z
      .array(z.enum(['home', 'resume', 'profile', 'interview']))
      .min(1)
      .max(4),
    duration: z.number().int().min(2).max(60),
    priority: z.number().int().min(0).max(999),
    creative: z.enum(['custom', 'skillverse']),
    image_path: z
      .string()
      .regex(/^[0-9a-f-]{36}[.](jpg|png|webp)$/)
      .nullable(),
    enabled: z.boolean(),
    starts_at: z.string().datetime({ offset: true }),
    ends_at: z.string().datetime({ offset: true }).nullable(),
  })
  .strict()
  .refine((x) => x.creative !== 'skillverse' || x.destination === 'https://skillverse.web.app')
  .refine((x) => !x.ends_at || Date.parse(x.ends_at) > Date.parse(x.starts_at));
const uuid = z.string().uuid();
const note = z
  .object({
    id: uuid,
    title: z.string().trim().min(1).max(90),
    body: z.string().trim().min(1).max(400),
    confirmed: z.literal(true),
  })
  .strict();
const company = z
  .object({ industry: z.string().trim().max(110), location: z.string().trim().max(150) })
  .strict();
const job = z
  .object({ salary_text: z.string().trim().max(150), location: z.string().trim().max(150) })
  .strict();
export const content = Router();
content.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
content.get('/', async (req, res) => {
  const db = getSupabaseAdminClient();
  if (!db) return void res.sendStatus(503);
  const page = Math.max(0, Math.min(10000, parseInt(String(req.query.page)) || 0));
  const [promos, companies, history, stats] = await Promise.all([
    db.from('promotions').select('*').order('starts_at', { ascending: false }),
    db
      .from('companies')
      .select('id,name,industry,location')
      .order('name')
      .range(page * 30, page * 30 + 29),
    db
      .from('hiring_announcements')
      .select('id,title,created_at')
      .order('created_at', { ascending: false })
      .limit(12),
    db.from('campaign_totals').select('*'),
  ]);
  if (stats.error || promos.error || companies.error || history.error)
    return void res.status(503).json({ error: 'Content unavailable' });
  res.json({
    promos: promos.data.map((p) => ({
      ...p,
      ...stats.data?.find((t) => t.promotion === p.id),
      preview: p.image_path
        ? db.storage.from('campaign-media').getPublicUrl(p.image_path).data.publicUrl
        : null,
    })),
    companies: companies.data,
    history: history.data,
  });
});
content.post('/announcements', async (req, res) => {
  const input = note.safeParse(req.body);
  if (!input.success) return void res.status(400).json({ error: 'Check message and confirm delivery' });
  const { id, title, body } = input.data;
  const r = await getSupabaseAdminClient()
    ?.from('hiring_announcements')
    .insert({ id, title, body, actor: req.user!.id });
  if (!r || r.error)
    return void res.status(r?.error?.code === '23505' ? 409 : 503).json({
      error: r?.error?.code === '23505' ? 'Already submitted. Check history.' : 'Could not send announcement',
    });
  res.status(201).json({ id });
});
content.post('/media', async (req, res) => {
  const db = getSupabaseAdminClient();
  if (!db) return void res.sendStatus(503);
  const match =
    typeof req.body?.data === 'string' &&
    /^data:image\/(png|jpeg|webp);base64,([a-zA-Z0-9+/]+=*)$/.exec(req.body.data);
  if (!match) return void res.status(400).json({ error: 'Choose PNG, JPEG or WebP' });
  const bytes = Buffer.from(match[2], 'base64');
  const type = match[1];
  const valid =
    type === 'png'
      ? bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
      : type === 'jpeg'
        ? bytes.subarray(0, 3).toString('hex') === 'ffd8ff'
        : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
  if (!valid || bytes.length > 524288)
    return void res.status(400).json({ error: 'Invalid image or larger than 512 KB' });
  const key = randomUUID() + '.' + (type === 'jpeg' ? 'jpg' : type);
  const result = await db.storage
    .from('campaign-media')
    .upload(key, bytes, { contentType: 'image/' + type, upsert: false });
  if (result.error) return void res.status(503).json({ error: 'Upload failed' });
  res.status(201).json({ image_path: key });
});
content.delete('/promotions/:id', async (req, res) => {
  const db = getSupabaseAdminClient();
  if (!db) return void res.sendStatus(503);
  if (!uuid.safeParse(req.params.id).success) return void res.sendStatus(400);
  const result = await db.from('promotions').delete().eq('id', req.params.id).select('id').maybeSingle();
  if (result.error || !result.data)
    return void res.status(result.error ? 503 : 404).json({ error: 'Campaign not deleted' });
  res.json(result.data);
});
content.delete('/announcements/:id', async (req, res) => {
  const db = getSupabaseAdminClient();
  if (!db) return void res.sendStatus(503);
  if (!uuid.safeParse(req.params.id).success) return void res.sendStatus(400);
  const result = await db.from('hiring_announcements').delete().eq('id', req.params.id).select('id').maybeSingle();
  if (result.error || !result.data)
    return void res.status(result.error ? 503 : 404).json({ error: 'Notification not deleted' });
  res.json(result.data);
});
content.put('/:type/:id', async (req, res) => {
  const { type, id } = req.params;
  const schema =
    type === 'promotions' ? promotion : type === 'jobs' ? job : type === 'companies' ? company : null;
  const input = schema?.safeParse(req.body);
  if (!input?.success || !uuid.safeParse(id).success)
    return void res.status(400).json({ error: 'Invalid content, destination or dates' });
  const db = getSupabaseAdminClient();
  if (!db) return void res.sendStatus(503);
  const change =
    type === 'promotions'
      ? db.from('promotions').upsert({ ...input.data, id })
      : db.from(type).update(input.data).eq('id', id);
  const r = await change.select('id').single();
  if (r.error) return void res.status(409).json({ error: 'Unable to update record' });
  res.json(r.data);
});
