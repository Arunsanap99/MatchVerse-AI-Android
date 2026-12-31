-- Zero-sampling-limit active-company query using EXISTS over public.jobs.
-- Non-destructive: preserves all historical company records, saved jobs, and applications.

CREATE OR REPLACE FUNCTION public.list_active_companies(
  p_search text DEFAULT '',
  p_limit integer DEFAULT 20,
  p_offset integer DEFAULT 0,
  p_max_age_days integer DEFAULT 30
)
RETURNS TABLE (
  id uuid,
  slug text,
  name text,
  website text,
  careers_url text,
  logo_url text,
  industry text,
  location text,
  total_active bigint
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH filtered AS (
    SELECT
      c.id,
      c.slug,
      c.name,
      c.website,
      c.careers_url,
      c.logo_url,
      c.industry,
      c.location
    FROM public.companies c
    WHERE (p_search = '' OR c.name ILIKE '%' || p_search || '%')
      AND EXISTS (
        SELECT 1
        FROM public.jobs j
        WHERE j.company_id = c.id
          AND j.status = 'published'
          AND (j.apply_url_kind IS NULL OR j.apply_url_kind = 'direct')
          AND (j.expires_at IS NULL OR j.expires_at > now())
          AND COALESCE(j.posted_at, j.first_discovered_at, j.created_at) >= now() - make_interval(days => GREATEST(1, LEAST(365, p_max_age_days)))
      )
  )
  SELECT
    f.id,
    f.slug,
    f.name,
    f.website,
    f.careers_url,
    f.logo_url,
    f.industry,
    f.location,
    COUNT(*) OVER () AS total_active
  FROM filtered f
  ORDER BY f.name ASC
  LIMIT GREATEST(1, LEAST(50, p_limit))
  OFFSET GREATEST(0, p_offset);
$$;

REVOKE EXECUTE ON FUNCTION public.list_active_companies(text, integer, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_active_companies(text, integer, integer, integer) TO anon, authenticated, service_role;

CREATE INDEX IF NOT EXISTS idx_jobs_company_active_freshness
  ON public.jobs (company_id, posted_at DESC NULLS LAST)
  WHERE status = 'published';
