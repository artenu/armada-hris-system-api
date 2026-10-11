-- V17 HCGA People Radar: project birthdays and the existing employment reminder
-- view without granting the runtime role broad employee or contract table access.
BEGIN;
DO $$ BEGIN
  IF current_database() <> 'armada_ass_dev' OR current_user <> 'postgres' THEN
    RAISE EXCEPTION 'This migration is restricted to local armada_ass_dev as postgres';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.api_get_people_radar() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $function$
DECLARE v_result jsonb;
BEGIN
  IF NOT (public.is_super_admin() OR public.has_role('function_admin'::public.app_role,'HCGA')) THEN
    RAISE EXCEPTION 'Tidak memiliki akses People Radar';
  END IF;
  SELECT jsonb_build_object(
    'birthdays', coalesce((SELECT jsonb_agg(to_jsonb(b) ORDER BY b.days_remaining,b.full_name)
      FROM (SELECT e.id AS employee_id,e.employee_no,e.full_name,
        CASE WHEN birthday_this_year.due_date >= current_date THEN birthday_this_year.due_date
          ELSE birthday_next_year.due_date END AS due_date,
        (CASE WHEN birthday_this_year.due_date >= current_date THEN birthday_this_year.due_date
          ELSE birthday_next_year.due_date END - current_date) AS days_remaining
      FROM public.employees e
      CROSS JOIN LATERAL (SELECT (date_trunc('year',current_date)::date
        + ((extract(month from e.birth_date)::int - 1) * interval '1 month')
        + ((extract(day from e.birth_date)::int - 1) * interval '1 day'))::date AS due_date) birthday_this_year
      CROSS JOIN LATERAL (SELECT (date_trunc('year',current_date)::date + interval '1 year'
        + ((extract(month from e.birth_date)::int - 1) * interval '1 month')
        + ((extract(day from e.birth_date)::int - 1) * interval '1 day'))::date AS due_date) birthday_next_year
      WHERE e.status='active' AND e.birth_date IS NOT NULL
        AND (CASE WHEN birthday_this_year.due_date >= current_date THEN birthday_this_year.due_date
          ELSE birthday_next_year.due_date END - current_date) <= 30
      ORDER BY days_remaining,e.full_name LIMIT 4) b), '[]'::jsonb),
    'employment_reminders', coalesce((SELECT jsonb_agg(to_jsonb(r) ORDER BY r.days_remaining,r.full_name)
      FROM (SELECT employee_id,employee_no,full_name,reminder_type,due_date,days_remaining,
        contract_id,pending_assessment_id FROM public.employment_reminder_directory
      WHERE should_show=true ORDER BY days_remaining,full_name LIMIT 5) r), '[]'::jsonb)
  ) INTO v_result;
  RETURN v_result;
END $function$;
REVOKE ALL ON FUNCTION public.api_get_people_radar() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.api_get_people_radar() TO armada_app_dev;
GRANT EXECUTE ON FUNCTION public.record_contract_followup(uuid,text,text,date) TO armada_app_dev;
GRANT EXECUTE ON FUNCTION public.confirm_employee_permanent(uuid,uuid,text) TO armada_app_dev;
COMMIT;
