begin;
set local lock_timeout='5s';

create table private.toll_dispatch_billing (
  company_id uuid not null, dispatch_id uuid not null, return_id uuid not null unique references public.toll_profile_returns(id),
  statement_id uuid not null references public.toll_statements(id), billing_basis text not null check(billing_basis in ('input_kg','output_kg')),
  billed_kg numeric(14,3) not null check(billed_kg>0), rate numeric(14,2) not null check(rate>0),
  sac text not null check(sac~'^[0-9]{6}$'), gst_percent numeric(5,2) not null check(gst_percent between 0 and 100),
  approved_by uuid not null, approved_at timestamptz not null default clock_timestamp(), note text not null,
  manifest jsonb not null, primary key(company_id,dispatch_id),
  foreign key(dispatch_id) references public.dispatches(id), foreign key(company_id,approved_by) references public.app_users(company_id,id)
);
alter table private.toll_dispatch_billing enable row level security;
create trigger fs_toll_dispatch_immutable before update or delete on private.toll_dispatch_billing
  for each row execute function private.fs_guard_append_only();
revoke all on private.toll_dispatch_billing from public,anon,authenticated,service_role;

create function public.approve_conversion_billing(p_dispatch uuid,p_challan text,p_statement text,p_sac text,p_gst numeric,p_note text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a record; d public.dispatches; o public.orders; j public.production_jobs; t public.toll_statements;
  m public.toll_profile_returns; billing private.toll_dispatch_billing; rate numeric; basis text; actual numeric;
  issued numeric; output numeric; loss numeric; scrap numeric; billed numeric; manifest jsonb; n integer; bad integer;
begin
  select * into a from private.ap_ctx(array['owner','admin','accounts']);
  if p_sac is null or p_sac!~'^[0-9]{6}$' or p_gst is null or p_gst not between 0 and 100 or p_gst<>round(p_gst,2)
    or length(btrim(coalesce(p_note,''))) not between 8 and 240
    or length(btrim(coalesce(p_challan,''))) not between 1 and 60 or length(btrim(coalesce(p_statement,''))) not between 1 and 60 then
    raise exception 'Enter the agreed statement, job-work challan, approved SAC, GST rate and evidence' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(a.company_id||':specialist',0));
  perform pg_advisory_xact_lock(hashtextextended('dispatch-invoice:'||a.company_id||':'||p_dispatch,0));
  select * into d from public.dispatches where (company_id,id)=(a.company_id,p_dispatch) for share;
  select * into o from public.orders where (company_id,id)=(a.company_id,d.order_id);
  select * into billing from private.toll_dispatch_billing where (company_id,dispatch_id)=(a.company_id,p_dispatch);
  if found then raise exception 'A conversion basis is already approved for this dispatch' using errcode='23514'; end if;
  if d.actual_dispatched_at is null or d.delivery_status in ('returned','damaged')
    or exists (select 1 from public.invoices where (company_id,dispatch_id)=(a.company_id,p_dispatch) and status<>'cancelled' and deleted_at is null) then
    raise exception 'Choose a dispatched, uninvoiced job-work shipment' using errcode='23514';
  end if;
  select * into t from public.toll_statements where (company_id,customer_id)=(a.company_id,o.customer_id)
    and lower(statement_number)=lower(btrim(p_statement)) and status='agreed' for share;
  if not found then raise exception 'The customer has no agreed statement with this number' using errcode='23514'; end if;
  begin
    select r.* into strict m from public.toll_profile_returns r join public.production_jobs pj on (pj.company_id,pj.id)=(r.company_id,r.production_job_id)
    where (r.company_id,r.customer_id,pj.order_id)=(a.company_id,o.customer_id,o.id) and lower(r.challan_ref)=lower(btrim(p_challan));
  exception when no_data_found or too_many_rows then
    raise exception 'Choose a unique returned-profile challan for the source order' using errcode='23514';
  end;
  select * into j from public.production_jobs where (company_id,id)=(a.company_id,m.production_job_id);
  select conversion_rate_per_kg,billing_basis into rate,basis from public.toll_agreements where (company_id,id)=(a.company_id,t.agreement_id);
  select coalesce(sum(quantity_kg) filter(where kind='issue'),0),coalesce(sum(quantity_kg) filter(where kind='output'),0),
    coalesce(sum(quantity_kg) filter(where kind='explained_loss'),0),coalesce(sum(quantity_kg) filter(where kind='scrap'),0)
  into issued,output,loss,scrap from public.toll_movements
  where (company_id,production_job_id,customer_id)=(a.company_id,j.id,o.customer_id) and status='active';
  if j.status<>'completed' or issued<=0 or output<=0 or issued<>output+loss+scrap
    or not exists (select 1 from jsonb_array_elements(coalesce(t.model->'jobs','[]')) x where x->>'job_id'=j.id::text
      and (x->>'issued_kg')::numeric=issued and (x->>'output_kg')::numeric=output) then
    raise exception 'Agree a statement with this completed and reconciled job before invoicing' using errcode='23514';
  end if;
  select count(*),count(*) filter(where p.operator_verified_at is null or private.packing_net_kg(p)<=0
    or not coalesce(p.source_record_id=j.id or (p.order_item_id=j.source_line_id and p.order_item_id is not null and not exists (
      select 1 from public.production_jobs other where (other.company_id,other.order_id,other.source_line_id)=(j.company_id,j.order_id,j.source_line_id)
        and other.id<>j.id and other.status<>'cancelled')),false)),coalesce(sum(private.packing_net_kg(p)),0)
  into n,bad,actual from public.packing_list_items p where (p.company_id,p.dispatch_id)=(a.company_id,p_dispatch);
  if n<1 or n>5000 or bad<>0 or actual<>m.quantity_kg then raise exception 'Packing must match the job, verified net kg and the return challan' using errcode='23514'; end if;
  if basis='input_kg' and actual<>output then
    raise exception 'An input-kg agreement requires a full-job return on one dispatch' using errcode='23514';
  end if;
  billed:=case when basis='input_kg' then issued else actual end;
  select jsonb_object_agg(x.id,jsonb_build_object('actual',x.kg,'billed',round(x.running*billed/actual,3)-round((x.running-x.kg)*billed/actual,3)))
  into manifest from (select p.id,private.packing_net_kg(p) kg,sum(private.packing_net_kg(p)) over(order by p.id) running
    from public.packing_list_items p where (p.company_id,p.dispatch_id)=(a.company_id,p_dispatch)) x;
  if exists(select 1 from jsonb_each(manifest) x where (x.value->>'billed')::numeric<=0) then
    raise exception 'The billed quantity rounds to zero on a packing line' using errcode='23514';
  end if;
  insert into private.toll_dispatch_billing(company_id,dispatch_id,return_id,statement_id,billing_basis,billed_kg,rate,sac,gst_percent,approved_by,note,manifest)
  values(a.company_id,p_dispatch,m.id,t.id,basis,billed,rate,p_sac,p_gst,a.actor_id,btrim(p_note),manifest);
  return jsonb_build_object('basis',basis,'billed_kg',billed,'rate',rate,'challan',m.challan_ref,'statement',t.statement_number);
end $$;

create function public.get_conversion_billing(p_dispatch uuid) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare a record; d public.dispatches; result jsonb;
begin
  select * into a from private.ap_ctx(array['owner','admin','accounts']);
  select * into d from public.dispatches where (company_id,id)=(a.company_id,p_dispatch);
  if d.id is null then return null; end if;
  select jsonb_build_object('state','approved','basis',t.billing_basis,'billed_kg',t.billed_kg,
    'rate',t.rate,'challan',r.challan_ref,'statement',s.statement_number) into result
  from private.toll_dispatch_billing t join public.toll_profile_returns r on (r.company_id,r.id)=(t.company_id,t.return_id)
  join public.toll_statements s on (s.company_id,s.id)=(t.company_id,t.statement_id)
  where (t.company_id,t.dispatch_id)=(a.company_id,p_dispatch);
  if result is not null then return result; end if;
  if exists(select 1 from public.toll_movements m join public.production_jobs j on (j.company_id,j.id)=(m.company_id,m.production_job_id)
    where (j.company_id,j.order_id)=(a.company_id,d.order_id) and m.kind='issue' and m.status='active') then
    return jsonb_build_object('state',case when d.actual_dispatched_at is null then 'await_dispatch' else 'review' end);
  end if;
  return null;
end $$;

create function public.get_invoice_stock_weight_evidence(p_invoice uuid) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare a record; result jsonb;
begin
  select * into a from private.ap_ctx(array['owner','admin','accounts']);
  select coalesce(jsonb_agg(to_jsonb(x)),'[]') into result from (
    select i.id,i.item_description,i.quantity,i.actual_weight,i.theoretical_weight
    from public.invoice_items i where (i.company_id,i.invoice_id)=(a.company_id,p_invoice) and i.line_kind='goods'
      and (i.actual_weight is not null or i.theoretical_weight is not null) order by i.id limit 10
  ) x;
  return result;
end $$;
revoke all on function public.get_invoice_stock_weight_evidence(uuid) from public,anon,authenticated,service_role;
grant execute on function public.get_invoice_stock_weight_evidence(uuid) to authenticated;

create function private.fs_invoice_line_basis(p public.packing_list_items)
returns table(weight_basis text, actual_kg numeric, theoretical_kg numeric, billed_kg numeric, billed_rate numeric,
  billed_total numeric, hsn_code text, gst_percent numeric, conversion boolean)
language sql stable set search_path=pg_catalog as $$
  select facts.basis,(weights.comparison->>'actual_kg')::numeric,(weights.comparison->>'theoretical_kg')::numeric,
    round(amount.kg,3),round(amount.rate,2),round(round(amount.kg,3)*round(amount.rate,2),2),
    coalesce(t.sac,nullif(oi.hsn_code,''),nullif(qi.hsn_code,''),nullif(pr.hsn_code,'')),
    coalesce(t.gst_percent,case when direct_order.order_id is not null then oi.gst_percent
      else coalesce(p.gst_percent,oi.gst_percent,qi.gst_percent,q.gst_percent) end),
    t.return_id is not null
  from public.dispatches d join public.orders o on (o.company_id,o.id)=(d.company_id,d.order_id)
  left join public.order_items oi on (oi.company_id,oi.id)=(p.company_id,p.order_item_id)
  left join public.quote_items qi on (qi.company_id,qi.id)=(p.company_id,p.quote_item_id)
  left join public.quotes q on (q.company_id,q.id)=(qi.company_id,qi.quote_id)
  left join public.aluminium_profiles pr on (pr.company_id,pr.id)=(p.company_id,p.profile_id)
  left join lateral (select order_id from private.direct_order_requests where (company_id,order_id)=(o.company_id,o.id) limit 1) direct_order on true
  left join private.toll_dispatch_billing t on (t.company_id,t.dispatch_id)=(d.company_id,d.id)
  cross join lateral (select private.weight_compare(p.number_of_pieces,
    coalesce(nullif(p.cut_length,0),p.net_length_m/nullif(p.number_of_pieces,0)),coalesce(nullif(pr.section_weight_kg_per_m,0),p.section_weight_kg_per_m),
    private.packing_net_kg(p),pr.weight_tolerance_percent) comparison) weights
  cross join lateral (select case when t.return_id is not null then t.billing_basis
    when exists (select 1 from public.toll_movements m join public.production_jobs j on (j.company_id,j.id)=(m.company_id,m.production_job_id)
      where (j.company_id,j.order_id)=(o.company_id,o.id) and m.kind='issue' and m.status='active') then 'conversion_approval_required'
    else coalesce(private.weight_invoice_basis(o.company_id,o.customer_id)->>'basis','legacy_packing') end basis) facts
  cross join lateral (select case facts.basis
    when 'actual_weighed' then (weights.comparison->>'actual_kg')::numeric
    when 'theoretical' then (weights.comparison->>'theoretical_kg')::numeric
    when 'legacy_packing' then coalesce(nullif(p.net_weight_kg,0),nullif(p.gross_weight_kg,0))
    when 'conversion_approval_required' then null
    else case when (t.manifest->p.id::text->>'actual')::numeric=private.packing_net_kg(p) then (t.manifest->p.id::text->>'billed')::numeric end end kg,
    coalesce(t.rate,p.net_rate) rate) amount
  where (d.company_id,d.id)=(p.company_id,p.dispatch_id)
$$;

create function private.fs_invoice_basis_for_view(p_line uuid)
returns table(weight_basis text, actual_kg numeric, theoretical_kg numeric, billed_kg numeric, billed_rate numeric,
  billed_total numeric, hsn_code text, gst_percent numeric, conversion boolean)
language sql stable security definer set search_path=pg_catalog as $$
  select basis.* from public.packing_list_items p cross join lateral private.fs_invoice_line_basis(p) basis
  where p.id=p_line and p.company_id=private.get_current_user_company_id() and private.get_current_user_dealer_id() is null
    and private.get_current_user_role() in ('owner','admin','accounts')
$$;
create or replace view public.invoice_dispatch_tax_basis_authorized with (security_barrier=true) as
select p.company_id,p.id packing_line_id,b.hsn_code,b.gst_percent::numeric(7,2),b.weight_basis,b.actual_kg,b.theoretical_kg,b.billed_kg,b.billed_rate,b.billed_total,b.conversion
from public.packing_list_items p cross join lateral private.fs_invoice_basis_for_view(p.id) b
where p.company_id=private.get_current_user_company_id();

create or replace function private.reviewed_invoice_source_fingerprint(p_company_id uuid,p_dispatch_id uuid) returns text
language plpgsql security definer set search_path=pg_catalog as $$
declare default_gst numeric; encoded text; n integer; invalid integer; blocked boolean;
begin
  select coalesce(s.default_gst_percent,18) into default_gst from public.company_settings s where s.company_id=p_company_id;
  default_gst:=coalesce(default_gst,18);
  if default_gst not between 0 and 100 then raise exception 'Company GST default is outside the supported range'; end if;
  select count(*),count(*) filter(where b.billed_kg is null or b.billed_kg<=0 or b.billed_rate is null or b.billed_rate<=0
      or b.hsn_code is null or b.hsn_code !~ '^([0-9]{4}|[0-9]{6}|[0-9]{8})$' or b.gst_percent is null or b.gst_percent not between 0 and 100),
    bool_or(b.weight_basis='conversion_approval_required'),
    string_agg('{"source_line_id":"'||p.id||'","quantity":"'||to_char(b.billed_kg,'FM999999999999990.000')||
      '","unit_rate":"'||to_char(b.billed_rate,'FM999999999999990.00')||
      '","line_total":"'||to_char(b.billed_total,'FM999999999999990.00')||
      '","hsn_code":"'||b.hsn_code||'","gst_percent":"'||to_char(round(b.gst_percent,2),'FM999999999999990.00')||'"}',',' order by p.id)
  into n,invalid,blocked,encoded from public.packing_list_items p cross join lateral private.fs_invoice_line_basis(p) b
  where (p.company_id,p.dispatch_id)=(p_company_id,p_dispatch_id);
  if n<1 or n>5000 then raise exception 'Dispatch manifest is empty or exceeds the review limit'; end if;
  if blocked then raise exception 'Approve the job-work conversion basis before invoicing'; end if;
  if invalid>0 then raise exception 'Every packed line needs a positive weight and rate with a supported GST rate'; end if;
  return md5('{"default_gst_percent":"'||to_char(round(default_gst,2),'FM999999999999990.00')||'","lines":['||encoded||']}');
end $$;

create or replace function private.canonicalize_invoice_tax_line()
returns trigger language plpgsql security definer set search_path=pg_catalog as $$
begin
  select b.hsn_code,b.gst_percent into new.hsn_code,new.gst_percent
  from public.packing_list_items p cross join lateral private.fs_invoice_line_basis(p) b
  where (p.company_id,p.id)=(new.company_id,new.source_line_id);
  if new.hsn_code is null or new.hsn_code !~ '^([0-9]{4}|[0-9]{6}|[0-9]{8})$' then
    raise exception 'Set a valid HSN or service code on every invoiced line';
  end if;
  if new.gst_percent is null or new.gst_percent not between 0 and 100 then
    raise exception 'Every invoiced source line requires a valid GST rate';
  end if;
  return new;
end $$;

revoke all on function public.approve_conversion_billing(uuid,text,text,text,numeric,text),public.get_conversion_billing(uuid) from public,anon,authenticated;
revoke all on function private.fs_invoice_line_basis(public.packing_list_items),private.fs_invoice_basis_for_view(uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.approve_conversion_billing(uuid,text,text,text,numeric,text),public.get_conversion_billing(uuid),private.fs_invoice_basis_for_view(uuid) to authenticated;


create or replace function private.canonicalize_invoice_packing_line()
returns trigger
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_company_id uuid;
  v_dispatch_id uuid;
  v_packing public.packing_list_items%rowtype;
  v_expected_quantity numeric(14,3);
  v_expected_rate numeric(14,2);
  v_expected_total numeric(14,2);
  basis record;
begin
  if tg_op = 'UPDATE' and new.invoice_id is distinct from old.invoice_id then
    raise exception 'Invoice lines cannot be moved between invoices';
  end if;

  select company_id, dispatch_id
  into v_company_id, v_dispatch_id
  from public.invoices
  where id = new.invoice_id;

  if not found or v_dispatch_id is null then
    raise exception 'Invoice lines require a dispatch-backed invoice';
  end if;
  if new.source_line_id is null then
    raise exception 'Invoice line must identify its packing row';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(
    'invoice-packing:' || new.invoice_id::text || ':' || new.source_line_id::text,
    0
  ));

  select *
  into v_packing
  from public.packing_list_items
  where id = new.source_line_id
    and company_id = v_company_id
    and dispatch_id = v_dispatch_id;

  if not found then
    raise exception 'Invoice line does not belong to the selected dispatch packing list';
  end if;

  select * into basis from private.fs_invoice_line_basis(v_packing);
  if basis.weight_basis='conversion_approval_required' then
    raise exception 'Approve the job-work conversion basis before invoicing';
  end if;
  v_expected_quantity:=coalesce(basis.billed_kg,0);
  v_expected_rate:=coalesce(basis.billed_rate,0);
  v_expected_total:=coalesce(basis.billed_total,0);

  if v_expected_quantity <= 0 or v_expected_rate <= 0 or v_expected_total <= 0 then
    raise exception 'Every packed line needs a positive shipped weight and commercial rate before invoicing';
  end if;
  if new.quantity is null or abs(new.quantity - v_expected_quantity) > 0.001
    or new.unit_rate is null or abs(new.unit_rate - v_expected_rate) > 0.01
    or new.line_total is null or abs(new.line_total - v_expected_total) > 0.01
  then
    raise exception 'Invoice quantity, rate, and total must match the immutable packing row';
  end if;
  if exists (
    select 1
    from public.invoice_items existing
    where existing.invoice_id = new.invoice_id
      and existing.source_line_id = v_packing.id
      and existing.id is distinct from new.id
  ) then
    raise exception 'A packing row can appear only once on an invoice';
  end if;

  new.company_id := v_company_id;
  new.source_record_id := v_dispatch_id;
  new.source_line_id := v_packing.id;
  new.profile_id := v_packing.profile_id;
  new.quantity := v_expected_quantity;
  new.unit_rate := v_expected_rate;
  new.line_total := v_expected_total;
  new.actual_weight:=basis.actual_kg;
  new.theoretical_weight:=basis.theoretical_kg;
  if basis.conversion then new.item_description:='Aluminium conversion service · '||v_packing.bundle_number; end if;
  return new;
end;
$$;

create or replace function private.add_invoice_charge_lines(p_invoice_id uuid, p_company_id uuid)
returns void
language plpgsql
security definer
set search_path = public, private
as $fn$
declare
  v_line record;
  v_kind text;
  v_amount numeric;
begin
  if exists(select 1 from public.invoices i join private.toll_dispatch_billing t on (t.company_id,t.dispatch_id)=(i.company_id,i.dispatch_id)
    where (i.company_id,i.id)=(p_company_id,p_invoice_id)) then return; end if;
  for v_line in
    select oi.id, oi.die_service_charge, oi.freight_charge
    from public.order_items oi
    where oi.company_id = p_company_id and oi.charges_billed_separately
      and oi.id in (select ii.order_item_id from public.invoice_items ii
        where ii.invoice_id = p_invoice_id and ii.company_id = p_company_id and ii.line_kind = 'goods')
    order by oi.id
  loop
    perform pg_advisory_xact_lock(hashtextextended('order-line-charges:' || v_line.id::text, 0));
    foreach v_kind in array array['die_charge','freight_charge'] loop
      v_amount := case v_kind when 'die_charge' then v_line.die_service_charge else v_line.freight_charge end;
      if coalesce(v_amount, 0) > 0 and not exists (
        select 1 from public.invoice_items other join public.invoices i on i.id = other.invoice_id and i.company_id = other.company_id
        where other.company_id = p_company_id and other.order_item_id = v_line.id and other.line_kind = v_kind
          and i.status <> 'cancelled' and i.deleted_at is null) then
        insert into public.invoice_items (company_id, invoice_id, order_item_id, line_kind, line_total)
        values (p_company_id, p_invoice_id, v_line.id, v_kind, v_amount);
      end if;
    end loop;
  end loop;
end;
$fn$;
revoke all on function private.add_invoice_charge_lines(uuid, uuid) from public, anon, authenticated;

create or replace function private.ap3_prepare_invoice_draft(p_company uuid, p_dispatch uuid)
returns jsonb language plpgsql security definer set search_path = public, private as $$
declare
  d public.dispatches%rowtype; o public.orders%rowtype; v_inv uuid; v_supply jsonb; v_fp text; v_block text; v_goods numeric; v_tax numeric; v_charges numeric;
  v_charge_tax numeric; v_lines integer; v_date date; v_due date; v_days integer; v_id uuid; v_lock date; v_status text;
begin
  select * into d from public.dispatches where id = p_dispatch and company_id = p_company;
  if d.id is null or d.actual_dispatched_at is null then return null; end if;
  select * into o from public.orders where id = d.order_id and company_id = p_company;
  if o.id is null or o.customer_id is null or o.opening_cutover_id is not null then return null; end if;
  v_inv := private.ap3_active_invoice(p_company, d.id);
  if v_inv is not null then
    update public.invoice_drafts set status = 'posted', invoice_id = v_inv, blocker = null, posted_at = coalesce(posted_at, clock_timestamp())
      where company_id = p_company and dispatch_id = d.id and status in ('open', 'blocked');
    return jsonb_build_object('state', 'posted', 'invoice_id', v_inv);
  end if;
  if d.delivery_status in ('returned', 'damaged') then
    update public.invoice_drafts set status = 'cancelled', blocker = null where company_id = p_company and dispatch_id = d.id and status in ('open', 'blocked');
    return jsonb_build_object('state', 'cancelled');
  end if;
  v_supply := private.ap3_derive_supply(p_company, o.customer_id);
  begin
    v_fp := private.reviewed_invoice_source_fingerprint(p_company, d.id);
  exception when others then
    v_fp := null; v_block := left(sqlerrm, 300);
  end;
  if v_block is null and not private.invoice_dispatch_is_billable(p_company, o.id, d.id) then
    v_block := 'The packing list is not ready for invoicing: every bundle needs its weight, rate and operator verification.';
  end if;
  if v_block is null and v_supply ->> 'supplier_state' is null then v_block := 'Set the company GST state before invoicing.'; end if;
  if v_block is null and v_supply ->> 'state' is null then v_block := 'The place of supply cannot be derived: the customer has no valid GSTIN and no recognised state.'; end if;
  select count(*), round(coalesce(sum(round(round(x.w, 3) * round(x.rate, 2), 2)), 0), 2), coalesce(sum(round(round(round(x.w, 3) * round(x.rate, 2), 2) * x.gst / 100, 2)), 0)
    into v_lines, v_goods, v_tax
    from (select b.billed_kg w,b.billed_rate rate,b.gst_percent gst
      from public.packing_list_items p cross join lateral private.fs_invoice_line_basis(p) b
      where p.company_id=p_company and p.dispatch_id=d.id) x;
  select coalesce(sum(c.amt), 0), coalesce(sum(round(c.amt * c.gst / 100, 2)), 0) into v_charges, v_charge_tax from (
    select ch.amt, coalesce(oi.gst_percent, (select s.default_gst_percent from public.company_settings s where s.company_id = p_company), 18) gst
    from public.order_items oi
    cross join lateral (values (oi.die_service_charge, 'die_charge'), (oi.freight_charge, 'freight_charge')) ch(amt, kind)
    where oi.company_id = p_company and oi.charges_billed_separately
      and not exists(select 1 from private.toll_dispatch_billing t where (t.company_id,t.dispatch_id)=(p_company,d.id)) and coalesce(ch.amt, 0) > 0
      and oi.id in (select p.order_item_id from public.packing_list_items p where p.company_id = p_company and p.dispatch_id = d.id)
      and not exists (select 1 from public.invoice_items other join public.invoices i on i.id = other.invoice_id and i.company_id = other.company_id
        where other.company_id = p_company and other.order_item_id = oi.id and other.line_kind = ch.kind and i.status <> 'cancelled' and i.deleted_at is null)) c;
  v_date := (d.actual_dispatched_at at time zone 'Asia/Kolkata')::date;
  v_lock := private.books_locked_through(p_company);
  if v_lock is not null and v_date <= v_lock then v_date := private.ist_today(); end if;
  select l.credit_days into v_days from public.customer_credit_limits l where l.company_id = p_company and l.customer_id = o.customer_id and l.status = 'active';
  v_due := case when v_days is not null then v_date + v_days end;
  v_status := case when v_block is null then 'open' else 'blocked' end;
  insert into public.invoice_drafts(company_id, dispatch_id, order_id, customer_id, gate_out_at, invoice_date, due_date, place_of_supply_state_code, supply_basis, source_fingerprint,
      goods_value, tax_value, charges_value, total_value, line_count, status, blocker)
    values (p_company, d.id, o.id, o.customer_id, d.actual_dispatched_at, v_date, v_due, v_supply ->> 'state', v_supply, v_fp, v_goods, v_tax + v_charge_tax, v_charges,
      v_goods + v_tax + v_charges + v_charge_tax, v_lines, v_status, v_block)
    on conflict (company_id, dispatch_id) do update set invoice_date = excluded.invoice_date, due_date = excluded.due_date,
      place_of_supply_state_code = excluded.place_of_supply_state_code, supply_basis = excluded.supply_basis, source_fingerprint = excluded.source_fingerprint,
      goods_value = excluded.goods_value, tax_value = excluded.tax_value, charges_value = excluded.charges_value, total_value = excluded.total_value,
      line_count = excluded.line_count, status = excluded.status, blocker = excluded.blocker, invoice_id = null, posted_at = null, refreshed_at = clock_timestamp()
      where invoice_drafts.status in ('open', 'blocked', 'cancelled')
    returning id into v_id;
  return jsonb_build_object('state', v_status, 'draft_id', v_id, 'blocker', v_block);
end;
$$;

commit;
