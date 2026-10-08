-- Phase 4 exposes the existing V17.37 financial functions through fixed Node
-- routes. No tax, BPJS, payroll or deposit calculation is reimplemented here.
BEGIN;
DO $$ BEGIN
 IF current_database()<>'armada_ass_dev' OR current_user<>'postgres'
 OR inet_server_addr() IS NULL OR host(inet_server_addr()) NOT IN ('127.0.0.1','::1')
 THEN RAISE EXCEPTION 'Local armada_ass_dev/postgres required'; END IF;
END $$;

-- V17.37 read these views directly. The Node role receives neither table nor
-- view SELECT; the result is scoped to the same HCGA payroll workspace.
CREATE OR REPLACE FUNCTION public.p4_payroll_workspace() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE v_result jsonb;
BEGIN
 IF NOT (public.has_role('function_admin','HCGA') OR public.is_super_admin()) THEN
  RAISE EXCEPTION 'Akses ditolak';
 END IF;
 SELECT jsonb_build_object(
  'runs',coalesce((SELECT jsonb_agg(to_jsonb(r) ORDER BY r.period_end DESC)
    FROM public.payroll_company_pph_summary r),'[]'::jsonb),
  'policy',(SELECT to_jsonb(p) FROM public.payroll_policies p WHERE p.code='DEFAULT' LIMIT 1),
  'creation_options',public.get_payroll_creation_options()
 ) INTO v_result;
 RETURN v_result;
END $$;

CREATE OR REPLACE FUNCTION public.p4_payroll_detail(p_run_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE v_result jsonb;
BEGIN
 IF NOT (public.has_role('function_admin','HCGA') OR public.is_super_admin()) THEN
  RAISE EXCEPTION 'Akses ditolak';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM public.payroll_runs WHERE id=p_run_id) THEN
  RAISE EXCEPTION 'OPS_NOT_FOUND';
 END IF;
 SELECT jsonb_build_object(
  'run',(SELECT to_jsonb(r) FROM public.payroll_runs r WHERE r.id=p_run_id),
  'details',coalesce((SELECT jsonb_agg(to_jsonb(d) ORDER BY d.employee_no)
    FROM public.payroll_admin_detail d WHERE d.payroll_run_id=p_run_id),'[]'::jsonb),
  'overrides',coalesce((SELECT jsonb_agg(to_jsonb(o)) FROM public.payroll_employee_overrides o
    JOIN public.payroll_employee_results e ON e.id=o.payroll_result_id WHERE e.payroll_run_id=p_run_id),'[]'::jsonb)
 ) INTO v_result;
 RETURN v_result;
END $$;

-- Financial security-definer functions must never inherit PostgreSQL's
-- default PUBLIC EXECUTE. Keep the list explicit and reviewable.
DO $$
DECLARE f record;
BEGIN
 FOR f IN SELECT p.oid, p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname='public' AND p.proname=ANY(ARRAY[
   'advance_payroll_status','apply_employee_deposit_recalculation','apply_payroll_roster',
   'apply_payroll_roster_validation','calculate_payroll_workflow','calculate_payroll_workflow_core_v1506',
   'change_payroll_pin','clone_payroll_from_previous','confirm_deposit_refund_paid','create_employee_loan',
   'create_guided_payroll','delete_payroll_draft','ensure_payroll_policy_roster',
   'get_deposit_recalculation_suggestions','get_director_payroll_accountability_rows',
   'get_director_payroll_final','get_inactive_deposit_refund_candidates','get_my_payroll_report_access',
   'get_my_payslips','get_payroll_creation_options','get_payroll_entity_breakdown',
   'get_payroll_financial_ledgers','get_payroll_pph21_view','list_payroll_report_access_grants',
   'mark_payroll_roster_checked','normalize_payroll_period_rules','payroll_monthly_ter_rate',
   'payroll_proration_preview','pph21_ter_rate','prepare_payroll_inactive_exceptions',
   'preview_payroll_roster','recalculate_payroll_attendance_deductions','recalculate_payroll_bpjs',
   'remove_payroll_employee','reopen_locked_payroll_for_revision','reopen_paid_payroll_for_revision',
   'reopen_payroll_for_revision','save_employee_compensation_with_pin','save_payroll_policy_choices',
   'set_employee_deposit_account','set_payroll_employee_override','set_payroll_income_adjustment',
   'set_payroll_payment_decision','set_payroll_report_access_grant','set_payroll_result_review',
   'set_payroll_revision_step','set_payroll_validation_choices','submit_deposit_refund_request',
   'sync_payroll_roster','unvalidate_payroll','validate_reviewed_payroll','verify_payroll_pin',
   'p4_payroll_workspace','p4_payroll_detail'])
 LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f.oid::regprocedure);
  -- SQL functions use SECURITY DEFINER and retain their existing internal
  -- checks. Runtime may execute only functions with a purpose-built route.
  IF f.proname=ANY(ARRAY[
   'advance_payroll_status','apply_employee_deposit_recalculation','apply_payroll_roster',
   'calculate_payroll_workflow','confirm_deposit_refund_paid','create_employee_loan',
   'create_guided_payroll','delete_payroll_draft','ensure_payroll_policy_roster',
   'get_deposit_recalculation_suggestions','get_director_payroll_accountability_rows',
   'get_director_payroll_final','get_inactive_deposit_refund_candidates','get_my_payroll_report_access',
   'get_my_payslips','get_payroll_creation_options','get_payroll_entity_breakdown',
   'get_payroll_financial_ledgers','get_payroll_pph21_view','list_payroll_report_access_grants',
   'mark_payroll_roster_checked','preview_payroll_roster','recalculate_payroll_bpjs',
   'remove_payroll_employee','save_employee_compensation_with_pin','save_payroll_policy_choices',
   'set_employee_deposit_account','set_payroll_employee_override','set_payroll_income_adjustment',
   'set_payroll_payment_decision','set_payroll_report_access_grant','set_payroll_revision_step',
   'set_payroll_validation_choices','submit_deposit_refund_request','unvalidate_payroll',
   'validate_reviewed_payroll','verify_payroll_pin','p4_payroll_workspace','p4_payroll_detail']) THEN
   EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO armada_app_dev',f.oid::regprocedure);
  END IF;
 END LOOP;
END $$;
COMMIT;
