import { createHash, randomUUID } from 'node:crypto';
import express, { Router } from 'express';
import { z } from 'zod';
import { getSupabaseAdminClient } from '../lib/supabase.js';
import { createAuthMiddleware, requireAdmin } from '../middleware/auth.js';
import { scope } from './operations.js';
import { razorpayLiveMode, validSignature } from './razorpay.js';

export interface CouponCandidate {
  id: string;
  plan_id: string | null;
  code: string;
  discount_percent: number;
  enabled: boolean;
  starts_at: string;
  ends_at: string | null;
}

/**
 * Computes final INR paise amount after validating an optional coupon strictly server-side.
 * Never trusts client-supplied amounts or discount percentages.
 */
export function applyCouponDiscount(
  baseAmountMinor: number,
  planId: string,
  coupon: CouponCandidate | null,
  nowMs = Date.now(),
): { finalAmountMinor: number; discountPercent: number; error?: string } {
  if (!Number.isInteger(baseAmountMinor) || baseAmountMinor < 100) {
    return { finalAmountMinor: 0, discountPercent: 0, error: 'Invalid base plan amount.' };
  }
  if (!coupon) {
    return { finalAmountMinor: baseAmountMinor, discountPercent: 0 };
  }
  if (!coupon.enabled) {
    return { finalAmountMinor: 0, discountPercent: 0, error: 'Coupon is disabled.' };
  }
  if (coupon.plan_id && coupon.plan_id !== planId) {
    return { finalAmountMinor: 0, discountPercent: 0, error: 'Coupon is not valid for this plan.' };
  }
  const starts = Date.parse(coupon.starts_at);
  const ends = coupon.ends_at ? Date.parse(coupon.ends_at) : null;
  if (Number.isNaN(starts) || starts > nowMs || (ends !== null && ends <= nowMs)) {
    return { finalAmountMinor: 0, discountPercent: 0, error: 'Coupon is expired or not yet active.' };
  }
  const pct = Math.min(100, Math.max(0, Math.floor(coupon.discount_percent)));
  const discounted = Math.round(baseAmountMinor * (1 - pct / 100));
  if (discounted < 100) {
    return {
      finalAmountMinor: 0,
      discountPercent: pct,
      error: 'Discounted amount must be at least INR 1.00 (100 paise).',
    };
  }
  return { finalAmountMinor: discounted, discountPercent: pct };
}

export function subscriptionWindow(cadence: string, nowMs = Date.now()): { startsAt: string; endsAt: string } {
  const days = cadence === 'yearly' ? 365 : 30;
  return {
    startsAt: new Date(nowMs).toISOString(),
    endsAt: new Date(nowMs + days * 86_400_000).toISOString(),
  };
}

function isFinanceAdmin(user: { id: string; role?: string }): boolean {
  return user.role === 'admin' && ['super_admin', 'finance_manager'].includes(scope(user.id));
}

async function liveApi(path: string, body?: object): Promise<Record<string, unknown>> {
  const key = process.env.RAZORPAY_LIVE_KEY_ID;
  const secret = process.env.RAZORPAY_LIVE_KEY_SECRET;
  if (!razorpayLiveMode() || !key || !secret) {
    throw new Error('Live payments are disabled');
  }
  const res = await fetch('https://api.razorpay.com/v1/' + path, {
    method: body ? 'POST' : 'GET',
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'error',
    signal: AbortSignal.timeout(12_000),
    headers: {
      Authorization: 'Basic ' + Buffer.from(`${key}:${secret}`).toString('base64'),
      'Content-Type': 'application/json',
    },
  });
  if (!res.ok) {
    throw new Error(`Live payment provider error (${res.status})`);
  }
  return res.json() as Promise<Record<string, unknown>>;
}

export const razorpayLiveWebhook = Router();
razorpayLiveWebhook.post(
  '/',
  express.raw({ type: 'application/json', limit: '256kb', inflate: false }),
  async (req, res) => {
    const secret = process.env.RAZORPAY_LIVE_WEBHOOK_SECRET;
    if (!razorpayLiveMode() || !secret) return void res.sendStatus(503);
    if (!Buffer.isBuffer(req.body) || !validSignature(req.body, req.get('x-razorpay-signature') || '', secret)) {
      return void res.sendStatus(401);
    }

    let parsedBody: unknown;
    try {
      parsedBody = JSON.parse(req.body.toString('utf8'));
    } catch {
      return void res.sendStatus(400);
    }

    const schema = z.object({
      event: z.string().min(1).max(100),
      payload: z
        .object({
          payment: z
            .object({
              entity: z.object({
                id: z.string().max(80),
                order_id: z.string().max(80).nullable().optional(),
                amount: z.number().int().optional(),
                currency: z.string().max(10).optional(),
                status: z.string().max(40).optional(),
                amount_refunded: z.number().int().optional(),
                notes: z.record(z.string(), z.string()).optional(),
              }),
            })
            .optional(),
        })
        .passthrough()
        .optional(),
    });
    const result = schema.safeParse(parsedBody);
    if (!result.success) return void res.sendStatus(400);

    const db = getSupabaseAdminClient();
    if (!db) return void res.sendStatus(503);

    const eventHash = createHash('sha256').update(req.body).digest('hex');
    const payment = result.data.payload?.payment?.entity;

    // Revoke active subscription entitlement on FULL processed refund; record partial refunds for audit
    if (result.data.event === 'refund.processed' && payment?.id) {
      const isFullRefund =
        typeof payment.amount === 'number' &&
        typeof payment.amount_refunded === 'number' &&
        payment.amount_refunded >= payment.amount;
      if (isFullRefund) {
        await db
          .from('billing_subscriptions')
          .update({ status: 'revoked' })
          .eq('provider', 'razorpay')
          .eq('external_ref', payment.id);
      }
    }

    // Activate subscription on captured payment only if notes carry user_id & plan_id and event is valid
    if (
      result.data.event === 'payment.captured' &&
      payment?.id &&
      payment.status === 'captured' &&
      payment.currency === 'INR' &&
      (payment.amount_refunded ?? 0) === 0
    ) {
      const userId = payment.notes?.mv_user_id;
      const planId = payment.notes?.mv_plan_id;
      if (z.string().uuid().safeParse(userId).success && z.string().uuid().safeParse(planId).success) {
        const { data: plan } = await db
          .from('billing_items')
          .select('id, cadence, amount_minor')
          .eq('id', planId)
          .eq('kind', 'plan')
          .maybeSingle();
        const { data: existing } = await db
          .from('billing_subscriptions')
          .select('id')
          .eq('provider', 'razorpay')
          .eq('external_ref', payment.id)
          .maybeSingle();
        if (plan && !existing) {
          const { startsAt, endsAt } = subscriptionWindow(plan.cadence || 'monthly');
          await db.from('billing_subscriptions').insert({
            user_id: userId,
            provider: 'razorpay',
            external_ref: payment.id,
            status: 'active',
            starts_at: startsAt,
            ends_at: endsAt,
            verified_at: new Date().toISOString(),
          });
        }
      }
    }

    await db
      .from('billing_audit')
      .insert({
        actor: payment?.notes?.mv_user_id ?? '00000000-0000-0000-0000-000000000000',
        target: `razorpay:${eventHash.slice(0, 16)}`,
        action: result.data.event,
      })
      .then(() => undefined, () => undefined);

    res.sendStatus(200);
  },
);

export const razorpayLiveRouter = Router();

// Strictly fail-closed unless ALL live approval flags & rzp_live_ credentials are present
razorpayLiveRouter.use((_req, res, next) => {
  if (!razorpayLiveMode()) {
    return void res.status(503).json({
      error: 'Live payments are disabled. Keep PAYMENT_MODE=test until Razorpay live approval is granted.',
      mode: 'test',
      liveEnabled: false,
    });
  }
  next();
});

razorpayLiveRouter.use(createAuthMiddleware());

razorpayLiveRouter.post('/orders', async (req, res) => {
  const input = z
    .object({
      id: z.string().uuid().optional(),
      planId: z.string().uuid(),
      couponCode: z.string().regex(/^[A-Z0-9_-]{4,32}$/).optional(),
    })
    .strict()
    .safeParse(req.body);
  if (!input.success) return void res.status(400).json({ error: 'Invalid order payload.' });

  const db = getSupabaseAdminClient();
  if (!db) return void res.sendStatus(503);

  const { data: plan, error: pErr } = await db
    .from('billing_items')
    .select('id, name, cadence, amount_minor, currency, enabled, starts_at, ends_at')
    .eq('id', input.data.planId)
    .eq('kind', 'plan')
    .eq('enabled', true)
    .maybeSingle();
  if (pErr || !plan || plan.currency !== 'INR') {
    return void res.status(409).json({ error: 'Plan unavailable.' });
  }

  let coupon: CouponCandidate | null = null;
  if (input.data.couponCode) {
    const { data: cRow } = await db
      .from('billing_items')
      .select('id, plan_id, code, discount_percent, enabled, starts_at, ends_at')
      .eq('kind', 'coupon')
      .eq('code', input.data.couponCode)
      .maybeSingle();
    if (!cRow) return void res.status(400).json({ error: 'Coupon not found.' });
    coupon = cRow as CouponCandidate;
  }

  const pricing = applyCouponDiscount(plan.amount_minor, plan.id, coupon);
  if (pricing.error) return void res.status(400).json({ error: pricing.error });

  const receipt = input.data.id ?? randomUUID();
  try {
    const order = await liveApi('orders', {
      amount: pricing.finalAmountMinor,
      currency: 'INR',
      receipt,
      notes: {
        mv_user_id: req.user!.id,
        mv_plan_id: plan.id,
        mv_coupon: input.data.couponCode ?? '',
        mode: 'live',
      },
    });
    res.status(201).json({
      orderId: order.id,
      amount: pricing.finalAmountMinor,
      baseAmount: plan.amount_minor,
      discountPercent: pricing.discountPercent,
      currency: 'INR',
      keyId: process.env.RAZORPAY_LIVE_KEY_ID,
      mode: 'live',
    });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Live provider unavailable.' });
  }
});

razorpayLiveRouter.post('/verify', async (req, res) => {
  const parsed = z
    .object({
      orderId: z.string().regex(/^order_[A-Za-z0-9]+$/),
      paymentId: z.string().regex(/^pay_[A-Za-z0-9]+$/),
      signature: z.string(),
      planId: z.string().uuid(),
    })
    .strict()
    .safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: 'Invalid verification payload.' });

  const secret = process.env.RAZORPAY_LIVE_KEY_SECRET || '';
  if (!validSignature(`${parsed.data.orderId}|${parsed.data.paymentId}`, parsed.data.signature, secret)) {
    return void res.status(403).json({ error: 'Invalid payment signature.' });
  }

  const db = getSupabaseAdminClient();
  if (!db) return void res.sendStatus(503);

  try {
    const payment = await liveApi(`payments/${parsed.data.paymentId}`);
    if (
      payment.id !== parsed.data.paymentId ||
      payment.order_id !== parsed.data.orderId ||
      payment.status !== 'captured' ||
      payment.currency !== 'INR' ||
      Number(payment.amount_refunded ?? 0) !== 0
    ) {
      return void res.status(409).json({ error: 'Payment not captured or refunded.' });
    }
    const notes = (payment.notes ?? {}) as Record<string, string>;
    if (notes.mv_user_id && notes.mv_user_id !== req.user!.id) {
      return void res.status(403).json({ error: 'Payment ownership mismatch.' });
    }
    if (notes.mv_plan_id && notes.mv_plan_id !== parsed.data.planId) {
      return void res.status(409).json({ error: 'Payment plan mismatch.' });
    }

    const { data: existing } = await db
      .from('billing_subscriptions')
      .select('id, status, ends_at')
      .eq('provider', 'razorpay')
      .eq('external_ref', parsed.data.paymentId)
      .maybeSingle();
    if (existing) {
      return void res.json({ verified: true, duplicate: true, status: existing.status, endsAt: existing.ends_at });
    }

    const { data: plan } = await db
      .from('billing_items')
      .select('id, cadence')
      .eq('id', parsed.data.planId)
      .eq('kind', 'plan')
      .maybeSingle();
    if (!plan) return void res.status(404).json({ error: 'Plan not found.' });

    const { startsAt, endsAt } = subscriptionWindow(plan.cadence || 'monthly');
    const { error: insErr } = await db.from('billing_subscriptions').insert({
      user_id: req.user!.id,
      provider: 'razorpay',
      external_ref: parsed.data.paymentId,
      status: 'active',
      starts_at: startsAt,
      ends_at: endsAt,
      verified_at: new Date().toISOString(),
    });
    if (insErr) return void res.status(503).json({ error: 'Could not activate subscription.' });

    res.json({ verified: true, duplicate: false, status: 'active', startsAt, endsAt, mode: 'live' });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Verification failed.' });
  }
});

razorpayLiveRouter.post('/refund', requireAdmin, async (req, res) => {
  if (!isFinanceAdmin(req.user!)) return void res.sendStatus(403);
  const parsed = z
    .object({
      paymentId: z.string().regex(/^pay_[A-Za-z0-9]+$/),
      reason: z.string().trim().min(3).max(200).optional(),
    })
    .strict()
    .safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: 'Invalid refund request.' });

  const db = getSupabaseAdminClient();
  if (!db) return void res.sendStatus(503);

  try {
    const refund = await liveApi(`payments/${parsed.data.paymentId}/refund`, {
      notes: { actor: req.user!.id, reason: parsed.data.reason ?? 'Admin refund' },
    });
    await db
      .from('billing_subscriptions')
      .update({ status: 'revoked' })
      .eq('provider', 'razorpay')
      .eq('external_ref', parsed.data.paymentId);
    res.json({ refunded: true, refundId: refund.id, paymentId: parsed.data.paymentId });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Refund failed.' });
  }
});
