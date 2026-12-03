begin;

alter table public.tenders add column quote_id uuid,
  add constraint fs_tender_quote_fk foreign key(company_id,quote_id) references public.quotes(company_id,id);
alter table public.export_orders add column quote_id uuid,
  add constraint fs_export_quote_fk foreign key(company_id,quote_id) references public.quotes(company_id,id);
create index fs_tender_quote on public.tenders(company_id,quote_id);
create index fs_export_quote on public.export_orders(company_id,quote_id);

-- Existing orphan links stay available for explicit review. Valid historical links can inherit the order's quote.
update public.tenders t set quote_id=o.quote_id from public.orders o join public.quotes q
  on (q.company_id,q.id,q.customer_id)=(o.company_id,o.quote_id,o.customer_id)
where (t.company_id,t.converted_order_id)=(o.company_id,o.id) and o.deleted_at is null and q.deleted_at is null;
update public.export_orders e set quote_id=o.quote_id from public.orders o join public.quotes q
  on (q.company_id,q.id,q.customer_id)=(o.company_id,o.quote_id,o.customer_id)
where (e.company_id,e.order_id)=(o.company_id,o.id) and o.deleted_at is null and q.deleted_at is null;
do $$
begin
  if not exists(select 1 from public.tenders t where t.converted_order_id is not null
    and not exists(select 1 from public.orders o where (o.company_id,o.id)=(t.company_id,t.converted_order_id))) then
    alter table public.tenders validate constraint fs_tender_order_fk;
  end if;
  if not exists(select 1 from public.export_orders e where e.order_id is not null
    and not exists(select 1 from public.orders o where (o.company_id,o.id)=(e.company_id,e.order_id))) then
    alter table public.export_orders validate constraint fs_export_order_fk;
  end if;
end $$;

create function private.fs_check_tender_export_link() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
declare order_id uuid; o public.orders; q public.quotes;
begin
  if tg_table_name='tenders' then order_id:=new.converted_order_id; else order_id:=new.order_id; end if;
  if order_id is not null then
    select * into o from public.orders where (company_id,id)=(new.company_id,order_id) and deleted_at is null;
    if not found then raise exception 'Order is unavailable for this company' using errcode='23503'; end if;
    if new.quote_id is null then new.quote_id:=o.quote_id; end if;
    if new.quote_id is distinct from o.quote_id then
      raise exception 'The quotation must match the source on the sales order' using errcode='23514';
    end if;
  end if;
  if new.quote_id is not null then
    select * into q from public.quotes where (company_id,id)=(new.company_id,new.quote_id) and deleted_at is null;
    if not found or (order_id is not null and q.customer_id is distinct from o.customer_id) then
      raise exception 'Quotation is unavailable for the selected customer' using errcode='23503';
    end if;
  end if;
  return new;
end $$;
create trigger fs_tender_preserve_lineage before insert or update of quote_id,converted_order_id,company_id on public.tenders
  for each row execute function private.fs_check_tender_export_link();
create trigger fs_export_preserve_lineage before insert or update of quote_id,order_id,company_id on public.export_orders
  for each row execute function private.fs_check_tender_export_link();

create function private.fs_service_module_is_enabled(c uuid,p_module text) returns boolean
language sql stable security definer set search_path=pg_catalog as $$
  select c is not null and p_module in ('export_docs','tender_management') and coalesce(
    (select f.is_enabled from public.feature_flags f where (f.company_id,f.module_name)=(c,p_module)),true);
$$;
grant execute on function private.fs_service_module_is_enabled(uuid,text) to authenticated;
revoke all on function private.fs_service_module_is_enabled(uuid,text) from public,anon;

create policy fs_tender_staff_scope on public.tenders as restrictive for all to authenticated
using (company_id=private.get_current_user_company_id() and private.get_current_user_dealer_id() is null
  and private.get_current_user_role() in ('owner','admin','sales_manager') and private.fs_service_module_is_enabled(company_id,'tender_management'))
with check (company_id=private.get_current_user_company_id() and private.get_current_user_dealer_id() is null
  and private.get_current_user_role() in ('owner','admin','sales_manager') and private.fs_service_module_is_enabled(company_id,'tender_management'));
create policy fs_tender_document_scope on public.tender_documents as restrictive for all to authenticated
using (exists(select 1 from public.tenders p where (p.company_id,p.id)=(tender_documents.company_id,tender_id)))
with check (exists(select 1 from public.tenders p where (p.company_id,p.id)=(tender_documents.company_id,tender_id)));
create policy fs_tender_checklist_scope on public.tender_checklist_items as restrictive for all to authenticated
using (exists(select 1 from public.tenders p where (p.company_id,p.id)=(tender_checklist_items.company_id,tender_id)))
with check (exists(select 1 from public.tenders p where (p.company_id,p.id)=(tender_checklist_items.company_id,tender_id)));
create policy fs_export_staff_scope on public.export_orders as restrictive for select to authenticated
using (company_id=private.get_current_user_company_id() and private.get_current_user_dealer_id() is null
  and private.get_current_user_role() in ('owner','admin','sales_manager','dispatch_manager') and private.fs_service_module_is_enabled(company_id,'export_docs'));
create policy fs_export_document_scope on public.export_documents as restrictive for select to authenticated
using (exists(select 1 from public.export_orders p where (p.company_id,p.id)=(export_documents.company_id,export_order_id)));
revoke insert,update,delete,truncate on public.export_orders,public.export_documents from public,anon,authenticated;

create function public.fs_commercial_register(p_kind text,p_command text,p_payload jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare
  c uuid:=private.commercial_actor(case when p_kind='export' then array['owner','admin','sales_manager','dispatch_manager']
    else array['owner','admin','sales_manager'] end);
  r text:=private.get_current_user_role();
  p_id uuid:=(p_payload->>'id')::uuid; p_order uuid:=(p_payload->>'order')::uuid; p_quote uuid:=(p_payload->>'quote')::uuid;
  p_page int:=coalesce((p_payload->>'page')::int,1);
  term text:=lower(left(coalesce(p_payload->>'search',''),80));
  o public.orders; q public.quotes; e public.export_orders; t public.tenders;
  doc public.export_documents; v_path text:=p_payload->>'path'; v_kind text:=p_payload->>'document';
  customer text; rows jsonb;
begin
  if p_kind is null or p_kind not in ('tender','export')
    or not private.fs_service_module_is_enabled(c,case when p_kind='export' then 'export_docs' else 'tender_management' end) then
    raise exception 'This commercial module is unavailable' using errcode='42501';
  end if;
  if p_page not between 1 and 10000 then raise exception 'Invalid page' using errcode='22023'; end if;
  if p_command='options' then
    return jsonb_build_object('quotes',coalesce((select jsonb_agg(to_jsonb(q0)) from (
      select id,quote_number from public.quotes where company_id=c and deleted_at is null
        and (id=p_quote or position(term in lower(quote_number))>0) order by (id=p_quote) desc nulls last,created_at desc,id limit 50
    ) q0),'[]'::jsonb),'orders',coalesce((select jsonb_agg(to_jsonb(o0)) from (
      select id,order_number,quote_id from public.orders where company_id=c and deleted_at is null
        and (id=p_order or position(term in lower(order_number))>0) order by (id=p_order) desc nulls last,order_date desc,id limit 50
    ) o0),'[]'::jsonb));
  elsif p_command='list' and p_kind='tender' then
    select coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) into rows from (
      select t0.id,t0.tender_number,t0.tender_title,t0.issuing_authority,t0.submission_deadline,t0.status,
        q0.id quote_id,q0.quote_number,o0.id converted_order_id,o0.order_number,
        t0.converted_order_id is not null and o0.id is null link_needs_review
      from public.tenders t0 left join public.quotes q0 on (q0.company_id,q0.id)=(t0.company_id,t0.quote_id) and q0.deleted_at is null
      left join public.orders o0 on (o0.company_id,o0.id)=(t0.company_id,t0.converted_order_id) and o0.deleted_at is null
      where t0.company_id=c and (p_id is null or p_id=t0.id) and (p_quote is null or p_quote=q0.id) and (p_order is null or p_order=o0.id)
        and position(term in lower(t0.tender_number||' '||t0.tender_title))>0
      order by t0.submission_deadline,t0.id limit 10 offset (p_page-1)*10
    ) x;
  elsif p_command='list' then
    select coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) into rows from (
      select e0.id,e0.export_customer_name,e0.destination_country,e0.incoterm,e0.port_of_loading,e0.port_of_discharge,
        e0.shipment_mode,e0.container_number,e0.seal_number,e0.shipping_bill_number,e0.commercial_invoice_number,
        e0.total_value,e0.currency,e0.payment_status,e0.status,e0.estimated_ship_date,e0.actual_ship_date,
        o0.id order_id,o0.order_number,q0.id quote_id,q0.quote_number,
        e0.order_id is not null and o0.id is null link_needs_review,
        (select coalesce(jsonb_agg(to_jsonb(df) order by df.created_at desc,df.id),'[]'::jsonb) from (
          select d.id,d.document_type,d.status,d.file_url like (c::text||'/export/'||e0.id||'/%') as downloadable,d.created_at
          from public.export_documents d where (d.company_id,d.export_order_id)=(c,e0.id)
          order by d.created_at desc,d.id limit 30
        ) df) documents
      from public.export_orders e0 left join public.orders o0 on (o0.company_id,o0.id)=(e0.company_id,e0.order_id) and o0.deleted_at is null
      left join public.quotes q0 on (q0.company_id,q0.id)=(e0.company_id,e0.quote_id) and q0.deleted_at is null
      where e0.company_id=c and (p_id is null or p_id=e0.id) and (p_quote is null or p_quote=q0.id) and (p_order is null or p_order=o0.id)
        and position(term in lower(e0.export_customer_name||' '||e0.destination_country||' '||coalesce(o0.order_number,'')))>0
      order by e0.created_at desc,e0.id limit 10 offset (p_page-1)*10
    ) x;
  end if;
  if p_command='list' then return jsonb_build_object('rows',rows); end if;

  if p_kind='tender' and p_command='link' then
    if p_quote is null and p_order is null then raise exception 'Select a quotation or sales order' using errcode='22023'; end if;
    update public.tenders set quote_id=p_quote,converted_order_id=p_order,updated_at=now() where (company_id,id)=(c,p_id) returning * into t;
    if not found then raise exception 'Tender unavailable' using errcode='P0002'; end if;
    perform private.fs_service_audit(c,'tender_link_recorded','tender',p_id,
      jsonb_build_object('quote_id',t.quote_id,'order_id',t.converted_order_id));
    return jsonb_build_object('id',p_id);
  elsif p_kind='export' and p_command in ('save','file.prepare','file.record','file.verify','file.download') then
    if p_id is not null then
      select * into e from public.export_orders where (company_id,id)=(c,p_id);
      if not found then raise exception 'Export record unavailable' using errcode='P0002'; end if;
    end if;
    if p_command='save' then
      if p_quote is null and p_order is null then raise exception 'Select a quotation or sales order' using errcode='22023'; end if;
      if p_order is not null then
        select * into o from public.orders where (company_id,id)=(c,p_order) and deleted_at is null;
        if not found then raise exception 'Sales order unavailable' using errcode='P0002'; end if;
        p_quote:=coalesce(p_quote,o.quote_id);
      end if;
      if p_quote is not null then
        select * into q from public.quotes where (company_id,id)=(c,p_quote) and deleted_at is null;
        if not found then raise exception 'Quotation unavailable' using errcode='P0002'; end if;
      end if;
      select coalesce(k.company_name,k.customer_name) into customer from public.customers k
      where (k.company_id,k.id)=(c,coalesce(o.customer_id,q.customer_id)) and k.deleted_at is null;
      if customer is null or length(btrim(coalesce(p_payload->>'country',''))) not between 2 and 80
        or nullif(p_payload->>'value','') is null or (p_payload->>'value')::numeric<0
        or (p_payload->>'value')::numeric::text in ('NaN','Infinity','-Infinity') then
        raise exception 'Record a customer, country and non-negative shipment value' using errcode='22023';
      end if;
      if p_payload->>'status' in ('shipped','in_transit','delivered','completed') and (
        p_order is null or not exists(select 1 from public.dispatches d where (d.company_id,d.order_id)=(c,p_order)
          and d.actual_dispatched_at is not null)
        or nullif(p_payload->>'actual','') is null) then
        raise exception 'A released dispatch and actual ship date are required' using errcode='22023';
      end if;
      insert into public.export_orders(id,company_id,order_id,quote_id,export_customer_name,destination_country,incoterm,
        shipment_mode,port_of_loading,port_of_discharge,container_number,seal_number,shipping_bill_number,commercial_invoice_number,
        status,payment_status,currency,total_value,estimated_ship_date,actual_ship_date)
      values(coalesce(p_id,gen_random_uuid()),c,p_order,p_quote,customer,btrim(p_payload->>'country'),p_payload->>'incoterm',
        p_payload->>'mode',nullif(p_payload->>'loading',''),nullif(p_payload->>'discharge',''),nullif(p_payload->>'container',''),
        nullif(p_payload->>'seal',''),nullif(p_payload->>'shipping_bill',''),nullif(p_payload->>'invoice',''),
        p_payload->>'status',p_payload->>'payment',p_payload->>'currency',(p_payload->>'value')::numeric,
        nullif(p_payload->>'estimated','')::date,nullif(p_payload->>'actual','')::date)
      on conflict(id) do update set order_id=excluded.order_id,quote_id=excluded.quote_id,export_customer_name=excluded.export_customer_name,
        destination_country=excluded.destination_country,incoterm=excluded.incoterm,shipment_mode=excluded.shipment_mode,
        port_of_loading=excluded.port_of_loading,port_of_discharge=excluded.port_of_discharge,container_number=excluded.container_number,
        seal_number=excluded.seal_number,shipping_bill_number=excluded.shipping_bill_number,commercial_invoice_number=excluded.commercial_invoice_number,
        status=excluded.status,payment_status=excluded.payment_status,currency=excluded.currency,total_value=excluded.total_value,
        estimated_ship_date=excluded.estimated_ship_date,actual_ship_date=excluded.actual_ship_date,updated_at=now()
      where export_orders.company_id=c returning * into e;
      if not found then raise exception 'Export record unavailable' using errcode='P0002'; end if;
      perform private.fs_service_audit(c,'export_register_saved','export_order',e.id,
        jsonb_build_object('order_id',e.order_id,'quote_id',e.quote_id,'status',e.status));
    else
      if e.id is null then raise exception 'Export record unavailable' using errcode='P0002'; end if;
      if p_command='file.prepare' then return jsonb_build_object('company',c,'scope',e.id); end if;
      if p_command='file.record' then
        if not private.fs_service_file_exists(c,v_path,'export/'||e.id) then raise exception 'Export document unavailable' using errcode='22023'; end if;
        perform 1 from public.export_orders where (company_id,id)=(c,e.id) for update;
        if exists(select 1 from public.export_documents where (company_id,export_order_id,file_url)=(c,e.id,v_path)) then
          return jsonb_build_object('id',e.id);
        end if;
        insert into public.export_documents(company_id,export_order_id,document_type,file_url,status)
        values(c,e.id,v_kind,v_path,'uploaded') returning * into doc;
      else
        select * into doc from public.export_documents where (company_id,export_order_id,id)=(c,e.id,(p_payload->>'file')::uuid) for update;
        if not found then raise exception 'Export document unavailable' using errcode='P0002'; end if;
        if p_command='file.download' then
          if not private.fs_service_file_exists(c,doc.file_url,'export/'||e.id) then raise exception 'File unavailable' using errcode='P0002'; end if;
          return jsonb_build_object('path',doc.file_url,'label',doc.document_type);
        end if;
        if r not in ('owner','admin','dispatch_manager') then
          raise exception 'Dispatch verification access required' using errcode='42501';
        end if;
        if doc.status<>'uploaded' or not private.fs_service_file_exists(c,doc.file_url,'export/'||e.id) then
          raise exception 'A stored upload is required for verification' using errcode='22023';
        end if;
        update public.export_documents set status='verified' where (company_id,id)=(c,doc.id);
      end if;
      perform private.fs_service_audit(c,'export_'||replace(p_command,'.','_'),'export_order',e.id,jsonb_build_object('document_id',doc.id));
    end if;
    return jsonb_build_object('id',e.id);
  end if;
  raise exception 'Unsupported commercial operation' using errcode='22023';
end $$;

revoke all on function private.fs_check_tender_export_link() from public,anon,authenticated,service_role;
revoke all on function public.fs_commercial_register(text,text,jsonb) from public,anon;
grant execute on function public.fs_commercial_register(text,text,jsonb) to authenticated;

commit;
