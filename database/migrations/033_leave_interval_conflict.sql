-- Guard every leave writer, including employee submission and HCGA bypass.
-- Approval changes status before it updates the balance; a trigger error rolls
-- back the entire decision, so no second deduction or attendance write occurs.
-- Staging execution requires a separate, approved manual deployment; this
-- migration is applied automatically only to local armada_ass_dev.
BEGIN;
DO $$ BEGIN
 IF current_database() NOT IN ('armada_ass_dev','armada_ass_staging') OR current_user<>'postgres'
 OR inet_server_addr() IS NULL OR host(inet_server_addr()) NOT IN ('127.0.0.1','::1')
 THEN RAISE EXCEPTION 'Local armada_ass_dev/postgres required'; END IF;
END $$;

CREATE INDEX IF NOT EXISTS service_requests_active_requester_idx
 ON public.service_requests(requester_id)
 WHERE status IN ('submitted','in_review','approved');

CREATE FUNCTION public.guard_leave_interval() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE start_date date; end_date date;
BEGIN
 IF NEW.status NOT IN ('submitted','in_review','approved') OR NOT EXISTS (
   SELECT 1 FROM public.request_types WHERE id=NEW.request_type_id AND code='LEAVE'
 ) THEN RETURN NEW; END IF;

 start_date := (NEW.payload->>'start_date')::date;
 end_date := (NEW.payload->>'end_date')::date;
 IF start_date IS NULL OR end_date IS NULL OR end_date<start_date THEN
   RAISE EXCEPTION 'LEAVE_INTERVAL_INVALID';
 END IF;

 -- Shared with the employee submission lock; serializes approvals and direct
 -- legacy writers for the same employee before checking committed intervals.
 PERFORM pg_advisory_xact_lock(hashtextextended('leave:'||NEW.requester_id::text,0));
 IF EXISTS (
   SELECT 1 FROM public.service_requests r
   JOIN public.request_types t ON t.id=r.request_type_id AND t.code='LEAVE'
   WHERE r.requester_id=NEW.requester_id AND r.id<>NEW.id
     AND r.status IN ('submitted','in_review','approved')
     AND daterange((r.payload->>'start_date')::date,(r.payload->>'end_date')::date,'[]')
         && daterange(start_date,end_date,'[]')
 ) THEN RAISE EXCEPTION 'LEAVE_INTERVAL_OVERLAP'; END IF;
 RETURN NEW;
END $$;

REVOKE EXECUTE ON FUNCTION public.guard_leave_interval() FROM PUBLIC;
CREATE TRIGGER service_requests_guard_leave_interval
 BEFORE INSERT OR UPDATE OF status,payload,requester_id,request_type_id ON public.service_requests
 FOR EACH ROW EXECUTE FUNCTION public.guard_leave_interval();
COMMIT;
