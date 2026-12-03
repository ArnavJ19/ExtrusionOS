begin;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('customer-service-private','customer-service-private',false,4194304,
  array['application/pdf','image/jpeg','image/png','image/webp'])
on conflict (id) do update set public=false,file_size_limit=excluded.file_size_limit,
  allowed_mime_types=excluded.allowed_mime_types;

-- Files are written by the server after a scoped authorisation. A prefix alone gives no access.
create policy fs_service_storage_server_only on storage.objects as restrictive for all to anon,authenticated
  using (bucket_id <> 'customer-service-private') with check (bucket_id <> 'customer-service-private');

create function private.fs_service_file_exists(c uuid, p_path text, p_purpose text) returns boolean
language sql stable set search_path = pg_catalog as $$
  select coalesce(p_path ~ ('^' || c || '/' || p_purpose ||
    '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(pdf|jpg|png|webp)$'),false)
    and exists(select 1 from storage.objects o where o.bucket_id='customer-service-private' and o.name=p_path);
$$;

create function private.fs_service_audit(c uuid, p_action text, p_entity text, p_id uuid, p_data jsonb) returns void
language sql set search_path = pg_catalog as $$
  insert into public.audit_logs(company_id,actor_id,action,entity_type,entity_id,metadata_json)
  values(c,auth.uid(),p_action,p_entity,p_id,p_data);
$$;

create table private.fs_service_order_files (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null,
  order_id uuid not null,
  kind text not null check (kind in ('drawing','shade','test_certificate','issued_invoice','packing_list')),
  label text not null check (length(btrim(label)) between 1 and 160),
  revision integer not null check (revision > 0),
  path text not null unique,
  published_by uuid not null,
  published_at timestamptz not null default now(),
  decision text check (decision in ('approved','changes_requested')),
  decision_note text,
  decided_by uuid references public.portal_users(id),
  decided_at timestamptz,
  unique(company_id,order_id,kind,revision),
  foreign key(company_id,order_id) references public.orders(company_id,id),
  foreign key(company_id,published_by) references public.app_users(company_id,id)
);

create table private.fs_service_payment_links (
  company_id uuid not null references public.companies(id),
  invoice_id uuid primary key references public.invoices(id),
  amount numeric(14,2) not null check(amount > 0),
  url text not null check(length(url) <= 1500 and url ~ '^https://[A-Za-z0-9.-]+/[^[:space:]]+$'),
  expires_at timestamptz not null,
  recorded_by uuid not null,
  foreign key(company_id,recorded_by) references public.app_users(company_id,id)
);
create index fs_service_payment_company on private.fs_service_payment_links(company_id,invoice_id);

create table private.fs_service_ncrs (
  id uuid primary key references public.support_tickets(id),
  company_id uuid not null,
  order_id uuid not null,
  photo_paths text[] not null default '{}',
  closed_at timestamptz,
  closure_note text,
  closed_by uuid,
  foreign key(company_id,order_id) references public.orders(company_id,id),
  foreign key(company_id,closed_by) references public.app_users(company_id,id),
  check(cardinality(photo_paths) <= 3)
);
create index fs_service_ncr_order on private.fs_service_ncrs(company_id,order_id,id);

alter table public.quote_requests add column source_order_id uuid,
  add column reorder_lines jsonb,
  add constraint fs_reorder_order_fk foreign key(company_id,source_order_id) references public.orders(company_id,id);
create index fs_reorder_order on public.quote_requests(company_id,source_order_id) where source_order_id is not null;
create policy fs_reorder_command_insert on public.quote_requests as restrictive for insert to authenticated
  with check (source_order_id is null and reorder_lines is null);
create policy fs_reorder_command_update on public.quote_requests as restrictive for update to authenticated
  using (source_order_id is null) with check (source_order_id is null and reorder_lines is null);
create policy fs_reorder_command_delete on public.quote_requests as restrictive for delete to authenticated
  using (source_order_id is null);

alter table private.fs_service_order_files enable row level security;
alter table private.fs_service_payment_links enable row level security;
alter table private.fs_service_ncrs enable row level security;
revoke all on private.fs_service_order_files,private.fs_service_payment_links,private.fs_service_ncrs from public,anon,authenticated,service_role;

create function private.fs_service_portal_user() returns public.portal_users
language plpgsql stable set search_path = pg_catalog as $$
declare u public.portal_users;
begin
  select p.* into u from public.portal_users p join public.customers c on (c.company_id,c.id)=(p.company_id,p.customer_id)
  where p.id=auth.uid() and p.is_active and c.is_active and c.deleted_at is null;
  if not found then raise exception 'Customer portal access is unavailable' using errcode='42501'; end if;
  return u;
end $$;

create function private.fs_service_order(c uuid, p_customer uuid, p_order uuid) returns public.orders
language plpgsql stable set search_path = pg_catalog as $$
declare o public.orders;
begin
  select * into o from public.orders where (company_id,customer_id,id)=(c,p_customer,p_order) and deleted_at is null;
  if not found then raise exception 'Order unavailable' using errcode='P0002'; end if;
  return o;
end $$;

create function private.fs_service_issued_invoice(i public.invoices) returns boolean
language sql stable set search_path = pg_catalog as $$
  select i.deleted_at is null and i.invoice_number is not null
    and i.status in ('generated','sent','partially_paid','paid','overdue','credited');
$$;

create function private.fs_service_statement_export(c uuid,p_customer uuid,p_from date,p_to date) returns jsonb
language plpgsql stable set search_path=pg_catalog as $$
declare v jsonb; n int;
begin
  if p_from>p_to then raise exception 'Choose a valid statement date range' using errcode='22023'; end if;
  select count(*)::int,jsonb_agg(to_jsonb(x) order by x.invoice_date desc,x.id) into n,v from (
    select i.id,i.invoice_number,i.invoice_date,i.due_date,i.grand_total,i.amount_paid,i.credited_amount,i.balance_due,i.status
    from public.invoices i where (i.company_id,i.customer_id)=(c,p_customer) and private.fs_service_issued_invoice(i)
      and (p_from is null or i.invoice_date>=p_from) and (p_to is null or i.invoice_date<=p_to)
    order by i.invoice_date desc,i.id limit 2001
  ) x;
  if n>2000 then raise exception 'Choose a shorter statement date range' using errcode='22023'; end if;
  return jsonb_build_object('rows',coalesce(v,'[]'::jsonb),'total',n,'outstanding',
    (select coalesce(sum(greatest(i.balance_due,0)),0) from public.invoices i
     where (i.company_id,i.customer_id)=(c,p_customer) and private.fs_service_issued_invoice(i)));
end $$;

create function private.fs_service_statement(c uuid, p_customer uuid, p_page int) returns jsonb
language sql stable set search_path = pg_catalog as $$
  select jsonb_build_object('outstanding',coalesce((select sum(greatest(i.balance_due,0))
    from public.invoices i where (i.company_id,i.customer_id)=(c,p_customer) and private.fs_service_issued_invoice(i)),0),
    'rows',coalesce((select jsonb_agg(to_jsonb(x) order by x.invoice_date desc,x.id) from (
      select i.id,i.invoice_number,i.invoice_date,i.due_date,i.grand_total,i.amount_paid,i.credited_amount,i.balance_due,i.status,
        i.supplier_snapshot is not null and i.customer_snapshot is not null and i.supplier_state_code is not null
          and i.place_of_supply_state_code is not null
          and exists(select 1 from public.invoice_items l where (l.company_id,l.invoice_id)=(c,i.id))
          and not exists(select 1 from public.invoice_items l where (l.company_id,l.invoice_id)=(c,i.id) and nullif(l.hsn_code,'') is null) as pdf_available,
        exists(select 1 from private.fs_service_payment_links l where (l.company_id,l.invoice_id,l.amount)=(c,i.id,i.balance_due)
          and l.expires_at>now()) as pay_available
      from public.invoices i where (i.company_id,i.customer_id)=(c,p_customer) and private.fs_service_issued_invoice(i)
      order by i.invoice_date desc,i.id limit 10 offset (p_page-1)*10
    ) x),'[]'::jsonb),
    'total',(select count(*) from public.invoices i where (i.company_id,i.customer_id)=(c,p_customer) and private.fs_service_issued_invoice(i)));
$$;

create function private.fs_service_documents(c uuid, p_customer uuid, p_order uuid) returns jsonb
language sql stable set search_path = pg_catalog as $$
  select coalesce(jsonb_agg(to_jsonb(x) order by x.kind,x.label,x.id),'[]'::jsonb)
  from (
    select f.id,'file'::text kind,f.label from private.fs_service_order_files f
    where (f.company_id,f.order_id)=(c,p_order) and f.kind in ('test_certificate','issued_invoice','packing_list')
    union all
    select d.id,'packing'::text,'Packing list '||coalesce(d.dispatch_number,'') from public.dispatches d
    where (d.company_id,d.order_id)=(c,p_order) and d.actual_dispatched_at is not null
      and exists(select 1 from public.packing_list_items p where (p.company_id,p.dispatch_id)=(c,d.id))
    union all
    select i.id,'invoice'::text,'Invoice '||i.invoice_number from public.invoices i
    where (i.company_id,i.customer_id,i.order_id)=(c,p_customer,p_order) and private.fs_service_issued_invoice(i)
      and i.supplier_snapshot is not null and i.customer_snapshot is not null and i.supplier_state_code is not null
      and i.place_of_supply_state_code is not null
      and exists(select 1 from public.invoice_items l where (l.company_id,l.invoice_id)=(c,i.id))
      and not exists(select 1 from public.invoice_items l where (l.company_id,l.invoice_id)=(c,i.id) and nullif(l.hsn_code,'') is null)
    limit 250
  ) x;
$$;

create function private.fs_service_download(c uuid, p_customer uuid, p_order uuid, p_kind text, p_id uuid, p_page int)
returns jsonb language plpgsql stable set search_path = pg_catalog as $$
declare i public.invoices; v jsonb; f private.fs_service_order_files; d public.dispatches;
begin
  if p_kind='statement' then return private.fs_service_statement(c,p_customer,p_page); end if;
  if p_kind='invoice' or p_kind='pay' then
    select * into i from public.invoices x where (x.company_id,x.customer_id,x.id)=(c,p_customer,p_id)
      and (p_order is null or p_order=x.order_id) and private.fs_service_issued_invoice(x);
    if not found then raise exception 'Invoice unavailable' using errcode='P0002'; end if;
    if p_kind='pay' then
      select jsonb_build_object('url',l.url) into v from private.fs_service_payment_links l
      where (l.company_id,l.invoice_id,l.amount)=(c,i.id,i.balance_due) and l.expires_at>now();
    elsif i.supplier_snapshot is not null and i.customer_snapshot is not null then
      return jsonb_build_object(
        'company',jsonb_build_object('company_name',i.supplier_snapshot->>'company_name','legal_name',i.supplier_snapshot->>'legal_name',
          'billing_address',i.supplier_snapshot->>'billing_address','city',i.supplier_snapshot->>'city','state',i.supplier_snapshot->>'state',
          'pincode',i.supplier_snapshot->>'pincode','gst_number',i.supplier_snapshot->>'gst_number',
          'phone',i.supplier_snapshot->>'phone','email',i.supplier_snapshot->>'email'),
        'customer',jsonb_build_object('company_name',i.customer_snapshot->>'company_name','customer_name',i.customer_snapshot->>'customer_name',
          'billing_address',i.customer_snapshot->>'billing_address','shipping_address',i.customer_snapshot->>'shipping_address',
          'gst_number',i.customer_snapshot->>'gst_number'),
        'invoice',jsonb_build_object('invoice_number',i.invoice_number,'invoice_date',i.invoice_date,'due_date',i.due_date,
          'amount_paid',i.amount_paid,'credited_amount',i.credited_amount,'balance_due',i.balance_due,'status',i.status,
          'subtotal',i.subtotal,'tax_total',i.tax_total,'grand_total',i.grand_total,'supplier_state_code',i.supplier_state_code,
          'place_of_supply_state_code',i.place_of_supply_state_code,'cgst_amount',i.cgst_amount,'sgst_amount',i.sgst_amount,
          'utgst_amount',i.utgst_amount,'igst_amount',i.igst_amount),
        'items',(select coalesce(jsonb_agg(jsonb_build_object('item_description',l.item_description,'hsn_code',l.hsn_code,
          'quantity',l.quantity,'unit_rate',l.unit_rate,'line_total',l.line_total,'gst_percent',l.gst_percent)
          order by l.created_at,l.id),'[]'::jsonb) from public.invoice_items l where (l.company_id,l.invoice_id)=(c,i.id)));
    end if;
  else
    perform private.fs_service_order(c,p_customer,p_order);
    if p_kind in ('file','approval') then
      select * into f from private.fs_service_order_files x where (x.company_id,x.order_id,x.id)=(c,p_order,p_id)
        and ((p_kind='approval' and x.kind in ('drawing','shade')) or
          (p_kind='file' and x.kind in ('test_certificate','issued_invoice','packing_list')));
      if found then v:=jsonb_build_object('path',f.path,'label',f.label); end if;
    elsif p_kind='packing' then
      select * into d from public.dispatches x where (x.company_id,x.order_id,x.id)=(c,p_order,p_id)
      and x.actual_dispatched_at is not null;
      if found then
        select jsonb_build_object('reference',d.dispatch_number,'rows',jsonb_agg(to_jsonb(x) order by x.bundle_number,x.id))
          into v from (
          select p.id,p.bundle_number,a.profile_code,p.number_of_pieces,p.gross_weight_kg,p.tare_weight_kg,p.net_weight_kg
          from public.packing_list_items p join public.aluminium_profiles a on (a.company_id,a.id)=(p.company_id,p.profile_id)
          where (p.company_id,p.dispatch_id)=(c,p_id)
        ) x having count(*)>0;
      end if;
    end if;
  end if;
  if v is null then raise exception 'Document unavailable' using errcode='P0002'; end if;
  return v;
end $$;

create function private.fs_service_dispatches(c uuid,p_order uuid) returns jsonb
language sql stable set search_path=pg_catalog as $$
  select coalesce(jsonb_agg(to_jsonb(d) order by d.dispatch_date desc,d.id),'[]'::jsonb) from (
    select id,dispatch_number,dispatch_date,delivery_status,total_weight_kg weight_kg,actual_dispatched_at departed_at
    from public.dispatches where (company_id,order_id)=(c,p_order)
      and actual_dispatched_at is not null
    order by dispatch_date desc,id limit 100
  ) d;
$$;

create function private.fs_service_tracking(c uuid,p_customer uuid,p_order uuid) returns jsonb
language plpgsql stable set search_path=pg_catalog as $$
declare o public.orders:=private.fs_service_order(c,p_customer,p_order);
begin
  return jsonb_build_object('id',o.id,'order_number',o.order_number,'order_date',o.order_date,
    'stage',o.current_stage,'expected_dispatch_date',o.expected_dispatch_date,
    'milestones',coalesce((select jsonb_agg(to_jsonb(h) order by h.changed_at,h.id) from (
      select id,stage,changed_at from public.order_stage_history where (company_id,order_id)=(c,p_order)
      order by changed_at desc,id desc limit 100) h),'[]'::jsonb),
    'shipments',private.fs_service_dispatches(c,p_order),
    'documents',private.fs_service_documents(c,p_customer,p_order));
end $$;

create function public.fs_customer_service(p_command text,p_payload jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare
  u public.portal_users:=private.fs_service_portal_user();
  p_order uuid:=(p_payload->>'order_id')::uuid;
  p_id uuid:=(p_payload->>'id')::uuid;
  p_page int:=coalesce((p_payload->>'page')::int,1);
  o public.orders; f private.fs_service_order_files;
  ticket public.support_tickets; request_row public.quote_requests;
  detail text:=btrim(coalesce(p_payload->>'text',''));
  paths text[]; response jsonb;
begin
  if p_page not between 1 and 10000 then raise exception 'Invalid page' using errcode='22023'; end if;
  if p_command='statement.export' then
    return private.fs_service_statement_export(u.company_id,u.customer_id,(p_payload->>'from')::date,(p_payload->>'to')::date);
  end if;
  if p_command in ('statement','invoice','pay') then
    return private.fs_service_download(u.company_id,u.customer_id,null,p_command,p_id,p_page);
  end if;
  o:=private.fs_service_order(u.company_id,u.customer_id,p_order);
  if p_command='track' then
    response:=private.fs_service_tracking(u.company_id,u.customer_id,p_order);
    return response || jsonb_build_object('can_respond',u.role<>'viewer','approvals',coalesce((
      select jsonb_agg(to_jsonb(f0) order by f0.kind) from (
        select distinct on (x.kind) x.id,x.kind,x.label,x.revision,x.decision,x.decision_note,x.decided_at
        from private.fs_service_order_files x where (x.company_id,x.order_id)=(u.company_id,p_order)
          and x.kind in ('drawing','shade') order by x.kind,x.revision desc
      ) f0),'[]'::jsonb),
      'requests',coalesce((select jsonb_agg(to_jsonb(x)) from (
        select s.id,s.ticket_number reference,case when n.closed_at is null then 'open' else 'closed' end status,s.created_at
        from public.support_tickets s join private.fs_service_ncrs n on (n.company_id,n.id)=(s.company_id,s.id)
        where (s.company_id,s.customer_id,s.related_order_id)=(u.company_id,u.customer_id,p_order)
        union all
        select q.id,q.request_number,q.status,q.created_at from public.quote_requests q
        where (q.company_id,q.customer_id,q.source_order_id)=(u.company_id,u.customer_id,p_order)
        order by created_at desc,id limit 10
      ) x),'[]'::jsonb));
  elsif p_command in ('file','packing','approval') then
    return private.fs_service_download(u.company_id,u.customer_id,p_order,p_command,p_id,p_page);
  end if;
  if u.role='viewer' then raise exception 'Read-only portal access' using errcode='42501'; end if;
  if p_command='complaint.prepare' then
    return jsonb_build_object('company',o.company_id,'scope',u.id::text||'/'||o.id::text);
  end if;
  perform 1 from public.orders where (company_id,id)=(o.company_id,o.id) for update;
  if p_command='decide' then
    select * into f from private.fs_service_order_files x where (x.company_id,x.order_id,x.id)=(o.company_id,o.id,p_id)
      and x.kind in ('drawing','shade') for update;
    if not found or p_payload->>'decision' is null or p_payload->>'decision' not in ('approved','changes_requested')
      or length(detail)>1000 or (p_payload->>'decision'='changes_requested' and length(detail)<8) then
      raise exception 'Select a decision and add a reason for requested changes' using errcode='22023';
    end if;
    if f.decision=p_payload->>'decision' and f.decided_by=u.id and f.decision_note is not distinct from nullif(detail,'') then
      return jsonb_build_object('id',f.id);
    end if;
    if f.decision is not null or exists(select 1 from private.fs_service_order_files x where (x.company_id,x.order_id,x.kind)=(o.company_id,o.id,f.kind)
      and x.revision>f.revision) then raise exception 'A newer revision or recorded decision is available' using errcode='22023'; end if;
    update private.fs_service_order_files set decision=p_payload->>'decision',decision_note=nullif(detail,''),
      decided_by=u.id,decided_at=now() where id=f.id;
    insert into public.notifications(company_id,recipient_role,notification_type,severity,title,body,related_entity_type,related_entity_id,action_link)
    values(o.company_id,'sales_manager','customer_approval','info','Customer decision recorded',
      o.order_number||' received a '||f.kind||' decision for revision '||f.revision,'order',o.id,'/customers/service?order='||o.id);
    return jsonb_build_object('id',f.id);
  elsif p_command='reorder' then
    if p_id is null or length(detail)>1000 then raise exception 'Invalid reorder request' using errcode='22023'; end if;
    select * into request_row from public.quote_requests where (company_id,customer_id,source_order_id,id)=(u.company_id,u.customer_id,o.id,p_id);
    if found and request_row.portal_user_id=u.id then return jsonb_build_object('id',p_id,'reference',request_row.request_number); end if;
    select q.* into request_row from public.quote_requests q where (q.company_id,q.customer_id,q.source_order_id)=(u.company_id,u.customer_id,o.id)
      and q.status in ('submitted','under_review') order by q.created_at desc limit 1;
    if found then return jsonb_build_object('id',request_row.id,'reference',request_row.request_number); end if;
    insert into public.quote_requests(id,company_id,customer_id,portal_user_id,request_number,request_type,description,source_order_id,reorder_lines)
    values(p_id,u.company_id,u.customer_id,u.id,'REORDER-'||upper(right(p_id::text,12)),
      'standard_order',coalesce(nullif(detail,''),'Repeat order '||o.order_number),o.id,
      coalesce((select jsonb_agg(jsonb_build_object('id',i.id,'profile_code',p.profile_code,'description',i.item_description,
        'kg',i.quantity_kg,'pieces',i.quantity_pieces,'length_m',i.length_per_piece_m) order by i.id)
        from public.order_items i left join public.aluminium_profiles p on (p.company_id,p.id)=(i.company_id,i.profile_id)
        where (i.company_id,i.order_id)=(u.company_id,o.id)),'[]'::jsonb))
    returning * into request_row;
    insert into public.notifications(company_id,recipient_role,notification_type,severity,title,body,related_entity_type,related_entity_id,action_link)
    values(o.company_id,'sales_manager','customer_reorder','info','Customer reorder requested',
      'Review the request for '||o.order_number,'order',o.id,'/customers/service?order='||o.id);
    return jsonb_build_object('id',p_id,'reference',request_row.request_number);
  elsif p_command='complaint' then
    if p_id is null or length(detail) not between 8 and 2000 then raise exception 'Describe the complaint in 8 to 2000 characters' using errcode='22023'; end if;
    select s.* into ticket from public.support_tickets s join private.fs_service_ncrs n on (n.company_id,n.id)=(s.company_id,s.id)
    where (s.company_id,s.customer_id,s.portal_user_id,s.related_order_id,s.id)=(u.company_id,u.customer_id,u.id,o.id,p_id);
    if found then return jsonb_build_object('id',ticket.id,'reference',ticket.ticket_number); end if;
    select array(select jsonb_array_elements_text(coalesce(p_payload->'photos','[]'::jsonb))) into paths;
    if cardinality(paths)>3 or exists(select 1 from unnest(paths) p(path) where not private.fs_service_file_exists(o.company_id,p.path,'complaint/'||u.id||'/'||o.id)
      or p.path like '%.pdf') then raise exception 'Upload up to three supported complaint photos' using errcode='22023'; end if;
    insert into public.support_tickets(id,company_id,customer_id,portal_user_id,ticket_number,related_order_id,issue_type,description)
    values(p_id,u.company_id,u.customer_id,u.id,'NCR-'||upper(right(p_id::text,12)),o.id,'customer_complaint',detail) returning * into ticket;
    insert into private.fs_service_ncrs(id,company_id,order_id,photo_paths) values(p_id,u.company_id,o.id,paths);
    insert into public.notifications(company_id,recipient_role,notification_type,severity,title,body,related_entity_type,related_entity_id,action_link)
    values(o.company_id,'quality','customer_complaint','warning','Customer NCR raised',
      ticket.ticket_number||' was reported for '||o.order_number,'customer_ncr',p_id,'/customers/service?tab=orders&order='||o.id);
    return jsonb_build_object('id',p_id,'reference',ticket.ticket_number);
  end if;
  raise exception 'Unsupported customer request' using errcode='22023';
end $$;

create function public.fs_service_staff_orders(p_command text,p_payload jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare
  c uuid:=private.commercial_actor(array['owner','admin','sales_manager','sales','quality','accounts']);
  r text:=private.get_current_user_role();
  p_order uuid:=(p_payload->>'order_id')::uuid;
  p_id uuid:=(p_payload->>'id')::uuid;
  o public.orders; i public.invoices; n private.fs_service_ncrs;
  v_kind text:=p_payload->>'kind'; v_path text:=p_payload->>'path'; v_expiry timestamptz;
  v_label text:=btrim(coalesce(p_payload->>'label','')); v_rows jsonb;
begin
  if p_command='queue' then
    return jsonb_build_object('orders',coalesce((select jsonb_agg(to_jsonb(x)) from (
      select o0.id,o0.order_number,coalesce(k.company_name,k.customer_name) customer from public.orders o0
      join public.customers k on (k.company_id,k.id)=(o0.company_id,o0.customer_id)
      where o0.company_id=c and o0.deleted_at is null
        and position(lower(left(coalesce(p_payload->>'search',''),80)) in lower(o0.order_number))>0
      order by o0.order_date desc,o0.id limit 10 offset (least(10000,greatest(1,coalesce((p_payload->>'page')::int,1)))-1)*10
    ) x),'[]'::jsonb));
  end if;
  select * into o from public.orders where (company_id,id)=(c,p_order) and deleted_at is null;
  if not found then raise exception 'Order unavailable' using errcode='P0002'; end if;
  if p_command='detail' then
    return jsonb_build_object('id',o.id,'order_number',o.order_number,'quote_id',(
        select id from public.quotes where (company_id,customer_id,id)=(c,o.customer_id,o.quote_id) and deleted_at is null),
      'files',coalesce((select jsonb_agg(to_jsonb(x)) from (
        select id,kind,label,revision,decision,decision_note,decided_at,(select p.full_name from public.portal_users p
          where p.id=f.decided_by and (p.company_id,p.customer_id)=(c,o.customer_id)) decision_by
        from private.fs_service_order_files f where (company_id,order_id)=(c,o.id) order by revision desc,id limit 100
      ) x),'[]'::jsonb),
      'reorders',coalesce((select jsonb_agg(to_jsonb(x)) from (
        select id,request_number,description,status,created_at,reorder_lines from public.quote_requests
        where (company_id,customer_id,source_order_id)=(c,o.customer_id,o.id) order by created_at desc,id limit 10
      ) x),'[]'::jsonb),
      'ncrs',coalesce((select jsonb_agg(to_jsonb(x)) from (
        select n0.id,s.ticket_number,s.description,s.created_at,n0.closed_at,n0.closure_note,cardinality(n0.photo_paths) photo_count
        from private.fs_service_ncrs n0 join public.support_tickets s on (s.company_id,s.id)=(n0.company_id,n0.id)
        where (n0.company_id,n0.order_id)=(c,o.id) order by s.created_at desc,s.id limit 10
      ) x),'[]'::jsonb),
      'invoices',case when r in ('owner','admin','accounts') then coalesce((select jsonb_agg(to_jsonb(x)) from (
        select i0.id,i0.invoice_number,i0.balance_due,l.expires_at from public.invoices i0
        left join private.fs_service_payment_links l on (l.company_id,l.invoice_id,l.amount)=(c,i0.id,i0.balance_due)
        where (i0.company_id,i0.customer_id,i0.order_id)=(c,o.customer_id,o.id) and private.fs_service_issued_invoice(i0)
          and i0.balance_due>0 order by i0.invoice_date desc,i0.id limit 30
      ) x),'[]'::jsonb) else '[]'::jsonb end);
  elsif p_command='photo' then
    if r not in ('owner','admin','quality','sales_manager','sales') then raise exception 'Access denied' using errcode='42501'; end if;
    select photo_paths[(p_payload->>'index')::int] into v_path from private.fs_service_ncrs where (company_id,order_id,id)=(c,o.id,p_id);
    if v_path is null then raise exception 'Photo unavailable' using errcode='P0002'; end if;
    return jsonb_build_object('path',v_path,'label','Complaint photo');
  elsif p_command='ncr.close' then
    if r not in ('owner','admin','quality') then raise exception 'Quality access required' using errcode='42501'; end if;
    if length(v_label) not between 8 and 160 then raise exception 'Record the closure finding' using errcode='22023'; end if;
    update private.fs_service_ncrs set closed_at=now(),closed_by=auth.uid(),closure_note=v_label
    where (company_id,order_id,id)=(c,o.id,p_id) and closed_at is null returning * into n;
    if not found then raise exception 'Open NCR unavailable' using errcode='P0002'; end if;
    update public.support_tickets set status='closed',closed_at=n.closed_at,updated_at=now() where (company_id,id)=(c,n.id);
    perform private.fs_service_audit(c,'ncr_closed','customer_ncr',n.id,jsonb_build_object('order_id',o.id));
  elsif p_command='reorder.review' then
    if r not in ('owner','admin','sales_manager','sales') then raise exception 'Sales access required' using errcode='42501'; end if;
    if v_kind is null or v_kind not in ('under_review','closed') then raise exception 'Invalid review status' using errcode='22023'; end if;
    update public.quote_requests set status=v_kind,updated_at=now()
    where (company_id,customer_id,source_order_id,id)=(c,o.customer_id,o.id,p_id) and status in ('submitted','under_review');
    if not found then raise exception 'Open reorder unavailable' using errcode='P0002'; end if;
    perform private.fs_service_audit(c,'reorder_reviewed','quote_request',p_id,jsonb_build_object('status',v_kind,'order_id',o.id));
  elsif p_command in ('file.prepare','file.publish') then
    if v_kind is null or v_kind not in ('drawing','shade','test_certificate','issued_invoice','packing_list')
      or (r not in ('owner','admin') and not(
        (r in ('sales_manager','sales') and v_kind in ('drawing','shade','packing_list')) or
        (r='quality' and v_kind in ('drawing','shade','test_certificate')) or (r='accounts' and v_kind='issued_invoice'))) then
      raise exception 'Publication is unavailable for this role and type' using errcode='42501';
    end if;
    if p_command='file.prepare' then return jsonb_build_object('company',c,'scope',o.id); end if;
    if length(v_label) not between 1 and 160 or not private.fs_service_file_exists(c,v_path,'publication/'||o.id) then
      raise exception 'Choose a valid customer-facing file and title' using errcode='22023';
    end if;
    perform 1 from public.orders where (company_id,id)=(c,o.id) for update;
    select id into p_id from private.fs_service_order_files where (company_id,order_id,path)=(c,o.id,v_path);
    if found then return jsonb_build_object('id',p_id); end if;
    insert into private.fs_service_order_files(company_id,order_id,kind,label,revision,path,published_by)
    select c,o.id,v_kind,v_label,coalesce(max(revision),0)+1,v_path,auth.uid()
    from private.fs_service_order_files where (company_id,order_id,kind)=(c,o.id,v_kind) returning id into p_id;
    perform private.fs_service_audit(c,'customer_file_published','order',o.id,jsonb_build_object('publication_id',p_id,'kind',v_kind));
  elsif p_command='pay.save' then
    if r not in ('owner','admin','accounts') then raise exception 'Accounts access required' using errcode='42501'; end if;
    select * into i from public.invoices x where (x.company_id,x.customer_id,x.order_id,x.id)=(c,o.customer_id,o.id,p_id)
      and private.fs_service_issued_invoice(x) and x.balance_due>0 for update;
    v_expiry:=(p_payload->>'expires_at')::timestamptz;
    if not found or v_expiry is null or v_expiry<=now()
      or i.balance_due is distinct from (p_payload->>'amount')::numeric then
      raise exception 'Enter a fresh link matching the invoice balance and expiry' using errcode='22023';
    end if;
    insert into private.fs_service_payment_links(company_id,invoice_id,amount,url,expires_at,recorded_by)
    values(c,i.id,i.balance_due,p_payload->>'url',v_expiry,auth.uid()) on conflict(invoice_id) do update
      set amount=excluded.amount,url=excluded.url,expires_at=excluded.expires_at,recorded_by=excluded.recorded_by
      where fs_service_payment_links.company_id=c;
    perform private.fs_service_audit(c,'payment_link_recorded','invoice',i.id,jsonb_build_object('amount',i.balance_due,'expires_at',v_expiry));
  else raise exception 'Unsupported staff request' using errcode='22023';
  end if;
  return jsonb_build_object('id',p_id);
end $$;

revoke all on function private.fs_service_file_exists(uuid,text,text),private.fs_service_audit(uuid,text,text,uuid,jsonb),
  private.fs_service_portal_user(),private.fs_service_order(uuid,uuid,uuid),private.fs_service_issued_invoice(public.invoices),
  private.fs_service_statement(uuid,uuid,int),private.fs_service_documents(uuid,uuid,uuid),
  private.fs_service_statement_export(uuid,uuid,date,date),
  private.fs_service_download(uuid,uuid,uuid,text,uuid,int),private.fs_service_dispatches(uuid,uuid),private.fs_service_tracking(uuid,uuid,uuid)
from public,anon,authenticated,service_role;
revoke all on function public.fs_customer_service(text,jsonb),public.fs_service_staff_orders(text,jsonb) from public,anon;
grant execute on function public.fs_customer_service(text,jsonb),public.fs_service_staff_orders(text,jsonb) to authenticated;

commit;
