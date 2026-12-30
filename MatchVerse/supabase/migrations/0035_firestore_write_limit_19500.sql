-- Increase Firestore Spark daily write soft limit default from 18000 to 19500
-- while keeping the 20000 Spark free-tier hard cap headroom (500 writes safety margin).
-- Paid billing remains disabled.

CREATE OR REPLACE FUNCTION public.reserve_firestore_quota(
  p_op text,
  p_subsystem text,
  p_count integer,
  p_read_limit integer DEFAULT 45000,
  p_write_limit integer DEFAULT 19500,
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

REVOKE EXECUTE ON FUNCTION public.reserve_firestore_quota(text, text, integer, integer, integer, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_firestore_quota(text, text, integer, integer, integer, integer, integer) TO service_role;
