-- The legacy override function selects a composite record into a row variable.
-- Expanding the record prevents PostgreSQL from casting it to the first UUID
-- field. Preserve the function's remaining business rules verbatim.
BEGIN;
DO $$
DECLARE
  v_definition text;
  v_old text := 'select x into v_result';
BEGIN
  IF current_database()<>'armada_ass_dev' OR current_user<>'postgres'
  OR inet_server_addr() IS NULL OR host(inet_server_addr()) NOT IN ('127.0.0.1','::1')
  THEN RAISE EXCEPTION 'Local armada_ass_dev/postgres required'; END IF;

  SELECT pg_get_functiondef(
    'public.set_payroll_employee_override(uuid,text,numeric,text,integer,numeric,text)'::regprocedure
  ) INTO v_definition;
  IF v_definition IS NULL OR length(v_definition)-length(replace(v_definition,v_old,''))<>length(v_old)
  THEN RAISE EXCEPTION 'Unexpected payroll override function definition'; END IF;

  EXECUTE replace(v_definition,v_old,'select x.* into v_result');
END $$;
COMMIT;
