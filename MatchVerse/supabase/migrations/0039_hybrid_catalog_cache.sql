-- MatchVerse Migration 0039: Durable, quota-efficient shared hybrid catalog cache
-- Survives Render Free Tier ephemeral restarts and avoids Firestore read exhaustion.
-- Non-destructive: does not modify any existing jobs, companies, or user data.

CREATE TABLE IF NOT EXISTS public.mv_catalog_cache (
  cache_key text PRIMARY KEY,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.mv_catalog_cache ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.mv_catalog_cache FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.mv_catalog_cache TO service_role;
