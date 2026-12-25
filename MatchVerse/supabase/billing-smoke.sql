begin;
do $$
declare a uuid; u uuid; p uuid; c uuid;
begin
 select id into strict a from public.profiles where role='admin' limit 1;
 select id into u from public.profiles where role='candidate' limit 1;
 if (select monetization_enabled from public.billing_settings) is distinct from false then raise exception 'Expected free'; end if;
 if (select count(*) from pg_class where relnamespace='public'::regnamespace and relname in ('billing_items','billing_settings','billing_audit','billing_subscriptions','billing_ledger') and relrowsecurity)=5 then null; else raise exception 'Missing RLS'; end if;
 if exists(select from pg_class where relnamespace='public'::regnamespace and relname like 'billing_%' and relkind in ('r','v') and (has_table_privilege('anon',oid,'SELECT,INSERT,UPDATE,DELETE') or has_table_privilege('authenticated',oid,'SELECT,INSERT,UPDATE,DELETE'))) then raise exception 'Exposed'; end if;
 if has_table_privilege('service_role','public.billing_ledger','INSERT') then raise exception 'Ledger writable'; end if;
 perform set_config('test.actor',a::text,true);
 perform set_config('test.candidate',coalesce(u,gen_random_uuid())::text,true);
end $$;
set local role service_role;
do $$
declare a uuid:=current_setting('test.actor')::uuid; p uuid; c uuid;
begin
 begin
 update public.billing_settings set monetization_enabled=true,changed_by=current_setting('test.candidate')::uuid;
 raise exception 'Unauthorized mutation';
 exception when insufficient_privilege then null; end;
 update public.billing_settings set monetization_enabled=true,changed_by=a;
 if not exists(select from public.billing_settings where monetization_enabled) then raise exception 'toggle';end if;
 insert into public.billing_items(kind,name,starts_at,cadence,amount_minor,changed_by) values('plan','Rollback',now(),'monthly',100,a) returning id into p;
 insert into public.billing_items(kind,name,starts_at,plan_id,code,discount_percent,changed_by) values('coupon','Rollback',now()+interval '1 day',p,'ROLLBACK'||upper(substr(p::text,1,6)),30,a) returning id into c;
 update public.billing_items set enabled=true where id=c;
 update public.billing_items set enabled=false where id=c;
 insert into public.billing_items(kind,name,starts_at,plan_id,trial_days,changed_by) values('trial','Rollback',now(),p,14,a);
 insert into public.billing_items(kind,name,starts_at,plan_id,discount_percent,changed_by) values('campaign','Rollback',now(),p,20,a);
 insert into public.billing_items(kind,name,starts_at,ends_at,user_id,changed_by) values('grant','Rollback',now(),now()+interval '1 day',a,a);
 if (select count(*) from public.billing_audit where target='billing_items/'||c::text)<>3 then raise exception 'audit'; end if;
 if (select revision from public.billing_items where id=c)<>3 then raise exception 'revision'; end if;
end $$;
rollback;