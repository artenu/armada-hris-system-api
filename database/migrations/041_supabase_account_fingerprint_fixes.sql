-- Supabase 2026-10-21 (port A): set_master_fingerprint_no upserts on the active-mapping
-- partial unique index; admin_reset_unlinked_account_password (Super Admin resets an active
-- account without an employee link). The reset function is ported as in Supabase and stays
-- without a runtime grant until the accounts slice decides between it and the Node bcrypt path.

-- Ported as explicit post-image definitions taken from the 2026-11-10 Supabase capture
-- (patch-style DO blocks are not replayed). New functions get no runtime grant until a backend
-- slice uses them; replaced functions keep their grants. Data statements of the Supabase
-- migrations are omitted: the M2 merge carries those rows.
-- Applied automatically only to local armada_ass_dev; staging/production need approval.

BEGIN;
DO $$ BEGIN
 IF current_database() NOT IN ('armada_ass_dev','armada_ass_staging') OR current_user<>'postgres'
 OR inet_server_addr() IS NULL OR host(inet_server_addr()) NOT IN ('127.0.0.1','::1')
 THEN RAISE EXCEPTION 'Local armada_ass_dev/postgres required'; END IF;
END $$;

CREATE OR REPLACE FUNCTION public.admin_reset_unlinked_account_password(p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare
  v_app record;
  v_password text;
  v_login_email text;
begin
  if not public.is_super_admin() then
    raise exception 'Hanya Super Admin yang dapat me-reset password akun yang tidak terhubung ke karyawan';
  end if;
  if p_user_id is null then raise exception 'Akun wajib dipilih'; end if;
  if p_user_id = auth.uid() then
    raise exception 'Gunakan menu Ganti Kata Sandi untuk akun Anda sendiri';
  end if;

  select user_id, employee_id, full_name, status into v_app from public.app_users where user_id = p_user_id;
  if not found then raise exception 'Akun tidak ditemukan'; end if;
  if v_app.employee_id is not null then
    raise exception 'Akun ini terhubung ke karyawan; gunakan Reset Password Sementara pada baris karyawan tersebut';
  end if;
  if v_app.status <> 'active' then
    raise exception 'Akun tidak berstatus Aktif; aktifkan dulu sebelum me-reset password';
  end if;

  v_password := 'Armada' || (floor(random()*900000)+100000)::text;

  update auth.users
  set encrypted_password = extensions.crypt(v_password, extensions.gen_salt('bf', 10)),
      email_confirmed_at = coalesce(email_confirmed_at, now()),
      raw_user_meta_data = coalesce(raw_user_meta_data,'{}'::jsonb) || jsonb_build_object('temporary_password', true),
      updated_at = now(),
      banned_until = null
  where id = p_user_id
  returning email into v_login_email;
  if v_login_email is null then raise exception 'Akun login tidak ditemukan'; end if;

  update public.app_users set must_change_password = true, updated_at = now() where user_id = p_user_id;

  insert into public.authorization_audit_log(actor_user_id, action, target_user_id, metadata)
  values (auth.uid(), 'unlinked_account_password_reset', p_user_id, jsonb_build_object('login_email', v_login_email));

  return jsonb_build_object(
    'full_name', coalesce(v_app.full_name, v_login_email),
    'login_email', v_login_email,
    'temporary_password', v_password,
    'is_new_account', false,
    'warning', null
  );
end;
$function$;
REVOKE ALL ON FUNCTION public.admin_reset_unlinked_account_password(uuid) FROM PUBLIC;


CREATE OR REPLACE FUNCTION public.set_master_fingerprint_no(p_employee_id uuid, p_fingerprint_no text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_device uuid; v_code text;
begin
  if not (public.is_super_admin() or public.has_role('function_admin'::public.app_role,'HCGA')) then
    raise exception 'Tidak memiliki akses pemetaan fingerprint';
  end if;
  v_code:=nullif(trim(p_fingerprint_no),'');
  if v_code is null then raise exception 'Nomor fingerprint wajib diisi'; end if;
  select id into v_device from public.attendance_devices where code='ARMADA-MASTER';
  if v_device is null then raise exception 'Master perangkat fingerprint belum tersedia'; end if;
  if exists(select 1 from public.attendance_device_users
            where device_id=v_device and device_user_code=v_code and employee_id<>p_employee_id
              and is_active and valid_until is null) then
    raise exception 'Nomor fingerprint sudah digunakan karyawan lain';
  end if;
  insert into public.attendance_device_users(device_id,employee_id,device_user_code,is_active,valid_until,source_ref)
  values(v_device,p_employee_id,v_code,true,null,'MANUAL IDENTITY LINK')
  on conflict(device_id,employee_id) where (is_active = true and valid_until is null)
  do update set device_user_code=excluded.device_user_code,source_ref=excluded.source_ref,updated_at=now();
end $function$;


COMMIT;
