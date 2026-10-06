-- Authenticated self-service profile reads for the standalone runtime role.
-- Base tables retain their existing RLS policies. Do not grant the broad
-- employee_directory view or any compensation, bank, or tax columns.
BEGIN;

GRANT SELECT (id, employee_no, full_name, company_id, position_id,
              work_location_id, status, lifecycle_status, work_email,
              mobile_phone)
ON public.employees TO armada_app_dev;

GRANT SELECT (employee_id, address_type, street_address, province_code,
              city_code, district_code, village_code, postal_code)
ON public.employee_addresses TO armada_app_dev;

GRANT SELECT (id, name) ON public.companies TO armada_app_dev;
GRANT SELECT (id, division_id, name) ON public.positions TO armada_app_dev;
GRANT SELECT (id, department_id, name) ON public.divisions TO armada_app_dev;
GRANT SELECT (id, name) ON public.departments TO armada_app_dev;
GRANT SELECT (id, name) ON public.work_locations TO armada_app_dev;

GRANT SELECT (code, name) ON public.indonesia_provinces TO armada_app_dev;
GRANT SELECT (code, name) ON public.indonesia_cities TO armada_app_dev;
GRANT SELECT (code, name) ON public.indonesia_districts TO armada_app_dev;
GRANT SELECT (code, name) ON public.indonesia_villages TO armada_app_dev;

COMMIT;
