-- Auth v1.1: limit the required-password state transition to the runtime role.
-- Verified signature in armada_ass_dev: public.complete_required_password_change().
BEGIN;

REVOKE EXECUTE ON FUNCTION public.complete_required_password_change() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.complete_required_password_change() TO armada_app_dev;

COMMIT;
