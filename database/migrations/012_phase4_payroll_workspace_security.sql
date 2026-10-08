BEGIN;
DO $$ BEGIN
 IF current_database()<>'armada_ass_dev' OR current_user<>'postgres'
 OR inet_server_addr() IS NULL OR host(inet_server_addr()) NOT IN ('127.0.0.1','::1')
 THEN RAISE EXCEPTION 'Local armada_ass_dev/postgres required'; END IF;
END $$;

-- Include a newly created draft even before its first result is calculated.
CREATE OR REPLACE FUNCTION public.p4_payroll_workspace() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE v_result jsonb;
BEGIN
 IF NOT (public.has_role('function_admin','HCGA') OR public.is_super_admin()) THEN
  RAISE EXCEPTION 'Akses ditolak';
 END IF;
 SELECT jsonb_build_object(
  'runs',coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.period_end DESC) FROM (
    SELECT r.id payroll_run_id,r.period_start,r.period_end,r.status,r.version_no,
     coalesce(sum(s.employee_count),0) employee_count,
     coalesce(sum(s.gross_income),0) gross_income,
     coalesce(sum(s.pph21_total),0) pph21_total,
     coalesce(sum(s.net_pay_total),0) net_pay_total
    FROM public.payroll_runs r LEFT JOIN public.payroll_company_pph_summary s ON s.payroll_run_id=r.id
    GROUP BY r.id,r.period_start,r.period_end,r.status,r.version_no
    ORDER BY r.period_end DESC LIMIT 36
   ) x),'[]'::jsonb),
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
    JOIN public.payroll_employee_results e ON e.id=d.payroll_result_id WHERE e.payroll_run_id=p_run_id),'[]'::jsonb)
 ) INTO v_result;
 RETURN v_result;
END $$;

-- Compensation values require the same six-digit payroll PIN as the V17
-- editor. The raw table remains inaccessible to the runtime database role.
CREATE OR REPLACE FUNCTION public.p4_employee_compensation_with_pin(p_employee_id uuid,p_pin text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE v_result jsonb;
BEGIN
 IF NOT (public.has_role('function_admin','HCGA') OR public.is_super_admin()) THEN RAISE EXCEPTION 'Akses ditolak'; END IF;
 IF p_pin !~ '^[0-9]{6}$' OR NOT public.verify_payroll_pin(p_pin) THEN RAISE EXCEPTION 'PIN payroll salah'; END IF;
 SELECT coalesce(jsonb_agg(to_jsonb(c) ORDER BY c.effective_from DESC),'[]'::jsonb) INTO v_result
 FROM public.employee_compensations c WHERE c.employee_id=p_employee_id;
 RETURN v_result;
END $$;

REVOKE ALL ON FUNCTION public.p4_employee_compensation_with_pin(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.p4_employee_compensation_with_pin(uuid,text) TO armada_app_dev;
GRANT EXECUTE ON FUNCTION public.change_payroll_pin(text,text) TO armada_app_dev;
GRANT EXECUTE ON FUNCTION public.prepare_payroll_inactive_exceptions(uuid) TO armada_app_dev;
GRANT EXECUTE ON FUNCTION public.set_payroll_result_review(uuid,boolean) TO armada_app_dev;

-- These privileged legacy helpers bypass the PIN gate or import historical
-- payroll. Only SECURITY DEFINER callers should be able to invoke them.
REVOKE ALL ON FUNCTION public.save_employee_compensation(uuid,jsonb) FROM PUBLIC,armada_app_dev;
REVOKE ALL ON FUNCTION public.import_june_2026_payroll(jsonb) FROM PUBLIC,armada_app_dev;
COMMIT;
