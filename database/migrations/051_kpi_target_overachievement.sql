-- KPI over-achievement. The legacy achievement formula (save_kpi_target_items and
-- kpi_achievement) credits realisation above target up to 120%, but the table check
-- kpi_cycle_target_items_actual_check only accepted actual 0..100, so the 120% branch was
-- unreachable and HCGA got a bare 422 INVALID_VALUE for e.g. 110. Business decision
-- (1 Dec 2026): over-achievement counts, capped at 120%.
--  * Percent targets (unit '%'): realisation 0..120. Above 120 would earn nothing extra
--    (the formula caps at 120) and is far more likely a typo.
--  * Other units (counts, amounts): realisation >= 0 with no upper bound; the formula
--    still caps the achievement at 120%. Previously a 150-unit realisation of a 200-unit
--    target would have been rejected by the 0..100 check.
-- save_kpi_target_items now validates first and raises a readable message instead of the
-- constraint error. Formula, rounding, audit and locking are unchanged.
-- Final scores stay capped at 100 by finalize_kpi_cycle_review (unchanged).
-- Applied automatically only to local armada_ass_dev; staging/production need approval.
BEGIN;
DO $$ BEGIN
 IF current_database() NOT IN ('armada_ass_dev','armada_ass_staging') OR current_user<>'postgres'
 OR inet_server_addr() IS NULL OR host(inet_server_addr()) NOT IN ('127.0.0.1','::1')
 THEN RAISE EXCEPTION 'Local armada_ass_dev/postgres required'; END IF;
END $$;

ALTER TABLE public.kpi_cycle_target_items DROP CONSTRAINT kpi_cycle_target_items_actual_check;
ALTER TABLE public.kpi_cycle_target_items ADD CONSTRAINT kpi_cycle_target_items_actual_check
  CHECK (actual >= 0 AND (unit IS DISTINCT FROM '%' OR actual <= 120));

CREATE OR REPLACE FUNCTION public.save_kpi_target_items(p_review_id uuid, p_parameter_id uuid, p_items jsonb)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_me uuid:=public.kpi_current_employee_id();v_review public.kpi_cycle_reviews%rowtype;x jsonb;v_total numeric;
 v_actual numeric;v_name text;v_unit text;
begin
 if not(public.is_super_admin() or public.has_role('function_admin'::public.app_role,'HCGA')) then raise exception 'Hanya HCGA yang dapat mengisi realisasi target utama';end if;
 select * into v_review from public.kpi_cycle_reviews where id=p_review_id for update;
 if not found then raise exception 'Dokumen KPI tidak ditemukan';end if;
 if v_review.status in('published','acknowledged') then raise exception 'KPI final telah dikunci';end if;
 -- ASS 051: readable validation before any row changes (mirrors the table check).
 for x in select * from jsonb_array_elements(coalesce(p_items,'[]'::jsonb)) loop
  v_actual:=nullif(x->>'actual','')::numeric;
  if v_actual is null then continue;end if;
  select item_name,unit into v_name,v_unit from public.kpi_cycle_target_items
   where cycle_review_id=p_review_id and parameter_id=p_parameter_id and item_key=x->>'item_key';
  if v_actual<0 then raise exception 'Realisasi "%" tidak boleh negatif',coalesce(v_name,x->>'item_key');end if;
  if v_unit='%' and v_actual>120 then raise exception 'Realisasi "%" maksimal 120%%. Capaian di atas target dihitung paling tinggi 120%%',coalesce(v_name,x->>'item_key');end if;
 end loop;
 for x in select * from jsonb_array_elements(coalesce(p_items,'[]'::jsonb)) loop
  update public.kpi_cycle_target_items set actual=nullif(x->>'actual','')::numeric,evidence=nullif(trim(x->>'evidence'),''),note=nullif(trim(x->>'note'),''),updated_by=v_me,updated_at=now()
  where cycle_review_id=p_review_id and parameter_id=p_parameter_id and item_key=x->>'item_key';
 end loop;
 select case when count(*) filter(where actual is null)>0 then null else round(
  sum((case when direction='lower_better' then case when actual<=target_value then 100 when target_value=0 then greatest(0,100-actual*25) else greatest(0,least(100,target_value/actual*100)) end else case when target_value=0 then case when actual=0 then 100 else 120 end else least(120,actual/target_value*100) end end)*target_weight)/nullif(sum(target_weight),0),2) end
 into v_total from public.kpi_cycle_target_items where cycle_review_id=p_review_id and parameter_id=p_parameter_id;
 update public.kpi_cycle_entries set employee_actual=v_total,employee_evidence=(select string_agg(item_name||case when evidence is null then '' else ': '||evidence end,E'\n' order by sort_order) from public.kpi_cycle_target_items where cycle_review_id=p_review_id and parameter_id=p_parameter_id),updated_at=now() where cycle_review_id=p_review_id and parameter_id=p_parameter_id;
 insert into public.kpi_cycle_audit(cycle_review_id,actor_id,action,after_data) values(p_review_id,v_me,'target_items_saved',jsonb_build_object('parameter_id',p_parameter_id,'aggregate',v_total,'items',p_items,'target_locked',true));
 return v_total;
end $function$;

COMMIT;
