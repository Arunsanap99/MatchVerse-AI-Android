import assert from 'node:assert/strict';
import test from 'node:test';

import { createApp } from '../src/app.js';
import { canAccess } from '../src/services/billing.js';
import { applyCouponDiscount, subscriptionWindow } from '../src/routes/razorpayLive.js';

const NOW = Date.parse('2026-12-27T10:00:00.000Z');
const PLAN_ID = '11111111-1111-1111-1111-111111111111';
const OTHER_PLAN = '22222222-2222-2222-2222-222222222222';

test('applyCouponDiscount applies valid plan-specific and global coupons accurately', () => {
  const noCoupon = applyCouponDiscount(29900, PLAN_ID, null, NOW);
  assert.equal(noCoupon.finalAmountMinor, 29900);
  assert.equal(noCoupon.discountPercent, 0);

  const valid = applyCouponDiscount(
    29900,
    PLAN_ID,
    {
      id: 'c1',
      plan_id: PLAN_ID,
      code: 'LAUNCH20',
      discount_percent: 20,
      enabled: true,
      starts_at: '2026-12-01T00:00:00.000Z',
      ends_at: '2027-01-01T00:00:00.000Z',
    },
    NOW,
  );
  assert.equal(valid.finalAmountMinor, 23920);
  assert.equal(valid.discountPercent, 20);
  assert.equal(valid.error, undefined);
});

test('applyCouponDiscount rejects disabled, wrong-plan, expired, and below-₹1 coupons', () => {
  const base = {
    id: 'c2',
    plan_id: null,
    code: 'TEST10',
    discount_percent: 10,
    enabled: true,
    starts_at: '2026-12-01T00:00:00.000Z',
    ends_at: '2027-01-01T00:00:00.000Z',
  };

  assert.match(applyCouponDiscount(29900, PLAN_ID, { ...base, enabled: false }, NOW).error!, /disabled/);
  assert.match(applyCouponDiscount(29900, PLAN_ID, { ...base, plan_id: OTHER_PLAN }, NOW).error!, /not valid/);
  assert.match(
    applyCouponDiscount(29900, PLAN_ID, { ...base, ends_at: '2026-12-20T00:00:00.000Z' }, NOW).error!,
    /expired/,
  );
  assert.match(applyCouponDiscount(29900, PLAN_ID, { ...base, discount_percent: 100 }, NOW).error!, /at least/);
});

test('subscriptionWindow computes monthly (30d) and yearly (365d) expiry cleanly', () => {
  const monthly = subscriptionWindow('monthly', NOW);
  assert.equal(Date.parse(monthly.endsAt) - Date.parse(monthly.startsAt), 30 * 86_400_000);

  const yearly = subscriptionWindow('yearly', NOW);
  assert.equal(Date.parse(yearly.endsAt) - Date.parse(yearly.startsAt), 365 * 86_400_000);
});

test('live Razorpay routes fail closed with 503 when PAYMENT_MODE=test and MONETIZATION_ENABLED=false', async () => {
  const app = createApp();
  const server = app.listen(0);
  try {
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const base = `http://127.0.0.1:${port}`;

    const rOrders = await fetch(`${base}/api/v1/razorpay/live/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ planId: PLAN_ID }),
    });
    assert.equal(rOrders.status, 503);

    const rWebhook = await fetch(`${base}/api/v1/razorpay/live/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'payment.captured' }),
    });
    assert.equal(rWebhook.status, 503);

    const rMode = await fetch(`${base}/api/v1/billing/mode`);
    assert.equal(rMode.status, 200);
    const mode = (await rMode.json()) as Record<string, unknown>;
    assert.equal(mode.mode, 'test');
    assert.equal(mode.liveEnabled, false);
    assert.equal(mode.monetizationEnabled, false);
    assert.equal(mode.provider, 'razorpay');
  } finally {
    server.close();
  }
});

test('canAccess supports razorpay provider strictly with ownership, verification, active status, and expiry', () => {
  const gates = {
    monetization_enabled: true,
    verifiedProvider: 'razorpay' as const,
    explicitActivation: true,
  };
  const validSub = {
    user_id: 'user-1',
    status: 'active' as const,
    starts_at: '2026-12-01T00:00:00.000Z',
    ends_at: '2027-01-01T00:00:00.000Z',
    verified_at: '2026-12-01T00:00:00.000Z',
    provider: 'razorpay' as const,
    external_ref: 'pay_123',
  };

  assert.equal(canAccess('future_premium', 'user-1', gates, [validSub], [], NOW), true);
  assert.equal(canAccess('future_premium', 'user-2', gates, [validSub], [], NOW), false);
  assert.equal(canAccess('future_premium', 'user-1', gates, [{ ...validSub, status: 'revoked' }], [], NOW), false);
  assert.equal(
    canAccess('future_premium', 'user-1', gates, [{ ...validSub, ends_at: '2026-12-20T00:00:00.000Z' }], [], NOW),
    false,
  );
  assert.equal(canAccess('future_premium', 'user-1', gates, [{ ...validSub, provider: 'google_play' }], [], NOW), false);
  assert.equal(canAccess('existing', 'user-2', gates, [], [], NOW), true);
});
