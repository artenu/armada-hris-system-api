-- Supabase 2026-10-26 (port B): attendance schedule grid, resolve_employee_schedule fix,
-- employment-date guard for manual attendance, and per-location timezone
-- (work_locations.timezone, employee_timezone) used by check-in/out, processing and the daily
-- directory. Existing locations default to Asia/Jakarta (the merge carries SMD = Asia/Makassar).

-- Ported as explicit post-image definitions taken from the 2026-11-10 Supabase capture
-- (patch-style DO blocks are not replayed). New functions get no runtime grant until a backend
-- slice uses them; replaced functions keep their grants. Data statements of the Supabase
-- migrations are omitted: the M2 merge carries those rows.
-- Applied automatically only to local armada_ass_dev; staging/production need approval.

BEGIN;
DO $$ BEGIN
 IF current_database() NOT IN ('armada_ass_dev','armada_ass_staging') OR current_user<>'postgres'
 OR inet_server_addr() IS NULL OR host(inet_server_addr()) NOT IN ('127.0.0.1','::1')
 THEN RAISE EXCEPTION 'Local armada_ass_dev/postgres required'; END IF;
END $$;

ALTER TABLE public.work_locations ADD COLUMN IF NOT EXISTS timezone text NOT NULL DEFAULT 'Asia/Jakarta';
ALTER TABLE public.work_locations DROP CONSTRAINT IF EXISTS work_locations_timezone_check;
ALTER TABLE public.work_locations ADD CONSTRAINT work_locations_timezone_check
  CHECK (timezone IN ('Asia/Jakarta','Asia/Makassar','Asia/Jayapura'));

CREATE OR REPLACE FUNCTION public.employee_timezone(p_employee_id uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select coalesce((select w.timezone from public.employees e join public.work_locations w on w.id = e.work_location_id where e.id = p_employee_id), 'Asia/Jakarta');
$function$;
REVOKE ALL ON FUNCTION public.employee_timezone(uuid) FROM PUBLIC;


CREATE OR REPLACE FUNCTION public.assert_attendance_date_in_employment(p_employee_id uuid, p_date date)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_join date; v_inactive date; v_name text;
begin
  select join_date, inactive_date, full_name into v_join, v_inactive, v_name from public.employees where id = p_employee_id;
  if v_join is not null and p_date < v_join then
    raise exception 'Tanggal % sebelum tanggal masuk % (%). Absensi tidak dapat diinput sebelum karyawan bergabung.',
      to_char(p_date,'DD/MM/YYYY'), v_name, to_char(v_join,'DD/MM/YYYY');
  end if;
  if v_inactive is not null and p_date > v_inactive then
    raise exception 'Tanggal % sesudah tanggal nonaktif % (%). Absensi tidak dapat diinput setelah karyawan keluar.',
      to_char(p_date,'DD/MM/YYYY'), v_name, to_char(v_inactive,'DD/MM/YYYY');
  end if;
end;
$function$;
REVOKE ALL ON FUNCTION public.assert_attendance_date_in_employment(uuid,date) FROM PUBLIC;


CREATE OR REPLACE FUNCTION public.get_attendance_schedule_grid(p_start date, p_end date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not (public.is_super_admin() or public.has_role('function_admin'::public.app_role,'HCGA') or public.is_director()) then
    raise exception 'Akses jadwal absensi ditolak';
  end if;
  if p_start is null or p_end is null or p_end < p_start or p_end - p_start > 62 then
    raise exception 'Rentang tanggal tidak valid (maksimal 63 hari)';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'employee_id', e.id,
      'date', d.day,
      'is_off', r.is_off,
      'shift_code', r.shift_code,
      'shift_name', r.shift_name,
      'source', r.schedule_source
    ))
    from public.employees e
    cross join lateral (select g::date as day from generate_series(p_start, p_end, interval '1 day') g) d
    cross join lateral public.resolve_employee_schedule(e.id, d.day) r
    where e.status = 'active' or e.inactive_date >= p_start
  ), '[]'::jsonb);
end;
$function$;
REVOKE ALL ON FUNCTION public.get_attendance_schedule_grid(date,date) FROM PUBLIC;


CREATE OR REPLACE FUNCTION public.resolve_employee_schedule(p_employee_id uuid, p_date date)
 RETURNS TABLE(shift_id uuid, shift_code text, shift_name text, start_time time without time zone, end_time time without time zone, crosses_midnight boolean, late_tolerance_minutes integer, break_minutes integer, is_off boolean, calendar_id uuid, schedule_source text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare o record;a record;legacy record;holiday_found boolean:=false;pattern_found boolean:=false;
begin
 select x.*,s.code,s.name,s.start_time,s.end_time,s.crosses_midnight,s.late_tolerance_minutes,s.break_minutes
 into o from public.employee_schedule_overrides x left join public.shifts s on s.id=x.shift_id
 where x.employee_id=p_employee_id and p_date between x.start_date and x.end_date order by x.created_at desc limit 1;
 if found then return query select o.shift_id,o.code,o.name,o.start_time,o.end_time,o.crosses_midnight,o.late_tolerance_minutes::int,o.break_minutes::int,o.is_off,null::uuid,'override'::text;return;end if;

 select x.calendar_id,d.shift_id,d.is_off,s.code,s.name,s.start_time,s.end_time,s.crosses_midnight,s.late_tolerance_minutes,s.break_minutes
 into a from public.employee_pattern_assignments x join public.weekly_shift_pattern_days d on d.pattern_id=x.pattern_id and d.weekday=extract(isodow from p_date)::smallint
 left join public.shifts s on s.id=d.shift_id where x.employee_id=p_employee_id and p_date>=x.effective_from and(x.effective_until is null or p_date<=x.effective_until)
 order by x.effective_from desc,x.created_at desc limit 1;
 pattern_found:=found;

 select exists(select 1 from public.holidays h join public.employees e on e.id=p_employee_id where h.holiday_date=p_date and(h.company_id is null or h.company_id=e.company_id)and(h.work_location_id is null or h.work_location_id=e.work_location_id))into holiday_found;
 if pattern_found then
  if holiday_found then return query select null::uuid,null::text,'Hari Libur'::text,null::time,null::time,false,0,0,true,a.calendar_id,'calendar_holiday'::text;
  else return query select a.shift_id,a.code,a.name,a.start_time,a.end_time,a.crosses_midnight,a.late_tolerance_minutes::int,a.break_minutes::int,a.is_off,a.calendar_id,'weekly_pattern'::text;end if;return;
 end if;

 select x.calendar_id,x.shift_id,s.code,s.name,s.start_time,s.end_time,s.crosses_midnight,s.late_tolerance_minutes,s.break_minutes,c.weekdays
 into legacy from public.employee_shift_assignments x join public.shifts s on s.id=x.shift_id join public.work_calendars c on c.id=x.calendar_id
 where x.employee_id=p_employee_id and p_date>=x.effective_from and(x.effective_until is null or p_date<=x.effective_until)order by x.effective_from desc limit 1;
 if found then
  return query select legacy.shift_id,legacy.code,legacy.name,legacy.start_time,legacy.end_time,legacy.crosses_midnight,legacy.late_tolerance_minutes::int,legacy.break_minutes::int,
   (holiday_found or not(extract(isodow from p_date)::smallint=any(legacy.weekdays))),legacy.calendar_id,case when holiday_found then'calendar_holiday'else'legacy_assignment'end::text;
 end if;
end $function$;


CREATE OR REPLACE FUNCTION public.manual_attendance_correction(p_employee_id uuid, p_date date, p_first_in time without time zone, p_last_out time without time zone, p_status attendance_day_status, p_reason text, p_duty_in boolean DEFAULT false, p_duty_out boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare old_row public.attendance_daily%rowtype;s record;v_start timestamptz;v_end timestamptz;v_in timestamptz;v_out timestamptz;v_late int:=0;v_early int:=0;v_worked int:=0;v_status public.attendance_day_status;v_id uuid;v_always_present boolean;
begin
 if not(public.is_super_admin()or public.has_role('function_admin','HCGA'))then raise exception'Akses koreksi manual ditolak';end if;
 if p_employee_id is null or p_date is null then raise exception'Karyawan dan tanggal wajib dipilih';end if;
 perform public.assert_attendance_date_in_employment(p_employee_id,p_date);
 if length(trim(coalesce(p_reason,'')))<5 then raise exception'Alasan minimal 5 karakter';end if;
 if exists(select 1 from public.attendance_periods where status='locked'and p_date between start_date and end_date)then raise exception'Periode absensi sudah dikunci';end if;
 select coalesce(always_present,false) into v_always_present from public.employees where id=p_employee_id;
 select * into old_row from public.attendance_daily where employee_id=p_employee_id and attendance_date=p_date for update;
 select * into s from public.resolve_employee_schedule(p_employee_id,p_date);
 if p_first_in is not null then v_in:=(p_date+p_first_in)at time zone public.employee_timezone(p_employee_id);end if;
 if p_last_out is not null then v_out:=((p_date+case when p_first_in is not null and p_last_out<=p_first_in then 1 else 0 end)+p_last_out)at time zone public.employee_timezone(p_employee_id);end if;
 v_status:=coalesce(p_status,'present'::public.attendance_day_status);
 if found and not coalesce(s.is_off,false)and s.shift_id is not null then
  v_start:=(p_date+s.start_time)at time zone public.employee_timezone(p_employee_id);v_end:=((p_date+case when s.crosses_midnight then 1 else 0 end)+s.end_time)at time zone public.employee_timezone(p_employee_id);
  v_late:=case when v_in is null or p_duty_in or v_status='duty_outside'then 0 else greatest(0,floor(extract(epoch from(v_in-(v_start+make_interval(mins=>s.late_tolerance_minutes))))/60)::int)end;
  v_early:=case when v_out is null or p_duty_out or v_status='duty_outside'then 0 else greatest(0,floor(extract(epoch from(v_end-v_out))/60)::int)end;
  v_worked:=case when v_in is null or v_out is null or v_out<=v_in then 0 else greatest(0,floor(extract(epoch from(v_out-v_in))/60)::int-s.break_minutes)end;
  if v_status in('present','late')then v_status:=case when v_late>0 then'late'::public.attendance_day_status else'present'::public.attendance_day_status end;end if;
 end if;
 if v_always_present then v_status:='present'; v_late:=0; v_early:=0; end if;
 insert into public.attendance_daily(employee_id,attendance_date,shift_id,first_in,last_out,status,late_minutes,early_leave_minutes,worked_minutes,payable_day,calculation_note)
 values(p_employee_id,p_date,s.shift_id,v_in,v_out,v_status,v_late,v_early,v_worked,
   case when v_status in('present','late','leave','maternity_leave','dispensation','paid_off','permit','sick','holiday','duty_outside')then 1 else 0 end,
   case when v_always_present then 'Hadir mutlak (Direktur/Komisaris) · '||trim(p_reason)
   else 'KOREKSI MANUAL HCGA'||case when p_duty_in then' · DINAS MASUK'else''end||case when p_duty_out then' · DINAS PULANG'else''end||' · '||trim(p_reason)||' · Nilai lama: M '||coalesce(to_char(old_row.first_in at time zone public.employee_timezone(p_employee_id),'HH24:MI'),'—')||' / P '||coalesce(to_char(old_row.last_out at time zone public.employee_timezone(p_employee_id),'HH24:MI'),'—')end)
 on conflict(employee_id,attendance_date)do update set shift_id=coalesce(excluded.shift_id,attendance_daily.shift_id),first_in=excluded.first_in,last_out=excluded.last_out,status=excluded.status,late_minutes=excluded.late_minutes,early_leave_minutes=excluded.early_leave_minutes,worked_minutes=excluded.worked_minutes,payable_day=excluded.payable_day,calculation_note=excluded.calculation_note,updated_at=now()returning id into v_id;
 perform public.sync_leave_balance_for_manual_status(p_employee_id,p_date,old_row.status,v_status);
 return jsonb_build_object('saved',true,'id',v_id,'had_existing',old_row.id is not null,'first_in',v_in,'last_out',v_out,'late_minutes',v_late,'early_leave_minutes',v_early,'always_present',v_always_present);
end $function$;


CREATE OR REPLACE FUNCTION public.manual_attendance_entry(p_employee_id uuid, p_date date, p_first_in timestamp with time zone DEFAULT NULL::timestamp with time zone, p_last_out timestamp with time zone DEFAULT NULL::timestamp with time zone, p_status attendance_day_status DEFAULT NULL::attendance_day_status, p_reason text DEFAULT NULL::text, p_source_label text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_shift uuid;v_start_time time;v_end_time time;v_cross boolean:=false;v_tolerance int:=0;v_break int:=0;v_source text:='tanpa jadwal';v_start timestamptz;v_end timestamptz;v_late int:=0;v_early int:=0;v_worked int:=0;v_id uuid;v_status public.attendance_day_status;v_is_dl boolean;v_always_present boolean;v_old_status public.attendance_day_status;
begin
 if not(public.is_super_admin()or public.has_role('function_admin','HCGA'))then raise exception'Tidak memiliki akses input absensi manual';end if;
 if length(trim(coalesce(p_reason,'')))<5 then raise exception'Alasan wajib diisi minimal 5 karakter';end if;
 perform public.assert_attendance_date_in_employment(p_employee_id,p_date);
 if exists(select 1 from public.attendance_periods where status='locked'and p_date between start_date and end_date)then raise exception'Periode absensi sudah dikunci';end if;
 select coalesce(always_present,false) into v_always_present from public.employees where id=p_employee_id;
 select status into v_old_status from public.attendance_daily where employee_id=p_employee_id and attendance_date=p_date;
 select s.shift_id,s.start_time,s.end_time,s.crosses_midnight,s.late_tolerance_minutes,s.break_minutes,s.schedule_source into v_shift,v_start_time,v_end_time,v_cross,v_tolerance,v_break,v_source from public.resolve_employee_schedule(p_employee_id,p_date)s;
 v_status:=coalesce(p_status,case when p_first_in is null then'absent'::public.attendance_day_status else'present'::public.attendance_day_status end);v_is_dl:=v_status='duty_outside';
 if v_shift is not null then v_start:=(p_date+v_start_time)at time zone public.employee_timezone(p_employee_id);v_end:=((p_date+case when v_cross then 1 else 0 end)+v_end_time)at time zone public.employee_timezone(p_employee_id);
  v_late:=case when p_first_in is null or v_is_dl then 0 else greatest(0,floor(extract(epoch from(p_first_in-(v_start+make_interval(mins=>v_tolerance))))/60)::int)end;
  v_early:=case when p_last_out is null or v_is_dl then 0 else greatest(0,floor(extract(epoch from(v_end-p_last_out))/60)::int)end;
  v_worked:=case when p_first_in is null or p_last_out is null or p_last_out<=p_first_in then 0 else greatest(0,floor(extract(epoch from(p_last_out-p_first_in))/60)::int-v_break)end;
 end if;
 if v_always_present then
   v_status:='present'; v_late:=0; v_early:=0;
 end if;
 insert into public.attendance_daily(employee_id,attendance_date,shift_id,first_in,last_out,status,late_minutes,early_leave_minutes,worked_minutes,payable_day,calculation_note)
 values(p_employee_id,p_date,v_shift,p_first_in,p_last_out,v_status,v_late,v_early,v_worked,
   case when v_always_present then 1 when v_status in('present','late','leave','maternity_leave','dispensation','paid_off','permit','sick','holiday','duty_outside')then 1 else 0 end,
 case when v_always_present then 'Hadir mutlak (Direktur/Komisaris): '||trim(p_reason)
      when v_status='duty_outside'then'DL · Dinas luar: '||trim(p_reason)||' · Jadwal: '||coalesce(v_source,'tanpa jadwal')
      when v_status='maternity_leave'then'Cuti melahirkan dibayar: '||trim(p_reason)||' · Jadwal: '||coalesce(v_source,'tanpa jadwal')
      when v_status='dispensation'then'Dispensasi dibayar: '||trim(p_reason)||' · Jadwal: '||coalesce(v_source,'tanpa jadwal')
      when v_status='paid_off'then'OFF khusus dibayar: '||trim(p_reason)||' · Jadwal: '||coalesce(v_source,'tanpa jadwal')
      when p_source_label is not null then p_source_label||': '||trim(p_reason)||' · Jadwal: '||coalesce(v_source,'tanpa jadwal')
      else'Manual: '||trim(p_reason)||' · Jadwal: '||coalesce(v_source,'tanpa jadwal')end)
 on conflict(employee_id,attendance_date)do update set shift_id=coalesce(excluded.shift_id,public.attendance_daily.shift_id),first_in=excluded.first_in,last_out=excluded.last_out,status=excluded.status,late_minutes=excluded.late_minutes,early_leave_minutes=excluded.early_leave_minutes,worked_minutes=excluded.worked_minutes,payable_day=excluded.payable_day,calculation_note=excluded.calculation_note,updated_at=now()returning id into v_id;
 if not v_always_present then
   perform public.sync_leave_balance_for_manual_status(p_employee_id,p_date,v_old_status,v_status);
 end if;
 return v_id;
end $function$;


CREATE OR REPLACE FUNCTION public.manual_attendance_range(p_employee_id uuid, p_start_date date, p_end_date date, p_first_in time without time zone DEFAULT NULL::time without time zone, p_last_out time without time zone DEFAULT NULL::time without time zone, p_status attendance_day_status DEFAULT NULL::attendance_day_status, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_date date;v_count integer:=0;v_skipped integer:=0;v_schedule record;v_is_workday boolean;v_force_day boolean;
begin
 if not(public.is_super_admin()or public.has_role('function_admin'::public.app_role,'HCGA'))then raise exception'Akses ditolak';end if;
 if p_employee_id is null or p_start_date is null or p_end_date is null or p_end_date<p_start_date then raise exception'Rentang tanggal tidak valid';end if;
 if p_end_date-p_start_date>366 then raise exception'Rentang maksimal 366 hari';end if;
 if length(trim(coalesce(p_reason,'')))<5 then raise exception'Alasan wajib diisi minimal 5 karakter';end if;
 v_force_day:=p_status in('present','late','duty_outside','paid_off');
 for v_date in select generate_series(p_start_date,p_end_date,interval'1 day')::date loop
  if exists(select 1 from public.employees e where e.id=p_employee_id and((e.join_date is not null and v_date<e.join_date)or(e.inactive_date is not null and v_date>e.inactive_date)))then v_skipped:=v_skipped+1;continue;end if;
  select * into v_schedule from public.resolve_employee_schedule(p_employee_id,v_date);
  v_is_workday:=case when found then not coalesce(v_schedule.is_off,false)else extract(isodow from v_date)::smallint between 1 and 6 end;
  if not v_force_day and not v_is_workday then v_skipped:=v_skipped+1;continue;end if;
  perform public.manual_attendance_entry(p_employee_id,v_date,
   case when p_first_in is null then null else(v_date+p_first_in)at time zone public.employee_timezone(p_employee_id)end,
   case when p_last_out is null then null else((v_date+case when p_first_in is not null and p_last_out<=p_first_in then 1 else 0 end)+p_last_out)at time zone public.employee_timezone(p_employee_id)end,
   p_status,trim(p_reason));
  v_count:=v_count+1;
 end loop;
 return jsonb_build_object('processed_days',v_count,'skipped_days',v_skipped,'overwritten_days',v_count);
end $function$;


CREATE OR REPLACE FUNCTION public.process_attendance_day(p_employee_id uuid, p_date date)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare a record;v_start timestamptz;v_end timestamptz;v_first timestamptz;v_last timestamptz;v_status public.attendance_day_status;v_late int:=0;v_early int:=0;v_worked int:=0;v_id uuid;v_always_present boolean;
begin
 if not(public.is_super_admin()or public.has_role('function_admin','HCGA'))then raise exception'Tidak memiliki akses proses absensi';end if;
 if exists(select 1 from public.attendance_periods where status='locked'and p_date between start_date and end_date)then raise exception'Periode absensi sudah dikunci';end if;
 select coalesce(always_present,false) into v_always_present from public.employees where id=p_employee_id;
 if v_always_present then
   insert into public.attendance_daily(employee_id,attendance_date,shift_id,first_in,last_out,status,late_minutes,early_leave_minutes,worked_minutes,payable_day,calculation_note)
   values(p_employee_id,p_date,null,null,null,'present',0,0,0,1,'Hadir mutlak (Direktur/Komisaris)')
   on conflict(employee_id,attendance_date)do update set status='present',late_minutes=0,early_leave_minutes=0,payable_day=1,calculation_note='Hadir mutlak (Direktur/Komisaris)',updated_at=now()
   returning id into v_id;
   return v_id;
 end if;
 select * into a from public.resolve_employee_schedule(p_employee_id,p_date);if not found then raise exception'Jadwal aktif tidak ditemukan';end if;
 if a.is_off or a.shift_id is null then v_status:=case when a.schedule_source='calendar_holiday'then'holiday'::public.attendance_day_status else'off'::public.attendance_day_status end;
 else
  v_start:=(p_date+a.start_time)at time zone public.employee_timezone(p_employee_id);v_end:=((p_date+case when a.crosses_midnight then 1 else 0 end)+a.end_time)at time zone public.employee_timezone(p_employee_id);
  select min(captured_at)filter(where event_type='in'),max(captured_at)filter(where event_type='out')into v_first,v_last from public.attendance_raw_logs where employee_id=p_employee_id and captured_at between v_start-interval'4 hours'and v_end+interval'6 hours';
  if v_first is null then v_status:='absent';else v_late:=greatest(0,floor(extract(epoch from(v_first-(v_start+make_interval(mins=>a.late_tolerance_minutes))))/60)::int);v_early:=case when v_last is null then 0 else greatest(0,floor(extract(epoch from(v_end-v_last))/60)::int)end;v_worked:=case when v_last is null or v_last<=v_first then 0 else greatest(0,floor(extract(epoch from(v_last-v_first))/60)::int-a.break_minutes)end;v_status:=case when v_late>0 then'late'else'present'end;end if;
 end if;
 insert into public.attendance_daily(employee_id,attendance_date,shift_id,first_in,last_out,status,late_minutes,early_leave_minutes,worked_minutes,payable_day,calculation_note)
 values(p_employee_id,p_date,a.shift_id,v_first,v_last,v_status,v_late,v_early,v_worked,case when v_status in('present','late','holiday')then 1 else 0 end,'Jadwal V14.49: '||a.schedule_source)
 on conflict(employee_id,attendance_date)do update set shift_id=excluded.shift_id,first_in=excluded.first_in,last_out=excluded.last_out,status=excluded.status,late_minutes=excluded.late_minutes,early_leave_minutes=excluded.early_leave_minutes,worked_minutes=excluded.worked_minutes,payable_day=excluded.payable_day,calculation_note=excluded.calculation_note,updated_at=now()returning id into v_id;return v_id;
end $function$;


CREATE OR REPLACE FUNCTION public._recalculate_attendance_metrics_core(p_start date, p_end date)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare r record;a record;v_start timestamptz;v_end timestamptz;n integer:=0;
begin
 if p_end<p_start or p_end-p_start>92 then raise exception'Rentang maksimal 93 hari';end if;
 for r in select * from public.attendance_daily where attendance_date between p_start and p_end loop
  select * into a from public.resolve_employee_schedule(r.employee_id,r.attendance_date);
  if found and not a.is_off and a.shift_id is not null then
   v_start:=(r.attendance_date+a.start_time)at time zone public.employee_timezone(r.employee_id);v_end:=((r.attendance_date+case when a.crosses_midnight then 1 else 0 end)+a.end_time)at time zone public.employee_timezone(r.employee_id);
   update public.attendance_daily set shift_id=a.shift_id,
    late_minutes=case when first_in is null or status='duty_outside'then 0 else greatest(0,floor(extract(epoch from(first_in-(v_start+make_interval(mins=>a.late_tolerance_minutes))))/60)::int)end,
    early_leave_minutes=case when last_out is null or status='duty_outside'then 0 else greatest(0,floor(extract(epoch from(v_end-last_out))/60)::int)end,
    worked_minutes=case when first_in is null or last_out is null or last_out<=first_in then 0 else greatest(0,floor(extract(epoch from(last_out-first_in))/60)::int-a.break_minutes)end,
    status=case when status in('present','late')and first_in>v_start+make_interval(mins=>a.late_tolerance_minutes)then'late'::public.attendance_day_status when status='late'then'present'::public.attendance_day_status else status end,
    calculation_note=regexp_replace(coalesce(calculation_note,''),' \| Jadwal V14.49.*$','')||' | Jadwal V14.49: '||a.schedule_source where id=r.id;n:=n+1;
  end if;
 end loop;return n;
end $function$;


CREATE OR REPLACE FUNCTION public.classify_import_single_punch()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare s record;v_start timestamptz;v_end timestamptz;
begin
 if new.first_in is not null and new.last_out is null and coalesce(new.calculation_note,'')ilike'%impor%'then
  select * into s from public.resolve_employee_schedule(new.employee_id,new.attendance_date);
  if found and not coalesce(s.is_off,false)and s.shift_id is not null then
   v_start:=(new.attendance_date+s.start_time)at time zone public.employee_timezone(new.employee_id);v_end:=((new.attendance_date+case when s.crosses_midnight then 1 else 0 end)+s.end_time)at time zone public.employee_timezone(new.employee_id);
   if abs(extract(epoch from(new.first_in-v_end)))<abs(extract(epoch from(new.first_in-v_start)))then new.last_out:=new.first_in;new.first_in:=null;new.late_minutes:=0;new.early_leave_minutes:=greatest(0,floor(extract(epoch from(v_end-new.last_out))/60)::int);new.worked_minutes:=0;new.calculation_note:=new.calculation_note||' Â· Transaksi tunggal diklasifikasikan sebagai jam pulang';end if;
  end if;
 end if;return new;
end $function$;


CREATE OR REPLACE FUNCTION public.employee_desktop_checkin(p_latitude numeric, p_longitude numeric, p_accuracy_m numeric, p_device_class text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  emp uuid; loc record; daily public.attendance_daily%rowtype; dist numeric;
  now_jkt timestamptz:=now(); today_jkt date:=(now() at time zone 'Asia/Jakarta')::date;
  a record; v_start timestamptz; v_late int:=0; v_status public.attendance_day_status; v_always boolean; v_id uuid;
  v_device_ref text;
begin
  if p_device_class not in ('desktop','mobile') then raise exception 'Perangkat absen tidak dikenali'; end if;
  v_device_ref:=case when p_device_class='mobile' then 'ESS-MOBILE' else 'ESS-DESKTOP' end;
  if p_accuracy_m is null or p_accuracy_m>350 then raise exception 'Akurasi lokasi harus 350 meter atau lebih baik'; end if;
  emp:=public.my_employee_id(); if emp is null then raise exception 'Akun belum terhubung'; end if;
  today_jkt:=(now() at time zone public.employee_timezone(emp))::date;

  if exists(select 1 from public.attendance_periods where status='locked' and today_jkt between start_date and end_date) then
    raise exception 'Periode absensi sudah dikunci';
  end if;

  select g.*, 6371000*2*asin(sqrt(power(sin(radians((p_latitude-g.latitude)/2)),2)+cos(radians(g.latitude))*cos(radians(p_latitude))*power(sin(radians((p_longitude-g.longitude)/2)),2))) distance_m
  into loc
  from public.employees e join public.attendance_geofences g on g.work_location_id=e.work_location_id and g.is_active
  where e.id=emp order by distance_m limit 1;
  if not found then raise exception 'Titik absensi lokasi kerja belum diatur HCGA'; end if;
  dist:=loc.distance_m;
  if dist>loc.radius_m then raise exception 'Di luar radius lokasi kerja (% meter dari batas % meter)', round(dist), loc.radius_m; end if;

  select * into daily from public.attendance_daily where employee_id=emp and attendance_date=today_jkt for update;
  if found and daily.first_in is not null then raise exception 'Jam masuk hari ini sudah tercatat'; end if;

  select coalesce(always_present,false) into v_always from public.employees where id=emp;
  select * into a from public.resolve_employee_schedule(emp, today_jkt);

  if v_always then
    v_status:='present'; v_late:=0;
  elsif found and not coalesce(a.is_off,false) and a.shift_id is not null then
    v_start:=(today_jkt+a.start_time) at time zone public.employee_timezone(emp);
    v_late:=greatest(0, floor(extract(epoch from (now_jkt-(v_start+make_interval(mins=>a.late_tolerance_minutes))))/60)::int);
    v_status:=case when v_late>0 then 'late'::public.attendance_day_status else 'present'::public.attendance_day_status end;
  else
    v_status:='present';
  end if;

  insert into public.attendance_daily(employee_id,attendance_date,shift_id,first_in,last_out,status,late_minutes,early_leave_minutes,worked_minutes,payable_day,calculation_note)
  values(emp,today_jkt, a.shift_id, now_jkt, daily.last_out, v_status, v_late, coalesce(daily.early_leave_minutes,0), coalesce(daily.worked_minutes,0),
    case when v_status in ('present','late') then 1 else 0 end,
    'Checkin ESS '||p_device_class||' · jarak '||round(dist)||'m · '||loc.name)
  on conflict(employee_id,attendance_date) do update set
    shift_id=coalesce(excluded.shift_id, public.attendance_daily.shift_id),
    first_in=excluded.first_in, status=excluded.status, late_minutes=excluded.late_minutes,
    calculation_note=excluded.calculation_note, updated_at=now()
  returning id into v_id;

  insert into public.attendance_raw_logs(employee_id,captured_at,source,device_ref,event_type,latitude,longitude,source_payload)
  values(emp, now_jkt, 'web', v_device_ref, 'in', p_latitude, p_longitude, jsonb_build_object('accuracy_m',p_accuracy_m,'distance_m',round(dist)));

  return jsonb_build_object('saved',true,'time',now_jkt,'distance_m',round(dist),'radius_m',loc.radius_m,'location',loc.name,'status',v_status,'late_minutes',v_late);
end
$function$;


CREATE OR REPLACE FUNCTION public.employee_desktop_checkout(p_latitude numeric, p_longitude numeric, p_accuracy_m numeric, p_device_class text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare emp uuid;loc record;daily public.attendance_daily%rowtype;dist numeric;now_jkt timestamptz:=now();today_jkt date:=(now() at time zone 'Asia/Jakarta')::date;v_device_ref text;
begin
 if p_device_class not in ('desktop','mobile') then raise exception 'Perangkat absen tidak dikenali'; end if;
 v_device_ref:=case when p_device_class='mobile' then 'ESS-MOBILE' else 'ESS-DESKTOP' end;
 if p_accuracy_m is null or p_accuracy_m>350 then raise exception 'Akurasi lokasi harus 350 meter atau lebih baik'; end if;
 emp:=public.my_employee_id(); if emp is null then raise exception 'Akun belum terhubung'; end if;
 today_jkt:=(now() at time zone public.employee_timezone(emp))::date;
 select g.*,6371000*2*asin(sqrt(power(sin(radians((p_latitude-g.latitude)/2)),2)+cos(radians(g.latitude))*cos(radians(p_latitude))*power(sin(radians((p_longitude-g.longitude)/2)),2)))distance_m into loc
 from public.employees e join public.attendance_geofences g on g.work_location_id=e.work_location_id and g.is_active where e.id=emp order by distance_m limit 1;
 if not found then raise exception 'Titik absensi lokasi kerja belum diatur HCGA'; end if;
 dist:=loc.distance_m;
 if dist>loc.radius_m then raise exception 'Di luar radius lokasi kerja (% meter dari batas % meter)',round(dist),loc.radius_m; end if;
 select * into daily from public.attendance_daily where employee_id=emp and attendance_date=today_jkt for update;
 if not found or daily.first_in is null then raise exception 'Jam masuk hari ini belum tersedia'; end if;
 if daily.last_out is not null then raise exception 'Jam pulang hari ini sudah tercatat'; end if;
 update public.attendance_daily set last_out=now_jkt,calculation_note=coalesce(calculation_note,'')||' · Checkout ESS '||p_device_class||' · jarak '||round(dist)||'m',updated_at=now()where id=daily.id;
 insert into public.attendance_raw_logs(employee_id,captured_at,source,device_ref,event_type,latitude,longitude,source_payload)
 values(emp,now_jkt,'web',v_device_ref,'out',p_latitude,p_longitude,jsonb_build_object('accuracy_m',p_accuracy_m,'distance_m',round(dist)));
 return jsonb_build_object('saved',true,'time',now_jkt,'distance_m',round(dist),'radius_m',loc.radius_m,'location',loc.name);
end $function$;


CREATE OR REPLACE FUNCTION public.get_my_today_attendance()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare emp uuid; d record; today_jkt date:=(now() at time zone 'Asia/Jakarta')::date;
begin
  emp := public.my_employee_id();
  today_jkt := (now() at time zone public.employee_timezone(emp))::date;
  if emp is null then raise exception 'Akun belum terhubung ke data karyawan'; end if;
  select first_in, last_out, status into d from public.attendance_daily where employee_id=emp and attendance_date=today_jkt;
  return jsonb_build_object(
    'employee_id', emp,
    'date', today_jkt,
    'first_in', d.first_in,
    'last_out', d.last_out,
    'status', d.status
  );
end
$function$;


CREATE OR REPLACE VIEW public.attendance_daily_directory AS
 SELECT d.id,
    d.attendance_date,
    e.id AS employee_id,
    e.employee_no,
    e.full_name,
    p.name AS "position",
    w.name AS work_location,
    s.code AS shift_code,
    s.name AS shift_name,
    d.first_in,
    d.last_out,
    d.status,
    d.late_minutes,
    d.early_leave_minutes,
    d.worked_minutes,
    d.payable_day,
    d.calculation_note,
        CASE
            WHEN e.join_date >= ap.start_date AND e.join_date <= ap.end_date THEN 'KB'::text
            WHEN e.inactive_date >= ap.start_date AND e.inactive_date <= ap.end_date THEN 'KR'::text
            ELSE NULL::text
        END AS employee_marker,
    COALESCE(w.timezone, 'Asia/Jakarta'::text) AS time_zone
   FROM attendance_daily d
     JOIN employees e ON e.id = d.employee_id
     JOIN positions p ON p.id = e.position_id
     LEFT JOIN work_locations w ON w.id = e.work_location_id
     LEFT JOIN shifts s ON s.id = d.shift_id
     LEFT JOIN LATERAL ( SELECT a.start_date,
            a.end_date
           FROM attendance_periods a
          WHERE d.attendance_date >= a.start_date AND d.attendance_date <= a.end_date
          ORDER BY a.created_at DESC
         LIMIT 1) ap ON true;


COMMIT;
