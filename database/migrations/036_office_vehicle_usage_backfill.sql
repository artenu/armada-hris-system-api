-- Supabase V26 (2026-10-10): record office-vehicle usages after the fact. Schema
-- only; no existing usage is modified. Replaces the history/detail RPCs (unchanged
-- in the standalone baseline) so they return the backfill fields; grants are kept.
-- Applied automatically only to local armada_ass_dev; staging/production need approval.
BEGIN;
DO $$ BEGIN
 IF current_database() NOT IN ('armada_ass_dev','armada_ass_staging') OR current_user<>'postgres'
 OR inet_server_addr() IS NULL OR host(inet_server_addr()) NOT IN ('127.0.0.1','::1')
 THEN RAISE EXCEPTION 'Local armada_ass_dev/postgres required'; END IF;
END $$;

ALTER TABLE public.office_vehicle_usages
 ADD COLUMN is_backfill boolean DEFAULT false NOT NULL,
 ADD COLUMN backfill_reason text,
 ADD COLUMN backfill_notes text,
 ADD COLUMN backfill_recorded_by uuid,
 ADD COLUMN backfill_recorded_at timestamp with time zone;

ALTER TABLE public.office_vehicle_usages ADD CONSTRAINT office_vehicle_usages_backfill_recorded_by_fkey FOREIGN KEY (backfill_recorded_by) REFERENCES public.employees(id);

CREATE FUNCTION public.record_office_vehicle_usage_backfill(p_vehicle_id uuid, p_employee_id uuid, p_purpose text, p_reason text, p_started_at timestamp with time zone, p_km_start numeric, p_fuel_start integer, p_ended_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_km_end numeric DEFAULT NULL::numeric, p_fuel_end integer DEFAULT NULL::integer, p_notes text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_admin_emp uuid := public.kpi_current_employee_id();
  v_is_admin boolean := public.is_super_admin() or public.has_role('function_admin'::public.app_role, 'HCGA');
  v_vehicle public.office_vehicles;
  v_status text;
  v_id uuid;
begin
  if not v_is_admin then
    raise exception 'Akses ditolak: hanya admin HCGA yang dapat mencatat pemakaian susulan.';
  end if;

  if p_employee_id is null then
    raise exception 'Karyawan pemakai wajib dipilih.';
  end if;
  if not exists (select 1 from public.employees where id = p_employee_id and status = 'active') then
    raise exception 'Karyawan tidak ditemukan atau tidak aktif.';
  end if;

  if coalesce(trim(p_purpose), '') = '' then
    raise exception 'Keperluan wajib diisi.';
  end if;
  if coalesce(trim(p_reason), '') = '' then
    raise exception 'Alasan pencatatan susulan wajib diisi (mis. "buru-buru", "dipakai Direktur").';
  end if;
  if p_started_at is null then
    raise exception 'Waktu mulai (aktual) wajib diisi.';
  end if;
  if p_started_at > now() then
    raise exception 'Waktu mulai tidak boleh di masa depan.';
  end if;
  if p_km_start is null then
    raise exception 'KM awal wajib diisi.';
  end if;
  if p_fuel_start is null or p_fuel_start not between 1 and 5 then
    raise exception 'Level bahan bakar awal tidak valid.';
  end if;

  select * into v_vehicle from public.office_vehicles where id = p_vehicle_id for update;
  if v_vehicle.id is null then
    raise exception 'Mobil tidak ditemukan.';
  end if;

  v_status := case when p_ended_at is not null then 'selesai' else 'dipakai' end;

  if v_status = 'dipakai' then
    if exists (select 1 from public.office_vehicle_usages where vehicle_id = p_vehicle_id and status = 'dipakai') then
      raise exception 'Mobil ini sudah tercatat sedang dipakai (ada data pemakaian aktif lain). Periksa data itu dulu.';
    end if;
    if exists (select 1 from public.office_vehicle_usages where employee_id = p_employee_id and status = 'dipakai') then
      raise exception 'Karyawan ini masih memiliki pemakaian mobil lain yang belum dikembalikan.';
    end if;
  else
    if p_ended_at < p_started_at then
      raise exception 'Waktu selesai tidak boleh sebelum waktu mulai.';
    end if;
    if p_ended_at > now() then
      raise exception 'Waktu selesai tidak boleh di masa depan.';
    end if;
    if p_km_end is null or p_km_end < p_km_start then
      raise exception 'KM akhir tidak boleh lebih kecil dari KM awal (%).', round(p_km_start);
    end if;
    if p_fuel_end is null or p_fuel_end not between 1 and 5 then
      raise exception 'Level bahan bakar akhir tidak valid.';
    end if;
  end if;

  insert into public.office_vehicle_usages (
    vehicle_id, employee_id, purpose, status, started_at, km_start, fuel_start,
    tire_psi_start, checklist_start, body_photos_start,
    ended_at, km_end, fuel_end, tire_psi_end, checklist_end, body_photos_end,
    is_backfill, backfill_reason, backfill_notes, backfill_recorded_by, backfill_recorded_at
  ) values (
    p_vehicle_id, p_employee_id, trim(p_purpose), v_status, p_started_at, p_km_start, p_fuel_start,
    '{}'::jsonb, '[]'::jsonb, '{}'::jsonb,
    p_ended_at, p_km_end, p_fuel_end,
    case when v_status = 'selesai' then '{}'::jsonb else null end,
    case when v_status = 'selesai' then '[]'::jsonb else null end,
    '{}'::jsonb,
    true, trim(p_reason), nullif(trim(coalesce(p_notes, '')), ''), v_admin_emp, now()
  ) returning id into v_id;

  if v_status = 'selesai' then
    update public.office_vehicles set
      current_km = p_km_end,
      current_fuel_level = p_fuel_end,
      updated_at = now()
    where id = p_vehicle_id;
  end if;

  return v_id;
end;
$function$;
REVOKE ALL ON FUNCTION public.record_office_vehicle_usage_backfill(p_vehicle_id uuid, p_employee_id uuid, p_purpose text, p_reason text, p_started_at timestamp with time zone, p_km_start numeric, p_fuel_start integer, p_ended_at timestamp with time zone, p_km_end numeric, p_fuel_end integer, p_notes text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.get_office_vehicle_history(p_only_mine boolean DEFAULT true, p_year integer DEFAULT NULL::integer, p_month integer DEFAULT NULL::integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_emp uuid := public.kpi_current_employee_id();
  v_is_admin boolean := public.is_super_admin() or public.has_role('function_admin'::public.app_role, 'HCGA') or public.is_director();
  v_result jsonb;
begin
  if not v_is_admin and not p_only_mine then
    raise exception 'Akses ditolak.';
  end if;

  select coalesce(jsonb_agg(row_to_json(t) order by t.started_at desc), '[]'::jsonb)
  into v_result
  from (
    select u.id, ov.plate_number, ov.brand_model, e.full_name as employee_name, u.purpose,
           u.status, u.started_at, u.ended_at, u.km_start, u.km_end,
           (case when u.km_end is not null then u.km_end - u.km_start else null end) as km_used,
           u.is_backfill, u.backfill_reason
    from public.office_vehicle_usages u
    join public.office_vehicles ov on ov.id = u.vehicle_id
    join public.employees e on e.id = u.employee_id
    where ((p_only_mine and u.employee_id = v_emp) or (not p_only_mine and v_is_admin))
      and (p_year is null or extract(year from u.started_at) = p_year)
      and (p_month is null or extract(month from u.started_at) = p_month)
  ) t;

  return v_result;
end;
$function$;

CREATE OR REPLACE FUNCTION public.get_office_vehicle_usage_detail(p_usage_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_emp uuid := public.kpi_current_employee_id();
  v_is_admin boolean := public.is_super_admin() or public.has_role('function_admin'::public.app_role, 'HCGA') or public.is_director();
  v_result jsonb;
begin
  select jsonb_build_object(
    'id', u.id,
    'vehicle', jsonb_build_object('plate_number', ov.plate_number, 'brand_model', ov.brand_model, 'color', ov.color),
    'employee_name', e.full_name,
    'employee_no', e.employee_no,
    'purpose', u.purpose,
    'status', u.status,
    'started_at', u.started_at,
    'ended_at', u.ended_at,
    'km_start', u.km_start,
    'km_end', u.km_end,
    'fuel_start', u.fuel_start,
    'fuel_end', u.fuel_end,
    'tire_psi_start', u.tire_psi_start,
    'tire_psi_end', u.tire_psi_end,
    'checklist_start', u.checklist_start,
    'checklist_end', u.checklist_end,
    'fuel_purchased', u.fuel_purchased,
    'fuel_purchase_amount', u.fuel_purchase_amount,
    'fuel_purchase_photo', u.fuel_purchase_photo,
    'body_photos_start', u.body_photos_start,
    'body_photos_end', u.body_photos_end,
    'is_backfill', u.is_backfill,
    'backfill_reason', u.backfill_reason,
    'backfill_notes', u.backfill_notes,
    'backfill_recorded_by_name', rb.full_name,
    'backfill_recorded_at', u.backfill_recorded_at
  ) into v_result
  from public.office_vehicle_usages u
  join public.office_vehicles ov on ov.id = u.vehicle_id
  join public.employees e on e.id = u.employee_id
  left join public.employees rb on rb.id = u.backfill_recorded_by
  where u.id = p_usage_id
    and (v_is_admin or u.employee_id = v_emp);

  if v_result is null then
    raise exception 'Data tidak ditemukan atau akses ditolak.';
  end if;

  return v_result;
end;
$function$;

CREATE OR REPLACE FUNCTION public.get_office_vehicle_usage_detail_batch(p_year integer, p_month integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_is_admin boolean := public.is_super_admin() or public.has_role('function_admin'::public.app_role, 'HCGA') or public.is_director();
  v_result jsonb;
begin
  if not v_is_admin then
    raise exception 'Akses ditolak.';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', u.id,
    'vehicle', jsonb_build_object('plate_number', ov.plate_number, 'brand_model', ov.brand_model, 'color', ov.color),
    'employee_name', e.full_name,
    'employee_no', e.employee_no,
    'purpose', u.purpose,
    'status', u.status,
    'started_at', u.started_at,
    'ended_at', u.ended_at,
    'km_start', u.km_start,
    'km_end', u.km_end,
    'fuel_start', u.fuel_start,
    'fuel_end', u.fuel_end,
    'tire_psi_start', u.tire_psi_start,
    'tire_psi_end', u.tire_psi_end,
    'checklist_start', u.checklist_start,
    'checklist_end', u.checklist_end,
    'fuel_purchased', u.fuel_purchased,
    'fuel_purchase_amount', u.fuel_purchase_amount,
    'fuel_purchase_photo', u.fuel_purchase_photo,
    'body_photos_start', u.body_photos_start,
    'body_photos_end', u.body_photos_end,
    'is_backfill', u.is_backfill,
    'backfill_reason', u.backfill_reason
  ) order by u.started_at asc), '[]'::jsonb)
  into v_result
  from public.office_vehicle_usages u
  join public.office_vehicles ov on ov.id = u.vehicle_id
  join public.employees e on e.id = u.employee_id
  where extract(year from u.started_at) = p_year
    and extract(month from u.started_at) = p_month;

  return v_result;
end;
$function$;
COMMIT;
