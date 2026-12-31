-- MatchVerse Migration 0038:
-- 1. Safe batched backfill RPC (completes remaining first_discovered_at NULLs in ~14 fast calls, zero overwrites)
-- 2. Fast indexed list_fresh_jobs_page RPC (eliminates /jobs 503 timeouts & prevents incomplete/false counts)
-- 3. Conditional creation of missing freshness trigger and partial indexes
-- Non-destructive: preserves all historical jobs, saved jobs, applications, and companies.

-- 1. Batched backfill RPC (independent commit per call, never overwrites existing values)
CREATE OR REPLACE FUNCTION public.backfill_first_discovered_at_batch(p_batch_size integer DEFAULT 5000)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_updated integer;
  v_remaining bigint;
BEGIN
  WITH batch AS (
    SELECT id
    FROM public.jobs
    WHERE first_discovered_at IS NULL
      AND created_at IS NOT NULL
    LIMIT GREATEST(100, LEAST(10000, p_batch_size))
  )
  UPDATE public.jobs j
  SET first_discovered_at = j.created_at
  FROM batch b
  WHERE j.id = b.id
    AND j.first_discovered_at IS NULL;

  GET DIAGNOSTICS v_updated = ROW_COUNT;

  SELECT count(*) INTO v_remaining
  FROM public.jobs
  WHERE first_discovered_at IS NULL;

  RETURN jsonb_build_object('updated', v_updated, 'remaining_null', v_remaining);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.backfill_first_discovered_at_batch(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.backfill_first_discovered_at_batch(integer) TO service_role;

-- 2. Ensure immutability trigger exists (idempotent)
CREATE OR REPLACE FUNCTION public.mv_preserve_job_freshness_timestamps()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.first_discovered_at IS NULL THEN
      NEW.first_discovered_at := COALESCE(NEW.created_at, now());
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.first_discovered_at IS NOT NULL THEN
    NEW.first_discovered_at := OLD.first_discovered_at;
  ELSIF NEW.first_discovered_at IS NULL THEN
    NEW.first_discovered_at := COALESCE(OLD.created_at, now());
  END IF;

  IF OLD.posted_at IS NOT NULL THEN
    NEW.posted_at := OLD.posted_at;
  END IF;

  RETURN NEW;
END;
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'trg_mv_preserve_job_freshness_timestamps'
      AND tgrelid = 'public.jobs'::regclass
  ) THEN
    CREATE TRIGGER trg_mv_preserve_job_freshness_timestamps
      BEFORE INSERT OR UPDATE ON public.jobs
      FOR EACH ROW
      EXECUTE FUNCTION public.mv_preserve_job_freshness_timestamps();
  END IF;
END $$;

-- 3. Fast partial indexes for freshness + market + sort queries (idempotent)
CREATE INDEX IF NOT EXISTS idx_jobs_published_posted_at
  ON public.jobs (posted_at DESC NULLS LAST, id)
  WHERE status = 'published';

CREATE INDEX IF NOT EXISTS idx_jobs_published_company_name
  ON public.jobs (company_name ASC, id)
  WHERE status = 'published';

CREATE INDEX IF NOT EXISTS idx_jobs_published_null_posted_created
  ON public.jobs (created_at DESC, id)
  WHERE status = 'published' AND posted_at IS NULL;

-- 4. High-speed indexed public jobs RPC with exact total_count (prevents 503 timeouts & false counts)
CREATE OR REPLACE FUNCTION public.list_fresh_jobs_page(
  p_market text DEFAULT 'india',
  p_category text DEFAULT '',
  p_experience text DEFAULT '',
  p_remote boolean DEFAULT NULL,
  p_sort text DEFAULT 'newest',
  p_limit integer DEFAULT 25,
  p_offset integer DEFAULT 0,
  p_max_age_days integer DEFAULT 30
)
RETURNS TABLE (
  id uuid,
  title text,
  company_id uuid,
  company_name text,
  location text,
  country text,
  remote boolean,
  employment_type text,
  experience_level text,
  min_years integer,
  max_years integer,
  salary_min numeric,
  salary_max numeric,
  salary_currency text,
  salary_text text,
  apply_url text,
  apply_url_kind text,
  source_id text,
  sources jsonb,
  skills text[],
  posted_at timestamptz,
  first_discovered_at timestamptz,
  expires_at timestamptz,
  created_at timestamptz,
  total_count bigint
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH eligible AS (
    SELECT
      j.id, j.title, j.company_id, j.company_name, j.location, j.country,
      j.remote, j.employment_type, j.experience_level, j.min_years, j.max_years,
      j.salary_min, j.salary_max, j.salary_currency, j.salary_text,
      j.apply_url, j.apply_url_kind, j.source_id, j.sources, j.skills,
      j.posted_at, j.first_discovered_at, j.expires_at, j.created_at
    FROM public.jobs j
    WHERE j.status = 'published'
      AND (j.apply_url_kind IS NULL OR j.apply_url_kind = 'direct')
      AND (j.expires_at IS NULL OR j.expires_at > now())
      AND COALESCE(j.posted_at, j.first_discovered_at, j.created_at)
          >= now() - make_interval(days => GREATEST(1, LEAST(365, p_max_age_days)))
      AND (
        p_market = 'all'
        OR (
          j.source_id <> 'jobtech_sweden'
          AND (j.country ILIKE '%india%' OR j.location ILIKE '%india%')
        )
      )
      AND (p_remote IS NULL OR j.remote = p_remote)
      AND (
        p_category = ''
        OR (
          p_category = 'tech' AND (
            j.skills @> ARRAY['Tech']
            OR j.title ~* '(software|developer|engineer|data |devops|cloud|security|frontend|backend|full stack|ai/ml|machine learning|qa )'
          )
        )
        OR (
          p_category IN ('non-tech', 'nontech') AND (
            j.skills @> ARRAY['Non-Tech']
            OR j.title ~* '(sales|marketing|human resource|recruiter|talent acquisition|finance|accountant|business development|operations|customer support|customer success|content writer|copywriter|supply chain|logistics|procurement|legal|compliance|hr )'
          )
        )
      )
      AND (
        p_experience = ''
        OR (
          p_experience = 'fresher' AND (
            j.title ~* '(fresher|graduate|entry|junior)'
            OR j.experience_level ILIKE '%entry%'
          )
        )
        OR (
          p_experience IN ('intern', 'internship') AND (
            j.title ILIKE '%intern%'
            OR j.employment_type ILIKE '%intern%'
          )
        )
        OR (
          p_experience = 'experienced' AND (
            j.title ~* '(senior|staff|lead|principal|manager)'
          )
        )
      )
  )
  SELECT
    e.*,
    COUNT(*) OVER () AS total_count
  FROM eligible e
  ORDER BY
    CASE WHEN p_sort = 'company' THEN e.company_name END ASC NULLS LAST,
    CASE WHEN p_sort = 'title' THEN e.title END ASC NULLS LAST,
    CASE WHEN p_sort = 'salary' THEN e.salary_text END DESC NULLS LAST,
    CASE WHEN p_sort = 'oldest' THEN COALESCE(e.posted_at, e.first_discovered_at, e.created_at) END ASC NULLS LAST,
    CASE WHEN p_sort NOT IN ('company', 'title', 'salary', 'oldest') THEN COALESCE(e.posted_at, e.first_discovered_at, e.created_at) END DESC NULLS LAST,
    e.id ASC
  LIMIT GREATEST(1, LEAST(50, p_limit))
  OFFSET GREATEST(0, p_offset);
$$;

REVOKE EXECUTE ON FUNCTION public.list_fresh_jobs_page(text, text, text, boolean, text, integer, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_fresh_jobs_page(text, text, text, boolean, text, integer, integer, integer) TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
