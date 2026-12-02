-- HCGA cancellation of approved leave, and HCGA management of attendance points.
-- Business decisions (2 Dec 2026):
--  * Only HCGA / Super Admin cancel an approved leave (as in V17); managers cannot.
--  * After cancellation each leave day is recalculated from the recorded punches
--    (present/late when the employee punched in, absent otherwise) instead of V17's
--    unconditional "absent". Future days that only carried the leave are cleared.
--  * Cancellation is refused when the attendance period is locked or the employee's
--    payroll covering the leave is approved or paid; an open payroll is flagged for
--    recalculation in the result.
--  * Attendance point (geofence) changes keep a history of who changed what.
-- Fixes found while preparing this:
--  * cancel_service_request released an approved annual leave twice: once for the
--    request's days, then once per day again through manual_attendance_entry ->
--    sync_leave_balance_for_manual_status. Approved leave now goes through one
--    function (hcga_cancel_approved_leave) that writes attendance without the sync.
--  * sync_leave_balance_for_manual_status treated every 'leave' day as annual leave,
--    so changing a special or unpaid leave day by HCGA correction added annual balance.
--    Days covered by an approved non-annual leave request no longer touch the balance.
--  * upsert_geofence accepted a radius from 10 m while the table requires 50-1000 m,
--    which surfaced as a raw constraint error. It now validates the same range.
-- Applied automatically only to local armada_ass_dev; staging/production need approval.
BEGIN;
DO $$ BEGIN
 IF current_database() NOT IN ('armada_ass_dev','armada_ass_staging') OR current_user<>'postgres'
 OR inet_server_addr() IS NULL OR host(inet_server_addr()) NOT IN ('127.0.0.1','::1')
 THEN RAISE EXCEPTION 'Local armada_ass_dev/postgres required'; END IF;
END $$;

-- 1. Leave balance sync: non-annual leave days never move the annual balance.
CREATE OR REPLACE FUNCTION public.sync_leave_balance_for_manual_status(p_employee_id uuid, p_date date, p_old_status public.attendance_day_status, p_new_status public.attendance_day_status)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_year integer := extract(year from p_date);
declare v_was_leave boolean := coalesce(p_old_status = 'leave', false);
declare v_is_leave boolean := coalesce(p_new_status = 'leave', false);
begin
  if v_was_leave = v_is_leave then return; end if;
  if v_was_leave and exists(
    select 1 from public.service_requests r join public.request_types t on t.id = r.request_type_id
    where t.code = 'LEAVE' and r.status = 'approved' and r.requester_id = p_employee_id
      and p_date between (r.payload->>'start_date')::date and (r.payload->>'end_date')::date
      and coalesce(r.payload->>'leave_type', 'annual') <> 'annual') then
    return;
  end if;
  perform public.ensure_leave_entitlement(p_employee_id, v_year);
  if v_is_leave and not v_was_leave then
    update public.employee_leave_balances set used = used + 1, updated_at = now()
      where employee_id = p_employee_id and leave_year = v_year;
    insert into public.leave_ledger(employee_id, leave_year, request_id, transaction_type, amount, balance_after, note, actor_user_id)
      values (p_employee_id, v_year, null, 'used', -1, public.leave_available(p_employee_id, v_year), 'Cuti tahunan via koreksi absensi manual HCGA ('||p_date||')', auth.uid());
  elsif v_was_leave and not v_is_leave then
    update public.employee_leave_balances set used = greatest(0, used - 1), updated_at = now()
      where employee_id = p_employee_id and leave_year = v_year;
    insert into public.leave_ledger(employee_id, leave_year, request_id, transaction_type, amount, balance_after, note, actor_user_id)
      values (p_employee_id, v_year, null, 'release', 1, public.leave_available(p_employee_id, v_year), 'Status cuti tahunan dibatalkan via koreksi absensi manual HCGA ('||p_date||')', auth.uid());
  end if;
end;
$function$;

-- 2. One cancellation path for approved leave.
CREATE OR REPLACE FUNCTION public.hcga_cancel_approved_leave(p_request_id uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  r public.service_requests;
  v_type text; v_days numeric; v_year integer; v_start date; v_end date; v_today date;
  wd date; d public.attendance_daily%rowtype;
  v_recalculated int := 0; v_cleared int := 0; v_payroll_recalc boolean := false;
  requester_user uuid;
begin
  if not (public.is_super_admin() or public.has_role('function_admin'::public.app_role,'HCGA')) then
    raise exception 'Hanya HCGA yang dapat membatalkan cuti yang sudah disetujui';
  end if;
  if length(trim(coalesce(p_reason,''))) < 5 then
    raise exception 'Alasan pembatalan wajib diisi minimal 5 karakter';
  end if;
  select sr.* into r from public.service_requests sr join public.request_types t on t.id = sr.request_type_id
    where sr.id = p_request_id and t.code = 'LEAVE' for update of sr;
  if r.id is null then raise exception 'Pengajuan tidak ditemukan'; end if;
  if r.status <> 'approved' then raise exception 'Hanya cuti yang sudah disetujui yang dapat dibatalkan HCGA'; end if;

  v_type := coalesce(r.payload->>'leave_type','annual');
  v_days := coalesce((r.payload->>'days')::numeric,0);
  v_start := (r.payload->>'start_date')::date;
  v_end := (r.payload->>'end_date')::date;
  v_year := extract(year from v_start);
  v_today := (now() at time zone public.employee_timezone(r.requester_id))::date;

  if exists(select 1 from public.attendance_periods p where p.status='locked' and p.start_date <= v_end and p.end_date >= v_start) then
    raise exception 'Periode absensi sudah dikunci';
  end if;
  if exists(select 1 from public.payroll_runs pr join public.payroll_employee_results per on per.payroll_run_id = pr.id
            where per.employee_id = r.requester_id and pr.status in ('approved','paid')
              and pr.period_start <= v_end and pr.period_end >= v_start) then
    raise exception 'Payroll periode cuti ini sudah disetujui; buka revisi payroll terlebih dahulu';
  end if;
  v_payroll_recalc := exists(select 1 from public.payroll_runs pr join public.payroll_employee_results per on per.payroll_run_id = pr.id
            where per.employee_id = r.requester_id and pr.status in ('draft','calculated','revision')
              and pr.period_start <= v_end and pr.period_end >= v_start);

  if v_type = 'annual' then
    perform public.ensure_leave_entitlement(r.requester_id, v_year);
    update public.employee_leave_balances set used = greatest(0, used - v_days), updated_at = now()
      where employee_id = r.requester_id and leave_year = v_year;
    insert into public.leave_ledger(employee_id,leave_year,request_id,transaction_type,amount,balance_after,note,actor_user_id)
      values(r.requester_id, v_year, r.id, 'release', v_days, public.leave_available(r.requester_id, v_year),
             'Pembatalan cuti disetujui oleh HCGA: '||trim(p_reason), auth.uid());
  end if;

  -- Only days the approval itself wrote (it notes the request number) are touched;
  -- days the employee actually punched were never overwritten by the leave.
  for wd in select work_date from public.leave_work_dates(r.requester_id, v_start, v_end) loop
    select * into d from public.attendance_daily where employee_id = r.requester_id and attendance_date = wd for update;
    continue when not found or coalesce(d.calculation_note,'') not ilike '%'||r.request_no||'%';
    if wd > v_today and not exists(select 1 from public.attendance_corrections c where c.attendance_daily_id = d.id) then
      delete from public.attendance_daily where id = d.id;
      v_cleared := v_cleared + 1;
    else
      if exists(select 1 from public.resolve_employee_schedule(r.requester_id, wd)) then
        perform public.process_attendance_day(r.requester_id, wd);
      else
        update public.attendance_daily set status = 'absent', payable_day = 0, late_minutes = 0,
          early_leave_minutes = 0, worked_minutes = 0 where id = d.id;
      end if;
      update public.attendance_daily
        set calculation_note = coalesce(calculation_note,'')||' · Cuti '||r.request_no||' dibatalkan HCGA: '||trim(p_reason)
        where employee_id = r.requester_id and attendance_date = wd;
      v_recalculated := v_recalculated + 1;
    end if;
  end loop;

  update public.approval_steps set status='skipped', acted_by=auth.uid(), acted_at=now(),
    note=coalesce(note,'')||' [Dibatalkan: '||trim(p_reason)||']'
  where request_id = r.id and status = 'pending';
  update public.service_requests set status = 'cancelled', resolved_at = now() where id = r.id;
  insert into public.request_events(request_id,actor_user_id,event_type,note) values(r.id, auth.uid(), 'cancelled', trim(p_reason));

  select user_id into requester_user from public.app_users where employee_id = r.requester_id and status = 'active';
  if requester_user is not null and requester_user <> auth.uid() then
    insert into public.user_notifications(user_id,category,title,body,target_tab,entity_id)
    values(requester_user,'request','Cuti dibatalkan HCGA',r.request_no||' · '||trim(p_reason),'Layanan Saya',r.id::text||':cancelled')
    on conflict do nothing;
  end if;
  update public.user_notifications set read_at = now()
    where target_tab = 'Persetujuan' and entity_id = r.id::text and read_at is null;

  return jsonb_build_object('request_id', r.id, 'request_no', r.request_no, 'status', 'cancelled',
    'leave_type', v_type, 'balance_released', case when v_type = 'annual' then v_days else 0 end,
    'attendance_days_recalculated', v_recalculated, 'future_days_cleared', v_cleared,
    'payroll_recalc_needed', v_payroll_recalc);
end;
$function$;
REVOKE ALL ON FUNCTION public.hcga_cancel_approved_leave(uuid,text) FROM PUBLIC;

-- Runtime entry point (granted); keeps the ops_ naming of the operations slice.
CREATE OR REPLACE FUNCTION public.ops_hcga_cancel_leave(p_id uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog','public'
AS $function$
BEGIN
 RETURN public.hcga_cancel_approved_leave(p_id, p_reason);
END $function$;
REVOKE ALL ON FUNCTION public.ops_hcga_cancel_leave(uuid,text) FROM PUBLIC;

-- The approval inbox lists pending requests only; HCGA needs the approved leave of a
-- year to choose what to cancel (shown on Saldo Cuti Karyawan).
CREATE OR REPLACE FUNCTION public.api_hcga_approved_leaves(p_year integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog','public'
AS $function$
BEGIN
 IF NOT (public.is_super_admin() OR public.has_role('function_admin'::public.app_role,'HCGA')) THEN
  RAISE EXCEPTION 'Akses ditolak';
 END IF;
 RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('id',r.id,'request_no',r.request_no,'employee_id',e.id,
     'employee_no',e.employee_no,'full_name',e.full_name,'leave_type',coalesce(r.payload->>'leave_type','annual'),
     'start_date',r.payload->>'start_date','end_date',r.payload->>'end_date','days',(r.payload->>'days')::numeric,
     'reason',r.details,'resolved_at',r.resolved_at) ORDER BY (r.payload->>'start_date') DESC, r.request_no)
   FROM public.service_requests r JOIN public.request_types t ON t.id=r.request_type_id
   JOIN public.employees e ON e.id=r.requester_id
   WHERE t.code='LEAVE' AND r.status='approved'
     AND extract(year FROM (r.payload->>'start_date')::date)=p_year),'[]'::jsonb);
END $function$;
REVOKE ALL ON FUNCTION public.api_hcga_approved_leaves(integer) FROM PUBLIC;

-- Legacy entry points delegate approved leave to the single path above.
CREATE OR REPLACE FUNCTION public.cancel_approved_leave_by_hcga(p_request_id uuid, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
 if not(public.is_super_admin() or public.has_role('function_admin'::public.app_role,'HCGA')) then raise exception 'Hanya HCGA yang dapat membatalkan pengajuan yang sudah disetujui'; end if;
 if length(trim(coalesce(p_reason,''))) < 10 then raise exception 'Alasan pembatalan minimal 10 karakter'; end if;
 perform public.hcga_cancel_approved_leave(p_request_id, p_reason);
end $function$;

CREATE OR REPLACE FUNCTION public.cancel_service_request(p_request_id uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  r public.service_requests;
  v_me uuid := public.my_employee_id();
  is_admin boolean := public.is_super_admin() or public.has_role('function_admin'::public.app_role,'HCGA');
  leave_type text; days numeric; y integer;
  c public.attendance_corrections%rowtype;
  requester_user uuid;
begin
  if length(trim(coalesce(p_reason,''))) < 5 then
    raise exception 'Alasan pembatalan wajib diisi minimal 5 karakter';
  end if;

  select * into r from public.service_requests where id=p_request_id for update;
  if r.id is null then raise exception 'Pengajuan tidak ditemukan'; end if;
  if r.status = 'cancelled' then raise exception 'Pengajuan sudah dibatalkan sebelumnya'; end if;

  if r.status in ('submitted','in_review') then
    if not (is_admin or r.requester_id = v_me) then
      raise exception 'Hanya pemohon atau HCGA yang dapat membatalkan pengajuan yang masih menunggu';
    end if;
  elsif r.status = 'approved' then
    if not is_admin then
      raise exception 'Hanya HCGA/Super Admin yang dapat membatalkan pengajuan yang sudah disetujui';
    end if;
  else
    raise exception 'Pengajuan berstatus % tidak dapat dibatalkan', r.status;
  end if;

  select * into c from public.attendance_corrections where service_request_id=p_request_id;
  if c.id is not null and r.status='approved' then
    raise exception 'Koreksi absensi yang sudah diterapkan tidak dapat dibatalkan otomatis; lakukan input manual absensi untuk mengembalikan nilainya';
  end if;

  leave_type := r.payload->>'leave_type';
  if leave_type is not null and r.status = 'approved' then
    return public.hcga_cancel_approved_leave(p_request_id, p_reason);
  end if;

  update public.approval_steps set status='skipped', acted_by=auth.uid(), acted_at=now(),
    note=coalesce(note,'')||' [Dibatalkan: '||trim(p_reason)||']'
  where request_id=p_request_id and status='pending';

  days := coalesce((r.payload->>'days')::numeric,0);
  if leave_type is not null and r.status in ('submitted','in_review') and leave_type='annual' then
    y := extract(year from (r.payload->>'start_date')::date);
    update public.employee_leave_balances set reserved=greatest(0,reserved-days), updated_at=now()
    where employee_id=r.requester_id and leave_year=y;
    insert into public.leave_ledger(employee_id,leave_year,request_id,transaction_type,amount,balance_after,note,actor_user_id)
    values(r.requester_id,y,p_request_id,'release',days,public.leave_available(r.requester_id,y),'Dibatalkan sebelum diputuskan: '||trim(p_reason),auth.uid());
  end if;

  update public.service_requests set status='cancelled', resolved_at=now() where id=p_request_id;

  select user_id into requester_user from public.app_users where employee_id=r.requester_id and status='active';
  if requester_user is not null and requester_user <> auth.uid() then
    insert into public.user_notifications(user_id,category,title,body,target_tab,entity_id)
    values(requester_user,'request','Pengajuan dibatalkan',r.request_no||' · '||trim(p_reason),'Layanan Saya',p_request_id::text||':cancelled')
    on conflict do nothing;
  end if;

  insert into public.user_notifications(user_id,category,title,body,target_tab,entity_id)
  select distinct ur.user_id,'monitoring','Pengajuan dibatalkan',
    r.request_no||' · '||coalesce((select full_name from public.employees where id=r.requester_id),'')||' · '||trim(p_reason),
    'Persetujuan',p_request_id::text||':cancelled-hcga'
  from public.user_roles ur where ur.role in('super_admin','function_admin')
  on conflict do nothing;

  update public.user_notifications set read_at=now()
  where target_tab='Persetujuan' and entity_id=p_request_id::text and read_at is null;

  insert into public.request_events(request_id,actor_user_id,event_type,note) values(p_request_id,auth.uid(),'cancelled',trim(p_reason));

  return jsonb_build_object('request_id',p_request_id,'status','cancelled','attendance_days_reverted',0);
end;
$function$;

-- 3. Attendance points: change history, validated upsert, HCGA projections.
CREATE TABLE IF NOT EXISTS public.attendance_geofence_history (
  id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  geofence_id uuid NOT NULL REFERENCES public.attendance_geofences(id),
  action text NOT NULL CHECK (action IN ('created','updated')),
  before_value jsonb,
  after_value jsonb NOT NULL,
  actor_user_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS attendance_geofence_history_geofence_idx ON public.attendance_geofence_history(geofence_id, created_at DESC);
ALTER TABLE public.attendance_geofence_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.attendance_geofence_history FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.upsert_geofence(p_id uuid, p_code text, p_name text, p_work_location_id uuid, p_latitude numeric, p_longitude numeric, p_radius_m integer, p_is_active boolean)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_id uuid; v_before jsonb; v_after jsonb;
begin
  if not(public.is_super_admin() or public.has_role('function_admin'::public.app_role,'HCGA')) then
    raise exception 'Akses pengaturan lokasi absen ditolak';
  end if;
  if p_code is null or trim(p_code)='' then raise exception 'Kode lokasi wajib diisi'; end if;
  if p_name is null or trim(p_name)='' then raise exception 'Nama lokasi wajib diisi'; end if;
  if p_work_location_id is null then raise exception 'Lokasi kerja wajib dipilih'; end if;
  if not exists(select 1 from public.work_locations where id = p_work_location_id) then raise exception 'Lokasi kerja tidak ditemukan'; end if;
  if p_latitude is null or p_longitude is null then raise exception 'Koordinat wajib diisi'; end if;
  if p_latitude < -90 or p_latitude > 90 or p_longitude < -180 or p_longitude > 180 then raise exception 'Koordinat tidak valid'; end if;
  if p_radius_m is null or p_radius_m < 50 or p_radius_m > 1000 then raise exception 'Radius harus antara 50 dan 1000 meter'; end if;
  if exists(select 1 from public.attendance_geofences where code = upper(trim(p_code)) and id is distinct from p_id) then
    raise exception 'Kode lokasi sudah dipakai';
  end if;

  if p_id is null then
    insert into public.attendance_geofences(code, name, work_location_id, latitude, longitude, radius_m, is_active)
    values (upper(trim(p_code)), trim(p_name), p_work_location_id, p_latitude, p_longitude, p_radius_m, coalesce(p_is_active,true))
    returning id into v_id;
  else
    select to_jsonb(g) - 'created_at' - 'updated_at' into v_before from public.attendance_geofences g where id = p_id for update;
    if v_before is null then raise exception 'Lokasi tidak ditemukan'; end if;
    update public.attendance_geofences
      set code=upper(trim(p_code)), name=trim(p_name), work_location_id=p_work_location_id,
          latitude=p_latitude, longitude=p_longitude, radius_m=p_radius_m, is_active=coalesce(p_is_active,true),
          updated_at=now()
      where id = p_id
      returning id into v_id;
  end if;
  select to_jsonb(g) - 'created_at' - 'updated_at' into v_after from public.attendance_geofences g where id = v_id;
  if v_before is distinct from v_after then
    insert into public.attendance_geofence_history(geofence_id, action, before_value, after_value, actor_user_id)
    values (v_id, case when v_before is null then 'created' else 'updated' end, v_before, v_after, auth.uid());
  end if;
  return v_id;
end
$function$;
REVOKE ALL ON FUNCTION public.upsert_geofence(uuid,text,text,uuid,numeric,numeric,integer,boolean) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.api_attendance_geofences()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog','public'
AS $function$
BEGIN
 IF NOT (public.is_super_admin() OR public.has_role('function_admin'::public.app_role,'HCGA')) THEN
  RAISE EXCEPTION 'Akses pengaturan lokasi absen ditolak';
 END IF;
 RETURN jsonb_build_object(
  'geofences', coalesce((SELECT jsonb_agg(jsonb_build_object('id',g.id,'code',g.code,'name',g.name,
      'work_location_id',g.work_location_id,'work_location_name',w.name,'latitude',g.latitude,'longitude',g.longitude,
      'radius_m',g.radius_m,'is_active',g.is_active,'updated_at',g.updated_at)
      ORDER BY g.is_active DESC, w.name, g.name)
    FROM public.attendance_geofences g LEFT JOIN public.work_locations w ON w.id=g.work_location_id),'[]'::jsonb),
  'locations', coalesce((SELECT jsonb_agg(jsonb_build_object('id',w.id,'code',w.code,'name',w.name,'city',w.city,
      'active_employees',(SELECT count(*) FROM public.employees e WHERE e.work_location_id=w.id AND e.status='active'),
      'active_geofences',(SELECT count(*) FROM public.attendance_geofences g WHERE g.work_location_id=w.id AND g.is_active))
      ORDER BY w.name)
    FROM public.work_locations w),'[]'::jsonb));
END $function$;
REVOKE ALL ON FUNCTION public.api_attendance_geofences() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.api_attendance_geofence_history(p_geofence_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog','public'
AS $function$
BEGIN
 IF NOT (public.is_super_admin() OR public.has_role('function_admin'::public.app_role,'HCGA')) THEN
  RAISE EXCEPTION 'Akses pengaturan lokasi absen ditolak';
 END IF;
 RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('id',h.id,'action',h.action,'before',h.before_value,'after',h.after_value,
     'actor_name',coalesce(u.full_name,'Sistem'),'created_at',h.created_at) ORDER BY h.created_at DESC)
   FROM public.attendance_geofence_history h LEFT JOIN public.app_users u ON u.user_id=h.actor_user_id
   WHERE h.geofence_id=p_geofence_id),'[]'::jsonb);
END $function$;
REVOKE ALL ON FUNCTION public.api_attendance_geofence_history(uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.ops_hcga_cancel_leave(uuid,text) TO armada_app_dev;
GRANT EXECUTE ON FUNCTION public.api_hcga_approved_leaves(integer) TO armada_app_dev;
GRANT EXECUTE ON FUNCTION public.upsert_geofence(uuid,text,text,uuid,numeric,numeric,integer,boolean) TO armada_app_dev;
GRANT EXECUTE ON FUNCTION public.api_attendance_geofences() TO armada_app_dev;
GRANT EXECUTE ON FUNCTION public.api_attendance_geofence_history(uuid) TO armada_app_dev;
COMMIT;
