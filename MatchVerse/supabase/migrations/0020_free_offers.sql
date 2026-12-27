-- Free catalog entries may be visible to signed-in candidates.
-- Keep coupons, paid plans and test checkout out of public releases.
alter table public.mv_config_versions
  add constraint mv_config_free_catalog check (
    audience <> 'public' or key like 'feature:%' or
    (key like 'plan:%' and payload @> '{"price":0,"trialDays":0}'::jsonb) or
    (key like 'offer:%' and payload @> '{"plan":"free","coupon":""}'::jsonb)
  ),
  drop constraint mv_config_versions_check2;
