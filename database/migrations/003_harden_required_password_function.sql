-- Auth v1.1: resolve built-ins from pg_catalog and place pg_temp last.
-- The function body qualifies its auth and public objects explicitly.
BEGIN;

ALTER FUNCTION public.complete_required_password_change()
  SET search_path = pg_catalog, pg_temp;

COMMIT;
