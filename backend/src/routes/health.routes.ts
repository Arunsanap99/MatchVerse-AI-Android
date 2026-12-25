import { Router } from 'express';

import { env } from '../config/env.js';

export const healthRouter = Router();

healthRouter.get('/', (_req, res) => {
  res.json({
    service: 'matchverse-backend',
    status: 'ok',
    phase: '2-batch-1',
    supabasePublicConfigured: env.hasSupabasePublic,
    supabaseAdminConfigured: env.hasSupabaseAdmin,
    timestamp: new Date().toISOString(),
  });
});
