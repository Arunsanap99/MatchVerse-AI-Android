-- Real-time job freshness: separate original employer posted_at from immutable first_discovered_at.
-- Non-destructive: preserves all historical records and saved jobs.

ALTER TABLE public.jobs
  ADD COLUMN IF NOT EXISTS first_discovered_at timestamptz;

UPDATE public.jobs
SET first_discovered_at = created_at
WHERE first_discovered_at IS NULL AND created_at IS NOT NULL;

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

  -- On UPDATE: first_discovered_at is strictly immutable.
  IF OLD.first_discovered_at IS NOT NULL THEN
    NEW.first_discovered_at := OLD.first_discovered_at;
  ELSIF NEW.first_discovered_at IS NULL THEN
    NEW.first_discovered_at := COALESCE(OLD.created_at, now());
  END IF;

  -- On UPDATE: never overwrite or refresh an already-recorded original employer posted_at.
  IF OLD.posted_at IS NOT NULL THEN
    NEW.posted_at := OLD.posted_at;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_mv_preserve_job_freshness_timestamps ON public.jobs;
CREATE TRIGGER trg_mv_preserve_job_freshness_timestamps
  BEFORE INSERT OR UPDATE ON public.jobs
  FOR EACH ROW
  EXECUTE FUNCTION public.mv_preserve_job_freshness_timestamps();

CREATE INDEX IF NOT EXISTS idx_jobs_published_freshness
  ON public.jobs (posted_at DESC NULLS LAST, first_discovered_at DESC NULLS LAST)
  WHERE status = 'published';
