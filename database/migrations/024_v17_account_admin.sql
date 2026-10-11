-- V17 "Akun" (Super Admin account management) on standalone auth.
--
-- Supabase fired public.sync_auth_user() from a trigger on auth.users; the
-- function was restored but the trigger lived in the Supabase-owned schema
-- and was not. Without it, V17's admin_set_employee_password() creates an
-- auth.users row with no app_users row. Restore the same trigger for inserts
-- and for the email/confirmation columns the function synchronizes; password
-- updates do not fire it.
BEGIN;
DO $$ BEGIN
  IF current_database() <> 'armada_ass_dev' OR current_user <> 'postgres' THEN
    RAISE EXCEPTION 'This migration is restricted to local armada_ass_dev as postgres';
  END IF;
END $$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created AFTER INSERT OR UPDATE OF email, email_confirmed_at ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.sync_auth_user();

-- V17 admin_set_employee_password() unchanged except its new-account INSERT:
-- the standalone auth.users compatibility table has no Supabase token,
-- instance, audience or SSO columns, so only the columns it keeps are written.
CREATE OR REPLACE FUNCTION public.admin_set_employee_password(p_employee_id uuid, p_new_password text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare
  v_emp record;
  v_target_user uuid;
  v_password text;
  v_login_email text;
  v_is_new boolean := false;
  v_warning text := null;
begin
  if not (public.is_super_admin() or public.has_role('function_admin'::public.app_role,'HCGA')) then
    raise exception 'Hanya Super Admin atau HCGA yang dapat mengatur password karyawan';
  end if;

  select id, full_name, employee_no, work_email, status into v_emp
  from public.employees where id = p_employee_id;
  if not found then raise exception 'Karyawan tidak ditemukan'; end if;
  if v_emp.status <> 'active' then raise exception 'Karyawan tidak berstatus aktif'; end if;

  if p_new_password is not null and length(trim(p_new_password)) > 0 and length(trim(p_new_password)) < 6 then
    raise exception 'Password minimal 6 karakter';
  end if;

  select user_id into v_target_user from public.app_users where employee_id = p_employee_id limit 1;

  v_password := coalesce(nullif(trim(p_new_password), ''), 'Armada' || (floor(random()*900000)+100000)::text);

  if v_target_user is not null then
    update auth.users
    set encrypted_password = extensions.crypt(v_password, extensions.gen_salt('bf', 10)),
        email_confirmed_at = coalesce(email_confirmed_at, now()),
        raw_user_meta_data = coalesce(raw_user_meta_data,'{}'::jsonb) || jsonb_build_object('temporary_password', true),
        updated_at = now(),
        banned_until = null
    where id = v_target_user;

    update public.app_users
    set must_change_password = true, status = 'active', updated_at = now()
    where user_id = v_target_user;

    select email into v_login_email from auth.users where id = v_target_user;
  else
    v_target_user := gen_random_uuid();
    if v_emp.work_email is not null and trim(v_emp.work_email) <> '' then
      v_login_email := lower(trim(v_emp.work_email));
    else
      v_login_email := lower(v_emp.employee_no) || '@auth.ass.armada.internal';
      v_warning := 'Karyawan tidak memiliki email kerja terdaftar. Akun dibuat dengan alamat login internal; fitur "Lupa Kata Sandi" tidak akan berfungsi untuk akun ini.';
    end if;

    if exists(select 1 from auth.users where lower(email) = v_login_email) then
      raise exception 'Email % sudah dipakai akun lain', v_login_email;
    end if;

    insert into auth.users(
      id, email, encrypted_password,
      email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
      is_anonymous, created_at, updated_at
    ) values (
      v_target_user,
      v_login_email, extensions.crypt(v_password, extensions.gen_salt('bf', 10)),
      now(), jsonb_build_object('provider','email','providers',jsonb_build_array('email')),
      jsonb_build_object('username', split_part(v_login_email,'@',1), 'full_name', v_emp.full_name, 'email_verified', true, 'temporary_password', true),
      false, now(), now()
    );

    update public.app_users
    set employee_id = p_employee_id, status = 'active', must_change_password = true, updated_at = now()
    where user_id = v_target_user;

    insert into public.user_roles(user_id, role, granted_by)
    values (v_target_user, 'employee', auth.uid())
    on conflict do nothing;

    v_is_new := true;
  end if;

  return jsonb_build_object(
    'employee_id', p_employee_id,
    'full_name', v_emp.full_name,
    'employee_no', v_emp.employee_no,
    'login_email', v_login_email,
    'temporary_password', v_password,
    'is_new_account', v_is_new,
    'warning', v_warning
  );
end;
$function$;

-- V17 read account_identity_directory and employee_directory directly. The
-- projection omits the personal email the V17 screen never displayed.
CREATE OR REPLACE FUNCTION public.api_account_directory() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $function$
BEGIN
  IF NOT public.is_super_admin() THEN RAISE EXCEPTION 'Hanya Super Admin yang dapat mengelola akun'; END IF;
  RETURN jsonb_build_object(
    'accounts', coalesce((SELECT jsonb_agg(jsonb_build_object('user_id',a.user_id,'email',a.email,'full_name',a.full_name,
      'status',a.status,'last_seen_at',a.last_seen_at,'created_at',a.created_at,'employee_no',a.employee_no,
      'employee_name',a.employee_name,'roles',a.roles,'employee_id',a.employee_id,'fingerprint_no',a.fingerprint_no,
      'biodata_work_email',a.biodata_work_email) ORDER BY a.employee_name NULLS FIRST, a.full_name)
      FROM public.account_identity_directory a), '[]'::jsonb),
    'employees', coalesce((SELECT jsonb_agg(jsonb_build_object('id',d.id,'employee_no',d.employee_no,'full_name',d.full_name,
      'status',d.status,'work_email',d.work_email) ORDER BY d.employee_no) FROM public.employee_directory d), '[]'::jsonb)
  );
END $function$;

-- Replaces V17 supabase.auth.signUp() + email activation, which do not exist
-- standalone: the account is created through V17's own admin_set_employee_password()
-- with the temporary password chosen by the Super Admin, must_change_password is
-- set, then the V17 role assignment follows exactly as the V17 screen did.
CREATE OR REPLACE FUNCTION public.api_create_employee_account(p_employee_id uuid, p_role text, p_password text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $function$
DECLARE v_employee record; v_result jsonb; v_user uuid;
BEGIN
  IF NOT public.is_super_admin() THEN RAISE EXCEPTION 'Hanya Super Admin yang dapat membuat akun'; END IF;
  IF p_role NOT IN ('employee','function_admin','director') THEN RAISE EXCEPTION 'Peran akses tidak valid'; END IF;
  IF length(coalesce(p_password,'')) < 8 THEN RAISE EXCEPTION 'Kata sandi sementara minimal 8 karakter.'; END IF;
  SELECT id, work_email, status INTO v_employee FROM public.employees WHERE id = p_employee_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Karyawan tidak ditemukan'; END IF;
  IF nullif(trim(v_employee.work_email),'') IS NULL THEN
    RAISE EXCEPTION 'Karyawan harus memiliki email kerja sebelum akun dibuat.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.app_users WHERE employee_id = p_employee_id) THEN
    RAISE EXCEPTION 'Karyawan sudah terhubung ke akun lain';
  END IF;
  v_result := public.admin_set_employee_password(p_employee_id, p_password);
  SELECT user_id INTO v_user FROM public.app_users WHERE employee_id = p_employee_id;
  IF v_user IS NULL THEN RAISE EXCEPTION 'Akun belum dapat dibuat.'; END IF;
  -- V17 called set_user_access_role() in a later request. In one transaction its
  -- valid_until=now() would equal valid_from, so the employee role created in
  -- this transaction is replaced with the same row set_user_access_role() inserts.
  IF p_role <> 'employee' THEN
    DELETE FROM public.user_roles WHERE user_id = v_user AND role = 'employee' AND valid_until IS NULL AND valid_from = now();
    INSERT INTO public.user_roles(user_id, role, function_code, granted_by)
    VALUES (v_user, 'function_admin', CASE WHEN p_role = 'director' THEN 'DIRECTOR' ELSE 'HCGA' END, auth.uid());
  END IF;
  RETURN jsonb_build_object('user_id', v_user, 'login_email', v_result->>'login_email',
    'full_name', v_result->>'full_name', 'warning', v_result->>'warning');
END $function$;

REVOKE ALL ON FUNCTION public.api_account_directory(), public.api_create_employee_account(uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.api_account_directory(), public.api_create_employee_account(uuid,text,text) TO armada_app_dev;
-- Audited V17 functions; each checks Super Admin (or HCGA where V17 allowed it).
GRANT EXECUTE ON FUNCTION public.link_account_to_employee(uuid,uuid), public.set_account_status(uuid,public.account_status),
  public.set_user_access_role(uuid,public.app_role,text), public.set_master_fingerprint_no(uuid,text),
  public.admin_set_account_email(uuid,text), public.admin_set_employee_password(uuid,text) TO armada_app_dev;
COMMIT;
