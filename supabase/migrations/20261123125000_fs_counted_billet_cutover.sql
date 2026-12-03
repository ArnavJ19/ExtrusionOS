begin;
set local lock_timeout='5s';

alter table public.cutover_opening_lines
  add column counted_billet_id uuid generated always as (case when posted_table='foundry_billets' then posted_id end) stored,
  add constraint fs_cutover_counted_billet_fk foreign key(company_id,counted_billet_id)
    references public.foundry_billets(company_id,id) on delete restrict;
create unique index fs_cutover_counted_billet_once on public.cutover_opening_lines(company_id,counted_billet_id)
  where counted_billet_id is not null;

create function private.fs_counted_opening_billet(
  p_company uuid,p_line jsonb,p_cutover_date date
) returns uuid language plpgsql stable set search_path=pg_catalog as $$
declare
  v_code text:=btrim(p_line->>'billet_code');
  v_weight numeric;
  v_billet public.foundry_billets;
  v_ledger public.stock_ledger_accounts;
  v_current numeric;
  v_cutover numeric;
begin
  if jsonb_typeof(p_line) is distinct from 'object' or p_line-array['billet_code','weight_kg']<>'{}'::jsonb
    or jsonb_typeof(p_line->'billet_code') is distinct from 'string' or length(v_code) not between 1 and 120
    or v_code ~ '[[:cntrl:]]' then
    raise exception 'AP: Enter the exact physical billet code and measured weight on each line.';
  end if;
  if jsonb_typeof(p_line->'weight_kg') is distinct from 'number' then
    raise exception 'AP: Enter the measured weight in kg for billet %.',v_code;
  end if;
  v_weight:=(p_line->>'weight_kg')::numeric;
  if v_weight not between 0.001 and 1000000 or v_weight<>round(v_weight,3) then
    raise exception 'AP: Enter a positive measured weight with at most three decimals for billet %.',v_code;
  end if;
  select * into v_billet from public.foundry_billets where company_id=p_company and billet_code=v_code;
  if not found then raise exception 'AP: Billet % is unavailable. Verify the physical billet code in Foundry.',v_code; end if;
  if v_billet.status not in ('cast','allocated') or v_billet.measured_weight_kg is distinct from v_weight then
    raise exception 'AP: Billet % is outside stores or its measured weight differs from the sheet.',v_code;
  end if;
  select * into v_ledger from public.stock_ledger_accounts
    where company_id=p_company and foundry_billet_id=v_billet.id and material_kind='foundry_billet' and unit='kg';
  if not found then raise exception 'AP: Billet % has no physical stock ledger account. Reconcile it before signing off.',v_code; end if;
  if p_cutover_date is not null and v_ledger.observed_opening_quantity<>0
    and (v_ledger.observed_at at time zone 'Asia/Kolkata')::date>p_cutover_date then
    raise exception 'AP: Billet % has an observed opening after the cut-over date. Reconcile the dated evidence before signing off.',v_code;
  end if;
  select v_ledger.observed_opening_quantity+coalesce(sum(quantity),0),
    v_ledger.observed_opening_quantity+coalesce(sum(quantity) filter(where occurred_on<=p_cutover_date),0)
    into v_current,v_cutover from public.stock_movements where company_id=p_company and account_id=v_ledger.id and unit='kg';
  if v_current<>v_weight or (p_cutover_date is not null and v_cutover<>v_weight) then
    raise exception 'AP: The physical ledger for billet % differs from the signed weight. Reconcile it before signing off.',v_code;
  end if;
  return v_billet.id;
end $$;
revoke all on function private.fs_counted_opening_billet(uuid,jsonb,date) from public,anon,authenticated;

create function private.fs_sign_counted_billet_cutover(p_company uuid,p_section uuid,p_date date)
returns void language plpgsql set search_path=pg_catalog as $$
declare
  v_line public.cutover_opening_lines;
  v_billet uuid;
begin
  if p_date>private.business_today() then raise exception 'AP: Sign off counted billets on or after the cut-over date.'; end if;
  if (select count(*) from public.cutover_opening_lines where company_id=p_company and section_id=p_section)
     <> (select count(distinct btrim(payload->>'billet_code')) from public.cutover_opening_lines where company_id=p_company and section_id=p_section) then
    raise exception 'AP: Reload billet stock with one line per physical billet code. Remove any repeated or aggregate lines.';
  end if;
  -- An allocation, issue or measured correction locks this same piece.
  perform 1 from public.foundry_billets b
    join public.cutover_opening_lines l on l.company_id=b.company_id and btrim(l.payload->>'billet_code')=b.billet_code
    where l.company_id=p_company and l.section_id=p_section order by b.id for update of b nowait;
  for v_line in select * from public.cutover_opening_lines where company_id=p_company and section_id=p_section order by row_number loop
    v_billet:=private.fs_counted_opening_billet(p_company,v_line.payload,p_date);
    if exists(select 1 from public.cutover_opening_lines where company_id=p_company and counted_billet_id=v_billet) then
      raise exception 'AP: Billet % already has a signed cut-over count.',v_line.payload->>'billet_code';
    end if;
    update public.cutover_opening_lines set posted_table='foundry_billets',posted_id=v_billet
    where company_id=p_company and id=v_line.id;
  end loop;
exception when lock_not_available then
  raise exception 'AP: A counted billet is being allocated or moved. Refresh its stock record and retry the sign-off.';
end $$;
revoke all on function private.fs_sign_counted_billet_cutover(uuid,uuid,date) from public,anon,authenticated;

do $patch$
declare item record; definition text; original text; replacement text;
begin
  for item in select * from (values
    ('private.ap_cutover_check_line(uuid,text,jsonb)'::regprocedure,
      $old$    if coalesce((v ->> 'weight_kg')::numeric, 0) <= 0 then return 'Weight must be above zero'; end if;
    if exists (select 1 from public.billet_batches x where x.company_id = p_company and upper(x.batch_number) = upper(v ->> 'batch_number')) then return 'Billet batch number already exists'; end if;$old$,
      $new$    begin
      perform private.fs_counted_opening_billet(p_company,v,null);
    exception when raise_exception then
      return substring(sqlerrm from 5);
    end;$new$),
    ('private.ap_cutover_post(uuid,uuid,public.cutover_plans,public.cutover_sections)'::regprocedure,
      $old$begin
  for l in select * from public.cutover_opening_lines where section_id = p_section.id order by row_number loop$old$,
      $new$begin
  if p_section.section='billet_stock' then
    perform private.fs_sign_counted_billet_cutover(p_company,p_section.id,p_plan.cutover_date);
    return;
  end if;
  for l in select * from public.cutover_opening_lines where section_id = p_section.id order by row_number loop$new$),
    ('private.ap_cutover_post(uuid,uuid,public.cutover_plans,public.cutover_sections)'::regprocedure,
      $old$    elsif p_section.section = 'billet_stock' then
      insert into public.billet_batches(company_id, batch_number, alloy, temper, diameter_mm, length_mm, total_weight_kg, available_weight_kg, heat_number, received_date, status, notes)
      values (p_company, upper(v ->> 'batch_number'), coalesce(nullif(v ->> 'alloy', ''), '6063'), coalesce(nullif(v ->> 'temper', ''), 'F'), nullif(v ->> 'diameter_mm', '')::numeric,
        nullif(v ->> 'length_mm', '')::numeric, (v ->> 'weight_kg')::numeric, (v ->> 'weight_kg')::numeric, nullif(v ->> 'heat_number', ''), p_plan.cutover_date, 'available',
        'Opening balance at cut-over') returning id into v_id;
      update public.cutover_opening_lines set posted_table = 'billet_batches', posted_id = v_id where id = l.id;
$old$,$new$$new$),
    ('private.ap_cutover_totals(uuid,text,boolean)'::regprocedure,
      $old$when 'billet_stock' then bb.total_weight_kg$old$,
      $new$when 'billet_stock' then coalesce(piece.measured_weight_kg,bb.total_weight_kg)$new$),
    ('private.ap_cutover_totals(uuid,text,boolean)'::regprocedure,
      $old$    left join public.billet_batches bb on l.posted_table = 'billet_batches' and bb.id = l.posted_id$old$,
      $new$    left join public.billet_batches bb on l.posted_table = 'billet_batches' and bb.id = l.posted_id and bb.company_id=l.company_id
    left join public.foundry_billets piece on (piece.company_id,piece.id)=(l.company_id,l.counted_billet_id)$new$),
    ('public.ap_cutover(text,jsonb)'::regprocedure,
      $old$    for v_row in select x from jsonb_array_elements(p_payload -> 'rows') x loop$old$,
      $new$    if v_section='billet_stock' and jsonb_array_length(p_payload -> 'rows')>0 then
      if jsonb_typeof(p_payload->'control'->'quantity') is distinct from 'number'
        or (p_payload->'control'->>'quantity')::numeric<=0
        or (p_payload->'control'->>'quantity')::numeric<>round((p_payload->'control'->>'quantity')::numeric,3) then
        raise exception 'AP: Enter the signed billet weight with at most three decimals.';
      end if;
      if exists(select 1 from jsonb_array_elements(p_payload->'rows') x group by btrim(x->'values'->>'billet_code') having count(*)>1) then
        raise exception 'AP: List each physical billet code only once on the signed sheet.';
      end if;
    end if;
    for v_row in select x from jsonb_array_elements(p_payload -> 'rows') x loop$new$),
    ('public.ap_cutover(text,jsonb)'::regprocedure,
      $old$    v_loaded := private.ap_cutover_totals(s.id, v_section, false);$old$,
      $new$    if v_section='billet_stock' and s.control_quantity is null and s.control_count>0 then
      raise exception 'AP: Reload billet stock with the signed measured weight.';
    end if;
    v_loaded := private.ap_cutover_totals(s.id, v_section, false);$new$),
    ('public.ap_cutover(text,jsonb)'::regprocedure,
      $old$    if s.status = 'signed_off' then
      if v_section = 'die_custody' then$old$,
      $new$    if s.status = 'signed_off' and not (v_section='billet_stock' and not exists(
        select 1 from public.cutover_opening_lines where section_id=s.id and company_id=c.company_id
          and posted_table is distinct from 'foundry_billets')) then
      if v_section = 'die_custody' then$new$),
    ('public.ap_cutover(text,jsonb)'::regprocedure,
      $old$else execute format('delete from public.%I where company_id = $1 and id = any($2)', v_table) using c.company_id,v_ids; end if;$old$,
      $new$elsif v_section='billet_stock' then
      update public.billet_batches set status='cancelled',available_weight_kg=0
      where company_id=c.company_id and id=any(v_ids);
    else execute format('delete from public.%I where company_id = $1 and id = any($2)', v_table) using c.company_id,v_ids; end if;$new$),
    ('public.get_physical_billet_stock_reconciliation(integer,text,text)'::regprocedure,
      $old$a.observed_opening_quantity,a.observed_opening_quantity+coalesce(m.quantity,0) ledger_balance,$old$,
      $new$a.observed_opening_quantity,a.observed_opening_quantity+coalesce(m.quantity,0) ledger_balance,
      signed.opening_count_kg,signed.opening_count_date,$new$),
    ('public.get_physical_billet_stock_reconciliation(integer,text,text)'::regprocedure,
      $old$else 'observed_opening_pending_acceptance' end state$old$,
      $new$when signed.opening_count_date is not null then 'opening_count_verified'
        else 'observed_opening_pending_acceptance' end state$new$),
    ('public.get_physical_billet_stock_reconciliation(integer,text,text)'::regprocedure,
      $old$left join lateral(select sum(quantity) quantity from public.stock_movements where company_id=c and account_id=a.id) m on true$old$,
      $new$left join lateral(select sum(quantity) quantity from public.stock_movements where company_id=c and account_id=a.id) m on true
      left join lateral (
        select (l.payload->>'weight_kg')::numeric opening_count_kg,p.cutover_date opening_count_date
        from public.cutover_opening_lines l
        join public.cutover_sections s on s.company_id=l.company_id and s.id=l.section_id
        join public.cutover_plans p on p.company_id=s.company_id and p.id=s.plan_id
        where l.company_id=b.company_id and l.counted_billet_id=b.id and s.section='billet_stock' and s.status='signed_off'
      ) signed on true$new$),
    ('public.get_physical_billet_stock_reconciliation(integer,text,text)'::regprocedure,
      $old$Issued work in progress, other materials, signed openings and plant mass balance remain separate acceptance gates.$old$,
      $new$Signed cut-over counts appear where the sheet was matched to the physical billet. Issued work in progress, other material counts and plant mass balance remain separate.$new$)
  ) as fragments(target,original,replacement) loop
    definition:=replace(pg_get_functiondef(item.target),E'\r\n',E'\n');
    original:=replace(item.original,E'\r\n',E'\n');
    replacement:=replace(item.replacement,E'\r\n',E'\n');
    if length(definition)-length(replace(definition,original,''))<>length(original) then
      raise exception 'Unexpected definition for % at %',item.target,left(original,100);
    end if;
    execute replace(definition,original,replacement);
  end loop;
end $patch$;

commit;
