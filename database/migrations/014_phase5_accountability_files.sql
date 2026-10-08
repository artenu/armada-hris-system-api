-- Node-owned files for the existing payroll accountability attachment table.
-- File bytes stay in storage; SQL keeps the legacy report relation and audit.
BEGIN;
DO $$ BEGIN
 IF current_database()<>'armada_ass_dev' OR current_user<>'postgres'
 OR inet_server_addr() IS NULL OR host(inet_server_addr()) NOT IN ('127.0.0.1','::1')
 THEN RAISE EXCEPTION 'Local armada_ass_dev/postgres required'; END IF;
END $$;

CREATE OR REPLACE FUNCTION public.p5_accountability_attachment(p_run_id uuid,p_attachment_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE v_result jsonb;
BEGIN
 IF NOT (public.has_role('function_admin','HCGA') OR public.is_super_admin() OR public.is_director()) THEN RAISE EXCEPTION 'Akses ditolak'; END IF;
 SELECT to_jsonb(a) INTO v_result FROM public.payroll_accountability_attachments a
 JOIN public.payroll_accountability_reports r ON r.id=a.report_id
 WHERE r.payroll_run_id=p_run_id AND r.superseded_at IS NULL AND a.id=p_attachment_id;
 IF v_result IS NULL THEN RAISE EXCEPTION 'OPS_NOT_FOUND'; END IF;
 RETURN v_result;
END $$;

CREATE OR REPLACE FUNCTION public.p5_add_accountability_attachment(
 p_run_id uuid,p_path text,p_name text,p_content_type text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE v_report uuid; v_result jsonb;
BEGIN
 IF NOT (public.has_role('function_admin','HCGA') OR public.is_super_admin()) THEN RAISE EXCEPTION 'Akses ditolak'; END IF;
 IF p_path !~ ('^'||p_run_id::text||'/[A-Za-z0-9._-]+$') OR length(p_path)>500
 OR nullif(trim(p_name),'') IS NULL OR length(p_name)>200
 THEN RAISE EXCEPTION 'OPS_INVALID_FILE'; END IF;
 SELECT id INTO v_report FROM public.payroll_accountability_reports
 WHERE payroll_run_id=p_run_id AND superseded_at IS NULL ORDER BY updated_at DESC LIMIT 1;
 IF v_report IS NULL THEN RAISE EXCEPTION 'OPS_NOT_FOUND'; END IF;
 INSERT INTO public.payroll_accountability_attachments(report_id,file_path,file_name,content_type,uploaded_by)
 VALUES(v_report,p_path,p_name,p_content_type,auth.uid()) RETURNING to_jsonb(payroll_accountability_attachments.*) INTO v_result;
 RETURN v_result;
END $$;

CREATE OR REPLACE FUNCTION public.p5_delete_accountability_attachment(p_run_id uuid,p_attachment_id uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE v_path text;
BEGIN
 IF NOT (public.has_role('function_admin','HCGA') OR public.is_super_admin()) THEN RAISE EXCEPTION 'Akses ditolak'; END IF;
 DELETE FROM public.payroll_accountability_attachments a USING public.payroll_accountability_reports r
 WHERE a.report_id=r.id AND r.payroll_run_id=p_run_id AND r.superseded_at IS NULL AND a.id=p_attachment_id
 RETURNING a.file_path INTO v_path;
 IF v_path IS NULL THEN RAISE EXCEPTION 'OPS_NOT_FOUND'; END IF;
 RETURN v_path;
END $$;

REVOKE ALL ON FUNCTION public.p5_accountability_attachment(uuid,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.p5_add_accountability_attachment(uuid,text,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.p5_delete_accountability_attachment(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.p5_accountability_attachment(uuid,uuid) TO armada_app_dev;
GRANT EXECUTE ON FUNCTION public.p5_add_accountability_attachment(uuid,text,text,text) TO armada_app_dev;
GRANT EXECUTE ON FUNCTION public.p5_delete_accountability_attachment(uuid,uuid) TO armada_app_dev;
COMMIT;
