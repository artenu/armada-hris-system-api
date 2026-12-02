-- Supabase 2026-10-26 (port C): edit/cancel of an employee loan and the extra loan fields in
-- get_payroll_financial_ledgers. The two payroll changes of the same day (clone fallback to
-- the current compensation, entity breakdown "jumlah_dibayar") are ported in their final form
-- in 044, because their post-image already uses the payroll group columns.

-- Ported as explicit post-image definitions taken from the 2026-11-10 Supabase capture
-- (patch-style DO blocks are not replayed). New functions get no runtime grant until a backend
-- slice uses them; replaced functions keep their grants. Data statements of the Supabase
-- migrations are omitted: the M2 merge carries those rows.
-- Applied automatically only to local armada_ass_dev; staging/production need approval.

BEGIN;
DO $$ BEGIN
 IF current_database() NOT IN ('armada_ass_dev','armada_ass_staging') OR current_user<>'postgres'
 OR inet_server_addr() IS NULL OR host(inet_server_addr()) NOT IN ('127.0.0.1','::1')
 THEN RAISE EXCEPTION 'Local armada_ass_dev/postgres required'; END IF;
END $$;

CREATE OR REPLACE FUNCTION public.update_employee_loan(p_loan_id uuid, p_principal_amount numeric, p_repayment_type text, p_installment_count integer, p_installment_amount numeric, p_start_period date, p_note text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  l public.employee_loans%rowtype; v_amount numeric; v_count integer;
  v_affected jsonb;
begin
  if not(public.is_super_admin() or public.has_role('function_admin'::public.app_role,'HCGA')) then
    raise exception 'Akses kasbon ditolak';
  end if;
  select * into l from public.employee_loans where id=p_loan_id for update;
  if l.id is null then raise exception 'Kasbon tidak ditemukan'; end if;
  if l.status<>'active' then raise exception 'Hanya kasbon aktif yang dapat diubah'; end if;
  if exists(select 1 from public.employee_loan_installments where loan_id=l.id and status='paid') then
    raise exception 'Kasbon sudah ada cicilan yang terbayar, tidak dapat diubah';
  end if;
  if coalesce(p_principal_amount,0)<=0 then raise exception 'Pokok kasbon harus lebih dari nol'; end if;
  if p_repayment_type not in('single','installment') then raise exception 'Jenis pembayaran tidak valid'; end if;
  if p_start_period is null then raise exception 'Periode mulai wajib diisi'; end if;
  if length(trim(coalesce(p_note,'')))<5 then raise exception 'Catatan / alasan perubahan wajib diisi'; end if;

  v_count:=case when p_repayment_type='single' then 1 else greatest(coalesce(p_installment_count,1),1) end;
  v_amount:=case
    when p_repayment_type='single' then p_principal_amount
    when coalesce(p_installment_amount,0)>0 then least(p_installment_amount,p_principal_amount)
    else round(p_principal_amount/v_count,2)
  end;

  update public.employee_loans set
    principal_amount=round(p_principal_amount,2), installment_amount=round(v_amount,2),
    repayment_type=p_repayment_type, installment_count=v_count, start_period=p_start_period,
    note=trim(p_note), updated_at=now(), updated_by=auth.uid()
  where id=l.id;

  update public.employee_loan_installments i set
    amount=round(least(v_amount,p_principal_amount),2),
    balance_after=greatest(round(p_principal_amount-v_amount,2),0),
    note='Cicilan disesuaikan (edit kasbon)'
  from public.payroll_runs r
  where i.loan_id=l.id and i.status='scheduled' and r.id=i.payroll_run_id and r.paid_at is null;

  select coalesce(jsonb_agg(jsonb_build_object('run_id',r.id,'period_start',r.period_start,'period_end',r.period_end,'status',r.status)),'[]')
    into v_affected
  from public.employee_loan_installments i join public.payroll_runs r on r.id=i.payroll_run_id
  where i.loan_id=l.id and i.status='scheduled';

  return jsonb_build_object('id',l.id,'reference_no',l.reference_no,'installment_amount',v_amount,
    'installment_count',v_count,'affected_runs',v_affected);
end $function$;
REVOKE ALL ON FUNCTION public.update_employee_loan(uuid,numeric,text,integer,numeric,date,text) FROM PUBLIC;


CREATE OR REPLACE FUNCTION public.cancel_employee_loan(p_loan_id uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare l public.employee_loans%rowtype; v_affected jsonb;
begin
  if not(public.is_super_admin() or public.has_role('function_admin'::public.app_role,'HCGA')) then
    raise exception 'Akses kasbon ditolak';
  end if;
  if length(trim(coalesce(p_reason,'')))<5 then raise exception 'Alasan pembatalan wajib diisi'; end if;
  select * into l from public.employee_loans where id=p_loan_id for update;
  if l.id is null then raise exception 'Kasbon tidak ditemukan'; end if;
  if l.status<>'active' then raise exception 'Hanya kasbon aktif yang dapat dibatalkan'; end if;
  if exists(select 1 from public.employee_loan_installments where loan_id=l.id and status='paid') then
    raise exception 'Kasbon sudah ada cicilan yang terbayar, tidak dapat dibatalkan';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('run_id',r.id,'period_start',r.period_start,'period_end',r.period_end,'status',r.status)),'[]')
    into v_affected
  from public.employee_loan_installments i join public.payroll_runs r on r.id=i.payroll_run_id
  where i.loan_id=l.id and i.status='scheduled';
  update public.employee_loan_installments set status='cancelled',note='Dibatalkan: '||trim(p_reason)
  where loan_id=l.id and status='scheduled';
  update public.employee_loans set status='cancelled',
    note=concat_ws(' | ',note,'Dibatalkan: '||trim(p_reason)),updated_at=now(),updated_by=auth.uid()
  where id=l.id;
  return jsonb_build_object('id',l.id,'affected_runs',v_affected);
end $function$;
REVOKE ALL ON FUNCTION public.cancel_employee_loan(uuid,text) FROM PUBLIC;


CREATE OR REPLACE FUNCTION public.get_payroll_financial_ledgers()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare loans jsonb; deposits jsonb; loan_tx jsonb; deposit_tx jsonb; v_as_of date; v_total numeric;
begin
  if not(public.is_super_admin() or public.has_role('function_admin'::public.app_role,'HCGA')) then
    raise exception 'Akses payroll ditolak';
  end if;
  select max(as_of_date) into v_as_of from public.employee_deposit_balance_snapshots;
  select coalesce(jsonb_agg(to_jsonb(q) order by q.full_name),'[]') into loans from(
    select l.id,l.reference_no,l.repayment_type,l.employee_id,l.start_period,l.note,l.installment_count,l.loan_date,e.employee_no,e.full_name,c.name company_name,
      l.principal_amount,l.installment_amount,
      coalesce(l.installment_count,ceil(l.principal_amount/nullif(l.installment_amount,0))::int,1) total_installments,
      count(i.id) filter(where i.status='paid')::int paid_installments,
      coalesce(sum(i.amount) filter(where i.status='paid'),0) paid_amount,
      greatest(l.principal_amount-coalesce(sum(i.amount) filter(where i.status='paid'),0),0) balance,l.status,
      coalesce(jsonb_agg(jsonb_build_object('installment_no',i.installment_no,'amount',i.amount,
        'status',i.status,'paid_at',i.paid_at,'period_start',r.period_start,'period_end',r.period_end)
        order by i.installment_no) filter(where i.id is not null),'[]') installments
    from public.employee_loans l join public.employees e on e.id=l.employee_id
    left join public.companies c on c.id=e.company_id
    left join public.employee_loan_installments i on i.loan_id=l.id
    left join public.payroll_runs r on r.id=i.payroll_run_id
    group by l.id,e.employee_no,e.full_name,c.name
  )q;
  with report_rows as(
    select e.employee_no,e.full_name,c.name company_name,a.start_period,
      coalesce(s.amount_per_period,a.amount_per_period,0) amount_per_period,a.status,
      coalesce(s.balance,0)+coalesce(sum(d.amount)
        filter(where d.transaction_date>coalesce(s.as_of_date,date'-infinity')),0) balance,
      coalesce(s.effective_periods,0)+count(d.id) filter(where d.transaction_type='contribution'
        and d.transaction_date>coalesce(s.as_of_date,date'-infinity'))::int effective_periods,
      coalesce(s.excluded_periods,0) excluded_periods,
      coalesce(max(d.transaction_date) filter(where d.transaction_date>coalesce(s.as_of_date,date'-infinity')),s.as_of_date) last_transaction
    from public.employee_deposit_accounts a join public.employees e on e.id=a.employee_id
    left join public.companies c on c.id=e.company_id
    left join public.employee_deposit_balance_snapshots s on s.employee_id=a.employee_id and s.as_of_date=v_as_of
    left join public.employee_deposit_ledger d on d.employee_id=a.employee_id
    where s.id is not null or d.transaction_date>coalesce(v_as_of,date'-infinity')
      or a.start_period>coalesce(v_as_of,date'-infinity')
    group by e.employee_no,e.full_name,c.name,a.start_period,a.amount_per_period,a.status,
      s.amount_per_period,s.balance,s.effective_periods,s.excluded_periods,s.as_of_date
  )
  select coalesce(jsonb_agg(to_jsonb(report_rows) order by full_name),'[]'),coalesce(sum(balance),0)
    into deposits,v_total from report_rows;
  select coalesce(jsonb_agg(to_jsonb(t) order by t.period_start nulls last, t.full_name),'[]') into loan_tx from (
    select e.employee_no, e.full_name, c.name company_name, i.installment_no, i.amount, i.status, i.paid_at, r.period_start, r.period_end
    from public.employee_loan_installments i
    join public.employee_loans l on l.id=i.loan_id
    join public.employees e on e.id=l.employee_id
    left join public.companies c on c.id=e.company_id
    left join public.payroll_runs r on r.id=i.payroll_run_id
  ) t;
  select coalesce(jsonb_agg(to_jsonb(t) order by t.transaction_date, t.full_name),'[]') into deposit_tx from (
    select e.employee_no, e.full_name, c.name company_name, d.transaction_date, d.transaction_type, d.amount
    from public.employee_deposit_ledger d
    join public.employees e on e.id=d.employee_id
    left join public.companies c on c.id=e.company_id
  ) t;
  return jsonb_build_object('loans',loans,'deposits',deposits,'deposit_total',v_total,
    'deposit_as_of',v_as_of,'deposit_source','Snapshot terkunci + transaksi ledger',
    'loan_transactions',loan_tx,'deposit_transactions',deposit_tx);
end $function$;


COMMIT;
