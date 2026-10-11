-- V17 HCGA Pusat Absensi: report matrix, import, manual entry, quick fix,
-- shift master/patterns/overrides and operational periods. V17 read these
-- tables and views directly; the runtime role receives only HCGA-checked
-- projections and EXECUTE on the audited V17 functions, which re-check HCGA.
BEGIN;
DO $$ BEGIN
  IF current_database() <> 'armada_ass_dev' OR current_user <> 'postgres' THEN
    RAISE EXCEPTION 'This migration is restricted to local armada_ass_dev as postgres';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.api_attendance_admin_assert() RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $function$
BEGIN
  IF NOT (public.is_super_admin() OR public.has_role('function_admin'::public.app_role,'HCGA')) THEN
    RAISE EXCEPTION 'Akses administrasi absensi ditolak';
  END IF;
END $function$;
REVOKE ALL ON FUNCTION public.api_attendance_admin_assert() FROM PUBLIC;

-- Same sources as V17 loadAttendanceSettings(); override history keeps the V17 limit.
CREATE OR REPLACE FUNCTION public.api_attendance_admin_settings() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $function$
BEGIN
  PERFORM public.api_attendance_admin_assert();
  RETURN jsonb_build_object(
    'shifts', coalesce((SELECT jsonb_agg(to_jsonb(s) ORDER BY s.code) FROM public.shifts s), '[]'::jsonb),
    'calendars', coalesce((SELECT jsonb_agg(jsonb_build_object('id',c.id,'code',c.code,'name',c.name,
      'effective_from',c.effective_from,'effective_until',c.effective_until,'is_active',c.is_active) ORDER BY c.code)
      FROM public.work_calendars c), '[]'::jsonb),
    'periods', coalesce((SELECT jsonb_agg(jsonb_build_object('id',p.id,'code',p.code,'start_date',p.start_date,
      'end_date',p.end_date,'status',p.status) ORDER BY p.start_date DESC) FROM public.attendance_periods p), '[]'::jsonb),
    'weekly_patterns', coalesce((SELECT jsonb_agg(to_jsonb(w) ORDER BY w.code) FROM public.weekly_shift_patterns w), '[]'::jsonb),
    'weekly_pattern_days', coalesce((SELECT jsonb_agg(to_jsonb(d) ORDER BY d.weekday) FROM public.weekly_shift_pattern_days d), '[]'::jsonb),
    'pattern_assignments', coalesce((SELECT jsonb_agg(to_jsonb(a) ORDER BY a.effective_from DESC) FROM public.employee_pattern_assignments a), '[]'::jsonb),
    'schedule_overrides', coalesce((SELECT jsonb_agg(to_jsonb(o) ORDER BY o.created_at DESC)
      FROM (SELECT * FROM public.employee_schedule_overrides ORDER BY created_at DESC LIMIT 100) o), '[]'::jsonb)
  );
END $function$;

-- Narrow roster for matrix ordering, lifecycle markers (KB/KR), quick fix and
-- fingerprint name matching. No financial, identity or contact fields.
CREATE OR REPLACE FUNCTION public.api_attendance_admin_roster() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $function$
BEGIN
  PERFORM public.api_attendance_admin_assert();
  RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('id',d.id,'employee_no',d.employee_no,'full_name',d.full_name,
    'status',d.status,'company_code',d.company_code,'position',d."position",'always_present',coalesce(d.always_present,false),
    'join_date',d.join_date,'inactive_date',d.inactive_date) ORDER BY d.employee_no) FROM public.employee_directory d), '[]'::jsonb);
END $function$;

CREATE OR REPLACE FUNCTION public.api_attendance_admin_daily(p_from date, p_to date) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $function$
BEGIN
  PERFORM public.api_attendance_admin_assert();
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from > 92 THEN
    RAISE EXCEPTION 'Rentang laporan absensi tidak valid';
  END IF;
  RETURN coalesce((SELECT jsonb_agg(to_jsonb(r) ORDER BY r.attendance_date, r.employee_no)
    FROM public.attendance_daily_directory r WHERE r.attendance_date BETWEEN p_from AND p_to), '[]'::jsonb);
END $function$;

CREATE OR REPLACE FUNCTION public.api_attendance_admin_period_calendar(p_period_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $function$
BEGIN
  PERFORM public.api_attendance_admin_assert();
  RETURN coalesce((SELECT jsonb_agg(to_jsonb(c) ORDER BY c.work_date, c.company_code)
    FROM public.operational_period_calendar_directory c WHERE c.attendance_period_id = p_period_id), '[]'::jsonb);
END $function$;

-- V17 inserted into public.shifts directly without logical_code, which is
-- NOT NULL; a first version uses its own code as the logical code, matching
-- how update_shift_version() derives later versions.
CREATE OR REPLACE FUNCTION public.api_create_shift(p_code text, p_name text, p_start_time time, p_end_time time,
  p_late_tolerance_minutes integer, p_break_minutes integer) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $function$
DECLARE v_id uuid; v_code text := nullif(trim(p_code),'');
BEGIN
  PERFORM public.api_attendance_admin_assert();
  IF v_code IS NULL OR nullif(trim(p_name),'') IS NULL THEN RAISE EXCEPTION 'Kode dan nama shift wajib diisi'; END IF;
  IF p_start_time IS NULL OR p_end_time IS NULL THEN RAISE EXCEPTION 'Jam kerja wajib diisi'; END IF;
  IF coalesce(p_late_tolerance_minutes,0) < 0 OR coalesce(p_break_minutes,0) < 0 THEN
    RAISE EXCEPTION 'Toleransi dan istirahat tidak boleh negatif';
  END IF;
  INSERT INTO public.shifts(code,logical_code,name,start_time,end_time,crosses_midnight,late_tolerance_minutes,break_minutes)
  VALUES(v_code,v_code,trim(p_name),p_start_time,p_end_time,p_end_time<=p_start_time,
    coalesce(p_late_tolerance_minutes,0),coalesce(p_break_minutes,60))
  RETURNING id INTO v_id;
  RETURN v_id;
END $function$;

REVOKE ALL ON FUNCTION public.api_attendance_admin_settings(), public.api_attendance_admin_roster(),
  public.api_attendance_admin_daily(date,date), public.api_attendance_admin_period_calendar(uuid),
  public.api_create_shift(text,text,time,time,integer,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.api_attendance_admin_settings(), public.api_attendance_admin_roster(),
  public.api_attendance_admin_daily(date,date), public.api_attendance_admin_period_calendar(uuid),
  public.api_create_shift(text,text,time,time,integer,integer) TO armada_app_dev;

-- Audited V17 functions; each checks HCGA/super admin internally.
GRANT EXECUTE ON FUNCTION
  public.import_attendance_fill_blanks(jsonb),
  public.manual_attendance_correction(uuid,date,time,time,public.attendance_day_status,text,boolean,boolean),
  public.manual_attendance_range(uuid,date,date,time,time,public.attendance_day_status,text),
  public.update_shift_version(uuid,text,time,time,integer,integer,date,date,date),
  public.assign_employee_shift(uuid,uuid,uuid,date,date),
  public.save_weekly_shift_pattern(uuid,text,text,text,jsonb),
  public.assign_weekly_pattern(uuid[],uuid,uuid,date,date),
  public.create_schedule_override(uuid[],date,date,uuid,boolean,text),
  public.recalculate_attendance_after_schedule(date,date),
  public.open_monthly_operational_period(date)
TO armada_app_dev;
COMMIT;
