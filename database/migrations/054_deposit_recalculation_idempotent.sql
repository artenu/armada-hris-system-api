-- Deposit recalculation ("Hitung Ulang Saldo Deposit") was not idempotent.
-- apply_employee_deposit_recalculation compared the expected balance at the locked
-- snapshot with the snapshot balance only. The adjustment it writes is dated after the
-- snapshot, so it never entered that comparison: the same difference was suggested again
-- and every "Terapkan" added it once more (dev: four identical Rp 4.000.000 adjustments
-- for one Rp 4.000.000 difference). This V17.37 function is unchanged since the Supabase
-- baseline, so the same can have happened in production.
-- Fix: the difference now also subtracts the automatic recalculation adjustments already
-- written after the snapshot. An account that was over-adjusted therefore gets a negative
-- suggestion that brings it back to the expected balance; manual adjustments, monthly
-- contributions and refunds are not part of this comparison. The adjustment is dated at
-- least one day after the snapshot so it is always counted in the live balance.
-- Everything else is the live V17.37 definition verbatim.
-- Applied automatically only to local armada_ass_dev; staging/production need approval.
BEGIN;
DO $$ BEGIN
 IF current_database() NOT IN ('armada_ass_dev','armada_ass_staging') OR current_user<>'postgres'
 OR inet_server_addr() IS NULL OR host(inet_server_addr()) NOT IN ('127.0.0.1','::1')
 THEN RAISE EXCEPTION 'Local armada_ass_dev/postgres required'; END IF;
END $$;

CREATE OR REPLACE FUNCTION public.apply_employee_deposit_recalculation(p_employee_id uuid, p_dry_run boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_employee_no text; v_full_name text; v_join_date date;
  v_as_of date; v_amount_per_period numeric; v_excluded_periods int; v_recorded_balance numeric; v_deposit_status text;
  v_first_period_end date; v_raw_periods int; v_computed_periods int; v_expected_snapshot_balance numeric; v_delta numeric;
  v_current_live_balance numeric; v_new_live_balance numeric; v_tx_date date; v_prior_adjustments numeric;
begin
  if not (public.is_super_admin() or public.has_role('function_admin'::public.app_role,'HCGA')) then
    raise exception 'Akses payroll ditolak';
  end if;

  select e.employee_no, e.full_name, e.join_date
  into v_employee_no, v_full_name, v_join_date
  from public.employees e where e.id = p_employee_id;

  if v_employee_no is null then
    return jsonb_build_object('applicable', false, 'reason', 'Karyawan tidak ditemukan.');
  end if;

  if v_employee_no in ('DIR-001','DIR-002','KOM-001') then
    return jsonb_build_object('applicable', false, 'employee_no', v_employee_no, 'full_name', v_full_name,
      'reason', 'Skema deposit direksi/komisaris tidak mengikuti rumus periode standar dari tanggal masuk -- tidak dihitung ulang otomatis.');
  end if;

  select a.status, a.amount_per_period into v_deposit_status, v_amount_per_period
  from public.employee_deposit_accounts a where a.employee_id = p_employee_id;

  if v_deposit_status is null then
    return jsonb_build_object('applicable', false, 'employee_no', v_employee_no, 'full_name', v_full_name,
      'reason', 'Karyawan ini belum punya akun deposit.');
  end if;

  if v_deposit_status <> 'active' then
    return jsonb_build_object('applicable', false, 'employee_no', v_employee_no, 'full_name', v_full_name,
      'reason', format('Akun deposit berstatus "%s" (tidak ada potongan aktif), tidak ada yang perlu dibandingkan.', v_deposit_status));
  end if;

  if v_join_date is null then
    return jsonb_build_object('applicable', false, 'employee_no', v_employee_no, 'full_name', v_full_name,
      'reason', 'Tanggal masuk karyawan ini belum diisi di biodata.');
  end if;

  select max(as_of_date) into v_as_of from public.employee_deposit_balance_snapshots;

  select s.excluded_periods, s.balance
  into v_excluded_periods, v_recorded_balance
  from public.employee_deposit_balance_snapshots s
  where s.employee_id = p_employee_id and s.as_of_date = v_as_of;

  if v_recorded_balance is null then
    return jsonb_build_object('applicable', false, 'employee_no', v_employee_no, 'full_name', v_full_name,
      'reason', 'Belum ada data snapshot saldo untuk dibandingkan.');
  end if;

  v_first_period_end := (date_trunc('month', v_join_date)
    + (case when extract(day from v_join_date)::int <= 25 then interval '0 month' else interval '1 month' end)
    + interval '24 days')::date;

  v_raw_periods := greatest(
    (((extract(year from v_as_of) - extract(year from v_first_period_end))*12
      + (extract(month from v_as_of) - extract(month from v_first_period_end)) + 1))::int, 0);

  v_computed_periods := greatest(v_raw_periods - coalesce(v_excluded_periods,0), 0);
  v_expected_snapshot_balance := v_computed_periods * v_amount_per_period;

  -- Automatic recalculation adjustments already applied after this snapshot.
  select coalesce(sum(d.amount), 0) into v_prior_adjustments
  from public.employee_deposit_ledger d
  where d.employee_id = p_employee_id and d.transaction_type = 'adjustment'
    and d.transaction_date > v_as_of
    and d.note like 'Penyesuaian otomatis (Hitung Ulang Saldo Deposit)%';

  v_delta := v_expected_snapshot_balance - v_recorded_balance - v_prior_adjustments;

  select coalesce(v_recorded_balance,0) + coalesce(sum(d.amount) filter (where d.transaction_date > v_as_of), 0)
  into v_current_live_balance
  from public.employee_deposit_ledger d where d.employee_id = p_employee_id;

  v_new_live_balance := v_current_live_balance + v_delta;

  if v_delta = 0 then
    return jsonb_build_object('applicable', true, 'employee_no', v_employee_no, 'full_name', v_full_name,
      'join_date', v_join_date, 'as_of_date', v_as_of, 'computed_periods', v_computed_periods,
      'recorded_periods', coalesce(v_excluded_periods,0) + 0,
      'current_balance', v_current_live_balance, 'expected_balance', v_current_live_balance,
      'delta', 0, 'applied', false,
      'reason', 'Saldo sudah sesuai dengan tanggal masuk saat ini, tidak ada penyesuaian diperlukan.');
  end if;

  if p_dry_run then
    return jsonb_build_object('applicable', true, 'employee_no', v_employee_no, 'full_name', v_full_name,
      'join_date', v_join_date, 'as_of_date', v_as_of, 'computed_periods', v_computed_periods,
      'current_balance', v_current_live_balance, 'expected_balance', v_new_live_balance,
      'prior_adjustments', v_prior_adjustments, 'delta', v_delta, 'applied', false);
  end if;

  v_tx_date := greatest(v_as_of + 1, current_date);
  insert into public.employee_deposit_ledger(employee_id, transaction_date, transaction_type, amount, note)
  values (p_employee_id, v_tx_date, 'adjustment', v_delta,
    format('Penyesuaian otomatis (Hitung Ulang Saldo Deposit): tanggal masuk %s -> %s periode efektif per snapshot %s (tarif %s), seharusnya saldo snapshot %s bukan %s; penyesuaian otomatis sebelumnya %s. Selisih %s diterapkan sebagai adjustment.',
      v_join_date, v_computed_periods, v_as_of, v_amount_per_period, v_expected_snapshot_balance, v_recorded_balance, v_prior_adjustments, v_delta));

  return jsonb_build_object('applicable', true, 'employee_no', v_employee_no, 'full_name', v_full_name,
    'join_date', v_join_date, 'as_of_date', v_as_of, 'computed_periods', v_computed_periods,
    'current_balance', v_current_live_balance, 'expected_balance', v_new_live_balance,
    'prior_adjustments', v_prior_adjustments, 'delta', v_delta, 'applied', true);
end;
$function$;
COMMIT;
