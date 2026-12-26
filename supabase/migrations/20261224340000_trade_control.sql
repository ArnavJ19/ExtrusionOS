-- Dealer inventory system (5 of 7): SOP enforcement, alerts, AI enquiries, the command gateway and the scheduled sweep.
begin;
set local lock_timeout = '5s';

-- ------------------------------------------------------------------ SOPs that stop the work
create table public.trade_sop_rules (
  id uuid primary key default gen_random_uuid(), company_id uuid not null, unit_id uuid not null,
  op_key text not null check (op_key ~ '^[a-z_]{3,40}$'), title text not null, title_hi text, trigger_text text not null, responsible text not null, inputs text not null,
  checklist jsonb not null check (jsonb_typeof(checklist) = 'array'), evidence text not null, approval_authority text not null, permitted text not null, prohibited text not null, escalation text not null, exceptions text not null, completion text not null, records text not null,
  procedure_id uuid references public.operating_procedures(id), enforced boolean not null, revision integer not null default 1,
  updated_by uuid, created_at timestamptz not null default clock_timestamp(), updated_at timestamptz not null default clock_timestamp(),
  unique (unit_id, op_key), foreign key (company_id, unit_id) references public.trade_units(company_id, id)
);
create table public.trade_sop_checks (
  id uuid primary key default gen_random_uuid(), company_id uuid not null, unit_id uuid not null, op_key text not null, revision integer not null, doc_id uuid, answers jsonb not null, evidence_ref text, procedure_version_id uuid,
  done_by uuid not null, done_by_name text not null, done_at timestamptz not null default clock_timestamp()
);
create index trade_sop_checks_day on public.trade_sop_checks(unit_id, op_key, done_at);
create index trade_sop_checks_doc on public.trade_sop_checks(company_id, doc_id) where doc_id is not null;

create function private.trade_sop(c private.trade_ctx, p_op text, p_doc uuid, p jsonb) returns void
language plpgsql security definer set search_path = public, private as $$
declare r public.trade_sop_rules; x jsonb; a jsonb := coalesce(p -> 'sop', '{}'::jsonb); v_ans jsonb := '{}'::jsonb; v_version uuid;
begin
  select * into r from public.trade_sop_rules where unit_id = c.unit_id and op_key = p_op;
  if not found then return; end if;
  if jsonb_typeof(a) <> 'object' then raise exception 'The checklist answers are not readable' using errcode = '22023'; end if;
  for x in select value from jsonb_array_elements(r.checklist) loop
    if coalesce(a ->> (x ->> 'k'), 'false') <> 'true' and r.enforced and coalesce((x ->> 'required')::boolean, true) then
      raise exception '%: confirm "%" first', r.title, x ->> 'label' using errcode = '23514', hint = 'sop:' || p_op;
    end if;
    v_ans := v_ans || jsonb_build_object(x ->> 'k', coalesce(a ->> (x ->> 'k'), 'false') = 'true');
  end loop;
  if r.enforced or a <> '{}'::jsonb then
    if r.procedure_id is not null then
      select v.id into v_version from public.procedure_versions v where v.company_id = c.company_id and v.procedure_id = r.procedure_id and v.released_at is not null and v.withdrawn_at is null order by v.version_no desc limit 1;
    end if;
    insert into public.trade_sop_checks(company_id, unit_id, op_key, revision, doc_id, answers, evidence_ref, procedure_version_id, done_by, done_by_name) values (c.company_id, c.unit_id, p_op, r.revision, p_doc, v_ans, left(a ->> 'evidence', 300), v_version, c.actor_id, c.actor_name);
  end if;
end $$;

-- ------------------------------------------------------------------ alerts: a register of events with owners, delivered through the existing notifications
create table public.trade_alert_rules (
  id uuid primary key default gen_random_uuid(), company_id uuid not null, unit_id uuid not null, event_key text not null check (event_key ~ '^[a-z_]{3,40}$'), label text not null,
  roles text[] not null check (cardinality(roles) > 0), priority text not null check (priority in ('low', 'normal', 'high', 'critical')),
  due_hours integer check (due_hours between 1 and 2160),   -- null until management sets a service level
  escalate_roles text[] not null default '{}', enabled boolean not null default true, updated_by uuid, created_at timestamptz not null default clock_timestamp(), updated_at timestamptz not null default clock_timestamp(),
  unique (unit_id, event_key), foreign key (company_id, unit_id) references public.trade_units(company_id, id)
);
create table public.trade_alerts (
  id uuid primary key default gen_random_uuid(), company_id uuid not null, unit_id uuid not null, site_id uuid, event_key text not null, alert_key text not null, doc_id uuid,
  title text not null, body text, priority text not null, roles text[] not null, status text not null default 'open' check (status in ('open', 'acknowledged', 'resolved')),
  due_at timestamptz, escalated_at timestamptz, acknowledged_by uuid, acknowledged_at timestamptz, resolved_by uuid, resolved_at timestamptz, resolution text, evidence_ref text, created_at timestamptz not null default clock_timestamp(), updated_at timestamptz not null default clock_timestamp()
);
create unique index trade_alerts_once on public.trade_alerts(unit_id, alert_key) where status <> 'resolved';
create index trade_alerts_queue on public.trade_alerts(unit_id, status, created_at desc);

create function private.trade_alert_send(p_alert uuid, p_roles text[], p_actor uuid, p_prefix text) returns integer language plpgsql security definer set search_path = public, private as $$
declare a public.trade_alerts; n integer;
begin
  select * into a from public.trade_alerts where id = p_alert;
  with boss as (select u.id user_id from public.app_users u join public.trade_units t on t.id = a.unit_id and t.dealer_id = u.dealer_id where u.is_active and u.role = 'dealer_admin'),
  held as (select distinct s.user_id from public.trade_staff s join public.app_users u on u.id = s.user_id and u.is_active where s.unit_id = a.unit_id and s.is_active and (s.site_id is null or a.site_id is null or s.site_id = a.site_id) and s.role = any(p_roles)),
  who as (select user_id from held union select user_id from boss where 'unit_admin' = any(p_roles) or 'director' = any(p_roles) or not exists (select 1 from held)),
  -- A dealer without an administrator: Omalco's owner and admins hear about it rather than nobody.
  final as (select user_id from who union select u.id from public.app_users u where u.company_id = a.company_id and u.is_active and u.dealer_id is null and u.role in ('owner', 'admin') and not exists (select 1 from who))
  insert into public.notifications(company_id, recipient_user_id, notification_type, severity, title, body, action_link, condition_key, entity_reference, created_by)
  select a.company_id, user_id, 'trade_' || a.event_key, case a.priority when 'critical' then 'critical' when 'high' then 'warning' else 'info' end, left(p_prefix || a.title, 200), left(a.body, 1000), case when a.doc_id is not null then '/ims/documents/' || a.doc_id when a.event_key = 'omalco_dispatched' then '/ims/incoming/' || split_part(a.alert_key, ':', 2) else '/ims/alerts' end, 'trade:' || a.id || ':' || user_id || case when p_prefix <> '' then ':esc' else '' end, 'trade:' || a.id, p_actor from final;
  get diagnostics n = row_count; return n;
end $$;

create function private.trade_alert(c private.trade_ctx, p_event text, p_site uuid, p_doc uuid, p_title text, p_body text, p_key text) returns void language plpgsql security definer set search_path = public, private as $$
declare r public.trade_alert_rules; v_id uuid;
begin
  select * into r from public.trade_alert_rules where unit_id = c.unit_id and event_key = p_event; if not found or not r.enabled then return; end if;
  insert into public.trade_alerts(company_id, unit_id, site_id, event_key, alert_key, doc_id, title, body, priority, roles, due_at) values (c.company_id, c.unit_id, p_site, p_event, p_key, p_doc, left(p_title, 200), left(p_body, 1000), r.priority, r.roles, case when r.due_hours is not null then clock_timestamp() + make_interval(hours => r.due_hours) end)
  on conflict (unit_id, alert_key) where status <> 'resolved' do nothing returning id into v_id;
  if v_id is not null then perform private.trade_alert_send(v_id, r.roles, c.actor_id, ''); end if;
end $$;

create function private.trade_alert_clear(p_unit uuid, p_key text) returns void language plpgsql security definer set search_path = public, private as $$
declare v_id uuid;
begin
  update public.trade_alerts set status = 'resolved', resolved_at = clock_timestamp(), resolved_by = auth.uid(), resolution = 'The work was completed', updated_at = clock_timestamp() where unit_id = p_unit and alert_key = p_key and status <> 'resolved' returning id into v_id;
  if v_id is not null then update public.notifications set resolved_at = clock_timestamp(), resolution = 'Completed' where entity_reference = 'trade:' || v_id and resolved_at is null; end if;
end $$;

create function private.trade_seed_unit(c private.trade_ctx) returns void language plpgsql security definer set search_path = public, private as $$
begin
  insert into public.trade_alert_rules(company_id, unit_id, event_key, label, roles, priority, escalate_roles)
  select c.company_id, c.unit_id, k, l, r, p, e from (values
    ('below_reorder', 'Stock below reorder level', array['procurement_manager'], 'normal', array['inventory_manager']), ('stockout', 'Stock ran out', array['sales_manager', 'procurement_manager'], 'high', array['director']),
    ('enquiry_received', 'Customer requirement received', array['sales_executive', 'sales_manager'], 'normal', array['sales_manager']), ('enquiry_ambiguous', 'Enquiry needs clarification', array['sales_executive', 'sales_manager'], 'normal', array['sales_manager']),
    ('single_piece_price', 'Price needed from the Sales Manager', array['sales_manager'], 'high', array['director']), ('discount_approval', 'Discount above authority', array['sales_manager'], 'high', array['director']), ('quotation_followup', 'Quotation follow-up due', array['sales_executive'], 'normal', array['sales_manager']),
    ('pi_accepted', 'Proforma accepted', array['sales_executive', 'finance_manager', 'accounts_executive'], 'high', array['sales_manager']), ('payment_pending', 'Payment overdue', array['finance_manager', 'accounts_executive'], 'normal', array['director']), ('order_confirmed', 'Order to pick', array['warehouse_manager', 'store_supervisor', 'storekeeper'], 'normal', array['warehouse_manager']),
    ('order_overdue', 'Order past its delivery date', array['sales_executive', 'warehouse_manager'], 'high', array['sales_manager']), ('reservation_expiring', 'Reservation about to expire', array['sales_executive'], 'normal', array['sales_manager']), ('return_inspection', 'Return awaiting inspection', array['store_supervisor', 'warehouse_manager', 'quality_inspector'], 'normal', array['inventory_manager']),
    ('dispatch_ready', 'Ready for dispatch', array['dispatch_executive'], 'normal', array['warehouse_manager']), ('manufacturing_replenishment', 'Omalco to supply', array['procurement_manager', 'inventory_manager'], 'normal', array['director']), ('transfer_dispatched', 'Transfer on its way', array['warehouse_manager', 'store_supervisor', 'storekeeper'], 'normal', array['inventory_manager']),
    ('omalco_dispatched', 'Omalco dispatch on its way', array['unit_admin', 'warehouse_manager', 'store_supervisor', 'storekeeper'], 'high', array['inventory_manager']),
    ('incoming_verification', 'Incoming material to verify', array['store_supervisor', 'storekeeper'], 'normal', array['warehouse_manager']), ('stock_discrepancy', 'Stock discrepancy', array['inventory_manager', 'warehouse_manager'], 'high', array['director']), ('damaged_stock', 'Damaged stock', array['warehouse_manager'], 'normal', array['inventory_manager']),
    ('credit_limit', 'Credit limit exceeded', array['finance_manager'], 'high', array['director']), ('slow_stock', 'Slow-moving stock', array['director', 'inventory_manager'], 'low', '{}'::text[]), ('dead_stock', 'Dead stock', array['director', 'inventory_manager'], 'normal', '{}'::text[]),
    ('unauthorized_attempt', 'Unauthorised transaction attempted', array['unit_admin'], 'high', array['director']), ('day_close_pending', 'End-of-day closing pending', array['store_supervisor', 'warehouse_manager'], 'high', array['inventory_manager']), ('count_due', 'Scheduled count to do', array['storekeeper', 'store_supervisor'], 'normal', array['warehouse_manager'])
  ) v(k, l, r, p, e) on conflict (unit_id, event_key) do nothing;

  insert into public.trade_sop_rules(company_id, unit_id, op_key, title, title_hi, trigger_text, responsible, inputs, checklist, evidence, approval_authority, permitted, prohibited, escalation, exceptions, completion, records, enforced)
  select c.company_id, c.unit_id, k, t, h, tr, rs, i, (select jsonb_agg(jsonb_build_object('k', split_part(x, '=', 1), 'label', split_part(x, '=', 2), 'required', true)) from unnest(string_to_array(ch, '|')) x), ev, ap, pe, pr, es, ex, co, re, en from (values
    ('material_receiving', 'Material receiving', 'माल प्राप्ति', 'A vehicle arrives', 'Storekeeper', 'Supplier invoice or challan, purchase order or Omalco transfer', 'papers=Papers match the material|counted=Every bundle counted|measured=Length and finish checked|condition=Physical condition checked', 'Weighment and photographs of any damage', 'Store Supervisor or Warehouse Manager', 'Record what arrived', 'Posting stock before verification', 'Warehouse Manager', 'Record the discrepancy on the line and send for approval', 'Receipt submitted', 'Goods receipt note', true),
    ('physical_verification', 'Physical verification', 'भौतिक सत्यापन', 'Each receipt line', 'Storekeeper', 'Expected quantity, length and finish', 'section=Section number read from the bundle|length=Length measured|scale=Scale reading taken', 'Scale reading', 'Store Supervisor', 'Correct the actual figures', 'Copying the expected figures without checking', 'Store Supervisor', 'Mark the discrepancy', 'Line verified', 'Verified receipt line', false),
    ('goods_receipt_approval', 'Goods receipt approval', 'जीआरएन स्वीकृति', 'A receipt with a discrepancy, or a manual receipt', 'Store Supervisor', 'Verified lines and discrepancies', 'reviewed=Discrepancies reviewed|decision=Accept, quarantine or reject decided for every line', 'Approval note', 'A person who did not verify the material', 'Approve or return for re-checking', 'Approving your own verification', 'Inventory Manager', 'Quarantine and raise a dispute', 'Receipt posted', 'Stock ledger, bundles, labels', true),
    ('qr_generation', 'QR label printing', 'क्यूआर लेबल', 'New bundle or damaged label', 'Storekeeper', 'Bundle code', 'old_removed=Old label removed when replaced|attached=Label fixed to the right bundle', 'Reason for reprint', 'Not needed', 'Reprint with a reason', 'Two active labels on one bundle', 'Store Supervisor', 'Replace a damaged label with a new code', 'Label attached', 'Label history', false),
    ('warehouse_putaway', 'Put-away', 'रैक में रखना', 'Bundle in receiving', 'Storekeeper', 'Bundle and rack scan', 'rack=Bundle is physically in the rack', 'Rack scan', 'Not needed', 'Move within the site', 'Moving held stock into saleable racks', 'Store Supervisor', 'Use another free rack', 'Bundle at its location', 'Relocation movement', false),
    ('bundle_split', 'Bundle splitting', 'बंडल विभाजन', 'Part of a bundle is needed separately', 'Storekeeper', 'Bundle scan and quantity', 'scanned=Original bundle scanned|counted=Removed pieces counted twice', 'New label', 'Not needed', 'Split unreserved stock', 'Splitting without a label', 'Store Supervisor', 'Recount and correct', 'New bundle labelled', 'Parent and child bundles', true),
    ('bundle_merge', 'Bundle merging', 'बंडल मिलाना', 'Loose bundles of one product', 'Storekeeper', 'Two or more bundles', 'same=Same section, length and finish confirmed|old_labels=Old labels removed', 'New label', 'Not needed', 'Merge at one location', 'Merging different lengths or finishes', 'Store Supervisor', 'Keep separate', 'New bundle labelled', 'Merged bundle and its sources', true),
    ('stock_transfer', 'Stock transfer', 'स्टॉक ट्रांसफर', 'Approved transfer', 'Store Supervisor', 'Approved transfer and vehicle', 'loaded=Every bundle scanned while loading|papers=Challan handed to the driver', 'Vehicle number', 'Warehouse Manager', 'Dispatch approved bundles', 'Receiving your own dispatch', 'Inventory Manager', 'Resolve shortages on arrival', 'Received at destination', 'Transfer note', true),
    ('stock_reservation', 'Stock reservation', 'स्टॉक आरक्षण', 'Confirmed order', 'Sales Executive', 'Order lines', 'confirmed=Customer has confirmed the order', 'Order', 'Sales Manager for reassignment', 'Reserve free stock', 'Taking stock reserved for another customer', 'Sales Manager', 'Request reassignment', 'Reserved or on back order', 'Reservation', false),
    ('counter_sale', 'Counter sale', 'काउंटर बिक्री', 'Customer at the counter', 'Counter Sales Executive', 'Customer, products, payment', 'verified=Section, length and pieces checked with the customer|weighed=Weight taken where the rate is per kg', 'Payment reference', 'Sales Manager for price or discount; Finance for credit', 'Sell at the approved price', 'Changing an approved rate', 'Sales Manager', 'Request approval', 'Invoice posted', 'Invoice, payment, stock issue', true),
    ('pricing_approval', 'Pricing approval', 'मूल्य स्वीकृति', 'Single piece, missing price or extra discount', 'Sales Manager', 'Product, quantity and reference price', 'cost=Cost and minimum price considered', 'Decision note', 'Sales Manager', 'Approve a rate for one request', 'Approving your own request', 'Director', 'Reject with a reason', 'Decision recorded', 'Approval record', true),
    ('quotation_generation', 'Quotation', 'कोटेशन', 'Customer enquiry', 'Sales Executive', 'Customer and requirement', 'requirement=Requirement read back to the customer', 'Enquiry', 'Sales Manager when flagged', 'Quote approved prices', 'Promising stock not on hand', 'Sales Manager', 'Mark as back order', 'Quotation issued', 'Quotation', false),
    ('proforma_generation', 'Proforma invoice', 'प्रोफॉर्मा इनवॉइस', 'Customer asks for a proforma', 'Sales Executive', 'Customer tax details and requirement', 'tax=Customer GST details checked|terms=Validity and terms checked', 'Enquiry', 'Sales Manager when flagged', 'Issue at approved prices', 'Sending an unapproved proforma', 'Sales Manager', 'Revise and reissue', 'Proforma sent', 'Proforma invoice', false),
    ('material_picking', 'Material picking', 'माल निकालना', 'Reserved order', 'Storekeeper', 'Pick list', 'right_bundle=Bundle code matches the pick list|counted=Pieces counted', 'Bundle scan', 'Not needed', 'Pick the reserved bundle', 'Picking another bundle', 'Store Supervisor', 'Report a shortage', 'Material staged', 'Pick record', true),
    ('cutting', 'Cutting', 'कटिंग', 'Customer needs another length', 'Storekeeper', 'Source bundle and cut list', 'length=First cut measured|safety=Guard and eye protection used|remnant=Remnant measured and labelled', 'Measured remnant', 'Store Supervisor for reversal', 'Cut available stock', 'Scrapping a usable remnant', 'Store Supervisor', 'Reverse an unused cut', 'Pieces and remnant labelled', 'Cutting record', true),
    ('invoice_posting', 'Invoice posting', 'बिल पोस्टिंग', 'Picked order', 'Sales Executive', 'Picked quantity and weight', 'matches=Picked material matches the bill|tax=GST details checked', 'Order', 'Finance for credit', 'Bill picked material', 'Billing material not picked', 'Finance Manager', 'Cancel through approval', 'Invoice posted', 'Invoice', true),
    ('dispatch', 'Handover and dispatch', 'माल सुपुर्दगी', 'Posted invoice', 'Dispatch Executive', 'Invoice and vehicle', 'counted=Material counted against the bill|receiver=Receiver identified', 'Receiver name', 'Not needed', 'Hand over billed material', 'Handing over without a bill', 'Warehouse Manager', 'Hold the vehicle', 'Challan issued', 'Delivery challan', true),
    ('customer_return', 'Customer return', 'ग्राहक वापसी', 'Material comes back', 'Counter Sales Executive', 'Original invoice', 'invoice=Matched with the original invoice|condition=Condition seen on arrival', 'Photograph of damage', 'A different inspector', 'Receive into quarantine', 'Putting returns straight back on sale', 'Warehouse Manager', 'Refuse the return', 'Inspected and credited', 'Return note, credit note', true),
    ('supplier_return', 'Supplier return', 'सप्लायर वापसी', 'Rejected material', 'Store Supervisor', 'Bundle and reason', 'reason=Reason agreed with the supplier|counted=Pieces and weight recorded', 'Debit note reference', 'Warehouse Manager', 'Return approved bundles', 'Returning without approval', 'Procurement Manager', 'Dispute', 'Material left the site', 'Return note', true),
    ('stock_reconciliation', 'Stock reconciliation', 'स्टॉक मिलान', 'Scheduled or random count', 'Storekeeper', 'Count sheet', 'scanned=Every bundle scanned|floor=Floor and corners checked for loose material', 'Count record', 'A person who did not count', 'Count and investigate', 'Editing a balance', 'Inventory Manager', 'Independent recount', 'Count closed', 'Count and adjustments', true),
    ('inventory_adjustment', 'Inventory adjustment', 'स्टॉक सुधार', 'A proven difference', 'Store Supervisor', 'Bundle, counted figure, reason', 'recounted=Bundle recounted|cause=Cause investigated', 'Photograph or count sheet', 'Inventory Manager', 'Request a correction', 'Approving your own correction', 'Director', 'Reject and recount', 'Correction posted', 'Adjustment authorisation', true),
    ('damaged_stock', 'Damaged stock', 'क्षतिग्रस्त माल', 'Damage noticed', 'Storekeeper', 'Bundle and damaged pieces', 'separated=Damaged pieces separated and marked', 'Photograph', 'Warehouse Manager for scrapping', 'Move to the damaged area', 'Selling damaged stock as good', 'Warehouse Manager', 'Return to supplier', 'Damage recorded', 'Damage movement', true),
    ('scrap_handling', 'Scrap handling', 'स्क्रैप', 'Unusable material', 'Store Supervisor', 'Damaged or quarantined bundle', 'weighed=Scrap weighed|confirmed=Confirmed that no usable length remains', 'Weight', 'Warehouse Manager', 'Classify and send to the foundry', 'Scrapping good stock', 'Inventory Manager', 'Keep as remnant', 'Scrap classified', 'Scrap movement', true),
    ('procurement', 'Procurement', 'खरीद', 'Approved requisition', 'Procurement Executive', 'Requisition and supplier quotations', 'compared=Rates compared with the last purchase|need=Stock and open orders checked', 'Supplier quotation', 'Procurement Manager', 'Raise a purchase order', 'Ordering without approval', 'Director', 'Emergency purchase with a reason', 'Order approved', 'Purchase order', true),
    ('credit_authorization', 'Credit authorisation', 'उधार स्वीकृति', 'Unpaid balance beyond the limit', 'Finance Manager', 'Outstanding and overdue bills', 'overdue=Overdue bills reviewed|promise=Payment date agreed', 'Payment promise', 'Finance Manager', 'Approve one sale', 'Approving your own request', 'Director', 'Refuse credit', 'Decision recorded', 'Approval record', true),
    ('end_of_day', 'End-of-day closing', 'दिन का समापन', 'End of the business day', 'Store Supervisor', 'Day summary and cash', 'cash=Cash counted|upi=UPI and bank receipts matched|pending=Open items reviewed|keys=Store locked', 'Cash count', 'Finance Manager to reopen', 'Close the day', 'Posting after closing', 'Inventory Manager', 'Reopen with approval', 'Day closed', 'Daily closing report', true)
  ) v(k, t, h, tr, rs, i, ch, ev, ap, pe, pr, es, ex, co, re, en) on conflict (unit_id, op_key) do nothing;
end $$;

-- ------------------------------------------------------------------ enquiries and the AI boundary
-- The model only proposes text it read. Section numbers, weights, stock, prices and tax come from this database.
create table public.trade_messages (
  id uuid primary key default gen_random_uuid(), company_id uuid not null, unit_id uuid not null, doc_id uuid not null, direction text not null check (direction in ('in', 'out')), channel text not null check (channel in ('whatsapp', 'email', 'phone', 'walk_in', 'form')),
  body text not null check (length(body) between 1 and 8000), sender text, provider_message_id text, recorded_by uuid, created_at timestamptz not null default clock_timestamp(), foreign key (company_id, doc_id) references public.trade_docs(company_id, id)
);
create unique index trade_messages_once on public.trade_messages(unit_id, provider_message_id) where provider_message_id is not null;
create index trade_messages_doc on public.trade_messages(company_id, doc_id, created_at);
create table public.trade_ai_runs (
  id uuid primary key default gen_random_uuid(), company_id uuid not null, unit_id uuid not null, doc_id uuid, purpose text not null, model text not null, provider_request_id text, outcome text not null check (outcome in ('valid', 'repaired', 'invalid', 'provider_error', 'not_configured')), error_class text,
  duration_ms integer, prompt_tokens integer, completion_tokens integer, retries integer not null default 0, requested_by uuid not null, created_at timestamptz not null default clock_timestamp()
);
create index trade_ai_runs_day on public.trade_ai_runs(unit_id, created_at desc);

create function private.trade_section_in_text(p_section text, p_text text) returns boolean language plpgsql immutable set search_path = public, private as $$
declare t text[]; v text := private.trade_norm(p_section); i integer; x text;
begin
  if v = '' then return false; end if;
  select array_agg(y) into t from regexp_split_to_table(upper(coalesce(p_text, '')), '[^A-Z0-9]+') y where y <> '';
  for i in 1..coalesce(cardinality(t), 0) loop
    foreach x in array array[t[i], regexp_replace(t[i], '^([0-9]+)[A-Z]+$', '\1'), regexp_replace(t[i], '^([0-9]+)X[0-9]+$', '\1'), t[i] || coalesce(t[i + 1], ''), t[i] || coalesce(t[i + 1], '') || coalesce(t[i + 2], '')] loop if private.trade_norm(x) = v then return true; end if; end loop;
  end loop;
  return false;
end $$;

-- exact | alias resolve; several variants, near matches and unknown numbers never do.
create function private.trade_resolve(p_unit uuid, p_section text, p_finish text, p_colour text) returns jsonb language plpgsql stable security definer set search_path = public, private as $$
declare v text := private.trade_norm(p_section); ids uuid[]; v_how text := 'exact'; v_near jsonb;
begin
  if v = '' then return jsonb_build_object('status', 'missing', 'reason', 'The section number is missing'); end if;
  select array_agg(x.id) into ids from public.trade_products x left join public.aluminium_profiles a on a.id = x.profile_id where x.unit_id = p_unit and x.is_active and v in (private.trade_norm(x.sku), private.trade_norm(a.profile_code), private.trade_norm(a.section_number));
  if ids is null then select array_agg(distinct x.id) into ids from public.trade_products x where x.unit_id = p_unit and x.is_active and exists (select 1 from public.trade_product_aliases al join public.trade_products o on o.id = al.product_id where al.unit_id = p_unit and al.alias_norm = v and (o.id = x.id or (o.profile_id is not null and o.profile_id = x.profile_id))); v_how := 'alias'; end if;
  if ids is null then
    select jsonb_agg(jsonb_build_object('id', q.id, 'sku', q.sku, 'name', q.name)) into v_near from (select id, sku, name from public.trade_products where unit_id = p_unit and is_active and (private.trade_norm(sku) like left(v, greatest(length(v) - 1, 2)) || '%' or strpos(private.trade_norm(sku), v) > 0) order by abs(length(private.trade_norm(sku)) - length(v)), sku limit 5) q;
    return jsonb_build_object('status', 'not_found', 'reason', 'Section ' || p_section || ' is not in the catalogue', 'candidates', coalesce(v_near, '[]'::jsonb));
  end if;
  if cardinality(ids) > 1 and nullif(btrim(coalesce(p_finish, '')), '') is not null then ids := coalesce((select array_agg(id) from public.trade_products where id = any(ids) and lower(coalesce(finish, '')) like '%' || lower(btrim(p_finish)) || '%'), ids); end if;
  if cardinality(ids) > 1 and nullif(btrim(coalesce(p_colour, '')), '') is not null then ids := coalesce((select array_agg(id) from public.trade_products where id = any(ids) and lower(coalesce(colour, '')) like '%' || lower(btrim(p_colour)) || '%'), ids); end if;
  if cardinality(ids) > 1 then
    return jsonb_build_object('status', 'ambiguous', 'reason', 'Section ' || p_section || ' comes in more than one variant; ask for the finish or colour', 'candidates', (select jsonb_agg(jsonb_build_object('id', id, 'sku', sku, 'name', name, 'finish', finish, 'colour', colour) order by sku) from public.trade_products where id = any(ids)));
  end if;
  return jsonb_build_object('status', v_how, 'product_id', ids[1]);
end $$;

create function private.trade_length_mm(p_value numeric, p_unit text) returns numeric language sql immutable set search_path = pg_catalog as $$ select p_value * case lower(p_unit) when 'mm' then 1 when 'cm' then 10 when 'm' then 1000 when 'ft' then 304.8 when 'in' then 25.4 end $$;

create function private.trade_enquiry_evaluate(c private.trade_ctx, d public.trade_docs) returns jsonb language plpgsql security definer set search_path = public, private as $$
declare v_bad integer; v_short integer; v_new text; v_total integer;
begin
  select count(*), count(*) filter (where status = 'unresolved'), count(*) filter (where status = 'short') into v_total, v_bad, v_short from public.trade_doc_lines where doc_id = d.id;
  v_new := case when v_total = 0 or v_bad > 0 then 'clarification' when v_short > 0 and not coalesce((d.data ->> 'back_order')::boolean, false) then 'stock_exception' else 'ready' end;
  if v_new <> d.status then update public.trade_docs set status = v_new where id = d.id; end if;
  if v_new = 'clarification' then perform private.trade_alert(c, 'enquiry_ambiguous', d.site_id, d.id, d.doc_no || ' needs clarification', (select string_agg(coalesce(data ->> 'reason', 'Nothing was understood'), '; ') from public.trade_doc_lines where doc_id = d.id and status = 'unresolved'), 'clarify:' || d.id);
  else perform private.trade_alert_clear(c.unit_id, 'clarify:' || d.id); end if;
  return jsonb_build_object('id', d.id, 'status', v_new, 'unresolved', v_bad, 'short', v_short);
end $$;

create function private.trade_cmd_enquiry(c private.trade_ctx, p_command text, p jsonb) returns jsonb
language plpgsql security definer set search_path = public, private as $$
declare d public.trade_docs; s public.trade_sites; k public.trade_customers; m public.whatsapp_inbound_messages; e jsonb; x jsonb; pr public.trade_products; n integer := 0; v_text text; v_all text; v_ai boolean; v_len numeric; v_q numeric; v_uom text; v_status text; v_reason text; v_free numeric; v_pieces numeric; v_near numeric; v_id uuid; v_customer uuid; v_lines jsonb; v_channel text; v_stock numeric[];
begin
  if p_command = 'ai.log' then
    perform private.trade_need(c, 'ai');
    insert into public.trade_ai_runs(company_id, unit_id, doc_id, purpose, model, provider_request_id, outcome, error_class, duration_ms, prompt_tokens, completion_tokens, retries, requested_by)
    values (c.company_id, c.unit_id, private.trade_uid(p, 'id', 'an enquiry', false), private.trade_txt(p, 'purpose', 'Purpose', 3, 60), private.trade_txt(p, 'model', 'Model', 2, 120), private.trade_txt(p, 'provider_request_id', 'Reference', 1, 200, false), private.trade_txt(p, 'outcome', 'Outcome', 3, 30), private.trade_txt(p, 'error_class', 'Error', 2, 60, false),
      private.trade_num(p, 'duration_ms', 'Duration', 0, 10000000, false)::integer, private.trade_num(p, 'prompt_tokens', 'Tokens', 0, 100000000, false)::integer, private.trade_num(p, 'completion_tokens', 'Tokens', 0, 100000000, false)::integer, coalesce(private.trade_num(p, 'retries', 'Retries', 0, 100, false), 0)::integer, c.actor_id) returning id into v_id;
    return jsonb_build_object('id', v_id, 'message', 'Logged');
  elsif p_command in ('enquiry.create', 'enquiry.from_whatsapp') then
    s := private.trade_site_row(c, private.trade_uid(p, 'site_id', 'the site')); perform private.trade_need(c, 'quote', s.id); v_customer := private.trade_uid(p, 'customer_id', 'a customer', false);
    if p_command = 'enquiry.from_whatsapp' then
      if c.app_role in ('dealer_admin', 'dealer_staff') then raise exception 'These messages came to Omalco''s own number' using errcode = '42501'; end if;
      select * into m from public.whatsapp_inbound_messages where company_id = c.company_id and id = private.trade_uid(p, 'message_id', 'a message'); if not found or nullif(btrim(m.body), '') is null then raise exception 'That message has no text to read' using errcode = '23514'; end if;
      if exists (select 1 from public.trade_messages where unit_id = c.unit_id and provider_message_id = m.provider_message_id) then raise exception 'That message already has an enquiry' using errcode = '23505'; end if;
      v_text := left(m.body, 8000); v_channel := 'whatsapp'; v_customer := coalesce(v_customer, (select (array_agg(x.id))[1] from public.trade_customers x where x.unit_id = c.unit_id and x.is_active and right(regexp_replace(coalesce(x.whatsapp_number, x.phone, ''), '\D', '', 'g'), 10) = right(regexp_replace(m.from_phone, '\D', '', 'g'), 10) having count(*) = 1));
    else v_text := private.trade_txt(p, 'text', 'What the customer asked for', 2, 8000, coalesce(p ->> 'entry', 'staff') = 'ai'); v_channel := coalesce(private.trade_txt(p, 'channel', 'Channel', 4, 10, false), 'phone'); if v_channel not in ('whatsapp', 'email', 'phone', 'walk_in', 'form') then raise exception 'Choose how the enquiry came in' using errcode = '22023'; end if; end if;
    if v_customer is not null then k := private.trade_customer_check(c, v_customer); end if;
    d := private.trade_doc_new(c, 'enquiry', s.id, 'received', jsonb_strip_nulls(jsonb_build_object('customer_id', v_customer, 'party_name', coalesce(nullif(k.company_name, ''), k.customer_name, private.trade_txt(p, 'party_name', 'Customer name', 2, 160, m.id is null), m.from_phone), 'party_phone', coalesce(k.whatsapp_number, k.phone, m.from_phone, private.trade_txt(p, 'party_phone', 'Phone', 6, 20, false)), 'source_kind', v_channel, 'data', jsonb_build_object('entry', coalesce(p ->> 'entry', case when m.id is not null then 'ai' else 'staff' end)))));
    if v_text is not null then insert into public.trade_messages(company_id, unit_id, doc_id, direction, channel, body, sender, provider_message_id, recorded_by) values (c.company_id, c.unit_id, d.id, 'in', v_channel, v_text, d.party_name, m.provider_message_id, c.actor_id); end if;
    perform private.trade_alert(c, 'enquiry_received', s.id, d.id, d.doc_no || ' from ' || d.party_name, left(coalesce(v_text, 'Requirement entered by staff'), 300), 'enquiry:' || d.id);
    return jsonb_build_object('id', d.id, 'doc_no', d.doc_no, 'message', d.doc_no || ' recorded');
  end if;
  d := private.trade_doc_row(c, private.trade_uid(p, 'id', 'an enquiry'), array['enquiry']); perform private.trade_need(c, 'quote', d.site_id);
  if p_command = 'enquiry.message' then
    v_text := coalesce(p ->> 'direction', 'in'); if v_text not in ('in', 'out') then raise exception 'Choose received or sent' using errcode = '22023'; end if;
    insert into public.trade_messages(company_id, unit_id, doc_id, direction, channel, body, sender, provider_message_id, recorded_by) values (c.company_id, c.unit_id, d.id, v_text, coalesce(p ->> 'channel', d.source_kind), private.trade_txt(p, 'text', 'Message', 1, 8000), case when v_text = 'in' then d.party_name else c.actor_name end, private.trade_txt(p, 'provider_ref', 'Reference', 1, 200, false), c.actor_id);
    if v_text = 'in' and d.status in ('clarification', 'quoted') then update public.trade_docs set status = 'reading' where id = d.id; end if;
    return jsonb_build_object('id', d.id, 'message', 'Message recorded');
  elsif p_command = 'enquiry.customer' then
    k := private.trade_customer_check(c, private.trade_uid(p, 'customer_id', 'a customer')); update public.trade_docs set customer_id = k.id, party_name = coalesce(nullif(k.company_name, ''), k.customer_name), party_phone = coalesce(k.whatsapp_number, k.phone, party_phone) where id = d.id;
    return jsonb_build_object('id', d.id, 'message', 'Customer linked');
  elsif p_command = 'enquiry.lines' then
    v_ai := coalesce(p ->> 'entry', 'staff') = 'ai';
    if v_ai then perform private.trade_need(c, 'ai', d.site_id); if not coalesce((private.trade_setting(c.unit_id, 'ai_enabled') #>> '{}')::boolean, false) then raise exception 'AI reading is switched off in settings' using errcode = '23514'; end if; end if;
    if d.status not in ('received', 'reading', 'clarification', 'stock_exception', 'ready') then raise exception '% is %', d.doc_no, d.status using errcode = '23514'; end if;
    -- Lines a person corrected are not overwritten by a later machine reading.
    if v_ai and exists (select 1 from public.trade_doc_lines where doc_id = d.id and data ->> 'by' = 'staff') then raise exception 'A person already corrected these lines; review the new message yourself' using errcode = '23514'; end if;
    if jsonb_typeof(p -> 'lines') is distinct from 'array' or jsonb_array_length(p -> 'lines') > 100 then raise exception 'Enter up to 100 lines' using errcode = '22023'; end if;
    if d.status in ('received', 'clarification') then update public.trade_docs set status = 'reading' where id = d.id returning * into d; elsif d.status <> 'reading' then update public.trade_docs set status = 'clarification' where id = d.id returning * into d; end if;
    delete from public.trade_doc_lines where doc_id = d.id;
    select string_agg(body, E'\n') into v_all from public.trade_messages where doc_id = d.id and direction = 'in';
    for e in select value from jsonb_array_elements(p -> 'lines') loop
      n := n + 1; v_reason := null; v_len := null; v_pieces := null; pr := null; v_status := 'resolved'; v_free := null;
      if not v_ai and e ->> 'product_id' is not null then pr := private.trade_product_row(c, private.trade_uid(e, 'product_id', 'a product')); x := jsonb_build_object('status', 'exact');
      else
        x := private.trade_resolve(c.unit_id, e ->> 'section', e ->> 'finish', e ->> 'colour');
        if v_ai and x ->> 'status' <> 'missing' and not private.trade_section_in_text(e ->> 'section', v_all) then x := jsonb_build_object('status', 'unverified', 'reason', 'The customer did not write section ' || left(e ->> 'section', 40)); end if;
        if x ? 'product_id' then select * into pr from public.trade_products where id = (x ->> 'product_id')::uuid; end if;
      end if;
      v_reason := x ->> 'reason'; v_q := case when e ->> 'qty' ~ '^[0-9]{1,9}(\.[0-9]{1,4})?$' then (e ->> 'qty')::numeric end; v_uom := lower(coalesce(e ->> 'uom', ''));
      if coalesce(v_q, 0) <= 0 then v_reason := concat_ws('; ', v_reason, 'The quantity is missing'); v_q := null; end if;
      if v_uom not in ('piece', 'kg', 'tonne', 'metre', 'foot', 'bundle', 'set', 'box', 'packet', 'roll') then v_reason := concat_ws('; ', v_reason, 'The unit is missing'); v_uom := null; end if;
      if e ->> 'length' ~ '^[0-9]{1,6}(\.[0-9]{1,4})?$' then v_len := private.trade_length_mm((e ->> 'length')::numeric, e ->> 'length_unit'); if v_len is null then v_reason := concat_ws('; ', v_reason, 'Is the length in feet, metres or mm?'); elsif v_len not between 10 and 20000 then v_reason := concat_ws('; ', v_reason, 'The length looks wrong'); v_len := null; end if; end if;
      if pr.id is not null and pr.kind = 'profile' then
        if v_len is null and cardinality(pr.standard_lengths_mm) = 1 and e ->> 'length' is null then v_len := pr.standard_lengths_mm[1]; end if;
        if v_len is null and v_uom in ('piece', 'bundle') then v_reason := concat_ws('; ', v_reason, 'The length is missing'); end if;
        if v_len is not null then
          select array_agg(distinct length_mm) into v_stock from public.trade_lots where unit_id = c.unit_id and product_id = pr.id and qty > 0 and status = 'available';
          select y into v_near from unnest(coalesce(v_stock, '{}') || pr.standard_lengths_mm::numeric[]) y where abs(y - v_len) <= 1.5 order by abs(y - v_len) limit 1; v_len := round(coalesce(v_near, v_len), 1);
        end if;
        if v_q is not null and v_reason is null then
          v_pieces := case v_uom when 'piece' then v_q when 'bundle' then v_q * pr.pieces_per_bundle when 'kg' then ceil(v_q / nullif(private.trade_kg_per_m(pr) * v_len / 1000, 0)) when 'tonne' then ceil(v_q * 1000 / nullif(private.trade_kg_per_m(pr) * v_len / 1000, 0)) end;
          select coalesce(sum(l.qty - private.trade_open_reserved(l.id)), 0) into v_free from public.trade_lots l where l.unit_id = c.unit_id and l.product_id = pr.id and l.status = 'available' and l.qty > 0 and (v_len is null or l.length_mm = v_len);
          if v_pieces is not null and v_free < v_pieces then v_status := 'short'; end if;
        end if;
      elsif pr.id is not null and v_q is not null then v_pieces := v_q; select coalesce(sum(l.qty - private.trade_open_reserved(l.id)), 0) into v_free from public.trade_lots l where l.unit_id = c.unit_id and l.product_id = pr.id and l.status = 'available'; if v_free < v_q then v_status := 'short'; end if; end if;
      if v_reason is not null then v_status := 'unresolved'; end if;
      insert into public.trade_doc_lines(company_id, doc_id, line_no, product_id, description, length_mm, qty, uom, status, data) values (c.company_id, d.id, n, pr.id, left(coalesce(e ->> 'description', e ->> 'section', 'Line ' || n), 600), v_len, v_q, v_uom, v_status,
        jsonb_strip_nulls(jsonb_build_object('by', case when v_ai then 'ai' else 'staff' end, 'section', left(e ->> 'section', 60), 'match', x ->> 'status', 'reason', v_reason, 'candidates', x -> 'candidates', 'free', v_free, 'needed', v_pieces, 'finish', left(e ->> 'finish', 60), 'colour', left(e ->> 'colour', 60), 'note', left(e ->> 'note', 300))));
    end loop;
    update public.trade_docs set data = data || jsonb_strip_nulls(jsonb_build_object('language', p ->> 'language', 'intent', p ->> 'intent', 'read_by', case when v_ai then 'ai' else 'staff' end)) where id = d.id returning * into d;
    perform private.trade_alert_clear(c.unit_id, 'enquiry:' || d.id);
    return private.trade_enquiry_evaluate(c, d) || jsonb_build_object('message', n || ' lines read');
  elsif p_command = 'enquiry.back_order' then
    update public.trade_docs set data = data || jsonb_build_object('back_order', true, 'back_order_note', private.trade_txt(p, 'reason', 'Supply plan', 5, 300)) where id = d.id returning * into d; return private.trade_enquiry_evaluate(c, d) || jsonb_build_object('message', 'Back order accepted');
  elsif p_command = 'enquiry.quote' then
    if d.status <> 'ready' then raise exception 'Resolve every line of % first', d.doc_no using errcode = '23514'; end if; if d.customer_id is null then raise exception 'Link the enquiry to a saved customer first' using errcode = '23514'; end if;
    select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('product_id', product_id, 'length_mm', length_mm, 'qty', qty, 'uom', uom, 'note', data ->> 'note')) order by line_no) into v_lines from public.trade_doc_lines where doc_id = d.id;
    x := private.trade_cmd_order(c, 'quote.save', jsonb_strip_nulls(jsonb_build_object('site_id', d.site_id, 'customer_id', d.customer_id, 'enquiry_id', d.id, 'doc_type', coalesce(p ->> 'doc_type', 'proforma'), 'lines', v_lines, 'charges', p -> 'charges', 'valid_days', p -> 'valid_days', 'note', p ->> 'note', 'sop', p -> 'sop', 'entry', d.data ->> 'read_by')));
    update public.trade_docs set status = 'quoted' where id = d.id; return x || jsonb_build_object('enquiry_id', d.id);
  elsif p_command = 'enquiry.close' then
    v_text := case when coalesce((p ->> 'lost')::boolean, false) and d.status = 'quoted' then 'lost' else 'cancelled' end;
    update public.trade_docs set status = v_text, closed_at = clock_timestamp(), data = data || jsonb_strip_nulls(jsonb_build_object('lost_reason', private.trade_txt(p, 'reason', 'Reason', 3, 300), 'lost_to_stockout', (p ->> 'stockout')::boolean)) where id = d.id;
    perform private.trade_alert_clear(c.unit_id, 'enquiry:' || d.id); perform private.trade_alert_clear(c.unit_id, 'clarify:' || d.id); return jsonb_build_object('id', d.id, 'message', d.doc_no || ' closed');
  end if;
  raise exception 'Unknown enquiry command' using errcode = '22023';
end $$;

create function private.trade_cmd_control(c private.trade_ctx, p_command text, p jsonb) returns jsonb language plpgsql security definer set search_path = public, private as $$
declare a public.trade_alerts; r public.trade_sop_rules; q public.trade_alert_rules; v_list jsonb; x jsonb;
begin
  if p_command in ('alert.acknowledge', 'alert.resolve') then
    select * into a from public.trade_alerts where unit_id = c.unit_id and id = private.trade_uid(p, 'id', 'an alert') for update; if not found or (a.site_id is not null and not a.site_id = any(private.trade_sites_visible(c))) then raise exception 'That alert is not available to you' using errcode = '42501'; end if;
    if not c.super and not exists (select 1 from public.trade_staff s where s.unit_id = c.unit_id and s.user_id = c.actor_id and s.is_active and (s.role = any(a.roles) or s.role in ('unit_admin', 'director', 'inventory_manager') or s.role = any((select escalate_roles from public.trade_alert_rules where unit_id = c.unit_id and event_key = a.event_key)::text[]))) then raise exception 'This alert belongs to another role' using errcode = '42501'; end if;
    if a.status = 'resolved' then raise exception 'This alert is already closed' using errcode = '23514'; end if;
    if p_command = 'alert.acknowledge' then update public.trade_alerts set status = 'acknowledged', acknowledged_by = c.actor_id, acknowledged_at = clock_timestamp(), updated_at = clock_timestamp() where id = a.id; update public.notifications set acknowledged_at = clock_timestamp(), acknowledged_by = c.actor_id where entity_reference = 'trade:' || a.id and acknowledged_at is null;
    else update public.trade_alerts set status = 'resolved', resolved_by = c.actor_id, resolved_at = clock_timestamp(), resolution = private.trade_txt(p, 'resolution', 'What was done', 5, 500), evidence_ref = private.trade_txt(p, 'evidence_ref', 'Evidence', 2, 300, false), updated_at = clock_timestamp() where id = a.id; update public.notifications set resolved_at = clock_timestamp(), resolution = left(p ->> 'resolution', 300) where entity_reference = 'trade:' || a.id and resolved_at is null; end if;
    return jsonb_build_object('id', a.id, 'message', case p_command when 'alert.acknowledge' then 'Acknowledged' else 'Closed' end);
  elsif p_command = 'alert.rule' then
    perform private.trade_need(c, '*');
    select array_agg(y) into q.roles from jsonb_array_elements_text(coalesce(p -> 'roles', '[]'::jsonb)) y; if exists (select 1 from unnest(coalesce(q.roles, '{}')) y where cardinality(private.trade_role_caps(y)) = 0) then raise exception 'Choose listed roles' using errcode = '22023'; end if;
    update public.trade_alert_rules set roles = coalesce(q.roles, roles), priority = coalesce(p ->> 'priority', priority), due_hours = case when p ? 'due_hours' then private.trade_num(p, 'due_hours', 'Hours', 1, 2160, false)::integer else due_hours end, enabled = coalesce((p ->> 'enabled')::boolean, enabled), updated_by = c.actor_id, updated_at = clock_timestamp() where unit_id = c.unit_id and event_key = p ->> 'event_key' returning * into q; if q.id is null then raise exception 'Choose an alert' using errcode = '22023'; end if;
    return jsonb_build_object('id', q.id, 'message', q.label || ' updated');
  elsif p_command = 'sop.save' then
    perform private.trade_need(c, '*'); select * into r from public.trade_sop_rules where unit_id = c.unit_id and op_key = p ->> 'op_key' for update; if not found then raise exception 'Choose a procedure' using errcode = '22023'; end if;
    if p ? 'checklist' then v_list := '[]'::jsonb; for x in select value from jsonb_array_elements(p -> 'checklist') loop if x ->> 'k' !~ '^[a-z0-9_]{1,40}$' then raise exception 'Checklist keys use small letters' using errcode = '22023'; end if; v_list := v_list || jsonb_build_object('k', x ->> 'k', 'label', private.trade_txt(x, 'label', 'Checklist item', 3, 200), 'required', coalesce((x ->> 'required')::boolean, true)); end loop; if jsonb_array_length(v_list) = 0 then raise exception 'Keep at least one checklist item' using errcode = '22023'; end if; end if;
    if p ->> 'procedure_id' is not null and not exists (select 1 from public.operating_procedures where company_id = c.company_id and id = (p ->> 'procedure_id')::uuid) then raise exception 'Choose a procedure of this company' using errcode = '42501'; end if;
    update public.trade_sop_rules set checklist = coalesce(v_list, checklist), enforced = coalesce((p ->> 'enforced')::boolean, enforced), procedure_id = case when p ? 'procedure_id' then (nullif(p ->> 'procedure_id', ''))::uuid else procedure_id end, revision = revision + 1, updated_by = c.actor_id, updated_at = clock_timestamp() where id = r.id;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json) values (c.company_id, c.actor_id, 'trade_sop.changed', 'trade_sop_rules', r.id, jsonb_build_object('op', r.op_key, 'reason', private.trade_txt(p, 'reason', 'Reason for the change', 5, 300), 'was_enforced', r.enforced, 'enforced', coalesce((p ->> 'enforced')::boolean, r.enforced)));
    return jsonb_build_object('id', r.id, 'message', r.title || ' updated to revision ' || (r.revision + 1));
  end if;
  raise exception 'Unknown control command' using errcode = '22023';
end $$;

-- ------------------------------------------------------------------ evidence, scheduled counts and stock levels of each site
insert into storage.buckets(id, name, public, file_size_limit, allowed_mime_types) values ('trade-evidence', 'trade-evidence', false, 4194304, array['image/jpeg', 'image/png', 'application/pdf']) on conflict (id) do nothing;
-- Files are written and read only by the server route, after this database has confirmed the person may see the record.
create table public.trade_evidence (
  id uuid primary key default gen_random_uuid(), company_id uuid not null, unit_id uuid not null, doc_id uuid references public.trade_docs(id), lot_id uuid references public.trade_lots(id), caption text check (length(caption) <= 200), storage_path text not null unique, mime_type text not null check (mime_type in ('image/jpeg', 'image/png', 'application/pdf')),
  sha256 text not null check (sha256 ~ '^[a-f0-9]{64}$'), size_bytes integer not null check (size_bytes between 1 and 4194304), added_by uuid not null, added_by_name text not null, added_at timestamptz not null default clock_timestamp(), check (num_nonnulls(doc_id, lot_id) = 1)
);
create index trade_evidence_doc on public.trade_evidence(company_id, doc_id) where doc_id is not null; create index trade_evidence_lot on public.trade_evidence(company_id, lot_id) where lot_id is not null;
create table public.trade_count_plans (
  id uuid primary key default gen_random_uuid(), company_id uuid not null, unit_id uuid not null references public.trade_units(id), site_id uuid not null references public.trade_sites(id), scope text not null check (scope in ('location', 'product', 'random', 'full')), location_id uuid references public.trade_locations(id), product_id uuid references public.trade_products(id),
  sample integer not null default 10 check (sample between 1 and 200), every_days integer not null check (every_days between 1 and 365), next_on date not null, blind boolean not null default true, is_active boolean not null default true, last_error text, created_by uuid not null, created_at timestamptz not null default clock_timestamp(), updated_at timestamptz not null default clock_timestamp(),
  check ((scope = 'location') = (location_id is not null)), check ((scope = 'product') = (product_id is not null))
);
create index trade_count_plans_due on public.trade_count_plans(company_id, unit_id, next_on) where is_active;
create table public.trade_site_levels (
  company_id uuid not null, unit_id uuid not null references public.trade_units(id), site_id uuid not null references public.trade_sites(id), product_id uuid not null references public.trade_products(id), min_qty numeric(14,3) not null check (min_qty > 0), fill_to numeric(14,3) check (fill_to >= min_qty), updated_by uuid not null, updated_at timestamptz not null default clock_timestamp(), primary key (site_id, product_id)
);
create index trade_site_levels_company on public.trade_site_levels(company_id, unit_id);

-- kg for sections, units for accessories, as everywhere else.
create function private.trade_site_free(p_product public.trade_products, p_site uuid) returns numeric language sql stable security definer set search_path = public, private as $$
  select coalesce(sum(private.trade_basis_qty(p_product, l.qty, l.kg) * (l.qty - private.trade_open_reserved(l.id)) / l.qty), 0) from public.trade_lots l where l.product_id = p_product.id and l.site_id = p_site and l.status = 'available' and l.qty > 0 $$;
-- What each site is short of, and the other site that can give it without falling below its own minimum.
create function private.trade_refill(p_unit uuid) returns jsonb language sql stable security definer set search_path = public, private as $$
  select coalesce(jsonb_agg(to_jsonb(z) order by z.site, z.sku), '[]'::jsonb) from (
    select v.product_id, q.sku, q.name, case when q.kind = 'profile' then 'kg' else q.uom end uom, v.site_id, s.name site, v.min_qty, v.fill_to, round(f.free, 1) free, round(greatest(coalesce(v.fill_to, v.min_qty) - f.free, 0), 1) wanted, g.site_id from_site_id, g.name from_site, g.spare
    from public.trade_site_levels v join public.trade_products q on q.id = v.product_id and q.is_active join public.trade_sites s on s.id = v.site_id and s.is_active cross join lateral (select private.trade_site_free(q, v.site_id) free) f
    left join lateral (select o.id site_id, o.name, round(x.free - coalesce(m.min_qty, 0), 1) spare from public.trade_sites o left join public.trade_site_levels m on m.site_id = o.id and m.product_id = q.id cross join lateral (select private.trade_site_free(q, o.id) free) x where o.unit_id = p_unit and o.is_active and o.id <> v.site_id and x.free > coalesce(m.min_qty, 0) order by x.free - coalesce(m.min_qty, 0) desc limit 1) g on true
    where v.unit_id = p_unit and f.free < v.min_qty) z $$;

create function private.trade_cmd_extra(c private.trade_ctx, p_command text, p jsonb) returns jsonb language plpgsql security definer set search_path = public, private as $$
declare s public.trade_sites; d public.trade_docs; l public.trade_lots; k public.trade_count_plans; v_id uuid; v_ref uuid; v_scope text; pr public.trade_products; v_path text;
begin
  if p_command = 'evidence.add' then
    if p ->> 'doc_id' is not null then d := private.trade_doc_row(c, private.trade_uid(p, 'doc_id', 'a document'), array(select distinct t.doc_type from private.trade_transitions() t) || array['credit_note'], false); v_ref := d.id;
    else select * into l from public.trade_lots where unit_id = c.unit_id and id = private.trade_uid(p, 'lot_id', 'a bundle'); if not found or not l.site_id = any(private.trade_sites_visible(c)) then raise exception 'That bundle is not available to you' using errcode = '42501'; end if; v_ref := l.id; end if;
    v_path := private.trade_txt(p, 'storage_path', 'File', 20, 200); if v_path !~ ('^' || c.company_id || '/' || v_ref || '/[0-9a-f-]{36}$') then raise exception 'That file does not belong to this record' using errcode = '42501'; end if;
    insert into public.trade_evidence(company_id, unit_id, doc_id, lot_id, caption, storage_path, mime_type, sha256, size_bytes, added_by, added_by_name) values (c.company_id, c.unit_id, d.id, l.id, private.trade_txt(p, 'caption', 'Caption', 2, 200, false), v_path, p ->> 'mime_type', p ->> 'sha256', private.trade_num(p, 'size_bytes', 'Size', 1, 4194304)::integer, c.actor_id, c.actor_name) returning id into v_id;
    return jsonb_build_object('id', v_id, 'message', 'Evidence saved');
  elsif p_command = 'plan.save' then
    s := private.trade_site_row(c, private.trade_uid(p, 'site_id', 'a site')); perform private.trade_need(c, 'count_approve', s.id); v_scope := private.trade_txt(p, 'scope', 'Scope', 3, 20); if v_scope not in ('location', 'product', 'random', 'full') then raise exception 'Choose what to count' using errcode = '22023'; end if;
    if v_scope = 'location' then v_ref := private.trade_location_ref(c, s.id, p); elsif v_scope = 'product' then v_ref := (private.trade_product_row(c, private.trade_uid(p, 'product_id', 'a product'))).id; end if;
    if private.trade_date(p, 'next_on', 'First count') < private.business_today() then raise exception 'The first count cannot be in the past' using errcode = '22023'; end if;
    insert into public.trade_count_plans(company_id, unit_id, site_id, scope, location_id, product_id, sample, every_days, next_on, blind, created_by) values (c.company_id, c.unit_id, s.id, v_scope, case when v_scope = 'location' then v_ref end, case when v_scope = 'product' then v_ref end, coalesce(private.trade_num(p, 'sample', 'Bundles', 1, 200, false), 10)::integer, private.trade_num(p, 'every_days', 'Days between counts', 1, 365)::integer, private.trade_date(p, 'next_on', 'First count'), coalesce((p ->> 'blind')::boolean, true), c.actor_id) returning id into v_id;
    return jsonb_build_object('id', v_id, 'message', 'Count schedule saved');
  elsif p_command = 'plan.stop' then
    select * into k from public.trade_count_plans where unit_id = c.unit_id and id = private.trade_uid(p, 'id', 'a schedule') and is_active for update; if not found then raise exception 'Choose an active schedule' using errcode = '42501'; end if; perform private.trade_need(c, 'count_approve', k.site_id);
    update public.trade_count_plans set is_active = false, updated_at = clock_timestamp() where id = k.id; return jsonb_build_object('id', k.id, 'message', 'Count schedule stopped');
  elsif p_command = 'level.save' then
    s := private.trade_site_row(c, private.trade_uid(p, 'site_id', 'a site')); perform private.trade_need(c, 'replenish', s.id); pr := private.trade_product_row(c, private.trade_uid(p, 'product_id', 'a product'));
    if private.trade_num(p, 'min_qty', 'Minimum', 0, 100000000, false) > 0 then insert into public.trade_site_levels(company_id, unit_id, site_id, product_id, min_qty, fill_to, updated_by) values (c.company_id, c.unit_id, s.id, pr.id, (p ->> 'min_qty')::numeric, private.trade_num(p, 'fill_to', 'Fill up to', (p ->> 'min_qty')::numeric, 100000000, false), c.actor_id)
      on conflict (site_id, product_id) do update set min_qty = excluded.min_qty, fill_to = excluded.fill_to, updated_by = excluded.updated_by, updated_at = clock_timestamp();
    else delete from public.trade_site_levels where site_id = s.id and product_id = pr.id; end if;
    return jsonb_build_object('id', pr.id, 'message', 'Minimum of ' || pr.sku || ' at ' || s.name || ' saved');
  end if;
  raise exception 'Unknown command' using errcode = '22023';
end $$;

-- ------------------------------------------------------------------ the one write gateway
create function public.trade_command(p_command text, p_payload jsonb default '{}'::jsonb) returns jsonb
language plpgsql security definer set search_path = public, private as $$
declare c private.trade_ctx; p jsonb := coalesce(p_payload, '{}'::jsonb); v_req uuid; v_hash text; v_prev public.trade_requests; v_out jsonb; v_kind text; v_unit uuid;
begin
  if jsonb_typeof(p) <> 'object' or pg_column_size(p) > 2000000 then raise exception 'The request is not readable' using errcode = '22023'; end if;
  if p_command like 'dealer.%' then
    select a.company_id, a.actor_id, a.full_name, a.role, a.role in ('owner', 'admin'), null::uuid, false, a.role in ('owner', 'admin') into c from private.trade_who() a; if not c.hq then raise exception 'Only Omalco''s owner or an admin manages dealers' using errcode = '42501'; end if;
  elsif p_command in ('replenish.supply', 'dispute.acknowledge', 'dispute.respond', 'dispute.commit', 'dispute.comment') then
    -- Omalco staff work on requests of every dealer: the document says which one.
    select unit_id into v_unit from public.trade_docs where id = private.trade_uid(p, 'id', 'a document'); begin c := private.trade_factory_context(v_unit); exception when insufficient_privilege then c := private.trade_context(v_unit); end;
  else c := private.trade_context((p ->> 'unit_id')::uuid); end if;
  if p_command not like 'dealer.%' and not (select is_active from public.trade_units where id = c.unit_id) then raise exception 'This dealer is closed. Reopen it before working in it.' using errcode = '23514'; end if;
  v_req := private.trade_uid(p, 'request_id', 'the request key'); v_hash := md5(p_command || (p - 'request_id')::text);
  perform pg_advisory_xact_lock(hashtextextended('trade_request:' || v_req, 0));
  select * into v_prev from public.trade_requests where company_id = c.company_id and request_id = v_req;
  if found then
    if v_prev.actor_id <> c.actor_id or v_prev.payload_hash <> v_hash then raise exception 'This request was already used for something else. Reload the page.' using errcode = '23505'; end if;
    return v_prev.result || '{"replayed": true}'::jsonb;
  end if;

  -- Procedures whose gate is the command itself.
  v_kind := case p_command when 'receipt.verify' then 'physical_verification' when 'lot.label' then 'qr_generation' when 'lot.move' then 'warehouse_putaway' when 'order.reserve' then 'stock_reservation' when 'po.create' then 'procurement'
    when 'approval.decide' then (select case when kind in ('price', 'discount') then 'pricing_approval' when kind = 'credit' then 'credit_authorization' end from public.trade_approvals where id::text = p ->> 'id' and unit_id = c.unit_id and coalesce((p ->> 'approve')::boolean, false)) end;
  if v_kind is not null then perform private.trade_sop(c, v_kind, null, p); end if;

  v_out := case
    when split_part(p_command, '.', 1) = 'dealer' then private.trade_cmd_dealer(c, p_command, p)
    when split_part(p_command, '.', 1) in ('unit', 'entity', 'settings', 'site', 'staff', 'product', 'location', 'rack') then private.trade_cmd_setup(c, p_command, p)
    when split_part(p_command, '.', 1) = 'receipt' then private.trade_cmd_receipt(c, p_command, p)
    when split_part(p_command, '.', 1) in ('lot', 'cut', 'issue', 'adjust') then private.trade_cmd_lot(c, p_command, p)
    when split_part(p_command, '.', 1) = 'transfer' then private.trade_cmd_transfer(c, p_command, p)
    when split_part(p_command, '.', 1) = 'count' then private.trade_cmd_count(c, p_command, p)
    when split_part(p_command, '.', 1) in ('sale', 'challan') then private.trade_cmd_sale(c, p_command, p)
    when split_part(p_command, '.', 1) in ('quote', 'order', 'reservation') then private.trade_cmd_order(c, p_command, p)
    when split_part(p_command, '.', 1) in ('return', 'sreturn') then private.trade_cmd_return(c, p_command, p)
    when split_part(p_command, '.', 1) in ('customer', 'vendor', 'price', 'payment') then private.trade_cmd_party(c, p_command, p)
    when split_part(p_command, '.', 1) in ('replenish', 'req', 'po', 'supply', 'dispute') then private.trade_cmd_supply(c, p_command, p)
    when split_part(p_command, '.', 1) = 'approval' then private.trade_cmd_approval(c, p_command, p)
    when split_part(p_command, '.', 1) in ('day', 'finance', 'cost') then private.trade_cmd_day(c, p_command, p)
    when split_part(p_command, '.', 1) in ('enquiry', 'ai') then private.trade_cmd_enquiry(c, p_command, p)
    when split_part(p_command, '.', 1) in ('alert', 'sop') then private.trade_cmd_control(c, p_command, p)
    when split_part(p_command, '.', 1) in ('evidence', 'plan', 'level') then private.trade_cmd_extra(c, p_command, p)
    when split_part(p_command, '.', 1) = 'import' then private.trade_cmd_import(c, p_command, p) end;
  if v_out is null then raise exception 'Unknown command' using errcode = '22023'; end if;
  if p_command in ('sale.preview', 'quote.preview') then return v_out; end if;   -- a price check writes nothing
  insert into public.trade_requests(company_id, request_id, actor_id, command, payload_hash, result) values (c.company_id, v_req, c.actor_id, p_command, v_hash, v_out);
  return v_out;
end $$;

-- A refused command rolls back completely, so the refusal is reported separately, by the server action, for the audit trail.
create function public.trade_report_denied(p_command text) returns void language plpgsql security definer set search_path = public, private as $$
declare a record; c private.trade_ctx;
begin
  select * into a from private.trade_who(); if p_command is null or p_command !~ '^[a-z_.]{3,40}$' then return; end if;
  if (select count(*) from public.audit_logs where company_id = a.company_id and actor_id = a.actor_id and action = 'trade_command.refused' and created_at > now() - interval '1 hour') >= 50 then return; end if;
  insert into public.audit_logs(company_id, actor_id, action, entity_type, metadata_json) values (a.company_id, a.actor_id, 'trade_command.refused', 'trade_command', jsonb_build_object('command', p_command, 'role', a.role));
  -- The dealer whose work it was hears about it: the person's own dealer, or the only one they have a role at.
  select a.company_id, a.actor_id, a.full_name, a.role, false, (array_agg(u.id))[1], false, false into c from public.trade_units u where u.company_id = a.company_id and u.is_active and (u.dealer_id = a.dealer_id or (a.dealer_id is null and (exists (select 1 from public.trade_staff s where s.unit_id = u.id and s.user_id = a.actor_id and s.is_active) or not exists (select 1 from public.trade_staff s where s.user_id = a.actor_id and s.is_active)))) having count(*) = 1;
  if c.unit_id is not null then perform private.trade_alert(c, 'unauthorized_attempt', null, null, a.full_name || ' was refused: ' || p_command, 'Check whether the role is right or the attempt needs a question.', 'denied:' || a.actor_id || ':' || p_command || ':' || private.business_today()); end if;
end $$;

-- ------------------------------------------------------------------ scheduled sweep: expiry, reorder, overdue, escalation
create function private.trade_sweep_unit(u public.trade_units) returns jsonb language plpgsql security definer set search_path = public, private as $$
declare c private.trade_ctx; r record; n integer := 0; v_slow integer := (u.settings ->> 'slow_days')::integer; v_dead integer := (u.settings ->> 'dead_days')::integer; v_day date := private.business_today(); v_open jsonb; v_text text;
begin
  c.company_id := u.company_id; c.actor_id := u.created_by; c.actor_name := 'Scheduled check'; c.app_role := 'system'; c.super := true; c.hq := true; c.unit_id := u.id; c.factory := false;
  for r in select x.id, x.lot_id, d.site_id, d.doc_no from public.trade_reservations x join public.trade_doc_lines l on l.id = x.line_id join public.trade_docs d on d.id = l.doc_id where x.unit_id = u.id and x.status = 'active' and x.expires_at <= now()
    and not exists (select 1 from public.trade_day_closes y where y.site_id = d.site_id and y.business_date = v_day and y.status = 'closed') loop perform private.trade_release(c, r.id, 'Reservation expired'); perform private.trade_alert_clear(u.id, 'resv:' || r.id); n := n + 1; end loop;
  for r in select x.id, x.expires_at, d.id doc, d.site_id, d.doc_no, l2.lot_code from public.trade_reservations x join public.trade_doc_lines l on l.id = x.line_id join public.trade_docs d on d.id = l.doc_id join public.trade_lots l2 on l2.id = x.lot_id where x.unit_id = u.id and x.status = 'active' and x.expires_at between now() and now() + interval '24 hours' loop
    perform private.trade_alert(c, 'reservation_expiring', r.site_id, r.doc, r.doc_no || ': ' || r.lot_code || ' is about to be released', 'Confirm the order or extend the reservation.', 'resv:' || r.id); end loop;
  for r in select * from public.trade_docs where unit_id = u.id and doc_type in ('quotation', 'proforma') and status in ('approved', 'sent') loop
    if r.valid_until < v_day then update public.trade_docs set status = 'expired', closed_at = clock_timestamp() where id = r.id; perform private.trade_alert_clear(u.id, 'followup:' || r.id);
    elsif (r.data ->> 'follow_up_on')::date <= v_day then perform private.trade_alert(c, 'quotation_followup', r.site_id, r.id, r.doc_no || ': follow up with ' || r.party_name, null, 'followup:' || r.id); end if; end loop;
  for r in select d.* from public.trade_docs d where d.unit_id = u.id and d.doc_type = 'invoice' and d.status = 'posted' and private.trade_due(d) > 0 and d.due_at < now() loop perform private.trade_alert(c, 'payment_pending', r.site_id, r.id, r.doc_no || ': ' || (r.grand_total - r.paid_total - r.credited_total) || ' overdue from ' || r.party_name, null, 'overdue:' || r.id); end loop;
  for r in select * from public.trade_docs where unit_id = u.id and doc_type = 'order' and status in ('confirmed', 'partly_fulfilled') and due_at < now() loop perform private.trade_alert(c, 'order_overdue', r.site_id, r.id, r.doc_no || ' is past its delivery date', r.party_name, 'order_late:' || r.id); end loop;
  update public.trade_alerts a set status = 'resolved', resolved_at = clock_timestamp(), resolution = 'The order was completed' from public.trade_docs d where a.unit_id = u.id and a.event_key = 'order_overdue' and a.status <> 'resolved' and d.id = a.doc_id and d.status in ('fulfilled', 'cancelled');
  for r in select p.id, p.sku, p.reorder_level, p.min_stock, coalesce(s.free, 0) free, case when p.kind = 'profile' then 'kg' else p.uom end uom from public.trade_products p left join lateral (select sum(case when p.kind = 'profile' then l.kg * (l.qty - private.trade_open_reserved(l.id)) / l.qty else l.qty - private.trade_open_reserved(l.id) end) free from public.trade_lots l where l.product_id = p.id and l.status = 'available' and l.qty > 0) s on true
    where p.unit_id = u.id and p.is_active and coalesce(p.reorder_level, p.min_stock) is not null loop
    if r.free <= 0 then perform private.trade_alert(c, 'stockout', null, null, r.sku || ' is out of stock', 'Reorder level ' || trim_scale(coalesce(r.reorder_level, r.min_stock)) || ' ' || r.uom, 'stockout:' || r.id); else perform private.trade_alert_clear(u.id, 'stockout:' || r.id); end if;
    if r.free <= coalesce(r.reorder_level, r.min_stock) then perform private.trade_alert(c, 'below_reorder', null, null, r.sku || ' is below its reorder level', trim_scale(round(r.free, 1)) || ' ' || r.uom || ' free against ' || trim_scale(coalesce(r.reorder_level, r.min_stock)), 'reorder:' || r.id); else perform private.trade_alert_clear(u.id, 'reorder:' || r.id); end if; end loop;
  if v_dead is not null or v_slow is not null then
    for r in select p.id, p.sku, sum(l.kg) kg, sum(l.qty) qty, max(coalesce(m.last_out, l.received_on)) last_out from public.trade_lots l join public.trade_products p on p.id = l.product_id left join lateral (select max(business_date) last_out from public.trade_movements x where x.product_id = p.id and x.movement_type in ('sales_issue', 'internal_issue')) m on true where l.unit_id = u.id and l.qty > 0 and l.status = 'available' group by p.id, p.sku loop
      if v_dead is not null and v_day - r.last_out >= v_dead then perform private.trade_alert(c, 'dead_stock', null, null, r.sku || ' has not sold for ' || (v_day - r.last_out) || ' days', trim_scale(r.kg) || ' kg on hand', 'dead:' || r.id); perform private.trade_alert_clear(u.id, 'slow:' || r.id);
      elsif v_slow is not null and v_day - r.last_out >= v_slow then perform private.trade_alert(c, 'slow_stock', null, null, r.sku || ' is moving slowly', 'Last sold ' || (v_day - r.last_out) || ' days ago', 'slow:' || r.id);
      else perform private.trade_alert_clear(u.id, 'dead:' || r.id); perform private.trade_alert_clear(u.id, 'slow:' || r.id); end if; end loop; end if;
  if extract(hour from now() at time zone 'Asia/Kolkata') >= 20 then
    for r in select s.* from public.trade_sites s where s.unit_id = u.id and s.is_active and not exists (select 1 from public.trade_day_closes y where y.site_id = s.id and y.business_date = v_day and y.status = 'closed') and (exists (select 1 from public.trade_movements m where m.site_id = s.id and m.business_date = v_day) or exists (select 1 from public.trade_payments q where q.site_id = s.id and q.business_date = v_day)) loop
      perform private.trade_alert(c, 'day_close_pending', r.id, null, r.name || ' is not closed for today', 'Review the day and count the cash.', 'day:' || r.id || ':' || v_day); end loop; end if;
  -- Scheduled counts open by themselves. One that cannot open (no stock, closed site) says why and is tried again the next day.
  for r in select k.* from public.trade_count_plans k where k.unit_id = u.id and k.is_active and k.next_on <= v_day and not exists (select 1 from public.trade_docs d where d.unit_id = u.id and d.doc_type = 'count' and d.data ->> 'plan_id' = k.id::text and d.status in ('counting', 'recount', 'review')) loop
    begin
      v_open := private.trade_cmd_count(c, 'count.open', jsonb_strip_nulls(jsonb_build_object('site_id', r.site_id, 'scope', r.scope, 'location_id', r.location_id, 'product_id', r.product_id, 'sample', r.sample, 'blind', r.blind, 'cycle', 'scheduled', 'note', 'Opened by the count schedule')));
      update public.trade_docs set data = data || jsonb_build_object('plan_id', r.id) where id = (v_open ->> 'id')::uuid; update public.trade_count_plans set next_on = v_day + r.every_days, last_error = null, updated_at = clock_timestamp() where id = r.id;
      perform private.trade_alert(c, 'count_due', r.site_id, (v_open ->> 'id')::uuid, (v_open ->> 'doc_no') || ' is waiting to be counted', 'Opened by the count schedule.', 'countdue:' || (v_open ->> 'id'));
    exception when others then update public.trade_count_plans set next_on = v_day + 1, last_error = left(sqlerrm, 300), updated_at = clock_timestamp() where id = r.id; end; end loop;
  update public.trade_alerts a set status = 'resolved', resolved_at = clock_timestamp(), resolution = 'The count was done' from public.trade_docs d where a.unit_id = u.id and a.event_key = 'count_due' and a.status <> 'resolved' and d.id = a.doc_id and d.status in ('posted', 'cancelled', 'review');
  -- The evening summary for the dealer's administrators, once a day.
  if extract(hour from now() at time zone 'Asia/Kolkata') >= 20 and not exists (select 1 from public.notifications where company_id = u.company_id and condition_key like 'trade_daily:' || u.id || ':' || v_day || ':%') then
    select format('Sales ₹%s in %s bills. Received %s kg, sold %s kg. Waiting: %s approvals, %s receipts, %s bills to hand over. %s open alerts.', to_char(coalesce(sum(d.grand_total), 0), 'FM99,99,99,99,990.00'), count(d.id), (select round(coalesce(sum(kg_delta), 0), 1) from public.trade_movements where unit_id = u.id and business_date = v_day and movement_type in ('purchase_receipt', 'manufacturing_receipt', 'manual_receipt')), (select round(coalesce(-sum(kg_delta), 0), 1) from public.trade_movements where unit_id = u.id and business_date = v_day and movement_type = 'sales_issue'),
      (select count(*) from public.trade_approvals where unit_id = u.id and status = 'pending'), (select count(*) from public.trade_docs where unit_id = u.id and doc_type = 'receipt' and status in ('expected', 'verifying', 'approval')), (select count(*) from public.trade_docs where unit_id = u.id and doc_type = 'invoice' and status = 'posted' and data ->> 'handover' = 'pending'), (select count(*) from public.trade_alerts where unit_id = u.id and status <> 'resolved')) into v_text from public.trade_docs d where d.unit_id = u.id and d.doc_type = 'invoice' and d.status = 'posted' and d.doc_date = v_day;
    insert into public.notifications(company_id, recipient_user_id, notification_type, severity, title, body, action_link, condition_key, entity_reference, created_by) select u.company_id, x.id, 'trade_daily', 'info', u.name || ' today, ' || to_char(v_day, 'DD Mon'), v_text, '/ims?kind=executive', 'trade_daily:' || u.id || ':' || v_day || ':' || x.id, 'trade_daily:' || u.id, u.created_by
      from public.app_users x where x.company_id = u.company_id and x.is_active and ((x.dealer_id = u.dealer_id and x.role = 'dealer_admin') or (x.dealer_id is null and x.role = 'owner' and not exists (select 1 from public.app_users y where y.dealer_id = u.dealer_id and y.role = 'dealer_admin' and y.is_active))); end if;
  for r in select a.*, q.escalate_roles from public.trade_alerts a join public.trade_alert_rules q on q.unit_id = a.unit_id and q.event_key = a.event_key where a.unit_id = u.id and a.status <> 'resolved' and a.due_at < now() and a.escalated_at is null loop
    update public.trade_alerts set escalated_at = clock_timestamp(), priority = case when priority = 'critical' then priority else 'high' end where id = r.id; if cardinality(r.escalate_roles) > 0 then perform private.trade_alert_send(r.id, r.escalate_roles, null, 'Overdue: '); end if; end loop;
  return jsonb_build_object('unit', u.code, 'released', n, 'open_alerts', (select count(*) from public.trade_alerts where unit_id = u.id and status <> 'resolved'));
end $$;

create function private.trade_sweep() returns jsonb language plpgsql security definer set search_path = public, private as $$
declare u public.trade_units; v_out jsonb := '[]'::jsonb;
begin
  for u in select * from public.trade_units where is_active loop
    begin v_out := v_out || private.trade_sweep_unit(u); exception when others then v_out := v_out || jsonb_build_object('unit', u.code, 'error', sqlerrm); end;
  end loop; return v_out;
end $$;
create function public.trade_sweep_run() returns jsonb language plpgsql security definer set search_path = public, private as $$ begin return private.trade_sweep(); end $$;

do $$
declare t text; f record;
begin
  foreach t in array array['trade_sop_checks', 'trade_messages', 'trade_ai_runs', 'trade_evidence'] loop execute format('create trigger a_trade_immutable before update or delete on public.%I for each row execute function private.fs_guard_append_only()', t); end loop;
  foreach t in array array['trade_sop_rules', 'trade_alert_rules', 'trade_alerts', 'trade_count_plans', 'trade_site_levels'] loop execute format('create trigger zz_trade_history after insert or update or delete on public.%I for each row execute function private.audit_row_change(''trade'')', t); end loop;
  foreach t in array array['trade_sop_rules', 'trade_sop_checks', 'trade_alert_rules', 'trade_alerts', 'trade_messages', 'trade_ai_runs', 'trade_evidence', 'trade_count_plans', 'trade_site_levels'] loop execute format('alter table public.%I enable row level security', t); execute format('revoke all on public.%I from public, anon, authenticated, service_role', t); end loop;
  for f in select p.oid::regprocedure sig from pg_proc p where p.pronamespace = 'private'::regnamespace and p.proname like 'trade\_%' loop execute format('revoke all on function %s from public, anon, authenticated, service_role', f.sig); end loop;
  -- The sweep runs in the database where pg_cron exists; elsewhere the authenticated cron route calls trade_sweep_run.
  if to_regprocedure('cron.schedule(text,text,text)') is not null then execute $sql$select cron.schedule('trade-sweep', '20 * * * *', 'select private.trade_sweep()')$sql$; end if;
end $$;
revoke all on function public.trade_command(text, jsonb), public.trade_report_denied(text), public.trade_sweep_run() from public, anon, authenticated, service_role;
grant execute on function public.trade_command(text, jsonb), public.trade_report_denied(text) to authenticated;
grant execute on function public.trade_sweep_run() to service_role;
commit;
