import { it } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import {
  billingActive,
  canAccess,
  freeSettings,
  flag,
  item,
  type Subscription,
  type Gates,
} from '../src/services/billing.js';
const start = '2030-01-01T00:00:00.000Z',
  end = '2030-02-01T00:00:00.000Z',
  now = Date.parse(start);
const sub: Subscription = {
  user_id: 'u',
  starts_at: start,
  ends_at: end,
  status: 'active',
  verified_at: start,
  provider: 'google_play',
  external_ref: 'ref',
};
const live: Gates = { monetization_enabled: true, explicitActivation: true, verifiedProvider: 'google_play' };
it('defaults free and never gates existing functionality', () => {
  assert.equal(freeSettings().monetization_enabled, false);
  assert.equal(billingActive({...live, explicitActivation: 'false' as unknown as boolean}), false);
  assert.equal(canAccess('future_premium', 'u'), true);
  assert.equal(canAccess('existing', '', live), true);
  for (const g of [
    freeSettings(true),
    { ...live, explicitActivation: false },
    { ...live, verifiedProvider: null },
    { ...live, monetization_enabled: false },
  ]) {
    assert.equal(billingActive(g), false);
    assert.equal(canAccess('future_premium', 'u', g), true);
  }
  assert.equal(flag.safeParse({ ...live, revision: 1 }).success, false);
});
it('future entitlement checks bind owner, verification, expiry and provider', () => {
  const allowed = (s: Subscription) => canAccess('future_premium', 'u', live, [s], [], now);
  assert.equal(canAccess('future_premium', 'u', live), false);
  assert.ok(allowed(sub));
  assert.ok(allowed({ ...sub, status: 'trial' }));
  for (const patch of [
    { user_id: 'other' },
    { status: 'expired' },
    { status: 'revoked' },
    { verified_at: end },
    { starts_at: end },
    { ends_at: start },
    { provider: 'revenuecat' },
  ] as Partial<Subscription>[])
    assert.equal(allowed({ ...sub, ...patch }), false);
  const grant = { ...sub, enabled: true };
  assert.ok(canAccess('future_premium', 'u', live, [], [grant], now));
  assert.equal(canAccess('future_premium', 'u', live, [], [grant], Date.parse(end)), false);
  assert.equal(canAccess('future_premium', 'u', live, [], [{ ...grant, enabled: false }], now), false);
});
it('rejects invalid schedules, discounts, negative amounts and activation fields', () => {
  const plan = {
    name: 'Monthly',
    enabled: false,
    starts_at: start,
    ends_at: end,
    kind: 'plan',
    cadence: 'monthly',
    amount_minor: 500,
  };
  for (const cadence of ['monthly', 'yearly', 'promotional'])
    assert.ok(item.safeParse({ ...plan, cadence }).success);
  for (const patch of [
    { ends_at: start },
    { amount_minor: -1 },
    { amount_minor: 1.5 },
    { explicitActivation: true },
  ])
    assert.equal(item.safeParse({ ...plan, ...patch }).success, false);
  const coupon = {
    kind: 'coupon',
    name: 'Coupon',
    code: 'GOOD',
    discount_percent: 100,
    plan_id: null,
    enabled: false,
    starts_at: start,
    ends_at: null,
  };
  assert.ok(item.safeParse(coupon).success);
  assert.equal(item.safeParse({ ...coupon, discount_percent: 101 }).success, false);
});
it('denies anonymous and candidate billing reads and writes before storage', async () => {
  const server = createApp({
    tokenVerifier: async () => ({ id: 'user', email: null, fullName: null, role: 'candidate' }),
  }).listen(0, '127.0.0.1');
  try {
    await new Promise((resolve) => server.once('listening', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw Error();
    for (const [method, path] of [
      ['GET', ''],
      ['PUT', '/settings'],
      ['POST', '/items'],
      ['PATCH', '/items/test'],
    ]) {
      for (const signed of [false, true]) {
        const res = await fetch('http://127.0.0.1:' + addr.port + '/api/v1/admin/billing' + path, {
          method,
          headers: signed ? { Authorization: 'Bearer candidate' } : {},
        });
        assert.equal(res.status, signed ? 403 : 401);
      }
    }
  } finally {
    server.close();
  }
});
