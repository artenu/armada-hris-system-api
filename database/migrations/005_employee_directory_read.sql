-- Additional column reads for the HCGA/Super Admin directory slice.
-- The Node service authorizes roles; existing employees RLS remains active.
BEGIN;

GRANT SELECT (employment_type_id) ON public.employees TO armada_app_dev;
GRANT SELECT (company_id) ON public.departments TO armada_app_dev;
GRANT SELECT (id, name) ON public.employment_types TO armada_app_dev;

COMMIT;
