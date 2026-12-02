-- KPI archive summary scope. get_kpi_operational_workspace returned published_periods
-- (employee count and average final score per period) computed over every published
-- document in the company, to every caller. With few published documents this exposed
-- individual scores: "1 karyawan, rata-rata 92.0" revealed that one employee's score to
-- all staff, although they could not open the document itself.
-- Business decision (1 Dec 2026): the summary follows the same access rule as the
-- documents (get_kpi_period_detail):
--  * HCGA / Super Admin and directors: all published documents (unchanged);
--  * everyone else: their own document plus documents where they are the manager.
-- Periods with no visible published document drop out of that caller's archive.
-- Only the published_periods expression changes; the rest of the function is the live
-- V17.37 definition verbatim.
-- Applied automatically only to local armada_ass_dev; staging/production need approval.
BEGIN;
DO $$ BEGIN
 IF current_database() NOT IN ('armada_ass_dev','armada_ass_staging') OR current_user<>'postgres'
 OR inet_server_addr() IS NULL OR host(inet_server_addr()) NOT IN ('127.0.0.1','::1')
 THEN RAISE EXCEPTION 'Local armada_ass_dev/postgres required'; END IF;
END $$;

CREATE OR REPLACE FUNCTION public.get_kpi_operational_workspace()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_me uuid:=public.kpi_current_employee_id();v_admin boolean:=public.is_super_admin() or public.has_role('function_admin'::public.app_role,'HCGA');v_director boolean:=public.is_director();v_period_id uuid;
begin
 select p.id into v_period_id from public.kpi_periods p where exists(select 1 from public.kpi_cycle_reviews r where r.period_id=p.id and r.status not in('published','acknowledged','cancelled')) order by p.start_date limit 1;
 if v_period_id is null then select id into v_period_id from public.kpi_periods where status in('draft','open','measurement','review') order by start_date limit 1;end if;
 return jsonb_build_object(
  'role',case when v_admin then 'hcga' when v_director then 'director' when exists(select 1 from public.employees where manager_id=v_me and status='active') then 'manager' else 'employee' end,
  'me',v_me,'active_period',(select to_jsonb(p) from public.kpi_periods p where p.id=v_period_id),
  'available_periods',case when v_admin then coalesce((select jsonb_agg(to_jsonb(p) order by p.start_date) from public.kpi_periods p where p.status in('draft','open','measurement','review') and not exists(select 1 from public.kpi_cycle_reviews r where r.period_id=p.id)),'[]'::jsonb)else'[]'::jsonb end,
  'documents',coalesce((select jsonb_agg(to_jsonb(q) order by
     case q.status
       when 'waiting_manager' then 1
       when 'hcga_validation' then 2
       when 'manager_reviewed' then 3
       when 'employee_draft' then 4
       when 'published' then 5
       when 'acknowledged' then 6
       when 'cancelled' then 7
       else 8
     end, q.employee_name) from(
   select r.*,e.employee_no,e.full_name employee_name,m.full_name manager_name,
    coalesce((select jsonb_agg(jsonb_build_object(
     'parameter_id',ce.parameter_id,'name',kp.name,'category',kp.category,'weight',kp.weight,'target',kp.target,'unit',kp.unit,'source',kp.source,'input_role',ce.input_role,
     'employee_actual',ce.employee_actual,'employee_evidence',ce.employee_evidence,'employee_note',ce.employee_note,'system_actual',ce.system_actual,
     'manager_score',ce.manager_score,'manager_note',ce.manager_note,'achievement',ce.achievement,'contribution',ce.contribution,
     'target_items',coalesce((select jsonb_agg(jsonb_build_object(
      'id',ti.id,'item_key',ti.item_key,'item_name',ti.item_name,'description',ti.description,'frequency',ti.frequency,
      'target_value',ti.target_value,'target_weight',ti.target_weight,'unit',ti.unit,'direction',ti.direction,
      'source_document',ti.source_document,'evidence_description',ti.evidence_description,
      'actual',ti.actual,'evidence',ti.evidence,'note',ti.note
     ) order by ti.sort_order) from public.kpi_cycle_target_items ti where ti.cycle_review_id=r.id and ti.parameter_id=ce.parameter_id),'[]'::jsonb)
    )order by kp.sort_order)from public.kpi_cycle_entries ce join public.kpi_parameters kp on kp.id=ce.parameter_id where ce.cycle_review_id=r.id),'[]'::jsonb)entries
   from public.kpi_cycle_reviews r join public.employees e on e.id=r.employee_id left join public.employees m on m.id=r.manager_id_snapshot left join public.positions ep on ep.id=e.position_id
   where r.period_id=v_period_id and e.status='active' and lower(coalesce(ep.name,''))not like'%direktur%' and lower(coalesce(ep.name,''))not like'%director%' and lower(coalesce(ep.name,''))not like'%komisaris%' and lower(coalesce(ep.name,''))not like'%commissioner%'
    and(v_admin or r.employee_id=v_me or r.manager_id_snapshot=v_me or(v_director and r.status in('published','acknowledged')))
  )q),'[]'::jsonb),
  -- ASS 052: summary limited to the documents the caller may see.
  'published_periods',coalesce((select jsonb_agg(to_jsonb(x) order by x.start_date desc)from(select p.id,p.code,p.start_date,p.end_date,count(*)employee_count,round(avg(r.final_score),2)average_score from public.kpi_periods p join public.kpi_cycle_reviews r on r.period_id=p.id where r.status in('published','acknowledged')
    and(v_admin or v_director or r.employee_id=v_me or r.manager_id_snapshot=v_me)
    group by p.id,p.code,p.start_date,p.end_date)x),'[]'::jsonb)
 );
end
$function$;

COMMIT;
