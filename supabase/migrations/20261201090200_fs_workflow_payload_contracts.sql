-- FS-104 and FS-105. Shared transitions and versioned commercial snapshots.
begin;

create table private.fs_workflow_states (
  workflow text not null, state text not null, label text not null, position integer not null,
  primary key (workflow,state), unique (workflow,position)
);
create table private.fs_workflow_transitions (
  workflow text not null, from_state text not null, to_state text not null,
  operation text, quick_action boolean not null default false,
  primary key (workflow,from_state,to_state),
  foreign key (workflow,from_state) references private.fs_workflow_states(workflow,state),
  foreign key (workflow,to_state) references private.fs_workflow_states(workflow,state)
);
revoke all on private.fs_workflow_states, private.fs_workflow_transitions from public, anon, authenticated;

insert into private.fs_workflow_states(workflow,state,label,position)
select family, state, initcap(replace(state,'_',' ')), ordinality
from (values
  ('quote',array['draft','internal_review','approved_for_sending','sent','customer_approved','customer_rejected','expired','converted_to_order']),
  ('dispatch',array['pending','dispatched','in_transit','delivered','delayed','damaged','returned']),
  ('production',array['planned','ready','in_progress','completed','on_hold','cancelled']),
  ('invoice',array['draft','generated','sent','partially_paid','paid','overdue','credited','cancelled']),
  ('order',array['order_confirmed','die_ready','billet_ready','billet_heating','extrusion_planned','extruded','stretching','cutting',
    'aging','surface_treatment','finishing','packing','dispatched','delivered','payment_pending','closed','cancelled'])
) registry(family, states) cross join lateral unnest(states) with ordinality status(state,ordinality);

insert into private.fs_workflow_transitions(workflow,from_state,to_state,operation,quick_action)
select family, source, target, operation, quick_action
from (values
  ('quote','draft',array['internal_review'],null,true),
  ('quote','internal_review',array['draft','approved_for_sending'],null,true),
  ('quote','approved_for_sending',array['draft','sent'],null,true),
  ('quote','sent',array['draft','customer_approved','customer_rejected','expired'],null,true),
  ('quote','customer_approved',array['draft','converted_to_order'],null,false),
  ('quote','customer_rejected',array['draft'],null,false),
  ('quote','expired',array['draft'],null,false),
  ('quote','expired',array['sent'],'extend_validity',false),
  ('dispatch','pending',array['dispatched'],null,true),
  ('dispatch','dispatched',array['in_transit','delivered','delayed','damaged','returned'],null,true),
  ('dispatch','in_transit',array['delivered','delayed','damaged','returned'],null,true),
  ('dispatch','delayed',array['dispatched','in_transit','delivered','damaged','returned'],null,true),
  ('dispatch','damaged',array['returned'],null,true),
  ('dispatch','delivered',array['returned'],null,true),
  ('production','planned',array['ready','on_hold','cancelled'],null,true),
  ('production','ready',array['in_progress','on_hold','cancelled'],null,true),
  ('production','in_progress',array['completed','on_hold'],null,true),
  ('production','on_hold',array['in_progress','cancelled'],null,true),
  ('production','on_hold',array['ready'],'released_press_slot',false)
) actions(family,source,targets,operation,quick_action) cross join lateral unnest(targets) target;

create function private.fs_workflow_can_transition(p_workflow text, p_from text, p_to text, p_operation text default null)
returns boolean language sql stable set search_path = pg_catalog as $$
  select coalesce(p_from = p_to,false) or exists(
    select 1 from private.fs_workflow_transitions
    where workflow = p_workflow and from_state = p_from and to_state = p_to
      and (operation is null or operation = p_operation)
  )
$$;
revoke all on function private.fs_workflow_can_transition(text,text,text,text) from public, anon, authenticated;

create or replace function private.task_source_states(p_type text)
returns text[] language sql stable set search_path = pg_catalog as $$
  select case p_type
    when 'quality_inspection' then array['pending','approved','rejected','rework']
    when 'breakdown_log' then array['open','in_progress','resolved','recurring']
    else coalesce((
      select array_agg(state order by position) from private.fs_workflow_states
      where workflow = case when p_type = 'production_job' then 'production' else p_type end
    ),array[]::text[])
  end
$$;

create or replace function private.is_valid_delivery_transition(p_from text,p_to text)
returns boolean language sql stable security definer set search_path = pg_catalog
as $$ select private.fs_workflow_can_transition('dispatch',p_from,p_to) $$;

do $workflow$
declare definition text; revised text;
begin
  definition := pg_get_functiondef('private.enforce_quote_status_transition()'::regprocedure);
  revised := regexp_replace(definition, '(?s)  v_allowed := case old.status.*?  end;',
    '  v_allowed := private.fs_workflow_can_transition(''quote'', old.status, new.status,
      case when current_setting(''ap.quote_extension'',true) = new.id::text then ''extend_validity'' end);');
  if revised = definition then raise exception 'Review the installed quote transition before replacing its state list'; end if;
  execute revised;
  definition := pg_get_functiondef('public.guard_production_job_status()'::regprocedure);
  revised := regexp_replace(definition, '(?s)and not \(\s*\(old.status = ''planned''.*?\n  \) then',
    'and not private.fs_workflow_can_transition(''production'', old.status, new.status,
      case when v_has_released_slot then ''released_press_slot'' end) then');
  if revised = definition then raise exception 'Review the installed production transition before replacing its state list'; end if;
  execute revised;
end
$workflow$;

-- The physical-stock cutover keeps aggregate billet batches as private history.
-- Reversing a historical opening marks its old batch cancelled.
alter table private.billet_batches add constraint fs_billet_batch_status
  check (status in ('available','allocated','consumed','reserved','quarantined','depleted','rejected','cancelled')) not valid;
alter table public.outbound_messages add constraint fs_outbound_message_status
  check (status in ('draft','queued','sent','delivered','read','failed','manually_logged','cancelled')) not valid;
alter table public.quote_requests add constraint fs_portal_quote_request_status
  check (status in ('submitted','under_review','quote_created','rejected','closed')) not valid;
alter table public.support_tickets add constraint fs_support_ticket_status
  check (status in ('open','investigating','resolved','closed')) not valid;

do $validate$
declare item record;
begin
  for item in
    select conrelid::regclass as relation, conname, pg_get_expr(conbin,conrelid) as expression
    from pg_constraint where conname in ('fs_billet_batch_status','fs_outbound_message_status','fs_portal_quote_request_status','fs_support_ticket_status')
  loop
    begin
      execute format('alter table %s validate constraint %I',item.relation,item.conname);
    exception when check_violation then
      raise notice 'Historical statuses need review before validating % on %',item.conname,item.relation;
    end;
  end loop;
end
$validate$;

create function private.fs_snapshot_v1(p_contract text, p_value jsonb)
returns jsonb language plpgsql immutable set search_path = pg_catalog as $$
declare is_valid boolean;
begin
  if jsonb_typeof(p_value) is distinct from 'object' or
     (p_value ? 'schema_version' and p_value -> 'schema_version' is distinct from '1'::jsonb) then
    raise exception 'Invalid or unsupported % snapshot version', p_contract using errcode = '23514';
  end if;
  case p_contract
    when 'quote_revision' then
      is_valid := jsonb_typeof(p_value -> 'quote') = 'object'
        and jsonb_typeof(p_value #> '{quote,id}') = 'string' and jsonb_typeof(p_value -> 'items') = 'array';
      if is_valid is true then
        is_valid := not exists(select 1 from jsonb_array_elements(p_value -> 'items') x
          where jsonb_typeof(x) is distinct from 'object' or jsonb_typeof(x -> 'id') is distinct from 'string');
      end if;
    when 'technical_specification' then
      is_valid := jsonb_typeof(p_value -> 'profile_id') = 'string' and jsonb_typeof(p_value -> 'profile_code') = 'string'
        and jsonb_typeof(p_value -> 'section_weight_kg_per_m') = 'number'
        and jsonb_typeof(p_value -> 'alloy') = 'string' and jsonb_typeof(p_value -> 'temper') = 'string';
      if is_valid is true then is_valid := (p_value ->> 'section_weight_kg_per_m')::numeric > 0; end if;
    when 'issued_invoice' then
      is_valid := jsonb_typeof(p_value -> 'invoice_id') = 'string' and jsonb_typeof(p_value -> 'customer_id') = 'string'
        and jsonb_typeof(p_value -> 'invoice_number') = 'string' and jsonb_typeof(p_value -> 'invoice_date') = 'string'
        and jsonb_typeof(p_value -> 'subtotal') = 'number' and jsonb_typeof(p_value -> 'tax_total') = 'number'
        and jsonb_typeof(p_value -> 'grand_total') = 'number' and jsonb_typeof(p_value -> 'items') = 'array';
      if is_valid is true then
        is_valid := not exists(select 1 from jsonb_array_elements(p_value -> 'items') x
          where jsonb_typeof(x) is distinct from 'object' or jsonb_typeof(x -> 'id') is distinct from 'string'
            or jsonb_typeof(x -> 'quantity') is distinct from 'number' or jsonb_typeof(x -> 'line_total') is distinct from 'number');
      end if;
    else
      raise exception 'Unknown snapshot contract' using errcode = '22023';
  end case;
  if is_valid is distinct from true then
    raise exception 'Malformed % snapshot', p_contract using errcode = '23514';
  end if;
  return p_value || '{"schema_version":1}'::jsonb;
end
$$;
revoke all on function private.fs_snapshot_v1(text,jsonb) from public, anon, authenticated;

create function private.fs_check_commercial_snapshot() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  if tg_table_name = 'quote_revisions' then
    if tg_op = 'INSERT' or new.snapshot_json is distinct from old.snapshot_json then
      new.snapshot_json := private.fs_snapshot_v1('quote_revision',new.snapshot_json);
    end if;
  elsif tg_table_name = 'profile_technical_options' then
    if tg_op = 'INSERT' or new.snapshot is distinct from old.snapshot then
      new.snapshot := private.fs_snapshot_v1('technical_specification',new.snapshot);
    end if;
  elsif new.technical_spec_snapshot is not null and
      (tg_op = 'INSERT' or new.technical_spec_snapshot is distinct from old.technical_spec_snapshot) then
    new.technical_spec_snapshot := private.fs_snapshot_v1('technical_specification',new.technical_spec_snapshot);
  end if;
  return new;
end
$$;
revoke all on function private.fs_check_commercial_snapshot() from public, anon, authenticated;
create trigger fs_check_quote_revision before insert or update of snapshot_json on public.quote_revisions
for each row execute function private.fs_check_commercial_snapshot();
create trigger fs_check_technical_option before insert on public.profile_technical_options
for each row execute function private.fs_check_commercial_snapshot();
create trigger zzzzzz_check_quote_technical_snapshot before insert or update on public.quote_items
for each row execute function private.fs_check_commercial_snapshot();
create trigger zzzzzz_check_order_technical_snapshot before insert or update of technical_spec_snapshot on public.order_items
for each row execute function private.fs_check_commercial_snapshot();

do $invoice$
declare definition text := pg_get_functiondef('private.seal_issued_invoice_snapshot()'::regprocedure);
begin
  if strpos(definition, 'new.issued_at := coalesce(new.issued_at, now());') = 0 then
    raise exception 'Review the invoice snapshot writer before versioning it';
  end if;
  execute replace(definition,'new.issued_at := coalesce(new.issued_at, now());',
    E'v_snapshot := private.fs_snapshot_v1(''issued_invoice'',v_snapshot);\n  new.issued_at := coalesce(new.issued_at, now());');
end
$invoice$;

commit;
