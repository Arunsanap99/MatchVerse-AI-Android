-- MatchVerse: Add promotions and billing_items to supabase_realtime safely
-- Non-destructive and idempotent.

do $$
begin
  alter publication supabase_realtime add table public.promotions;
exception
  when duplicate_object then null;
end $$;

do $$
begin
  alter publication supabase_realtime add table public.billing_items;
exception
  when duplicate_object then null;
end $$;
