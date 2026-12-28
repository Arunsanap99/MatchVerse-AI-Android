import { z } from 'zod';

export type BillingProvider = 'google_play' | 'revenuecat' | 'razorpay';
export type Subscription = {
  user_id: string;
  status: 'active' | 'trial' | 'expired' | 'revoked';
  starts_at: string;
  ends_at: string;
  verified_at: string;
  provider: BillingProvider;
  external_ref: string;
};
export interface BillingAdapter<P extends BillingProvider> {
  provider: P;
  verifySetup(): Promise<boolean>;
  verifyEvent(
    payload: Uint8Array,
    headers: Readonly<Record<string, string>>,
  ): Promise<Subscription & { provider: P }>;
}
export type GooglePlayAdapter = BillingAdapter<'google_play'>;
export type RevenueCatAdapter = BillingAdapter<'revenuecat'>;
export type Gates = {
  monetization_enabled: boolean;
  verifiedProvider: BillingProvider | null;
  explicitActivation: boolean;
};
export function freeSettings(requested = false): Gates {
  return { monetization_enabled: requested, verifiedProvider: null, explicitActivation: false };
}
export function billingActive(g: Gates) {
  return (
    g.monetization_enabled === true &&
    g.explicitActivation === true &&
    (g.verifiedProvider === 'google_play' ||
      g.verifiedProvider === 'revenuecat' ||
      g.verifiedProvider === 'razorpay')
  );
}
type Grant = { user_id: string; enabled: boolean; starts_at: string; ends_at: string };
export function canAccess(
  feature: 'existing' | 'future_premium',
  user: string,
  g: Gates = freeSettings(),
  subscriptions: Subscription[] = [],
  grants: Grant[] = [],
  now = Date.now(),
) {
  if (feature === 'existing' || !billingActive(g)) return true;
  const current = (v: { user_id: string; starts_at: string; ends_at: string }) =>
    !!user && v.user_id === user && Date.parse(v.starts_at) <= now && now < Date.parse(v.ends_at);
  return (
    grants.some((v) => v.enabled === true && current(v)) ||
    subscriptions.some(
      (v) =>
        v.provider === g.verifiedProvider &&
        current(v) &&
        Date.parse(v.verified_at) <= now &&
        !!v.external_ref &&
        (v.status === 'active' || v.status === 'trial'),
    )
  );
}
const revision = z.number().int().min(0);
export const flag = z.object({ monetization_enabled: z.boolean(), revision }).strict();
const common = {
  name: z.string().trim().min(1).max(100),
  enabled: z.boolean(),
  starts_at: z.string().datetime({ offset: true }),
  ends_at: z.string().datetime({ offset: true }).nullable(),
};
const discount = z.number().int().min(1).max(100);
const plan_id = z.string().uuid().nullable();
export const item = z
  .discriminatedUnion('kind', [
    z
      .object({
        ...common,
        kind: z.literal('plan'),
        cadence: z.enum(['monthly', 'yearly', 'promotional']),
        amount_minor: z.number().int().min(0).max(100000000),
      })
      .strict(),
    z
      .object({
        ...common,
        kind: z.literal('coupon'),
        plan_id,
        code: z.string().regex(/^[A-Z0-9_-]{4,32}$/),
        discount_percent: discount,
      })
      .strict(),
    z.object({ ...common, kind: z.literal('campaign'), plan_id, discount_percent: discount }).strict(),
    z
      .object({ ...common, kind: z.literal('trial'), plan_id, trial_days: z.number().int().min(1).max(365) })
      .strict(),
    z
      .object({
        ...common,
        kind: z.literal('grant'),
        user_id: z.string().uuid(),
        ends_at: z.string().datetime({ offset: true }),
      })
      .strict(),
  ])
  .refine((v) => !v.ends_at || Date.parse(v.ends_at) > Date.parse(v.starts_at), 'End must follow start');
export const change = z.object({ revision, item }).strict();
