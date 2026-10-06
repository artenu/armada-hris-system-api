-- Phase 2: Recruitment, HCGA handover/work instructions, Inventory, Training,
-- Travel. Legacy V17.37 workflow bodies stay unchanged; this migration only adds
-- small scoped readers/guards and replaces default PUBLIC execution with
-- explicit runtime grants for the functions called by purpose-built Node routes.
BEGIN;
DO $$ BEGIN
 IF current_database()<>'armada_ass_dev' OR current_user<>'postgres'
 OR inet_server_addr() IS NULL OR host(inet_server_addr()) NOT IN ('127.0.0.1','::1')
 THEN RAISE EXCEPTION 'Local armada_ass_dev/postgres required'; END IF;
END $$;

-- Caller capabilities resolved inside the request's user-context transaction.
CREATE OR REPLACE FUNCTION public.p2_viewer() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('employee_id',public.my_employee_id(),
  'hcga',public.is_super_admin() OR public.has_role('function_admin','HCGA'),
  'director',public.is_director(),'super_admin',public.is_super_admin());
$$;

-- Legacy Recruitment read departments/positions/work locations/employment types
-- (id,name,code) directly; scoped to the same HCGA/director audience.
CREATE OR REPLACE FUNCTION public.p2_reference(p_kind text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE result jsonb;
BEGIN
 IF NOT (public.is_super_admin() OR public.has_role('function_admin','HCGA') OR public.is_director())
 THEN RAISE EXCEPTION 'OPS_FORBIDDEN'; END IF;
 IF p_kind='departments' THEN
  SELECT jsonb_agg(jsonb_build_object('id',id,'name',name,'code',code) ORDER BY name,id) INTO result FROM public.departments;
 ELSIF p_kind='positions' THEN
  SELECT jsonb_agg(jsonb_build_object('id',id,'name',name,'code',code) ORDER BY name,id) INTO result FROM public.positions;
 ELSIF p_kind='work-locations' THEN
  SELECT jsonb_agg(jsonb_build_object('id',id,'name',name,'code',code) ORDER BY name,id) INTO result FROM public.work_locations;
 ELSIF p_kind='employment-types' THEN
  SELECT jsonb_agg(jsonb_build_object('id',id,'name',name,'code',code) ORDER BY name,id) INTO result FROM public.employment_types;
 ELSE RAISE EXCEPTION 'OPS_NOT_FOUND'; END IF;
 RETURN coalesce(result,'[]'::jsonb);
END $$;

-- Indonesian region reference lists (same columns the legacy UI selected).
CREATE OR REPLACE FUNCTION public.p2_region_list(p_level text,p_parent text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE result jsonb;
BEGIN
 IF p_level='provinces' THEN
  SELECT jsonb_agg(jsonb_build_object('code',code,'name',name) ORDER BY name) INTO result FROM public.indonesia_provinces;
 ELSIF p_level='cities' THEN
  SELECT jsonb_agg(jsonb_build_object('code',code,'name',name,'province_code',province_code) ORDER BY name) INTO result
  FROM public.indonesia_cities WHERE province_code=p_parent;
 ELSIF p_level='districts' THEN
  SELECT jsonb_agg(jsonb_build_object('code',code,'name',name,'city_code',city_code) ORDER BY name) INTO result
  FROM public.indonesia_districts WHERE city_code=p_parent;
 ELSIF p_level='villages' THEN
  SELECT jsonb_agg(jsonb_build_object('code',code,'name',name,'district_code',district_code,'postal_code',postal_code) ORDER BY name) INTO result
  FROM public.indonesia_villages WHERE district_code=p_parent;
 ELSE RAISE EXCEPTION 'OPS_NOT_FOUND'; END IF;
 RETURN coalesce(result,'[]'::jsonb);
END $$;

CREATE OR REPLACE FUNCTION public.p2_regions(p_level text,p_parent text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT (public.is_super_admin() OR public.has_role('function_admin','HCGA') OR public.is_director())
 THEN RAISE EXCEPTION 'OPS_FORBIDDEN'; END IF;
 RETURN public.p2_region_list(p_level,p_parent);
END $$;

-- Anonymous candidates may read regions only while holding an open self-fill link.
CREATE OR REPLACE FUNCTION public.p2_public_regions(p_token text,p_level text,p_parent text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.hcga_recruitment_candidate_profiles WHERE self_fill_token=p_token
  AND self_fill_expires_at>=now() AND submitted_at IS NULL) THEN RAISE EXCEPTION 'Tautan tidak valid'; END IF;
 RETURN public.p2_region_list(p_level,p_parent);
END $$;

-- Material download authorization mirrors get_training_workspace (staff) and
-- get_my_training_workspace (visible, non-cancelled, unlocked on session date).
CREATE OR REPLACE FUNCTION public.p2_training_material_file(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE exempt boolean:=public.is_super_admin() OR public.has_role('function_admin','HCGA');
 staff boolean:=exempt OR public.is_director(); r record;
BEGIN
 SELECT m.file_path,m.file_name,m.file_type,m.is_visible_to_employees,s.session_date,s.status INTO r
 FROM public.training_materials m JOIN public.training_sessions s ON s.id=m.session_id WHERE m.id=p_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'OPS_NOT_FOUND'; END IF;
 IF NOT staff THEN
  IF public.my_employee_id() IS NULL OR NOT r.is_visible_to_employees OR r.status='cancelled'
  THEN RAISE EXCEPTION 'OPS_NOT_FOUND'; END IF;
  IF r.session_date>(now() AT TIME ZONE 'Asia/Jakarta')::date THEN RAISE EXCEPTION 'Materi ini masih terkunci'; END IF;
 END IF;
 RETURN jsonb_build_object('file_path',r.file_path,'file_name',r.file_name,'file_type',r.file_type);
END $$;

-- Business-trip file access: owner uploads/views; reviewers (HCGA/director) view.
CREATE OR REPLACE FUNCTION public.p2_travel_trip_access(p_trip uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE result jsonb;
BEGIN
 SELECT jsonb_build_object('owner',t.employee_id=public.my_employee_id(),
  'reviewer',public.is_super_admin() OR public.has_role('function_admin','HCGA') OR public.is_director(),
  'trip_type',t.trip_type,'status',t.status) INTO result FROM public.dinas_trips t WHERE t.id=p_trip;
 IF result IS NULL OR NOT ((result->>'owner')::boolean OR (result->>'reviewer')::boolean)
 THEN RAISE EXCEPTION 'OPS_NOT_FOUND'; END IF;
 RETURN result;
END $$;

-- Default PUBLIC execution is removed from every Phase 2 workflow function and
-- internal number/signature generator. Only functions used by the Node routes
-- are granted back, and only to the runtime role. Unused legacy mutators
-- (online per-assignment tokens, legacy return marker) stay ungranted.
DO $$ DECLARE f record; BEGIN
 FOR f IN SELECT p.oid::regprocedure signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
 WHERE n.nspname='public' AND (p.proname LIKE 'p2\_%' ESCAPE '\' OR p.proname=ANY(ARRAY[
 'add_hcga_recruitment_status','add_hcga_recruitment_test_offline','add_hcga_recruitment_test_online',
 'close_hcga_recruitment_requisition','delete_hcga_recruitment_candidate','delete_hcga_recruitment_test_assignment',
 'finalize_hcga_recruitment_interview','generate_hcga_candidate_self_fill_link','generate_hcga_recruitment_test_session_link',
 'get_hcga_recruitment_workspace','issue_hcga_recruitment_interview_letter','issue_hcga_recruitment_offering_letter',
 'list_hcga_employee_options','recruit_hcga_candidate_as_employee','respond_hcga_recruitment_offering_letter',
 'save_hcga_recruitment_candidate','save_hcga_recruitment_candidate_profile','save_hcga_recruitment_interview',
 'save_hcga_recruitment_interview_score','save_hcga_recruitment_requisition','set_hcga_recruitment_document_status',
 'set_hcga_recruitment_test_conclusion','verify_hcga_recruitment_requisition','score_hcga_recruitment_test',
 'get_candidate_self_fill_form','submit_candidate_self_fill','get_candidate_test_form','submit_candidate_test_assignment',
 'get_candidate_test_session','get_candidate_test_session_module','submit_candidate_test_session_module',
 'next_hcga_letter_number','next_hcga_offering_letter_number',
 'get_hcga_handover_notes_workspace','get_my_handover_notes_workspace','save_handover_note_draft','finalize_handover_note',
 'cancel_handover_note','delete_handover_note','generate_handover_note_number',
 'get_hcga_work_workspace','save_hcga_work_instruction','add_hcga_work_status','delete_hcga_work_instruction',
 'get_my_inventory_workspace','hcga_assign_inventory_asset','hcga_cancel_inventory_assignment',
 'hcga_create_and_assign_inventory_asset','hcga_delete_inventory_asset','hcga_mark_inventory_written_off',
 'hcga_mark_inventory_returned','hcga_process_inventory_return','hcga_register_inventory_asset','hcga_update_inventory_asset',
 'issue_employee_inventory_receipt','verify_my_inventory_item','hcga_validate_inventory_fields','resolve_inventory_hcga_signer',
 'generate_inventory_asset_tag','generate_employee_inventory_receipt_number','generate_employee_inventory_return_receipt_number',
 'get_my_training_workspace','get_training_workspace','get_training_session_detail','save_training_session',
 'delete_training_session','list_training_employee_options','add_training_participants','remove_training_participant',
 'update_training_attendance','record_training_material','delete_training_material','toggle_training_material_visibility',
 'save_business_trip','get_my_business_trips','get_business_trip_workspace','decide_business_trip','request_cash_advance',
 'decide_cash_advance','submit_reimbursement','decide_reimbursement','approve_entertain_reimbursement',
 'submit_business_trip_meeting','submit_business_trip_report']))
 LOOP EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC',f.signature); END LOOP;
END $$;

GRANT EXECUTE ON FUNCTION
 public.p2_viewer(),public.p2_reference(text),public.p2_regions(text,text),public.p2_public_regions(text,text,text),
 public.p2_training_material_file(uuid),public.p2_travel_trip_access(uuid),
 -- Recruitment (latest overloads only)
 public.get_hcga_recruitment_workspace(),public.list_hcga_employee_options(),
 public.save_hcga_recruitment_requisition(uuid,uuid,text,uuid,integer,date,text,text,text,uuid,text,numeric,numeric,text,text,text,text,text,text),
 public.verify_hcga_recruitment_requisition(uuid),public.close_hcga_recruitment_requisition(uuid,text),
 public.save_hcga_recruitment_candidate(uuid,text,text,uuid,text,date,text,text,uuid,text,date,text),
 public.delete_hcga_recruitment_candidate(uuid),public.add_hcga_recruitment_status(uuid,text,date,text),
 public.save_hcga_recruitment_candidate_profile(uuid,text,date,text,text,text,text,jsonb,jsonb,jsonb,jsonb,jsonb,text,text,text,text,text,text,text,text,text,numeric,text,text,text,text,text,text,text,text,text,text,text,text,boolean,boolean,boolean,boolean,text,text,text),
 public.generate_hcga_candidate_self_fill_link(uuid),public.generate_hcga_recruitment_test_session_link(uuid),
 public.add_hcga_recruitment_test_offline(uuid,text,text,date,text),public.delete_hcga_recruitment_test_assignment(uuid),
 public.set_hcga_recruitment_test_conclusion(uuid,text,text),public.set_hcga_recruitment_document_status(uuid,text,text),
 public.save_hcga_recruitment_interview(uuid,uuid,date,uuid,uuid),public.save_hcga_recruitment_interview_score(uuid,integer,text),
 public.finalize_hcga_recruitment_interview(uuid,text,text),
 public.issue_hcga_recruitment_interview_letter(uuid,text,timestamptz,text,text,text,jsonb,uuid),
 public.issue_hcga_recruitment_offering_letter(uuid,text,uuid,text,text,numeric,text,date,text,timestamptz,text,uuid,jsonb,numeric,text),
 public.respond_hcga_recruitment_offering_letter(uuid,text),
 public.recruit_hcga_candidate_as_employee(uuid,text,uuid,uuid,uuid,text,date,text),
 -- Public candidate links (token-scoped inside each function)
 public.get_candidate_self_fill_form(text),
 public.submit_candidate_self_fill(text,text,date,text,text,text,text,jsonb,jsonb,jsonb,jsonb,jsonb,text,text,text,text,text,text,text,text,text,numeric,text,text,text,boolean,text,text,text,text,text,text,text,text,text,boolean,boolean,boolean,boolean,text,text,text),
 public.get_candidate_test_session(text),public.get_candidate_test_session_module(text,text),
 public.submit_candidate_test_session_module(text,text,jsonb),
 -- HCGA handover notes / work instructions
 public.get_hcga_handover_notes_workspace(),public.get_my_handover_notes_workspace(),
 public.save_handover_note_draft(uuid,text,date,uuid,text,text,uuid,text,text,jsonb),public.finalize_handover_note(uuid),
 public.cancel_handover_note(uuid,text),public.delete_handover_note(uuid),
 public.get_hcga_work_workspace(),public.save_hcga_work_instruction(uuid,date,text,text,uuid,date,uuid,text,date,text),
 public.add_hcga_work_status(uuid,text,date,text),public.delete_hcga_work_instruction(uuid),
 -- Inventory
 public.get_my_inventory_workspace(),public.hcga_assign_inventory_asset(uuid,uuid),public.hcga_cancel_inventory_assignment(uuid),
 public.hcga_create_and_assign_inventory_asset(uuid,text,text,text,text,text,text,text,text,text),
 public.hcga_delete_inventory_asset(uuid),public.hcga_mark_inventory_written_off(uuid,text,numeric),
 public.hcga_process_inventory_return(uuid,text,text,uuid),
 public.hcga_register_inventory_asset(text,text,text,text,text,text,text,text,uuid),
 public.hcga_update_inventory_asset(uuid,text,text,text,text,text,text,text,text,text),
 public.issue_employee_inventory_receipt(uuid),public.verify_my_inventory_item(uuid,text,text),
 -- Training
 public.get_my_training_workspace(),public.get_training_workspace(),public.get_training_session_detail(uuid),
 public.save_training_session(uuid,uuid,text,text,text,date,time,time,text,text,text,text),public.delete_training_session(uuid),
 public.list_training_employee_options(),public.add_training_participants(uuid,uuid[]),public.remove_training_participant(uuid),
 public.update_training_attendance(uuid,text),public.record_training_material(uuid,text,text,text,bigint),
 public.delete_training_material(uuid),public.toggle_training_material_visibility(uuid,boolean),
 -- Travel / Dinas
 public.save_business_trip(jsonb),public.get_my_business_trips(),public.get_business_trip_workspace(),
 public.decide_business_trip(uuid,text,text,text),public.request_cash_advance(uuid,jsonb),public.decide_cash_advance(uuid,text),
 public.submit_reimbursement(uuid,jsonb),public.decide_reimbursement(uuid,text),public.approve_entertain_reimbursement(uuid),
 public.submit_business_trip_meeting(uuid,jsonb),public.submit_business_trip_report(uuid,jsonb)
TO armada_app_dev;
COMMIT;
