-- Supabase V17.79/V17.80 2026-10-30 (port F): interview packages per position (versions,
-- requisition links, revisions), package scoring/knockout/finalize, and the written interview
-- test. Omitted data: the PROC-LOG package seed (the merge carries it).
-- ASS deviation (V17.37 behaviour kept): save_hcga_recruitment_interview is NOT replaced, so
-- new interviews stay package_mode 'legacy' and keep the V17.37 scoring/finalize flow until a
-- package-interview screen exists. The legacy score/finalize functions refuse only package
-- interviews (carried by the merge); the workspace returns the new interview keys.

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

CREATE TABLE IF NOT EXISTS public.hcga_interview_packages(
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null,
  position_id uuid references public.positions(id),
  status text not null default 'draft' check(status in('draft','active','inactive')),
  current_version_id uuid,
  notes text,
  created_by uuid default auth.uid(), created_at timestamptz not null default now(),
  updated_by uuid default auth.uid(), updated_at timestamptz not null default now()
);
CREATE TABLE IF NOT EXISTS public.hcga_interview_package_versions(
  id uuid primary key default gen_random_uuid(),
  package_id uuid not null references public.hcga_interview_packages(id) on delete cascade,
  version_no integer not null,
  status text not null default 'draft' check(status in('draft','published','retired')),
  content jsonb not null default '{}'::jsonb,
  answer_key jsonb not null default '{}'::jsonb,
  config jsonb not null default '{}'::jsonb,
  change_note text,
  created_by uuid default auth.uid(), created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  published_by uuid, published_at timestamptz,
  unique(package_id,version_no)
);
ALTER TABLE public.hcga_interview_packages DROP CONSTRAINT IF EXISTS hcga_interview_packages_current_version_fk;
ALTER TABLE public.hcga_interview_packages ADD CONSTRAINT hcga_interview_packages_current_version_fk
  FOREIGN KEY (current_version_id) REFERENCES public.hcga_interview_package_versions(id);
CREATE TABLE IF NOT EXISTS public.hcga_interview_package_requisitions(
  requisition_id uuid primary key references public.hcga_recruitment_requisitions(id) on delete cascade,
  package_id uuid not null references public.hcga_interview_packages(id) on delete cascade,
  linked_by uuid default auth.uid(), linked_at timestamptz not null default now()
);
CREATE TABLE IF NOT EXISTS public.hcga_recruitment_interview_revisions(
  id uuid primary key default gen_random_uuid(),
  interview_id uuid not null references public.hcga_recruitment_interviews(id) on delete cascade,
  score_id uuid references public.hcga_recruitment_interview_scores(id) on delete set null,
  change_type text not null,
  reason text not null,
  before_data jsonb, after_data jsonb,
  actor_user_id uuid default auth.uid(), created_at timestamptz not null default now()
);
ALTER TABLE public.hcga_interview_packages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hcga_interview_package_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hcga_interview_package_requisitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hcga_recruitment_interview_revisions ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.hcga_recruitment_interviews
  ADD COLUMN IF NOT EXISTS package_mode text NOT NULL DEFAULT 'legacy',
  ADD COLUMN IF NOT EXISTS package_version_id uuid REFERENCES public.hcga_interview_package_versions(id),
  ADD COLUMN IF NOT EXISTS final_score numeric(6,2),
  ADD COLUMN IF NOT EXISTS decision text,
  ADD COLUMN IF NOT EXISTS decision_detail jsonb,
  ADD COLUMN IF NOT EXISTS knockout boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS knockout_note text;
ALTER TABLE public.hcga_recruitment_interviews DROP CONSTRAINT IF EXISTS hcga_recruitment_interviews_package_mode_check;
ALTER TABLE public.hcga_recruitment_interviews ADD CONSTRAINT hcga_recruitment_interviews_package_mode_check CHECK (package_mode IN ('legacy','package'));
ALTER TABLE public.hcga_recruitment_interviews DROP CONSTRAINT IF EXISTS hcga_recruitment_interviews_decision_check;
ALTER TABLE public.hcga_recruitment_interviews ADD CONSTRAINT hcga_recruitment_interviews_decision_check
  CHECK (decision IS NULL OR decision IN ('direkomendasikan','tidak_direkomendasikan','belum_dapat_diputuskan'));
ALTER TABLE public.hcga_recruitment_interview_scores
  ADD COLUMN IF NOT EXISTS scored_by uuid,
  ADD COLUMN IF NOT EXISTS scored_at timestamptz;

CREATE TABLE IF NOT EXISTS public.hcga_written_interview_sessions(
  id uuid primary key default gen_random_uuid(),
  interview_id uuid not null unique references public.hcga_recruitment_interviews(id) on delete cascade,
  package_version_id uuid not null references public.hcga_interview_package_versions(id),
  token text not null unique,
  duration_minutes integer not null,
  link_expires_at timestamptz not null,
  started_at timestamptz,
  deadline_at timestamptz,
  submitted_at timestamptz,
  auto_submitted boolean not null default false,
  answers jsonb not null default '{}'::jsonb,
  last_saved_at timestamptz,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
ALTER TABLE public.hcga_written_interview_sessions ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.hcga_is_recruitment_admin()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select public.is_super_admin() or public.has_role('function_admin'::public.app_role,'HCGA')
$function$;
REVOKE ALL ON FUNCTION public.hcga_is_recruitment_admin() FROM PUBLIC;


CREATE OR REPLACE FUNCTION public.hcga_my_employee_id()
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select employee_id from public.app_users where user_id=auth.uid() and status='active' limit 1
$function$;
REVOKE ALL ON FUNCTION public.hcga_my_employee_id() FROM PUBLIC;


CREATE OR REPLACE FUNCTION public.hcga_package_version_for_candidate(p_candidate_id uuid)
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select p.current_version_id
  from public.hcga_recruitment_candidates c
  join public.hcga_interview_package_requisitions pr on pr.requisition_id=c.requisition_id
  join public.hcga_interview_packages p on p.id=pr.package_id and p.status='active'
  where c.id=p_candidate_id and p.current_version_id is not null
$function$;
REVOKE ALL ON FUNCTION public.hcga_package_version_for_candidate(uuid) FROM PUBLIC;


CREATE OR REPLACE FUNCTION public.hcga_package_interview_result(p_interview_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  iv public.hcga_recruitment_interviews%rowtype; cfg jsonb;
  v_max numeric; v_wh numeric; v_wu numeric; v_min_score numeric; v_default_min numeric;
  v_sum_h numeric; v_sum_u numeric; v_n_h int; v_n_u int; v_missing int; v_missing_ev int;
  v_final numeric; v_fail jsonb := '[]'::jsonb; r record; v_need numeric; v_decision text;
begin
  select * into iv from public.hcga_recruitment_interviews where id=p_interview_id;
  if iv.package_version_id is null then
    return jsonb_build_object('decision','belum_dapat_diputuskan','reason','Paket asesmen posisi ini belum tersedia');
  end if;
  select config into cfg from public.hcga_interview_package_versions where id=iv.package_version_id;
  v_max := coalesce((cfg->>'scale_max')::numeric,4);
  v_wh := coalesce((cfg->>'weight_hcga')::numeric,0);
  v_wu := coalesce((cfg->>'weight_user')::numeric,0);
  v_min_score := coalesce((cfg->>'recommend_min_score')::numeric,0);
  v_default_min := coalesce((cfg->>'aspect_min_default')::numeric,0);
  select coalesce(sum(score) filter(where rater_type='hcga'),0), coalesce(sum(score) filter(where rater_type='user'),0),
         count(*) filter(where rater_type='hcga'), count(*) filter(where rater_type='user'),
         count(*) filter(where score is null), count(*) filter(where nullif(trim(evidence_text),'') is null)
    into v_sum_h, v_sum_u, v_n_h, v_n_u, v_missing, v_missing_ev
  from public.hcga_recruitment_interview_scores where interview_id=p_interview_id;
  if v_missing>0 or v_missing_ev>0 then
    return jsonb_build_object('complete',false,'decision','belum_dapat_diputuskan',
      'missing_scores',v_missing,'missing_evidence',v_missing_ev,'sum_hcga',v_sum_h,'sum_user',v_sum_u);
  end if;
  v_final := round(v_sum_h/(v_n_h*v_max)*v_wh + v_sum_u/(v_n_u*v_max)*v_wu, 2);
  for r in select aspect_key, aspect_label, score from public.hcga_recruitment_interview_scores where interview_id=p_interview_id loop
    v_need := coalesce((cfg->'aspect_min'->>r.aspect_key)::numeric, v_default_min);
    if r.score < v_need then
      v_fail := v_fail || jsonb_build_object('aspect_key',r.aspect_key,'aspect_label',r.aspect_label,'score',r.score,'min',v_need);
    end if;
  end loop;
  v_decision := case when iv.knockout then 'tidak_direkomendasikan'
                     when v_final < v_min_score or jsonb_array_length(v_fail)>0 then 'tidak_direkomendasikan'
                     else 'direkomendasikan' end;
  return jsonb_build_object('complete',true,'decision',v_decision,'final_score',v_final,
    'sum_hcga',v_sum_h,'sum_user',v_sum_u,'max_hcga',v_n_h*v_max,'max_user',v_n_u*v_max,
    'pct_hcga',round(v_sum_h/(v_n_h*v_max)*100,2),'pct_user',round(v_sum_u/(v_n_u*v_max)*100,2),
    'min_score_met',v_final>=v_min_score,'aspect_failures',v_fail,'knockout',iv.knockout);
end $function$;
REVOKE ALL ON FUNCTION public.hcga_package_interview_result(uuid) FROM PUBLIC;


CREATE OR REPLACE FUNCTION public.get_interview_package_workspace()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not public.hcga_is_recruitment_admin() then raise exception 'Akses ditolak'; end if;
  return jsonb_build_object(
    'packages', coalesce((select jsonb_agg(jsonb_build_object(
        'id',p.id,'code',p.code,'name',p.name,'position_id',p.position_id,'position_name',pos.name,
        'status',p.status,'current_version_id',p.current_version_id,'notes',p.notes,'updated_at',p.updated_at,
        'requisition_ids',coalesce((select jsonb_agg(pr.requisition_id) from public.hcga_interview_package_requisitions pr where pr.package_id=p.id),'[]'::jsonb),
        'versions',coalesce((select jsonb_agg(jsonb_build_object(
            'id',v.id,'version_no',v.version_no,'status',v.status,'content',v.content,'answer_key',v.answer_key,
            'config',v.config,'change_note',v.change_note,'created_at',v.created_at,'published_at',v.published_at,
            'used_count',(select count(*) from public.hcga_recruitment_interviews i where i.package_version_id=v.id))
          order by v.version_no desc) from public.hcga_interview_package_versions v where v.package_id=p.id),'[]'::jsonb))
      order by p.name) from public.hcga_interview_packages p left join public.positions pos on pos.id=p.position_id),'[]'::jsonb),
    'requisitions', coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'position_title',r.position_title,'status',r.status,
        'package_id',(select pr.package_id from public.hcga_interview_package_requisitions pr where pr.requisition_id=r.id))
      order by r.position_title) from public.hcga_recruitment_requisitions r),'[]'::jsonb),
    'positions', coalesce((select jsonb_agg(jsonb_build_object('id',x.id,'name',x.name) order by x.name)
      from public.positions x where x.is_active),'[]'::jsonb),
    'system_rule', jsonb_build_object('scale_min',1,'scale_max',5,'weight_hcga',40,'weight_user',60,
      'grade','A>=85, B>=70, C>=60, D>=40, E<40','aspect_min_default',3,'recommendation','dipilih pewawancara (saran sistem dari grade)')
  );
end $function$;
REVOKE ALL ON FUNCTION public.get_interview_package_workspace() FROM PUBLIC;


CREATE OR REPLACE FUNCTION public.save_interview_package(p_id uuid, p_code text, p_name text, p_position_id uuid, p_notes text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_id uuid;
begin
  if not public.hcga_is_recruitment_admin() then raise exception 'Akses ditolak'; end if;
  if length(trim(coalesce(p_code,'')))<2 or length(trim(coalesce(p_name,'')))<3 then raise exception 'Kode & nama paket wajib diisi'; end if;
  if p_id is null then
    insert into public.hcga_interview_packages(code,name,position_id,notes) values(upper(trim(p_code)),trim(p_name),p_position_id,nullif(trim(p_notes),''))
    returning id into v_id;
  else
    update public.hcga_interview_packages set code=upper(trim(p_code)),name=trim(p_name),position_id=p_position_id,
      notes=nullif(trim(p_notes),''),updated_by=auth.uid(),updated_at=now() where id=p_id returning id into v_id;
    if v_id is null then raise exception 'Paket tidak ditemukan'; end if;
  end if;
  return v_id;
end $function$;
REVOKE ALL ON FUNCTION public.save_interview_package(uuid,text,text,uuid,text) FROM PUBLIC;


CREATE OR REPLACE FUNCTION public.set_interview_package_requisitions(p_package_id uuid, p_requisition_ids uuid[])
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_conflict text;
begin
  if not public.hcga_is_recruitment_admin() then raise exception 'Akses ditolak'; end if;
  select string_agg(r.position_title,', ') into v_conflict
  from public.hcga_interview_package_requisitions pr join public.hcga_recruitment_requisitions r on r.id=pr.requisition_id
  where pr.requisition_id=any(coalesce(p_requisition_ids,'{}')) and pr.package_id<>p_package_id;
  if v_conflict is not null then raise exception 'Lowongan sudah terhubung ke paket lain: %', v_conflict; end if;
  delete from public.hcga_interview_package_requisitions where package_id=p_package_id and not(requisition_id=any(coalesce(p_requisition_ids,'{}')));
  insert into public.hcga_interview_package_requisitions(requisition_id,package_id)
  select unnest(coalesce(p_requisition_ids,'{}')), p_package_id on conflict(requisition_id) do nothing;
end $function$;
REVOKE ALL ON FUNCTION public.set_interview_package_requisitions(uuid,uuid[]) FROM PUBLIC;


CREATE OR REPLACE FUNCTION public.save_interview_package_version(p_package_id uuid, p_version_id uuid, p_content jsonb, p_answer_key jsonb, p_config jsonb, p_change_note text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v public.hcga_interview_package_versions%rowtype; v_id uuid; v_used int;
begin
  if not public.hcga_is_recruitment_admin() then raise exception 'Akses ditolak'; end if;
  if p_version_id is not null then
    select * into v from public.hcga_interview_package_versions where id=p_version_id and package_id=p_package_id for update;
    select count(*) into v_used from public.hcga_recruitment_interviews where package_version_id=p_version_id;
    if v.id is not null and v.status='draft' and v_used=0 then
      update public.hcga_interview_package_versions set content=coalesce(p_content,'{}'),answer_key=coalesce(p_answer_key,'{}'),
        config=coalesce(p_config,'{}'),change_note=nullif(trim(p_change_note),''),updated_at=now() where id=v.id;
      return v.id;
    end if;
  end if;
  insert into public.hcga_interview_package_versions(package_id,version_no,status,content,answer_key,config,change_note)
  values(p_package_id,coalesce((select max(version_no) from public.hcga_interview_package_versions where package_id=p_package_id),0)+1,
    'draft',coalesce(p_content,'{}'),coalesce(p_answer_key,'{}'),coalesce(p_config,'{}'),nullif(trim(p_change_note),''))
  returning id into v_id;
  return v_id;
end $function$;
REVOKE ALL ON FUNCTION public.save_interview_package_version(uuid,uuid,jsonb,jsonb,jsonb,text) FROM PUBLIC;


CREATE OR REPLACE FUNCTION public.publish_interview_package_version(p_version_id uuid, p_confirm_rule_difference boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v public.hcga_interview_package_versions%rowtype; k text; v_bad text := ''; c jsonb;
begin
  if not public.hcga_is_recruitment_admin() then raise exception 'Akses ditolak'; end if;
  select * into v from public.hcga_interview_package_versions where id=p_version_id for update;
  if v.id is null then raise exception 'Versi tidak ditemukan'; end if;
  if v.status<>'draft' then raise exception 'Hanya versi draf yang dapat diaktifkan'; end if;
  foreach k in array array['integritas','motivasi','komunikasi','kerja_sama','adaptasi_disiplin','pengetahuan_jabatan','keterampilan_praktis','pemecahan_masalah','mutu_ketelitian','sop_k3'] loop
    if length(trim(coalesce(v.content->'aspects'->k->>'question','')))<10
       or jsonb_array_length(coalesce(v.content->'aspects'->k->'indicators','[]'::jsonb))=0 then
      v_bad := v_bad||k||' ';
    end if;
  end loop;
  if v_bad<>'' then raise exception 'Pertanyaan/indikator belum lengkap untuk aspek: %', trim(v_bad); end if;
  c := v.config;
  if coalesce((c->>'scale_min')::int,0)<1 or coalesce((c->>'scale_max')::int,0)<2 or (c->>'scale_max')::int>5 then raise exception 'Skala skor tidak valid (1..2-5)'; end if;
  if coalesce((c->>'weight_hcga')::numeric,0)+coalesce((c->>'weight_user')::numeric,0)<>100 then raise exception 'Bobot HCGA + Teknis harus 100'; end if;
  if not p_confirm_rule_difference and ((c->>'scale_max')::int<>5 or (c->>'weight_hcga')::numeric<>40) then
    raise exception 'RULE_DIFFERENCE: skala/bobot paket berbeda dari aturan sistem saat ini (1-5, HCGA 40 : Teknis 60). Konfirmasi perbedaan sebelum mengaktifkan.';
  end if;
  update public.hcga_interview_package_versions set status='retired' where package_id=v.package_id and status='published';
  update public.hcga_interview_package_versions set status='published',published_at=now(),published_by=auth.uid(),updated_at=now() where id=v.id;
  update public.hcga_interview_packages set current_version_id=v.id,status='active',updated_by=auth.uid(),updated_at=now() where id=v.package_id;
  return jsonb_build_object('version_id',v.id,'version_no',v.version_no);
end $function$;
REVOKE ALL ON FUNCTION public.publish_interview_package_version(uuid,boolean) FROM PUBLIC;


CREATE OR REPLACE FUNCTION public.set_interview_package_status(p_package_id uuid, p_status text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not public.hcga_is_recruitment_admin() then raise exception 'Akses ditolak'; end if;
  if p_status not in('active','inactive') then raise exception 'Status tidak valid'; end if;
  if p_status='active' and not exists(select 1 from public.hcga_interview_packages where id=p_package_id and current_version_id is not null) then
    raise exception 'Aktifkan (publikasikan) satu versi terlebih dahulu';
  end if;
  update public.hcga_interview_packages set status=p_status,updated_by=auth.uid(),updated_at=now() where id=p_package_id;
end $function$;
REVOKE ALL ON FUNCTION public.set_interview_package_status(uuid,text) FROM PUBLIC;


CREATE OR REPLACE FUNCTION public.get_interview_assessment(p_interview_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare iv public.hcga_recruitment_interviews%rowtype; v record; v_me uuid; v_admin boolean; v_can_key boolean; v_avail uuid;
begin
  select * into iv from public.hcga_recruitment_interviews where id=p_interview_id;
  if iv.id is null then raise exception 'Sesi interview tidak ditemukan'; end if;
  v_admin := public.hcga_is_recruitment_admin();
  v_me := public.hcga_my_employee_id();
  if not v_admin and v_me is distinct from iv.hcga_interviewer_id and v_me is distinct from iv.user_interviewer_id then
    raise exception 'Akses ditolak';
  end if;
  v_can_key := v_admin or v_me=iv.hcga_interviewer_id or v_me=iv.user_interviewer_id;
  select pv.*, p.name package_name, p.code package_code into v
  from public.hcga_interview_package_versions pv join public.hcga_interview_packages p on p.id=pv.package_id
  where pv.id=iv.package_version_id;
  if iv.package_version_id is null then v_avail := public.hcga_package_version_for_candidate(iv.candidate_id); end if;
  return jsonb_build_object(
    'interview_id',iv.id,'package_mode',iv.package_mode,'status',iv.status,
    'package', case when v.id is null then null else jsonb_build_object('version_id',v.id,'package_name',v.package_name,'package_code',v.package_code,
       'version_no',v.version_no,'content',v.content,'config',v.config,'answer_key',case when v_can_key then v.answer_key else null end) end,
    'available_version_id',v_avail,
    'knockout',iv.knockout,'knockout_note',iv.knockout_note,'final_score',iv.final_score,'decision',iv.decision,'decision_detail',iv.decision_detail,
    'can_edit_hcga', v_admin or v_me=iv.hcga_interviewer_id,
    'can_edit_user', v_admin or v_me=iv.user_interviewer_id,
    'result', public.hcga_package_interview_result(iv.id),
    'scores', coalesce((select jsonb_agg(jsonb_build_object('id',s.id,'rater_type',s.rater_type,'aspect_key',s.aspect_key,'aspect_label',s.aspect_label,
        'score',s.score,'evidence_text',s.evidence_text,'scored_at',s.scored_at,'scored_by_name',
        (select e.full_name from public.app_users u join public.employees e on e.id=u.employee_id where u.user_id=s.scored_by))
      order by s.sort_order) from public.hcga_recruitment_interview_scores s where s.interview_id=iv.id),'[]'::jsonb),
    'revisions', coalesce((select jsonb_agg(jsonb_build_object('change_type',r.change_type,'reason',r.reason,'before',r.before_data,'after',r.after_data,'created_at',r.created_at,
        'actor_name',(select e.full_name from public.app_users u join public.employees e on e.id=u.employee_id where u.user_id=r.actor_user_id))
      order by r.created_at desc) from public.hcga_recruitment_interview_revisions r where r.interview_id=iv.id),'[]'::jsonb)
  );
end $function$;
REVOKE ALL ON FUNCTION public.get_interview_assessment(uuid) FROM PUBLIC;


CREATE OR REPLACE FUNCTION public.attach_interview_package(p_interview_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare iv public.hcga_recruitment_interviews%rowtype; v_ver uuid;
begin
  if not public.hcga_is_recruitment_admin() then raise exception 'Akses ditolak'; end if;
  select * into iv from public.hcga_recruitment_interviews where id=p_interview_id for update;
  if iv.package_mode<>'package' then raise exception 'Interview lama tetap memakai format lama'; end if;
  if iv.package_version_id is not null then raise exception 'Paket sudah terpasang'; end if;
  if iv.status='completed' then raise exception 'Interview sudah final'; end if;
  v_ver := public.hcga_package_version_for_candidate(iv.candidate_id);
  if v_ver is null then raise exception 'Paket asesmen posisi ini belum tersedia'; end if;
  update public.hcga_recruitment_interview_scores set score=null where interview_id=p_interview_id;
  update public.hcga_recruitment_interviews set package_version_id=v_ver,updated_at=now() where id=p_interview_id;
  return jsonb_build_object('version_id',v_ver);
end $function$;
REVOKE ALL ON FUNCTION public.attach_interview_package(uuid) FROM PUBLIC;


CREATE OR REPLACE FUNCTION public.hcga_refresh_package_interview(p_interview_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare r jsonb;
begin
  r := public.hcga_package_interview_result(p_interview_id);
  update public.hcga_recruitment_interviews set final_score=(r->>'final_score')::numeric, decision=r->>'decision', decision_detail=r,
    recommendation=case when r->>'decision' in('direkomendasikan','tidak_direkomendasikan') then r->>'decision' else recommendation end,
    h_score=(r->>'pct_hcga')::numeric, t_score=(r->>'pct_user')::numeric, na_score=(r->>'final_score')::numeric,
    mandatory_met=jsonb_array_length(coalesce(r->'aspect_failures','[]'::jsonb))=0, grade=null, updated_at=now()
  where id=p_interview_id;
  return r;
end $function$;
REVOKE ALL ON FUNCTION public.hcga_refresh_package_interview(uuid) FROM PUBLIC;


CREATE OR REPLACE FUNCTION public.save_package_interview_score(p_score_id uuid, p_score integer, p_evidence_text text, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare s public.hcga_recruitment_interview_scores%rowtype; iv public.hcga_recruitment_interviews%rowtype; v_me uuid; v_admin boolean; v_max int; v_min int; cfg jsonb;
begin
  select * into s from public.hcga_recruitment_interview_scores where id=p_score_id for update;
  if s.id is null then raise exception 'Aspek tidak ditemukan'; end if;
  select * into iv from public.hcga_recruitment_interviews where id=s.interview_id for update;
  if iv.package_mode<>'package' then raise exception 'Interview lama memakai format lama'; end if;
  if iv.package_version_id is null then raise exception 'Paket asesmen posisi ini belum tersedia'; end if;
  v_admin := public.hcga_is_recruitment_admin(); v_me := public.hcga_my_employee_id();
  if not (v_admin or (s.rater_type='hcga' and v_me=iv.hcga_interviewer_id) or (s.rater_type='user' and v_me=iv.user_interviewer_id)) then
    raise exception 'Bagian ini diisi oleh pewawancara yang ditugaskan';
  end if;
  select config into cfg from public.hcga_interview_package_versions where id=iv.package_version_id;
  v_min := coalesce((cfg->>'scale_min')::int,1); v_max := coalesce((cfg->>'scale_max')::int,4);
  if p_score is not null and (p_score<v_min or p_score>v_max) then raise exception 'Skor harus % sampai %', v_min, v_max; end if;
  if iv.status='completed' then
    if length(trim(coalesce(p_reason,'')))<5 then raise exception 'Penilaian sudah final: isi alasan perubahan (min. 5 karakter)'; end if;
    if p_score is null or nullif(trim(coalesce(p_evidence_text,'')),'') is null then raise exception 'Penilaian final tidak boleh dikosongkan'; end if;
    insert into public.hcga_recruitment_interview_revisions(interview_id,score_id,change_type,reason,before_data,after_data)
    values(iv.id,s.id,'score',trim(p_reason),jsonb_build_object('aspect',s.aspect_label,'score',s.score,'evidence',s.evidence_text),
      jsonb_build_object('aspect',s.aspect_label,'score',p_score,'evidence',p_evidence_text));
  end if;
  update public.hcga_recruitment_interview_scores set score=p_score,evidence_text=nullif(trim(coalesce(p_evidence_text,'')),''),scored_by=auth.uid(),scored_at=now() where id=s.id;
  if iv.status='completed' then return public.hcga_refresh_package_interview(iv.id); end if;
  return public.hcga_package_interview_result(iv.id);
end $function$;
REVOKE ALL ON FUNCTION public.save_package_interview_score(uuid,integer,text,text) FROM PUBLIC;


CREATE OR REPLACE FUNCTION public.set_package_interview_knockout(p_interview_id uuid, p_knockout boolean, p_note text, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare iv public.hcga_recruitment_interviews%rowtype; v_me uuid;
begin
  select * into iv from public.hcga_recruitment_interviews where id=p_interview_id for update;
  v_me := public.hcga_my_employee_id();
  if not (public.hcga_is_recruitment_admin() or v_me=iv.hcga_interviewer_id or v_me=iv.user_interviewer_id) then raise exception 'Akses ditolak'; end if;
  if iv.package_mode<>'package' then raise exception 'Interview lama memakai format lama'; end if;
  if p_knockout and length(trim(coalesce(p_note,'')))<5 then raise exception 'Catat ucapan/tindakan dan klarifikasi temuan gugur'; end if;
  if iv.status='completed' then
    if length(trim(coalesce(p_reason,'')))<5 then raise exception 'Penilaian sudah final: isi alasan perubahan (min. 5 karakter)'; end if;
    insert into public.hcga_recruitment_interview_revisions(interview_id,change_type,reason,before_data,after_data)
    values(iv.id,'knockout',trim(p_reason),jsonb_build_object('knockout',iv.knockout,'note',iv.knockout_note),jsonb_build_object('knockout',p_knockout,'note',p_note));
  end if;
  update public.hcga_recruitment_interviews set knockout=coalesce(p_knockout,false),knockout_note=nullif(trim(coalesce(p_note,'')),''),updated_at=now() where id=iv.id;
  if iv.status='completed' then return public.hcga_refresh_package_interview(iv.id); end if;
  return public.hcga_package_interview_result(iv.id);
end $function$;
REVOKE ALL ON FUNCTION public.set_package_interview_knockout(uuid,boolean,text,text) FROM PUBLIC;


CREATE OR REPLACE FUNCTION public.finalize_package_interview(p_interview_id uuid, p_followup_note text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare iv public.hcga_recruitment_interviews%rowtype; r jsonb;
begin
  if not public.hcga_is_recruitment_admin() then raise exception 'Akses ditolak'; end if;
  select * into iv from public.hcga_recruitment_interviews where id=p_interview_id for update;
  if iv.package_mode<>'package' then raise exception 'Interview lama memakai format lama'; end if;
  if iv.package_version_id is null then raise exception 'Paket asesmen posisi ini belum tersedia. Finalisasi diblokir.'; end if;
  if iv.status='completed' then raise exception 'Penilaian sudah final; ubah per aspek dengan alasan perubahan'; end if;
  r := public.hcga_package_interview_result(p_interview_id);
  if (r->>'complete')::boolean is not true then
    raise exception 'Belum dapat diputuskan: % skor dan % bukti jawaban belum diisi', r->>'missing_scores', r->>'missing_evidence';
  end if;
  update public.hcga_recruitment_interviews set status='completed',finalized_at=now(),followup_note=nullif(trim(coalesce(p_followup_note,'')),'') where id=p_interview_id;
  return public.hcga_refresh_package_interview(p_interview_id);
end $function$;
REVOKE ALL ON FUNCTION public.finalize_package_interview(uuid,text) FROM PUBLIC;


CREATE OR REPLACE FUNCTION public.hcga_written_allowed_keys(p_content jsonb)
 RETURNS text[]
 LANGUAGE sql
 IMMUTABLE
AS $function$
  select coalesce(array_agg(k),'{}') from (
    select 'q:'||a.key k from jsonb_each(coalesce(p_content->'aspects','{}'::jsonb)) a
    union all
    select 'case:'||(cs->>'id')||':'||(t.ord-1) from jsonb_array_elements(coalesce(p_content->'case_studies','[]'::jsonb)) cs,
      jsonb_array_elements_text(coalesce(cs->'tasks','[]'::jsonb)) with ordinality t(txt,ord)
  ) x
$function$;
REVOKE ALL ON FUNCTION public.hcga_written_allowed_keys(jsonb) FROM PUBLIC;


CREATE OR REPLACE FUNCTION public.hcga_written_close_if_expired(p_id uuid)
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  update public.hcga_written_interview_sessions set submitted_at=deadline_at, auto_submitted=true
  where id=p_id and submitted_at is null and deadline_at is not null and now() > deadline_at + interval '60 seconds'
$function$;
REVOKE ALL ON FUNCTION public.hcga_written_close_if_expired(uuid) FROM PUBLIC;


CREATE OR REPLACE FUNCTION public.create_written_interview_link(p_interview_id uuid, p_valid_days integer DEFAULT 3)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare iv public.hcga_recruitment_interviews%rowtype; v public.hcga_interview_package_versions%rowtype; s public.hcga_written_interview_sessions%rowtype; v_token text; v_dur int;
begin
  if not public.hcga_is_recruitment_admin() then raise exception 'Akses ditolak'; end if;
  select * into iv from public.hcga_recruitment_interviews where id=p_interview_id;
  if iv.id is null then raise exception 'Sesi interview tidak ditemukan'; end if;
  if iv.package_mode<>'package' or iv.package_version_id is null then raise exception 'Paket asesmen posisi ini belum tersedia'; end if;
  if iv.status='completed' then raise exception 'Penilaian sudah final'; end if;
  select * into v from public.hcga_interview_package_versions where id=iv.package_version_id;
  v_dur := greatest(coalesce((v.content->>'duration_minutes')::int,60),5);
  select * into s from public.hcga_written_interview_sessions where interview_id=p_interview_id for update;
  if s.id is not null and (s.submitted_at is not null or s.started_at is not null) then
    raise exception 'Kandidat sudah mulai/selesai mengerjakan; tautan tidak dapat dibuat ulang';
  end if;
  v_token := replace(gen_random_uuid()::text,'-','')||substr(replace(gen_random_uuid()::text,'-',''),1,8);
  if s.id is null then
    insert into public.hcga_written_interview_sessions(interview_id,package_version_id,token,duration_minutes,link_expires_at)
    values(p_interview_id,iv.package_version_id,v_token,v_dur,now()+make_interval(days=>greatest(coalesce(p_valid_days,3),1)));
  else
    update public.hcga_written_interview_sessions set token=v_token,package_version_id=iv.package_version_id,duration_minutes=v_dur,
      link_expires_at=now()+make_interval(days=>greatest(coalesce(p_valid_days,3),1)),answers='{}'::jsonb,created_by=auth.uid(),created_at=now()
    where id=s.id;
  end if;
  return jsonb_build_object('token',v_token,'duration_minutes',v_dur,'link_expires_at',now()+make_interval(days=>greatest(coalesce(p_valid_days,3),1)));
end $function$;
REVOKE ALL ON FUNCTION public.create_written_interview_link(uuid,integer) FROM PUBLIC;


CREATE OR REPLACE FUNCTION public.get_written_interview(p_token text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare s public.hcga_written_interview_sessions%rowtype; v public.hcga_interview_package_versions%rowtype; c record; v_q jsonb; v_cases jsonb;
  v_order text[] := array['integritas','motivasi','komunikasi','kerja_sama','adaptasi_disiplin','pengetahuan_jabatan','keterampilan_praktis','pemecahan_masalah','mutu_ketelitian','sop_k3'];
begin
  select * into s from public.hcga_written_interview_sessions where token=p_token;
  if s.id is null then return jsonb_build_object('state','invalid'); end if;
  perform public.hcga_written_close_if_expired(s.id);
  select * into s from public.hcga_written_interview_sessions where id=s.id;
  if s.submitted_at is not null then return jsonb_build_object('state','submitted','submitted_at',s.submitted_at,'auto_submitted',s.auto_submitted); end if;
  if s.started_at is null and now()>s.link_expires_at then return jsonb_build_object('state','expired'); end if;
  select * into v from public.hcga_interview_package_versions where id=s.package_version_id;
  select rc.candidate_name, coalesce(r.position_title,'') position_title into c
  from public.hcga_recruitment_interviews i join public.hcga_recruitment_candidates rc on rc.id=i.candidate_id
  left join public.hcga_recruitment_requisitions r on r.id=rc.requisition_id where i.id=s.interview_id;
  select coalesce(jsonb_agg(jsonb_build_object('key','q:'||k,'no',n,'question',v.content->'aspects'->k->>'question') order by n),'[]'::jsonb) into v_q
  from unnest(v_order) with ordinality u(k,n) where nullif(trim(v.content->'aspects'->k->>'question'),'') is not null;
  select coalesce(jsonb_agg(jsonb_build_object('id',cs->>'id','title',cs->>'title','note',cs->>'note','body',cs->>'body',
      'tasks',(select coalesce(jsonb_agg(jsonb_build_object('key','case:'||(cs->>'id')||':'||(t.ord-1),'text',trim(regexp_replace(t.txt,'\s*\[[^\]]*\]\s*$',''))) order by t.ord),'[]'::jsonb)
               from jsonb_array_elements_text(coalesce(cs->'tasks','[]'::jsonb)) with ordinality t(txt,ord)))),'[]'::jsonb) into v_cases
  from jsonb_array_elements(coalesce(v.content->'case_studies','[]'::jsonb)) cs;
  return jsonb_build_object('state',case when s.started_at is null then 'ready' else 'in_progress' end,
    'candidate_name',c.candidate_name,'position_title',c.position_title,'title',coalesce(v.content->>'title','Tes Tertulis'),
    'duration_minutes',s.duration_minutes,'started_at',s.started_at,'deadline_at',s.deadline_at,'server_now',now(),
    'questions',v_q,'case_studies',v_cases,'answers',case when s.started_at is null then '{}'::jsonb else s.answers end);
end $function$;
REVOKE ALL ON FUNCTION public.get_written_interview(text) FROM PUBLIC;


CREATE OR REPLACE FUNCTION public.start_written_interview(p_token text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare s public.hcga_written_interview_sessions%rowtype;
begin
  select * into s from public.hcga_written_interview_sessions where token=p_token for update;
  if s.id is null then raise exception 'Tautan tidak valid'; end if;
  if s.submitted_at is not null then raise exception 'Jawaban sudah dikirim'; end if;
  if s.started_at is null then
    if now()>s.link_expires_at then raise exception 'Tautan sudah kedaluwarsa'; end if;
    update public.hcga_written_interview_sessions set started_at=now(), deadline_at=now()+make_interval(mins=>duration_minutes) where id=s.id returning * into s;
  end if;
  return jsonb_build_object('started_at',s.started_at,'deadline_at',s.deadline_at,'server_now',now());
end $function$;
REVOKE ALL ON FUNCTION public.start_written_interview(text) FROM PUBLIC;


CREATE OR REPLACE FUNCTION public.save_written_interview_answers(p_token text, p_answers jsonb, p_submit boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare s public.hcga_written_interview_sessions%rowtype; v_content jsonb; v_clean jsonb := '{}'::jsonb; k text; val text;
begin
  select * into s from public.hcga_written_interview_sessions where token=p_token for update;
  if s.id is null then raise exception 'Tautan tidak valid'; end if;
  if s.submitted_at is not null then return jsonb_build_object('state','submitted'); end if;
  if s.started_at is null then raise exception 'Tes belum dimulai'; end if;
  if now() > s.deadline_at + interval '60 seconds' then
    update public.hcga_written_interview_sessions set submitted_at=deadline_at, auto_submitted=true where id=s.id;
    return jsonb_build_object('state','submitted','late',true);
  end if;
  select content into v_content from public.hcga_interview_package_versions where id=s.package_version_id;
  for k, val in select key, value from jsonb_each_text(coalesce(p_answers,'{}'::jsonb)) loop
    if k = any(public.hcga_written_allowed_keys(v_content)) then v_clean := v_clean || jsonb_build_object(k, left(coalesce(val,''),8000)); end if;
  end loop;
  update public.hcga_written_interview_sessions set answers=v_clean, last_saved_at=now(),
    submitted_at=case when p_submit or now()>deadline_at then now() else null end,
    auto_submitted=case when not p_submit and now()>deadline_at then true else false end
  where id=s.id returning * into s;
  return jsonb_build_object('state',case when s.submitted_at is null then 'in_progress' else 'submitted' end,'saved_at',s.last_saved_at,'deadline_at',s.deadline_at,'server_now',now());
end $function$;
REVOKE ALL ON FUNCTION public.save_written_interview_answers(text,jsonb,boolean) FROM PUBLIC;


CREATE OR REPLACE FUNCTION public.get_written_interview_for_interviewer(p_interview_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare iv public.hcga_recruitment_interviews%rowtype; s public.hcga_written_interview_sessions%rowtype; v_me uuid;
begin
  select * into iv from public.hcga_recruitment_interviews where id=p_interview_id;
  v_me := public.hcga_my_employee_id();
  if not (public.hcga_is_recruitment_admin() or v_me=iv.hcga_interviewer_id or v_me=iv.user_interviewer_id) then raise exception 'Akses ditolak'; end if;
  select * into s from public.hcga_written_interview_sessions where interview_id=p_interview_id;
  if s.id is null then return null; end if;
  perform public.hcga_written_close_if_expired(s.id);
  select * into s from public.hcga_written_interview_sessions where id=s.id;
  return jsonb_build_object('token',case when public.hcga_is_recruitment_admin() then s.token end,'duration_minutes',s.duration_minutes,'link_expires_at',s.link_expires_at,
    'started_at',s.started_at,'deadline_at',s.deadline_at,'submitted_at',s.submitted_at,'auto_submitted',s.auto_submitted,
    'last_saved_at',s.last_saved_at,'answers',s.answers,
    'state',case when s.submitted_at is not null then 'submitted' when s.started_at is not null then 'in_progress'
                 when now()>s.link_expires_at then 'expired' else 'sent' end);
end $function$;
REVOKE ALL ON FUNCTION public.get_written_interview_for_interviewer(uuid) FROM PUBLIC;


CREATE OR REPLACE FUNCTION public.save_hcga_recruitment_interview_score(p_score_id uuid, p_score integer, p_evidence_text text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not (public.is_super_admin() or public.has_role('function_admin'::public.app_role,'HCGA')) then raise exception 'Akses ditolak'; end if;
  if exists(select 1 from public.hcga_recruitment_interview_scores s join public.hcga_recruitment_interviews i on i.id=s.interview_id where s.id=p_score_id and i.package_mode='package') then raise exception 'Gunakan penilaian berbasis paket posisi'; end if;
  if p_score is not null and (p_score < 1 or p_score > 5) then raise exception 'Skor harus 1-5'; end if;
  update public.hcga_recruitment_interview_scores set score=p_score, evidence_text=p_evidence_text where id=p_score_id;
end;
$function$;


CREATE OR REPLACE FUNCTION public.finalize_hcga_recruitment_interview(p_interview_id uuid, p_recommendation text, p_followup_note text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_h numeric; v_t numeric; v_na numeric; v_grade text; v_mandatory_met boolean;
  v_incomplete int; v_missing_evidence int;
begin
  if not (public.is_super_admin() or public.has_role('function_admin'::public.app_role,'HCGA')) then raise exception 'Akses ditolak'; end if;
  if exists(select 1 from public.hcga_recruitment_interviews where id=p_interview_id and package_mode='package') then raise exception 'Gunakan finalisasi berbasis paket posisi'; end if;
  if p_recommendation not in ('direkomendasikan','dipertimbangkan_ulang','tidak_direkomendasikan') then
    raise exception 'Rekomendasi tidak valid';
  end if;

  select count(*) filter (where score is null) into v_incomplete from public.hcga_recruitment_interview_scores where interview_id=p_interview_id;
  if v_incomplete > 0 then raise exception 'Semua 10 aspek wajib dinilai sebelum finalisasi (% belum diisi: %)', v_incomplete, v_incomplete; end if;

  select count(*) filter (where nullif(trim(evidence_text),'') is null) into v_missing_evidence from public.hcga_recruitment_interview_scores where interview_id=p_interview_id;
  if v_missing_evidence > 0 then raise exception 'Bukti wawancara wajib diisi untuk semua aspek (% belum ada bukti: %)', v_missing_evidence, v_missing_evidence; end if;

  select round(sum(score) filter (where rater_type='hcga')::numeric/25*100, 2) into v_h from public.hcga_recruitment_interview_scores where interview_id=p_interview_id;
  select round(sum(score) filter (where rater_type='user')::numeric/25*100, 2) into v_t from public.hcga_recruitment_interview_scores where interview_id=p_interview_id;
  v_na := round(v_h*0.4 + v_t*0.6, 2);
  v_grade := case
    when v_na >= 85 then 'A' when v_na >= 70 then 'B' when v_na >= 60 then 'C' when v_na >= 40 then 'D' else 'E' end;
  select bool_and(score >= 3) into v_mandatory_met from public.hcga_recruitment_interview_scores where interview_id=p_interview_id;

  update public.hcga_recruitment_interviews set
    status='completed', recommendation=p_recommendation, followup_note=p_followup_note,
    h_score=v_h, t_score=v_t, na_score=v_na, grade=v_grade, mandatory_met=coalesce(v_mandatory_met,false), finalized_at=now(), updated_at=now()
  where id=p_interview_id;

  return jsonb_build_object('h_score',v_h,'t_score',v_t,'na_score',v_na,'grade',v_grade,'mandatory_met',coalesce(v_mandatory_met,false));
end;
$function$;


CREATE OR REPLACE FUNCTION public.get_hcga_recruitment_workspace()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_requisitions jsonb; v_candidates jsonb;
begin
  if not (public.is_super_admin() or public.has_role('function_admin'::public.app_role,'HCGA') or public.is_director()) then
    raise exception 'Akses Dashboard Rekrutmen HCGA ditolak';
  end if;

  select coalesce(jsonb_agg(to_jsonb(r) order by r.created_at desc), '[]'::jsonb) into v_requisitions
  from (
    select
      rq.*, d.name as department_name,
      req.full_name as requester_name, rep.full_name as replacing_employee_name, ver.full_name as verified_by_name,
      (select count(*) from public.hcga_recruitment_candidates rc where rc.requisition_id = rq.id) as applicant_count
    from public.hcga_recruitment_requisitions rq
    left join public.departments d on d.id = rq.department_id
    left join public.employees req on req.id = rq.requester_employee_id
    left join public.employees rep on rep.id = rq.replacing_employee_id
    left join public.employees ver on ver.id = rq.verified_by_employee_id
  ) r;

  select coalesce(jsonb_agg(to_jsonb(c) order by c.created_at desc), '[]'::jsonb) into v_candidates
  from (
    select
      rc.id, rc.candidate_name, rc.position_level, rc.position_type, rc.screening_date, rc.short_address, rc.phone_no, rc.created_at,
      rc.department_id, d.name as department_name, rc.requisition_id, rq.position_title as requisition_title,
      recruited.employee_no as recruited_employee_no,
      rc.test_conclusion_status, rc.test_conclusion_note, rc.test_concluded_at, tce.full_name as test_concluded_by_name,
      rc.test_session_token, rc.test_session_expires_at,
      rc.interview_schedule_jenis, rc.interview_schedule_date, rc.interview_schedule_time, rc.interview_schedule_mode, rc.interview_schedule_outcome,
      (
        select coalesce(jsonb_agg(jsonb_build_object('id',h.id,'status',h.status,'status_date',h.status_date,'note',h.note,'created_at',h.created_at) order by h.created_at asc),'[]'::jsonb)
        from public.hcga_recruitment_status_history h where h.candidate_id = rc.id
      ) as history,
      (select to_jsonb(p) from public.hcga_recruitment_candidate_profiles p where p.candidate_id = rc.id) as profile,
      (
        select coalesce(jsonb_agg(jsonb_build_object('id',ck.id,'document_name',ck.document_name,'status',ck.status,'note',ck.note,'checked_at',ck.checked_at,'checked_by',ck.checked_by) order by ck.sort_order),'[]'::jsonb)
        from public.hcga_recruitment_document_checklist ck where ck.candidate_id = rc.id
      ) as checklist,
      (
        select jsonb_build_object(
          'id', iv.id, 'interview_date', iv.interview_date, 'status', iv.status,
          'hcga_interviewer_id', iv.hcga_interviewer_id, 'hcga_interviewer_name', hi.full_name,
          'user_interviewer_id', iv.user_interviewer_id, 'user_interviewer_name', ui.full_name,
          'recommendation', iv.recommendation, 'followup_note', iv.followup_note, 'hr_notes', iv.hr_notes,
          'package_mode', iv.package_mode, 'package_version_id', iv.package_version_id, 'final_score', iv.final_score, 'decision', iv.decision, 'h_score', iv.h_score, 't_score', iv.t_score, 'na_score', iv.na_score, 'grade', iv.grade, 'mandatory_met', iv.mandatory_met,
          'finalized_at', iv.finalized_at,
          'scores', (select coalesce(jsonb_agg(jsonb_build_object('id',s.id,'rater_type',s.rater_type,'aspect_key',s.aspect_key,'aspect_label',s.aspect_label,'score',s.score,'evidence_text',s.evidence_text) order by s.sort_order),'[]'::jsonb) from public.hcga_recruitment_interview_scores s where s.interview_id = iv.id)
        )
        from public.hcga_recruitment_interviews iv
        left join public.employees hi on hi.id = iv.hcga_interviewer_id
        left join public.employees ui on ui.id = iv.user_interviewer_id
        where iv.candidate_id = rc.id
        order by iv.created_at desc limit 1
      ) as interview,
      (select to_jsonb(l) from public.hcga_recruitment_interview_letters l where l.candidate_id = rc.id order by l.created_at desc limit 1) as interview_letter,
      (select to_jsonb(o) from public.hcga_recruitment_offering_letters o where o.candidate_id = rc.id order by o.created_at desc limit 1) as offering_letter,
      (
        select coalesce(jsonb_agg(jsonb_build_object(
          'id', ta.id, 'mode', ta.mode, 'module_key', ta.module_key, 'test_type', ta.test_type, 'status', ta.status,
          'self_fill_token', ta.self_fill_token, 'self_fill_expires_at', ta.self_fill_expires_at,
          'result', ta.result, 'manual_score', ta.manual_score, 'manual_date', ta.manual_date, 'manual_note', ta.manual_note,
          'completed_at', ta.completed_at, 'created_at', ta.created_at
        ) order by public.hcga_test_module_sort_key(ta.module_key), ta.created_at asc), '[]'::jsonb)
        from public.hcga_recruitment_test_assignments ta where ta.candidate_id = rc.id
      ) as test_assignments
    from public.hcga_recruitment_candidates rc
    left join public.departments d on d.id = rc.department_id
    left join public.hcga_recruitment_requisitions rq on rq.id = rc.requisition_id
    left join public.employees recruited on recruited.recruitment_candidate_id = rc.id
    left join public.employees tce on tce.id = rc.test_concluded_by
  ) c;

  return jsonb_build_object('requisitions', v_requisitions, 'candidates', v_candidates);
end;
$function$;


COMMIT;
