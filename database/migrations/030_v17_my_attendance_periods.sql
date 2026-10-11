-- V17 "Absensi Saya": the employee picks one of the HCGA-opened attendance
-- periods of their company (get_my_attendance_periods scopes by my_employee_id()).
BEGIN;
DO $$ BEGIN
  IF current_database() <> 'armada_ass_dev' OR current_user <> 'postgres' THEN
    RAISE EXCEPTION 'This migration is restricted to local armada_ass_dev as postgres';
  END IF;
END $$;
GRANT EXECUTE ON FUNCTION public.get_my_attendance_periods() TO armada_app_dev;
COMMIT;
