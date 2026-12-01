begin;

create table public.gate_visits (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  kind text not null check (kind in ('vehicle','visitor')),
  name text not null check (length(btrim(name)) between 2 and 100),
  purpose text not null check (length(btrim(purpose)) between 5 and 200),
  vehicle text check (vehicle ~ '^[A-Z0-9]{4,12}$'),
  dispatch_id uuid,
  purchase_order_id uuid references public.purchase_orders(id),
  returnable_pass_id uuid references public.returnable_gate_passes(id),
  entered_at timestamptz not null default clock_timestamp(),
  entered_by uuid not null references public.app_users(id),
  exited_at timestamptz,
  exited_by uuid references public.app_users(id),
  foreign key (company_id, dispatch_id) references public.dispatches(company_id,id),
  check ((kind = 'vehicle') = (vehicle is not null)),
  check (num_nonnulls(dispatch_id,purchase_order_id,returnable_pass_id) <= 1),
  check (kind = 'vehicle' or num_nonnulls(dispatch_id,purchase_order_id,returnable_pass_id) = 0),
  check ((exited_at is null) = (exited_by is null))
);
create index gate_visits_company_idx on public.gate_visits(company_id, entered_at desc, id desc);
create unique index gate_visits_vehicle_open on public.gate_visits(company_id, vehicle) where kind = 'vehicle' and exited_at is null;
create index gate_visits_open_dispatch_idx on public.gate_visits(company_id, dispatch_id, vehicle) where exited_at is null;
alter table public.gate_visits enable row level security;
revoke all on public.gate_visits from public, anon, authenticated;

alter table public.dispatch_gate_exits add column gate_visit_id uuid references public.gate_visits(id);
create unique index dispatch_gate_exit_for_visit on public.dispatch_gate_exits(gate_visit_id) where gate_visit_id is not null;

create function public.fs_gate_register(p_command text, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  actor record;
  visit public.gate_visits;
  entered_name text;
  entered_purpose text;
  plate text;
  dispatch uuid;
  po uuid;
  pass uuid;
  search text;
  page integer;
  rows jsonb;
  total integer;
  visit_kind text := p_payload ->> 'kind';
begin
  select * into actor from private.ap_ctx(private.ap4_gate_roles());
  if p_command = 'list' then
    perform private.ap_keys(p_payload,array['page','search']);
    search := lower(private.ap_text(p_payload ->> 'search','Search',1,80,false));
    page := private.ap3_page(p_payload);
    with matching as (
      select v.id,v.kind,v.name,v.purpose,v.vehicle,v.entered_at,v.exited_at,v.dispatch_id,v.purchase_order_id,v.returnable_pass_id,
        d.dispatch_number,o.po_number,p.pass_number,
        round(extract(epoch from (v.exited_at - v.entered_at)) / 60, 1) turnaround_minutes
      from public.gate_visits v
      left join public.dispatches d on (d.company_id,d.id) = (v.company_id,v.dispatch_id)
      left join public.purchase_orders o on (o.company_id,o.id) = (v.company_id,v.purchase_order_id)
      left join public.returnable_gate_passes p on (p.company_id,p.id) = (v.company_id,v.returnable_pass_id)
      where v.company_id = actor.company_id and (search is null or
        strpos(lower(concat_ws(' ',v.name,v.vehicle,v.purpose,d.dispatch_number,o.po_number,p.pass_number)),search) > 0)
    )
    select (select count(*) from matching), coalesce((select jsonb_agg(to_jsonb(r) order by r.entered_at desc,r.id desc)
      from (select * from matching order by entered_at desc,id desc limit 10 offset (page-1)*10) r),'[]'::jsonb)
      into total,rows;
    return jsonb_build_object('rows',rows,'total_count',total,'page',page);
  elsif p_command = 'arrive' then
    perform private.ap_keys(p_payload,array['kind','name','purpose','vehicle','dispatch_id','po_number','pass_number']);
    entered_name := private.ap_text(p_payload ->> 'name','Driver or visitor name',2,100);
    entered_purpose := private.ap_text(p_payload ->> 'purpose','Purpose',5,200);
    plate := private.ap4_norm_vehicle(p_payload ->> 'vehicle');
    dispatch := private.ap_uuid(p_payload, 'dispatch_id', false);
    if visit_kind = 'vehicle' then
      if plate is null or length(plate) not between 4 and 12 then raise exception 'AP: Enter the vehicle number plate.'; end if;
      if dispatch is not null then
        if not exists (select 1 from public.dispatches d where (d.company_id,d.id) = (actor.company_id,dispatch)
          and d.delivery_status in ('pending','dispatched')) then
          raise exception 'AP: Select a current dispatch for this vehicle.';
        end if;
      elsif nullif(btrim(p_payload ->> 'po_number'),'') is not null then
        select id into po from public.purchase_orders where company_id = actor.company_id
          and upper(po_number) = upper(private.ap_text(p_payload ->> 'po_number','Purchase order',1,80)) and status = 'open';
        if not found then raise exception 'AP: The open purchase order was not found.'; end if;
      elsif nullif(btrim(p_payload ->> 'pass_number'),'') is not null then
        select id into pass from public.returnable_gate_passes where company_id = actor.company_id
          and upper(pass_number) = upper(private.ap_text(p_payload ->> 'pass_number','Gate pass',1,80)) and status in ('approved','out');
        if not found then raise exception 'AP: The approved returnable gate pass was not found.'; end if;
      end if;
      if num_nonnulls(dispatch,po,pass) <> 1 then raise exception 'AP: Link a dispatch, open purchase order or approved gate pass.'; end if;
    elsif visit_kind = 'visitor' then
      if plate is not null or dispatch is not null then raise exception 'AP: Use a vehicle arrival for a shipment or vehicle.'; end if;
    else raise exception 'AP: Choose a vehicle or visitor.';
    end if;
    insert into public.gate_visits(company_id,kind,name,purpose,vehicle,dispatch_id,purchase_order_id,returnable_pass_id,entered_by)
      values (actor.company_id,visit_kind,entered_name,entered_purpose,plate,dispatch,po,pass,actor.actor_id) returning * into visit;
    return jsonb_build_object('id',visit.id,'message','Arrival recorded.');
  elsif p_command = 'depart' then
    perform private.ap_keys(p_payload,array['id']);
    select * into visit from public.gate_visits where (company_id,id) = (actor.company_id,private.ap_uuid(p_payload,'id')) for update;
    if not found then raise exception 'AP: Visit not found.'; end if;
    if visit.exited_at is not null then return jsonb_build_object('id',visit.id,'message','Departure already recorded.'); end if;
    if visit.dispatch_id is not null then raise exception 'AP: Release the loaded dispatch from the gate queue.'; end if;
    if visit.purchase_order_id is not null and not exists (select 1 from public.purchase_receipts r
      where (r.company_id,r.purchase_order_id) = (actor.company_id,visit.purchase_order_id) and r.created_at >= visit.entered_at) then
      raise exception 'AP: Record the linked purchase receipt before this vehicle leaves.';
    end if;
    if visit.returnable_pass_id is not null and not exists (select 1 from public.returnable_gate_passes p
      where (p.company_id,p.id) = (actor.company_id,visit.returnable_pass_id) and p.status = 'out') then
      raise exception 'AP: Record departure on the approved returnable gate pass first.';
    end if;
    update public.gate_visits set exited_at = clock_timestamp(), exited_by = actor.actor_id where id = visit.id;
    return jsonb_build_object('id',visit.id,'message','Departure recorded.');
  end if;
  raise exception 'AP: Unknown gate request.';
exception when unique_violation then
  raise exception 'AP: This vehicle already has an open gate visit. Use the current visit.';
end;
$$;
revoke all on function public.fs_gate_register(text,jsonb) from public,anon;
grant execute on function public.fs_gate_register(text,jsonb) to authenticated;

create function private.fs_close_dispatch_gate_visit()
returns trigger language plpgsql security definer set search_path = pg_catalog as $$
begin
  update public.gate_visits set exited_at = new.exited_at, exited_by = new.recorded_by
    where (company_id,dispatch_id,vehicle) = (new.company_id,new.dispatch_id,new.vehicle_number) and exited_at is null
    returning id into new.gate_visit_id;
  if new.weighing_session_id is not null and new.gate_visit_id is null then
    raise exception 'AP: Record this vehicle arrival against the dispatch before releasing the load.';
  end if;
  return new;
end;
$$;
revoke all on function private.fs_close_dispatch_gate_visit() from public, anon, authenticated;
create trigger fs_close_dispatch_gate_visit before insert on public.dispatch_gate_exits for each row
  execute function private.fs_close_dispatch_gate_visit();

commit;
