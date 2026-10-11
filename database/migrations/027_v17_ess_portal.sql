-- V17 ESS portal remainder: notifications, portal preferences and greeting
-- name, birthdays, own profile photo, and employee chat. Every V17 function
-- scopes by auth.uid()/my_employee_id(); grants are made explicit here.
BEGIN;
DO $$ BEGIN
  IF current_database() <> 'armada_ass_dev' OR current_user <> 'postgres' THEN
    RAISE EXCEPTION 'This migration is restricted to local armada_ass_dev as postgres';
  END IF;
END $$;

-- V17 stored the dashboard greeting with supabase.auth.updateUser({data:{preferred_name}}),
-- i.e. auth.users.raw_user_meta_data.preferred_name of the signed-in user.
CREATE OR REPLACE FUNCTION public.api_my_portal_settings() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $function$
DECLARE v_name text;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sesi karyawan tidak ditemukan'; END IF;
  SELECT nullif(raw_user_meta_data->>'preferred_name','') INTO v_name FROM auth.users WHERE id = auth.uid();
  RETURN jsonb_build_object('preferences', public.get_my_ess_preferences(), 'preferred_name', v_name);
END $function$;

CREATE OR REPLACE FUNCTION public.api_set_my_preferred_name(p_preferred_name text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $function$
DECLARE v_name text := left(regexp_replace(trim(coalesce(p_preferred_name,'')), '\s+', ' ', 'g'), 40);
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sesi karyawan tidak ditemukan'; END IF;
  IF v_name = '' THEN RAISE EXCEPTION 'Nama sapaan tidak boleh kosong.'; END IF;
  UPDATE auth.users SET raw_user_meta_data = coalesce(raw_user_meta_data,'{}'::jsonb) || jsonb_build_object('preferred_name', v_name),
    updated_at = now() WHERE id = auth.uid();
  RETURN v_name;
END $function$;

-- Photo object paths for signed links (V17 created signed URLs from these).
CREATE OR REPLACE FUNCTION public.api_my_profile_photo_path() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $function$
  SELECT e.profile_photo_path FROM public.employees e WHERE e.id = public.my_employee_id()
$function$;
CREATE OR REPLACE FUNCTION public.api_employee_photo_path(p_employee_id uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $function$
DECLARE v_path text;
BEGIN
  IF NOT (public.is_super_admin() OR public.has_role('function_admin'::public.app_role,'HCGA')) THEN
    RAISE EXCEPTION 'Tidak memiliki akses foto karyawan';
  END IF;
  SELECT profile_photo_path INTO v_path FROM public.employees WHERE id = p_employee_id;
  RETURN v_path;
END $function$;

REVOKE ALL ON FUNCTION public.api_my_portal_settings(), public.api_set_my_preferred_name(text),
  public.api_my_profile_photo_path(), public.api_employee_photo_path(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.api_my_portal_settings(), public.api_set_my_preferred_name(text),
  public.api_my_profile_photo_path(), public.api_employee_photo_path(uuid) TO armada_app_dev;
GRANT EXECUTE ON FUNCTION public.get_my_notifications(), public.mark_my_notifications_read(),
  public.mark_layanan_saya_notifications_read(), public.get_my_ess_preferences(), public.save_my_ess_preferences(text,boolean),
  public.get_employee_birthdays_today(), public.save_my_profile_photo_path(text), public.get_my_chat_coworkers(),
  public.get_my_chat_messages(uuid), public.send_employee_chat(uuid,text), public.mark_my_chat_read(uuid) TO armada_app_dev;
COMMIT;
