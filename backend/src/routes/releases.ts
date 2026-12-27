import { Router } from 'express';
import { z } from 'zod';
import { getSupabaseAdminClient } from '../lib/supabase.js';

export const releases = Router();
const email = z.string().max(254).email().regex(/^[\w.+-]+@[\w.-]+\.[a-z]{2,}$/i);

export const release = z
  .object({
    code: z.number().int().positive().max(2100000000),
    minimum: z.number().int().positive(),
    notes: z.string().trim().min(1).max(2000),
    version: z.string().trim().min(1).max(50),
    url: z
      .string()
      .url()
      .max(2048)
      .refine((v) => {
        try {
          const u = new URL(v);
          return u.protocol === 'https:' && !u.password && !u.username && !u.hash;
        } catch {
          return false;
        }
      }),
    sha256: z.string().regex(/^[a-f0-9]{64}$/i),
    sizeBytes: z.number().int().positive().max(500 * 1024 * 1024).optional(),
    runtimeVersion: z.string().regex(/^[a-f0-9]{40}$/i).optional(),
    certSha256: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
  })
  .strict()
  .refine((v) => v.minimum <= v.code);

export interface DraftReleaseRow {
  code: number;
  minimum: number;
  version: string;
  notes: string;
  url: string;
  sha256: string;
  enabled: boolean;
  size_bytes?: number | null;
  runtime_version?: string | null;
  activated_at?: string | null;
  notified_at?: string | null;
  created_at?: string;
}

export interface DraftReleaseResult {
  status: 200 | 201 | 400 | 409 | 503;
  data: DraftReleaseRow | null;
  error?: string;
  duplicate?: boolean;
  activated?: boolean;
}

export type ReleaseDbAdapter = {
  insert(
    row: Omit<DraftReleaseRow, 'created_at' | 'notified_at'>,
  ): Promise<{ data: DraftReleaseRow | null; error: { code?: string; message?: string } | null }>;
  findByCode(code: number): Promise<DraftReleaseRow | null>;
  findByVersion(version: string): Promise<DraftReleaseRow[]>;
  updateByCode?(
    code: number,
    patch: Partial<Pick<DraftReleaseRow, 'enabled' | 'activated_at' | 'notified_at' | 'size_bytes' | 'runtime_version'>>,
  ): Promise<{ data: DraftReleaseRow | null; error: { code?: string; message?: string } | null }>;
};

function isMissingColumnError(err?: { code?: string; message?: string } | null): boolean {
  return Boolean(err && (err.code === '42703' || err.code === 'PGRST204' || /column .* does not exist/i.test(err.message || '')));
}

function defaultDbAdapter(): ReleaseDbAdapter | null {
  const db = getSupabaseAdminClient();
  if (!db) return null;
  return {
    async insert(row) {
      let r = await db.from('mv_releases').insert(row).select().single();
      if (isMissingColumnError(r.error)) {
        const { size_bytes: _s, runtime_version: _rv, activated_at: _aa, ...base } = row;
        r = await db.from('mv_releases').insert(base).select().single();
      }
      return { data: (r.data as DraftReleaseRow | null) ?? null, error: r.error };
    },
    async findByCode(code) {
      const r = await db.from('mv_releases').select('*').eq('code', code).maybeSingle();
      return (r.data as DraftReleaseRow | null) ?? null;
    },
    async findByVersion(version) {
      const r = await db.from('mv_releases').select('*').eq('version', version);
      return (r.data as DraftReleaseRow[] | null) ?? [];
    },
    async updateByCode(code, patch) {
      let r = await db.from('mv_releases').update(patch).eq('code', code).select().maybeSingle();
      if (isMissingColumnError(r.error)) {
        const { size_bytes: _s, runtime_version: _rv, activated_at: _aa, notified_at: _na, ...base } = patch;
        if (Object.keys(base).length === 0) {
          const cur = await db.from('mv_releases').select('*').eq('code', code).maybeSingle();
          return { data: (cur.data as DraftReleaseRow | null) ?? null, error: cur.error };
        }
        r = await db.from('mv_releases').update(base).eq('code', code).select().maybeSingle();
      }
      return { data: (r.data as DraftReleaseRow | null) ?? null, error: r.error };
    },
  };
}

export async function insertDraftRelease(
  body: unknown,
  adapter: ReleaseDbAdapter | null = defaultDbAdapter(),
  options?: { activate?: boolean },
): Promise<DraftReleaseResult> {
  const parsed = release.safeParse(body);
  if (!parsed.success) return { status: 400, data: null, error: 'Invalid release payload.' };
  const activate = options?.activate === true;
  const nowIso = new Date().toISOString();
  const normalized: Omit<DraftReleaseRow, 'created_at' | 'notified_at'> = {
    code: parsed.data.code,
    minimum: parsed.data.minimum,
    version: parsed.data.version,
    notes: parsed.data.notes,
    url: parsed.data.url,
    sha256: parsed.data.sha256.toLowerCase(),
    enabled: activate,
    ...(parsed.data.sizeBytes !== undefined ? { size_bytes: parsed.data.sizeBytes } : {}),
    ...(parsed.data.runtimeVersion !== undefined ? { runtime_version: parsed.data.runtimeVersion.toLowerCase() } : {}),
    ...(activate ? { activated_at: nowIso } : {}),
  };
  if (!adapter) return { status: 503, data: null, error: 'Database unavailable.' };

  const sameVersion = await adapter.findByVersion(normalized.version);
  const versionConflict = sameVersion.find((row) => row.code !== normalized.code);
  if (versionConflict) {
    return {
      status: 409,
      data: null,
      error: `Version ${normalized.version} is already registered under code ${versionConflict.code}.`,
    };
  }

  const r = await adapter.insert(normalized);
  if (r.data) return { status: 201, data: r.data, activated: Boolean(r.data.enabled) };

  if (r.error?.code === '23505') {
    const existing = await adapter.findByCode(normalized.code);
    if (
      existing &&
      existing.version === normalized.version &&
      existing.url === normalized.url &&
      existing.sha256.toLowerCase() === normalized.sha256
    ) {
      if (activate && !existing.enabled && adapter.updateByCode) {
        const up = await adapter.updateByCode(normalized.code, {
          enabled: true,
          activated_at: nowIso,
          ...(normalized.size_bytes !== undefined ? { size_bytes: normalized.size_bytes } : {}),
          ...(normalized.runtime_version !== undefined ? { runtime_version: normalized.runtime_version } : {}),
        });
        if (up.data) return { status: 200, data: up.data, duplicate: true, activated: true };
        return { status: 503, data: null, error: 'Failed to activate existing release.' };
      }
      return { status: 200, data: existing, duplicate: true, activated: Boolean(existing.enabled) };
    }
    return {
      status: 409,
      data: null,
      error: `Conflicting release already registered for code ${normalized.code}.`,
    };
  }
  return { status: 503, data: null, error: 'Release registration failed.' };
}

export async function disableRelease(
  code: number,
  adapter: ReleaseDbAdapter | null = defaultDbAdapter(),
): Promise<{ status: 200 | 404 | 503; data: DraftReleaseRow | null }> {
  if (!adapter?.updateByCode) return { status: 503, data: null };
  const r = await adapter.updateByCode(code, { enabled: false });
  if (r.error) return { status: 503, data: null };
  if (!r.data) return { status: 404, data: null };
  return { status: 200, data: r.data };
}

releases.get('/', async (_, res) => {
  const db = getSupabaseAdminClient();
  if (!db) return void res.sendStatus(503);
  const [config, list] = await Promise.all([
    db.from('mv_public_config').select('support_email').single(),
    db.from('mv_releases').select('*').order('code', { ascending: false }).limit(50),
  ]);
  if (config.error || list.error)
    return void res.status(503).json({ error: 'Release configuration unavailable. Check migration 0012.' });
  res.json({ email: config.data.support_email, items: list.data });
});

releases.put('/support', async (req, res) => {
  const parsed = email.safeParse(req.body?.email);
  if (!parsed.success) return void res.sendStatus(400);
  const r = await getSupabaseAdminClient()
    ?.from('mv_public_config')
    .update({ support_email: parsed.data })
    .eq('id', 1)
    .select()
    .single();
  if (!r?.data) return void res.sendStatus(503);
  res.json(r.data);
});

releases.post('/', async (req, res) => {
  const out = await insertDraftRelease(req.body);
  if (!out.data) return void res.status(out.status).json({ error: out.error || 'Unable to save release draft.' });
  res.status(out.status).json(out.duplicate ? { ...out.data, duplicate: true } : out.data);
});

const releasePatch = z
  .object({
    enabled: z.boolean().optional(),
    minimum: z.number().int().positive().optional(),
    notes: z.string().trim().min(1).max(2000).optional(),
  })
  .strict();

releases.patch('/:code', async (req, res) => {
  const code = z.coerce.number().int().positive().max(2100000000).safeParse(req.params.code);
  const parsed = releasePatch.safeParse(req.body);
  if (!code.success || !parsed.success || Object.keys(parsed.data).length === 0) return void res.sendStatus(400);
  const db = getSupabaseAdminClient();
  if (!db) return void res.sendStatus(503);
  if (parsed.data.minimum !== undefined && parsed.data.minimum > code.data)
    return void res.status(400).json({ error: 'minimum cannot exceed code' });
  const r = await db.from('mv_releases').update(parsed.data).eq('code', code.data).select().maybeSingle();
  if (r.error) return void res.sendStatus(503);
  if (!r.data) return void res.sendStatus(404);
  res.json(r.data);
});
