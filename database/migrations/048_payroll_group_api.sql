-- Payroll groups and direct deductions in the standalone payroll API (plan P-01…P-05).
-- ASS functions (not in Supabase): p4_payroll_workspace returns each run's payroll_group and
-- the groups that have companies; get_payroll_creation_options returns one option per open
-- attendance period and payroll group, with the same rules per group as
-- create_guided_payroll(p_start,p_end,p_group) (044); p4_payroll_detail returns the run's
-- direct deductions. Runtime grants for the functions the backend now calls.
-- Applied automatically only to local armada_ass_dev; staging/production need approval.
BEGIN;
DO $$ BEGIN
 IF current_database() NOT IN ('armada_ass_dev','armada_ass_staging') OR current_user<>'postgres'
 OR inet_server_addr() IS NULL OR host(inet_server_addr()) NOT IN ('127.0.0.1','::1')
 THEN RAISE EXCEPTION 'Local armada_ass_dev/postgres required'; END IF;
END $$;

CREATE OR REPLACE FUNCTION public.p4_payroll_workspace()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE v_result jsonb;
BEGIN
 IF NOT (public.has_role('function_admin','HCGA') OR public.is_super_admin()) THEN
  RAISE EXCEPTION 'Akses ditolak';
 END IF;
 SELECT jsonb_build_object(
  'runs',coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.period_end DESC, x.payroll_group) FROM (
    SELECT r.id payroll_run_id,r.period_start,r.period_end,r.status,r.version_no,r.payroll_group,
     coalesce(sum(s.employee_count),0) employee_count,
     coalesce(sum(s.gross_income),0) gross_income,
     coalesce(sum(s.pph21_total),0) pph21_total,
     coalesce(sum(s.net_pay_total),0) net_pay_total
    FROM public.payroll_runs r LEFT JOIN public.payroll_company_pph_summary s ON s.payroll_run_id=r.id
    GROUP BY r.id,r.period_start,r.period_end,r.status,r.version_no,r.payroll_group
    ORDER BY r.period_end DESC LIMIT 72
   ) x),'[]'::jsonb),
  'payroll_groups',(SELECT jsonb_agg(g ORDER BY g <> 'ARMADA', g) FROM (
    SELECT 'ARMADA'::text g UNION SELECT c.payroll_group FROM public.companies c
    UNION SELECT r.payroll_group FROM public.payroll_runs r) groups),
  'policy',(SELECT to_jsonb(p) FROM public.payroll_policies p WHERE p.code='DEFAULT' LIMIT 1),
  'creation_options',public.get_payroll_creation_options()
 ) INTO v_result;
 RETURN v_result;
END $function$;

CREATE OR REPLACE FUNCTION public.get_payroll_creation_options()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
#variable_conflict use_column
declare
  v_result jsonb;
begin
  if not (
    public.is_super_admin()
    or public.has_role('function_admin'::public.app_role, 'HCGA')
  ) then
    raise exception 'Akses payroll ditolak';
  end if;

  select coalesce(
    jsonb_agg(to_jsonb(option_row) - 'active_run_id'
      order by option_row.start_date, option_row.payroll_group <> 'ARMADA', option_row.payroll_group),
    '[]'::jsonb
  )
  into v_result
  from (
    select
      base.*,
      case
        when base.existing_run_id is not null then false
        when base.source_run_id is null then false
        when base.source_status <> 'paid' then false
        when base.active_run_id is not null then false
        else true
      end as available,
      case
        when base.existing_run_id is not null
          then 'Payroll periode ini sudah dibuat'
        when base.source_run_id is null
          then 'Payroll periode sebelumnya belum tersedia'
        when base.source_status <> 'paid'
          then 'Payroll sebelumnya belum dibayar'
        when base.active_run_id is not null
          then 'Masih ada payroll aktif yang belum dibayar'
        else 'Siap dibuat'
      end as reason
    from (
      select distinct on (payroll_group.code, attendance_period.start_date, attendance_period.end_date)
        payroll_group.code as payroll_group,
        attendance_period.start_date,
        attendance_period.end_date,
        to_char(attendance_period.start_date, 'DD Mon YYYY')
          || ' - '
          || to_char(attendance_period.end_date, 'DD Mon YYYY') as label,
        prior_run.id as source_run_id,
        prior_run.status as source_status,
        existing_run.id as existing_run_id,
        existing_run.status as existing_status,
        active_run.id as active_run_id
      from public.attendance_periods as attendance_period
      cross join (
        select 'ARMADA'::text as code
        union
        select company.payroll_group from public.companies as company
      ) as payroll_group
      left join lateral (
        select previous_run.*
        from public.payroll_runs as previous_run
        where previous_run.payroll_group = payroll_group.code
          and previous_run.period_end < attendance_period.start_date
          and previous_run.status <> 'cancelled'
        order by previous_run.period_end desc
        limit 1
      ) as prior_run on true
      left join lateral (
        select candidate.id, candidate.status
        from public.payroll_runs as candidate
        where candidate.payroll_group = payroll_group.code
          and candidate.period_start = attendance_period.start_date
          and candidate.period_end = attendance_period.end_date
          and exists (
            select 1 from public.payroll_employee_results as per
            where per.payroll_run_id = candidate.id
          )
        limit 1
      ) as existing_run on true
      left join lateral (
        select candidate.id
        from public.payroll_runs as candidate
        where candidate.payroll_group = payroll_group.code
          and candidate.status not in ('paid', 'cancelled')
          and (candidate.period_start, candidate.period_end)
            <> (attendance_period.start_date, attendance_period.end_date)
          and exists (
            select 1 from public.payroll_employee_results as per
            where per.payroll_run_id = candidate.id
          )
        limit 1
      ) as active_run on true
      where attendance_period.status = 'open'
      order by
        payroll_group.code,
        attendance_period.start_date,
        attendance_period.end_date,
        attendance_period.created_at desc
    ) as base
  ) as option_row;

  return v_result;
end;
$function$;

CREATE OR REPLACE FUNCTION public.p4_payroll_detail(p_run_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE v_result jsonb;
BEGIN
 IF NOT (public.has_role('function_admin','HCGA') OR public.is_super_admin()) THEN
  RAISE EXCEPTION 'Akses ditolak';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM public.payroll_runs WHERE id=p_run_id) THEN RAISE EXCEPTION 'OPS_NOT_FOUND'; END IF;
 SELECT jsonb_build_object(
  'run',(SELECT to_jsonb(r) FROM public.payroll_runs r WHERE r.id=p_run_id),
  'details',coalesce((SELECT jsonb_agg(to_jsonb(d) ORDER BY d.employee_no)
    FROM public.payroll_admin_detail d WHERE d.payroll_run_id=p_run_id),'[]'::jsonb),
  'overrides',coalesce((SELECT jsonb_agg(to_jsonb(o)) FROM public.payroll_employee_overrides o
    JOIN public.payroll_employee_results e ON e.id=o.payroll_result_id WHERE e.payroll_run_id=p_run_id),'[]'::jsonb),
  'reviews',coalesce((SELECT jsonb_agg(to_jsonb(v)) FROM public.payroll_result_reviews v
    JOIN public.payroll_employee_results e ON e.id=v.payroll_result_id WHERE e.payroll_run_id=p_run_id),'[]'::jsonb),
  'payment_decisions',coalesce((SELECT jsonb_agg(to_jsonb(d)) FROM public.payroll_payment_decisions d
    JOIN public.payroll_employee_results e ON e.id=d.payroll_result_id WHERE e.payroll_run_id=p_run_id),'[]'::jsonb),
  'direct_deductions',coalesce((SELECT jsonb_agg(jsonb_build_object('employee_id',dd.employee_id,'amount',dd.amount,
      'note',dd.note,'updated_at',dd.updated_at) ORDER BY dd.updated_at)
    FROM public.payroll_direct_deductions dd WHERE dd.payroll_run_id=p_run_id),'[]'::jsonb)
 ) INTO v_result;
 RETURN v_result;
END $function$;

GRANT EXECUTE ON FUNCTION public.create_guided_payroll(date,date,text) TO armada_app_dev;
GRANT EXECUTE ON FUNCTION public.set_payroll_direct_deduction(uuid,uuid,numeric,text) TO armada_app_dev;
GRANT EXECUTE ON FUNCTION public.set_payroll_zero_pay_note(uuid,text) TO armada_app_dev;
COMMIT;
