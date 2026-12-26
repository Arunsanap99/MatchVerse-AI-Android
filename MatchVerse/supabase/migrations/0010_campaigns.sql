begin;
alter table public.promotions
 add column placements text[] not null default array['home','profile'] check(cardinality(placements) between 1 and 4 and placements <@ array['home','profile','resume','interview']),
 add column priority integer not null default 0 check(priority between 0 and 999),
 add column duration integer not null default 5 check(duration between 2 and 60),
 add column image_path text check(image_path ~ '^[0-9a-f-]{36}[.](jpg|png|webp)$'),
 add column creative text not null default 'custom' check(creative in ('custom','skillverse')),
 drop constraint if exists promotions_destination_check,
 add constraint promotions_https check(length(destination)<=2048 and destination ~ '^https://([a-zA-Z0-9-]+[.])+[a-zA-Z]{2,63}(/[^[:space:]]*)?$' and position(chr(92) in destination)=0),
 add constraint promotions_brand check(creative <> 'skillverse' or destination='https://skillverse.web.app');
grant delete on public.promotions to service_role;
update public.promotions set placements=array['home','profile','interview','resume'], creative='skillverse',
 title='Your Career Starts with the Right Skills.',
 body='Learn, Practice, Prepare and Get Hired with SkillVerse AI.',
 cta='Explore SkillVerse AI '||chr(8212)||' Free to Get Started'
 where title='Explore SkillVerse AI' and destination='https://skillverse.web.app' and cta='Explore SkillVerse AI';
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('campaign-media','campaign-media',true,524288,array['image/png','image/jpeg','image/webp']);
create table public.campaign_visits(
 promotion uuid references public.promotions(id) on delete cascade,
 visitor uuid not null, views bigint not null default 1, clicks bigint not null default 0,
 last_view timestamptz not null default now(),last_click timestamptz,
 primary key(promotion,visitor));
alter table public.campaign_visits enable row level security;
revoke all on public.campaign_visits from public,anon,authenticated;
create view public.campaign_totals as select promotion,sum(views) impressions,sum(clicks) clicks,
 count(*) filter(where clicks>0) unique_clicks from public.campaign_visits group by promotion;
revoke all on public.campaign_totals from public,anon,authenticated;
grant select on public.campaign_totals to service_role;
create function public.campaign_event(campaign uuid, device uuid, slot text, tapped boolean)
returns void language plpgsql security definer set search_path='' as $$
begin
 if device is null or not exists(select from public.promotions where id=campaign and enabled and slot=any(placements)
 and starts_at<=now() and (ends_at is null or ends_at>now())) then return; end if;
 insert into public.campaign_visits as v(promotion,visitor,clicks,last_click)
 values(campaign,device,case when tapped then 1 else 0 end,case when tapped then now() end)
 on conflict(promotion,visitor) do update set
 views=v.views+case when not tapped then 1 else 0 end,
 last_view=case when tapped then v.last_view else now() end,
 clicks=v.clicks+case when tapped then 1 else 0 end,
 last_click=case when tapped then now() else v.last_click end
 where (not tapped and v.last_view<=now()-interval '30 seconds')
 or (tapped and (v.last_click is null or v.last_click<v.last_view) and v.clicks<v.views);
end $$;
revoke all on function public.campaign_event(uuid,uuid,text,boolean) from public;
grant execute on function public.campaign_event(uuid,uuid,text,boolean) to anon,authenticated;
notify pgrst,'reload schema';
commit;