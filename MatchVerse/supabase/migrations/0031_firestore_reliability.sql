-- 0031_firestore_reliability.sql
-- Additive, backward-compatible distributed Firestore quota ledger & durable spill queue.
-- Service-role only (no anon/authenticated access).

BEGIN;

CREATE TABLE IF NOT EXISTS public.firestore_quota_daily (
  day_pt date PRIMARY KEY,
  reads integer NOT NULL DEFAULT 0 CHECK (reads >= 0),
  writes integer NOT NULL DEFAULT 0 CHECK (writes >= 0),
  deletes integer NOT NULL DEFAULT 0 CHECK (deletes >= 0),
  by_subsystem jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.firestore_spill_queue (
  id text PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('job', 'company', 'source')),
  source_id text,
  content_hash text,
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'done', 'dead_letter')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts integer NOT NULL DEFAULT 5 CHECK (max_attempts >= 1),
  next_try_at timestamptz NOT NULL DEFAULT now(),
  claimed_by text,
  claimed_until timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_firestore_spill_queue_claim
  ON public.firestore_spill_queue (status, next_try_at, claimed_until);

ALTER TABLE public.firestore_quota_daily ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.firestore_spill_queue ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.firestore_quota_daily FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.firestore_spill_queue FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.firestore_quota_daily TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.firestore_spill_queue TO service_role;

-- Atomic Pacific-Time daily quota reservation across Render & GitHub Actions runners.
CREATE OR REPLACE FUNCTION public.reserve_firestore_quota(
  p_op text,
  p_subsystem text,
  p_count integer,
  p_read_limit integer DEFAULT 45000,
  p_write_limit integer DEFAULT 18000,
  p_delete_limit integer DEFAULT 18000,
  p_subsystem_write_cap integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_day date := (timezone('America/Los_Angeles', now()))::date;
  v_row public.firestore_quota_daily%ROWTYPE;
  v_sub jsonb;
  v_sub_entry jsonb;
  v_sub_writes integer;
  v_sub_reads integer;
  v_sub_deletes integer;
BEGIN
  IF p_op NOT IN ('read', 'write', 'delete') OR p_count <= 0 THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'invalid_request');
  END IF;

  INSERT INTO public.firestore_quota_daily (day_pt)
  VALUES (v_day)
  ON CONFLICT (day_pt) DO NOTHING;

  SELECT * INTO v_row
  FROM public.firestore_quota_daily
  WHERE day_pt = v_day
  FOR UPDATE;

  v_sub := COALESCE(v_row.by_subsystem, '{}'::jsonb);
  v_sub_entry := COALESCE(v_sub -> p_subsystem, '{}'::jsonb);
  v_sub_reads := COALESCE((v_sub_entry ->> 'reads')::integer, 0);
  v_sub_writes := COALESCE((v_sub_entry ->> 'writes')::integer, 0);
  v_sub_deletes := COALESCE((v_sub_entry ->> 'deletes')::integer, 0);

  IF p_op = 'read' THEN
    IF v_row.reads + p_count > p_read_limit THEN
      RETURN jsonb_build_object('allowed', false, 'reason', 'global_read_limit', 'day_pt', v_day, 'reads', v_row.reads, 'writes', v_row.writes, 'deletes', v_row.deletes);
    END IF;
    v_row.reads := v_row.reads + p_count;
    v_sub_reads := v_sub_reads + p_count;
  ELSIF p_op = 'write' THEN
    IF v_row.writes + p_count > p_write_limit THEN
      RETURN jsonb_build_object('allowed', false, 'reason', 'global_write_limit', 'day_pt', v_day, 'reads', v_row.reads, 'writes', v_row.writes, 'deletes', v_row.deletes);
    END IF;
    IF p_subsystem_write_cap IS NOT NULL AND v_sub_writes + p_count > p_subsystem_write_cap THEN
      RETURN jsonb_build_object('allowed', false, 'reason', 'subsystem_write_cap', 'day_pt', v_day, 'reads', v_row.reads, 'writes', v_row.writes, 'deletes', v_row.deletes, 'subsystem_writes', v_sub_writes);
    END IF;
    v_row.writes := v_row.writes + p_count;
    v_sub_writes := v_sub_writes + p_count;
  ELSE
    IF v_row.deletes + p_count > p_delete_limit THEN
      RETURN jsonb_build_object('allowed', false, 'reason', 'global_delete_limit', 'day_pt', v_day, 'reads', v_row.reads, 'writes', v_row.writes, 'deletes', v_row.deletes);
    END IF;
    v_row.deletes := v_row.deletes + p_count;
    v_sub_deletes := v_sub_deletes + p_count;
  END IF;

  v_sub := jsonb_set(
    v_sub,
    ARRAY[p_subsystem],
    jsonb_build_object('reads', v_sub_reads, 'writes', v_sub_writes, 'deletes', v_sub_deletes),
    true
  );

  UPDATE public.firestore_quota_daily
  SET reads = v_row.reads,
      writes = v_row.writes,
      deletes = v_row.deletes,
      by_subsystem = v_sub,
      updated_at = now()
  WHERE day_pt = v_day;

  RETURN jsonb_build_object(
    'allowed', true,
    'day_pt', v_day,
    'reads', v_row.reads,
    'writes', v_row.writes,
    'deletes', v_row.deletes,
    'subsystem_writes', v_sub_writes
  );
END;
$$;

-- Atomic lease-based claim using SKIP LOCKED (prevents duplicate concurrent replay & recovers expired leases).
CREATE OR REPLACE FUNCTION public.claim_firestore_spill_batch(
  p_worker_id text,
  p_limit integer DEFAULT 50,
  p_lease_seconds integer DEFAULT 180
)
RETURNS SETOF public.firestore_spill_queue
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  WITH candidate AS (
    SELECT q.id
    FROM public.firestore_spill_queue q
    WHERE (
      (q.status = 'pending' AND q.next_try_at <= now())
      OR (q.status = 'processing' AND (q.claimed_until IS NULL OR q.claimed_until < now()))
    )
    AND q.attempts < q.max_attempts
    ORDER BY q.next_try_at ASC, q.created_at ASC
    LIMIT GREATEST(1, LEAST(200, p_limit))
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.firestore_spill_queue q
  SET status = 'processing',
      claimed_by = p_worker_id,
      claimed_until = now() + make_interval(secs => GREATEST(30, LEAST(900, p_lease_seconds))),
      attempts = q.attempts + 1,
      updated_at = now()
  FROM candidate
  WHERE q.id = candidate.id
  RETURNING q.*;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.reserve_firestore_quota(text, text, integer, integer, integer, integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.claim_firestore_spill_batch(text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_firestore_quota(text, text, integer, integer, integer, integer, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_firestore_spill_batch(text, integer, integer) TO service_role;

COMMIT;
