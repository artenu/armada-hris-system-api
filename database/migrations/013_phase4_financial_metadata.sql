BEGIN;
DO $$ BEGIN
 IF current_database()<>'armada_ass_dev' OR current_user<>'postgres'
 OR inet_server_addr() IS NULL OR host(inet_server_addr()) NOT IN ('127.0.0.1','::1')
 THEN RAISE EXCEPTION 'Local armada_ass_dev/postgres required'; END IF;
END $$;

-- The V17.37 policy form updated only these fields. Calculations continue to
-- read the original PostgreSQL policy table and legacy function definitions.
CREATE OR REPLACE FUNCTION public.p4_update_payroll_policy(p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE v_row public.payroll_policies%rowtype;
BEGIN
 IF NOT (public.has_role('function_admin','HCGA') OR public.is_super_admin()) THEN RAISE EXCEPTION 'Akses ditolak'; END IF;
 UPDATE public.payroll_policies SET
  cutoff_start_day=coalesce((p_payload->>'cutoff_start_day')::smallint,cutoff_start_day),
  cutoff_end_day=coalesce((p_payload->>'cutoff_end_day')::smallint,cutoff_end_day),
  standard_work_days=coalesce((p_payload->>'standard_work_days')::numeric,standard_work_days),
  full_month_when_inactive_on_period_end=coalesce((p_payload->>'full_month_when_inactive_on_period_end')::boolean,full_month_when_inactive_on_period_end),
  proration_basis=coalesce(nullif(p_payload->>'proration_basis',''),proration_basis),
  probation_months=coalesce((p_payload->>'probation_months')::smallint,probation_months),
  contract_max_years=coalesce((p_payload->>'contract_max_years')::smallint,contract_max_years),
  updated_at=now(),updated_by=auth.uid()
 WHERE code='DEFAULT' RETURNING * INTO v_row;
 IF v_row.id IS NULL THEN RAISE EXCEPTION 'OPS_NOT_FOUND'; END IF;
 RETURN to_jsonb(v_row);
END $$;

CREATE OR REPLACE FUNCTION public.p4_payroll_accountability(p_run_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE v_report public.payroll_accountability_reports%rowtype;
BEGIN
 IF NOT (public.has_role('function_admin','HCGA') OR public.is_super_admin() OR public.is_director()) THEN RAISE EXCEPTION 'Akses ditolak'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.payroll_runs WHERE id=p_run_id) THEN RAISE EXCEPTION 'OPS_NOT_FOUND'; END IF;
 SELECT * INTO v_report FROM public.payroll_accountability_reports
 WHERE payroll_run_id=p_run_id AND superseded_at IS NULL ORDER BY updated_at DESC LIMIT 1;
 RETURN jsonb_build_object(
  'report',CASE WHEN v_report.id IS NULL THEN NULL ELSE to_jsonb(v_report) END,
  'attachments',coalesce((SELECT jsonb_agg(jsonb_build_object('id',a.id,'file_name',a.file_name,'uploaded_at',a.uploaded_at)
    ORDER BY a.uploaded_at) FROM public.payroll_accountability_attachments a WHERE a.report_id=v_report.id),'[]'::jsonb),
  'superseded_count',(SELECT count(*) FROM public.payroll_accountability_reports WHERE payroll_run_id=p_run_id AND superseded_at IS NOT NULL)
 );
END $$;

CREATE OR REPLACE FUNCTION public.p4_save_payroll_accountability(p_run_id uuid,p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE v_report public.payroll_accountability_reports%rowtype; v_version integer;
BEGIN
 IF NOT (public.has_role('function_admin','HCGA') OR public.is_super_admin()) THEN RAISE EXCEPTION 'Akses ditolak'; END IF;
 SELECT version_no INTO v_version FROM public.payroll_runs WHERE id=p_run_id;
 IF v_version IS NULL THEN RAISE EXCEPTION 'OPS_NOT_FOUND'; END IF;
 SELECT * INTO v_report FROM public.payroll_accountability_reports
 WHERE payroll_run_id=p_run_id AND superseded_at IS NULL ORDER BY updated_at DESC LIMIT 1 FOR UPDATE;
 IF v_report.id IS NULL THEN
  INSERT INTO public.payroll_accountability_reports(payroll_run_id,version_no,updated_by)
  VALUES(p_run_id,v_version,auth.uid()) RETURNING * INTO v_report;
 END IF;
 UPDATE public.payroll_accountability_reports SET
  uraian=coalesce(p_payload->>'uraian',uraian),
  prepared_by_name=coalesce(p_payload->>'prepared_by_name',prepared_by_name),
  prepared_by_title=coalesce(p_payload->>'prepared_by_title',prepared_by_title),
  approved_by_name=coalesce(p_payload->>'approved_by_name',approved_by_name),
  approved_by_title=coalesce(p_payload->>'approved_by_title',approved_by_title),
  updated_by=auth.uid(),updated_at=now()
 WHERE id=v_report.id RETURNING * INTO v_report;
 RETURN to_jsonb(v_report);
END $$;

REVOKE ALL ON FUNCTION public.p4_update_payroll_policy(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.p4_payroll_accountability(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.p4_save_payroll_accountability(uuid,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.p4_update_payroll_policy(jsonb) TO armada_app_dev;
GRANT EXECUTE ON FUNCTION public.p4_payroll_accountability(uuid) TO armada_app_dev;
GRANT EXECUTE ON FUNCTION public.p4_save_payroll_accountability(uuid,jsonb) TO armada_app_dev;
GRANT EXECUTE ON FUNCTION public.clone_payroll_from_previous(uuid,date,date) TO armada_app_dev;
GRANT EXECUTE ON FUNCTION public.reopen_locked_payroll_for_revision(uuid,text) TO armada_app_dev;
GRANT EXECUTE ON FUNCTION public.reopen_paid_payroll_for_revision(uuid,text) TO armada_app_dev;
COMMIT;
