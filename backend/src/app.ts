import {sandbox,webhook} from './routes/razorpay.js';
import {razorpayLiveRouter,razorpayLiveWebhook} from './routes/razorpayLive.js';
import cors from 'cors';
import express from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';

import { env } from './config/env.js';
import type { TokenVerifier } from './middleware/auth.js';
import { createAdminRouter } from './routes/admin.routes.js';
import { createCandidateRouter } from './routes/candidate.routes.js';
import { healthRouter } from './routes/health.routes.js';
import { recruitmentRouter } from './routes/recruitment.routes.js';

export function createApp(options?: { tokenVerifier?: TokenVerifier }) {
  const app = express();

  // Trust exactly 1 reverse-proxy hop when deployed behind Render/production load balancer;
  // stay fail-closed (false) for direct local traffic so clients cannot spoof X-Forwarded-For.
  const trustProxy =
    process.env.TRUST_PROXY === 'false'
      ? false
      : process.env.TRUST_PROXY && Number.isInteger(Number(process.env.TRUST_PROXY))
        ? Math.max(0, Number(process.env.TRUST_PROXY))
        : process.env.RENDER === 'true' || process.env.NODE_ENV === 'production'
          ? 1
          : false;
  app.set('trust proxy', trustProxy);
  app.disable('x-powered-by');
  app.use(
    helmet({
      referrerPolicy: { policy: 'no-referrer' },
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    }),
  );
  app.use(
    cors({
      origin(origin, callback) {
        if (!origin || env.corsOrigins.includes(origin)) {
          callback(null, true);
          return;
        }
        callback(Object.assign(new Error('Forbidden origin'), { status: 403 }));
      },
      credentials: true,
    }),
  );
  const limiter = rateLimit({
    windowMs: 60_000,
    max: 120,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many requests. Please slow down.' },
  });
  const expensiveLimiter = rateLimit({
    windowMs: 60_000,
    max: 20,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Rate limit exceeded for processing endpoint. Please retry shortly.' },
  });
  const adminLimiter = rateLimit({
    windowMs: 60_000,
    max: 90,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Admin rate limit exceeded.' },
  });
  app.use('/api', limiter);
  app.use(
    ['/api/v1/candidate/resume', '/api/v1/candidate/questions', '/api/v1/candidate/matchy'],
    expensiveLimiter,
  );
  app.use('/api/v1/admin', adminLimiter);
  app.use(['/api/v1/candidate/resume/parse-file','/api/v1/candidate/resume/validate'], express.json({ limit: '7mb' }));
  app.use('/api/v1/razorpay/live/webhook',razorpayLiveWebhook);
  app.use('/api/v1/razorpay/webhook',webhook);
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/v1/billing/mode', (_req, res) => {
    const live =
      process.env.PAYMENT_MODE === 'live' &&
      process.env.MONETIZATION_ENABLED === 'true' &&
      process.env.RAZORPAY_LIVE_APPROVED === 'true' &&
      Boolean(process.env.RAZORPAY_LIVE_KEY_ID?.startsWith('rzp_live_')) &&
      Boolean(process.env.RAZORPAY_LIVE_KEY_SECRET) &&
      Boolean(process.env.RAZORPAY_LIVE_WEBHOOK_SECRET);
    res.set('Cache-Control', 'no-store');
    res.json({
      mode: live ? 'live' : 'test',
      liveEnabled: live,
      monetizationEnabled: live,
      provider: 'razorpay',
    });
  });
  app.use('/api/v1/razorpay/live',razorpayLiveRouter);
  app.use('/api/v1/razorpay',sandbox);
  app.use('/health', healthRouter);
  app.use('/api/v1/recruitment', recruitmentRouter);
  app.use('/api/v1/candidate', createCandidateRouter());
  app.use('/api/v1/admin', createAdminRouter(options?.tokenVerifier));

  app.use((_req, res) => {
    res.status(404).json({ error: 'Endpoint not found.' });
  });

  app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const code = (err as Error & { status?: number })?.status;
    const status = code && [400, 403, 413, 415].includes(code) ? code : 500;
    res
      .status(status)
      .json({
        error:
          status === 403
            ? 'Origin denied'
            : status === 413
              ? 'Request too large'
              : status === 500
                ? 'Internal server error'
                : 'Invalid request',
      });
  });

  return app;
}
