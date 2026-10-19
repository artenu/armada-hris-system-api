-- Supabase fixes (2026-10-10, 2026-10-16): create_assessment_v2 reads published KPI
-- cycle reviews instead of legacy kpi_reviews, and KPI period eligibility honours
-- employees.hr_program_excluded. Both functions were unchanged in the standalone
-- baseline; grants are kept.
-- Applied automatically only to local armada_ass_dev; staging/production need approval.
BEGIN;
DO $$ BEGIN
 IF current_database() NOT IN ('armada_ass_dev','armada_ass_staging') OR current_user<>'postgres'
 OR inet_server_addr() IS NULL OR host(inet_server_addr()) NOT IN ('127.0.0.1','::1')
 THEN RAISE EXCEPTION 'Local armada_ass_dev/postgres required'; END IF;
END $$;

CREATE OR REPLACE FUNCTION public.create_assessment_v2(p_employee_id uuid, p_kind text, p_start date, p_end date, p_effective_date date DEFAULT NULL::date)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
 v_id uuid;v_policy public.assessment_policies;v_emp public.employees;v_emp_snapshot jsonb;
 v_kpi jsonb;v_att jsonb;v_no text;v_manager uuid;v_kpi_score numeric;v_discipline numeric;
 v_route text;v_kind text:=upper(coalesce(p_kind,''));v_position text;
begin
 if not public.assessment_is_hcga() then raise exception 'Hanya HCGA yang dapat membuat assessment';end if;
 if v_kind not in('THREE_MONTH','SIX_MONTH','SALARY_REVIEW','STATUS_CHANGE') then raise exception 'Jenis assessment tidak dikenal';end if;
 if p_start is null or p_end is null or p_end<p_start then raise exception 'Periode assessment tidak valid';end if;
 if p_effective_date is not null and p_effective_date<=p_end then raise exception 'Tanggal efektif harus setelah akhir evaluasi';end if;
 select e.* into v_emp from public.employees e where e.id=p_employee_id;
 if v_emp.id is null then raise exception 'Karyawan tidak ditemukan';end if;
 select coalesce(p.name,'-') into v_position from public.positions p where p.id=v_emp.position_id;
 if upper(coalesce(v_position,'')) like '%DIREKTUR%' or upper(coalesce(v_position,'')) like '%KOMISARIS%' then raise exception 'Direktur dan Komisaris tidak menjadi peserta assessment';end if;
 if v_emp.status<>'active' then raise exception 'Karyawan nonaktif tidak dapat dibuatkan assessment baru';end if;
 if exists(select 1 from public.employee_confirmation_assessments a where a.employee_id=p_employee_id and a.deleted_at is null and a.status not in('COMPLETED','CANCELLED','REJECTED') and daterange(a.evaluation_start,a.evaluation_end,'[]')&&daterange(p_start,p_end,'[]')) then raise exception 'Periode bertabrakan dengan assessment aktif';end if;
 select * into v_policy from public.assessment_policies where code='PEOPLE-REVIEW' and status='published' order by version_no desc limit 1;
 if v_policy.id is null then raise exception 'Kebijakan assessment V2 belum tersedia';end if;
 v_route:=case when v_kind in('SALARY_REVIEW','STATUS_CHANGE') then 'DIRECTOR' else 'HCGA' end;
 v_manager:=v_emp.manager_id;
 if v_manager is null then raise exception 'Atasan langsung belum ditetapkan pada menu Organisasi';end if;
 select jsonb_build_object('id',v_emp.id,'employee_no',v_emp.employee_no,'full_name',v_emp.full_name,'join_date',v_emp.join_date,'status',v_emp.status,'position',v_position,'manager_id',v_manager,'work_email',v_emp.work_email) into v_emp_snapshot;
 select coalesce(jsonb_agg(to_jsonb(x) order by x.period_end),'[]'::jsonb) into v_kpi from(
  select kr.id,kr.period_id,kp.start_date period_start,kp.end_date period_end,kr.final_score score,kr.status,kr.updated_at approved_at
  from public.kpi_cycle_reviews kr
  join public.kpi_periods kp on kp.id=kr.period_id
  where kr.employee_id=p_employee_id and kr.status in('published','acknowledged') and kp.end_date>=p_start and kp.start_date<=p_end
 )x;
 select jsonb_build_object(
  'work_days',count(*) filter(where ad.status::text not in('off','holiday')),
  'present_days',count(*) filter(where ad.status::text in('present','late')),
  'late_events',count(*) filter(where coalesce(ad.late_minutes,0)>0),
  'late_minutes',coalesce(sum(ad.late_minutes),0),'early_leave_events',count(*) filter(where coalesce(ad.early_leave_minutes,0)>0),
  'absence_days',count(*) filter(where ad.status::text='absent'),
  'approved_leave_days',count(*) filter(where ad.status::text in('leave','permit','sick'))
 ) into v_att from public.attendance_daily ad where ad.employee_id=p_employee_id and ad.attendance_date between p_start and p_end;
 select round(coalesce(avg((z->>'score')::numeric),0),2) into v_kpi_score from jsonb_array_elements(v_kpi) z;
 v_discipline:=greatest(0,least(100,100-coalesce((v_att->>'absence_days')::numeric,0)*10-coalesce((v_att->>'late_events')::numeric,0)*2-coalesce((v_att->>'early_leave_events')::numeric,0)*2));
 v_no:='ASM-'||to_char(current_date,'YYYYMM')||'-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,6));
 insert into public.employee_confirmation_assessments(
  assessment_no,employee_id,policy_id,evaluation_start,evaluation_end,proposed_effective_date,status,current_step,
  policy_snapshot,employee_snapshot,kpi_snapshot,attendance_snapshot,component_scores,created_by,assessment_kind,decision_route
 ) values(
  v_no,p_employee_id,v_policy.id,p_start,p_end,p_effective_date,'DRAFT','hcga_setup',to_jsonb(v_policy),v_emp_snapshot,v_kpi,coalesce(v_att,'{}'::jsonb),
  jsonb_build_object('kpi',v_kpi_score,'discipline',v_discipline),auth.uid(),v_kind,v_route
 ) returning id into v_id;
 insert into public.assessment_evaluator_tasks(assessment_id,evaluator_id,evaluator_step,sequence_no,due_date)
 values(v_id,v_manager,'supervisor',1,p_end+7);
 insert into public.assessment_score_entries(assessment_id,component,indicator_code,indicator_name,definition,weight_percent,rating,source) values
 (v_id,'kpi','KPI_FINAL','Kinerja periode','Nilai KPI final pada periode evaluasi.',100,v_kpi_score,'kpi_snapshot'),
 (v_id,'discipline','ATTENDANCE','Disiplin dan kehadiran','Nilai otomatis dari absensi, keterlambatan, pulang awal, dan ketidakhadiran.',100,v_discipline,'attendance_snapshot'),
 (v_id,'competency','JOB_MASTERY','Penguasaan pekerjaan','Menguasai proses, standar, risiko, dan alat kerja sesuai jabatan.',50,null,'manual'),
 (v_id,'competency','PROBLEM_SOLVING','Pemecahan masalah','Mengenali akar masalah dan menjalankan solusi yang tepat.',50,null,'manual'),
 (v_id,'quality','WORK_QUALITY','Kualitas hasil kerja','Hasil akurat, tuntas, tepat waktu, dan minim koreksi.',50,null,'manual'),
 (v_id,'quality','WORK_CONSISTENCY','Konsistensi hasil','Menjaga mutu dan ketepatan hasil sepanjang periode.',50,null,'manual'),
 (v_id,'behaviour','COLLABORATION','Kerja sama dan komunikasi','Bekerja efektif, berkomunikasi jelas, dan mendukung tim.',50,null,'manual'),
 (v_id,'behaviour','RESPONSIBILITY','Tanggung jawab dan integritas','Menuntaskan komitmen, jujur, dan mematuhi aturan.',50,null,'manual'),
 (v_id,'administration','DOCUMENT_COMPLETENESS','Kelengkapan administrasi','Dokumen kerja dan data personal lengkap serta valid.',50,null,'manual'),
 (v_id,'administration','HCGA_INTERVIEW','Catatan evaluasi HCGA','Hasil evaluasi administrasi, interview, dan kesiapan keputusan.',50,null,'manual');
 insert into public.assessment_audit_log(assessment_id,actor_user_id,action,new_status,payload)
 values(v_id,auth.uid(),'created_v2','DRAFT',jsonb_build_object('kind',v_kind,'route',v_route,'manager_id',v_manager,'kpi_score',v_kpi_score,'discipline_score',v_discipline));
 return v_id;
end $function$;

CREATE OR REPLACE FUNCTION public.kpi_employee_eligible_for_period(p_employee_id uuid, p_start date, p_end date)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
 select exists(
  select 1 from public.employees e left join public.positions p on p.id=e.position_id
  where e.id=p_employee_id
   and e.status='active'
   and not coalesce(e.hr_program_excluded,false)
   and coalesce(e.join_date,'1900-01-01'::date)<=p_end
   and coalesce(e.inactive_date,'9999-12-31'::date)>=p_start
   and not public.kpi_is_executive_position(p.name)
 );
$function$;
COMMIT;
