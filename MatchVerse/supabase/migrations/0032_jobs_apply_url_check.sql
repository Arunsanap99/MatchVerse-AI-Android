-- 0032_jobs_apply_url_check.sql
-- Additive relaxation of public.jobs.jobs_apply_url_check so verified direct
-- recruitment contact channels (mailto:, tel:) and recoverable draft rows are
-- accepted without breaking existing HTTPS/HTTP vacancy URLs.

ALTER TABLE public.jobs
  DROP CONSTRAINT IF EXISTS jobs_apply_url_check;

ALTER TABLE public.jobs
  ADD CONSTRAINT jobs_apply_url_check CHECK (
    apply_url ~* '^https?://'
    OR apply_url ~* '^mailto:[^\s@]+@[^\s@]+\.[^\s@]+'
    OR apply_url ~* '^tel:\+?[0-9][0-9\-\s()]{6,20}$'
    OR (status = 'draft' AND (apply_url = '' OR apply_url IS NULL))
  );
