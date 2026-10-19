-- Supabase internal employee assessment v1 and ESS self-service v27 (2026-10-10):
-- five tables with RLS and the HCGA/director/employee RPCs. Standalone changes:
-- generate_hcga_employee_assessment_test_link uses search_path public, extensions
-- (as the existing test-link functions) because pgcrypto lives in extensions; new
-- RPCs get no runtime grant until a backend slice uses them.
-- Applied automatically only to local armada_ass_dev; staging/production need approval.
BEGIN;
DO $$ BEGIN
 IF current_database() NOT IN ('armada_ass_dev','armada_ass_staging') OR current_user<>'postgres'
 OR inet_server_addr() IS NULL OR host(inet_server_addr()) NOT IN ('127.0.0.1','::1')
 THEN RAISE EXCEPTION 'Local armada_ass_dev/postgres required'; END IF;
END $$;

create table public.hcga_employee_assessments (
  id uuid primary key default gen_random_uuid(),
  assessment_no text not null unique,
  employee_id uuid not null references public.employees(id),
  purpose text not null check (purpose in ('promosi_suksesi','pemetaan_rutin','pengembangan_individual')),
  status text not null default 'DRAFT' check (status in ('DRAFT','TEST_IN_PROGRESS','INTERVIEW','LEADERSHIP_RATING','HCGA_REVIEW','COMPLETED','CANCELLED')),
  note text,
  batch_label text,
  test_session_token text,
  test_session_expires_at timestamptz,
  employee_snapshot jsonb,
  kpi_snapshot jsonb not null default '[]'::jsonb,
  kpi_score numeric,
  leadership_score numeric,
  interview_score numeric,
  test_score numeric,
  combined_score numeric,
  combined_grade text,
  conclusion text,
  cancel_reason text,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz,
  deleted_at timestamptz
);
create index hcga_employee_assessments_employee_idx on public.hcga_employee_assessments(employee_id);
create index hcga_employee_assessments_status_idx on public.hcga_employee_assessments(status) where deleted_at is null;
create unique index hcga_employee_assessments_token_idx on public.hcga_employee_assessments(test_session_token) where test_session_token is not null;

create table public.hcga_employee_assessment_assignments (
  id uuid primary key default gen_random_uuid(),
  assessment_id uuid not null references public.hcga_employee_assessments(id) on delete cascade,
  module_key text not null,
  test_type text not null,
  status text not null default 'menunggu' check (status in ('menunggu','selesai')),
  raw_answers jsonb,
  result jsonb,
  completed_at date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(assessment_id, module_key)
);

create table public.hcga_employee_assessment_interviews (
  id uuid primary key default gen_random_uuid(),
  assessment_id uuid not null unique references public.hcga_employee_assessments(id) on delete cascade,
  scheduled_date date,
  scheduled_time text,
  mode text,
  status text not null default 'menunggu' check (status in ('menunggu','selesai','tidak_hadir')),
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.hcga_employee_assessment_interview_scores (
  id uuid primary key default gen_random_uuid(),
  assessment_id uuid not null unique references public.hcga_employee_assessments(id) on delete cascade,
  scores jsonb not null,
  total_score numeric not null,
  note text,
  rated_by uuid default auth.uid(),
  rated_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.hcga_employee_assessment_leadership_ratings (
  id uuid primary key default gen_random_uuid(),
  assessment_id uuid not null unique references public.hcga_employee_assessments(id) on delete cascade,
  competency_score numeric not null check (competency_score between 0 and 100),
  quality_score numeric not null check (quality_score between 0 and 100),
  behaviour_score numeric not null check (behaviour_score between 0 and 100),
  note text,
  rated_by uuid default auth.uid(),
  rated_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.hcga_employee_assessments enable row level security;
alter table public.hcga_employee_assessment_assignments enable row level security;
alter table public.hcga_employee_assessment_interviews enable row level security;
alter table public.hcga_employee_assessment_interview_scores enable row level security;
alter table public.hcga_employee_assessment_leadership_ratings enable row level security;

create policy hcga_employee_assessments_admin_write on public.hcga_employee_assessments for all
  using (public.is_super_admin() or public.has_role('function_admin'::public.app_role,'HCGA'))
  with check (public.is_super_admin() or public.has_role('function_admin'::public.app_role,'HCGA'));
create policy hcga_employee_assessments_read on public.hcga_employee_assessments for select
  using (public.is_super_admin() or public.has_role('function_admin'::public.app_role,'HCGA') or public.is_director());

create policy hcga_employee_assessment_assignments_admin_write on public.hcga_employee_assessment_assignments for all
  using (public.is_super_admin() or public.has_role('function_admin'::public.app_role,'HCGA'))
  with check (public.is_super_admin() or public.has_role('function_admin'::public.app_role,'HCGA'));
create policy hcga_employee_assessment_assignments_read on public.hcga_employee_assessment_assignments for select
  using (public.is_super_admin() or public.has_role('function_admin'::public.app_role,'HCGA') or public.is_director());

create policy hcga_employee_assessment_interviews_admin_write on public.hcga_employee_assessment_interviews for all
  using (public.is_super_admin() or public.has_role('function_admin'::public.app_role,'HCGA'))
  with check (public.is_super_admin() or public.has_role('function_admin'::public.app_role,'HCGA'));
create policy hcga_employee_assessment_interviews_read on public.hcga_employee_assessment_interviews for select
  using (public.is_super_admin() or public.has_role('function_admin'::public.app_role,'HCGA') or public.is_director());

create policy hcga_employee_assessment_interview_scores_admin_write on public.hcga_employee_assessment_interview_scores for all
  using (public.is_super_admin() or public.has_role('function_admin'::public.app_role,'HCGA'))
  with check (public.is_super_admin() or public.has_role('function_admin'::public.app_role,'HCGA'));
create policy hcga_employee_assessment_interview_scores_read on public.hcga_employee_assessment_interview_scores for select
  using (public.is_super_admin() or public.has_role('function_admin'::public.app_role,'HCGA') or public.is_director());

create policy hcga_employee_assessment_leadership_ratings_admin_write on public.hcga_employee_assessment_leadership_ratings for all
  using (public.is_super_admin() or public.has_role('function_admin'::public.app_role,'HCGA'))
  with check (public.is_super_admin() or public.has_role('function_admin'::public.app_role,'HCGA'));
create policy hcga_employee_assessment_leadership_ratings_read on public.hcga_employee_assessment_leadership_ratings for select
  using (public.is_super_admin() or public.has_role('function_admin'::public.app_role,'HCGA') or public.is_director());

CREATE FUNCTION public.recompute_hcga_employee_assessment_test_score(p_assessment_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_score numeric;
begin
  select round(avg((a.result->>'overall')::numeric),2) into v_score
  from public.hcga_employee_assessment_assignments a
  where a.assessment_id = p_assessment_id and a.status = 'selesai' and a.module_key in ('eq','gca','sta','pauli') and a.result ? 'overall';
  update public.hcga_employee_assessments set test_score = v_score, updated_at = now() where id = p_assessment_id;
  perform public.recompute_hcga_employee_assessment_combined(p_assessment_id);
end $function$;
REVOKE ALL ON FUNCTION public.recompute_hcga_employee_assessment_test_score(p_assessment_id uuid) FROM PUBLIC;

CREATE FUNCTION public.recompute_hcga_employee_assessment_combined(p_assessment_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_a public.hcga_employee_assessments; v_combined numeric; v_grade text;
begin
  select * into v_a from public.hcga_employee_assessments where id = p_assessment_id;
  if v_a.id is null then return; end if;
  if v_a.purpose = 'promosi_suksesi' then
    if v_a.kpi_score is not null and v_a.leadership_score is not null and v_a.interview_score is not null and v_a.test_score is not null then
      v_combined := round(v_a.kpi_score*0.30 + v_a.leadership_score*0.30 + v_a.interview_score*0.25 + v_a.test_score*0.15, 2);
      v_grade := case when v_combined>=85 then 'A' when v_combined>=70 then 'B' when v_combined>=60 then 'C' when v_combined>=40 then 'D' else 'E' end;
    else
      v_combined := null; v_grade := null;
    end if;
  elsif v_a.purpose = 'pengembangan_individual' then
    if v_a.test_score is not null then
      if v_a.interview_score is not null then
        v_combined := round((v_a.test_score + v_a.interview_score)/2, 2);
      else
        v_combined := round(v_a.test_score, 2);
      end if;
    else
      v_combined := null;
    end if;
    v_grade := null;
  else
    v_combined := null; v_grade := null;
  end if;
  update public.hcga_employee_assessments set combined_score = v_combined, combined_grade = v_grade, updated_at = now() where id = p_assessment_id;
end $function$;
REVOKE ALL ON FUNCTION public.recompute_hcga_employee_assessment_combined(p_assessment_id uuid) FROM PUBLIC;

CREATE FUNCTION public.create_hcga_employee_assessment(p_employee_id uuid, p_purpose text, p_note text DEFAULT NULL::text, p_batch_label text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_id uuid; v_emp public.employees; v_position text; v_no text;
  v_purpose text := lower(coalesce(p_purpose,''));
  v_kpi jsonb; v_kpi_score numeric;
  v_modules text[]; m text;
  v_label jsonb := jsonb_build_object('eq','EQ (Kecerdasan Emosional)','gca','Tes Kemampuan Umum (Armada)','wpi','Inventori Preferensi Kerja (Armada)','sta','Tes Struktur Kemampuan Berpikir (Armada)','disc','Profil Gaya Kerja (DISC - Internal)','pauli','Tes Pauli (Konsentrasi & Ketelitian)');
begin
  if not public.assessment_is_hcga() then raise exception 'Hanya HCGA yang dapat membuat Asesmen Internal'; end if;
  if v_purpose not in ('promosi_suksesi','pemetaan_rutin','pengembangan_individual') then raise exception 'Tujuan asesmen tidak dikenal'; end if;
  select e.* into v_emp from public.employees e where e.id = p_employee_id;
  if v_emp.id is null then raise exception 'Karyawan tidak ditemukan'; end if;
  select coalesce(p.name,'-') into v_position from public.positions p where p.id = v_emp.position_id;
  if upper(coalesce(v_position,'')) like '%DIREKTUR%' or upper(coalesce(v_position,'')) like '%KOMISARIS%' then raise exception 'Direktur dan Komisaris tidak menjadi peserta Asesmen Internal'; end if;
  if v_emp.status <> 'active' then raise exception 'Karyawan nonaktif tidak dapat dibuatkan Asesmen Internal'; end if;
  if exists(select 1 from public.hcga_employee_assessments a where a.employee_id = p_employee_id and a.deleted_at is null and a.status not in ('COMPLETED','CANCELLED')) then
    raise exception 'Karyawan ini masih memiliki Asesmen Internal yang berjalan';
  end if;

  select coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) into v_kpi from (
    select kr.id, kr.period_id, kp.start_date period_start, kp.end_date period_end, kr.final_score score, kr.status
    from public.kpi_cycle_reviews kr
    join public.kpi_periods kp on kp.id = kr.period_id
    where kr.employee_id = p_employee_id and kr.status in ('published','acknowledged')
    order by kp.end_date desc limit 1
  ) x;
  select (z->>'score')::numeric into v_kpi_score from jsonb_array_elements(v_kpi) z limit 1;

  v_no := 'AIK-'||to_char(current_date,'YYYYMM')||'-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,6));

  insert into public.hcga_employee_assessments(
    assessment_no, employee_id, purpose, status, note, batch_label, employee_snapshot, kpi_snapshot, kpi_score, created_by
  ) values (
    v_no, p_employee_id, v_purpose, 'DRAFT', nullif(trim(coalesce(p_note,'')),''), nullif(trim(coalesce(p_batch_label,'')),''),
    jsonb_build_object('id',v_emp.id,'employee_no',v_emp.employee_no,'full_name',v_emp.full_name,'position',v_position,'join_date',v_emp.join_date),
    v_kpi, v_kpi_score, auth.uid()
  ) returning id into v_id;

  v_modules := case v_purpose
    when 'promosi_suksesi' then array['eq','gca','sta','pauli']
    when 'pemetaan_rutin' then array['disc','wpi']
    else array['eq','gca','wpi','sta','disc','pauli']
  end;
  foreach m in array v_modules loop
    insert into public.hcga_employee_assessment_assignments(assessment_id, module_key, test_type, status)
    values (v_id, m, v_label->>m, 'menunggu');
  end loop;

  return v_id;
end $function$;
REVOKE ALL ON FUNCTION public.create_hcga_employee_assessment(p_employee_id uuid, p_purpose text, p_note text, p_batch_label text) FROM PUBLIC;

CREATE FUNCTION public.generate_hcga_employee_assessment_test_link(p_assessment_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare v_token text; v_expires timestamptz; v_pending int; v_a public.hcga_employee_assessments;
begin
  if not public.assessment_is_hcga() then raise exception 'Akses ditolak'; end if;
  select * into v_a from public.hcga_employee_assessments where id = p_assessment_id and deleted_at is null;
  if v_a.id is null then raise exception 'Asesmen tidak ditemukan'; end if;
  select count(*) into v_pending from public.hcga_employee_assessment_assignments where assessment_id = p_assessment_id and status = 'menunggu';
  if v_pending = 0 then raise exception 'Tidak ada modul test yang menunggu untuk asesmen ini'; end if;
  v_token := encode(gen_random_bytes(20),'hex');
  v_expires := now() + interval '14 days';
  update public.hcga_employee_assessments set test_session_token = v_token, test_session_expires_at = v_expires,
    status = case when status = 'DRAFT' then 'TEST_IN_PROGRESS' else status end, updated_at = now()
  where id = p_assessment_id;
  return jsonb_build_object('token', v_token, 'expires_at', v_expires, 'pending_count', v_pending);
end $function$;
REVOKE ALL ON FUNCTION public.generate_hcga_employee_assessment_test_link(p_assessment_id uuid) FROM PUBLIC;

CREATE FUNCTION public.cancel_hcga_employee_assessment(p_assessment_id uuid, p_reason text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not public.assessment_is_hcga() then raise exception 'Akses ditolak'; end if;
  update public.hcga_employee_assessments set status = 'CANCELLED', cancel_reason = nullif(trim(coalesce(p_reason,'')),''), updated_at = now()
  where id = p_assessment_id and deleted_at is null;
  if not found then raise exception 'Asesmen tidak ditemukan'; end if;
end $function$;
REVOKE ALL ON FUNCTION public.cancel_hcga_employee_assessment(p_assessment_id uuid, p_reason text) FROM PUBLIC;

CREATE FUNCTION public.finalize_hcga_employee_assessment(p_assessment_id uuid, p_conclusion text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not public.assessment_is_hcga() then raise exception 'Akses ditolak'; end if;
  if not exists(select 1 from public.hcga_employee_assessments where id = p_assessment_id and deleted_at is null) then raise exception 'Asesmen tidak ditemukan'; end if;
  perform public.recompute_hcga_employee_assessment_combined(p_assessment_id);
  update public.hcga_employee_assessments set conclusion = nullif(trim(coalesce(p_conclusion,'')),''), status = 'COMPLETED', completed_at = now(), updated_at = now()
  where id = p_assessment_id;
end $function$;
REVOKE ALL ON FUNCTION public.finalize_hcga_employee_assessment(p_assessment_id uuid, p_conclusion text) FROM PUBLIC;

CREATE FUNCTION public.get_hcga_employee_assessment_workspace()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not public.assessment_is_hcga() then raise exception 'Akses ditolak'; end if;
  return coalesce((
    select jsonb_agg(to_jsonb(x) order by x.created_at desc) from (
      select a.id, a.assessment_no, a.employee_id, e.employee_no, e.full_name,
        coalesce(a.employee_snapshot->>'position','-') position,
        a.purpose, a.status, a.batch_label, a.created_at, a.completed_at,
        a.kpi_score, a.leadership_score, a.interview_score, a.test_score, a.combined_score, a.combined_grade,
        (select count(*) from public.hcga_employee_assessment_assignments ta where ta.assessment_id=a.id and ta.status='menunggu') pending_modules,
        (select count(*) from public.hcga_employee_assessment_assignments ta where ta.assessment_id=a.id) total_modules,
        coalesce((select i.status from public.hcga_employee_assessment_interviews i where i.assessment_id=a.id),'belum_dijadwalkan') interview_status,
        exists(select 1 from public.hcga_employee_assessment_leadership_ratings l where l.assessment_id=a.id) leadership_done
      from public.hcga_employee_assessments a
      join public.employees e on e.id = a.employee_id
      where a.deleted_at is null
    ) x
  ), '[]'::jsonb);
end $function$;
REVOKE ALL ON FUNCTION public.get_hcga_employee_assessment_workspace() FROM PUBLIC;

CREATE FUNCTION public.get_hcga_employee_assessment_detail(p_assessment_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_a public.hcga_employee_assessments;
begin
  if not public.assessment_is_hcga() then raise exception 'Akses ditolak'; end if;
  select * into v_a from public.hcga_employee_assessments where id = p_assessment_id and deleted_at is null;
  if v_a.id is null then raise exception 'Asesmen tidak ditemukan'; end if;
  return jsonb_build_object(
    'assessment', (to_jsonb(v_a) - 'test_session_token'),
    'employee', (select jsonb_build_object('id',e.id,'employee_no',e.employee_no,'full_name',e.full_name,'position',coalesce(p.name,'-'),'department',coalesce(d.name,'-'),'mobile_phone',e.mobile_phone)
      from public.employees e left join public.positions p on p.id=e.position_id left join public.divisions dv on dv.id=p.division_id left join public.departments d on d.id=dv.department_id
      where e.id = v_a.employee_id),
    'modules', coalesce((select jsonb_agg(to_jsonb(ta) order by public.hcga_test_module_sort_key(ta.module_key)) from public.hcga_employee_assessment_assignments ta where ta.assessment_id=v_a.id),'[]'::jsonb),
    'interview', (select to_jsonb(i) from public.hcga_employee_assessment_interviews i where i.assessment_id=v_a.id),
    'interview_scores', (select to_jsonb(s) from public.hcga_employee_assessment_interview_scores s where s.assessment_id=v_a.id),
    'leadership_rating', (select to_jsonb(l) from public.hcga_employee_assessment_leadership_ratings l where l.assessment_id=v_a.id)
  );
end $function$;
REVOKE ALL ON FUNCTION public.get_hcga_employee_assessment_detail(p_assessment_id uuid) FROM PUBLIC;

CREATE FUNCTION public.get_hcga_employee_assessment_employee_options()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not public.assessment_is_hcga() then raise exception 'Akses ditolak'; end if;
  return coalesce((
    select jsonb_agg(to_jsonb(x) order by x.full_name) from (
      select e.id, e.employee_no, e.full_name, e.join_date, coalesce(p.name,'-') position, coalesce(d.name,'-') department
      from public.employees e
      left join public.positions p on p.id = e.position_id
      left join public.divisions v on v.id = p.division_id
      left join public.departments d on d.id = v.department_id
      where e.status = 'active'
        and upper(coalesce(p.name,'')) not like '%DIREKTUR%'
        and upper(coalesce(p.name,'')) not like '%KOMISARIS%'
        and not exists(
          select 1 from public.hcga_employee_assessments a
          where a.employee_id = e.id and a.deleted_at is null and a.status not in ('COMPLETED','CANCELLED')
        )
    ) x
  ), '[]'::jsonb);
end $function$;
REVOKE ALL ON FUNCTION public.get_hcga_employee_assessment_employee_options() FROM PUBLIC;

CREATE FUNCTION public.set_hcga_employee_assessment_interview_schedule(p_assessment_id uuid, p_date date, p_time text DEFAULT NULL::text, p_mode text DEFAULT 'tatap_muka'::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not public.assessment_is_hcga() then raise exception 'Akses ditolak'; end if;
  if not exists(select 1 from public.hcga_employee_assessments where id = p_assessment_id and deleted_at is null) then raise exception 'Asesmen tidak ditemukan'; end if;
  insert into public.hcga_employee_assessment_interviews(assessment_id, scheduled_date, scheduled_time, mode, status)
  values (p_assessment_id, p_date, p_time, p_mode, 'menunggu')
  on conflict (assessment_id) do update set scheduled_date = excluded.scheduled_date, scheduled_time = excluded.scheduled_time, mode = excluded.mode, status = 'menunggu', updated_at = now();
end $function$;
REVOKE ALL ON FUNCTION public.set_hcga_employee_assessment_interview_schedule(p_assessment_id uuid, p_date date, p_time text, p_mode text) FROM PUBLIC;

CREATE FUNCTION public.set_hcga_employee_assessment_interview_outcome(p_assessment_id uuid, p_outcome text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not public.assessment_is_hcga() then raise exception 'Akses ditolak'; end if;
  if p_outcome not in ('tidak_hadir') then raise exception 'Outcome tidak dikenal'; end if;
  update public.hcga_employee_assessment_interviews set status = p_outcome, updated_at = now() where assessment_id = p_assessment_id;
  if not found then raise exception 'Interview belum dijadwalkan untuk asesmen ini'; end if;
end $function$;
REVOKE ALL ON FUNCTION public.set_hcga_employee_assessment_interview_outcome(p_assessment_id uuid, p_outcome text) FROM PUBLIC;

CREATE FUNCTION public.submit_hcga_employee_assessment_interview_scores(p_assessment_id uuid, p_scores jsonb, p_note text DEFAULT NULL::text)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_total numeric; v_count int;
begin
  if not public.assessment_is_hcga() then raise exception 'Akses ditolak'; end if;
  if not exists(select 1 from public.hcga_employee_assessments where id = p_assessment_id and deleted_at is null) then raise exception 'Asesmen tidak ditemukan'; end if;
  select count(*), coalesce(sum((z->>'score')::numeric),0) into v_count, v_total from jsonb_array_elements(p_scores) z;
  if v_count <> 5 then raise exception 'Interview Asesmen Internal menggunakan 5 aspek penilaian'; end if;
  v_total := round((v_total/25)*100, 2);

  insert into public.hcga_employee_assessment_interview_scores(assessment_id, scores, total_score, note, rated_by)
  values (p_assessment_id, p_scores, v_total, nullif(trim(coalesce(p_note,'')),''), auth.uid())
  on conflict (assessment_id) do update set scores = excluded.scores, total_score = excluded.total_score, note = excluded.note, rated_by = excluded.rated_by, rated_at = now(), updated_at = now();

  insert into public.hcga_employee_assessment_interviews(assessment_id, status)
  values (p_assessment_id, 'selesai')
  on conflict (assessment_id) do update set status = 'selesai', updated_at = now();

  update public.hcga_employee_assessments set interview_score = v_total,
    status = case when status in ('TEST_IN_PROGRESS','INTERVIEW','DRAFT') then 'LEADERSHIP_RATING' else status end,
    updated_at = now()
  where id = p_assessment_id;

  perform public.recompute_hcga_employee_assessment_combined(p_assessment_id);
  return v_total;
end $function$;
REVOKE ALL ON FUNCTION public.submit_hcga_employee_assessment_interview_scores(p_assessment_id uuid, p_scores jsonb, p_note text) FROM PUBLIC;

CREATE FUNCTION public.submit_hcga_employee_assessment_leadership_rating(p_assessment_id uuid, p_competency numeric, p_quality numeric, p_behaviour numeric, p_note text DEFAULT NULL::text)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_score numeric;
begin
  if not public.assessment_is_hcga() then raise exception 'Akses ditolak'; end if;
  if not exists(select 1 from public.hcga_employee_assessments where id = p_assessment_id and deleted_at is null) then raise exception 'Asesmen tidak ditemukan'; end if;
  if p_competency is null or p_quality is null or p_behaviour is null or p_competency<0 or p_competency>100 or p_quality<0 or p_quality>100 or p_behaviour<0 or p_behaviour>100 then
    raise exception 'Nilai Penilaian Pimpinan harus 0-100';
  end if;
  v_score := round((p_competency+p_quality+p_behaviour)/3, 2);
  insert into public.hcga_employee_assessment_leadership_ratings(assessment_id, competency_score, quality_score, behaviour_score, note, rated_by)
  values (p_assessment_id, p_competency, p_quality, p_behaviour, nullif(trim(coalesce(p_note,'')),''), auth.uid())
  on conflict (assessment_id) do update set competency_score=excluded.competency_score, quality_score=excluded.quality_score, behaviour_score=excluded.behaviour_score, note=excluded.note, rated_by=excluded.rated_by, rated_at=now(), updated_at=now();
  update public.hcga_employee_assessments set leadership_score = v_score,
    status = case when status = 'LEADERSHIP_RATING' then 'HCGA_REVIEW' else status end, updated_at = now()
  where id = p_assessment_id;
  perform public.recompute_hcga_employee_assessment_combined(p_assessment_id);
  return v_score;
end $function$;
REVOKE ALL ON FUNCTION public.submit_hcga_employee_assessment_leadership_rating(p_assessment_id uuid, p_competency numeric, p_quality numeric, p_behaviour numeric, p_note text) FROM PUBLIC;

CREATE FUNCTION public.get_director_employee_assessment_list()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not public.is_director() then raise exception 'Akses Direktur diperlukan'; end if;
  return coalesce((
    select jsonb_agg(to_jsonb(x) order by x.created_at desc) from (
      select a.id, a.assessment_no, coalesce(a.employee_snapshot->>'full_name','-') full_name,
        coalesce(a.employee_snapshot->>'position','-') position, a.purpose, a.status, a.combined_score, a.combined_grade, a.completed_at, a.created_at
      from public.hcga_employee_assessments a where a.deleted_at is null and a.status = 'COMPLETED'
    ) x
  ), '[]'::jsonb);
end $function$;
REVOKE ALL ON FUNCTION public.get_director_employee_assessment_list() FROM PUBLIC;

CREATE FUNCTION public.get_director_employee_assessment_report(p_assessment_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_a public.hcga_employee_assessments;
begin
  if not public.is_director() then raise exception 'Akses Direktur diperlukan'; end if;
  select * into v_a from public.hcga_employee_assessments where id = p_assessment_id and deleted_at is null;
  if v_a.id is null then raise exception 'Asesmen tidak ditemukan'; end if;
  return jsonb_build_object(
    'assessment_no', v_a.assessment_no,
    'employee_name', coalesce(v_a.employee_snapshot->>'full_name','-'),
    'position', coalesce(v_a.employee_snapshot->>'position','-'),
    'purpose', v_a.purpose,
    'status', v_a.status,
    'completed_at', v_a.completed_at,
    'kpi_score', v_a.kpi_score,
    'leadership_score', v_a.leadership_score,
    'interview_score', v_a.interview_score,
    'test_score', v_a.test_score,
    'combined_score', v_a.combined_score,
    'combined_grade', v_a.combined_grade,
    'conclusion', v_a.conclusion,
    'profile', case when v_a.purpose = 'pemetaan_rutin' then (
      select jsonb_build_object(
        'disc', (select result from public.hcga_employee_assessment_assignments where assessment_id=v_a.id and module_key='disc'),
        'wpi', (select result from public.hcga_employee_assessment_assignments where assessment_id=v_a.id and module_key='wpi')
      )
    ) else null end
  );
end $function$;
REVOKE ALL ON FUNCTION public.get_director_employee_assessment_report(p_assessment_id uuid) FROM PUBLIC;

CREATE FUNCTION public.get_employee_assessment_test_session(p_token text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_a public.hcga_employee_assessments; v_modules jsonb; v_next text; v_name text;
begin
  select * into v_a from public.hcga_employee_assessments where test_session_token = p_token and deleted_at is null;
  if v_a.id is null then raise exception 'Tautan tidak valid'; end if;
  if v_a.test_session_expires_at < now() then raise exception 'Tautan sudah kedaluwarsa. Hubungi HCGA untuk tautan baru.'; end if;
  select coalesce(v_a.employee_snapshot->>'full_name', e.full_name) into v_name from public.employees e where e.id = v_a.employee_id;
  select coalesce(jsonb_agg(jsonb_build_object('module_key',ta.module_key,'test_type',ta.test_type,'status',ta.status) order by public.hcga_test_module_sort_key(ta.module_key)),'[]'::jsonb)
  into v_modules from public.hcga_employee_assessment_assignments ta where ta.assessment_id = v_a.id;
  select ta.module_key into v_next from public.hcga_employee_assessment_assignments ta where ta.assessment_id = v_a.id and ta.status = 'menunggu'
  order by public.hcga_test_module_sort_key(ta.module_key) limit 1;
  return jsonb_build_object('employee_name', v_name, 'modules', v_modules, 'next_module_key', v_next);
end $function$;
REVOKE ALL ON FUNCTION public.get_employee_assessment_test_session(p_token text) FROM PUBLIC;

CREATE FUNCTION public.get_employee_assessment_test_session_module(p_token text, p_module_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_a public.hcga_employee_assessments; v_ta public.hcga_employee_assessment_assignments; v_name text;
begin
  select * into v_a from public.hcga_employee_assessments where test_session_token = p_token and deleted_at is null;
  if v_a.id is null then raise exception 'Tautan tidak valid'; end if;
  if v_a.test_session_expires_at < now() then raise exception 'Tautan sudah kedaluwarsa. Hubungi HCGA untuk tautan baru.'; end if;
  select * into v_ta from public.hcga_employee_assessment_assignments where assessment_id = v_a.id and module_key = p_module_key and status = 'menunggu';
  if v_ta.id is null then
    if exists(select 1 from public.hcga_employee_assessment_assignments where assessment_id = v_a.id and module_key = p_module_key and status = 'selesai') then
      raise exception 'Modul ini sudah dikerjakan sebelumnya.';
    end if;
    raise exception 'Modul test ini tidak ditugaskan.';
  end if;
  select coalesce(v_a.employee_snapshot->>'full_name', e.full_name) into v_name from public.employees e where e.id = v_a.employee_id;
  return jsonb_build_object('employee_name', v_name, 'module_key', v_ta.module_key, 'test_type', v_ta.test_type);
end $function$;
REVOKE ALL ON FUNCTION public.get_employee_assessment_test_session_module(p_token text, p_module_key text) FROM PUBLIC;

CREATE FUNCTION public.submit_employee_assessment_test_module(p_token text, p_module_key text, p_answers jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_a public.hcga_employee_assessments; v_ta public.hcga_employee_assessment_assignments; v_result jsonb; v_next text; v_name text;
begin
  select * into v_a from public.hcga_employee_assessments where test_session_token = p_token and deleted_at is null;
  if v_a.id is null then raise exception 'Tautan tidak valid'; end if;
  if v_a.test_session_expires_at < now() then raise exception 'Tautan sudah kedaluwarsa'; end if;
  select * into v_ta from public.hcga_employee_assessment_assignments where assessment_id = v_a.id and module_key = p_module_key and status = 'menunggu';
  if v_ta.id is null then
    if exists(select 1 from public.hcga_employee_assessment_assignments where assessment_id = v_a.id and module_key = p_module_key and status = 'selesai') then
      raise exception 'Modul ini sudah dikerjakan sebelumnya.';
    end if;
    raise exception 'Modul test ini tidak ditugaskan.';
  end if;
  v_result := public.score_hcga_recruitment_test(v_ta.module_key, coalesce(p_answers,'{}'::jsonb));
  update public.hcga_employee_assessment_assignments set raw_answers = coalesce(p_answers,'{}'::jsonb), result = v_result, status = 'selesai', completed_at = current_date, updated_at = now()
  where id = v_ta.id;

  select ta.module_key into v_next from public.hcga_employee_assessment_assignments ta where ta.assessment_id = v_a.id and ta.status = 'menunggu'
  order by public.hcga_test_module_sort_key(ta.module_key) limit 1;

  perform public.recompute_hcga_employee_assessment_test_score(v_a.id);

  if v_next is null then
    update public.hcga_employee_assessments set status = case
        when status not in ('COMPLETED','CANCELLED') then
          case when purpose = 'pemetaan_rutin' then 'HCGA_REVIEW' else 'INTERVIEW' end
        else status end,
      updated_at = now()
    where id = v_a.id;
  end if;

  select coalesce(v_a.employee_snapshot->>'full_name', e.full_name) into v_name from public.employees e where e.id = v_a.employee_id;
  return jsonb_build_object('done', v_next is null, 'next_module_key', v_next, 'employee_name', v_name);
end $function$;
REVOKE ALL ON FUNCTION public.submit_employee_assessment_test_module(p_token text, p_module_key text, p_answers jsonb) FROM PUBLIC;

CREATE FUNCTION public.get_my_employee_assessment_status()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_employee uuid;
  v_a public.hcga_employee_assessments;
  v_modules jsonb;
  v_next text;
  v_done int;
  v_total int;
  v_interview jsonb;
  v_leadership_done boolean;
begin
  v_employee := public.my_employee_id();
  if v_employee is null then
    return jsonb_build_object('available', false);
  end if;

  select * into v_a
  from public.hcga_employee_assessments
  where employee_id = v_employee and deleted_at is null
  order by created_at desc
  limit 1;

  if v_a.id is null then
    return jsonb_build_object('available', false);
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('module_key', ta.module_key, 'test_type', ta.test_type, 'status', ta.status)
      order by public.hcga_test_module_sort_key(ta.module_key)), '[]'::jsonb),
    count(*) filter (where ta.status = 'selesai'),
    count(*)
  into v_modules, v_done, v_total
  from public.hcga_employee_assessment_assignments ta
  where ta.assessment_id = v_a.id;

  select ta.module_key into v_next
  from public.hcga_employee_assessment_assignments ta
  where ta.assessment_id = v_a.id and ta.status = 'menunggu'
  order by public.hcga_test_module_sort_key(ta.module_key) limit 1;

  if v_a.purpose <> 'pemetaan_rutin' then
    select jsonb_build_object('status', i.status, 'scheduled_date', i.scheduled_date, 'scheduled_time', i.scheduled_time, 'mode', i.mode)
    into v_interview
    from public.hcga_employee_assessment_interviews i
    where i.assessment_id = v_a.id;

    select exists(select 1 from public.hcga_employee_assessment_leadership_ratings l where l.assessment_id = v_a.id) into v_leadership_done;
  end if;

  return jsonb_build_object(
    'available', true,
    'assessment_no', v_a.assessment_no,
    'purpose', v_a.purpose,
    'status', v_a.status,
    'created_at', v_a.created_at,
    'modules', v_modules,
    'module_progress', jsonb_build_object('done', coalesce(v_done, 0), 'total', coalesce(v_total, 0)),
    'next_module_key', v_next,
    'interview', v_interview,
    'leadership_rating_done', v_leadership_done,
    'conclusion_done', v_a.conclusion is not null
  );
end
$function$;
REVOKE ALL ON FUNCTION public.get_my_employee_assessment_status() FROM PUBLIC;

CREATE FUNCTION public.get_my_employee_assessment_test_session()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_employee uuid; v_a public.hcga_employee_assessments; v_modules jsonb; v_next text; v_name text;
begin
  v_employee := public.my_employee_id();
  if v_employee is null then raise exception 'Akun belum terhubung ke master karyawan'; end if;

  select * into v_a from public.hcga_employee_assessments
  where employee_id = v_employee and deleted_at is null and status not in ('COMPLETED','CANCELLED')
  order by created_at desc limit 1;
  if v_a.id is null then raise exception 'Tidak ada asesmen yang menunggu dikerjakan.'; end if;

  select full_name into v_name from public.employees where id = v_employee;

  select coalesce(jsonb_agg(jsonb_build_object('module_key',ta.module_key,'test_type',ta.test_type,'status',ta.status) order by public.hcga_test_module_sort_key(ta.module_key)),'[]'::jsonb)
  into v_modules from public.hcga_employee_assessment_assignments ta where ta.assessment_id = v_a.id;

  select ta.module_key into v_next from public.hcga_employee_assessment_assignments ta where ta.assessment_id = v_a.id and ta.status = 'menunggu'
  order by public.hcga_test_module_sort_key(ta.module_key) limit 1;

  return jsonb_build_object('employee_name', v_name, 'modules', v_modules, 'next_module_key', v_next);
end $function$;
REVOKE ALL ON FUNCTION public.get_my_employee_assessment_test_session() FROM PUBLIC;

CREATE FUNCTION public.get_my_employee_assessment_test_session_module(p_module_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_employee uuid; v_a public.hcga_employee_assessments; v_ta public.hcga_employee_assessment_assignments; v_name text;
begin
  v_employee := public.my_employee_id();
  if v_employee is null then raise exception 'Akun belum terhubung ke master karyawan'; end if;

  select * into v_a from public.hcga_employee_assessments
  where employee_id = v_employee and deleted_at is null and status not in ('COMPLETED','CANCELLED')
  order by created_at desc limit 1;
  if v_a.id is null then raise exception 'Tidak ada asesmen yang menunggu dikerjakan.'; end if;

  select * into v_ta from public.hcga_employee_assessment_assignments where assessment_id = v_a.id and module_key = p_module_key and status = 'menunggu';
  if v_ta.id is null then
    if exists(select 1 from public.hcga_employee_assessment_assignments where assessment_id = v_a.id and module_key = p_module_key and status = 'selesai') then
      raise exception 'Modul ini sudah dikerjakan sebelumnya.';
    end if;
    raise exception 'Modul test ini tidak ditugaskan.';
  end if;

  select full_name into v_name from public.employees where id = v_employee;
  return jsonb_build_object('employee_name', v_name, 'module_key', v_ta.module_key, 'test_type', v_ta.test_type);
end $function$;
REVOKE ALL ON FUNCTION public.get_my_employee_assessment_test_session_module(p_module_key text) FROM PUBLIC;

CREATE FUNCTION public.submit_my_employee_assessment_test_module(p_module_key text, p_answers jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_employee uuid; v_a public.hcga_employee_assessments; v_ta public.hcga_employee_assessment_assignments; v_result jsonb; v_next text; v_name text;
begin
  v_employee := public.my_employee_id();
  if v_employee is null then raise exception 'Akun belum terhubung ke master karyawan'; end if;

  select * into v_a from public.hcga_employee_assessments
  where employee_id = v_employee and deleted_at is null and status not in ('COMPLETED','CANCELLED')
  order by created_at desc limit 1;
  if v_a.id is null then raise exception 'Tidak ada asesmen yang menunggu dikerjakan.'; end if;

  select * into v_ta from public.hcga_employee_assessment_assignments where assessment_id = v_a.id and module_key = p_module_key and status = 'menunggu';
  if v_ta.id is null then
    if exists(select 1 from public.hcga_employee_assessment_assignments where assessment_id = v_a.id and module_key = p_module_key and status = 'selesai') then
      raise exception 'Modul ini sudah dikerjakan sebelumnya.';
    end if;
    raise exception 'Modul test ini tidak ditugaskan.';
  end if;

  v_result := public.score_hcga_recruitment_test(v_ta.module_key, coalesce(p_answers,'{}'::jsonb));
  update public.hcga_employee_assessment_assignments set raw_answers = coalesce(p_answers,'{}'::jsonb), result = v_result, status = 'selesai', completed_at = current_date, updated_at = now()
  where id = v_ta.id;

  select ta.module_key into v_next from public.hcga_employee_assessment_assignments ta where ta.assessment_id = v_a.id and ta.status = 'menunggu'
  order by public.hcga_test_module_sort_key(ta.module_key) limit 1;

  perform public.recompute_hcga_employee_assessment_test_score(v_a.id);

  if v_next is null then
    update public.hcga_employee_assessments set status = case
        when status not in ('COMPLETED','CANCELLED') then
          case when purpose = 'pemetaan_rutin' then 'HCGA_REVIEW' else 'INTERVIEW' end
        else status end,
      updated_at = now()
    where id = v_a.id;
  end if;

  select full_name into v_name from public.employees where id = v_employee;
  return jsonb_build_object('done', v_next is null, 'next_module_key', v_next, 'employee_name', v_name);
end $function$;
REVOKE ALL ON FUNCTION public.submit_my_employee_assessment_test_module(p_module_key text, p_answers jsonb) FROM PUBLIC;
COMMIT;
