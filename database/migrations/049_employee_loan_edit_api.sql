-- Employee loan edit/cancel in the standalone API (plan O-03): runtime grants for the
-- functions ported in 043. Both functions keep their own HCGA check and refuse loans that
-- are not active or already have a paid installment.
-- Applied automatically only to local armada_ass_dev; staging/production need approval.
BEGIN;
DO $$ BEGIN
 IF current_database() NOT IN ('armada_ass_dev','armada_ass_staging') OR current_user<>'postgres'
 OR inet_server_addr() IS NULL OR host(inet_server_addr()) NOT IN ('127.0.0.1','::1')
 THEN RAISE EXCEPTION 'Local armada_ass_dev/postgres required'; END IF;
END $$;

GRANT EXECUTE ON FUNCTION public.update_employee_loan(uuid,numeric,text,integer,numeric,date,text) TO armada_app_dev;
GRANT EXECUTE ON FUNCTION public.cancel_employee_loan(uuid,text) TO armada_app_dev;
COMMIT;
