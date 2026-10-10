-- Existing payroll functions write these two audit actions. The restored
-- constraint omitted them, so valid override and unvalidate operations fail.
BEGIN;
DO $$ BEGIN
 IF current_database()<>'armada_ass_dev' OR current_user<>'postgres'
 OR inet_server_addr() IS NULL OR host(inet_server_addr()) NOT IN ('127.0.0.1','::1')
 THEN RAISE EXCEPTION 'Local armada_ass_dev/postgres required'; END IF;
END $$;

ALTER TABLE public.payroll_run_history
  DROP CONSTRAINT payroll_run_history_action_check;
ALTER TABLE public.payroll_run_history
  ADD CONSTRAINT payroll_run_history_action_check CHECK (action = ANY (ARRAY[
    'calculated', 'approved', 'reopened', 'paid', 'employee_removed',
    'roster_validated', 'attendance_deduction_recalculated',
    'employee_override', 'unvalidated'
  ]));
COMMIT;
