import {browserCheck} from '../services/ingestion/renderCheck.js';
import {BOARDS_VERSION} from '../services/ingestion/urlVerifier.js';
import {EXPANDED_NEW_ATS_IDS} from '../services/ingestion/adapters/expandedAts.js';
import {getExpiryWorkerStatus} from '../services/ingestion/cronScheduler.js';
import {getGoogleJobsProviderStatus} from '../services/ingestion/googleJobsSearchProviders.js';
import { Router } from 'express';

import { env } from '../config/env.js';
import { firestoreQuota, isFirestoreConfigured } from '../lib/firestore.js';
import { getCatalogProviderMode } from '../services/catalog/catalogProvider.js';
import { getIngestionProviderMode, shouldWriteToSupabaseTransition } from '../services/catalog/firestoreIngestion.js';
import { isReleaseTokenConfigured } from './admin.routes.js';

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
    phase: '0043',
    browserCheck,
    revision: process.env.RENDER_GIT_COMMIT?.match(/^[a-f0-9]{40}$/i)?.[0].slice(0, 8) ?? null,
    boardsVersion: BOARDS_VERSION,
    expandedAtsCount: EXPANDED_NEW_ATS_IDS.size,
    expiryWorker: getExpiryWorkerStatus(),
    catalogProvider: getCatalogProviderMode(),
    ingestionProvider: getIngestionProviderMode(),
    supabaseTransitionSync: shouldWriteToSupabaseTransition(),
    firestoreConfigured: isFirestoreConfigured(),
    firestoreQuota: (() => {
      const q = firestoreQuota.snapshot();
      const blockSource = q.remoteQuotaExhausted
        ? 'remote_429'
        : q.throttled
          ? 'global_limit'
          : 'none';
      return { ...q, blockSource };
    })(),
    supabasePublicConfigured: env.hasSupabasePublic,
    supabaseAdminConfigured: env.hasSupabaseAdmin,
    groqConfigured: Boolean(process.env.GROQ_API_KEY?.trim()) && process.env.ENABLE_GROQ !== 'false',
    groqModel: (process.env.GROQ_MODEL || 'openai/gpt-oss-20b').trim(),
    geminiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()) && process.env.ENABLE_GEMINI !== 'false',
    googleJobsProviders: getGoogleJobsProviderStatus(),
    releaseAuthConfigured: isReleaseTokenConfigured(),
    supabaseHost,
    pubKeyFormatOk:
      env.SUPABASE_PUBLISHABLE_KEY.startsWith('sb_publishable_') ||
      env.SUPABASE_PUBLISHABLE_KEY.startsWith('eyJ'),
    secKeyFormatOk:
      env.SUPABASE_SERVICE_ROLE_KEY.startsWith('sb_secret_') ||
      env.SUPABASE_SERVICE_ROLE_KEY.startsWith('eyJ'),
    timestamp: new Date().toISOString(),
  });
});
