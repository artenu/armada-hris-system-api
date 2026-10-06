-- Employee Attendance V1: preserve legacy SQL and RLS. No table writes granted.
BEGIN;
DO $$ BEGIN
  IF current_database() <> 'armada_ass_dev' OR current_user <> 'postgres'
     OR inet_server_addr() IS NULL OR host(inet_server_addr()) NOT IN ('127.0.0.1','::1') THEN
    RAISE EXCEPTION 'Local armada_ass_dev/postgres connection required';
  END IF;
END $$;

-- The baseline has default PUBLIC EXECUTE, including unguarded bulk processing.
-- Remove that implicit attendance access; do not add admin grants in this slice.
DO $$ DECLARE f record; BEGIN
  FOR f IN SELECT p.oid::regprocedure AS signature FROM pg_proc p
    JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.proname = ANY(ARRAY[
      'employee_desktop_checkin','employee_desktop_checkout','get_my_today_attendance',
      'get_my_attendance_history','get_my_attendance_periods','get_attendance_dashboard_detail',
      'manual_attendance_correction','manual_attendance_entry','manual_attendance_range',
      'submit_attendance_correction','process_attendance_day','process_attendance_range',
      'recalculate_attendance_after_schedule','recalculate_attendance_metrics',
      '_recalculate_attendance_metrics_core','import_attendance_fill_blanks','ingest_attendance_log',
      'resolve_employee_schedule','resolve_employee_by_fingerprint','assign_employee_shift',
      'assign_shift_by_location','assign_weekly_pattern','save_weekly_shift_pattern',
      'create_schedule_override','update_shift_version','my_attendance_widget_flags'])
  LOOP EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f.signature); END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION public.employee_desktop_checkin(numeric,numeric,numeric,text),
  public.employee_desktop_checkout(numeric,numeric,numeric,text),
  public.get_my_today_attendance(), public.get_my_attendance_history(date,date)
TO armada_app_dev;
COMMIT;
