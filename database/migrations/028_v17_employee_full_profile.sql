-- V17 HCGA "Profil Karyawan" (EmployeeProfileEditor). This authorized HCGA
-- workflow edits biodata including tax, BPJS and bank identity fields, which
-- the general Employee list/detail contracts deliberately exclude. The read is
-- HCGA-only; saves use the audited V17 functions (one transaction for profile
-- + both addresses, or the V17 deactivation path).
BEGIN;
DO $$ BEGIN
  IF current_database() <> 'armada_ass_dev' OR current_user <> 'postgres' THEN
    RAISE EXCEPTION 'This migration is restricted to local armada_ass_dev as postgres';
  END IF;
END $$;

-- Same row V17 read from employee_directory (no compensation amounts) plus the
-- KTP/domicile rows its StructuredAddressEditor loaded.
CREATE OR REPLACE FUNCTION public.api_employee_full_profile(p_employee_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $function$
DECLARE v_profile jsonb;
BEGIN
  IF NOT (public.is_super_admin() OR public.has_role('function_admin'::public.app_role,'HCGA')) THEN
    RAISE EXCEPTION 'Tidak memiliki akses profil lengkap karyawan';
  END IF;
  SELECT to_jsonb(d) INTO v_profile FROM public.employee_directory d WHERE d.id = p_employee_id;
  IF v_profile IS NULL THEN RAISE EXCEPTION 'Karyawan tidak ditemukan'; END IF;
  RETURN jsonb_build_object('profile', v_profile,
    'addresses', coalesce((SELECT jsonb_agg(jsonb_build_object('address_type',a.address_type,'street_address',a.street_address,
      'province_code',a.province_code,'city_code',a.city_code,'district_code',a.district_code,'village_code',a.village_code,
      'postal_code',a.postal_code,'same_as_ktp',a.same_as_ktp) ORDER BY a.address_type DESC)
      FROM public.employee_addresses a WHERE a.employee_id = p_employee_id), '[]'::jsonb));
END $function$;

-- V17 uploaded <employee>/profile-<ms>.<ext> and updated employees directly as HCGA.
CREATE OR REPLACE FUNCTION public.api_set_employee_photo_path(p_employee_id uuid, p_path text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $function$
BEGIN
  IF NOT (public.is_super_admin() OR public.has_role('function_admin'::public.app_role,'HCGA')) THEN
    RAISE EXCEPTION 'Tidak memiliki akses foto karyawan';
  END IF;
  IF p_path IS NULL OR p_path !~ ('^' || p_employee_id::text || '/profile-[0-9]+\.(jpg|jpeg|png|webp)$') THEN
    RAISE EXCEPTION 'Lokasi foto tidak valid';
  END IF;
  UPDATE public.employees SET profile_photo_path = p_path, updated_at = now() WHERE id = p_employee_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Karyawan tidak ditemukan'; END IF;
  RETURN p_path;
END $function$;

REVOKE ALL ON FUNCTION public.api_employee_full_profile(uuid), public.api_set_employee_photo_path(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.api_employee_full_profile(uuid), public.api_set_employee_photo_path(uuid,text) TO armada_app_dev;
-- Audited V17 functions; each checks HCGA (assessment_is_hcga for the exclusion).
GRANT EXECUTE ON FUNCTION public.save_employee_profile_bundle(uuid,jsonb,jsonb,jsonb), public.save_employee_full_profile(uuid,jsonb),
  public.set_employee_hr_program_exclusion(uuid,boolean,text) TO armada_app_dev;
COMMIT;
