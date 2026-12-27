begin;
set local lock_timeout='2s';
do $check$
declare
 u uuid:=gen_random_uuid();
 k text:='plan:'||u;
 rev bigint:=(public.mv_config_snapshot()->>'revision')::bigint;
begin
 insert into public.mv_config_versions(key,version,state,audience,targets,payload,actor)
 values(k,1,'draft','selected',array[u],'{"price":1000}',u);
 if (public.mv_config_snapshot()->>'revision')::bigint<>rev then raise exception 'draft signalled';end if;
 insert into public.mv_config_versions(key,version,state,audience,targets,payload,actor,starts_at,ends_at)
 values(k,2,'published','selected',array[u],'{"price":1000}',u,now(),null),
 (k,3,'published','selected',array[u],'{"price":500}',u,now()+interval '1 hour',null),
 ('coupon:'||u,1,'published','selected',array[u],'{}',u,now()-interval '2 days',now()-interval '1 day');
 if not exists(select from jsonb_array_elements(public.mv_config_snapshot()->'items') x where x->>'key'=k and x->>'version'='2')
 or (public.mv_config_snapshot()->>'revision')::bigint<>rev+3 then raise exception 'schedule';end if;
 begin
 perform public.mv_reserve_preview(gen_random_uuid(),gen_random_uuid(),k,null,false);
 raise exception 'unauthorized';
 exception when others then if sqlerrm<>'No eligible plan' then raise;end if;end;
 begin
 perform public.mv_reserve_preview(gen_random_uuid(),u,k,'coupon:'||u,false);
 raise exception 'expired coupon';
 exception when others then if sqlerrm<>'Invalid coupon' then raise;end if;end;
 insert into public.mv_config_versions(key,version,state,audience,targets,payload,actor)
 values(k,4,'paused','selected',array[u],'{}',u);
 if exists(select from jsonb_array_elements(public.mv_config_snapshot()->'items') x where x->>'key'=k) then raise exception 'pause';end if;
 if not public.mv_consume(u,'resume',1) or public.mv_consume(u,'resume',1) then raise exception 'quota';end if;
 insert into public.mv_config_versions(key,version,state,audience,payload,actor)
 values('offer:'||u,1,'published','public','{"plan":"free","coupon":"","placement":"home"}',u);
 if not exists(select from jsonb_array_elements(public.mv_config_snapshot()->'items') x where x->>'key'='offer:'||u and x#>>'{payload,placement}'='home') then raise exception 'free home offer';end if;
 begin
 insert into public.mv_config_versions(key,version,state,audience,payload,actor)
 values(k,5,'published','public','{"price":100,"trialDays":0}',u);
 raise exception 'paid catalog accepted';
 exception when check_violation then null;end;
end $check$;
select 'passed' as rollback_checks;
rollback;
