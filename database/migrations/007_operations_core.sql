-- Thin, self-scoped API functions. Existing calculation/transition bodies stay intact.
BEGIN;
DO $$ BEGIN
 IF current_database()<>'armada_ass_dev' OR current_user<>'postgres'
 OR inet_server_addr() IS NULL OR host(inet_server_addr()) NOT IN ('127.0.0.1','::1')
 THEN RAISE EXCEPTION 'Local armada_ass_dev/postgres required'; END IF;
END $$;

CREATE OR REPLACE FUNCTION public.ops_can_review_leave() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT public.is_super_admin() OR public.has_role('function_admin','HCGA') OR EXISTS
 (SELECT 1 FROM public.employees WHERE manager_id=public.my_employee_id())
 OR EXISTS(SELECT 1 FROM public.approval_steps WHERE approver_employee_id=public.my_employee_id());
$$;

CREATE OR REPLACE FUNCTION public.ops_request_types() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_object('code',code,'name',name,'description',description,
 'icon_code',icon_code,'sla_hours',sla_hours) ORDER BY name),'[]'::jsonb)
 FROM public.request_types WHERE is_active AND code NOT IN ('LEAVE','ATT_CORR')
 AND public.my_employee_id() IS NOT NULL;
$$;

CREATE OR REPLACE FUNCTION public.ops_requests(p_domain text,p_inbox boolean,p_id uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE emp uuid:=public.my_employee_id(); admin boolean:=public.is_super_admin() OR public.has_role('function_admin','HCGA'); result jsonb;
BEGIN
 IF emp IS NULL THEN RAISE EXCEPTION 'Akun belum terhubung'; END IF;
 IF p_domain NOT IN ('attendance','leave','requests','all') THEN RAISE EXCEPTION 'Domain tidak valid'; END IF;
 IF p_inbox AND ((p_domain<>'leave' AND NOT admin) OR (p_domain='leave' AND NOT public.ops_can_review_leave()))
 THEN RAISE EXCEPTION 'OPS_FORBIDDEN'; END IF;
 SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.submitted_at DESC),'[]'::jsonb) INTO result FROM (
  SELECT r.id,r.request_no,r.title,r.details,r.status,r.submitted_at,r.resolved_at,t.code type_code,t.name type_name,
   e.employee_no,e.full_name requester_name,
   CASE WHEN t.code='LEAVE' THEN jsonb_build_object('leave_type',r.payload->'leave_type','start_date',r.payload->'start_date',
    'end_date',r.payload->'end_date','days',r.payload->'days','work_dates',r.payload->'work_dates','excluded_dates',r.payload->'excluded_dates')
   WHEN t.code='ATT_CORR' THEN jsonb_build_object('attendance_date',d.attendance_date,'requested_first_in',c.requested_first_in,
    'requested_last_out',c.requested_last_out,'requested_status',c.requested_status,'reason',c.reason,'applied_at',c.applied_at)
   ELSE '{}'::jsonb END payload,
   CASE WHEN c.id IS NULL THEN NULL ELSE jsonb_build_object('date',d.attendance_date,'first_in',d.first_in,'last_out',d.last_out,
    'status',d.status,'shift_name',sh.name,'late_minutes',d.late_minutes,'early_leave_minutes',d.early_leave_minutes,'worked_minutes',d.worked_minutes) END attendance,
   s.approver_role,s.note approval_note,s.acted_at,coalesce(manager.full_name,'HCGA') current_approver,
   (s.status='pending' AND r.status IN ('submitted','in_review') AND (admin OR s.approver_employee_id=emp)) can_decide,
   (admin AND s.approver_employee_id IS DISTINCT FROM emp AND t.code='LEAVE') takeover_required,
   (r.requester_id=emp AND (r.status IN ('submitted','in_review') OR (admin AND r.status='approved' AND c.id IS NULL))) can_cancel,
   coalesce((SELECT jsonb_agg(jsonb_build_object('event',ev.event_type,'note',ev.note,'at',ev.created_at) ORDER BY ev.created_at)
    FROM public.request_events ev WHERE ev.request_id=r.id),'[]'::jsonb) timeline
  FROM public.service_requests r JOIN public.request_types t ON t.id=r.request_type_id
  JOIN public.employees e ON e.id=r.requester_id
  LEFT JOIN LATERAL (SELECT * FROM public.approval_steps z WHERE z.request_id=r.id
   ORDER BY CASE WHEN z.status='pending' THEN 0 ELSE 1 END,z.step_no DESC LIMIT 1) s ON true
  LEFT JOIN public.employees manager ON manager.id=s.approver_employee_id
  LEFT JOIN public.attendance_corrections c ON c.service_request_id=r.id
  LEFT JOIN public.attendance_daily d ON d.id=c.attendance_daily_id LEFT JOIN public.shifts sh ON sh.id=d.shift_id
  WHERE (p_id IS NULL OR r.id=p_id)
   AND (p_domain='all' OR (p_domain='attendance' AND t.code='ATT_CORR') OR (p_domain='leave' AND t.code='LEAVE')
    OR (p_domain='requests' AND t.code NOT IN ('LEAVE','ATT_CORR')))
   AND ((NOT p_inbox AND r.requester_id=emp) OR (p_inbox AND (admin OR EXISTS
    (SELECT 1 FROM public.approval_steps own_step WHERE own_step.request_id=r.id AND own_step.approver_employee_id=emp))))
   AND (NOT p_inbox OR p_id IS NOT NULL OR (r.status IN ('submitted','in_review') AND s.status='pending'))
 ) x;
 RETURN result;
END $$;

CREATE OR REPLACE FUNCTION public.ops_submit_correction(p_date date,p_first time,p_last time,p_status public.attendance_day_status,p_reason text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE emp uuid:=public.my_employee_id(); daily uuid;
BEGIN
 IF emp IS NULL THEN RAISE EXCEPTION 'Akun belum terhubung'; END IF;
 IF p_date>(now() AT TIME ZONE 'Asia/Jakarta')::date THEN RAISE EXCEPTION 'Tanggal koreksi belum tersedia'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('correction:'||emp::text||':'||p_date::text,0));
 SELECT id INTO daily FROM public.attendance_daily WHERE employee_id=emp AND attendance_date=p_date;
 IF daily IS NULL THEN RAISE EXCEPTION 'Data absensi pada tanggal tersebut belum tersedia'; END IF;
 RETURN public.submit_attendance_correction(daily,(p_date+p_first) AT TIME ZONE 'Asia/Jakarta',
  (p_date+p_last) AT TIME ZONE 'Asia/Jakarta',p_status,p_reason);
END $$;

CREATE OR REPLACE FUNCTION public.ops_create_request(p_code text,p_title text,p_details text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF public.my_employee_id() IS NULL THEN RAISE EXCEPTION 'Akun belum terhubung'; END IF;
 IF p_code IN ('LEAVE','ATT_CORR') THEN RAISE EXCEPTION 'Gunakan pengajuan khusus'; END IF;
 RETURN public.create_service_request(p_code,p_title,p_details,'{}'::jsonb);
END $$;

CREATE OR REPLACE FUNCTION public.ops_decide_request(p_id uuid,p_domain text,p_decision text,p_note text,p_takeover text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE row_data jsonb;
BEGIN
 IF p_domain NOT IN ('attendance','leave','requests') THEN RAISE EXCEPTION 'OPS_FORBIDDEN'; END IF;
 -- Reader applies domain and reviewer visibility before any transition.
 SELECT value INTO row_data FROM jsonb_array_elements(public.ops_requests(p_domain,true,p_id));
 IF row_data IS NULL THEN RAISE EXCEPTION 'OPS_FORBIDDEN'; END IF;
 IF row_data->>'status' NOT IN ('submitted','in_review') THEN RAISE EXCEPTION 'Pengajuan sudah diproses'; END IF;
 IF NOT coalesce((row_data->>'can_decide')::boolean,false) THEN RAISE EXCEPTION 'OPS_FORBIDDEN'; END IF;
 IF p_domain='leave' THEN
  IF (row_data->>'takeover_required')::boolean AND length(trim(coalesce(p_takeover,'')))=0
  THEN RAISE EXCEPTION 'Alasan ambil alih wajib diisi'; END IF;
  PERFORM public.decide_leave_request_v2(p_id,p_decision,p_note,p_takeover);
 ELSE PERFORM public.decide_service_request(p_id,p_decision,p_note); END IF;
 RETURN jsonb_build_object('id',p_id,'status',p_decision);
END $$;

CREATE OR REPLACE FUNCTION public.ops_cancel_leave(p_id uuid,p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.service_requests r JOIN public.request_types t ON t.id=r.request_type_id
 WHERE r.id=p_id AND t.code='LEAVE' AND r.requester_id=public.my_employee_id()) THEN RAISE EXCEPTION 'OPS_NOT_FOUND'; END IF;
 RETURN public.cancel_my_leave_request(p_id,p_reason);
END $$;

CREATE OR REPLACE FUNCTION public.ops_attendance_schedule(p_date date) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE emp uuid:=public.my_employee_id(); schedule jsonb; calendar jsonb; days jsonb;
BEGIN
 IF emp IS NULL THEN RAISE EXCEPTION 'Akun belum terhubung'; END IF;
 SELECT to_jsonb(s) INTO schedule FROM public.resolve_employee_schedule(emp,p_date) s;
 SELECT jsonb_build_object('code',c.code,'name',c.name,'weekdays',c.weekdays,'effective_from',c.effective_from,'effective_until',c.effective_until)
 INTO calendar FROM public.work_calendars c WHERE c.id=(schedule->>'calendar_id')::uuid;
 SELECT coalesce(jsonb_agg(jsonb_build_object('date',d.work_date,'day_type',d.day_type,'notes',d.notes) ORDER BY d.work_date),'[]'::jsonb)
 INTO days FROM public.operational_period_days d JOIN public.attendance_periods p ON p.id=d.attendance_period_id
 JOIN public.employees e ON e.id=emp AND e.company_id=p.company_id WHERE d.work_date=p_date;
 RETURN jsonb_build_object('date',p_date,'timezone','Asia/Jakarta','schedule',schedule,'calendar',calendar,
 'periods',public.get_my_attendance_periods(),'operational_days',days);
END $$;

-- Default PUBLIC permissions on these legacy mutators expose arbitrary employee
-- and JSON payload inputs. Only scoped wrappers are granted to the runtime.
DO $$ DECLARE f record; BEGIN
 FOR f IN SELECT p.oid::regprocedure signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
 WHERE n.nspname='public' AND (p.proname LIKE 'ops\_%' ESCAPE '\' OR p.proname=ANY(ARRAY[
 'create_service_request','decide_service_request','cancel_service_request','submit_attendance_correction',
 'create_leave_request','create_leave_request_v2','cancel_my_leave_request','decide_leave_request_v2',
 'get_my_leave_summary','preview_my_leave_range','get_leave_workflow_workspace','get_employee_leave_card','get_all_leave_balances',
 'ensure_leave_entitlement','leave_available','leave_work_dates','apply_approved_leave_attendance','sync_leave_balance_for_manual_status',
 'admin_record_leave','cancel_approved_leave_by_hcga','expire_stale_leave_requests','remind_leave_approver']))
 LOOP EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC',f.signature); END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION public.ops_can_review_leave(),public.ops_request_types(),public.ops_requests(text,boolean,uuid),
 public.ops_submit_correction(date,time,time,public.attendance_day_status,text),public.ops_create_request(text,text,text),
 public.ops_decide_request(uuid,text,text,text,text),public.ops_cancel_leave(uuid,text),public.ops_attendance_schedule(date),
 public.get_my_leave_summary(integer),public.preview_my_leave_range(date,date),public.create_leave_request_v2(text,date,date,text,text)
TO armada_app_dev;
COMMIT;
