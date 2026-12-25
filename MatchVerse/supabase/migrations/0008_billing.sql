-- Only the server can manage preparation data. No provider credentials or checkout.
create table public.billing_settings (
 id boolean primary key default true check(id),
 monetization_enabled boolean not null default false,
 changed_by uuid,
 revision integer not null default 0
);
insert into public.billing_settings default values;
create table public.billing_items (
 id uuid primary key default gen_random_uuid(),
 kind text not null check(kind in ('plan','coupon','campaign','trial','grant')),
 name text not null check(length(trim(name)) between 1 and 100),
 enabled boolean not null default false,
 starts_at timestamptz not null,
 ends_at timestamptz check(ends_at>starts_at),
 cadence text check(cadence in ('monthly','yearly','promotional')),
 amount_minor integer check(amount_minor between 0 and 100000000),
 currency text not null default 'INR' check(currency='INR'),
 code text unique check(code ~ '^[A-Z0-9_-]{4,32}$'),
 discount_percent integer check(discount_percent between 1 and 100),
 trial_days integer check(trial_days between 1 and 365),
 user_id uuid references auth.users(id) on delete cascade,
 plan_id uuid references public.billing_items(id),
 changed_by uuid not null,
 revision integer not null default 1,
 check ((kind='plan')=(cadence is not null) and (kind='plan')=(amount_minor is not null)),
 check ((kind='coupon')=(code is not null)),
 check ((kind in ('campaign','coupon'))=(discount_percent is not null)),
 check ((kind='trial')=(trial_days is not null)),
 check ((kind='grant')=(user_id is not null)),
 check (kind<>'grant' or ends_at is not null),
 check (kind<>'plan' or plan_id is null)
);
create index billing_grants on public.billing_items(user_id,ends_at) where enabled;
create index billing_catalog on public.billing_items(kind,starts_at desc);
create table public.billing_subscriptions (
 id uuid primary key default gen_random_uuid(),
 user_id uuid not null references auth.users(id) on delete cascade,
 plan_id uuid references public.billing_items(id),
 provider text not null check(provider in ('google_play','revenuecat')),
 external_ref text not null,
 status text not null check(status in ('trial','active','expired','revoked')),
 starts_at timestamptz not null,
 ends_at timestamptz not null check(ends_at>starts_at),
 verified_at timestamptz not null,
 unique(provider,external_ref)
);
create index billing_owner on public.billing_subscriptions(user_id,ends_at);
create table public.billing_ledger (
 provider text not null check(provider in ('google_play','revenuecat')),
 event_id text not null,
 primary key(provider,event_id),
 amount_minor bigint not null check(amount_minor<>0),
 currency text not null check(currency='INR'),
 occurred_at timestamptz not null
);
create table public.billing_audit (
 id bigint generated always as identity primary key,
 actor uuid not null, target text not null, action text not null,
 before_value jsonb, after_value jsonb not null, created_at timestamptz not null default now()
);
create function public.billing_log() returns trigger language plpgsql security definer
 set search_path='' as $$
begin
 if not exists(select 1 from public.profiles where id=new.changed_by and role='admin') then
   raise exception 'Admin required' using errcode='42501';
 end if;
 if tg_op='UPDATE' then
   new.revision:=old.revision+1;
   if tg_table_name='billing_items' then
     if new.kind<>old.kind then raise exception 'Immutable kind'; end if;
   end if;
 end if;
 if tg_table_name='billing_items' then
   if new.plan_id is not null and not exists(select 1 from public.billing_items where id=new.plan_id and kind='plan') then
     raise exception 'Unknown plan' using errcode='23503';
   end if;
 end if;
 insert into public.billing_audit(actor,target,action,before_value,after_value)
 values(new.changed_by,tg_table_name||'/'||new.id::text,tg_op,to_jsonb(old),to_jsonb(new));
 return new;
end $$;
revoke all on function public.billing_log() from public,anon,authenticated;
create trigger billing_config_log before update on public.billing_settings for each row execute function public.billing_log();
create trigger billing_item_log before insert or update on public.billing_items for each row execute function public.billing_log();
alter table public.billing_settings enable row level security;
alter table public.billing_items enable row level security;
alter table public.billing_subscriptions enable row level security;
alter table public.billing_ledger enable row level security;
alter table public.billing_audit enable row level security;
revoke all on public.billing_settings,public.billing_items,public.billing_subscriptions,public.billing_ledger,public.billing_audit from public,anon,authenticated,service_role;
grant select on public.billing_settings,public.billing_items,public.billing_subscriptions,public.billing_ledger,public.billing_audit to service_role;
grant update(monetization_enabled,changed_by) on public.billing_settings to service_role;
grant insert, update on public.billing_items to service_role;
create view public.billing_revenue with(security_invoker=true) as
 select coalesce(sum(amount_minor) filter(where amount_minor>0),0) gross,
 coalesce(-sum(amount_minor) filter(where amount_minor<0),0) refunds,
 coalesce(sum(amount_minor),0) net,
 coalesce(sum(amount_minor) filter(where occurred_at>=now()-interval '30 days'),0) last30,
 count(*) events from public.billing_ledger;
revoke all on public.billing_revenue from public,anon,authenticated;
grant select on public.billing_revenue to service_role;
