begin;
set local lock_timeout = '5s';

alter view private.fs_trace_nodes rename to fs_trace_material_nodes;
create view private.fs_trace_nodes as
select * from private.fs_trace_material_nodes
union all
select r.company_id,'rework',r.id,coalesce(q.batch_number,'Rework') || ' / ' || replace(r.method,'_',' '),
  case when r.resolution_id is not null then 'released' when r.worked_at is not null then 'awaiting_reinspection' else 'open' end,
  jsonb_build_object('date',r.ordered_at,'weight_kg',r.input_kg,'good_kg',r.good_kg,'rejected_kg',r.rejected_kg,'process_loss_kg',r.loss_kg)
from public.quality_rework_orders r join public.quality_inspections q on (q.company_id,q.id)=(r.company_id,r.inspection_id);
revoke all on private.fs_trace_nodes from public,anon,authenticated,service_role;

create function private.fs_trace_metal_lot_disposition() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare kind text := case when new.source_table='foundry_aluminium_scrap' then 'scrap' else 'charge_lot' end;
begin
  if new.disposition='hold' and exists (select 1 from public.lineage_edges e
    where (e.company_id,e.parent_kind,e.parent_id)=(new.company_id,kind,new.source_id) and e.material) then
    perform private.fs_open_quality_recall(new.company_id,kind,new.source_id,new.id,left(new.reason,1000));
  end if;
  return null;
end;
$$;
create trigger fs_trace_metal_lot_disposition after insert on public.metal_source_dispositions
for each row execute function private.fs_trace_metal_lot_disposition();
revoke all on function private.fs_trace_metal_lot_disposition() from public,anon,authenticated,service_role;

create unique index if not exists fs_shade_company_key on public.shade_references(company_id,id);
create unique index if not exists fs_shade_document_company_key on public.technical_documents(company_id,id);
create table private.fs_shade_panel_photos (
  company_id uuid not null,
  shade_id uuid not null,
  document_id uuid not null,
  recorded_by uuid not null,
  recorded_at timestamptz not null default clock_timestamp(),
  primary key(company_id,shade_id,document_id),
  foreign key(company_id,shade_id) references public.shade_references(company_id,id),
  foreign key(company_id,document_id) references public.technical_documents(company_id,id),
  foreign key(company_id,recorded_by) references public.app_users(company_id,id)
);
create index fs_shade_photo_latest on private.fs_shade_panel_photos(company_id,shade_id,recorded_at desc);
alter table private.fs_shade_panel_photos enable row level security;
revoke all on private.fs_shade_panel_photos from public,anon,authenticated,service_role;

create view private.fs_approved_panel_images as
select d.company_id,d.id,d.file_name,d.storage_bucket,d.storage_path,d.mime_type
from public.technical_documents d where
  d.approval_status='approved' and d.storage_bucket='documents' and d.storage_path like d.company_id::text || '/%'
  and d.mime_type in ('image/jpeg','image/png','image/webp');
revoke all on private.fs_approved_panel_images from public,anon,authenticated,service_role;

create function public.attach_finishing_shade_photo(p_shade uuid,p_document uuid) returns uuid
language plpgsql security definer set search_path = pg_catalog as $$
declare c uuid:=private.commercial_actor(array['owner','admin','factory_manager','quality']);
begin
  perform 1 from public.shade_references where (company_id,id,status)=(c,p_shade,'approved') for share;
  if not found or not exists(select 1 from private.fs_approved_panel_images d where (d.company_id,d.id)=(c,p_document)) then
    raise exception 'Choose an approved shade reference and a private approved photo' using errcode='23514';
  end if;
  insert into private.fs_shade_panel_photos(company_id,shade_id,document_id,recorded_by)
    values(c,p_shade,p_document,auth.uid()) on conflict do nothing;
  return p_shade;
end;
$$;

create function public.get_finishing_shade_evidence(p_job uuid) returns jsonb
language plpgsql security definer stable set search_path = pg_catalog as $$
declare c uuid:=private.commercial_actor(array['owner','admin','factory_manager','quality','production_manager','production','inventory_manager','dispatch_manager','accounts']);
begin
  return jsonb_build_object('panels',coalesce((
    select jsonb_agg(to_jsonb(q) order by code,id) from (
      select distinct s.id,s.ref_code code,s.shade_name name,s.specification,s.sample_location,s.assessment_conditions,
        exists(select 1 from private.fs_shade_panel_photos p join private.fs_approved_panel_images d
          on (d.company_id,d.id)=(p.company_id,p.document_id) where (p.company_id,p.shade_id)=(c,s.id)) has_photo
      from public.finishing_jobs f join public.production_job_lines l on (l.company_id,l.production_job_id)=(f.company_id,f.production_job_id)
      join public.shade_bindings b on (b.company_id,b.order_item_id,b.status)=(l.company_id,l.order_item_id,'active')
      join public.shade_references s on (s.company_id,s.id,s.status)=(b.company_id,b.reference_id,'approved')
      where (f.company_id,f.id)=(c,p_job) order by code,id limit 20
    ) q),'[]'),
    'photos',coalesce((select jsonb_agg(to_jsonb(q) order by file_name,id) from (
      select id,file_name from private.fs_approved_panel_images where company_id=c
      and private.get_current_user_role() in ('owner','admin','factory_manager','quality')
      order by file_name,id limit 40
    ) q),'[]'));
end;
$$;

create function public.get_finishing_shade_photo(p_shade uuid) returns jsonb
language plpgsql security definer stable set search_path = pg_catalog as $$
declare c uuid:=private.commercial_actor(array['owner','admin','factory_manager','quality','production_manager','production','inventory_manager','dispatch_manager','accounts']);
begin
  return (select jsonb_build_object('path',d.storage_path,'mime',d.mime_type)
    from private.fs_shade_panel_photos p join private.fs_approved_panel_images d on (d.company_id,d.id)=(p.company_id,p.document_id)
    join public.shade_references s on (s.company_id,s.id,s.status)=(p.company_id,p.shade_id,'approved')
    where (p.company_id,p.shade_id)=(c,p_shade) order by p.recorded_at desc,p.document_id limit 1);
end;
$$;

revoke all on function public.attach_finishing_shade_photo(uuid,uuid),public.get_finishing_shade_evidence(uuid),
  public.get_finishing_shade_photo(uuid) from public,anon,authenticated,service_role;
grant execute on function public.attach_finishing_shade_photo(uuid,uuid),public.get_finishing_shade_evidence(uuid),
  public.get_finishing_shade_photo(uuid) to authenticated;
commit;
