begin;
set local lock_timeout = '5s';

create unique index if not exists fs_trace_job_order_key on public.production_jobs(company_id, order_id, id);
create unique index if not exists fs_trace_order_line_key on public.order_items(company_id, order_id, id);
create unique index if not exists fs_trace_invoice_line_key on public.invoice_items(company_id, invoice_id, id);
create unique index if not exists fs_trace_invoice_dispatch_key on public.invoices(company_id, dispatch_id, id);
create unique index if not exists fs_trace_packing_dispatch_key on public.packing_list_items(company_id, dispatch_id, id);

create table public.production_job_lines (
  company_id uuid not null,
  order_id uuid not null,
  production_job_id uuid not null,
  order_item_id uuid not null,
  planned_kg numeric(14,3) not null check (planned_kg >= 0),
  primary key (company_id, production_job_id, order_item_id),
  foreign key (company_id, order_id, production_job_id)
    references public.production_jobs(company_id, order_id, id) on delete cascade deferrable initially deferred,
  foreign key (company_id, order_id, order_item_id)
    references public.order_items(company_id, order_id, id)
);
create index fs_trace_line_production_jobs on public.production_job_lines(company_id, order_item_id, production_job_id);
alter table public.production_job_lines enable row level security;
revoke all on public.production_job_lines from public, anon, authenticated, service_role;

insert into public.production_job_lines
select j.company_id, j.order_id, j.id, i.id, coalesce(j.planned_quantity_kg, 0)
from public.production_jobs j join public.order_items i
  on (i.company_id, i.order_id, i.id, i.profile_id) = (j.company_id, j.order_id, j.source_line_id, j.profile_id)
where coalesce(j.planned_quantity_kg, 0) >= 0;

create function private.fs_trace_sync_job_line() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  if tg_op = 'UPDATE' and (old.order_id, old.source_line_id, old.company_id)
    is distinct from (new.order_id, new.source_line_id, new.company_id) then
    delete from public.production_job_lines
    where (company_id, production_job_id) = (old.company_id, old.id);
  end if;
  if new.source_line_id is not null then
    insert into public.production_job_lines (company_id, order_id, production_job_id, order_item_id, planned_kg)
    select new.company_id, new.order_id, new.id, i.id, coalesce(new.planned_quantity_kg, 0)
    from public.order_items i
    where (i.company_id, i.order_id, i.id, i.profile_id) =
      (new.company_id, new.order_id, new.source_line_id, new.profile_id)
    on conflict (company_id, production_job_id, order_item_id)
      do update set planned_kg = excluded.planned_kg;
  end if;
  return null;
end;
$$;
create trigger zz_fs_trace_job_line after insert or update of source_line_id, order_id, planned_quantity_kg
on public.production_jobs for each row execute function private.fs_trace_sync_job_line();

create table public.invoice_packing_links (
  company_id uuid not null,
  dispatch_id uuid not null,
  invoice_id uuid not null,
  invoice_item_id uuid not null,
  packing_item_id uuid not null,
  primary key (company_id, invoice_item_id),
  unique (company_id, invoice_id, packing_item_id),
  foreign key (company_id, invoice_id, invoice_item_id)
    references public.invoice_items(company_id, invoice_id, id) on delete cascade,
  foreign key (company_id, dispatch_id, invoice_id)
    references public.invoices(company_id, dispatch_id, id) on delete cascade,
  foreign key (company_id, dispatch_id, packing_item_id)
    references public.packing_list_items(company_id, dispatch_id, id)
);
create index fs_trace_packing_invoice_lines on public.invoice_packing_links(company_id, packing_item_id);
alter table public.invoice_packing_links enable row level security;
revoke all on public.invoice_packing_links from public, anon, authenticated, service_role;

insert into public.invoice_packing_links
select i.company_id, i.dispatch_id, i.id, l.id, p.id
from public.invoice_items l join public.invoices i on (i.company_id, i.id) = (l.company_id, l.invoice_id)
join public.packing_list_items p on (p.company_id, p.dispatch_id, p.id) = (i.company_id, i.dispatch_id, l.source_line_id)
where l.line_kind = 'goods'
and not exists (
  select 1 from public.invoice_items other
  where (other.company_id, other.invoice_id, other.source_line_id, other.line_kind)
    = (l.company_id, l.invoice_id, l.source_line_id, 'goods') and other.id <> l.id
);

create function private.fs_trace_sync_invoice_line() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  if new.line_kind <> 'goods' then return null; end if;
  insert into public.invoice_packing_links (company_id, dispatch_id, invoice_id, invoice_item_id, packing_item_id)
  values (new.company_id, new.source_record_id, new.invoice_id, new.id, new.source_line_id)
  on conflict (company_id, invoice_item_id) do update
    set packing_item_id = excluded.packing_item_id
    where public.invoice_packing_links.packing_item_id is distinct from excluded.packing_item_id;
  return null;
end;
$$;
create trigger zz_fs_trace_invoice_line after insert or update of source_record_id, source_line_id, invoice_id, line_kind
on public.invoice_items for each row execute function private.fs_trace_sync_invoice_line();

alter table public.production_jobs add column approved_drawing_revision_id uuid,
  add constraint fs_job_approved_drawing_fk foreign key (company_id, approved_drawing_revision_id)
    references public.drawing_revisions(company_id, id);
create index fs_jobs_approved_drawing on public.production_jobs(company_id, approved_drawing_revision_id)
where approved_drawing_revision_id is not null;

create function private.fs_pin_production_drawing() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare revision public.drawing_revisions;
begin
  if tg_op = 'UPDATE' and old.status not in ('planned', 'ready') then
    if new.drawing_revision is distinct from old.drawing_revision then
      raise exception 'The drawing used on a started job is fixed' using errcode = '23514';
    end if;
    new.approved_drawing_revision_id := old.approved_drawing_revision_id;
    return new;
  end if;
  if tg_op = 'UPDATE' and (old.profile_id, old.drawing_revision, old.status, old.approved_drawing_revision_id)
    is not distinct from (new.profile_id, new.drawing_revision, new.status, new.approved_drawing_revision_id) then
    return new;
  end if;
  revision := private.drawing_released(new.company_id, new.profile_id);
  new.approved_drawing_revision_id := null;
  if revision.id is null then return new; end if;
  if new.drawing_revision is null then new.drawing_revision := revision.revision_label; end if;
  if new.drawing_revision = revision.revision_label then
    new.approved_drawing_revision_id := revision.id;
  elsif tg_op = 'INSERT' then
    raise exception 'Select the current approved drawing revision (%) for a new job', revision.revision_label using errcode = '23514';
  else
    -- An existing job can retain the revision it was planned with. The established
    -- drawing guard still requires a valid deviation before it can start.
    new.approved_drawing_revision_id := old.approved_drawing_revision_id;
  end if;
  return new;
end;
$$;
create trigger zy_fs_pin_production_drawing before insert or update of profile_id, status, drawing_revision, approved_drawing_revision_id
on public.production_jobs for each row execute function private.fs_pin_production_drawing();

create table public.lineage_edges (
  company_id uuid not null references public.companies(id),
  source_table text not null,
  source_id uuid not null,
  parent_kind text not null,
  parent_id uuid not null,
  child_kind text not null,
  child_id uuid not null,
  quantity_kg numeric check (quantity_kg >= 0),
  occurred_at timestamptz,
  material boolean not null,
  primary key (company_id, source_table, source_id, parent_kind, parent_id, child_kind, child_id)
);
create index fs_trace_edges_forward on public.lineage_edges(company_id, parent_kind, parent_id);
create index fs_trace_edges_reverse on public.lineage_edges(company_id, child_kind, child_id);
alter table public.lineage_edges enable row level security;
revoke all on public.lineage_edges from public, anon, authenticated, service_role;

create view private.fs_trace_source_edges as
select s.company_id, 'foundry_charge_lines'::text source_table, l.id source_id,
  case when l.scrap_lot_id is not null then 'scrap' else 'charge_lot' end parent_kind,
  coalesce(l.scrap_lot_id, l.external_lot_id) parent_id, 'heat'::text child_kind, s.heat_id child_id,
  l.charge_kg quantity_kg, s.posted_at occurred_at, true material
from public.foundry_charge_sheets s join public.foundry_charge_lines l on (l.company_id, l.sheet_id) = (s.company_id, s.id)
where coalesce(l.scrap_lot_id, l.external_lot_id) is not null
union all select b.company_id, 'foundry_billets', b.id, case when b.foundry_batch_id is not null then 'heat' else 'supplier_lot' end,
  coalesce(b.foundry_batch_id, b.outsourced_batch_id), 'billet', b.id,
  coalesce(b.measured_weight_kg, b.weight_kg), b.created_at, true
from public.foundry_billets b where coalesce(b.foundry_batch_id, b.outsourced_batch_id) is not null
union all select b.company_id, 'foundry_billets', b.id, 'billet', b.id, 'job', b.production_job_id,
  coalesce(b.measured_weight_kg, b.weight_kg), b.allocated_at, true
from public.foundry_billets b where b.production_job_id is not null and b.status in ('issued', 'consumed')
union all select e.company_id, 'production_billet_issues', e.id, 'billet', e.billet_id, 'job', e.production_job_id,
  coalesce(b.measured_weight_kg, b.weight_kg), e.issued_at, true
from public.production_billet_issues e join public.foundry_billets b on (b.company_id, b.id) = (e.company_id, e.billet_id)
union all select b.company_id, 'billet_lot_identity_links', b.id, 'legacy_lot', b.legacy_billet_batch_id,
  case when b.foundry_batch_id is null then 'supplier_lot' else 'heat' end,
  coalesce(b.foundry_batch_id, b.outsourced_batch_id), null, b.reconciled_at, true
from public.billet_lot_identity_links b
union all select l.company_id, 'production_job_lines', l.production_job_id, 'order_line', l.order_item_id, 'job',
  l.production_job_id, l.planned_kg, null, false from public.production_job_lines l
union all select f.company_id, 'finishing_jobs', f.id, case when f.retry_of_finishing_job_id is null then 'job' else 'finishing' end,
  coalesce(f.retry_of_finishing_job_id, f.production_job_id), 'finishing', f.id, f.input_weight_kg, f.created_at, true
from public.finishing_jobs f where coalesce(f.retry_of_finishing_job_id, f.production_job_id) is not null
union all select p.company_id, 'packaging_jobs', p.id, case when p.finishing_job_id is null then 'job' else 'finishing' end,
  coalesce(p.finishing_job_id, p.production_job_id), 'packaging', p.id, p.profile_weight_kg, p.created_at, true
from public.packaging_jobs p where coalesce(p.finishing_job_id, p.production_job_id) is not null
union all select b.company_id, 'profile_stock_batches', b.id, case when b.packaging_job_id is null then 'job' else 'packaging' end,
  coalesce(b.packaging_job_id, b.production_job_id), 'stock', b.id, null, b.created_at, true
from public.profile_stock_batches b where coalesce(b.packaging_job_id, b.production_job_id) is not null
union all select l.company_id, 'bundle_transformation_lines', l.id,
  case when l.direction = 'input' then 'stock' else 'transformation' end,
  case when l.direction = 'input' then l.stock_batch_id else l.transformation_id end,
  case when l.direction = 'input' then 'transformation' else 'stock' end,
  case when l.direction = 'input' then l.transformation_id else l.stock_batch_id end, l.kg, t.recorded_at, true
from public.bundle_transformation_lines l join public.bundle_transformations t on (t.company_id, t.id) = (l.company_id, l.transformation_id)
where l.stock_batch_id is not null
union all select p.company_id, 'packing_list_items', p.id,
  case when p.profile_stock_batch_id is null then 'job' else 'stock' end,
  coalesce(p.profile_stock_batch_id, j.id), 'packed', p.id, private.packing_net_kg(p), p.created_at, true
from public.packing_list_items p join public.dispatches d on (d.company_id, d.id) = (p.company_id, p.dispatch_id)
left join public.production_jobs j on p.source_kind = 'production'
  and (j.company_id, j.order_id, j.id) = (p.company_id, d.order_id, p.source_line_id)
where coalesce(p.profile_stock_batch_id, j.id) is not null
union all select p.company_id, 'packing_list_items', p.id, 'packed', p.id, 'dispatch', p.dispatch_id,
  private.packing_net_kg(p), p.created_at, true from public.packing_list_items p
union all select l.company_id, 'invoice_packing_links', l.invoice_item_id, 'packed', l.packing_item_id, 'invoice',
  l.invoice_id, private.packing_net_kg(p), i.issued_at, true
from public.invoice_packing_links l join public.packing_list_items p on (p.company_id, p.id) = (l.company_id, l.packing_item_id)
join public.invoices i on (i.company_id, i.id) = (l.company_id, l.invoice_id);

insert into public.lineage_edges select * from private.fs_trace_source_edges
where quantity_kg is null or quantity_kg >= 0;

create function private.fs_trace_sync_edges() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare source uuid;
declare company uuid;
declare payload jsonb := to_jsonb(case when tg_op = 'DELETE' then old else new end);
begin
  source := (payload->>tg_argv[0])::uuid;
  company := (payload->>'company_id')::uuid;
  delete from public.lineage_edges e where (e.company_id, e.source_table, e.source_id) = (company, tg_table_name, source);
  insert into public.lineage_edges select * from private.fs_trace_source_edges e
  where (e.company_id, e.source_table, e.source_id) = (company, tg_table_name, source)
    and (e.quantity_kg is null or e.quantity_kg >= 0);
  return null;
end;
$$;

create trigger fs_trace_charge_line after insert or update or delete on public.foundry_charge_lines
  for each row execute function private.fs_trace_sync_edges('id');
create trigger fs_trace_billet after insert or update of status, production_job_id, foundry_batch_id, outsourced_batch_id,
  measured_weight_kg, weight_kg or delete on public.foundry_billets for each row execute function private.fs_trace_sync_edges('id');
create trigger fs_trace_billet_issue after insert or update or delete on public.production_billet_issues
  for each row execute function private.fs_trace_sync_edges('id');
create trigger fs_trace_lot_identity after insert or update or delete on public.billet_lot_identity_links
  for each row execute function private.fs_trace_sync_edges('id');
create trigger fs_trace_job_lines after insert or update or delete on public.production_job_lines
  for each row execute function private.fs_trace_sync_edges('production_job_id');
create trigger fs_trace_finishing after insert or update of input_weight_kg, production_job_id, retry_of_finishing_job_id or delete on public.finishing_jobs
  for each row execute function private.fs_trace_sync_edges('id');
create trigger fs_trace_packaging after insert or update of profile_weight_kg, production_job_id, finishing_job_id or delete on public.packaging_jobs
  for each row execute function private.fs_trace_sync_edges('id');
create trigger fs_trace_stock after insert or update of production_job_id, packaging_job_id or delete on public.profile_stock_batches
  for each row execute function private.fs_trace_sync_edges('id');
create trigger fs_trace_transform after insert or update or delete on public.bundle_transformation_lines
  for each row execute function private.fs_trace_sync_edges('id');
create trigger fs_trace_packed after insert or update or delete on public.packing_list_items
  for each row execute function private.fs_trace_sync_edges('id');
create trigger fs_trace_invoiced after insert or update or delete on public.invoice_packing_links
  for each row execute function private.fs_trace_sync_edges('invoice_item_id');

create function private.fs_trace_walk(p_company uuid, p_kind text, p_id uuid, p_forward boolean, p_material boolean default false)
returns table (kind text, id uuid) language sql stable set search_path = pg_catalog as $$
  with recursive reached(kind, id) as (
    select p_kind, p_id
    union
    select case when p_forward then e.child_kind else e.parent_kind end,
      case when p_forward then e.child_id else e.parent_id end
    from reached r join public.lineage_edges e on e.company_id = p_company
      and ((p_forward and (e.parent_kind, e.parent_id) = (r.kind, r.id))
        or (not p_forward and (e.child_kind, e.child_id) = (r.kind, r.id)))
      and (not p_material or e.material)
  )
  select * from reached;
$$;

revoke all on private.fs_trace_source_edges from public, anon, authenticated, service_role;
revoke all on function private.fs_trace_sync_job_line(), private.fs_trace_sync_invoice_line(), private.fs_pin_production_drawing(),
  private.fs_trace_sync_edges(), private.fs_trace_walk(uuid, text, uuid, boolean, boolean)
  from public, anon, authenticated, service_role;
commit;
