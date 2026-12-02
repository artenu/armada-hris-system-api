-- KPI period creation in the standalone API. In Supabase a pg_cron job ran
-- auto_create_kpi_period() on the 5th of every month; the standalone backend has no
-- scheduler, so after the last period was locked HCGA had no way to start the next one.
-- create_kpi_period lets HCGA create the next period explicitly. Rules: HCGA/Super Admin
-- only, one month long (28-31 days), starts after the latest existing period, at most one
-- created-but-unopened period at a time, unique code (defaults to the legacy "BULAN YYYY"
-- of the end date). The period is created with status 'open', as the cron did; documents
-- are still created only by open_kpi_operational_period. Every creation is audited.
-- Applied automatically only to local armada_ass_dev; staging/production need approval.
BEGIN;
DO $$ BEGIN
 IF current_database() NOT IN ('armada_ass_dev','armada_ass_staging') OR current_user<>'postgres'
 OR inet_server_addr() IS NULL OR host(inet_server_addr()) NOT IN ('127.0.0.1','::1')
 THEN RAISE EXCEPTION 'Local armada_ass_dev/postgres required'; END IF;
END $$;

CREATE OR REPLACE FUNCTION public.create_kpi_period(p_start date, p_end date, p_code text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_me uuid := public.kpi_current_employee_id();
  v_months text[] := array['JANUARI','FEBRUARI','MARET','APRIL','MEI','JUNI','JULI','AGUSTUS','SEPTEMBER','OKTOBER','NOVEMBER','DESEMBER'];
  v_code text;
  v_last date;
  v_pending text;
  v_period public.kpi_periods%rowtype;
BEGIN
  IF NOT (public.is_super_admin() OR public.has_role('function_admin'::public.app_role,'HCGA')) THEN
    RAISE EXCEPTION 'Hanya HCGA yang dapat membuat periode KPI';
  END IF;
  IF p_start IS NULL OR p_end IS NULL THEN
    RAISE EXCEPTION 'Tanggal mulai dan tanggal selesai periode wajib diisi';
  END IF;
  IF (p_end - p_start + 1) NOT BETWEEN 28 AND 31 THEN
    RAISE EXCEPTION 'Periode KPI harus satu bulan (28 sampai 31 hari)';
  END IF;

  -- One creation at a time, so the sequence and "one unopened period" checks hold.
  PERFORM pg_advisory_xact_lock(hashtext('public.create_kpi_period'));

  SELECT p.code INTO v_pending FROM public.kpi_periods p
  WHERE p.status IN ('draft','open','measurement','review')
    AND NOT EXISTS (SELECT 1 FROM public.kpi_cycle_reviews r WHERE r.period_id = p.id)
  ORDER BY p.start_date LIMIT 1;
  IF v_pending IS NOT NULL THEN
    RAISE EXCEPTION 'Periode % belum dibuka. Buka periode itu terlebih dahulu', v_pending;
  END IF;

  SELECT max(p.end_date) INTO v_last FROM public.kpi_periods p;
  IF v_last IS NOT NULL AND p_start <= v_last THEN
    RAISE EXCEPTION 'Periode baru harus dimulai setelah periode terakhir yang berakhir %', to_char(v_last, 'DD-MM-YYYY');
  END IF;

  v_code := nullif(btrim(coalesce(p_code, '')), '');
  IF v_code IS NULL THEN
    v_code := v_months[extract(month FROM p_end)::int] || ' ' || extract(year FROM p_end)::int;
  END IF;
  IF length(v_code) > 60 THEN
    RAISE EXCEPTION 'Kode periode maksimal 60 karakter';
  END IF;
  IF EXISTS (SELECT 1 FROM public.kpi_periods p WHERE upper(p.code) = upper(v_code)) THEN
    RAISE EXCEPTION 'Kode periode % sudah digunakan', v_code;
  END IF;

  INSERT INTO public.kpi_periods(code, start_date, end_date, status)
  VALUES (v_code, p_start, p_end, 'open')
  RETURNING * INTO v_period;

  INSERT INTO public.kpi_cycle_audit(actor_id, action, after_data)
  VALUES (v_me, 'period_created', jsonb_build_object('period_id', v_period.id, 'code', v_period.code,
    'start_date', v_period.start_date, 'end_date', v_period.end_date));

  RETURN to_jsonb(v_period);
END
$function$;

REVOKE ALL ON FUNCTION public.create_kpi_period(date,date,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_kpi_period(date,date,text) TO armada_app_dev;
COMMIT;
