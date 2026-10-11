-- Atomic compatibility for V17 Employee Master create + lifecycle fields.
-- The legacy UI previously performed these writes in separate browser calls.
BEGIN;
DO $$ BEGIN
  IF current_database() <> 'armada_ass_dev' OR current_user <> 'postgres' THEN
    RAISE EXCEPTION 'This migration is restricted to local armada_ass_dev as postgres';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.api_create_employee_lifecycle(
  p_employee_no text,p_full_name text,p_position_id uuid,p_work_location_id uuid,
  p_employment_type_id uuid,p_ptkp_code text,p_join_date date,p_work_email text,
  p_relationship text,p_probation_end date,p_contract_start date,p_contract_end date,
  p_contract_no text,p_education text
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $function$
DECLARE v_id uuid; v_join date := coalesce(p_join_date,current_date);
BEGIN
  IF NOT (public.is_super_admin() OR public.has_role('function_admin'::public.app_role,'HCGA')) THEN
    RAISE EXCEPTION 'Tidak memiliki akses untuk menambah karyawan';
  END IF;
  IF p_relationship NOT IN ('pkwtt','pkwt') OR
    (p_relationship='pkwtt' AND (p_probation_end IS NULL OR p_probation_end < v_join)) OR
    (p_relationship='pkwt' AND (p_contract_start IS NULL OR p_contract_end IS NULL OR p_contract_end < p_contract_start)) THEN
    RAISE EXCEPTION 'Data hubungan kerja tidak valid';
  END IF;
  IF p_education IS NOT NULL AND p_education NOT IN ('SD','SMP','SMA/SMK','D1','D2','D3','D4','S1','S2','S3') THEN
    RAISE EXCEPTION 'Pendidikan tidak valid';
  END IF;
  v_id := public.create_employee(p_employee_no,p_full_name,p_position_id,p_work_location_id,
    p_employment_type_id,p_ptkp_code,p_join_date,p_work_email);
  UPDATE public.employees SET employment_relationship=p_relationship,
    lifecycle_status=CASE WHEN p_relationship='pkwtt' THEN 'probation' ELSE 'contract_active' END,
    probation_start=CASE WHEN p_relationship='pkwtt' THEN v_join END,
    probation_end=CASE WHEN p_relationship='pkwtt' THEN p_probation_end END,
    contract_start=CASE WHEN p_relationship='pkwt' THEN p_contract_start END,
    contract_end=CASE WHEN p_relationship='pkwt' THEN p_contract_end END,
    education_level=p_education WHERE id=v_id;
  IF p_relationship='pkwt' THEN
    INSERT INTO public.employee_contracts(employee_id,sequence_no,contract_no,start_date,end_date,status)
    VALUES(v_id,1,nullif(trim(p_contract_no),''),p_contract_start,p_contract_end,'active');
  END IF;
  RETURN v_id;
END $function$;
REVOKE ALL ON FUNCTION public.api_create_employee_lifecycle(text,text,uuid,uuid,uuid,text,date,text,text,date,date,date,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.api_create_employee_lifecycle(text,text,uuid,uuid,uuid,text,date,text,text,date,date,date,text,text) TO armada_app_dev;

CREATE OR REPLACE FUNCTION public.api_set_employee_education(p_employee_id uuid,p_education text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $function$
DECLARE v_old text;
BEGIN
  IF NOT (public.is_super_admin() OR public.has_role('function_admin'::public.app_role,'HCGA')) THEN
    RAISE EXCEPTION 'Tidak memiliki akses perubahan karyawan';
  END IF;
  IF p_education IS NOT NULL AND p_education NOT IN ('SD','SMP','SMA/SMK','D1','D2','D3','D4','S1','S2','S3') THEN
    RAISE EXCEPTION 'Pendidikan tidak valid';
  END IF;
  SELECT education_level INTO v_old FROM public.employees WHERE id=p_employee_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Karyawan tidak ditemukan'; END IF;
  IF v_old IS DISTINCT FROM p_education THEN
    UPDATE public.employees SET education_level=p_education,updated_at=now() WHERE id=p_employee_id;
    INSERT INTO public.employee_change_history(employee_id,changed_by,change_type,old_data,new_data,note)
    VALUES(p_employee_id,auth.uid(),'profile_update',jsonb_build_object('education_level',v_old),
      jsonb_build_object('education_level',p_education),'Perubahan pendidikan melalui Employee Master');
  END IF;
END $function$;
REVOKE ALL ON FUNCTION public.api_set_employee_education(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.api_set_employee_education(uuid,text) TO armada_app_dev;
COMMIT;
