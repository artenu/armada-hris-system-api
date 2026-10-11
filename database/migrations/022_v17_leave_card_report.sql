-- Restore HCGA's V17 leave balance/card report without exposing leave functions
-- to employee sessions; both legacy functions enforce HCGA again in SQL.
BEGIN;
DO $$ BEGIN
  IF current_database() <> 'armada_ass_dev' OR current_user <> 'postgres' THEN
    RAISE EXCEPTION 'This migration is restricted to local armada_ass_dev as postgres';
  END IF;
END $$;
GRANT EXECUTE ON FUNCTION public.get_all_leave_balances(integer), public.get_employee_leave_card(uuid,integer) TO armada_app_dev;
COMMIT;
