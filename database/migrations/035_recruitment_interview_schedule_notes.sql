-- Supabase V23-V25 (2026-10-08/09): HR interview notes, candidate interview
-- schedule tracker and schedule outcome. Adds the columns, checks and RPCs and
-- replaces the recruitment workspace (unchanged in the standalone baseline) so it
-- returns the new fields. New RPCs get no runtime grant until a backend slice uses them.
-- Applied automatically only to local armada_ass_dev; staging/production need approval.
BEGIN;
DO $$ BEGIN
 IF current_database() NOT IN ('armada_ass_dev','armada_ass_staging') OR current_user<>'postgres'
 OR inet_server_addr() IS NULL OR host(inet_server_addr()) NOT IN ('127.0.0.1','::1')
 THEN RAISE EXCEPTION 'Local armada_ass_dev/postgres required'; END IF;
END $$;

ALTER TABLE public.hcga_recruitment_interviews
 ADD COLUMN hr_notes text;

ALTER TABLE public.hcga_recruitment_candidates
 ADD COLUMN interview_schedule_jenis text,
 ADD COLUMN interview_schedule_date date,
 ADD COLUMN interview_schedule_time time without time zone,
 ADD COLUMN interview_schedule_mode text,
 ADD COLUMN interview_schedule_set_at timestamp with time zone,
 ADD COLUMN interview_schedule_outcome text;

ALTER TABLE public.hcga_recruitment_candidates ADD CONSTRAINT hcga_recruitment_candidates_interview_schedule_jenis_check CHECK (((interview_schedule_jenis IS NULL) OR (interview_schedule_jenis = ANY (ARRAY['test'::text, 'wawancara'::text]))));

ALTER TABLE public.hcga_recruitment_candidates ADD CONSTRAINT hcga_recruitment_candidates_interview_schedule_mode_check CHECK (((interview_schedule_mode IS NULL) OR (interview_schedule_mode = ANY (ARRAY['online'::text, 'offline'::text]))));

ALTER TABLE public.hcga_recruitment_candidates ADD CONSTRAINT hcga_recruitment_candidates_interview_schedule_outcome_check CHECK (((interview_schedule_outcome IS NULL) OR (interview_schedule_outcome = ANY (ARRAY['selesai'::text, 'tidak_hadir'::text]))));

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
          'h_score', iv.h_score, 't_score', iv.t_score, 'na_score', iv.na_score, 'grade', iv.grade, 'mandatory_met', iv.mandatory_met,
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

CREATE FUNCTION public.save_hcga_recruitment_interview_hr_notes(p_interview_id uuid, p_hr_notes text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not (public.is_super_admin() or public.has_role('function_admin'::public.app_role,'HCGA')) then raise exception 'Akses ditolak'; end if;
  update public.hcga_recruitment_interviews set hr_notes = p_hr_notes, updated_at = now() where id = p_interview_id;
  if not found then raise exception 'Sesi interview tidak ditemukan'; end if;
end;
$function$;
REVOKE ALL ON FUNCTION public.save_hcga_recruitment_interview_hr_notes(p_interview_id uuid, p_hr_notes text) FROM PUBLIC;

CREATE FUNCTION public.set_hcga_recruitment_interview_schedule(p_candidate_id uuid, p_jenis text, p_date date, p_time time without time zone, p_mode text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not (public.is_super_admin() or public.has_role('function_admin'::public.app_role,'HCGA')) then
    raise exception 'Akses ditolak';
  end if;
  if p_jenis not in ('test','wawancara') then raise exception 'Jenis undangan tidak valid'; end if;
  if p_mode is not null and p_mode not in ('online','offline') then raise exception 'Mode wawancara tidak valid'; end if;
  if not exists (select 1 from public.hcga_recruitment_candidates where id = p_candidate_id) then
    raise exception 'Kandidat tidak ditemukan';
  end if;

  update public.hcga_recruitment_candidates set
    interview_schedule_jenis = p_jenis,
    interview_schedule_date = p_date,
    interview_schedule_time = p_time,
    interview_schedule_mode = p_mode,
    interview_schedule_outcome = null,
    interview_schedule_set_at = now()
  where id = p_candidate_id;
end;
$function$;
REVOKE ALL ON FUNCTION public.set_hcga_recruitment_interview_schedule(p_candidate_id uuid, p_jenis text, p_date date, p_time time without time zone, p_mode text) FROM PUBLIC;

CREATE FUNCTION public.set_hcga_recruitment_interview_outcome(p_candidate_id uuid, p_outcome text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not (public.is_super_admin() or public.has_role('function_admin'::public.app_role,'HCGA')) then
    raise exception 'Akses ditolak';
  end if;
  if p_outcome not in ('selesai','tidak_hadir') then raise exception 'Outcome tidak valid'; end if;
  if not exists (select 1 from public.hcga_recruitment_candidates where id = p_candidate_id) then
    raise exception 'Kandidat tidak ditemukan';
  end if;

  update public.hcga_recruitment_candidates set interview_schedule_outcome = p_outcome where id = p_candidate_id;
end;
$function$;
REVOKE ALL ON FUNCTION public.set_hcga_recruitment_interview_outcome(p_candidate_id uuid, p_outcome text) FROM PUBLIC;

CREATE FUNCTION public.get_hcga_recruitment_interview_schedule()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_result jsonb;
begin
  if not (public.is_super_admin() or public.has_role('function_admin'::public.app_role,'HCGA') or public.is_director()) then
    raise exception 'Akses ditolak';
  end if;

  with active_status as (
    select distinct on (h.candidate_id) h.candidate_id, h.status
    from public.hcga_recruitment_status_history h
    order by h.candidate_id, h.created_at desc
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'candidate_id', rc.id,
    'candidate_name', rc.candidate_name,
    'position_label', coalesce(rq.position_title, initcap(rc.position_level)),
    'interview_date', rc.interview_schedule_date,
    'interview_time', rc.interview_schedule_time,
    'mode', rc.interview_schedule_mode
  ) order by rc.interview_schedule_date, rc.interview_schedule_time), '[]'::jsonb)
  into v_result
  from public.hcga_recruitment_candidates rc
  join active_status s on s.candidate_id = rc.id and s.status = 'wawancara'
  left join public.hcga_recruitment_requisitions rq on rq.id = rc.requisition_id
  where rc.interview_schedule_jenis = 'wawancara'
    and rc.interview_schedule_date is not null
    and rc.interview_schedule_outcome is null;

  return v_result;
end;
$function$;
REVOKE ALL ON FUNCTION public.get_hcga_recruitment_interview_schedule() FROM PUBLIC;
COMMIT;
