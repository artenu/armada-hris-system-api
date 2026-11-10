-- Expose the V23-V25 interview schedule and HR notes functions to the
-- standalone backend role. The API enforces HCGA/view access before calls.
BEGIN;
DO $$ BEGIN
  IF current_database() <> 'armada_ass_dev' OR current_user <> 'postgres' THEN
    RAISE EXCEPTION 'This migration is restricted to local armada_ass_dev as postgres';
  END IF;
END $$;

GRANT EXECUTE ON FUNCTION public.get_hcga_recruitment_interview_schedule() TO armada_app_dev;
GRANT EXECUTE ON FUNCTION public.set_hcga_recruitment_interview_schedule(uuid,text,date,time without time zone,text) TO armada_app_dev;
GRANT EXECUTE ON FUNCTION public.set_hcga_recruitment_interview_outcome(uuid,text) TO armada_app_dev;
GRANT EXECUTE ON FUNCTION public.save_hcga_recruitment_interview_hr_notes(uuid,text) TO armada_app_dev;
COMMIT;
