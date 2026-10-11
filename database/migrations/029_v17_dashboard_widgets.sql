-- V17 HCGA and Director dashboard widgets: attendance chart / per-category
-- report for the active operational period, and the HCGA Command Center summary.
BEGIN;
DO $$ BEGIN
  IF current_database() <> 'armada_ass_dev' OR current_user <> 'postgres' THEN
    RAISE EXCEPTION 'This migration is restricted to local armada_ass_dev as postgres';
  END IF;
END $$;

-- V17 used periodChoices[0] (latest attendance period by start date) and
-- get_attendance_dashboard_detail(); the runtime role cannot read
-- attendance_periods, so the period is resolved here with the same rule.
CREATE OR REPLACE FUNCTION public.api_dashboard_attendance_detail() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $function$
DECLARE v_start date; v_end date;
BEGIN
  IF NOT (public.is_super_admin() OR public.has_role('function_admin'::public.app_role,'HCGA') OR public.is_director()) THEN
    RAISE EXCEPTION 'Akses ditolak.';
  END IF;
  SELECT start_date, end_date INTO v_start, v_end FROM public.attendance_periods ORDER BY start_date DESC LIMIT 1;
  IF v_start IS NULL THEN RETURN jsonb_build_object('period', NULL, 'rows', '[]'::jsonb); END IF;
  RETURN jsonb_build_object('period', jsonb_build_object('start_date', v_start, 'end_date', v_end),
    'rows', public.get_attendance_dashboard_detail(v_start, v_end));
END $function$;
REVOKE ALL ON FUNCTION public.api_dashboard_attendance_detail() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.api_dashboard_attendance_detail() TO armada_app_dev;
-- Audited V17 functions with their own HCGA/Director checks.
GRANT EXECUTE ON FUNCTION public.get_hcga_command_summary(), public.get_director_dashboard(uuid),
  public.get_attendance_dashboard_detail(date,date) TO armada_app_dev;
COMMIT;
