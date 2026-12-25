import { Router } from 'express';

import { env } from '../config/env.js';

export const healthRouter = Router();

healthRouter.get('/', (_req, res) => {
  let supabaseHost: string | null = null;
  try {
    if (env.SUPABASE_URL) supabaseHost = new URL(env.SUPABASE_URL).hostname;
  } catch {
    supabaseHost = null;
  }
  res.json({
    service: 'matchverse-backend',
    status: 'ok',
    phase: '2-batch-1',
    supabasePublicConfigured: env.hasSupabasePublic,
    supabaseAdminConfigured: env.hasSupabaseAdmin,
    supabaseHost,
    pubKeyFormatOk:
      env.SUPABASE_PUBLISHABLE_KEY.startsWith('sb_publishable_') ||
      env.SUPABASE_PUBLISHABLE_KEY.startsWith('eyJ'),
    pubKeyLen: env.SUPABASE_PUBLISHABLE_KEY.length,
    secKeyFormatOk:
      env.SUPABASE_SERVICE_ROLE_KEY.startsWith('sb_secret_') ||
      env.SUPABASE_SERVICE_ROLE_KEY.startsWith('eyJ'),
    secKeyLen: env.SUPABASE_SERVICE_ROLE_KEY.length,
    timestamp: new Date().toISOString(),
  });
});
