-- Supabase V17.74 2026-10-26/28 (port D): payroll groups ARMADA/ARTHA (companies and runs,
-- unique period per group, result group guard), direct deductions and zero-pay note, PPh21
-- view per group, and the final clone/roster/period/payslip/breakdown functions.
-- Omitted data: the ATN company insert and the AT-001 split block (the merge carries both).
-- ASS deviation: create_guided_payroll(p_start,p_end,p_group) is scoped per payroll group
-- (open-run check, previous run, duplicate period); the V17.37 two-argument form keeps its
-- signature and grant and creates ARMADA payroll. Existing runs and companies become ARMADA.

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

CREATE TABLE IF NOT EXISTS public.payroll_direct_deductions(
  id uuid primary key default gen_random_uuid(),
  payroll_run_id uuid not null references public.payroll_runs(id) on delete cascade,
  employee_id uuid not null references public.employees(id),
  amount numeric(18,2) not null check(amount>0),
  note text not null,
  created_by uuid default auth.uid(), created_at timestamptz not null default now(),
  updated_by uuid default auth.uid(), updated_at timestamptz not null default now(),
  unique(payroll_run_id,employee_id)
);
ALTER TABLE public.payroll_direct_deductions ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.payroll_employee_results
  ADD COLUMN IF NOT EXISTS direct_deduction numeric(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS direct_deduction_note text;

ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS payroll_group text NOT NULL DEFAULT 'ARMADA';
ALTER TABLE public.companies DROP CONSTRAINT IF EXISTS companies_payroll_group_check;
ALTER TABLE public.companies ADD CONSTRAINT companies_payroll_group_check CHECK (payroll_group IN ('ARMADA','ARTHA'));

ALTER TABLE public.payroll_runs ADD COLUMN IF NOT EXISTS payroll_group text NOT NULL DEFAULT 'ARMADA';
ALTER TABLE public.payroll_runs DROP CONSTRAINT IF EXISTS payroll_runs_payroll_group_check;
ALTER TABLE public.payroll_runs ADD CONSTRAINT payroll_runs_payroll_group_check CHECK (payroll_group IN ('ARMADA','ARTHA'));
ALTER TABLE public.payroll_runs DROP CONSTRAINT IF EXISTS payroll_runs_period_start_period_end_key;
ALTER TABLE public.payroll_runs DROP CONSTRAINT IF EXISTS payroll_runs_group_period_key;
ALTER TABLE public.payroll_runs ADD CONSTRAINT payroll_runs_group_period_key UNIQUE (payroll_group, period_start, period_end);

CREATE OR REPLACE FUNCTION public.payroll_group_of_employee(p_employee_id uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select coalesce(c.payroll_group,'ARMADA') from public.employees e left join public.companies c on c.id=e.company_id where e.id=p_employee_id
$function$;
REVOKE ALL ON FUNCTION public.payroll_group_of_employee(uuid) FROM PUBLIC;


CREATE OR REPLACE FUNCTION public.payroll_result_group_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_run_group text; v_emp_group text; v_name text;
begin
  select payroll_group into v_run_group from public.payroll_runs where id=new.payroll_run_id;
  v_emp_group := public.payroll_group_of_employee(new.employee_id);
  if v_run_group is distinct from v_emp_group then
    select employee_no||' '||full_name into v_name from public.employees where id=new.employee_id;
    raise exception 'Karyawan % termasuk payroll %, tidak boleh masuk payroll %', v_name, v_emp_group, v_run_group;
  end if;
  return new;
end $function$;
REVOKE ALL ON FUNCTION public.payroll_result_group_guard() FROM PUBLIC;


CREATE OR REPLACE FUNCTION public.set_payroll_zero_pay_note(p_result_id uuid, p_note text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare x public.payroll_employee_results%rowtype; r public.payroll_runs%rowtype; v_reviewed boolean;
begin
  if not(public.is_super_admin() or public.has_role('function_admin'::public.app_role,'HCGA')) then
    raise exception 'Akses payroll ditolak';
  end if;
  select * into x from public.payroll_employee_results where id=p_result_id;
  if x.id is null then raise exception 'Data payroll karyawan tidak ditemukan'; end if;
  select * into r from public.payroll_runs where id=x.payroll_run_id;
  if r.status in('paid','cancelled') then raise exception 'Payroll sudah dibayar/dibatalkan, keterangan tidak dapat diubah'; end if;
  select reviewed into v_reviewed from public.payroll_result_reviews where payroll_result_id=x.id;
  insert into public.payroll_payment_decisions(payroll_result_id,approved,manual_net_pay,note,system_net_pay,system_total_deduction,updated_by)
  values(x.id,coalesce(v_reviewed,false),null,nullif(trim(coalesce(p_note,'')),''),coalesce(x.net_pay,0),coalesce(x.total_deduction,0),auth.uid())
  on conflict(payroll_result_id) do update set note=excluded.note,updated_by=auth.uid(),updated_at=now();
  return jsonb_build_object('id',x.id,'note',nullif(trim(coalesce(p_note,'')),''));
end $function$;
REVOKE ALL ON FUNCTION public.set_payroll_zero_pay_note(uuid,text) FROM PUBLIC;


CREATE OR REPLACE FUNCTION public.set_payroll_direct_deduction(p_run_id uuid, p_employee_id uuid, p_amount numeric, p_note text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare r public.payroll_runs%rowtype;
begin
  if not(public.is_super_admin() or public.has_role('function_admin'::public.app_role,'HCGA')) then
    raise exception 'Akses payroll ditolak';
  end if;
  select * into r from public.payroll_runs where id=p_run_id for update;
  if r.id is null or r.status not in('draft','revision') then
    raise exception 'Potongan langsung hanya dapat diubah pada payroll Draft/Revisi';
  end if;
  if not exists(select 1 from public.payroll_employee_results where payroll_run_id=p_run_id and employee_id=p_employee_id) then
    raise exception 'Karyawan tidak ada pada payroll ini';
  end if;
  if coalesce(p_amount,0)<=0 then
    delete from public.payroll_direct_deductions where payroll_run_id=p_run_id and employee_id=p_employee_id;
    return jsonb_build_object('deleted',true);
  end if;
  if length(trim(coalesce(p_note,'')))<5 then raise exception 'Keterangan potongan wajib diisi (min. 5 karakter)'; end if;
  insert into public.payroll_direct_deductions(payroll_run_id,employee_id,amount,note)
  values(p_run_id,p_employee_id,round(p_amount,2),trim(p_note))
  on conflict(payroll_run_id,employee_id) do update set amount=excluded.amount,note=excluded.note,updated_by=auth.uid(),updated_at=now();
  return jsonb_build_object('deleted',false,'amount',round(p_amount,2));
end $function$;
REVOKE ALL ON FUNCTION public.set_payroll_direct_deduction(uuid,uuid,numeric,text) FROM PUBLIC;


CREATE OR REPLACE FUNCTION public.payroll_result_apply_pph()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_run public.payroll_runs%rowtype;
  v_employee public.employees%rowtype;
  v_override public.payroll_employee_overrides%rowtype;
  v_category text;
  v_rate numeric;
  v_pph numeric;
  v_other numeric;
begin
  select r.* into v_run
  from public.payroll_runs r
  where r.id = new.payroll_run_id;

  -- Payroll final tidak boleh berubah karena trigger ini.
  if v_run.id is null or v_run.status not in ('draft','revision') then
    return new;
  end if;

  select e.* into v_employee
  from public.employees e
  where e.id = new.employee_id;

  if tg_op = 'UPDATE' then
    select o.* into v_override
    from public.payroll_employee_overrides o
    where o.payroll_result_id = new.id;
  end if;

  -- Kebijakan (27 Agu 2026): PPh21 berlaku untuk semua karyawan sejak awal bekerja,
  -- tidak ada lagi pembebasan otomatis 3 bulan pertama (baris ini sebelumnya duplikat
  -- dengan logika di calculate_payroll_workflow dan diam-diam membatalkan kebijakan itu
  -- setiap kali trigger ini jalan). Pembebasan hanya lewat pph_mode='company'/'manual'.
  if coalesce(v_override.pph_mode,'employee') = 'company' then
    v_pph := 0;
  elsif coalesce(v_override.pph_mode,'employee') = 'manual' then
    v_pph := greatest(coalesce(v_override.pph_manual_amount,0),0);
  else
    v_category := public.payroll_ter_category(v_employee.ptkp_code);
    v_rate := public.payroll_monthly_ter_rate(new.gross_income,v_category);

    -- Untuk bruto di luar rentang implementasi saat ini, pertahankan nilai
    -- yang sudah ada agar tidak merusak payroll bernominal besar.
    v_pph := case
      when v_rate is null then greatest(coalesce(new.pph21_amount,0),0)
      else round(greatest(coalesce(new.gross_income,0),0) * v_rate,2)
    end;
  end if;

  new.pph21_amount := v_pph;

  v_other :=
      coalesce(new.cash_advance,0)
    + coalesce(new.attendance_deduction,0)
    + coalesce(new.bpjs_health_amount,0)
    + coalesce(new.bpjs_employment_amount,0)
    + coalesce(new.deposit_amount,0)
    + coalesce(new.direct_deduction,0)
    + v_pph;

  new.total_deduction := round(v_other,2);
  new.net_pay := round(coalesce(new.gross_income,0)-v_other,2);

  return new;
end
$function$;


CREATE OR REPLACE FUNCTION public.calculate_payroll_workflow(p_run_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  r public.payroll_runs%rowtype; x record;
  v_base numeric; v_attendance numeric; v_fixed numeric; v_meal numeric;
  v_monthly numeric; v_regular numeric; v_arrears numeric; v_rate numeric;
  v_pph numeric; v_late numeric; v_unpaid numeric; v_attendance_cut numeric;
  v_loan numeric; v_deposit numeric; v_direct numeric; v_direct_note text; v_health numeric; v_tk numeric; n int:=0;
  v_maternity_days numeric; v_paid_days numeric;
begin
  if not(public.is_super_admin() or public.has_role('function_admin'::public.app_role,'HCGA')) then
    raise exception 'Akses payroll ditolak';
  end if;
  select * into r from public.payroll_runs where id=p_run_id for update;
  if r.id is null or r.status not in('draft','revision') then raise exception 'Payroll harus Draft/Revisi'; end if;
  if r.workflow_step not in('roster_checked','calculated','reviewing') then
    raise exception 'Tetapkan PPh/potongan dan periksa roster terlebih dahulu';
  end if;

  -- Resolve compensation first so attendance and BPJS use the same period snapshot.
  update public.payroll_employee_results z set
    base_salary=coalesce(c.base_salary,0),
    attendance_allowance=coalesce(c.attendance_allowance,0),
    fixed_allowance=coalesce(c.fixed_allowance,0),
    meal_allowance=coalesce(c.meal_allowance,0),
    monthly_gross=coalesce(c.base_salary,0)+coalesce(c.attendance_allowance,0)
      +coalesce(c.fixed_allowance,0)+coalesce(c.meal_allowance,0),
    bpjs_health_amount=round(greatest(coalesce(pc.bpjs_health_override,c.bpjs_health_base,0),0)*0.01,2),
    bpjs_employment_amount=round(greatest(coalesce(pc.bpjs_employment_override,c.bpjs_employment_base,0),0)*0.02,2),
    deposit_amount=coalesce(
      pc.deposit_override,
      (select a.amount_per_period
       from public.employee_deposit_accounts a
       where a.employee_id=e.id
         and a.status='active'
         and (a.start_period is null or a.start_period<=r.period_end)
       limit 1),
      c.monthly_deposit,
      0
    )
  from public.employees e
  left join lateral(
    select ec.* from public.employee_compensations ec
    where ec.employee_id=e.id and ec.effective_from<=r.period_end
      and(ec.effective_to is null or ec.effective_to>=r.period_start)
    order by ec.effective_from desc,ec.created_at desc limit 1
  ) c on true
  left join public.payroll_employee_period_controls pc
    on pc.employee_id=e.id and pc.period_start=r.period_start and pc.period_end=r.period_end
  where z.payroll_run_id=p_run_id and z.employee_id=e.id;

  perform public.recalculate_payroll_attendance_deductions(p_run_id);

  for x in
    select z.*,e.employee_no,e.join_date,coalesce(s.ter_category,'A') ter_category,
      coalesce(o.pph_mode,'employee') pph_mode,
      coalesce(o.pph_manual_amount,0) pph_manual,
      coalesce(o.lateness_mode,'system') lateness_mode,
      coalesce(o.lateness_occurrences,0) lateness_occurrences,
      coalesce(o.lateness_manual_amount,0) lateness_manual,
      pc.payable_days_override,pc.regular_gross_override,
      pc.attendance_deduction_override,pc.cash_advance_override,
      pc.deposit_override,pc.bpjs_health_override,pc.bpjs_employment_override,
      coalesce(pc.loan_deduction_enabled,true) loan_enabled
    from public.payroll_employee_results z
    join public.employees e on e.id=z.employee_id
    left join public.ptkp_statuses s on s.code=e.ptkp_code
    left join public.payroll_employee_overrides o on o.payroll_result_id=z.id
    left join public.payroll_employee_period_controls pc on pc.employee_id=z.employee_id
      and pc.period_start=r.period_start and pc.period_end=r.period_end
    where z.payroll_run_id=p_run_id
  loop
    v_base:=coalesce(x.base_salary,0); v_attendance:=coalesce(x.attendance_allowance,0);
    v_fixed:=coalesce(x.fixed_allowance,0); v_meal:=coalesce(x.meal_allowance,0);
    v_monthly:=v_base+v_attendance+v_fixed+v_meal;
    v_arrears:=coalesce((select sum(a.amount) from public.payroll_income_adjustments a
      where a.payroll_run_id=p_run_id and a.employee_id=x.employee_id),0);

    -- Cuti melahirkan dibayar setara gaji pokok saja (bukan paket penuh); hari lain (kerja,
    -- libur nasional, cuti tahunan/izin/sakit) tetap dibayar paket penuh seperti biasa.
    v_paid_days:=coalesce(x.payable_days_override,x.payable_days,0);
    v_maternity_days:=coalesce((
      select count(*) from public.attendance_daily ad
      where ad.employee_id=x.employee_id
        and ad.attendance_date between r.period_start and r.period_end
        and ad.status='maternity_leave'
        and coalesce(ad.payable_day,0)>0
    ),0);
    v_maternity_days:=least(v_maternity_days,v_paid_days);

    v_regular:=coalesce(x.regular_gross_override,
      round(
        v_monthly*greatest(v_paid_days-v_maternity_days,0)/greatest(coalesce(x.standard_work_days,26),1)
        + v_base*v_maternity_days/greatest(coalesce(x.standard_work_days,26),1)
      ,2));

    v_rate:=public.pph21_ter_rate(x.ter_category,v_regular);
    -- Kebijakan (27 Agu 2026): PPh21 berlaku untuk semua karyawan sejak awal bekerja
    -- (tidak ada lagi pembebasan otomatis 3 bulan pertama). HCGA tetap bisa membebaskan
    -- per-karyawan lewat opsi "Perusahaan" di Tetapkan PPh & Potongan (pph_mode='company')
    -- atau nominal manual (pph_mode='manual').
    v_pph:=case
      when x.pph_mode='company' then 0
      when x.pph_mode='manual' then greatest(x.pph_manual,0)
      else round((v_regular+v_arrears)*v_rate,0) end;

    v_unpaid:=coalesce(x.unpaid_attendance_deduction,0);
    v_late:=case x.lateness_mode
      when 'waived' then 0
      when 'manual' then greatest(x.lateness_manual,0)
      when 'occurrences' then round(greatest(x.lateness_occurrences,0)
        *v_monthly/greatest(coalesce(x.standard_work_days,26),1)*0.5,2)
      else coalesce(x.late_deduction,0) end;
    v_attendance_cut:=coalesce(x.attendance_deduction_override,round(v_unpaid+v_late,2));

    v_loan:=coalesce(x.cash_advance_override,case when x.loan_enabled then coalesce((
      select sum(i.amount) from public.employee_loan_installments i
      join public.employee_loans l on l.id=i.loan_id and l.employee_id=x.employee_id
      where i.payroll_run_id=p_run_id and i.status in('scheduled','paid')),0) else 0 end);
    v_deposit:=coalesce(x.deposit_override,x.deposit_amount,0);
    v_direct:=0; v_direct_note:=null;
    select dd.amount,dd.note into v_direct,v_direct_note from public.payroll_direct_deductions dd
      where dd.payroll_run_id=p_run_id and dd.employee_id=x.employee_id;
    v_direct:=coalesce(v_direct,0);
    v_health:=case when x.bpjs_health_override is not null
      then round(greatest(x.bpjs_health_override,0)*0.01,2) else coalesce(x.bpjs_health_amount,0) end;
    v_tk:=case when x.bpjs_employment_override is not null
      then round(greatest(x.bpjs_employment_override,0)*0.02,2) else coalesce(x.bpjs_employment_amount,0) end;

    update public.payroll_employee_results set
      payable_days=coalesce(x.payable_days_override,x.payable_days),
      prorated_gross=v_regular,arrears_amount=v_arrears,gross_income=v_regular+v_arrears,
      cash_advance=v_loan,attendance_deduction=v_attendance_cut,
      pph21_amount=v_pph,bpjs_health_amount=v_health,bpjs_employment_amount=v_tk,
      deposit_amount=v_deposit,direct_deduction=v_direct,direct_deduction_note=v_direct_note,
      total_deduction=round(v_loan+v_attendance_cut+v_pph+v_health+v_tk+v_deposit+v_direct,2),
      net_pay=round(v_regular+v_arrears-(v_loan+v_attendance_cut+v_pph+v_health+v_tk+v_deposit+v_direct),2),
      calculation_note=concat_ws(' | ',nullif(x.calculation_note,''),
        'Snapshot kompensasi periode '||to_char(r.period_end,'MM/YYYY'),
        'Potongan izin/alpa '||trim(to_char(v_unpaid,'FM999999999990.00')),
        'Denda terlambat '||trim(to_char(v_late,'FM999999999990.00')),
        case when v_maternity_days>0 and x.regular_gross_override is null then
          v_maternity_days||' hari cuti melahirkan dibayar gaji pokok ('||
          trim(to_char(v_base/greatest(coalesce(x.standard_work_days,26),1),'FM999999999990.00'))||
          '/hari); sisanya paket penuh'
        else null end)
    where id=x.id;
    n:=n+1;
  end loop;

  -- Kebijakan (27 Agu 2026, direvisi hari sama): payroll_payment_decisions/reviews TIDAK
  -- diisi otomatis di sini. Setiap kali payroll dihitung ulang (termasuk sesudah koreksi
  -- data seperti payable_days), semua baris kembali ke status default "Ditahan" sampai
  -- HCGA memeriksa dan mencentang ulang secara manual di layar Pratinjau & Persetujuan
  -- Pembayaran. Ini disengaja: HCGA ingin selalu meninjau ulang angka hasil hitung ulang
  -- sebelum menyetujui pembayaran, bukan langsung dianggap disetujui.
  update public.payroll_runs set workflow_step='reviewing' where id=p_run_id;
  return(select jsonb_build_object('updated',n,'gross',sum(gross_income),
    'deductions',sum(total_deduction),'net',sum(net_pay),'workflow_step','reviewing')
    from public.payroll_employee_results where payroll_run_id=p_run_id);
end $function$;


CREATE OR REPLACE FUNCTION public.clone_payroll_from_previous(p_source_run_id uuid, p_target_start date, p_target_end date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_source public.payroll_runs%rowtype;v_target uuid;v_count integer;v_start date;v_end date;
begin
 if not(public.is_super_admin()or public.has_role('function_admin'::public.app_role,'HCGA'))then raise exception'Akses payroll ditolak';end if;
 select*into v_source from public.payroll_runs where id=p_source_run_id and status<>'cancelled';
 if v_source.id is null then raise exception'Payroll sumber tidak ditemukan';end if;
 -- Backend is authoritative: caller date/timezone can never shift the 26-25 cycle.
 v_start:=(v_source.period_start+interval'1 month')::date;
 v_end:=(v_source.period_end+interval'1 month')::date;
 if extract(day from v_start)<>26 or extract(day from v_end)<>25 then raise exception'Payroll sumber bukan periode standar 26-25';end if;
 insert into public.payroll_runs(payroll_group,period_start,period_end,status,source_ref)
 values(v_source.payroll_group,v_start,v_end,'draft','COPY:'||v_source.id::text||' | Periode baku 26-25')
 on conflict(payroll_group,period_start,period_end)do update set source_ref=excluded.source_ref where public.payroll_runs.status='draft'
 returning id into v_target;
 if v_target is null then raise exception'Payroll target sudah diproses dan tidak boleh ditimpa';end if;
 insert into public.employee_compensations(
   employee_id,base_gross,effective_from,source_payroll_run_id,note,created_by,
   base_salary,attendance_allowance,fixed_allowance,meal_allowance,
   bpjs_health_base,bpjs_employment_base,monthly_deposit,meal_daily,variable_allowance,recurring_deduction
 )
 select
   per.employee_id,
   coalesce(nullif(per.monthly_gross,0),per.gross_income),
   v_start,
   v_source.id,
   'Baseline otomatis dari payroll '||v_source.period_start||' s.d. '||v_source.period_end,
   auth.uid(),
   coalesce(per.base_salary,0),
   coalesce(per.attendance_allowance,0),
   coalesce(per.fixed_allowance,0),
   coalesce(per.meal_allowance,0),
   coalesce(prev.bpjs_health_base,cur.bpjs_health_base,0),coalesce(prev.bpjs_employment_base,cur.bpjs_employment_base,0),
   coalesce(prev.monthly_deposit,cur.monthly_deposit,0),coalesce(prev.meal_daily,cur.meal_daily,0),
   coalesce(prev.variable_allowance,cur.variable_allowance,0),coalesce(prev.recurring_deduction,cur.recurring_deduction,0)
 from public.payroll_employee_results per
 left join lateral(
   select ec.* from public.employee_compensations ec
   where ec.employee_id=per.employee_id and ec.effective_from=v_start
   order by ec.created_at desc limit 1
 ) cur on true
 left join lateral(
   select ec.* from public.employee_compensations ec
   where ec.employee_id=per.employee_id and ec.effective_from<=v_source.period_end
     and(ec.effective_to is null or ec.effective_to>=v_source.period_start)
   order by ec.effective_from desc,ec.created_at desc limit 1
 ) prev on true
 where per.payroll_run_id=v_source.id
 on conflict(employee_id,effective_from)do update set
   base_gross=excluded.base_gross,source_payroll_run_id=excluded.source_payroll_run_id,note=excluded.note,
   base_salary=excluded.base_salary,attendance_allowance=excluded.attendance_allowance,
   fixed_allowance=excluded.fixed_allowance,meal_allowance=excluded.meal_allowance,
   bpjs_health_base=coalesce(excluded.bpjs_health_base,public.employee_compensations.bpjs_health_base),
   bpjs_employment_base=coalesce(excluded.bpjs_employment_base,public.employee_compensations.bpjs_employment_base),
   monthly_deposit=coalesce(excluded.monthly_deposit,public.employee_compensations.monthly_deposit),
   meal_daily=coalesce(excluded.meal_daily,public.employee_compensations.meal_daily),
   variable_allowance=coalesce(excluded.variable_allowance,public.employee_compensations.variable_allowance),
   recurring_deduction=coalesce(excluded.recurring_deduction,public.employee_compensations.recurring_deduction);
 insert into public.payroll_employee_results(payroll_run_id,employee_id,company_id,gross_income,pph21_amount,net_pay,bank_name,bank_account_no,monthly_gross,daily_rate,payable_days,standard_work_days,proration_basis,inactive_date_snapshot,calculation_note,deposit_amount,bpjs_health_amount,bpjs_employment_amount)
 select
   v_target,per.employee_id,per.company_id,per.gross_income,per.pph21_amount,per.net_pay,per.bank_name,per.bank_account_no,per.monthly_gross,per.daily_rate,
   fresh.payable_days,coalesce(per.standard_work_days,26),fresh.basis,emp.inactive_date,
   'Salinan payroll sebelumnya (termasuk PPh 21). '||coalesce(per.calculation_note,''),
   coalesce(
     (select a.amount_per_period from public.employee_deposit_accounts a
      where a.employee_id=per.employee_id and a.status='active'
        and(a.start_period is null or a.start_period<=v_end)
      limit 1),
     prev.monthly_deposit,0
   ),
   round(greatest(coalesce(prev.bpjs_health_base,0),0)*0.01,2),
   round(greatest(coalesce(prev.bpjs_employment_base,0),0)*0.02,2)
 from public.payroll_employee_results per
 join public.employees emp on emp.id=per.employee_id
 left join lateral(
   select ec.* from public.employee_compensations ec
   where ec.employee_id=per.employee_id and ec.effective_from<=v_source.period_end
     and(ec.effective_to is null or ec.effective_to>=v_source.period_start)
   order by ec.effective_from desc,ec.created_at desc limit 1
 ) prev on true
 cross join lateral(
   select
     case
       when emp.inactive_date=v_end then coalesce(per.standard_work_days,26)
       when emp.join_date between v_start and v_end
         or emp.inactive_date between v_start and v_end
       then least(coalesce(per.standard_work_days,26),greatest((
         select count(*)::numeric from public.attendance_daily ad
         where ad.employee_id=emp.id
           and ad.attendance_date between greatest(v_start,emp.join_date)
             and least(v_end,coalesce(emp.inactive_date,v_end))
           and coalesce(ad.payable_day,0)>0
       ),0))
       else coalesce(per.standard_work_days,26)
     end as payable_days,
     case
       when emp.join_date between v_start and v_end then'new_hire'
       when emp.inactive_date=v_end then'full_month_exit_on_cutoff'
       when emp.inactive_date between v_start and v_end then'mid_period_exit'
       else'full_period'
     end as basis
 )as fresh
 where per.payroll_run_id=v_source.id
 on conflict(payroll_run_id,employee_id)do update set company_id=excluded.company_id,gross_income=excluded.gross_income,pph21_amount=excluded.pph21_amount,net_pay=excluded.net_pay,bank_name=excluded.bank_name,bank_account_no=excluded.bank_account_no,monthly_gross=excluded.monthly_gross,daily_rate=excluded.daily_rate,payable_days=excluded.payable_days,standard_work_days=excluded.standard_work_days,proration_basis=excluded.proration_basis,inactive_date_snapshot=excluded.inactive_date_snapshot,calculation_note=excluded.calculation_note,deposit_amount=excluded.deposit_amount,bpjs_health_amount=excluded.bpjs_health_amount,bpjs_employment_amount=excluded.bpjs_employment_amount;
 get diagnostics v_count=row_count;
 return jsonb_build_object('source_run_id',v_source.id,'target_run_id',v_target,'employee_count',v_count,'period_start',v_start,'period_end',v_end,'status','draft');
end $function$;


CREATE OR REPLACE FUNCTION public.prepare_operational_period(p_period_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare p record;
begin
  select * into p from public.attendance_periods where id=p_period_id;
  if p.id is null then raise exception 'Periode absensi tidak ditemukan'; end if;
  insert into public.payroll_runs(period_start,period_end,status,source_ref)
  values(p.start_date,p.end_date,'draft','AUTO FROM ATTENDANCE PERIOD '||p.code)
  on conflict(payroll_group,period_start,period_end) do nothing;
  insert into public.operational_period_days(attendance_period_id,work_date,day_type,holiday_id,is_payable_day,notes)
  select p.id,d::date,
    case when h.holiday_type='collective_leave' then 'collective_leave'
         when h.id is not null then 'national_holiday'
         when extract(isodow from d) in (7) then 'off' else 'workday' end,
    h.id,
    case when h.id is not null or extract(isodow from d) in (7) then false else true end,
    coalesce(h.name,case when extract(isodow from d)=7 then 'OFF Mingguan' end)
  from generate_series(p.start_date,p.end_date,interval '1 day') d
  left join public.holidays h on h.holiday_date=d::date and h.is_national
  on conflict(attendance_period_id,work_date) do update set day_type=excluded.day_type,holiday_id=excluded.holiday_id,is_payable_day=excluded.is_payable_day,notes=excluded.notes;
end $function$;


CREATE OR REPLACE FUNCTION public.preview_payroll_roster(p_run_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare r public.payroll_runs%rowtype; result jsonb;
begin
  if not(public.is_super_admin() or public.has_role('function_admin'::public.app_role,'HCGA')) then raise exception 'Akses payroll ditolak'; end if;
  select * into r from public.payroll_runs where id=p_run_id;
  if r.id is null then raise exception 'Payroll tidak ditemukan'; end if;
  if r.status not in('draft','revision') then raise exception 'Roster hanya dapat diperiksa saat Draft/Revisi'; end if;

  select jsonb_build_object('run_id',r.id,'period_start',r.period_start,'period_end',r.period_end,
    'candidates',coalesce(jsonb_agg(to_jsonb(q) order by q.employee_no),'[]'::jsonb))
  into result from(
    select e.id employee_id,e.employee_no,e.full_name,c.name company,e.join_date,e.inactive_date,
      (x.id is not null) current_in_roster,
      (coalesce(e.join_date,r.period_start)<=r.period_end and
        (e.inactive_date is null or e.inactive_date>=r.period_start)) eligible,
      case
        when x.id is null and coalesce(e.join_date,r.period_start)<=r.period_end
          and(e.inactive_date is null or e.inactive_date>=r.period_start) then 'add'
        when x.id is not null and(
          coalesce(e.join_date,r.period_start)>r.period_end or
          (e.inactive_date is not null and e.inactive_date<r.period_start)) then 'remove'
        else 'keep'
      end recommendation,
      case
        when e.inactive_date is not null and e.inactive_date<r.period_start
          then 'Sudah nonaktif sebelum periode; keluarkan dan tidak tampil pada PPh/potongan'
        when e.inactive_date between r.period_start and r.period_end
          then 'Payroll terakhir; dibayar prorata sampai tanggal nonaktif'
        when e.join_date between r.period_start and r.period_end
          then 'Karyawan baru dalam periode; dihitung prorata sejak tanggal masuk'
        when e.join_date>r.period_end then 'Belum mulai bekerja pada periode ini'
        else 'Sesuai roster periode'
      end reason
    from public.employees e
    join public.companies c on c.id=e.company_id
    left join public.payroll_employee_results x on x.payroll_run_id=r.id and x.employee_id=e.id
    where c.payroll_group=r.payroll_group and (x.id is not null) or c.payroll_group=r.payroll_group and(
      coalesce(e.join_date,r.period_start)<=r.period_end and
      (e.inactive_date is null or e.inactive_date>=r.period_start))
  )q;
  return result;
end $function$;


CREATE OR REPLACE FUNCTION public.ensure_payroll_policy_roster(p_run_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
#variable_conflict use_column
declare
  v_run public.payroll_runs%rowtype;
  v_ids uuid[];
  v_result jsonb;
begin
  if not(public.is_super_admin() or public.has_role('function_admin'::public.app_role,'HCGA')) then
    raise exception 'Akses payroll ditolak';
  end if;

  select r.* into v_run
  from public.payroll_runs r
  where r.id=p_run_id
  for update;

  if v_run.id is null then raise exception 'Payroll tidak ditemukan'; end if;
  if v_run.status not in('draft','revision') then
    return jsonb_build_object('changed',false,'reason','payroll_locked');
  end if;
  if coalesce(v_run.workflow_step,'copied')<>'copied' then
    return jsonb_build_object('changed',false,'reason','policy_already_started');
  end if;
  if coalesce(v_run.source_ref,'') like '%POLICY-ROSTER-PREFILLED%' then
    return jsonb_build_object('changed',false,'reason','already_prefilled');
  end if;

  select array_agg(e.id order by e.employee_no) into v_ids
  from public.employees e
  join public.companies cg on cg.id=e.company_id and cg.payroll_group=v_run.payroll_group
  where coalesce(e.join_date,v_run.period_start)<=v_run.period_end
    and(e.inactive_date is null or e.inactive_date>=v_run.period_start);

  -- apply_payroll_roster memang mensyaratkan policy_set. Status ini hanya
  -- dipakai di dalam transaksi, lalu dikembalikan ke Tahap 2 (copied).
  update public.payroll_runs set workflow_step='policy_set' where id=p_run_id;
  v_result:=public.apply_payroll_roster(p_run_id,coalesce(v_ids,array[]::uuid[]));

  delete from public.payroll_run_history h
  where h.payroll_run_id=p_run_id and h.action='roster_validated';

  update public.payroll_runs
  set workflow_step='copied',
      source_ref=coalesce(source_ref,'')||' | POLICY-ROSTER-PREFILLED'
  where id=p_run_id;

  return coalesce(v_result,'{}'::jsonb)
    ||jsonb_build_object('changed',true,'workflow_step','copied');
end
$function$;


CREATE OR REPLACE FUNCTION public.get_payroll_entity_breakdown(p_run_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_run_id uuid;
  v_period_end date;
  v_period_start date;
  v_status text;
  v_rows jsonb;
  v_periods jsonb;
  v_privileged boolean;
  v_granted boolean;
begin
  v_privileged := public.is_super_admin() or public.has_role('function_admin'::public.app_role,'HCGA') or public.is_director();
  v_granted := exists (
    select 1 from public.payroll_report_access_grants g
    join public.app_users u on u.employee_id = g.employee_id
    where u.user_id = auth.uid() and u.status='active' and g.view_type = 'ENTITY_BREAKDOWN'
  );
  if not (v_privileged or v_granted) then
    raise exception 'Akses payroll ditolak';
  end if;

  if p_run_id is null then
    select id into v_run_id from public.payroll_runs
    where (v_privileged or status in ('approved','paid'))
    order by period_end desc limit 1;
  else
    v_run_id := p_run_id;
  end if;
  if v_run_id is null then
    return jsonb_build_object('run_id', null, 'rows', '[]'::jsonb, 'available_periods', '[]'::jsonb);
  end if;

  select period_start, period_end, status into v_period_start, v_period_end, v_status
  from public.payroll_runs where id = v_run_id;
  if v_period_end is null then
    raise exception 'Payroll tidak ditemukan';
  end if;
  if not v_privileged and coalesce(v_status,'') not in ('approved','paid') then
    raise exception 'Periode ini belum disetujui, belum dapat dilihat';
  end if;

  with base as (
    select
      coalesce(r.company,'Tanpa entitas') as entitas,
      r.employee_id, r.gross_income, r.bpjs_health_amount, r.bpjs_employment_amount,
      r.deposit_amount, r.direct_deduction, r.attendance_deduction, r.pph21_amount, r.total_deduction, r.net_pay, r.cash_advance,
      case when coalesce(r.net_pay,0) <= 0 then 0 else coalesce((
        select ec.bpjs_health_base from public.employee_compensations ec
        where ec.employee_id = r.employee_id and ec.effective_from <= v_period_end
        order by ec.effective_from desc limit 1
      ),0) end as bpjs_health_base,
      case when coalesce(r.net_pay,0) <= 0 then 0 else coalesce((
        select ec.bpjs_employment_base from public.employee_compensations ec
        where ec.employee_id = r.employee_id and ec.effective_from <= v_period_end
        order by ec.effective_from desc limit 1
      ),0) end as bpjs_employment_base
    from public.payroll_admin_detail r
    where r.payroll_run_id = v_run_id
  ),
  grouped as (
    select entitas, count(*) as jumlah_karyawan,
      count(*) filter (where coalesce(gross_income,0) > 0) as jumlah_dibayar,
      coalesce(sum(gross_income),0) as total_bruto,
      round(coalesce(sum(bpjs_health_base),0)*0.04,2) as iuran_perusahaan_kesehatan,
      round(coalesce(sum(bpjs_employment_base),0)*0.0424,2) as iuran_perusahaan_ketenagakerjaan,
      coalesce(sum(bpjs_health_amount),0) as iuran_karyawan_kesehatan,
      coalesce(sum(bpjs_employment_amount),0) as iuran_karyawan_ketenagakerjaan,
      coalesce(sum(deposit_amount),0) as deposit,
      coalesce(sum(cash_advance),0) as kasbon,
      coalesce(sum(attendance_deduction),0) as absensi,
      coalesce(sum(direct_deduction),0) as potongan_langsung,
      coalesce(sum(pph21_amount),0) as pph21,
      coalesce(sum(total_deduction),0) as total_potongan,
      coalesce(sum(net_pay),0) as total_netto
    from base group by entitas
    order by (entitas='Tanpa entitas'), entitas
  )
  select jsonb_agg(to_jsonb(grouped)) into v_rows from grouped;

  select coalesce(jsonb_agg(jsonb_build_object(
    'run_id', pr.id, 'period_start', pr.period_start, 'period_end', pr.period_end, 'status', pr.status, 'payroll_group', pr.payroll_group
  ) order by pr.period_end desc), '[]'::jsonb) into v_periods
  from public.payroll_runs pr
  where (v_privileged or pr.status in ('approved','paid'));

  return jsonb_build_object(
    'run_id', v_run_id, 'period_start', v_period_start, 'period_end', v_period_end, 'status', v_status,
    'rows', coalesce(v_rows,'[]'::jsonb), 'available_periods', v_periods,
    'company_rate_kesehatan', 0.04, 'company_rate_ketenagakerjaan', 0.0424
  );
end;
$function$;


CREATE OR REPLACE FUNCTION public.get_my_payslips()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_employee uuid;v_result jsonb;
begin
 select employee_id into v_employee from public.app_users where user_id=auth.uid()and status='active';if v_employee is null then return'[]';end if;
 select coalesce(jsonb_agg(to_jsonb(x)order by x.period_end desc),'[]')into v_result from(
  select pr.id payroll_run_id,per.id result_id,pr.period_start,pr.period_end,pr.status,per.gross_income,per.pph21_amount,greatest(per.total_deduction-per.pph21_amount,0)other_deductions,per.net_pay,emp.bank_name,(select co.name from public.companies co where co.id=per.company_id) company_name,pr.payroll_group,
   case when coalesce(emp.bank_account_no,'')=''then null when length(emp.bank_account_no)<=4 then repeat('*',length(emp.bank_account_no))else repeat('*',length(emp.bank_account_no)-4)||right(emp.bank_account_no,4)end bank_account_masked,
   per.base_salary,per.attendance_allowance,per.fixed_allowance,per.meal_allowance,per.cash_advance,per.attendance_deduction,per.bpjs_health_amount,per.bpjs_employment_amount,per.deposit_amount,per.direct_deduction,per.direct_deduction_note,per.total_deduction,per.payable_days,per.standard_work_days,per.proration_basis,
   per.maternity_leave_days,per.regular_pay_days,per.maternity_pay_amount,per.regular_pay_amount,
   li.installment_no loan_installment_no,ceil(l.principal_amount/l.installment_amount)::int loan_total_installments,l.principal_amount loan_principal,li.balance_after loan_balance_after
  from public.payroll_employee_results per join public.payroll_runs pr on pr.id=per.payroll_run_id
  join public.employees emp on emp.id=per.employee_id
  left join public.employee_loans l on l.employee_id=per.employee_id left join public.employee_loan_installments li on li.loan_id=l.id and li.payroll_run_id=pr.id
  where per.employee_id=v_employee and pr.status in('approved','paid')
 )x;return v_result;
end $function$;


CREATE OR REPLACE FUNCTION public.get_payroll_pph21_view(p_run_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_run_id uuid;
  v_period_start date;
  v_period_end date;
  v_status text;
  v_rows jsonb;
  v_periods jsonb;
  v_privileged boolean;
  v_granted boolean;
begin
  v_privileged := public.is_super_admin() or public.has_role('function_admin'::public.app_role,'HCGA') or public.is_director();
  v_granted := exists (
    select 1 from public.payroll_report_access_grants g
    join public.app_users u on u.employee_id = g.employee_id
    where u.user_id = auth.uid() and u.status='active' and g.view_type = 'PPH21'
  );
  if not (v_privileged or v_granted) then raise exception 'Akses laporan PPh 21 ditolak'; end if;

  if p_run_id is null then
    select id into v_run_id from public.payroll_runs
    where (v_privileged or status in ('approved','paid'))
    order by period_end desc limit 1;
  else
    v_run_id := p_run_id;
  end if;
  if v_run_id is null then
    return jsonb_build_object('run_id', null, 'rows', '[]'::jsonb, 'available_periods', '[]'::jsonb);
  end if;

  select period_start, period_end, status into v_period_start, v_period_end, v_status
  from public.payroll_runs where id = v_run_id;
  if not v_privileged and coalesce(v_status,'') not in ('approved','paid') then
    raise exception 'Periode ini belum disetujui, belum dapat dilihat';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'employee_no', r.employee_no, 'full_name', r.full_name, 'company', r.company,
    'ptkp_code', r.ptkp_code, 'id_number', r.id_number, 'gross_income', r.gross_income, 'pph21_amount', r.pph21_amount
  ) order by r.company, r.full_name), '[]'::jsonb) into v_rows
  from public.payroll_admin_detail r
  where r.payroll_run_id = v_run_id;

  select coalesce(jsonb_agg(jsonb_build_object(
    'run_id', pr.id, 'period_start', pr.period_start, 'period_end', pr.period_end, 'status', pr.status, 'payroll_group', pr.payroll_group
  ) order by pr.period_end desc), '[]'::jsonb) into v_periods
  from public.payroll_runs pr
  where (v_privileged or pr.status in ('approved','paid'));

  return jsonb_build_object(
    'run_id', v_run_id, 'period_start', v_period_start, 'period_end', v_period_end, 'status', v_status,
    'rows', v_rows, 'available_periods', v_periods
  );
end;
$function$;


CREATE OR REPLACE VIEW public.payroll_company_pph_summary AS
 SELECT r.id AS payroll_run_id,
    r.period_start,
    r.period_end,
    c.id AS company_id,
    c.code AS company_code,
    c.name AS company_name,
    count(*) AS employee_count,
    sum(x.gross_income) AS gross_income,
    sum(x.pph21_amount) AS pph21_total,
    sum(x.net_pay) AS net_pay_total,
    r.status,
    r.version_no,
    r.revision_reason,
    r.payroll_group
   FROM payroll_employee_results x
     JOIN payroll_runs r ON r.id = x.payroll_run_id
     JOIN companies c ON c.id = x.company_id
  GROUP BY r.id, r.period_start, r.period_end, c.id, c.code, c.name, r.status, r.version_no, r.revision_reason, r.payroll_group;


CREATE OR REPLACE VIEW public.payroll_admin_detail AS
 SELECT x.id,
    x.payroll_run_id,
    r.period_start,
    r.period_end,
    r.status,
    e.employee_no,
    e.full_name,
    e.ptkp_code,
    c.name AS company,
    p.name AS "position",
    x.base_salary,
    x.attendance_allowance,
    x.fixed_allowance,
    x.meal_allowance,
    x.monthly_gross,
    x.payable_days,
    x.prorated_gross,
    x.gross_income,
    x.cash_advance,
    x.attendance_deduction,
    x.pph21_amount,
    x.bpjs_health_amount,
    x.bpjs_employment_amount,
    x.deposit_amount,
        CASE
            WHEN COALESCE(d.approved, v.reviewed, false) AND d.manual_net_pay IS NOT NULL THEN GREATEST(round(COALESCE(x.gross_income, 0::numeric) - d.manual_net_pay, 2), 0::numeric)
            ELSE x.total_deduction
        END::numeric(18,2) AS total_deduction,
        CASE
            WHEN NOT COALESCE(d.approved, v.reviewed, false) THEN 0::numeric
            WHEN d.manual_net_pay IS NOT NULL THEN round(d.manual_net_pay, 2)
            ELSE x.net_pay
        END::numeric(18,2) AS net_pay,
    x.late_occurrences,
    x.chargeable_late_occurrences,
    x.unpaid_absence_days,
    e.bank_name,
    e.bank_account_no,
    x.calculation_note,
    x.employee_id,
    x.proration_basis,
    e.join_date,
    e.inactive_date,
    x.arrears_amount,
    r.workflow_step,
    COALESCE(d.approved, v.reviewed, false) AS reviewed,
    x.standard_work_days,
    d.note AS payment_note,
    d.manual_net_pay,
    d.system_net_pay,
    e.id_number,
    x.direct_deduction,
    x.direct_deduction_note,
    r.payroll_group
   FROM payroll_employee_results x
     JOIN payroll_runs r ON r.id = x.payroll_run_id
     JOIN employees e ON e.id = x.employee_id
     JOIN companies c ON c.id = x.company_id
     JOIN positions p ON p.id = e.position_id
     LEFT JOIN payroll_result_reviews v ON v.payroll_result_id = x.id
     LEFT JOIN payroll_payment_decisions d ON d.payroll_result_id = x.id;


DROP TRIGGER IF EXISTS trg_payroll_result_apply_pph ON public.payroll_employee_results;
CREATE TRIGGER trg_payroll_result_apply_pph BEFORE INSERT OR UPDATE OF gross_income, pph21_amount, cash_advance, attendance_deduction, bpjs_health_amount, bpjs_employment_amount, deposit_amount, direct_deduction ON public.payroll_employee_results FOR EACH ROW EXECUTE FUNCTION payroll_result_apply_pph();


DROP TRIGGER IF EXISTS trg_payroll_result_group_guard ON public.payroll_employee_results;
CREATE TRIGGER trg_payroll_result_group_guard BEFORE INSERT OR UPDATE OF payroll_run_id, employee_id ON public.payroll_employee_results FOR EACH ROW EXECUTE FUNCTION payroll_result_group_guard();


-- ASS deviation (decision D-ARTHA-RUN, option b): guided payroll per group.
CREATE FUNCTION public.create_guided_payroll(p_start date, p_end date, p_group text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
#variable_conflict use_column
declare
  v_group text := upper(trim(coalesce(p_group, '')));
  v_source_run public.payroll_runs%rowtype;
  v_result jsonb;
  v_target_id uuid;
begin
  if not (
    public.is_super_admin()
    or public.has_role('function_admin'::public.app_role, 'HCGA')
  ) then
    raise exception 'Akses payroll ditolak';
  end if;

  if v_group not in ('ARMADA', 'ARTHA') then
    raise exception 'Grup payroll tidak valid';
  end if;

  if not exists (
    select 1
    from public.attendance_periods as attendance_period
    where attendance_period.start_date = p_start
      and attendance_period.end_date = p_end
      and attendance_period.status = 'open'
  ) then
    raise exception 'Periode absensi belum dibuka';
  end if;

  if exists (
    select 1
    from public.payroll_runs as existing_run
    where existing_run.payroll_group = v_group
      and existing_run.period_start = p_start
      and existing_run.period_end = p_end
      and exists (
        select 1 from public.payroll_employee_results as per
        where per.payroll_run_id = existing_run.id
      )
  ) then
    raise exception 'Payroll % periode ini sudah dibuat', v_group;
  end if;

  if exists (
    select 1
    from public.payroll_runs as active_run
    where active_run.payroll_group = v_group
      and active_run.status not in ('paid', 'cancelled')
      and exists (
        select 1 from public.payroll_employee_results as per
        where per.payroll_run_id = active_run.id
      )
  ) then
    raise exception 'Selesaikan dan bayar payroll % yang aktif sebelum membuat periode berikutnya', v_group;
  end if;

  select previous_run.*
  into v_source_run
  from public.payroll_runs as previous_run
  where previous_run.payroll_group = v_group
    and previous_run.period_end < p_start
    and previous_run.status <> 'cancelled'
  order by previous_run.period_end desc
  limit 1;

  if v_source_run.id is null then
    raise exception 'Payroll % periode sebelumnya tidak ditemukan', v_group;
  end if;

  if v_source_run.status <> 'paid' then
    raise exception 'Payroll % periode sebelumnya belum dibayar', v_group;
  end if;

  if (v_source_run.period_start + interval '1 month')::date <> p_start
    or (v_source_run.period_end + interval '1 month')::date <> p_end
  then
    raise exception 'Periode harus berurutan tepat setelah payroll % sebelumnya', v_group;
  end if;

  v_result := public.clone_payroll_from_previous(
    v_source_run.id,
    p_start,
    p_end
  );
  v_target_id := (v_result ->> 'target_run_id')::uuid;

  update public.payroll_runs as target_run
  set
    workflow_step = 'copied',
    source_ref = coalesce(target_run.source_ref, '') || ' | GUIDED-PAYROLL'
  where target_run.id = v_target_id;

  return v_result || jsonb_build_object('workflow_step', 'copied', 'payroll_group', v_group);
end;
$function$;
REVOKE ALL ON FUNCTION public.create_guided_payroll(date,date,text) FROM PUBLIC;

-- V17.37 signature: unchanged grant; creates ARMADA payroll.
CREATE OR REPLACE FUNCTION public.create_guided_payroll(p_start date, p_end date)
 RETURNS jsonb
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select public.create_guided_payroll(p_start, p_end, 'ARMADA');
$function$;

COMMIT;
