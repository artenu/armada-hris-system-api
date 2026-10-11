-- Post-integration closure of three V17 business-decision rows:
--   1. explicit Super Admin account <-> employee linking (no login-time claim),
--   2. Super Admin login email change with session revocation and audit,
--   3. chat presence from an authenticated heartbeat on app_users.last_seen_at.
BEGIN;
DO $$ BEGIN
  IF current_database() <> 'armada_ass_dev' OR current_user <> 'postgres' THEN
    RAISE EXCEPTION 'This migration is restricted to local armada_ass_dev as postgres';
  END IF;
END $$;

-- (1) V17 ran claim_employee_account() on every login, silently linking an
-- unlinked account to the employee with the same work email and activating
-- invited accounts. Standalone login never calls it; remove runtime access so
-- implicit linking cannot be reintroduced by mistake.
REVOKE ALL ON FUNCTION public.claim_employee_account() FROM PUBLIC, armada_app_dev;

-- Explicit link. Reuses link_account_to_employee() (Super Admin, active
-- employee, one account per employee, direct manager present, employee role,
-- audit log) and adds the checks it lacked.
CREATE OR REPLACE FUNCTION public.api_link_account_to_employee(p_user_id uuid, p_employee_id uuid, p_confirm_identity boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $function$
DECLARE v_account record; v_employee record; v_mismatch boolean;
BEGIN
  IF NOT public.is_super_admin() THEN RAISE EXCEPTION 'Hanya Super Admin yang dapat menghubungkan akun'; END IF;
  SELECT user_id, email, status, employee_id INTO v_account FROM public.app_users WHERE user_id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Akun tidak ditemukan'; END IF;
  IF v_account.status IN ('suspended','disabled') THEN
    RAISE EXCEPTION 'Akun berstatus % tidak dapat dihubungkan. Ubah status akun terlebih dahulu.', v_account.status;
  END IF;
  IF v_account.employee_id IS NOT NULL AND v_account.employee_id <> p_employee_id THEN
    RAISE EXCEPTION 'Akun sudah terhubung ke karyawan lain';
  END IF;
  SELECT id, employee_no, full_name, work_email, status INTO v_employee FROM public.employees WHERE id = p_employee_id;
  IF NOT FOUND OR v_employee.status = 'inactive' THEN RAISE EXCEPTION 'Karyawan aktif tidak ditemukan'; END IF;
  v_mismatch := lower(coalesce(v_employee.work_email,'')) IS DISTINCT FROM lower(v_account.email);
  IF v_mismatch AND NOT coalesce(p_confirm_identity, false) THEN
    RAISE EXCEPTION 'Email akun (%) berbeda dengan email kerja karyawan (%). Konfirmasi identitas diperlukan.',
      v_account.email, coalesce(nullif(v_employee.work_email,''), 'belum diisi');
  END IF;
  PERFORM public.link_account_to_employee(p_user_id, p_employee_id);
  INSERT INTO public.authorization_audit_log(actor_user_id, action, target_user_id, metadata)
  VALUES (auth.uid(), 'account_employee_link_verified', p_user_id, jsonb_build_object('employee_id', p_employee_id,
    'employee_no', v_employee.employee_no, 'email_matched', NOT v_mismatch, 'identity_confirmed', v_mismatch, 'previous_status', v_account.status));
  RETURN jsonb_build_object('user_id', p_user_id, 'employee_id', p_employee_id, 'employee_no', v_employee.employee_no,
    'email_matched', NOT v_mismatch, 'status', (SELECT status FROM public.app_users WHERE user_id = p_user_id));
END $function$;

-- (2) Login email change by Super Admin. Format/uniqueness checks stay in V17
-- admin_set_account_email(); the auth.users trigger keeps app_users.email in
-- sync. The employee contact email (employees.work_email) is not changed.
-- Existing refresh sessions of the account are revoked.
CREATE OR REPLACE FUNCTION public.api_change_login_email(p_user_id uuid, p_new_email text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $function$
DECLARE v_result jsonb; v_revoked integer;
BEGIN
  IF NOT public.is_super_admin() THEN RAISE EXCEPTION 'Hanya Super Admin yang dapat mengubah email login'; END IF;
  v_result := public.admin_set_account_email(p_user_id, p_new_email);
  IF lower(v_result->>'old_email') = lower(v_result->>'new_email') THEN
    RETURN v_result || jsonb_build_object('sessions_revoked', 0, 'changed', false);
  END IF;
  UPDATE auth.refresh_sessions SET revoked_at = now(), last_used_at = now() WHERE user_id = p_user_id AND revoked_at IS NULL;
  GET DIAGNOSTICS v_revoked = ROW_COUNT;
  INSERT INTO public.authorization_audit_log(actor_user_id, action, target_user_id, metadata)
  VALUES (auth.uid(), 'account_login_email_change', p_user_id, jsonb_build_object('old_email', v_result->>'old_email',
    'new_email', v_result->>'new_email', 'sessions_revoked', v_revoked));
  RETURN v_result || jsonb_build_object('sessions_revoked', v_revoked, 'changed', true);
END $function$;

-- (3) Presence. Writes at most once per 30 s per account; only the caller's own row.
CREATE OR REPLACE FUNCTION public.api_touch_presence() RETURNS timestamptz
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $function$
DECLARE v_seen timestamptz;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sesi karyawan tidak ditemukan'; END IF;
  UPDATE public.app_users SET last_seen_at = now()
  WHERE user_id = auth.uid() AND status = 'active' AND (last_seen_at IS NULL OR last_seen_at < now() - interval '30 seconds')
  RETURNING last_seen_at INTO v_seen;
  RETURN coalesce(v_seen, (SELECT last_seen_at FROM public.app_users WHERE user_id = auth.uid()));
END $function$;

-- Same audience as V17 presence (the chat coworker list); adds only the last
-- activity time and a 2-minute online flag.
CREATE OR REPLACE FUNCTION public.api_my_chat_coworkers() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $function$
BEGIN
  RETURN coalesce((SELECT jsonb_agg(c.value || jsonb_build_object('last_seen_at', s.last_seen_at,
      'online', coalesce(s.last_seen_at > now() - interval '2 minutes', false)) ORDER BY c.ordinality)
    FROM jsonb_array_elements(public.get_my_chat_coworkers()) WITH ORDINALITY c
    LEFT JOIN LATERAL (SELECT max(u.last_seen_at) AS last_seen_at FROM public.app_users u
      WHERE u.employee_id = (c.value->>'employee_id')::uuid AND u.status = 'active') s ON true), '[]'::jsonb);
END $function$;

REVOKE ALL ON FUNCTION public.api_link_account_to_employee(uuid,uuid,boolean), public.api_change_login_email(uuid,text),
  public.api_touch_presence(), public.api_my_chat_coworkers() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.api_link_account_to_employee(uuid,uuid,boolean), public.api_change_login_email(uuid,text),
  public.api_touch_presence(), public.api_my_chat_coworkers() TO armada_app_dev;
COMMIT;
