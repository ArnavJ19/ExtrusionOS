-- FS-105. One written contract per stored business snapshot, checked by the database on write. The same
-- rows generate the TypeScript reader, so the screen and the database cannot disagree about the shape.
begin;
set local lock_timeout = '10s';

-- A shape is {"type":"object","keys":{"name":"string", ...}} or {"type":"array","items":<shape>}.
-- A key type is string, number, boolean, object, array or any; a trailing ? also accepts null or absent.
create function private.fs_json_matches(p_value jsonb, p_shape jsonb) returns boolean
language plpgsql immutable parallel safe set search_path = pg_catalog as $$
declare k record; v_item jsonb; v_kind text;
begin
  if p_value is null then return true; end if; -- the column's own not-null rule decides
  if p_shape ->> 'type' = 'array' then
    if jsonb_typeof(p_value) <> 'array' then return false; end if;
    if p_shape ? 'items' then
      for v_item in select * from jsonb_array_elements(p_value) loop
        if not private.fs_json_matches(v_item, p_shape -> 'items') then return false; end if;
      end loop;
    end if;
    return true;
  end if;
  if jsonb_typeof(p_value) <> 'object' then return false; end if;
  for k in select key, value from jsonb_each(coalesce(p_shape -> 'keys', '{}'::jsonb)) loop
    v_kind := coalesce(jsonb_typeof(p_value -> k.key), 'null');
    if jsonb_typeof(k.value) = 'object' then
      if not v_kind = any(array['object','array']) or not private.fs_json_matches(p_value -> k.key, k.value) then return false; end if;
    elsif v_kind = 'null' then
      if k.value #>> '{}' not like '%?' then return false; end if;
    elsif rtrim(k.value #>> '{}', '?') not in (v_kind, 'any') then return false;
    end if;
  end loop;
  return true;
end
$$;
revoke all on function private.fs_json_matches(jsonb, jsonb) from public, anon, authenticated;
-- Checks run as whoever writes the row, so writers need to call it. It reads nothing.
grant execute on function private.fs_json_matches(jsonb, jsonb) to authenticated, service_role;

create table private.fs_json_contracts (
  table_name text not null, column_name text not null, version integer not null default 1 check (version > 0),
  shape jsonb not null check (shape ->> 'type' in ('object','array')), meaning text not null,
  primary key (table_name, column_name, version)
);
revoke all on private.fs_json_contracts from public, anon, authenticated;
insert into private.fs_json_contracts(table_name, column_name, shape, meaning) values
  ('order_quote_snapshots','quote_snapshot','{"type":"object","keys":{"id":"string","company_id":"string","quote_number":"string","revision_number":"number","grand_total":"number"}}','The accepted quotation, copied when the order was made'),
  ('order_quote_snapshots','line_snapshots','{"type":"array","items":{"type":"object","keys":{"id":"string","quote_id":"string"}}}','The accepted quotation lines'),
  ('order_quote_snapshots','party_snapshot','{"type":"object","keys":{"customer_name":"string?","delivery_address":"string?"}}','The accepted customer and site details'),
  ('quote_party_snapshots','snapshot','{"type":"object","keys":{"customer_name":"string?","delivery_address":"string?"}}','Customer and site details as issued'),
  ('dispatch_party_snapshots','party','{"type":"object","keys":{"customer_name":"string?","delivery_address":"string?","contact_name":"string?","contact_phone":"string?"}}','Who the shipment was addressed to'),
  ('quote_conversion_reviews','accepted_snapshot','{"type":"object","keys":{"quote":{"type":"object","keys":{"id":"string"}},"items":{"type":"array","items":{"type":"object","keys":{"id":"string"}}}}}','What was reviewed before converting the quotation'),
  ('quote_items','configuration_cut_snapshot','{"type":"array","items":{"type":"object","keys":{"cut_id":"string","kind":"string","cut_length_mm":"number","pieces":"number","length_m":"number","weight_kg":"number"}}}','Door and window cut list behind the line'),
  ('order_items','configuration_cut_snapshot','{"type":"array","items":{"type":"object","keys":{"cut_id":"string","kind":"string","cut_length_mm":"number","pieces":"number","length_m":"number","weight_kg":"number"}}}','Door and window cut list behind the line'),
  ('customer_statements','lines','{"type":"array","items":{"type":"object","keys":{"date":"string","kind":"string","reference":"string?","debit":"number","credit":"number","balance":"number"}}}','Statement movements in date order'),
  ('customer_statements','open_invoices','{"type":"array","items":{"type":"object","keys":{"invoice_number":"string","invoice_date":"string","due_date":"string?","total":"number","balance":"number","days_overdue":"number?"}}}','Invoices open at the period end'),
  ('payment_reminders','invoices','{"type":"array","items":{"type":"object","keys":{"invoice_id":"string","invoice_number":"string","due_date":"string","balance":"number","days":"number"}}}','Invoices the reminder asks about'),
  ('order_delay_notices','lines','{"type":"array","items":{"type":"object","keys":{"order_item_id":"string","profile":"string?","ordered_kg":"number?","due_date":"string?","estimated_date":"string?"}}}','Late order lines named in the notice'),
  ('credit_notes','item_snapshot','{"type":"array","items":{"type":"object","keys":{}}}','Lines credited'),
  ('supplier_purchase_bills','match_snapshot','{"type":"object","keys":{"matched":"boolean?"}}','Result of the three-way match'),
  ('quality_pack_issues','manifest','{"type":"object","keys":{"dispatch_number":"string","version":"number","issued_at":"string","items":{"type":"array","items":{"type":"object","keys":{"label":"string","kind":"string","state":"string"}}}}}','Documents in the issued quality pack'),
  ('mis_packs','data','{"type":"object","keys":{"month":"string","from":"string","to":"string","kpis":"object","budget":"object","production":"object"}}','Figures in the monthly management pack'),
  ('job_profit_snapshots','model','{"type":"object","keys":{"order_id":"string","order_number":"string","has_estimate":"boolean","invoice_count":"number"}}','Estimate against recorded result for the order'),
  ('toll_statements','model','{"type":"object","keys":{"agreement":"object","totals":"object","charge_basis":"string","charge_basis_kg":"number","conversion_rate_per_kg":"number","conversion_charge_draft":"number"}}','Customer metal account at the statement date'),
  ('foundry_heat_costs','breakdown','{"type":"object","keys":{"heat_id":"string","alloy":"string?","accepted_kg":"number"}}','How the heat cost was built up'),
  ('delivery_appointment_revisions','snapshot','{"type":"object","keys":{"id":"string","company_id":"string","revision":"number"}}','The appointment before it was revised');

do $contracts$
declare c private.fs_json_contracts; v_name text;
begin
  for c in select * from private.fs_json_contracts order by table_name, column_name loop
    v_name := left(format('fs105_%s_%s_v%s', c.table_name, c.column_name, c.version), 63);
    execute format('alter table public.%I add constraint %I check (private.fs_json_matches(%I, %L::jsonb)) not valid',
      c.table_name, v_name, c.column_name, c.shape);
    begin
      execute format('alter table public.%I validate constraint %I', c.table_name, v_name);
    exception when check_violation then
      raise notice 'Older snapshots in %.% predate this contract. New ones are checked.', c.table_name, c.column_name;
    end;
  end loop;
end
$contracts$;

commit;
