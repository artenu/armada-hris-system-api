-- Read only the authenticated employee's V17 profile draft fields.
BEGIN;
DO $$ BEGIN
  IF current_database() <> 'armada_ass_dev' OR current_user <> 'postgres' THEN
    RAISE EXCEPTION 'This migration is restricted to local armada_ass_dev as postgres';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.api_get_my_profile_edit() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $function$
DECLARE v_employee uuid; v_result jsonb;
BEGIN
  v_employee := public.my_employee_id();
  IF v_employee IS NULL THEN RAISE EXCEPTION 'Akun belum terhubung ke master karyawan'; END IF;
  SELECT jsonb_build_object(
    'status', coalesce(s.status, 'draft'),
    'missing_fields', coalesce(s.missing_fields, '[]'::jsonb),
    'verification_note', s.verification_note,
    'employee', jsonb_build_object(
      'personal_email', e.personal_email, 'mobile_phone', e.mobile_phone,
      'birth_place', e.birth_place, 'birth_date', e.birth_date,
      'gender', e.gender, 'marital_status', e.marital_status,
      'id_number', e.id_number, 'npwp_number', e.npwp_number,
      'bpjs_health', e.bpjs_health, 'bpjs_employment', e.bpjs_employment,
      'bank_name', e.bank_name, 'bank_account_no', e.bank_account_no,
      'bank_account_name', e.bank_account_name, 'address', e.address,
      'emergency_contact_name', e.emergency_contact_name,
      'emergency_contact_phone', e.emergency_contact_phone),
    'addresses', coalesce((SELECT jsonb_agg(jsonb_build_object(
      'address_type', a.address_type, 'street_address', a.street_address,
      'province_code', a.province_code, 'city_code', a.city_code,
      'district_code', a.district_code, 'village_code', a.village_code,
      'postal_code', a.postal_code, 'same_as_ktp', a.same_as_ktp)
      ORDER BY a.address_type) FROM public.employee_addresses a
      WHERE a.employee_id = v_employee), '[]'::jsonb)
  ) INTO v_result
  FROM public.employees e LEFT JOIN public.employee_profile_status s ON s.employee_id = e.id
  WHERE e.id = v_employee;
  RETURN v_result;
END $function$;
REVOKE ALL ON FUNCTION public.api_get_my_profile_edit() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.api_get_my_profile_edit() TO armada_app_dev;

GRANT SELECT (code, name, is_active) ON public.indonesia_provinces TO armada_app_dev;
GRANT SELECT (code, province_code, name, is_active) ON public.indonesia_cities TO armada_app_dev;
GRANT SELECT (code, city_code, name, is_active) ON public.indonesia_districts TO armada_app_dev;
GRANT SELECT (code, district_code, name, postal_code, is_active) ON public.indonesia_villages TO armada_app_dev;
COMMIT;
