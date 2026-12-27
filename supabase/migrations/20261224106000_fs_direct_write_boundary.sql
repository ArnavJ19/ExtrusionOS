-- FS-89. A signed-in browser session may write a table directly only where a server action still does so.
-- Every other table is written by database commands, which check the role, the company and the rules themselves.
begin;
set local lock_timeout = '10s';

create table private.fs_direct_write_allowlist (
  table_name text not null, operation text not null check (operation in ('INSERT','UPDATE','DELETE')), writer text not null,
  primary key (table_name, operation)
);
revoke all on private.fs_direct_write_allowlist from public, anon, authenticated;
comment on table private.fs_direct_write_allowlist is
  'FS-89: direct writes a server action makes with the signed-in session, still limited by row security. The schema contract refuses any other.';
insert into private.fs_direct_write_allowlist(table_name, operation, writer) values
  ('app_users','UPDATE','own contact details: only the columns granted earlier'),
  ('customers','INSERT','lib/actions/in-task-customers.ts, lib/actions/operational-records.ts, company import'),
  ('customers','UPDATE','lib/actions/operational-records.ts'),
  ('vendors','INSERT','lib/actions/in-task-vendors.ts, lib/actions/operational-records.ts, company import'),
  ('vendors','UPDATE','lib/actions/operational-records.ts'),
  ('inventory_items','INSERT','lib/actions/operational-records.ts, company import'),
  ('inventory_items','UPDATE','lib/actions/operational-records.ts'),
  ('machines','INSERT','lib/actions/operational-records.ts'),
  ('machines','UPDATE','lib/actions/operational-records.ts'),
  ('packaging_materials','INSERT','lib/actions/operational-records.ts'),
  ('packaging_materials','UPDATE','lib/actions/operational-records.ts'),
  ('packaging_material_purchases','INSERT','lib/actions/operational-records.ts'),
  ('packaging_material_purchases','UPDATE','lib/actions/operational-records.ts'),
  ('dealer_order_comments','INSERT','app/api/dealer-orders/[id]/comments'),
  ('data_exchange_jobs','INSERT','app/api/enterprise/data-exchange'),
  ('data_exchange_jobs','UPDATE','app/api/enterprise/data-exchange'),
  ('discrepancy_recounts','INSERT','lib/enterprise/dealer-workflows.ts'),
  ('inventory_discrepancies','UPDATE','lib/enterprise/dealer-workflows.ts'),
  ('entity_revisions','INSERT','lib/pcda/version.ts'),
  ('leads','INSERT','app/api/crm/leads'),
  ('tenders','INSERT','lib/actions/tenders.ts'),
  ('technical_reports','INSERT','lib/actions/pcda-reports.ts'),
  ('report_exports','INSERT','app/api/reports/audit-logs/export'),
  ('qr_codes','INSERT','app/api/qr-codes, lib/pdf/loaders.ts'),
  ('qr_codes','UPDATE','lib/actions/scan.ts'),
  ('scan_events','INSERT','lib/actions/scan.ts'),
  ('quotes','UPDATE','lib/actions/quotes-orders.ts'),
  ('profile_optimization_runs','INSERT','lib/systems-configurator/actions.ts'),
  ('profile_stock_reservations','INSERT','lib/systems-configurator/actions.ts'),
  ('finish_options','INSERT','lib/systems-configurator/actions.ts'),
  ('glass_items','INSERT','lib/systems-configurator/actions.ts'),
  ('hardware_items','INSERT','lib/systems-configurator/actions.ts'),
  ('system_configurations','INSERT','lib/systems-configurator/actions.ts'),
  ('system_profiles','INSERT','lib/systems-configurator/actions.ts'),
  ('system_series','INSERT','lib/systems-configurator/actions.ts'),
  ('system_templates','INSERT','lib/systems-configurator/actions.ts'),
  ('system_templates','UPDATE','lib/systems-configurator/actions.ts');
insert into private.fs_direct_write_allowlist(table_name, operation, writer)
select c.relname, op, 'lib/master-data/service.ts'
from pg_class c cross join unnest(array['INSERT','UPDATE','DELETE']) op
where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname like 'pcda\_master\_%';

do $revoke$
declare r record; v_count integer := 0;
begin
  for r in
    select c.relname, op from pg_class c cross join unnest(array['INSERT','UPDATE','DELETE']) op
    where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p','v')
      and (has_table_privilege('authenticated', c.oid, op) or (op <> 'DELETE' and has_any_column_privilege('authenticated', c.oid, op)))
      and not exists (select 1 from private.fs_direct_write_allowlist a where a.table_name = c.relname and a.operation = op)
  loop
    execute format('revoke %s on public.%I from authenticated', r.op, r.relname);
    v_count := v_count + 1;
  end loop;
  raise notice 'FS-89: % direct write permissions removed', v_count;
end
$revoke$;

-- A dealer adds stock already in the dealership. The direct insert behind this screen lost its permission when
-- finished stock moved to the ledger, so the entry was always refused. The command restores it with its own checks.
create function public.record_dealer_stock(p_request_id uuid, p_payload jsonb) returns uuid
language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_company uuid := private.get_current_user_company_id(); v_dealer uuid := private.get_current_user_dealer_id();
  v_role text := private.get_current_user_role(); v_id uuid; v_pieces integer; v_length numeric; v_kg numeric;
begin
  if auth.uid() is null or v_company is null or v_dealer is null or coalesce(v_role, '') not in ('dealer_admin','dealer_staff') then
    raise exception 'Only dealership staff can add dealer stock' using errcode = '42501'; end if;
  if p_request_id is null or jsonb_typeof(p_payload) is distinct from 'object'
    or p_payload - array['profile_id','finish','piece_length_m','quantity_pieces','total_weight_kg','bundle_number','location','notes'] <> '{}'::jsonb then
    raise exception 'Invalid stock entry' using errcode = '22023'; end if;
  -- The same request replays to the same batch.
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text || ':dealer-stock', 0));
  select id into v_id from public.profile_stock_batches where id = p_request_id and company_id = v_company and dealer_id = v_dealer;
  if v_id is not null then return v_id; end if;
  v_pieces := (p_payload ->> 'quantity_pieces')::integer; v_length := (p_payload ->> 'piece_length_m')::numeric; v_kg := (p_payload ->> 'total_weight_kg')::numeric;
  if coalesce(v_pieces, 0) <= 0 or coalesce(v_length, 0) <= 0 or coalesce(v_kg, 0) <= 0 or 'NaN'::numeric in (v_length, v_kg) then
    raise exception 'Give the pieces, the length of each piece and the weight' using errcode = '23514'; end if;
  if nullif(btrim(p_payload ->> 'finish'), '') is null then raise exception 'Give the finish' using errcode = '23514'; end if;
  if not exists (select 1 from public.aluminium_profiles where id = (p_payload ->> 'profile_id')::uuid and company_id = v_company and is_active and deleted_at is null) then
    raise exception 'Choose an active profile' using errcode = '23503'; end if;
  insert into public.profile_stock_batches(id, company_id, dealer_id, profile_id, finish, piece_length_m, length_m, quantity_pieces, total_weight_kg,
    bundle_number, location, notes, status, origin_type, qc_status)
  values (p_request_id, v_company, v_dealer, (p_payload ->> 'profile_id')::uuid, btrim(p_payload ->> 'finish'), v_length, round(v_length * v_pieces, 3), v_pieces, v_kg,
    nullif(btrim(p_payload ->> 'bundle_number'), ''), nullif(btrim(p_payload ->> 'location'), ''), nullif(btrim(p_payload ->> 'notes'), ''), 'available', 'dealer_manual', 'not_required')
  returning id into v_id;
  return v_id;
end
$$;
revoke all on function public.record_dealer_stock(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.record_dealer_stock(uuid, jsonb) to authenticated;

commit;
