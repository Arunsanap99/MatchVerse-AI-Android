import { Router } from 'express';
import { z } from 'zod';
import { getSupabaseAdminClient, getSupabaseUserClient } from '../lib/supabase.js';
import { providerStatus } from '../services/matching/providers.js';
import { CORE_KNOWLEDGE_BASE, KNOWLEDGE_VERSION } from '../services/matchy/knowledgeBase.js';
import {
  containsSensitiveSecret,
  getAnalyticsSnapshot,
  loadMatchyConfig,
  runMatchy,
} from '../services/matchy/orchestrator.js';
import { ALL_TOOL_NAMES, listToolMetadata } from '../services/matchy/tools.js';

const topics = ['resume', 'matches', 'jobs', 'applications', 'interview', 'login', 'support'] as const;
const langs = ['English', 'Hindi', 'Hinglish', 'Marathi'] as const;

const contextSchema = z
  .object({
    topic: z.enum(topics).optional(),
    filters: z
      .object({
        q: z.string().max(100).optional(),
        company: z.string().max(100).optional(),
        location: z.string().max(80).optional(),
        remote: z.boolean().optional(),
        internship: z.boolean().optional(),
        fresher: z.boolean().optional(),
        hasSalary: z.boolean().optional(),
      })
      .strict()
      .optional(),
    lastCompanies: z.array(z.string().max(120)).max(12).optional(),
    lastJobs: z
      .array(
        z.object({
          id: z.string().max(64),
          title: z.string().max(160),
          companyName: z.string().max(120),
        }),
      )
      .max(10)
      .optional(),
  })
  .strict();

const querySchema = z
  .object({
    text: z.string().trim().min(1).max(300),
    previous: z.enum(topics).optional(),
    language: z.enum(langs).optional(),
    cloud: z.boolean().optional(),
    appVersionCode: z.number().int().positive().max(2100000000).optional(),
    history: z
      .array(
        z.object({
          question: z.string().max(300),
          reply: z.string().max(600),
        }),
      )
      .max(6)
      .optional(),
    context: contextSchema.optional(),
  })
  .strict();

const confirmTicketSchema = z
  .object({
    requestKey: z.string().trim().min(8).max(80),
    category: z.enum(['support', 'bug', 'feedback', 'fake_job']).default('support'),
    subject: z.string().trim().min(3).max(150),
    description: z.string().trim().min(5).max(4000),
    jobId: z.string().uuid().nullable().optional(),
  })
  .strict();

export const matchy = Router();

matchy.post('/', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const body = querySchema.safeParse(req.body);
  if (!body.success) return void res.status(400).json({ error: 'Check message length and language' });
  const { text, language, previous, history, context, cloud, appVersionCode } = body.data;
  if (containsSensitiveSecret(text)) {
    return void res.status(400).json({ error: 'Remove private details' });
  }

  const db = getSupabaseAdminClient();
  const dbNotes = db
    ? (await db.from('matchy_knowledge').select('*').eq('enabled', true).limit(100)).data ?? []
    : [];

  const result = await runMatchy({
    text,
    language,
    previous,
    history,
    context,
    useCloud: cloud !== false,
    dbNotes: dbNotes as { topic: string; answer: string; category?: string; keywords?: string[]; enabled?: boolean }[],
    toolCtx: {
      userId: req.user!.id,
      accessToken: req.accessToken,
      appVersionCode,
    },
  });

  if (result.disabled) {
    return void res.status(503).json({
      error: result.reply,
      topic: result.topic,
      disabled: true,
    });
  }

  res.json(result);
});

matchy.post('/ticket', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const parsed = confirmTicketSchema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: 'Invalid ticket details.' });
  const d = parsed.data;
  if (containsSensitiveSecret(d.subject) || containsSensitiveSecret(d.description)) {
    return void res.status(400).json({ error: 'Remove passwords, OTPs, links, or private contact details.' });
  }
  const sb = getSupabaseUserClient(req.accessToken!);
  const insertPayload = {
    user_id: req.user!.id,
    request_key: d.requestKey,
    category: d.category,
    subject: d.subject,
    body: d.description,
    job_id: d.category === 'fake_job' ? d.jobId ?? null : null,
  };
  const r = await sb.from('support_tickets').insert(insertPayload).select('id,status,subject,category,created_at').single();
  if (r.error) {
    if (r.error.code === '23505') {
      const existing = await sb
        .from('support_tickets')
        .select('id,status,subject,category,created_at')
        .eq('user_id', req.user!.id)
        .eq('request_key', d.requestKey)
        .maybeSingle();
      if (existing.data) return void res.json({ ticket: existing.data, deduplicated: true });
    }
    return void res.status(503).json({ error: 'Unable to submit support ticket.' });
  }
  res.status(201).json({ ticket: r.data, deduplicated: false });
});

export const intelligence = Router();

intelligence.get('/', async (_req, res) => {
  const db = getSupabaseAdminClient();
  if (!db) return void res.sendStatus(503);
  const [notes, settings, votes, config] = await Promise.all([
    db.from('matchy_knowledge').select('*').order('topic'),
    db.from('match_preferences').select('*').single(),
    db.from('matchy_feedback').select('topic,helpful').order('created_at', { ascending: false }).limit(500),
    loadMatchyConfig(),
  ]);
  if (notes.error || settings.error || votes.error) return void res.sendStatus(503);
  res.set('Cache-Control', 'no-store').json({
    notes: notes.data,
    settings: settings.data,
    votes: votes.data,
    config,
    knowledgeVersion: KNOWLEDGE_VERSION,
    coreKnowledgeCount: CORE_KNOWLEDGE_BASE.length,
    tools: listToolMetadata(),
    analytics: getAnalyticsSnapshot(),
    providerStatus: providerStatus(),
  });
});

intelligence.put('/settings', async (req, res) => {
  const data = z
    .object({ gap_threshold: z.number().int().min(10).max(95), semantic_tiebreak: z.boolean() })
    .strict()
    .safeParse(req.body);
  if (!data.success) return void res.sendStatus(400);
  const r = await getSupabaseAdminClient()
    ?.from('match_preferences')
    .update(data.data)
    .eq('id', true)
    .select('id')
    .single();
  if (!r || r.error) return void res.sendStatus(503);
  res.json(r.data);
});

intelligence.put('/config', async (req, res) => {
  const parsed = z
    .object({
      enabled: z.boolean(),
      systemPrompt: z.string().max(1500).default(''),
      supportEmail: z.string().email().max(150),
      enabledTools: z.array(z.string()).max(40),
      aiProviderOrder: z.string().max(60).default('gemini,groq'),
    })
    .strict()
    .safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: 'Invalid Matchy configuration.' });
  const allowedTools = parsed.data.enabledTools.filter((t) => ALL_TOOL_NAMES.includes(t));
  const db = getSupabaseAdminClient();
  if (!db) return void res.sendStatus(503);
  const r = await db
    .from('matchy_config')
    .upsert({
      id: true,
      enabled: parsed.data.enabled,
      system_prompt: parsed.data.systemPrompt,
      support_email: parsed.data.supportEmail,
      enabled_tools: allowedTools,
      ai_provider_order: parsed.data.aiProviderOrder,
      knowledge_version: KNOWLEDGE_VERSION,
      updated_at: new Date().toISOString(),
    })
    .select('id')
    .single();
  if (r.error) {
    return void res.status(503).json({
      error: r.error.code === 'PGRST205' ? 'Apply migration 0027_matchy_intelligence.sql to persist Matchy config.' : r.error.message,
    });
  }
  res.json({ ok: true, id: r.data.id });
});

intelligence.put('/notes', async (req, res) => {
  const data = z
    .object({
      id: z.string().uuid(),
      topic: z.string().trim().min(2).max(90),
      answer: z.string().trim().min(5).max(700),
      enabled: z.boolean(),
      category: z.enum(topics).optional(),
      keywords: z.array(z.string().max(40)).max(20).optional(),
    })
    .strict()
    .safeParse(req.body);
  if (!data.success) return void res.sendStatus(400);
  const db = getSupabaseAdminClient();
  if (!db) return void res.sendStatus(503);
  const payload = {
    id: data.data.id,
    topic: data.data.topic,
    answer: data.data.answer,
    enabled: data.data.enabled,
  };
  let r = await db
    .from('matchy_knowledge')
    .upsert({
      ...payload,
      ...(data.data.category ? { category: data.data.category } : {}),
      ...(data.data.keywords ? { keywords: data.data.keywords } : {}),
      version: KNOWLEDGE_VERSION,
    })
    .select('id')
    .single();
  if (r.error?.code === '42703') {
    r = await db.from('matchy_knowledge').upsert(payload).select('id').single();
  }
  if (r.error) return void res.status(409).json({ error: 'Check duplicate topic or connection' });
  res.json(r.data);
});

intelligence.post('/sync-knowledge', async (_req, res) => {
  const db = getSupabaseAdminClient();
  if (!db) return void res.sendStatus(503);
  let synced = 0;
  let errors = 0;
  for (const entry of CORE_KNOWLEDGE_BASE) {
    const baseRow = { topic: entry.topic, answer: entry.answer, enabled: entry.enabled };
    let r = await db
      .from('matchy_knowledge')
      .upsert(
        {
          ...baseRow,
          category: entry.category,
          keywords: entry.keywords,
          version: entry.version,
        },
        { onConflict: 'topic' },
      )
      .select('id')
      .single();
    if (r.error?.code === '42703') {
      r = await db.from('matchy_knowledge').upsert(baseRow, { onConflict: 'topic' }).select('id').single();
    }
    if (r.error) errors++;
    else synced++;
  }
  res.json({ version: KNOWLEDGE_VERSION, total: CORE_KNOWLEDGE_BASE.length, synced, errors });
});

intelligence.post('/evaluate', async (req, res) => {
  const parsed = z
    .object({
      text: z.string().trim().min(1).max(300),
      language: z.enum(langs).optional(),
      useCloud: z.boolean().default(false),
    })
    .strict()
    .safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: 'Enter a valid test prompt.' });
  const result = await runMatchy({
    text: parsed.data.text,
    language: parsed.data.language,
    useCloud: parsed.data.useCloud,
    toolCtx: { userId: req.user!.id, accessToken: req.accessToken },
  });
  res.json(result);
});
