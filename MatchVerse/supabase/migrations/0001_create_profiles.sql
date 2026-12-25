-- MatchVerse Phase 1: Hardened Candidate Profiles & Strict RLS Policies
-- Non-destructive and safe for a fresh database.
-- DO NOT run automatically — review and execute manually in Supabase SQL Editor.

-- 1. Table definition
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text,
  full_name text,
  phone text,
  headline text,
  location text,
  avatar_url text,
  role text not null default 'candidate' check (role in ('candidate', 'admin')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 2. Trigger function: keep updated_at current (fixed search_path)
create or replace function public.handle_profiles_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- 3. Trigger function: block client modification of immutable/server-controlled columns
create or replace function public.prevent_profile_immutable_changes()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user in ('anon', 'authenticated') then
    if new.id is distinct from old.id then
      raise exception 'Column id cannot be modified by clients';
    end if;
    if new.email is distinct from old.email then
      raise exception 'Column email is managed by auth and cannot be modified by clients';
    end if;
    if new.role is distinct from old.role then
      raise exception 'Column role is server-controlled and cannot be modified by clients';
    end if;
    if new.created_at is distinct from old.created_at then
      raise exception 'Column created_at cannot be modified by clients';
    end if;
  end if;
  return new;
end;
$$;

-- 4. Trigger function: auto-create a candidate profile on auth.users signup
--    Always hardcodes role = 'candidate' (ignores raw_user_meta_data.role).
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, email, full_name, phone, role)
  values (
    new.id,
    new.email,
    nullif(trim(coalesce(new.raw_user_meta_data ->> 'full_name', '')), ''),
    nullif(trim(coalesce(new.raw_user_meta_data ->> 'phone', '')), ''),
    'candidate'
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

-- 5. Lock down direct RPC execution of trigger functions
revoke all on function public.handle_profiles_updated_at() from public, anon, authenticated;
revoke all on function public.prevent_profile_immutable_changes() from public, anon, authenticated;
revoke all on function public.handle_new_user() from public, anon, authenticated;

-- 6. Attach triggers (idempotent drop-and-create of these triggers only)
drop trigger if exists trg_profiles_updated_at on public.profiles;
create trigger trg_profiles_updated_at
  before update on public.profiles
  for each row execute function public.handle_profiles_updated_at();

drop trigger if exists trg_profiles_immutable on public.profiles;
create trigger trg_profiles_immutable
  before update on public.profiles
  for each row execute function public.prevent_profile_immutable_changes();

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- 7. Backfill any pre-existing auth.users rows safely (non-destructive, idempotent)
insert into public.profiles (id, email, full_name, phone, role)
select
  u.id,
  u.email,
  nullif(trim(coalesce(u.raw_user_meta_data ->> 'full_name', '')), ''),
  nullif(trim(coalesce(u.raw_user_meta_data ->> 'phone', '')), ''),
  'candidate'
from auth.users u
on conflict (id) do nothing;

-- 8. Explicit table & column-level privileges (least privilege)
revoke all on table public.profiles from anon, authenticated;

grant select on table public.profiles to authenticated;
grant insert (id, full_name, phone, headline, location, avatar_url)
  on table public.profiles to authenticated;
grant update (full_name, phone, headline, location, avatar_url)
  on table public.profiles to authenticated;

-- Server/admin role retains full access via Supabase service_role (bypasses RLS)
grant all on table public.profiles to service_role;

-- 9. Row Level Security (strict, non-recursive, initPlan-optimized)
alter table public.profiles enable row level security;

drop policy if exists "profiles_select_own" on public.profiles;
create policy "profiles_select_own"
  on public.profiles
  for select
  to authenticated
  using ((select auth.uid()) = id);

drop policy if exists "profiles_insert_own" on public.profiles;
create policy "profiles_insert_own"
  on public.profiles
  for insert
  to authenticated
  with check ((select auth.uid()) = id and role = 'candidate');

drop policy if exists "profiles_update_own" on public.profiles;
create policy "profiles_update_own"
  on public.profiles
  for update
  to authenticated
  using ((select auth.uid()) = id)
  with check ((select auth.uid()) = id);
