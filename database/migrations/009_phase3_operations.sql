-- Phase 3: Fleet, Office Vehicle, KPI and Assessment. Legacy V17.37 workflow
-- bodies, calculations, RLS and audit side effects stay unchanged. This adds
-- scoped readers/guards for direct legacy table reads and replaces default
-- PUBLIC execution with explicit runtime grants for the Node routes.
BEGIN;
DO $$ BEGIN
 IF current_database()<>'armada_ass_dev' OR current_user<>'postgres'
 OR inet_server_addr() IS NULL OR host(inet_server_addr()) NOT IN ('127.0.0.1','::1')
 THEN RAISE EXCEPTION 'Local armada_ass_dev/postgres required'; END IF;
END $$;

-- Caller capabilities now include the legacy fleet editor/viewer checks.
CREATE OR REPLACE FUNCTION public.p2_viewer() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('employee_id',public.my_employee_id(),
  'hcga',public.is_super_admin() OR public.has_role('function_admin','HCGA'),
  'director',public.is_director(),'super_admin',public.is_super_admin(),
  'fleet_editor',public.fleet_is_editor(),'fleet_view',public.fleet_can_view());
$$;

-- Fleet: active employees for driver/access pickers (legacy read the HCGA
-- directory in page state); fleet viewers only, no personal fields.
CREATE OR REPLACE FUNCTION public.p3_fleet_employee_options() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE result jsonb;
BEGIN
 IF NOT public.fleet_can_view() THEN RAISE EXCEPTION 'Akses ditolak'; END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',e.id,'full_name',e.full_name,'employee_no',e.employee_no,'position',p.name)
  ORDER BY e.full_name),'[]'::jsonb) INTO result
 FROM public.employees e LEFT JOIN public.positions p ON p.id=e.position_id WHERE e.status='active';
 RETURN result;
END $$;

-- Fleet: legacy UI looked up the active assignment row directly, then called
-- release_unit_assignment (which repeats the editor check).
CREATE OR REPLACE FUNCTION public.p3_release_unit_assignment(p_unit_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE v_id uuid;
BEGIN
 IF NOT public.fleet_is_editor() THEN RAISE EXCEPTION 'Akses ditolak'; END IF;
 SELECT id INTO v_id FROM public.fleet_unit_assignments WHERE unit_id=p_unit_id AND status='AKTIF' LIMIT 1;
 IF v_id IS NOT NULL THEN PERFORM public.release_unit_assignment(v_id); END IF;
 RETURN jsonb_build_object('released',v_id IS NOT NULL);
END $$;

CREATE OR REPLACE FUNCTION public.p3_fleet_document_file(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE result jsonb;
BEGIN
 IF NOT public.fleet_can_view() THEN RAISE EXCEPTION 'Akses ditolak'; END IF;
 SELECT jsonb_build_object('file_path',d.file_path,'file_name',d.file_name) INTO result
 FROM public.fleet_asset_documents d WHERE d.id=p_id AND d.file_path IS NOT NULL;
 IF result IS NULL THEN RAISE EXCEPTION 'OPS_NOT_FOUND'; END IF;
 RETURN result;
END $$;

-- Office vehicle: legacy edit form read notes directly from the table (HCGA only).
CREATE OR REPLACE FUNCTION public.p3_office_vehicle_notes(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE result jsonb;
BEGIN
 IF NOT (public.is_super_admin() OR public.has_role('function_admin','HCGA')) THEN RAISE EXCEPTION 'Akses ditolak.'; END IF;
 SELECT jsonb_build_object('notes',notes) INTO result FROM public.office_vehicles WHERE id=p_id;
 IF result IS NULL THEN RAISE EXCEPTION 'OPS_NOT_FOUND'; END IF;
 RETURN result;
END $$;

-- Office vehicle: legacy oil-change modal read the latest five rows directly.
CREATE OR REPLACE FUNCTION public.p3_office_oil_history(p_vehicle_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE result jsonb;
BEGIN
 IF NOT (public.is_super_admin() OR public.has_role('function_admin','HCGA') OR public.is_director()) THEN RAISE EXCEPTION 'Akses ditolak.'; END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',x.id,'changed_at',x.changed_at,'km_at_change',x.km_at_change,'note',x.note) ORDER BY x.created_at DESC),'[]'::jsonb) INTO result
 FROM (SELECT * FROM public.office_vehicle_oil_changes WHERE vehicle_id=p_vehicle_id ORDER BY created_at DESC LIMIT 5) x;
 RETURN result;
END $$;

-- Office vehicle uploads: the vehicle must exist; employees may photograph a
-- vehicle for their own usage, HCGA for any usage and STNK documents.
CREATE OR REPLACE FUNCTION public.p3_office_upload_allowed(p_vehicle_id uuid,p_stnk boolean) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE admin boolean:=public.is_super_admin() OR public.has_role('function_admin','HCGA');
BEGIN
 IF p_stnk THEN RETURN admin; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.office_vehicles WHERE id=p_vehicle_id) THEN RAISE EXCEPTION 'OPS_NOT_FOUND'; END IF;
 RETURN admin OR public.my_employee_id() IS NOT NULL;
END $$;

-- Vehicle of a usage visible to the caller (owner, HCGA, director), so photo
-- references can be checked against that vehicle's folder.
CREATE OR REPLACE FUNCTION public.p3_office_usage_vehicle(p_usage_id uuid) RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE v_vehicle uuid;
BEGIN
 SELECT u.vehicle_id INTO v_vehicle FROM public.office_vehicle_usages u WHERE u.id=p_usage_id
  AND (u.employee_id=public.my_employee_id() OR public.is_super_admin() OR public.has_role('function_admin','HCGA') OR public.is_director());
 IF v_vehicle IS NULL THEN RAISE EXCEPTION 'OPS_NOT_FOUND'; END IF;
 RETURN v_vehicle;
END $$;

-- Office vehicle photo links: HCGA/director view all; an employee views photos
-- referenced by their own usage records.
CREATE OR REPLACE FUNCTION public.p3_office_photo_access(p_path text) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE v_me uuid:=public.my_employee_id(); v_vars jsonb:=jsonb_build_object('p',p_path);
BEGIN
 IF public.is_super_admin() OR public.has_role('function_admin','HCGA') OR public.is_director() THEN RETURN true; END IF;
 IF v_me IS NULL THEN RETURN false; END IF;
 RETURN EXISTS(SELECT 1 FROM public.office_vehicle_usages u WHERE u.employee_id=v_me AND (u.fuel_purchase_photo=p_path
  OR jsonb_path_exists(coalesce(u.checklist_start,'[]'),'$.** ? (@ == $p)',v_vars)
  OR jsonb_path_exists(coalesce(u.checklist_end,'[]'),'$.** ? (@ == $p)',v_vars)
  OR jsonb_path_exists(coalesce(u.body_photos_start,'{}'),'$.** ? (@ == $p)',v_vars)
  OR jsonb_path_exists(coalesce(u.body_photos_end,'{}'),'$.** ? (@ == $p)',v_vars)));
END $$;

DO $$ DECLARE f record; BEGIN
 FOR f IN SELECT p.oid::regprocedure signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
 WHERE n.nspname='public' AND (p.proname LIKE 'p3\_%' ESCAPE '\' OR p.proname=ANY(ARRAY[
 'acknowledge_my_kpi_review',  'add_kpi_evidence_entry',  'add_tire_inspection',  'approve_and_publish_kpi',  'assessment_action_v2',
'assessment_admin_mutation_v2',  'assign_kpi_profile',  'assign_unit_to_driver',  'close_assessment_cycle',  'create_assessment_cycle',
'create_assessment_v2',  'delete_assessment_finding',  'delete_assessment_recommendation',  'delete_fleet_asset_document',  'delete_fleet_driver',
'delete_fleet_service_order',  'delete_fleet_unit',  'delete_kpi_evidence_entry',  'delete_kpi_review',  'director_approve_kpi',
'end_office_vehicle_usage',  'finalize_kpi_cycle_review',  'finalize_kpi_period',  'finish_fleet_service_repair',  'get_assessment_detail_v2',
'get_assessment_eligibility',  'get_assessment_recap',  'get_assessment_response_detail',  'get_assessment_workspace',
'get_assessment_workspace_v2',  'get_fleet_inspection_cycle_checklist',  'get_fleet_inspection_form',  'get_fleet_inspection_schedule',
'get_fleet_repair_calendar',  'get_fleet_service_cards',  'get_fleet_service_dashboard_monthly',  'get_fleet_service_workspace',
'get_fleet_tire_history',  'get_fleet_tire_workspace',  'get_fleet_workspace',  'get_kpi_attendance_snapshot',  'get_kpi_evidence_entries',
'get_kpi_governance_workspace',  'get_kpi_operational_workspace',  'get_kpi_period_detail',  'get_my_fleet_access',  'get_my_kpi_workspace',
'get_office_vehicle_history',  'get_office_vehicle_monthly_recap',  'get_office_vehicle_usage_detail',  'get_office_vehicle_usage_detail_batch',
'get_office_vehicle_workspace',  'list_employee_active_kpi_items',  'list_fleet_access_grants',  'list_fleet_asset_documents',
'list_fleet_damage_types',  'list_fleet_inspection_forms',  'list_fleet_mechanics',  'list_fleet_repair_time_estimates',
'list_office_vehicle_employee_options',  'manage_final_kpi_review',  'mark_assessment_response_reviewed',  'open_assessment_cycle',
'open_kpi_operational_period',  'pull_kpi_system_values',  'record_assessment_interview',  'record_office_vehicle_oil_change',
'record_service_kpi_evidence',  'record_tire_event',  'release_unit_assignment',  'reopen_assessment_response',  'return_kpi_review_to_draft',
'save_assessment_answers',  'save_assessment_finding',  'save_assessment_interview_v1568',  'save_assessment_recommendation',
'save_assessment_scores_v2',  'save_fleet_asset_document',  'save_fleet_driver',  'save_fleet_inspection_form',  'save_fleet_inspection_schedule',
'save_fleet_service_order',  'save_fleet_tire',  'save_fleet_unit',  'save_kpi_employee_realization',  'save_kpi_job_profile',
'save_kpi_manager_scores',  'save_kpi_target_items',  'save_kpi_template',  'save_office_vehicle',  'set_fleet_access_grant',
'set_fleet_driver_status',  'set_fleet_inspection_period_units',  'set_fleet_unit_status',  'set_kpi_evaluator',  'start_fleet_inspection_form',
'start_fleet_service_repair',  'start_office_vehicle_usage',  'start_repair_from_finding',  'submit_assessment_response',  'submit_kpi_for_approval',
 'submit_kpi_review_v3',  'update_office_vehicle_oil_change']))
 LOOP EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC',f.signature); END LOOP;
END $$;

GRANT EXECUTE ON FUNCTION
 public.p3_fleet_employee_options(), public.p3_release_unit_assignment(uuid), public.p3_fleet_document_file(uuid),
 public.p3_office_vehicle_notes(uuid), public.p3_office_upload_allowed(uuid,boolean), public.p3_office_photo_access(text),
 public.p3_office_usage_vehicle(uuid), public.p3_office_oil_history(uuid),
 public.acknowledge_my_kpi_review(uuid),
 public.add_kpi_evidence_entry(uuid, date, text, text, text),
 public.add_tire_inspection(jsonb),
 public.approve_and_publish_kpi(uuid),
 public.assessment_action_v2(uuid, text, text),
 public.assessment_admin_mutation_v2(uuid, text, jsonb),
 public.assign_kpi_profile(uuid, uuid, date, text),
 public.assign_unit_to_driver(uuid, uuid, text),
 public.close_assessment_cycle(uuid),
 public.create_assessment_cycle(text, date, date),
 public.create_assessment_v2(uuid, text, date, date, date),
 public.delete_assessment_finding(uuid),
 public.delete_assessment_recommendation(uuid),
 public.delete_fleet_asset_document(uuid),
 public.delete_fleet_driver(uuid),
 public.delete_fleet_service_order(uuid),
 public.delete_fleet_unit(uuid),
 public.delete_kpi_evidence_entry(uuid),
 public.delete_kpi_review(uuid, text),
 public.director_approve_kpi(uuid, text),
 public.end_office_vehicle_usage(uuid, numeric, integer, jsonb, jsonb, boolean, numeric, text, jsonb),
 public.finalize_kpi_cycle_review(uuid),
 public.finalize_kpi_period(uuid),
 public.finish_fleet_service_repair(uuid),
 public.get_assessment_detail_v2(uuid),
 public.get_assessment_eligibility(),
 public.get_assessment_recap(uuid),
 public.get_assessment_response_detail(uuid),
 public.get_assessment_workspace(),
 public.get_assessment_workspace_v2(),
 public.get_fleet_inspection_cycle_checklist(integer),
 public.get_fleet_inspection_form(uuid),
 public.get_fleet_inspection_schedule(date, date),
 public.get_fleet_repair_calendar(date, date),
 public.get_fleet_service_cards(),
 public.get_fleet_service_dashboard_monthly(integer),
 public.get_fleet_service_workspace(uuid, date, date),
 public.get_fleet_tire_history(uuid),
 public.get_fleet_tire_workspace(uuid),
 public.get_fleet_workspace(),
 public.get_kpi_attendance_snapshot(uuid, date, date),
 public.get_kpi_evidence_entries(uuid),
 public.get_kpi_governance_workspace(),
 public.get_kpi_operational_workspace(),
 public.get_kpi_period_detail(uuid, uuid),
 public.get_my_fleet_access(),
 public.get_my_kpi_workspace(),
 public.get_office_vehicle_history(boolean, integer, integer),
 public.get_office_vehicle_monthly_recap(integer, integer),
 public.get_office_vehicle_usage_detail(uuid),
 public.get_office_vehicle_usage_detail_batch(integer, integer),
 public.get_office_vehicle_workspace(),
 public.list_employee_active_kpi_items(uuid),
 public.list_fleet_access_grants(),
 public.list_fleet_asset_documents(text, uuid),
 public.list_fleet_damage_types(),
 public.list_fleet_inspection_forms(uuid, date, date, text),
 public.list_fleet_mechanics(text),
 public.list_fleet_repair_time_estimates(),
 public.list_office_vehicle_employee_options(),
 public.manage_final_kpi_review(uuid, text, text),
 public.mark_assessment_response_reviewed(uuid),
 public.open_assessment_cycle(uuid),
 public.open_kpi_operational_period(uuid),
 public.pull_kpi_system_values(uuid),
 public.record_assessment_interview(uuid, jsonb, boolean),
 public.record_office_vehicle_oil_change(uuid, date, numeric, text),
 public.record_service_kpi_evidence(uuid, uuid),
 public.record_tire_event(jsonb),
 public.release_unit_assignment(uuid),
 public.reopen_assessment_response(uuid),
 public.return_kpi_review_to_draft(uuid, text),
 public.save_assessment_answers(uuid, jsonb),
 public.save_assessment_finding(uuid, uuid, uuid, text, text, text, text, text),
 public.save_assessment_interview_v1568(uuid, text, text),
 public.save_assessment_recommendation(uuid, uuid, text, text, uuid, date, text),
 public.save_assessment_scores_v2(uuid, text, jsonb),
 public.save_fleet_asset_document(uuid, jsonb),
 public.save_fleet_driver(uuid, jsonb, jsonb),
 public.save_fleet_inspection_form(uuid, jsonb, jsonb, jsonb, jsonb, jsonb, boolean),
 public.save_fleet_inspection_schedule(uuid, jsonb),
 public.save_fleet_service_order(uuid, jsonb, jsonb, jsonb),
 public.save_fleet_tire(uuid, jsonb),
 public.save_fleet_unit(uuid, jsonb),
 public.save_kpi_employee_realization(uuid, jsonb, boolean, text),
 public.save_kpi_job_profile(uuid, text, text, date, text),
 public.save_kpi_manager_scores(uuid, jsonb, boolean),
 public.save_kpi_target_items(uuid, uuid, jsonb),
 public.save_kpi_template(text, date, text, jsonb),
 public.save_office_vehicle(uuid, text, text, integer, text, text, numeric, integer, text, text, date, text),
 public.set_fleet_access_grant(uuid, boolean),
 public.set_fleet_driver_status(uuid, text),
 public.set_fleet_inspection_period_units(date, uuid[]),
 public.set_fleet_unit_status(uuid, text),
 public.set_kpi_evaluator(uuid, uuid, text, date, boolean, text),
 public.start_fleet_inspection_form(uuid, uuid),
 public.start_fleet_service_repair(uuid),
 public.start_office_vehicle_usage(uuid, text, integer, jsonb, jsonb, uuid, jsonb),
 public.start_repair_from_finding(uuid),
 public.submit_assessment_response(uuid),
 public.submit_kpi_for_approval(uuid),
 public.submit_kpi_review_v3(uuid, uuid, text, text, jsonb),
 public.update_office_vehicle_oil_change(uuid, date, numeric, text)
TO armada_app_dev;
COMMIT;
