-- Fleet service completion is affirmative KPI evidence. The existing KPI
-- evidence domain and readers use 'Ya'/'Tidak'; 'DONE' violates the constraint.
BEGIN;
DO $$ BEGIN
 IF current_database()<>'armada_ass_dev' OR current_user<>'postgres'
 OR inet_server_addr() IS NULL OR host(inet_server_addr()) NOT IN ('127.0.0.1','::1')
 THEN RAISE EXCEPTION 'Local armada_ass_dev/postgres required'; END IF;
END $$;

CREATE OR REPLACE FUNCTION public.record_service_kpi_evidence(p_service_order_id uuid, p_target_item_id uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
declare v_id uuid; v_order record;
begin
  if not public.assessment_is_hcga() then raise exception 'Akses ditolak'; end if;

  select so.*, u.plate_number into v_order
  from public.fleet_service_orders so
  join public.fleet_units u on u.id = so.unit_id
  where so.id = p_service_order_id;

  if v_order.id is null then raise exception 'Kartu service tidak ditemukan'; end if;

  insert into public.kpi_evidence_entries(target_item_id, entry_date, description, status, note, created_by)
  values (
    p_target_item_id,
    coalesce(v_order.repair_finished_at::date, v_order.service_date),
    'Kartu service ' || v_order.service_no || ' - ' || v_order.plate_number,
    'Ya',
    coalesce(v_order.finding, v_order.complaint),
    auth.uid()
  ) returning id into v_id;

  update public.fleet_service_orders set kpi_evidence_recorded=true where id=p_service_order_id;

  return v_id;
end; $$;

REVOKE ALL ON FUNCTION public.record_service_kpi_evidence(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.record_service_kpi_evidence(uuid,uuid) TO armada_app_dev;
COMMIT;
