-- Narrow, read-only grants for the HCGA Employee Master detail view.
-- Node authorization and the user-context transaction are required; no
-- payroll, bank, tax, or BPJS column is granted here.
BEGIN;
DO $$ BEGIN
  IF current_database() <> 'armada_ass_dev' OR current_user <> 'postgres' THEN
    RAISE EXCEPTION 'This migration is restricted to local armada_ass_dev as postgres';
  END IF;
END $$;

GRANT SELECT (id, employee_no, full_name, status, join_date, inactive_date,
  work_email, personal_email, mobile_phone, birth_place, birth_date, gender,
  marital_status, id_number, emergency_contact_name, emergency_contact_phone,
  employment_relationship, lifecycle_status, probation_start, probation_end,
  permanent_date, separation_effective_date, company_id, company,
  department, division, position_id, position, grade, work_location_id,
  work_location, employment_type_id, employment_type, education_level)
ON public.employee_directory TO armada_app_dev;

GRANT SELECT (employee_id, address_type, street_address, province_code,
  city_code, district_code, village_code, postal_code)
ON public.employee_addresses TO armada_app_dev;

-- Preserve PTKP under a row lock without exposing that column to the runtime
-- role or the frontend. The audited V17 function still owns all update rules.
REVOKE SELECT (ptkp_code) ON public.employees FROM armada_app_dev;
CREATE OR REPLACE FUNCTION public.api_update_employee_profile_nonfinancial(
  p_employee_id uuid, p_full_name text, p_position_id uuid,
  p_work_location_id uuid, p_employment_type_id uuid, p_join_date date,
  p_work_email text, p_status public.employee_status,
  p_inactive_date date, p_note text
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public AS $function$
DECLARE v_ptkp text;
BEGIN
  IF NOT (public.is_super_admin() OR public.has_role('function_admin'::public.app_role,'HCGA')) THEN
    RAISE EXCEPTION 'Tidak memiliki akses perubahan karyawan';
  END IF;
  SELECT ptkp_code INTO v_ptkp FROM public.employees
  WHERE id = p_employee_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Karyawan tidak ditemukan'; END IF;
  PERFORM public.update_employee_profile(
    p_employee_id,p_full_name,p_position_id,p_work_location_id,
    p_employment_type_id,v_ptkp,p_join_date,p_work_email,
    p_status,p_inactive_date,p_note
  );
END $function$;
REVOKE ALL ON FUNCTION public.api_update_employee_profile_nonfinancial(
  uuid,text,uuid,uuid,uuid,date,text,public.employee_status,date,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.api_update_employee_profile_nonfinancial(
  uuid,text,uuid,uuid,uuid,date,text,public.employee_status,date,text) TO armada_app_dev;

-- Existing V17 attendance summary function repeats HCGA/Director role checks.
GRANT EXECUTE ON FUNCTION public.get_attendance_dashboard_detail(date,date) TO armada_app_dev;

COMMIT;
