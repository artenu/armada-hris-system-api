-- Supabase 2026-11-06 (port G): organisation assessment recap completeness, and the HCGA
-- employee assessment finalize guard (all parts complete, conclusion required).
-- 20261106045808 (test-link search_path) is a no-op here: already in 038.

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

CREATE OR REPLACE FUNCTION public.hcga_employee_assessment_missing(p_assessment_id uuid)
 RETURNS text[]
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare a public.hcga_employee_assessments%rowtype; v_missing text[] := '{}'; v_pending int;
begin
  select * into a from public.hcga_employee_assessments where id = p_assessment_id;
  select count(*) into v_pending from public.hcga_employee_assessment_assignments where assessment_id = p_assessment_id and status <> 'selesai';
  if not exists(select 1 from public.hcga_employee_assessment_assignments where assessment_id = p_assessment_id) then v_missing := v_missing || 'Belum ada modul test'::text; end if;
  if v_pending > 0 then v_missing := v_missing || format('%s modul test belum selesai', v_pending); end if;
  if a.purpose = 'promosi_suksesi' then
    if a.interview_score is null and not exists(select 1 from public.hcga_employee_assessment_interviews i where i.assessment_id = p_assessment_id and i.status = 'tidak_hadir') then
      v_missing := v_missing || 'Interview HCGA belum dinilai'::text; end if;
    if a.leadership_score is null then v_missing := v_missing || 'Penilaian Pimpinan belum diisi'::text; end if;
  end if;
  return v_missing;
end $function$;
REVOKE ALL ON FUNCTION public.hcga_employee_assessment_missing(uuid) FROM PUBLIC;


CREATE OR REPLACE FUNCTION public.get_assessment_recap(p_cycle_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not (public.is_super_admin() or public.has_role('function_admin'::public.app_role,'HCGA') or public.is_director()) then
    raise exception 'Akses ditolak';
  end if;
  return jsonb_build_object(
    'cycle', (select to_jsonb(c) from public.assessment_cycles c where c.id = p_cycle_id),
    'findings', coalesce((
      select jsonb_agg(to_jsonb(x) order by
        case x.priority when 'Tinggi' then 1 when 'Sedang' then 2 else 3 end, x.created_at)
      from (
        select f.id, f.division_name, f.category, f.finding_text, f.root_cause, f.priority, f.created_at,
          e.full_name as response_employee_name,
          coalesce((
            select jsonb_agg(jsonb_build_object(
              'id', rec.id, 'kebutuhan', rec.kebutuhan, 'rekomendasi', rec.rekomendasi,
              'pic_name', pic.full_name, 'pic_employee_id', rec.pic_employee_id,
              'target_date', rec.target_date, 'status', rec.status
            ) order by rec.created_at)
            from public.assessment_recommendations rec
            left join public.employees pic on pic.id = rec.pic_employee_id
            where rec.finding_id = f.id
          ), '[]'::jsonb) as recommendations
        from public.assessment_findings f
        left join public.assessment_responses r on r.id = f.response_id
        left join public.employees e on e.id = r.employee_id
        where f.cycle_id = p_cycle_id
      ) x
    ), '[]'::jsonb),
    'respondents', coalesce((
      select jsonb_agg(to_jsonb(x) order by
        case x.status when 'draft' then 1 when 'submitted' then 2 when 'interview_done' then 3 when 'reviewed' then 4 else 5 end, x.employee_name)
      from (
        select r.id, r.status, r.role_snapshot, r.submitted_at, r.interview_at, r.reviewed_at,
          e.employee_no, e.full_name employee_name, r.position_name_snapshot, r.division_name_snapshot,
          m.full_name manager_name,
          (select count(*) from public.assessment_findings f where f.response_id = r.id) findings_count
        from public.assessment_responses r
        join public.employees e on e.id = r.employee_id
        left join public.employees m on m.id = r.manager_id_snapshot
        where r.cycle_id = p_cycle_id
      ) x
    ), '[]'::jsonb),
    'completeness', (
      select jsonb_build_object(
        'total', count(*),
        'filled', count(*) filter (where r.status <> 'draft'),
        'draft', count(*) filter (where r.status = 'draft'),
        'submitted', count(*) filter (where r.status = 'submitted'),
        'interview_done', count(*) filter (where r.status = 'interview_done'),
        'reviewed', count(*) filter (where r.status = 'reviewed'),
        'findings', (select count(*) from public.assessment_findings f where f.cycle_id = p_cycle_id),
        'recommendations', (select count(*) from public.assessment_recommendations rec join public.assessment_findings f on f.id = rec.finding_id where f.cycle_id = p_cycle_id))
      from public.assessment_responses r where r.cycle_id = p_cycle_id),
    'not_filled', coalesce((
      select jsonb_agg(jsonb_build_object('employee_no', e.employee_no, 'employee_name', e.full_name,
        'position', r.position_name_snapshot, 'division', r.division_name_snapshot, 'role', r.role_snapshot) order by r.division_name_snapshot, e.full_name)
      from public.assessment_responses r join public.employees e on e.id = r.employee_id
      where r.cycle_id = p_cycle_id and r.status = 'draft'
    ), '[]'::jsonb),
    'answer_summary', coalesce((
      select jsonb_agg(jsonb_build_object('question_id', q.id, 'target_role', q.target_role, 'section', q.section,
          'sort_order', q.sort_order, 'question_text', q.question_text, 'tier', q.tier, 'answers', q.answers)
        order by q.target_role desc, q.sort_order)
      from (
        select q.id, q.target_role, q.section, q.sort_order, q.question_text, q.tier,
          jsonb_agg(jsonb_build_object('employee_name', e.full_name, 'division', r.division_name_snapshot,
            'position', r.position_name_snapshot, 'answer', a.answer_text, 'by', a.answered_by)
            order by r.division_name_snapshot, e.full_name) answers
        from public.assessment_questions q
        join public.assessment_answers a on a.question_id = q.id and nullif(trim(a.answer_text), '') is not null
        join public.assessment_responses r on r.id = a.response_id and r.cycle_id = p_cycle_id and r.status <> 'draft'
        join public.employees e on e.id = r.employee_id
        group by q.id, q.target_role, q.section, q.sort_order, q.question_text, q.tier
      ) q
    ), '[]'::jsonb)
  );
end $function$;


CREATE OR REPLACE FUNCTION public.finalize_hcga_employee_assessment(p_assessment_id uuid, p_conclusion text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not public.assessment_is_hcga() then raise exception 'Akses ditolak'; end if;
  if not exists(select 1 from public.hcga_employee_assessments where id = p_assessment_id and deleted_at is null) then raise exception 'Asesmen tidak ditemukan'; end if;
  if exists(select 1 from public.hcga_employee_assessments where id = p_assessment_id and status in ('COMPLETED','CANCELLED')) then
    raise exception 'Asesmen sudah selesai/dibatalkan';
  end if;
  if nullif(trim(coalesce(p_conclusion,'')),'') is null then raise exception 'Kesimpulan HCGA wajib diisi sebelum finalisasi'; end if;
  if cardinality(public.hcga_employee_assessment_missing(p_assessment_id)) > 0 then
    raise exception 'Belum bisa difinalisasi: %', array_to_string(public.hcga_employee_assessment_missing(p_assessment_id), '; ');
  end if;
  perform public.recompute_hcga_employee_assessment_combined(p_assessment_id);
  update public.hcga_employee_assessments set conclusion = nullif(trim(coalesce(p_conclusion,'')),''), status = 'COMPLETED', completed_at = now(), updated_at = now()
  where id = p_assessment_id;
end $function$;


COMMIT;
