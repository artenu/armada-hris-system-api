-- Supabase 2026-10-29 (port E): exit reason and numbered exit letter for inactive employees
-- (employee_exit_letters + 5 functions). No standalone screen yet; the merge carries the letters.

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

CREATE TABLE IF NOT EXISTS public.employee_exit_letters(
  employee_id uuid primary key references public.employees(id) on delete cascade,
  reason_code text not null check(reason_code in('resign','end_contract','retirement','termination','deceased','other')),
  reason_other text,
  letter_no text unique,
  letter_date date,
  first_downloaded_at timestamptz,
  first_downloaded_by uuid,
  updated_by uuid default auth.uid(),
  updated_at timestamptz not null default now()
);
ALTER TABLE public.employee_exit_letters ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.employee_exit_reason_label(p_code text, p_other text, p_lang text DEFAULT 'id'::text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
AS $function$
  select case p_code
    when 'resign' then case when p_lang='en' then 'Resignation' else 'Mengundurkan Diri' end
    when 'end_contract' then case when p_lang='en' then 'End of Contract' else 'Habis Kontrak' end
    when 'retirement' then case when p_lang='en' then 'Retirement' else 'Pensiun' end
    when 'termination' then case when p_lang='en' then 'Termination of Employment' else 'Pemutusan Hubungan Kerja' end
    when 'deceased' then case when p_lang='en' then 'Deceased' else 'Meninggal Dunia' end
    else coalesce(nullif(trim(p_other),''),'-') end
$function$;
REVOKE ALL ON FUNCTION public.employee_exit_reason_label(text,text,text) FROM PUBLIC;


CREATE OR REPLACE FUNCTION public.employee_exit_letter_available_date(p_inactive_date date)
 RETURNS date
 LANGUAGE sql
 IMMUTABLE
AS $function$
  select (date_trunc('month', p_inactive_date) + interval '1 month')::date
$function$;
REVOKE ALL ON FUNCTION public.employee_exit_letter_available_date(date) FROM PUBLIC;


CREATE OR REPLACE FUNCTION public.set_employee_exit_reason(p_employee_id uuid, p_reason_code text, p_reason_other text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not(public.is_super_admin() or public.has_role('function_admin'::public.app_role,'HCGA')) then
    raise exception 'Akses ditolak';
  end if;
  if p_reason_code not in('resign','end_contract','retirement','termination','deceased','other') then
    raise exception 'Alasan berhenti tidak valid';
  end if;
  if p_reason_code='other' and length(trim(coalesce(p_reason_other,'')))<3 then
    raise exception 'Isi alasan berhenti lainnya';
  end if;
  insert into public.employee_exit_letters(employee_id,reason_code,reason_other,updated_by)
  values(p_employee_id,p_reason_code,case when p_reason_code='other' then trim(p_reason_other) end,auth.uid())
  on conflict(employee_id) do update set reason_code=excluded.reason_code,reason_other=excluded.reason_other,updated_by=auth.uid(),updated_at=now();
  return jsonb_build_object('employee_id',p_employee_id,'reason_code',p_reason_code);
end $function$;
REVOKE ALL ON FUNCTION public.set_employee_exit_reason(uuid,text,text) FROM PUBLIC;


CREATE OR REPLACE FUNCTION public.get_employee_exit_letters()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not(public.is_super_admin() or public.has_role('function_admin'::public.app_role,'HCGA') or public.is_director()) then
    raise exception 'Akses ditolak';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
    'employee_id',l.employee_id,'reason_code',l.reason_code,'reason_other',l.reason_other,
    'letter_no',l.letter_no,'letter_date',l.letter_date,
    'available_date',public.employee_exit_letter_available_date(e.inactive_date)))
    from public.employee_exit_letters l join public.employees e on e.id=l.employee_id),'[]'::jsonb);
end $function$;
REVOKE ALL ON FUNCTION public.get_employee_exit_letters() FROM PUBLIC;


CREATE OR REPLACE FUNCTION public.issue_employee_exit_letter(p_employee_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  e record; l public.employee_exit_letters%rowtype; v_available date; v_today date;
  v_seq int; v_year int; v_roman text; v_no text;
begin
  if not(public.is_super_admin() or public.has_role('function_admin'::public.app_role,'HCGA')) then
    raise exception 'Akses ditolak';
  end if;
  select emp.id, emp.employee_no, emp.full_name, emp.gender, emp.join_date, emp.inactive_date, emp.status,
         c.code company_code, c.name company_name, coalesce(c.payroll_group,'ARMADA') payroll_group,
         p.name position_name,
         nullif(concat_ws(' / ', d.name, nullif(dv.name, d.name)),'') department_name
    into e
  from public.employees emp
  left join public.companies c on c.id=emp.company_id
  left join public.positions p on p.id=emp.position_id
  left join public.divisions dv on dv.id=p.division_id
  left join public.departments d on d.id=dv.department_id
  where emp.id=p_employee_id;
  if e.id is null then raise exception 'Karyawan tidak ditemukan'; end if;
  if e.payroll_group<>'ARMADA' then raise exception 'Surat Keterangan Kerja tidak diterbitkan untuk karyawan di luar Armada Group'; end if;
  if e.status<>'inactive' or e.inactive_date is null then raise exception 'Surat hanya untuk karyawan nonaktif yang memiliki tanggal kerja terakhir'; end if;
  if e.join_date is null then raise exception 'Tanggal masuk karyawan belum diisi'; end if;
  select * into l from public.employee_exit_letters where employee_id=p_employee_id for update;
  if l.employee_id is null then raise exception 'Alasan berhenti belum diisi. Lengkapi lewat Edit karyawan.'; end if;

  v_available := public.employee_exit_letter_available_date(e.inactive_date);
  v_today := (now() at time zone 'Asia/Jakarta')::date;
  if v_today < v_available then
    raise exception 'Surat Keterangan Kerja belum bisa diunduh. Tersedia mulai %', to_char(v_available,'DD-MM-YYYY');
  end if;

  if l.letter_no is null then
    v_year := extract(year from v_available)::int;
    insert into public.hcga_letter_number_counters(kode_jenis, entity_code, year, last_seq)
    values('SKK', coalesce(e.company_code,'ALI'), v_year, 1)
    on conflict(kode_jenis, entity_code, year) do update set last_seq=public.hcga_letter_number_counters.last_seq+1
    returning last_seq into v_seq;
    v_roman := (array['I','II','III','IV','V','VI','VII','VIII','IX','X','XI','XII'])[extract(month from v_available)::int];
    v_no := format('SKK/%s/%s/%s/%s', lpad(v_seq::text,3,'0'), coalesce(e.company_code,'ALI'), v_roman, v_year);
    update public.employee_exit_letters set letter_no=v_no, letter_date=v_available,
      first_downloaded_at=now(), first_downloaded_by=auth.uid()
    where employee_id=p_employee_id returning * into l;
  end if;

  return jsonb_build_object(
    'letter_no',l.letter_no,'letter_date',l.letter_date,
    'company_name',e.company_name,'employee_name',e.full_name,'employee_no',e.employee_no,
    'division',coalesce(e.department_name,'-'),
    'first_position',coalesce(e.position_name,'-'),'last_position',coalesce(e.position_name,'-'),
    'join_date',e.join_date,'end_date',e.inactive_date,
    'reason_id',public.employee_exit_reason_label(l.reason_code,l.reason_other,'id'),
    'reason_en',public.employee_exit_reason_label(l.reason_code,l.reason_other,'en'),
    'gender',e.gender);
end $function$;
REVOKE ALL ON FUNCTION public.issue_employee_exit_letter(uuid) FROM PUBLIC;


COMMIT;
