-- Test QR receipts only. No live subscription or entitlement writes.
create table public.mv_preview_receipts(
 id uuid primary key,
 account uuid not null references auth.users(id),
 plan text not null,
 plan_version integer not null,
 coupon text,
 coupon_version integer,
 quoted integer not null check (quoted>0),
 amount integer not null check(amount>=100 and amount<=quoted),
 provider text unique, payment text unique,
 created_at timestamptz not null default now(),
 closes_at timestamptz not null,
 verified_at timestamptz, access_until timestamptz,
 check((verified_at is null)=(payment is null)),
 foreign key(plan,plan_version) references public.mv_config_versions(key,version),
 foreign key(coupon,coupon_version) references public.mv_config_versions(key,version)
);
create index mv_preview_owner on public.mv_preview_receipts(account,created_at desc);
create index mv_preview_coupon on public.mv_preview_receipts(coupon,closes_at);
alter table public.mv_preview_receipts enable row level security;
revoke all on public.mv_preview_receipts from public,anon,authenticated;
grant select,update,insert on public.mv_preview_receipts to service_role;
create function public.mv_reserve_preview(p_id uuid,p_user uuid,p_plan text,p_coupon text,p_tester boolean)
returns integer language plpgsql set search_path='' as $$
declare
 p jsonb; c jsonb; items jsonb; base integer; price integer; discount integer; expiry timestamptz;
begin
 if p_plan not like 'plan:%' or (p_coupon is not null and p_coupon not like 'coupon:%') then raise exception 'Invalid product';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_user::text,0));
 if p_coupon is not null then perform pg_advisory_xact_lock(hashtextextended(p_coupon,1));end if;
 items:=public.mv_config_snapshot()->'items';
 select v into p from jsonb_array_elements(items) v where v->>'key'=p_plan and
 ((v->>'audience'='test' and p_tester) or (v->>'audience'='selected' and (v->'targets') ? p_user::text));
 if p is null then raise exception 'No eligible plan';end if;
 base:=(p#>>'{payload,price}')::int; price:=base;
 expiry:=least(now()+interval '15 minutes',(p->>'ends_at')::timestamptz);
 if p_coupon is not null then
   select v into c from jsonb_array_elements(items) v where v->>'key'=p_coupon and
    ((v->>'audience'='test' and p_tester) or (v->>'audience'='selected' and (v->'targets') ? p_user::text));
   if c is null or c#>>'{payload,plan}'<>split_part(p_plan,':',2) or base<(c#>>'{payload,minimum}')::int then raise exception 'Invalid coupon';end if;
   if (select count(*) from public.mv_preview_receipts where coupon=p_coupon and (verified_at is not null or closes_at>now()))>=(c#>>'{payload,total}')::int
     or (select count(*) from public.mv_preview_receipts where account=p_user and coupon=p_coupon and (verified_at is not null or closes_at>now()))>=(c#>>'{payload,perUser}')::int then raise exception 'Coupon limit';end if;
   if c#>>'{payload,eligibility}'='first' and exists(select 1 from public.mv_preview_receipts where account=p_user and (verified_at is not null or closes_at>now())) then raise exception 'First purchase only';end if;
   discount:=(c#>>'{payload,value}')::int;
   price:=base-case when c#>>'{payload,discount}'='percent' then floor(base::numeric*discount/100)::int else discount end;
   expiry:=least(expiry,(c->>'ends_at')::timestamptz);
 end if;
 if expiry < now()+interval '14 minutes' or price<100 then raise exception 'Not available';end if;
 insert into public.mv_preview_receipts(id,account,plan,plan_version,coupon,coupon_version,quoted,amount,closes_at)
 values(p_id,p_user,p_plan,(p->>'version')::int,p_coupon,(c->>'version')::int,base,price,expiry);
 return price;
end $$;
revoke all on function public.mv_reserve_preview(uuid,uuid,text,text,boolean) from public,anon,authenticated;
grant execute on function public.mv_reserve_preview(uuid,uuid,text,text,boolean) to service_role;
