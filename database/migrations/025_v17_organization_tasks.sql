-- V17 "Organisasi" master and "Penugasan" (employee tasks + reporting lines).
-- V17 read the organization tables directly and inserted departments,
-- divisions and positions under RLS policies that allow only Super Admin.
BEGIN;
DO $$ BEGIN
  IF current_database() <> 'armada_ass_dev' OR current_user <> 'postgres' THEN
    RAISE EXCEPTION 'This migration is restricted to local armada_ass_dev as postgres';
  END IF;
END $$;

-- Same columns V17 OrganizationMaster selected; menu shown to Super Admin and
-- Director, and HCGA already reads these references in Employee Master.
CREATE OR REPLACE FUNCTION public.api_organization_master() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $function$
BEGIN
  IF NOT (public.is_super_admin() OR public.is_director() OR public.has_role('function_admin'::public.app_role,'HCGA')) THEN
    RAISE EXCEPTION 'Tidak memiliki akses master organisasi';
  END IF;
  RETURN jsonb_build_object(
    'companies', coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'code',code,'name',name,'is_active',is_active) ORDER BY code) FROM public.companies), '[]'::jsonb),
    'departments', coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'company_id',company_id,'code',code,'name',name,'is_active',is_active) ORDER BY code) FROM public.departments), '[]'::jsonb),
    'divisions', coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'department_id',department_id,'code',code,'name',name,'is_active',is_active) ORDER BY code) FROM public.divisions), '[]'::jsonb),
    'positions', coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'division_id',division_id,'grade_id',grade_id,'code',code,'name',name,'is_active',is_active) ORDER BY code) FROM public.positions), '[]'::jsonb),
    'grades', coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'code',code,'name',name) ORDER BY rank) FROM public.grades), '[]'::jsonb)
  );
END $function$;

-- Equivalent of the V17 insert: same values (upper-cased code, trimmed name,
-- is_active) and the same Super Admin rule the RLS policies enforced.
CREATE OR REPLACE FUNCTION public.api_create_organization_unit(p_kind text, p_parent_id uuid, p_code text, p_name text, p_grade_id uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $function$
DECLARE v_id uuid; v_code text := upper(trim(coalesce(p_code,''))); v_name text := trim(coalesce(p_name,''));
BEGIN
  IF NOT public.is_super_admin() THEN RAISE EXCEPTION 'Hanya Super Admin yang dapat menambah master organisasi'; END IF;
  IF v_code = '' OR v_name = '' OR p_parent_id IS NULL THEN RAISE EXCEPTION 'Induk, kode, dan nama wajib diisi'; END IF;
  IF p_kind = 'department' THEN
    INSERT INTO public.departments(company_id, code, name, is_active) VALUES (p_parent_id, v_code, v_name, true) RETURNING id INTO v_id;
  ELSIF p_kind = 'division' THEN
    INSERT INTO public.divisions(department_id, code, name, is_active) VALUES (p_parent_id, v_code, v_name, true) RETURNING id INTO v_id;
  ELSIF p_kind = 'position' THEN
    INSERT INTO public.positions(division_id, grade_id, code, name, is_active) VALUES (p_parent_id, p_grade_id, v_code, v_name, true) RETURNING id INTO v_id;
  ELSE RAISE EXCEPTION 'Jenis master organisasi tidak valid';
  END IF;
  RETURN v_id;
END $function$;

REVOKE ALL ON FUNCTION public.api_organization_master(), public.api_create_organization_unit(text,uuid,text,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.api_organization_master(), public.api_create_organization_unit(text,uuid,text,text,uuid) TO armada_app_dev;

-- Audited V17 functions; each scopes by my_employee_id() or checks HCGA/Super Admin.
GRANT EXECUTE ON FUNCTION public.get_my_task_workspace(), public.create_employee_task(uuid,text,text,text,timestamptz),
  public.update_my_task(uuid,text,integer,text), public.review_employee_task(uuid,boolean,text),
  public.approve_cross_division_task(uuid,boolean,text), public.set_employee_manager(uuid,uuid,date) TO armada_app_dev;
COMMIT;
