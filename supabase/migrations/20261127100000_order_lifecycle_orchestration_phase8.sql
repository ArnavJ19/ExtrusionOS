-- Order lifecycle orchestration, Phase 8 — full integration audit (directive section 37 exception management,
-- section 41 alert matrix, section 45 acceptance scenarios; strategy phase 8: cross-module validation).
--
--   * Exception register (section 37): the thirty abnormal situations the directive names each have one catalogue
--     entry (owner department, severity, action plan, required approval, due time, escalation rule, how it resolves)
--     and every occurrence becomes one register record with the affected order, job, dispatch, source record and
--     quantities. Records are opened, updated and closed by the engine from the business records only. An occurrence
--     closes when its own resolution is on record (a containment resolved, a breakdown closed, a short closure
--     recorded, a promise kept); it never closes because some other status was advanced. If its source stops showing
--     the condition without a recorded resolution (for example the record left the window or was removed), the
--     occurrence stays open, is flagged and its owner is told; only the factory manager, an admin or the owner can then
--     close it, with a reason. Five occurrences are carried by existing workflow tasks (verification-only completion);
--     their register record follows the task and its escalation. The rest escalate in the register itself: department
--     supervisor when not acknowledged in time, factory manager when overdue, owner after that.
--   * Alert matrix (section 41): the rows no module raised yet — quotation accepted to finance, finance clearance
--     to production planning, billet receipt to the billet team, custom die received to tool room and QA, die trial
--     approved to production planning, packaging completed to dispatch / admin / finance / factory manager, material
--     dispatched to sales / finance / logistics, quotation follow-up overdue to sales and its supervisor; custom die
--     trial failure and final QC failure (now also QA staff and the owner) come from the register. Each alert names its
--     record and resolves itself when the next step is on record.
--   * Closure (section 30, test 50): open register occurrences of an order are closure items (key register:<id>) —
--     blocking, carriable past operational closure with a reason, never past final closure. Occurrences already listed
--     by the closure review (complaints, containments, delivery discrepancies and damaged / refused bundles, payments,
--     short closure, credit holds) are not listed twice.
-- Additive: new tables, functions, triggers and wrappers. olo_run_all, olo_order_core and closure_readiness are wrapped
-- (renamed with a _p7 suffix), not rewritten.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '180s';

-- ---------------------------------------------------------------------------------------------------------------
-- Catalogue: one entry per exception workflow of section 37 (reference data, the same for every company).
-- ---------------------------------------------------------------------------------------------------------------
create table public.olo_exception_types (
  code text primary key check (code ~ '^[a-z_]{3,40}$'),
  seq smallint not null unique check (seq between 1 and 30),
  title text not null check (length(btrim(title)) between 3 and 80),
  family text not null check (family in ('commercial','material','die','production','quality','packaging','dispatch','delivery','finance','order')),
  owner_department text not null check (owner_department = any(private.olo_departments())),
  inform_departments text[] not null default '{}' check (inform_departments <@ private.olo_departments()),
  severity text not null check (severity in ('low','medium','high','critical')),
  action_plan text not null check (length(btrim(action_plan)) between 20 and 600),
  approval text not null check (length(btrim(approval)) between 4 and 300),
  approval_roles text[] not null default '{}' check (approval_roles <@ private.olo_internal_roles()),
  due_hours integer not null check (due_hours between 1 and 720),
  escalation text not null check (length(btrim(escalation)) between 10 and 300),
  resolution text not null check (length(btrim(resolution)) between 10 and 400),
  detection text not null check (length(btrim(detection)) between 10 and 400),
  task_kind text,
  alert_on_open boolean not null
);

insert into public.olo_exception_types(code, seq, title, family, owner_department, inform_departments, severity, action_plan, approval, approval_roles,
  due_hours, escalation, resolution, detection, task_kind, alert_on_open) values
('po_mismatch', 1, 'Customer PO mismatch', 'commercial', 'sales', '{finance}', 'medium',
  'Compare the customer PO with the quotation line by line, resolve each unclear PO line, and either get an amended PO from the customer or confirm the PO quantities as the order basis.',
  'Sales manager confirms the order basis by linking the intake to the order', '{owner,admin,sales_manager}', 24,
  'Sales supervisor when not acknowledged in 4 h; factory manager when overdue; owner after the action time.',
  'Every PO line is resolved and matches the quotation, or the intake is linked to the order (PO quantities accepted), discarded or superseded by an amended PO.',
  'PO intakes under review with unresolved lines, or matched lines whose quantity differs from the quotation by more than 2 % (or that are not on it).', null, true),
('advance_payment_delay', 2, 'Advance payment delay', 'finance', 'finance', '{dispatch,sales}', 'high',
  'Chase the advance or payment due under the agreed terms; record the payment reference and release the dispatch, or record an owner exception.',
  'Accounts confirm the payment reference; an exception needs the owner', '{owner,admin,accounts}', 24,
  'Follows the dispatch clearance task: supervisor, factory manager, owner.',
  'The dispatch clearance task is verified complete (terms met, released or the order moved to credit terms).',
  'A packed dispatch blocked by advance or payment-before-dispatch terms (dispatch clearance task).', 'dispatch_clearance', false),
('credit_hold', 3, 'Customer credit hold', 'finance', 'finance', '{sales,production_planning}', 'high',
  'Review the customer exposure and overdue invoices; collect, or request an approval of the exposure from the authorised approver.',
  'Exposure approval by an authorised approver (credit limit rules)', '{owner,admin}', 24,
  'Finance supervisor when not acknowledged in 4 h; factory manager when overdue; owner after the action time.',
  'The hold is cleared by the credit check or the exposure is approved; withdrawn when the order is cancelled.',
  'Credit holds that are held or rejected.', null, false),
('billet_shortage', 4, 'Billet shortage', 'material', 'procurement', '{foundry,production_planning}', 'high',
  'Cover the shortfall: allocate compatible stock, cast in-house or buy from an approved supplier before the job reaches the press.',
  'None: verified from the billet records', '{}', 24,
  'Follows the billet shortage task: supervisor, factory manager, owner.',
  'The billet shortage task is verified complete (billets allocated or compatible stock covers the requirement).',
  'Open requirements short after higher-priority demand (billet shortage task).', 'billet_shortage', false),
('incorrect_billet_alloy', 5, 'Incorrect billet alloy', 'material', 'billet_inventory', '{quality,production_planning}', 'high',
  'Stop the mismatched billets: release them from the requirement and allocate the specified alloy. If already pressed, QA decides the output before it moves on.',
  'QA decides any output pressed from the wrong alloy', '{owner,quality,factory_manager}', 8,
  'Billet supervisor when not acknowledged in 4 h; factory manager when overdue; owner after the action time.',
  'No billet of a different alloy remains allocated or issued to the requirement or job, and output pressed from one has a QC decision.',
  'Billets allocated, issued or consumed against a requirement or job whose specified alloy differs from the billet alloy.', null, true),
('billet_qa_rejection', 6, 'Billet QA rejection', 'material', 'billet_inventory', '{quality,procurement}', 'high',
  'Quarantine the rejected billets, return them to the supplier (or record a QA concession), and arrange replacement material.',
  'QA records the concession or the return', '{owner,quality,factory_manager}', 48,
  'Billet supervisor when not acknowledged in 4 h; factory manager when overdue; owner after the action time.',
  'The rejected quantity is returned to the supplier, or the out-of-specification certificate is superseded, discarded or answered by a recorded disposition.',
  'Incoming billet receipts with a reject disposition not yet returned; confirmed billet certificates out of specification.', null, true),
('external_billet_supplier_delay', 7, 'External billet supplier delay', 'material', 'procurement', '{production_planning,foundry}', 'high',
  'Chase the supplier, record the revised promise, and re-plan affected jobs or cast in-house where the delay endangers the queue.',
  'None: verified from the receipts', '{}', 24,
  'Procurement supervisor when not acknowledged in 4 h; factory manager when overdue; owner after the action time.',
  'Every billet line of the purchase order is received. A revised promise date does not close it.',
  'Open purchase orders with billet lines not fully received after the supplier''s promised date.', null, true),
('queue_reprioritization', 8, 'Production queue reprioritization', 'production', 'production_planning', '{sales}', 'medium',
  'Assess the impact on the press queue and decide the request with a reason; the press schedule then follows the decision.',
  'Production manager, factory manager or owner — never the requester', '{owner,factory_manager,production_manager}', 24,
  'Follows the priority approval task where one exists; else supervisor, factory manager, owner.',
  'The priority request is approved or rejected with a decision note; withdrawn by the requester.',
  'Pending priority change requests.', null, false),
('die_not_available', 9, 'Die not available', 'die', 'tool_room', '{production_planning}', 'high',
  'Make the die available for the job (return it from service, approve it, or assign an approved die of the profile) or re-plan the job.',
  'None: verified from the readiness gate', '{}', 12,
  'Tool room supervisor when not acknowledged in 4 h; factory manager when overdue; owner after the action time.',
  'The job''s die gate passes, or the job starts with its die; withdrawn when the job is cancelled.',
  'Jobs in the top of a press queue whose die gate fails.', null, true),
('die_maintenance_required', 10, 'Die maintenance required', 'die', 'tool_room', '{production_planning}', 'medium',
  'Carry out the booked service (polish, nitride, correction) and record it done, or return the die to an approved state; re-plan queued jobs meanwhile.',
  'Production manager signs the service off', '{owner,factory_manager,production_manager}', 48,
  'Tool room supervisor when not acknowledged in 4 h; factory manager when overdue; owner after the action time.',
  'The service booking is recorded done (cancelled withdraws it), or the die is back to approved or active.',
  'Booked die services; dies under maintenance or correction while a job waits for them.', null, true),
('custom_die_trial_failure', 11, 'Custom die trial failure', 'die', 'tool_room', '{production,quality}', 'high',
  'Record the defect, correct the die and run a new trial; normal production stays blocked by the die trial gate.',
  'QA approves the corrected trial', '{owner,quality,factory_manager}', 72,
  'Tool room supervisor when not acknowledged in 4 h; factory manager when overdue; owner after the action time.',
  'The latest trial of the die passes (or is conditional with an approver); withdrawn when the die is retired.',
  'Dies whose latest trial failed.', null, true),
('press_breakdown', 12, 'Press breakdown', 'production', 'production', '{production_planning,factory_management}', 'critical',
  'Repair the press line, record root cause and action, and re-plan the jobs scheduled on it; customers of affected promises are told by sales.',
  'Production manager closes the breakdown', '{owner,factory_manager,production_manager}', 8,
  'Production supervisor when not acknowledged in 4 h; factory manager when overdue; owner after the action time.',
  'The breakdown log is resolved (end time or resolution recorded), or the breakdown hold of the job is closed with a note.',
  'Open breakdowns of press-line machines; active job holds for a machine breakdown without an open breakdown log.', null, true),
('production_delay', 13, 'Production delay', 'production', 'production_planning', '{production,sales}', 'medium',
  'Find why the job is late, re-plan it with a realistic slot and tell sales if the promise is at risk.',
  'None: verified from the job and its slot', '{}', 24,
  'Planning supervisor when not acknowledged in 4 h; factory manager when overdue; owner after the action time.',
  'The job completes, or planning reschedules it to a slot in the future; withdrawn when the job is cancelled.',
  'Jobs not completed two hours after the end of their planned slot.', null, true),
('first_qc_failure', 14, 'First-stage QC failure', 'quality', 'quality', '{production}', 'high',
  'Hold the affected output, investigate (100 % inspection or expanded sampling) and release accepted and rejected child lots.',
  'QA resolves the containment; a revoked approval needs the factory manager or owner', '{owner,quality,factory_manager}', 24,
  'Follows the containment task: QA supervisor, factory manager, owner.',
  'The containment is resolved; withdrawn when it is cancelled with a reason.',
  'Open first-stage QC containments.', 'containment', false),
('partial_qc_acceptance', 15, 'Partial QC acceptance', 'quality', 'production_planning', '{quality,sales}', 'medium',
  'Plan reproduction of the rejected balance, or record an approved short closure with the customer''s agreement.',
  'None: verified from supply to the order', '{}', 24,
  'Follows the reproduction task: supervisor, factory manager, owner.',
  'The reproduction task is verified complete (planned output, held material or an approved short closure covers the order).',
  'Orders short of their target after QC rejections (reproduction task).', 'reproduction', false),
('ageing_cycle_deviation', 16, 'Ageing cycle deviation', 'quality', 'quality', '{ageing,factory_management}', 'high',
  'Review the cycle (readings, soak, interruption) and decide each input: accept with an explicit deviation acceptance, reject or retreat.',
  'QA treatment review with deviation acceptance', '{owner,quality,factory_manager}', 24,
  'QA supervisor when not acknowledged in 4 h; factory manager when overdue; owner after the action time.',
  'The treatment batch is reviewed (released, partially released, rejected or sent for retreatment).',
  'Ageing batches with readings outside the recipe range, an overdue soak or an interruption, not yet reviewed.', null, false),
('final_qc_failure', 17, 'Final QC failure', 'quality', 'quality', '{production,factory_management,management}', 'critical',
  'Quarantine the rejected material, record its disposition (remelt approval or rework) and plan reproduction of the balance.',
  'Factory manager or owner approves remelt', '{owner,factory_manager}', 24,
  'QA supervisor when not acknowledged in 4 h; factory manager when overdue; owner after the action time.',
  'Every rejected kilogram of the final QC record has a recorded disposition; a final-stage containment is resolved (cancelled withdraws it).',
  'Final QC records with rejected kilograms; open final-stage containments.', null, true),
('rework_reinspection', 18, 'Rework and reinspection', 'quality', 'quality', '{production}', 'medium',
  'Rework the material and record the reinspection: kilograms approved and rejected.',
  'QA records the reinspection', '{owner,quality}', 48,
  'QA supervisor when not acknowledged in 4 h; factory manager when overdue; owner after the action time.',
  'A rework resolution (reinspection result) is recorded for the QC record.',
  'QC records in rework without a recorded reinspection.', null, true),
('remelt_approval', 19, 'Scrap / remelt approval', 'quality', 'factory_management', '{quality,foundry}', 'high',
  'Decide the remelt proposal; after approval the foundry weighs the scrap in and explains any difference.',
  'Factory manager or owner — never the proposer', '{owner,factory_manager}', 24,
  'Follows the remelt task: supervisor, factory manager, owner.',
  'The foundry has received the approved scrap (with any variance explained), or the proposal is rejected with a reason.',
  'Remelt proposals waiting for a decision or for the foundry receipt.', 'remelt_approval', false),
('packaging_shortage', 20, 'Packaging shortage', 'packaging', 'procurement', '{packaging}', 'medium',
  'Buy or transfer the packaging material needed by scheduled packaging jobs, or substitute an approved material.',
  'None: verified from stock', '{}', 24,
  'Procurement supervisor when not acknowledged in 4 h; factory manager when overdue; owner after the action time.',
  'Stock of the material covers what the scheduled and running packaging jobs need.',
  'Packaging materials whose stock is below what scheduled and running packaging jobs require.', null, true),
('inventory_discrepancy', 21, 'Inventory discrepancy', 'material', 'billet_inventory', '{factory_management}', 'medium',
  'Recount, find the cause and record the adjustment (with approval) or accept the count; trace missing bundles.',
  'Stock adjustments follow the adjustment approval policy', '{owner,admin,inventory_manager,factory_manager}', 48,
  'Stores supervisor when not acknowledged in 4 h; factory manager when overdue; owner after the action time.',
  'The count line is adjusted, accepted or matched; the adjustment request decided; a missing bundle found and sent again.',
  'Cycle-count lines with a difference, an unlisted or moved batch or a recount; stock adjustment requests; bundles missing on a closed-short transfer.', null, true),
('dispatch_documentation_issue', 22, 'Dispatch documentation issue', 'dispatch', 'dispatch', '{finance}', 'high',
  'Record the missing e-way bill number or LR number against the dispatch (with the amendment reason).',
  'Dispatch manager records the documents', '{owner,admin,dispatch_manager}', 12,
  'Dispatch supervisor when not acknowledged in 4 h; factory manager when overdue; owner after the action time.',
  'The e-way bill acknowledged missing at the gate is recorded, and the LR number is recorded for a transporter shipment.',
  'Dispatches that left with the e-way bill acknowledged missing, or by transporter without an LR number for more than 24 hours.', null, true),
('transport_delay', 23, 'Transport delay', 'delivery', 'dispatch', '{sales}', 'medium',
  'Call the transporter or driver, record the revised ETA and tell the customer through sales.',
  'None: verified from the delivery', '{}', 12,
  'Dispatch supervisor when not acknowledged in 4 h; factory manager when overdue; owner after the action time.',
  'The dispatch is delivered or returned. A revised ETA does not close it.',
  'Dispatches past their expected delivery, or reported delayed or with a failed delivery attempt.', null, true),
('transit_damage', 24, 'Transit damage', 'delivery', 'dispatch', '{sales,quality}', 'high',
  'Record each damaged bundle''s disposition and agree the resolution (redelivery, credit claim, return, transporter claim).',
  'Sales manager agrees the claim with the customer', '{owner,sales_manager}', 48,
  'Dispatch supervisor when not acknowledged in 4 h; factory manager when overdue; owner after the action time.',
  'Every damaged bundle has a resolved disposition covering the damage on the delivery receipt.',
  'Damaged-bundle dispositions without a resolution; delivery receipts with damage not yet accounted for; dispatches marked damaged.', null, true),
('partial_customer_delivery', 25, 'Partial customer delivery', 'delivery', 'sales', '{dispatch}', 'high',
  'Account for every short or missing bundle: redeliver, claim credit, verify the shortage or correct the receipt.',
  'None: verified from the bundle dispositions', '{}', 24,
  'Follows the delivery discrepancy task: supervisor, factory manager, owner.',
  'The delivery discrepancy task is verified complete.',
  'Delivery receipts with a shortage or missing bundles (delivery discrepancy task).', 'delivery_discrepancy', false),
('customer_material_rejection', 26, 'Customer material rejection', 'quality', 'quality', '{sales,factory_management}', 'high',
  'Run the complaint workflow: containment decision, root cause, corrective action, agreed resolution, closure by a second person.',
  'Closure by a second person (factory manager, QA, admin or owner)', '{owner,admin,quality,factory_manager}', 72,
  'Complaint tasks escalate; the register escalates the refused bundle: supervisor, factory manager, owner.',
  'The quality complaint is closed (rejected or withdrawn with a reason); a refused bundle has a resolved disposition.',
  'Open quality complaints (quality, dimensional, surface finish, wrong material); bundles refused at delivery without a resolution.', null, false),
('customer_cancellation', 27, 'Customer cancellation', 'order', 'sales', '{production_planning,finance,billet_inventory}', 'high',
  'Stop open production and packaging, release allocated billets, cancel pending dispatches, and settle invoices and advances with the customer.',
  'Sales manager or owner confirms the cancellation terms', '{owner,admin,sales_manager}', 24,
  'Sales supervisor when not acknowledged in 4 h; factory manager when overdue; owner after the action time.',
  'Nothing of the cancelled order remains open: no job, slot, packaging job, allocated billet, pending dispatch or collectible invoice.',
  'Cancelled orders with open jobs, slots, packaging, allocated billets, pending dispatches or collectible invoices.', null, true),
('drawing_quantity_revision', 28, 'Customer drawing or quantity revision', 'order', 'sales', '{production_planning,tool_room}', 'medium',
  'Assess the change, decide it, and apply it; approved changes re-open billet, die and readiness checks as new cycles.',
  'Change decision under the change-control rules', '{owner,admin,sales_manager,factory_manager}', 48,
  'Sales supervisor when not acknowledged in 4 h; factory manager when overdue; owner after the action time.',
  'The change proposal is completed (abandoned withdraws it).',
  'Order change proposals assessed or approved and not yet completed.', null, true),
('overdue_customer_payment', 29, 'Overdue customer payment', 'finance', 'finance', '{sales}', 'medium',
  'Follow up with the customer, record promises and disputes; a write-off needs authority.',
  'Write-offs under the authority matrix, else owner or admin', '{owner,admin}', 24,
  'Follows the payment follow-up task: supervisor, factory manager, owner.',
  'The payment follow-up task is verified complete (paid, credited or written off under authority).',
  'Issued invoices past their due date (payment follow-up task).', 'payment_followup', false),
('order_short_closure', 30, 'Order short-closure', 'order', 'sales', '{finance,factory_management}', 'medium',
  'Decide with the customer: produce and dispatch the balance, or short-close the delivery with a reason.',
  'Short closure by an authorised role (sales manager, factory manager, admin or owner)', '{owner,admin,sales_manager,factory_manager}', 72,
  'Sales supervisor when not acknowledged in 4 h; factory manager when overdue; owner after the action time.',
  'A short closure is recorded with its reason, the balance is dispatched, or production of the balance is planned.',
  'Orders with nothing left in production or waiting to leave, dispatched short of the ordered quantity for more than a day, with no short closure.', null, true);

-- ---------------------------------------------------------------------------------------------------------------
-- Register and its history
-- ---------------------------------------------------------------------------------------------------------------
create table public.olo_exceptions (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  exception_number text not null check (exception_number ~ '^EX-[0-9]{4}-[0-9]{4,}$'),
  code text not null references public.olo_exception_types(code),
  source_type text not null check (source_type ~ '^[a-z_]{3,40}$'),
  source_id uuid not null,
  cycle integer not null check (cycle >= 1),
  status text not null default 'open' check (status in ('open','acknowledged','resolved','withdrawn')),
  severity text not null check (severity in ('low','medium','high','critical')),
  owner_department text not null check (owner_department = any(private.olo_departments())),
  order_id uuid,
  production_job_id uuid,
  dispatch_id uuid,
  task_id uuid,
  title text not null check (length(title) between 3 and 200),
  summary text not null check (length(summary) between 3 and 1000),
  affected_kg numeric(14,3) check (affected_kg is null or affected_kg >= 0),
  affected_count integer check (affected_count is null or affected_count >= 0),
  affected_unit text check (affected_unit is null or length(affected_unit) between 2 and 30),
  affected jsonb not null default '{}'::jsonb,
  action_plan text not null,
  approval text not null,
  approval_status text not null default 'not_required' check (approval_status in ('not_required','pending','approved','rejected')),
  due_at timestamptz not null,
  escalation_level smallint not null default 0 check (escalation_level between 0 and 3),
  escalated_at timestamptz,
  acknowledged_at timestamptz,
  acknowledged_by uuid references public.app_users(id),
  source_missing_at timestamptz,
  opened_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  resolved_at timestamptz,
  resolved_by uuid references public.app_users(id),
  resolution text check (resolution is null or length(resolution) between 3 and 600),
  resolution_evidence jsonb,
  unique (company_id, exception_number),
  unique (company_id, code, source_id, cycle),
  check ((status in ('resolved','withdrawn')) = (resolved_at is not null and resolution is not null)),
  check (status <> 'acknowledged' or acknowledged_at is not null)
);
create unique index olo_exceptions_one_open_idx on public.olo_exceptions(company_id, code, source_id) where status in ('open','acknowledged');
create index olo_exceptions_board_idx on public.olo_exceptions(company_id, status, severity, due_at);
create index olo_exceptions_order_idx on public.olo_exceptions(company_id, order_id) where order_id is not null;
create index olo_exceptions_job_idx on public.olo_exceptions(production_job_id) where production_job_id is not null;
create index olo_exceptions_dispatch_idx on public.olo_exceptions(dispatch_id) where dispatch_id is not null;
create index olo_exceptions_task_idx on public.olo_exceptions(task_id) where task_id is not null;
create index olo_exceptions_ack_idx on public.olo_exceptions(acknowledged_by);
create index olo_exceptions_resolver_idx on public.olo_exceptions(resolved_by);
create index olo_exceptions_code_idx on public.olo_exceptions(code);

create table public.olo_exception_events (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  exception_id uuid not null references public.olo_exceptions(id),
  action text not null check (action in ('opened','updated','acknowledged','note','escalated','source_missing','source_returned','resolved','withdrawn','closed_unverified')),
  note text check (note is null or length(note) <= 1000),
  facts jsonb not null default '{}'::jsonb,
  actor_id uuid references public.app_users(id),
  created_at timestamptz not null default clock_timestamp()
);
create index olo_exception_events_exception_idx on public.olo_exception_events(exception_id, created_at);
create index olo_exception_events_company_idx on public.olo_exception_events(company_id, created_at);
create index olo_exception_events_actor_idx on public.olo_exception_events(actor_id);
create trigger olo_exception_events_append_only before update or delete on public.olo_exception_events for each row execute function private.olo_append_only();

create or replace function private.olo_ex_system(p_on boolean) returns void language sql set search_path = public, private as $$
  select set_config('olo.exceptions', case when p_on then 'on' else '' end, true)
$$;

-- Register records change only inside the engine or the exception command; they are never deleted, and a closed
-- record is never reopened (a new occurrence is a new cycle).
create or replace function private.olo_ex_guard() returns trigger language plpgsql set search_path = public, private as $$
begin
  if tg_op = 'DELETE' then raise exception 'Exception records are kept; they cannot be deleted' using errcode = '42501'; end if;
  if coalesce(current_setting('olo.exceptions', true), '') <> 'on' then
    raise exception 'Exceptions change only through the order lifecycle engine and the exception screens' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' then
    if (new.company_id, new.exception_number, new.code, new.source_type, new.source_id, new.cycle, new.opened_at)
       is distinct from (old.company_id, old.exception_number, old.code, old.source_type, old.source_id, old.cycle, old.opened_at) then
      raise exception 'The identity of an exception cannot be changed' using errcode = '42501';
    end if;
    if old.status in ('resolved','withdrawn') then
      raise exception 'A closed exception is not reopened; a new occurrence opens a new record' using errcode = '23514';
    end if;
    new.updated_at := clock_timestamp();
  end if;
  return new;
end;
$$;
create trigger b_olo_ex_guard before insert or update or delete on public.olo_exceptions for each row execute function private.olo_ex_guard();

-- ---------------------------------------------------------------------------------------------------------------
-- Detection: one classifier per catalogue entry. Every source row in its window that shows the condition, and every
-- source of an occurrence still open, comes back with its state: open, resolved (with the evidence) or withdrawn.
-- ---------------------------------------------------------------------------------------------------------------
create or replace function private.olo_ex_wants(p_codes text[], p_code text) returns boolean language sql immutable set search_path = public, private as $$
  select p_codes is null or p_code = any(p_codes)
$$;
create or replace function private.olo_ex_open_sources(p_company uuid, p_code text) returns uuid[]
language sql stable security definer set search_path = public, private as $$
  select coalesce(array_agg(e.source_id), '{}') from public.olo_exceptions e where e.company_id = p_company and e.code = p_code and e.status in ('open','acknowledged')
$$;
create or replace function private.olo_ex_today() returns date language sql stable set search_path = public, private as $$
  select (now() at time zone 'Asia/Kolkata')::date
$$;

create or replace function private.olo_exception_scan(p_company uuid, p_codes text[] default null)
returns table(r_code text, r_source_type text, r_source_id uuid, r_state text, r_order_id uuid, r_job_id uuid, r_dispatch_id uuid, r_task_id uuid,
  r_severity text, r_affected_kg numeric, r_affected_count integer, r_affected_unit text, r_affected jsonb, r_title text, r_summary text,
  r_approval_status text, r_due_at timestamptz, r_note text, r_evidence jsonb)
language plpgsql security definer set search_path = public, private as $$
#variable_conflict use_column
declare v_open uuid[]; v_today date := private.olo_ex_today(); s public.olo_settings := private.olo_settings_for(p_company);
begin
  -- 1. Customer PO mismatch.
  if private.olo_ex_wants(p_codes, 'po_mismatch') then
    v_open := private.olo_ex_open_sources(p_company, 'po_mismatch');
    return query
    with base as (
      select i.id, i.intake_number, i.customer_po_ref, i.status, i.order_id, i.quote_id, i.close_note,
        (select count(*)::integer from public.po_intake_lines l where l.company_id = i.company_id and l.intake_id = i.id and l.state = 'unresolved') unresolved,
        (select coalesce(jsonb_agg(jsonb_build_object('profile_id', d.profile_id, 'unit', d.unit, 'po_quantity', d.po_qty, 'quote_quantity', d.quote_qty) order by d.profile_id), '[]'::jsonb)
           from (select l.profile_id, l.quantity_unit unit, sum(l.quantity) po_qty,
                   (select sum(case l.quantity_unit when 'kg' then coalesce(qi.total_weight_kg, qi.quantity_kg) when 'piece' then qi.quantity_pieces else qi.total_meters end)
                      from public.quote_items qi where qi.company_id = i.company_id and qi.quote_id = i.quote_id and qi.profile_id = l.profile_id) quote_qty
                 from public.po_intake_lines l where l.company_id = i.company_id and l.intake_id = i.id and l.state in ('matched','resolved') and l.profile_id is not null
                 group by l.profile_id, l.quantity_unit) d
          where i.quote_id is not null and (d.quote_qty is null or abs(d.po_qty - d.quote_qty) > greatest(1, d.quote_qty * 0.02))) differences
      from public.po_intakes i
      where i.company_id = p_company and ((i.status in ('review','ready') and i.created_at > now() - interval '180 days') or i.id = any(v_open))
    )
    select 'po_mismatch', 'po_intake', b.id,
      case when b.status in ('discarded','superseded') then 'withdrawn' when b.status = 'linked' then 'resolved'
        when b.unresolved > 0 or jsonb_array_length(b.differences) > 0 then 'open' else 'resolved' end,
      b.order_id, null::uuid, null::uuid, null::uuid, null::text, null::numeric, b.unresolved + jsonb_array_length(b.differences), 'PO line(s)',
      jsonb_build_object('unresolved_lines', b.unresolved, 'quote_differences', b.differences, 'intake_status', b.status, 'quote_id', b.quote_id),
      format('Customer PO %s does not match', coalesce(b.customer_po_ref, b.intake_number)),
      format('PO intake %s (customer PO %s): %s line(s) unresolved and %s line(s) differing from the quotation in quantity or not on it.',
        b.intake_number, coalesce(b.customer_po_ref, '-'), b.unresolved, jsonb_array_length(b.differences)),
      case when b.status = 'linked' then 'approved' when b.status in ('review','ready') then 'pending' else 'not_required' end, null::timestamptz,
      case when b.status = 'linked' then 'Resolved: the intake was linked to the order by sales, which confirms the PO quantities as the order basis'
        when b.status in ('discarded','superseded') then format('Withdrawn: the intake was %s%s', b.status, coalesce(' — ' || nullif(btrim(b.close_note), ''), ''))
        else 'Resolved: every PO line is resolved and matches the quotation' end,
      jsonb_build_object('intake_status', b.status, 'order_id', b.order_id, 'unresolved_lines', b.unresolved, 'quote_differences', jsonb_array_length(b.differences))
    from base b;
  end if;

  -- 2, 4, 15, 25, 29. Carried by a workflow task: the occurrence follows the task.
  if p_codes is null or p_codes && array['advance_payment_delay','billet_shortage','partial_qc_acceptance','partial_customer_delivery','overdue_customer_payment'] then
    return query
    select m.code, 'task', t.id,
      case when t.status in ('open','in_progress') then 'open' when t.status = 'completed' then 'resolved' else 'withdrawn' end,
      t.workflow_order_id, t.workflow_job_id, case when t.workflow_kind in ('dispatch_clearance','delivery_discrepancy') then t.workflow_source_id end, t.id,
      case when t.priority = 'urgent' and m.code in ('partial_qc_acceptance','overdue_customer_payment') then 'high' end,
      case when t.workflow_kind in ('dispatch_clearance','delivery_discrepancy') then (select d.total_weight_kg from public.dispatches d where d.id = t.workflow_source_id) end,
      case when t.workflow_kind = 'payment_followup' then (select greatest(v_today - iv.due_date, 0) from public.invoices iv where iv.id = t.workflow_source_id) end,
      case when t.workflow_kind = 'payment_followup' then 'day(s) overdue' end,
      jsonb_build_object('task_kind', t.workflow_kind, 'task_cycle', t.workflow_cycle, 'source_id', t.workflow_source_id),
      t.title, coalesce(nullif(btrim(t.description), ''), t.title),
      case when t.workflow_kind = 'dispatch_clearance' then case when t.status in ('open','in_progress') then 'pending' when t.status = 'completed' then 'approved' else 'not_required' end else 'not_required' end,
      t.workflow_due_at,
      coalesce(t.system_resolution, case when t.status = 'completed' then 'Verified complete by the engine' else 'Withdrawn by the engine' end),
      coalesce(t.completion_evidence, '{}'::jsonb) || jsonb_build_object('task_status', t.status, 'resolved_at', t.resolved_by_system_at)
    from public.tasks t
    join (values ('advance_payment_delay','dispatch_clearance'), ('billet_shortage','billet_shortage'), ('partial_qc_acceptance','reproduction'),
                 ('partial_customer_delivery','delivery_discrepancy'), ('overdue_customer_payment','payment_followup')) m(code, kind) on m.kind = t.workflow_kind
    where t.company_id = p_company and private.olo_ex_wants(p_codes, m.code)
      and ((t.status in ('open','in_progress') and (m.code <> 'overdue_customer_payment'
              or exists (select 1 from public.invoices iv where iv.id = t.workflow_source_id and iv.due_date < v_today)))
        or exists (select 1 from public.olo_exceptions e where e.company_id = p_company and e.code = m.code and e.source_id = t.id and e.status in ('open','acknowledged')));
  end if;

  -- 3. Customer credit hold.
  if private.olo_ex_wants(p_codes, 'credit_hold') then
    v_open := private.olo_ex_open_sources(p_company, 'credit_hold');
    return query
    select 'credit_hold', 'credit_hold', h.id,
      case when o.id is null or o.deleted_at is not null or o.current_stage = 'cancelled' then 'withdrawn' when h.status in ('held','rejected') then 'open' else 'resolved' end,
      h.order_id, null::uuid, null::uuid, null::uuid, null::text, null::numeric, null::integer, null::text,
      jsonb_build_object('hold_status', h.status, 'reasons', to_jsonb(h.reasons), 'expires_at', h.expires_at),
      format('Credit hold on order %s', coalesce(o.order_number, '-')),
      format('Order %s of %s is on credit hold (%s). Production release and dispatch wait until the credit check clears it or an authorised approver approves the exposure.',
        coalesce(o.order_number, '-'), coalesce(private.ap3_customer_name(h.customer_id), '-'), coalesce(array_to_string(h.reasons, ', '), 'credit rules')),
      case h.status when 'held' then 'pending' when 'rejected' then 'rejected' when 'approved' then 'approved' else 'not_required' end, null::timestamptz,
      case when o.id is null or o.deleted_at is not null or o.current_stage = 'cancelled' then 'Withdrawn: the order was cancelled'
        when h.status = 'approved' then format('Resolved: exposure approved by %s — %s', coalesce((select u.full_name from public.app_users u where u.id = h.decided_by), 'approver'), coalesce(h.decision_note, ''))
        else format('Resolved: credit hold cleared — %s', coalesce(h.cleared_note, 'condition cleared')) end,
      jsonb_build_object('hold_status', h.status, 'decided_by', h.decided_by, 'decided_at', h.decided_at, 'cleared_at', h.cleared_at)
    from public.order_credit_holds h left join public.orders o on o.id = h.order_id and o.company_id = h.company_id
    where h.company_id = p_company and ((h.status in ('held','rejected') and h.created_at > now() - interval '180 days'
        and coalesce(o.opening_cutover_id::text, '') = '') or h.id = any(v_open));
  end if;

  -- 5. Incorrect billet alloy (grouped per requirement, else per job).
  if private.olo_ex_wants(p_codes, 'incorrect_billet_alloy') then
    v_open := private.olo_ex_open_sources(p_company, 'incorrect_billet_alloy');
    return query
    with mm as (
      select b.id, b.status, upper(btrim(b.alloy)) billet_alloy, upper(btrim(coalesce(r.alloy, pa.alloy))) expected,
        coalesce(b.allocation_requirement_id, b.production_job_id) sid, case when b.allocation_requirement_id is not null then 'billet_requirement' else 'production_job' end st,
        coalesce(r.order_id, pj.order_id) order_id, b.production_job_id job_id, coalesce(b.measured_weight_kg, b.weight_kg, 0) kg
      from public.foundry_billets b
      left join public.order_billet_requirements r on r.id = b.allocation_requirement_id and r.company_id = b.company_id
      left join public.production_jobs pj on pj.id = b.production_job_id and pj.company_id = b.company_id
      left join public.aluminium_profiles pa on pa.id = coalesce(pj.profile_id, r.profile_id) and pa.company_id = b.company_id
      where b.company_id = p_company and b.status in ('allocated','issued','consumed') and coalesce(b.allocation_requirement_id, b.production_job_id) is not null
        and nullif(btrim(coalesce(b.alloy, '')), '') is not null and nullif(btrim(coalesce(r.alloy, pa.alloy, '')), '') is not null
        and upper(btrim(b.alloy)) <> upper(btrim(coalesce(r.alloy, pa.alloy)))
        and (b.updated_at > now() - interval '180 days' or coalesce(b.allocation_requirement_id, b.production_job_id) = any(v_open))
    ), c as (
      select m.sid, min(m.st) st from mm m group by m.sid
      union
      select x, coalesce((select e.source_type from public.olo_exceptions e where e.company_id = p_company and e.code = 'incorrect_billet_alloy' and e.source_id = x
        and e.status in ('open','acknowledged') limit 1), 'production_job') from unnest(v_open) x where not exists (select 1 from mm where mm.sid = x)
    ), g as (
      select c.sid, c.st,
        coalesce((select (array_agg(m.order_id) filter (where m.order_id is not null))[1] from mm m where m.sid = c.sid),
          (select r.order_id from public.order_billet_requirements r where r.id = c.sid), (select pj.order_id from public.production_jobs pj where pj.id = c.sid)) order_id,
        coalesce((select (array_agg(m.job_id) filter (where m.job_id is not null))[1] from mm m where m.sid = c.sid), (select pj.id from public.production_jobs pj where pj.id = c.sid)) job_id,
        (select count(*)::integer from mm m where m.sid = c.sid and m.status in ('allocated','issued')) live,
        (select count(*)::integer from mm m where m.sid = c.sid and m.status = 'consumed') consumed,
        (select coalesce(sum(m.kg), 0) from mm m where m.sid = c.sid) kg,
        (select string_agg(distinct m.billet_alloy, ', ') from mm m where m.sid = c.sid) billet_alloys,
        (select max(m.expected) from mm m where m.sid = c.sid) expected
      from c
    ), q as (
      select g.*, case when g.consumed > 0 and g.job_id is not null then
          coalesce((select pj.actual_quantity_kg from public.production_jobs pj where pj.id = g.job_id), 0) - private.olo_qc_dispositioned_kg(g.job_id) end undecided
      from g
    )
    select 'incorrect_billet_alloy', q.st, q.sid,
      case when q.live > 0 or coalesce(q.undecided, 0) > 0.5 then 'open' else 'resolved' end,
      q.order_id, q.job_id, null::uuid, null::uuid, null::text, q.kg, q.live + q.consumed, 'billet(s)',
      jsonb_build_object('allocated_or_issued', q.live, 'consumed', q.consumed, 'billet_alloys', q.billet_alloys, 'specified_alloy', q.expected, 'output_without_qc_kg', q.undecided),
      format('Billets of alloy %s against a %s specification', coalesce(q.billet_alloys, '-'), coalesce(q.expected, '-')),
      format('%s billet(s) of alloy %s are allocated or issued and %s were pressed against a requirement or job specified as %s.%s',
        q.live, coalesce(q.billet_alloys, '-'), q.consumed, coalesce(q.expected, '-'),
        case when coalesce(q.undecided, 0) > 0.5 then format(' %s of the output has no QC decision yet.', private.olo_fmt_kg(q.undecided)) else '' end),
      case when coalesce(q.undecided, 0) > 0.5 then 'pending' else 'not_required' end, null::timestamptz,
      case when q.consumed > 0 then 'Resolved: no mismatched billet remains allocated or issued, and the output pressed from them has a QC decision'
        else 'Resolved: the mismatched billets were released from the requirement' end,
      jsonb_build_object('allocated_or_issued', q.live, 'consumed', q.consumed)
    from q;
  end if;

  -- 6. Billet QA rejection: rejected incoming billets not yet returned; confirmed certificates out of specification.
  if private.olo_ex_wants(p_codes, 'billet_qa_rejection') then
    v_open := private.olo_ex_open_sources(p_company, 'billet_qa_rejection');
    return query
    with rl as (
      select l.id, l.purchase_order_id, po.po_number, po.vendor_name_snapshot, pol.description, pol.unit,
        coalesce(sum(d.quantity) filter (where d.disposition = 'reject' and d.reversed_at is null), 0) rejected,
        coalesce(sum(d.quantity) filter (where d.disposition = 'returned' and d.reversed_at is null), 0) returned,
        min(d.decided_at) filter (where d.disposition = 'reject' and d.reversed_at is null) rejected_at,
        count(*) filter (where d.disposition = 'reject') any_reject
      from public.purchase_receipt_lines l
      join public.purchase_order_lines pol on pol.id = l.purchase_order_line_id and pol.company_id = l.company_id
      join public.purchase_orders po on po.id = l.purchase_order_id and po.company_id = l.company_id
      join public.incoming_dispositions d on d.receipt_line_id = l.id and d.company_id = l.company_id
      where l.company_id = p_company and (pol.description ilike '%billet%' or coalesce(pol.specification, '') ilike '%billet%'
        or exists (select 1 from public.billet_certificates bc where bc.company_id = l.company_id and bc.receipt_line_id = l.id))
      group by l.id, l.purchase_order_id, po.po_number, po.vendor_name_snapshot, pol.description, pol.unit
    )
    select 'billet_qa_rejection', 'receipt_line', x.id,
      case when x.rejected = 0 then 'withdrawn' when x.rejected - x.returned > 0.0005 then 'open' else 'resolved' end,
      null::uuid, null::uuid, null::uuid, null::uuid, null::text, case when x.unit = 'kg' then greatest(x.rejected - x.returned, 0) end,
      null::integer, null::text, jsonb_build_object('rejected', x.rejected, 'returned', x.returned, 'unit', x.unit, 'purchase_order', x.po_number),
      format('Billets rejected at receipt on PO %s', coalesce(x.po_number, '-')),
      format('%s %s of %s from %s were rejected by QA at receipt; %s %s returned so far. Return them or record a concession.',
        trim_scale(x.rejected), coalesce(x.unit, ''), coalesce(x.description, 'billets'), coalesce(x.vendor_name_snapshot, 'the supplier'), trim_scale(x.returned), coalesce(x.unit, '')),
      case when x.rejected - x.returned > 0.0005 then 'pending' else 'approved' end, null::timestamptz,
      case when x.rejected = 0 then 'Withdrawn: the rejection was reversed by QA' else 'Resolved: the rejected quantity was returned to the supplier' end,
      jsonb_build_object('rejected', x.rejected, 'returned', x.returned)
    from rl x where (x.rejected > 0 and x.rejected_at > now() - interval '180 days') or x.id = any(v_open);

    return query
    select 'billet_qa_rejection', 'billet_certificate', bc.id,
      case when bc.status in ('superseded','discarded') or bc.spec_result = 'in_spec' then 'resolved'
        when exists (select 1 from public.incoming_dispositions d where d.company_id = bc.company_id and d.receipt_line_id = bc.receipt_line_id and d.reversed_at is null
          and d.disposition in ('reject','returned','concession')) then 'resolved'
        else 'open' end,
      null::uuid, null::uuid, null::uuid, null::uuid, null::text, null::numeric, null::integer, null::text,
      jsonb_build_object('spec_result', bc.spec_result, 'heat_number', bc.heat_number, 'alloy', bc.alloy, 'spec_check', bc.spec_check),
      format('Billet certificate out of specification (heat %s)', coalesce(bc.heat_number, '-')),
      format('The confirmed mill certificate for heat %s (alloy %s) is %s. Reject or return the billets, or record a QA concession.',
        coalesce(bc.heat_number, '-'), coalesce(bc.alloy, '-'), replace(bc.spec_result, '_', ' ')),
      'pending', null::timestamptz,
      case when bc.status in ('superseded','discarded') then format('Resolved: the certificate was %s', bc.status)
        else 'Resolved: QA recorded the disposition of the receipt (reject, return or concession)' end,
      jsonb_build_object('certificate_status', bc.status)
    from public.billet_certificates bc
    where bc.company_id = p_company and ((bc.status = 'confirmed' and bc.spec_result in ('out_of_spec','unknown_alloy') and bc.confirmed_at > now() - interval '180 days') or bc.id = any(v_open));
  end if;

  -- 7. External billet supplier delay.
  if private.olo_ex_wants(p_codes, 'external_billet_supplier_delay') then
    v_open := private.olo_ex_open_sources(p_company, 'external_billet_supplier_delay');
    return query
    with po as (
      select p.id, p.po_number, p.vendor_name_snapshot, sc.current_date_promised promised, sc.original_date, sc.revision_count,
        sum(pol.ordered_quantity) ordered,
        sum(coalesce((select sum(rl.received_quantity) from public.purchase_receipt_lines rl where rl.company_id = pol.company_id and rl.purchase_order_line_id = pol.id), 0)) received,
        min(pol.unit) unit
      from public.purchase_orders p
      join public.supplier_commitments sc on sc.purchase_order_id = p.id and sc.company_id = p.company_id
      join public.purchase_order_lines pol on pol.purchase_order_id = p.id and pol.company_id = p.company_id
        and (pol.description ilike '%billet%' or coalesce(pol.specification, '') ilike '%billet%')
      where p.company_id = p_company and (p.status = 'open' or p.id = any(v_open))
      group by p.id, p.po_number, p.vendor_name_snapshot, sc.current_date_promised, sc.original_date, sc.revision_count
    )
    select 'external_billet_supplier_delay', 'purchase_order', x.id,
      case when x.received >= x.ordered - 0.0005 then 'resolved' else 'open' end,
      null::uuid, null::uuid, null::uuid, null::uuid, null::text, case when x.unit = 'kg' then greatest(x.ordered - x.received, 0) end,
      greatest(v_today - x.promised, 0), 'day(s) late',
      jsonb_build_object('ordered', x.ordered, 'received', x.received, 'unit', x.unit, 'promised', x.promised, 'original_date', x.original_date, 'revisions', x.revision_count),
      format('Billet supplier late on PO %s', x.po_number),
      format('%s promised billets on PO %s by %s (originally %s, %s revision(s)); %s of %s %s received.', coalesce(x.vendor_name_snapshot, 'The supplier'), x.po_number,
        to_char(x.promised, 'DD Mon YYYY'), to_char(x.original_date, 'DD Mon YYYY'), x.revision_count, trim_scale(x.received), trim_scale(x.ordered), coalesce(x.unit, '')),
      'not_required', null::timestamptz, 'Resolved: every billet line of the purchase order is received',
      jsonb_build_object('ordered', x.ordered, 'received', x.received)
    from po x where (x.promised < v_today and x.received < x.ordered - 0.0005) or x.id = any(v_open);
  end if;

  -- 8. Production queue reprioritization.
  if private.olo_ex_wants(p_codes, 'queue_reprioritization') then
    v_open := private.olo_ex_open_sources(p_company, 'queue_reprioritization');
    return query
    select 'queue_reprioritization', 'priority_request', pr.id,
      case pr.status when 'pending' then 'open' when 'withdrawn' then 'withdrawn' else 'resolved' end,
      pr.order_id, null::uuid, null::uuid,
      (select t.id from public.tasks t where t.company_id = p_company and t.workflow_kind = 'priority_approval' and t.workflow_source_id = pr.id order by t.workflow_cycle desc limit 1),
      null::text, null::numeric, null::integer, null::text, jsonb_build_object('from', pr.from_priority, 'to', pr.to_priority),
      format('Priority change requested for order %s', coalesce(o.order_number, '-')),
      format('Order %s: %s → %s requested by %s — %s', coalesce(o.order_number, '-'), pr.from_priority, pr.to_priority,
        coalesce((select u.full_name from public.app_users u where u.id = pr.requested_by), 'staff'), left(pr.reason, 300)),
      case pr.status when 'pending' then 'pending' when 'approved' then 'approved' when 'rejected' then 'rejected' else 'not_required' end, null::timestamptz,
      case pr.status when 'withdrawn' then 'Withdrawn by the requester' else format('Resolved: %s by %s — %s', pr.status, coalesce(pr.decided_by_role, 'planning'), coalesce(pr.decision_note, '')) end,
      jsonb_build_object('status', pr.status, 'decided_by', pr.decided_by, 'decided_at', pr.decided_at)
    from public.priority_change_requests pr left join public.orders o on o.id = pr.order_id and o.company_id = pr.company_id
    where pr.company_id = p_company and ((pr.status = 'pending' and pr.requested_at > now() - interval '180 days') or pr.id = any(v_open));
  end if;

  -- 9. Die not available for a job in the top of its press queue.
  if private.olo_ex_wants(p_codes, 'die_not_available') then
    v_open := private.olo_ex_open_sources(p_company, 'die_not_available');
    return query
    with c as (
      select qr.production_job_id job_id, qr.queue_rank, qr.planned_start_at from private.olo_queue_ranks(p_company) qr where qr.queue_rank <= s.billet_rank_threshold
      union
      select x, null::integer, null::timestamptz from unnest(v_open) x
    ), j as (
      select pj.id, pj.job_number, pj.order_id, pj.status, pj.die_id, min(c.queue_rank) queue_rank, min(c.planned_start_at) planned_start_at
      from c join public.production_jobs pj on pj.id = c.job_id and pj.company_id = p_company
      group by pj.id, pj.job_number, pj.order_id, pj.status, pj.die_id
    ), g as (
      select j.*, case when j.status not in ('in_progress','completed','cancelled') then (select e from jsonb_array_elements(private.olo_job_gates(p_company, j.id) -> 'gates') e where e ->> 'code' = 'die' limit 1) end gate
      from j
    )
    select 'die_not_available', 'production_job', g.id,
      case when g.status = 'cancelled' then 'withdrawn' when g.status in ('in_progress','completed') then 'resolved'
        when coalesce(g.gate ->> 'state', 'passed') in ('passed','not_applicable') then 'resolved' else 'open' end,
      g.order_id, g.id, null::uuid, null::uuid, null::text,
      (select pj.planned_quantity_kg from public.production_jobs pj where pj.id = g.id), null::integer, null::text,
      jsonb_build_object('queue_rank', g.queue_rank, 'gate', g.gate, 'die_id', g.die_id),
      format('No usable die for job %s', coalesce(g.job_number, '-')),
      format('Job %s (queue rank %s) cannot run: %s', coalesce(g.job_number, '-'), coalesce(g.queue_rank::text, '-'), coalesce(g.gate ->> 'message', 'the die gate fails')),
      'not_required', g.planned_start_at,
      case when g.status = 'cancelled' then 'Withdrawn: the job was cancelled' when g.status in ('in_progress','completed') then 'Resolved: the job started with its die'
        else 'Resolved: the die gate passes' end,
      jsonb_build_object('job_status', g.status, 'die_id', g.die_id, 'gate', g.gate)
    from g where (g.status in ('planned','ready') and coalesce(g.gate ->> 'state', 'passed') not in ('passed','not_applicable')) or g.id = any(v_open);
  end if;

  -- 10. Die maintenance required: booked services, and dies under maintenance while a job waits for them.
  if private.olo_ex_wants(p_codes, 'die_maintenance_required') then
    v_open := private.olo_ex_open_sources(p_company, 'die_maintenance_required');
    return query
    select 'die_maintenance_required', 'die_service_booking', sb.id,
      case sb.status when 'booked' then 'open' when 'done' then 'resolved' else 'withdrawn' end,
      null::uuid, null::uuid, null::uuid, null::uuid, null::text, null::numeric,
      (select count(*)::integer from public.production_jobs pj where pj.company_id = p_company and pj.die_id = sb.die_id and pj.status in ('planned','ready')), 'job(s) waiting',
      jsonb_build_object('die_id', sb.die_id, 'service', sb.service_event, 'scheduled_for', sb.scheduled_for),
      format('Die %s: %s due', coalesce(d.die_number, '-'), replace(coalesce(sb.service_event, 'service'), '_', ' ')),
      format('Die %s is booked for %s on %s.', coalesce(d.die_number, '-'), replace(coalesce(sb.service_event, 'service'), '_', ' '),
        coalesce(to_char(sb.scheduled_for, 'DD Mon YYYY'), 'an open date')),
      case when sb.status = 'booked' then 'pending' else 'approved' end, (sb.scheduled_for + time '18:00') at time zone 'Asia/Kolkata',
      case sb.status when 'done' then format('Resolved: service recorded done — %s', coalesce(sb.close_note, '')) else format('Withdrawn: booking cancelled — %s', coalesce(sb.close_note, '')) end,
      jsonb_build_object('booking_status', sb.status, 'closed_by', sb.closed_by, 'closed_at', sb.closed_at)
    from public.die_service_bookings sb left join public.dies d on d.id = sb.die_id and d.company_id = sb.company_id
    where sb.company_id = p_company and ((sb.status = 'booked' and sb.booked_at > now() - interval '180 days') or sb.id = any(v_open));

    return query
    select 'die_maintenance_required', 'die', d.id,
      case when d.die_status in ('retired','scrapped','dead','inactive') then 'withdrawn' when d.die_status in ('under_maintenance','under_correction','nitriding') then 'open' else 'resolved' end,
      null::uuid, null::uuid, null::uuid, null::uuid, null::text, null::numeric,
      (select count(*)::integer from public.production_jobs pj where pj.company_id = p_company and pj.die_id = d.id and pj.status in ('planned','ready')), 'job(s) waiting',
      jsonb_build_object('die_status', d.die_status, 'blocked_reason', d.die_blocked_reason),
      format('Die %s is %s while jobs wait for it', d.die_number, replace(d.die_status, '_', ' ')),
      format('Die %s is %s and %s planned job(s) need it.', d.die_number, replace(d.die_status, '_', ' '),
        (select count(*) from public.production_jobs pj where pj.company_id = p_company and pj.die_id = d.id and pj.status in ('planned','ready'))),
      case when d.die_status in ('under_maintenance','under_correction','nitriding') then 'pending' else 'approved' end, null::timestamptz,
      case when d.die_status in ('retired','scrapped','dead','inactive') then format('Withdrawn: the die is %s', d.die_status) else format('Resolved: the die is %s again', d.die_status) end,
      jsonb_build_object('die_status', d.die_status)
    from public.dies d
    where d.company_id = p_company and d.deleted_at is null and ((d.die_status in ('under_maintenance','under_correction','nitriding')
        and exists (select 1 from public.production_jobs pj where pj.company_id = p_company and pj.die_id = d.id and pj.status in ('planned','ready'))) or d.id = any(v_open));
  end if;

  -- 11. Custom die trial failure: one occurrence per die while its latest trial is a failure.
  if private.olo_ex_wants(p_codes, 'custom_die_trial_failure') then
    v_open := private.olo_ex_open_sources(p_company, 'custom_die_trial_failure');
    return query
    with lt as (
      select d.id, d.die_number, d.die_status, t.id trial_id, t.trial_result, t.trial_date, t.remarks, t.approved_by, t.created_at, t.dimensional_status, t.surface_status
      from public.dies d
      cross join lateral (select x.* from public.die_trials x where x.company_id = d.company_id and x.die_id = d.id order by x.trial_date desc nulls last, x.created_at desc limit 1) t
      where d.company_id = p_company and d.deleted_at is null
    )
    select 'custom_die_trial_failure', 'die', lt.id,
      case when lt.die_status in ('retired','scrapped','dead') then 'withdrawn' when lt.trial_result = 'pass' or (lt.trial_result = 'conditional' and lt.approved_by is not null) then 'resolved'
        else 'open' end,
      null::uuid, null::uuid, null::uuid, null::uuid, null::text, null::numeric,
      (select count(*)::integer from public.production_jobs pj where pj.company_id = p_company and pj.die_id = lt.id and pj.status in ('planned','ready')), 'job(s) waiting',
      jsonb_build_object('trial_id', lt.trial_id, 'trial_result', lt.trial_result, 'dimensional', lt.dimensional_status, 'surface', lt.surface_status),
      format('Die %s failed its trial', lt.die_number),
      format('The latest trial of die %s (%s) is %s%s. Correct the die and run a new trial; normal production stays blocked.', lt.die_number,
        coalesce(to_char(lt.trial_date, 'DD Mon YYYY'), '-'), lt.trial_result, coalesce(': ' || nullif(btrim(lt.remarks), ''), '')),
      case when lt.trial_result = 'pass' or lt.approved_by is not null then 'approved' else 'pending' end, null::timestamptz,
      case when lt.die_status in ('retired','scrapped','dead') then format('Withdrawn: the die is %s', lt.die_status)
        else format('Resolved: trial of %s is %s', coalesce(to_char(lt.trial_date, 'DD Mon YYYY'), '-'), lt.trial_result) end,
      jsonb_build_object('trial_id', lt.trial_id, 'trial_result', lt.trial_result, 'approved_by', lt.approved_by)
    from lt where (lt.trial_result = 'fail' and lt.created_at > now() - interval '180 days' and lt.die_status not in ('retired','scrapped','dead')) or lt.id = any(v_open);
  end if;

  -- 12. Press breakdown.
  if private.olo_ex_wants(p_codes, 'press_breakdown') then
    v_open := private.olo_ex_open_sources(p_company, 'press_breakdown');
    return query
    select 'press_breakdown', 'breakdown_log', b.id,
      case when b.resolved_at is not null or b.end_time is not null or b.status = 'resolved' then 'resolved' else 'open' end,
      null::uuid, null::uuid, null::uuid, null::uuid, null::text,
      (select sum(pj.planned_quantity_kg) from public.production_jobs pj where pj.company_id = p_company and pj.machine_id = b.machine_ref_id and pj.status in ('planned','ready','in_progress')),
      (select count(*)::integer from public.production_jobs pj where pj.company_id = p_company and pj.machine_id = b.machine_ref_id and pj.status in ('planned','ready','in_progress')), 'job(s) on the machine',
      jsonb_build_object('machine_id', b.machine_ref_id, 'machine_type', b.machine_type, 'started', coalesce(b.start_time, b.breakdown_date::timestamp at time zone 'Asia/Kolkata')),
      format('Breakdown: %s', coalesce((select m.machine_name from public.machines m where m.id = b.machine_ref_id), replace(b.machine_type, '_', ' '))),
      format('%s broke down %s: %s', coalesce((select m.machine_name from public.machines m where m.id = b.machine_ref_id), replace(b.machine_type, '_', ' ')),
        to_char(coalesce(b.start_time, b.breakdown_date::timestamp at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata', 'DD Mon HH24:MI'), left(coalesce(b.issue_description, 'no description'), 300)),
      case when b.resolved_at is not null or b.end_time is not null or b.status = 'resolved' then 'approved' else 'pending' end, null::timestamptz,
      format('Resolved: %s%s', coalesce('cause ' || nullif(btrim(b.root_cause), ''), 'breakdown closed'), coalesce('; action ' || nullif(btrim(b.action_taken), ''), '')),
      jsonb_build_object('status', b.status, 'resolved_at', b.resolved_at, 'end_time', b.end_time, 'downtime_minutes', b.downtime_minutes)
    from public.breakdown_logs b
    where b.company_id = p_company and ((b.status in ('open','in_progress','recurring') and b.resolved_at is null and b.end_time is null
        and b.machine_type in ('extrusion_press','billet_heater','puller','stretcher') and coalesce(b.start_time, b.breakdown_date::timestamp at time zone 'Asia/Kolkata') > now() - interval '180 days')
      or b.id = any(v_open));

    return query
    select 'press_breakdown', 'production_hold', h.id,
      case when h.status = 'active' then 'open' else 'resolved' end,
      pj.order_id, pj.id, null::uuid, null::uuid, null::text, h.recorded_output_kg, null::integer, null::text,
      jsonb_build_object('machine_id', pj.machine_id, 'material_condition', h.material_condition, 'resume_condition', h.resume_condition),
      format('Job %s held for a machine breakdown', coalesce(pj.job_number, '-')),
      format('Job %s is held: machine breakdown%s. Resume condition: %s', coalesce(pj.job_number, '-'), coalesce(' — ' || nullif(btrim(h.note), ''), ''), coalesce(h.resume_condition, '-')),
      case when h.status = 'active' then 'pending' else 'approved' end, null::timestamptz,
      format('Resolved: hold %s — %s', h.status, coalesce(h.close_note, '')), jsonb_build_object('hold_status', h.status, 'closed_by', h.closed_by, 'closed_at', h.closed_at)
    from public.production_job_holds h join public.production_jobs pj on pj.id = h.production_job_id and pj.company_id = h.company_id
    where h.company_id = p_company and ((h.status = 'active' and h.reason = 'machine_breakdown' and h.held_at > now() - interval '180 days'
        and not exists (select 1 from public.breakdown_logs b where b.company_id = p_company and b.machine_ref_id = pj.machine_id and b.resolved_at is null and b.end_time is null
          and b.status in ('open','in_progress','recurring'))) or h.id = any(v_open));
  end if;

  -- 13. Production delay: a job still not completed two hours after its planned slot ended.
  if private.olo_ex_wants(p_codes, 'production_delay') then
    v_open := private.olo_ex_open_sources(p_company, 'production_delay');
    return query
    with j as (
      select pj.id, pj.job_number, pj.order_id, pj.status, pj.planned_quantity_kg, pj.completed_at,
        (select max(sl.planned_end_at) from public.production_plan_slots sl where sl.company_id = p_company and sl.production_job_id = pj.id and sl.status in ('scheduled','released')) slot_end,
        (select m.machine_name from public.machines m where m.id = pj.machine_id) machine_name
      from public.production_jobs pj
      where pj.company_id = p_company and (pj.status in ('planned','ready','in_progress') or pj.id = any(v_open))
    )
    select 'production_delay', 'production_job', j.id,
      case when j.status = 'cancelled' then 'withdrawn' when j.status = 'completed' then 'resolved'
        when j.slot_end is not null and j.slot_end > now() then 'resolved' else 'open' end,
      j.order_id, j.id, null::uuid, null::uuid, case when j.slot_end < now() - interval '24 hours' then 'high' end, j.planned_quantity_kg,
      greatest(floor(extract(epoch from (now() - j.slot_end)) / 3600), 0)::integer, 'hour(s) late',
      jsonb_build_object('slot_end', j.slot_end, 'job_status', j.status, 'machine', j.machine_name),
      format('Job %s is late', coalesce(j.job_number, '-')),
      case when j.slot_end is null then format('Job %s is %s and no longer has a planned slot. Plan it again.', coalesce(j.job_number, '-'), j.status)
        else format('Job %s on %s was planned to finish by %s and is still %s.', coalesce(j.job_number, '-'), coalesce(j.machine_name, 'its press'),
          to_char(j.slot_end at time zone 'Asia/Kolkata', 'DD Mon HH24:MI'), replace(j.status, '_', ' ')) end,
      'not_required', null::timestamptz,
      case when j.status = 'cancelled' then 'Withdrawn: the job was cancelled' when j.status = 'completed' then format('Resolved: the job completed%s', coalesce(' at ' || to_char(j.completed_at at time zone 'Asia/Kolkata', 'DD Mon HH24:MI'), ''))
        else format('Resolved: planning rescheduled the job to finish by %s', to_char(j.slot_end at time zone 'Asia/Kolkata', 'DD Mon HH24:MI')) end,
      jsonb_build_object('job_status', j.status, 'slot_end', j.slot_end, 'completed_at', j.completed_at)
    from j where (j.status in ('planned','ready','in_progress') and j.slot_end < now() - interval '2 hours' and j.slot_end > now() - interval '30 days') or j.id = any(v_open);
  end if;

  -- 14 and 17. QC containments (first stage and final stage).
  if p_codes is null or p_codes && array['first_qc_failure','final_qc_failure'] then
    return query
    select case q.stage when 'final' then 'final_qc_failure' else 'first_qc_failure' end, 'quality_containment', q.id,
      case q.status when 'cancelled' then 'withdrawn' when 'resolved' then 'resolved' else 'open' end,
      q.order_id, q.production_job_id, null::uuid,
      (select t.id from public.tasks t where t.company_id = p_company and t.workflow_kind = 'containment' and t.workflow_source_id = q.id order by t.workflow_cycle desc limit 1),
      null::text, q.scope_kg, null::integer, null::text,
      jsonb_build_object('stage', q.stage, 'mode', q.inspection_mode, 'released_accepted_kg', q.released_accepted_kg, 'released_rejected_kg', q.released_rejected_kg),
      format('QC containment %s: %s', q.containment_number, left(q.defect, 120)),
      format('%s of job %s is held after a failed %s inspection (%s). %s accepted and %s rejected so far.', private.olo_fmt_kg(q.scope_kg),
        coalesce((select pj.job_number from public.production_jobs pj where pj.id = q.production_job_id), '-'), case q.stage when 'final' then 'final' else 'first-stage' end,
        replace(q.inspection_mode, '_', ' '), private.olo_fmt_kg(q.released_accepted_kg), private.olo_fmt_kg(q.released_rejected_kg)),
      case when q.status in ('open','partially_resolved') then 'pending' else 'approved' end, null::timestamptz,
      case q.status when 'cancelled' then format('Withdrawn: containment cancelled — %s', coalesce(q.cancel_reason, '')) else format('Resolved: %s accepted and %s rejected',
        private.olo_fmt_kg(q.released_accepted_kg), private.olo_fmt_kg(q.released_rejected_kg)) end,
      jsonb_build_object('containment_status', q.status, 'resolved_at', q.resolved_at)
    from public.quality_containments q
    where q.company_id = p_company and private.olo_ex_wants(p_codes, case q.stage when 'final' then 'final_qc_failure' else 'first_qc_failure' end)
      and ((q.status in ('open','partially_resolved') and q.opened_at > now() - interval '180 days')
        or exists (select 1 from public.olo_exceptions e where e.company_id = p_company and e.source_id = q.id and e.code in ('first_qc_failure','final_qc_failure') and e.status in ('open','acknowledged')));
  end if;

  -- 16. Ageing cycle deviation.
  if private.olo_ex_wants(p_codes, 'ageing_cycle_deviation') then
    v_open := private.olo_ex_open_sources(p_company, 'ageing_cycle_deviation');
    return query
    with b as (
      select tb.id, tb.batch_number, tb.status, tb.reviewed_at, tb.started_at,
        case when tb.status in ('running','ended','interrupted') then private.treatment_assess(p_company, tb.id) end ax,
        exists (select 1 from public.tasks t where t.company_id = p_company and t.workflow_kind = 'ageing_cycle' and t.workflow_source_id = tb.id) overdue,
        (select (array_agg(pj.order_id) filter (where pj.order_id is not null))[1] from public.treatment_inputs ti join public.production_jobs pj on pj.id = ti.production_job_id
          where ti.company_id = p_company and ti.batch_id = tb.id) order_id,
        (select coalesce(sum(ti.quantity_kg), 0) from public.treatment_inputs ti where ti.company_id = p_company and ti.batch_id = tb.id) kg
      from public.treatment_batches tb
      where tb.company_id = p_company and ((tb.status in ('running','ended','interrupted') and tb.created_at > now() - interval '60 days') or tb.id = any(v_open))
    ), c as (
      select b.*, (coalesce((b.ax ->> 'out_of_range')::integer, 0) > 0 or b.status = 'interrupted' or b.overdue) as deviation from b
    )
    select 'ageing_cycle_deviation', 'treatment_batch', c.id,
      case when c.status in ('released','partially_released','rejected','retreatment') and c.reviewed_at is not null then 'resolved' else 'open' end,
      c.order_id, null::uuid, null::uuid, null::uuid, null::text, c.kg, coalesce((c.ax ->> 'out_of_range')::integer, 0), 'reading(s) out of range',
      jsonb_build_object('batch_status', c.status, 'assessment', c.ax, 'overdue', c.overdue),
      format('Ageing deviation: batch %s', c.batch_number),
      format('Batch %s (%s, %s): %s reading(s) outside the recipe range%s%s. The treatment review decides the material.', c.batch_number, replace(c.status, '_', ' '),
        private.olo_fmt_kg(c.kg), coalesce(c.ax ->> 'out_of_range', '0'), case when c.overdue then '; soak past its maximum' else '' end,
        case when c.status = 'interrupted' then '; cycle interrupted' else '' end),
      case when c.reviewed_at is not null then 'approved' else 'pending' end, null::timestamptz,
      format('Resolved: treatment review recorded (%s)', replace(c.status, '_', ' ')), jsonb_build_object('batch_status', c.status, 'reviewed_at', c.reviewed_at)
    from c where (c.deviation and c.reviewed_at is null) or c.id = any(v_open);
  end if;

  -- 17. Final QC failure: rejected kilograms of a final QC record until each has a disposition.
  if private.olo_ex_wants(p_codes, 'final_qc_failure') then
    v_open := private.olo_ex_open_sources(p_company, 'final_qc_failure');
    return query
    with r as (
      select fr.id, fr.record_number, fr.production_job_id, fr.order_id, fr.rejected_kg, fr.rejection_reason,
        coalesce((select sum(md.weight_kg) from public.quality_reversals qr join public.material_dispositions md on md.company_id = qr.company_id and md.quality_inspection_id = qr.reversed_inspection_id
          where qr.company_id = fr.company_id and qr.production_job_id = fr.production_job_id and qr.reference = fr.record_number), 0) dispositioned
      from public.final_qc_records fr
      where fr.company_id = p_company and ((fr.rejected_kg > 0 and fr.recorded_at > now() - interval '180 days') or fr.id = any(v_open))
    )
    select 'final_qc_failure', 'final_qc_record', r.id,
      case when r.dispositioned >= r.rejected_kg - 0.5 then 'resolved' else 'open' end,
      r.order_id, r.production_job_id, null::uuid, null::uuid, null::text, greatest(r.rejected_kg - r.dispositioned, 0), null::integer, null::text,
      jsonb_build_object('rejected_kg', r.rejected_kg, 'dispositioned_kg', r.dispositioned),
      format('Final QC %s rejected %s', r.record_number, private.olo_fmt_kg(r.rejected_kg)),
      format('Final QC %s of job %s rejected %s: %s. %s has a recorded disposition so far.', r.record_number,
        coalesce((select pj.job_number from public.production_jobs pj where pj.id = r.production_job_id), '-'), private.olo_fmt_kg(r.rejected_kg), left(r.rejection_reason, 200),
        private.olo_fmt_kg(r.dispositioned)),
      case when r.dispositioned >= r.rejected_kg - 0.5 then 'approved' else 'pending' end, null::timestamptz,
      format('Resolved: %s of rejected material has a recorded disposition', private.olo_fmt_kg(r.dispositioned)),
      jsonb_build_object('rejected_kg', r.rejected_kg, 'dispositioned_kg', r.dispositioned)
    from r where r.rejected_kg > 0;
  end if;

  -- 18. Rework and reinspection.
  if private.olo_ex_wants(p_codes, 'rework_reinspection') then
    v_open := private.olo_ex_open_sources(p_company, 'rework_reinspection');
    return query
    select 'rework_reinspection', 'quality_inspection', qi.id,
      case when exists (select 1 from public.quality_rework_resolutions rr where rr.company_id = qi.company_id and rr.source_inspection_id = qi.id) then 'resolved'
        when qi.status <> 'rework' then 'withdrawn' else 'open' end,
      pj.order_id, qi.production_job_id, null::uuid, null::uuid, null::text, qi.quantity_checked_kg, null::integer, null::text,
      jsonb_build_object('batch_number', qi.batch_number, 'finishing_job_id', qi.finishing_job_id),
      format('Rework awaiting reinspection: job %s', coalesce(pj.job_number, '-')),
      format('%s of job %s is in rework (QC %s). Rework it and record the reinspection result.', private.olo_fmt_kg(qi.quantity_checked_kg), coalesce(pj.job_number, '-'),
        coalesce(qi.batch_number, to_char(qi.inspection_date, 'DD Mon YYYY'))),
      case when exists (select 1 from public.quality_rework_resolutions rr where rr.company_id = qi.company_id and rr.source_inspection_id = qi.id) then 'approved' else 'pending' end, null::timestamptz,
      case when exists (select 1 from public.quality_rework_resolutions rr where rr.company_id = qi.company_id and rr.source_inspection_id = qi.id)
        then (select format('Resolved: reinspection approved %s and rejected %s', private.olo_fmt_kg(rr.approved_weight_kg), private.olo_fmt_kg(rr.rejected_weight_kg))
          from public.quality_rework_resolutions rr where rr.company_id = qi.company_id and rr.source_inspection_id = qi.id order by rr.created_at desc limit 1)
        else format('Withdrawn: the QC record is now %s', qi.status) end,
      jsonb_build_object('inspection_status', qi.status)
    from public.quality_inspections qi left join public.production_jobs pj on pj.id = qi.production_job_id and pj.company_id = qi.company_id
    where qi.company_id = p_company and ((qi.status = 'rework' and qi.created_at > now() - interval '180 days'
        and not exists (select 1 from public.quality_rework_resolutions rr where rr.company_id = qi.company_id and rr.source_inspection_id = qi.id)) or qi.id = any(v_open));
  end if;

  -- 19. Scrap / remelt approval.
  if private.olo_ex_wants(p_codes, 'remelt_approval') then
    v_open := private.olo_ex_open_sources(p_company, 'remelt_approval');
    return query
    select 'remelt_approval', 'remelt_approval', a.id,
      case when a.status in ('proposed','awaiting_receipt') then 'open' else 'resolved' end,
      a.order_id, a.production_job_id, a.dispatch_id,
      (select t.id from public.tasks t where t.company_id = p_company and t.workflow_kind in ('remelt_approval','remelt_receipt') and t.workflow_source_id = a.id
        order by t.created_at desc limit 1),
      null::text, a.quantity_kg, null::integer, null::text, jsonb_build_object('status', a.status, 'alloy', a.alloy, 'source', a.source_type),
      format('Remelt %s: %s', a.approval_number, case a.status when 'proposed' then 'decision required' else 'awaiting foundry receipt' end),
      format('%s of %s rejected material (%s) — %s.', private.olo_fmt_kg(a.quantity_kg), coalesce(a.alloy, '-'), replace(a.source_type, '_', ' '),
        case a.status when 'proposed' then 'the factory manager or owner decides the remelt' else 'approved; the foundry weighs it in' end),
      case a.status when 'proposed' then 'pending' when 'rejected' then 'rejected' else 'approved' end, null::timestamptz,
      case a.status when 'rejected' then format('Resolved: remelt rejected — %s', coalesce(a.decision_note, '')) else format('Resolved: foundry received %s (variance %s)',
        private.olo_fmt_kg(a.received_kg), private.olo_fmt_kg(a.variance_kg)) end,
      jsonb_build_object('status', a.status, 'received_kg', a.received_kg, 'variance_kg', a.variance_kg, 'decided_by', a.decided_by)
    from public.remelt_approvals a
    where a.company_id = p_company and ((a.status in ('proposed','awaiting_receipt') and a.proposed_at > now() - interval '180 days') or a.id = any(v_open));
  end if;

  -- 20. Packaging shortage.
  if private.olo_ex_wants(p_codes, 'packaging_shortage') then
    v_open := private.olo_ex_open_sources(p_company, 'packaging_shortage');
    return query
    with need as (
      select pjm.material_id, sum(pjm.quantity_required) req, count(distinct pk.id)::integer jobs
      from public.packaging_job_materials pjm join public.packaging_jobs pk on pk.id = pjm.job_id and pk.company_id = pjm.company_id
      where pjm.company_id = p_company and pk.status in ('scheduled','in_progress') and pk.created_at > now() - interval '60 days' group by pjm.material_id
    )
    select 'packaging_shortage', 'packaging_material', m.id,
      case when coalesce(n.req, 0) > coalesce(m.current_stock, 0) + 0.0005 then 'open' else 'resolved' end,
      null::uuid, null::uuid, null::uuid, null::uuid, null::text, null::numeric, coalesce(n.jobs, 0), 'packaging job(s)',
      jsonb_build_object('required', n.req, 'stock', m.current_stock, 'unit', m.unit),
      format('Packaging material short: %s', m.material_name),
      format('%s (%s): %s %s needed by %s scheduled or running packaging job(s), %s %s in stock.', m.material_name, m.material_code, trim_scale(coalesce(n.req, 0)), m.unit,
        coalesce(n.jobs, 0), trim_scale(coalesce(m.current_stock, 0)), m.unit),
      'not_required', null::timestamptz, format('Resolved: stock %s %s covers the requirement of %s', trim_scale(coalesce(m.current_stock, 0)), m.unit, trim_scale(coalesce(n.req, 0))),
      jsonb_build_object('required', n.req, 'stock', m.current_stock)
    from public.packaging_materials m left join need n on n.material_id = m.id
    where m.company_id = p_company and ((m.is_active and coalesce(n.req, 0) > coalesce(m.current_stock, 0) + 0.0005) or m.id = any(v_open));
  end if;

  -- 21. Inventory discrepancy: count lines, adjustment requests, bundles missing on a transfer.
  if private.olo_ex_wants(p_codes, 'inventory_discrepancy') then
    v_open := private.olo_ex_open_sources(p_company, 'inventory_discrepancy');
    return query
    select 'inventory_discrepancy', 'cycle_count_line', l.id,
      case when l.status in ('adjusted','accepted','no_change','matched') then 'resolved' else 'open' end,
      null::uuid, null::uuid, null::uuid, null::uuid, null::text, l.expected_kg, l.expected_pieces, 'piece(s) expected',
      jsonb_build_object('count_id', l.count_id, 'line_status', l.status, 'location', c.location, 'label', l.unlisted_label),
      format('Stock count difference at %s', coalesce(c.location, 'the store')),
      format('Count at %s: line %s is %s (expected %s pieces, %s).', coalesce(c.location, '-'), coalesce(l.unlisted_label, l.batch_snapshot ->> 'batch_number', '-'),
        replace(l.status, '_', ' '), coalesce(l.expected_pieces::text, '-'), private.olo_fmt_kg(l.expected_kg)),
      case when l.status in ('adjusted','accepted','no_change','matched') then 'approved' else 'pending' end, null::timestamptz,
      format('Resolved: line %s%s', replace(l.status, '_', ' '), coalesce(' — ' || nullif(btrim(l.review_note), ''), '')),
      jsonb_build_object('line_status', l.status, 'reviewed_by', l.reviewed_by, 'reviewed_at', l.reviewed_at)
    from public.cycle_count_lines l join public.cycle_counts c on c.id = l.count_id and c.company_id = l.company_id
    where l.company_id = p_company and ((l.status in ('difference','unlisted','recount','moved') and c.cutoff_at > now() - interval '180 days') or l.id = any(v_open));

    return query
    select 'inventory_discrepancy', 'stock_adjustment', r.id,
      case r.status when 'requested' then 'open' when 'stale' then 'withdrawn' else 'resolved' end,
      null::uuid, null::uuid, null::uuid, null::uuid, null::text, null::numeric, null::integer, null::text,
      jsonb_build_object('direction', r.direction, 'quantity', r.quantity, 'expected_stock', r.expected_stock, 'item_id', r.item_id),
      format('Stock adjustment requested: %s', coalesce((select ii.item_name from public.inventory_items ii where ii.id = r.item_id), 'inventory item')),
      format('%s of %s requested (%s): %s', r.direction, trim_scale(r.quantity), coalesce((select ii.item_name from public.inventory_items ii where ii.id = r.item_id), 'the item'), left(r.reason, 300)),
      case r.status when 'requested' then 'pending' when 'posted' then 'approved' when 'rejected' then 'rejected' else 'not_required' end, null::timestamptz,
      case r.status when 'stale' then 'Withdrawn: the request went stale (stock changed)' else format('Resolved: adjustment %s — %s', r.status, coalesce(r.decision_reason, '')) end,
      jsonb_build_object('status', r.status, 'decided_by', r.decided_by, 'movement_id', r.movement_id)
    from public.stock_adjustment_requests r
    where r.company_id = p_company and ((r.status = 'requested' and r.requested_at > now() - interval '180 days') or r.id = any(v_open));

    return query
    select 'inventory_discrepancy', 'fg_transfer_bundle', tb.id,
      case when exists (select 1 from public.fg_transfer_bundles x join public.fg_transfers t2 on t2.id = x.transfer_id where x.company_id = tb.company_id and x.bundle_id = tb.bundle_id
          and x.id <> tb.id and x.state in ('sent','received') and t2.sent_at > t.sent_at)
        or exists (select 1 from public.prepared_physical_bundles pb where pb.id = tb.bundle_id and pb.dispatch_id is not null) then 'resolved' else 'open' end,
      tb.order_id, null::uuid, null::uuid, null::uuid, null::text, tb.net_kg, 1, 'bundle',
      jsonb_build_object('transfer_id', tb.transfer_id, 'tag', tb.scanned_tag, 'bundle_id', tb.bundle_id),
      format('Bundle missing on transfer %s', coalesce(t.transfer_number, '-')),
      format('Bundle %s (%s) was not received on finished-goods transfer %s, closed short. Find it and send it again.',
        coalesce((select pb.bundle_number from public.prepared_physical_bundles pb where pb.id = tb.bundle_id), '-'), private.olo_fmt_kg(tb.net_kg), coalesce(t.transfer_number, '-')),
      'not_required', null::timestamptz, 'Resolved: the bundle was found and sent again or dispatched', jsonb_build_object('bundle_id', tb.bundle_id)
    from public.fg_transfer_bundles tb join public.fg_transfers t on t.id = tb.transfer_id and t.company_id = tb.company_id
    where tb.company_id = p_company and ((tb.state = 'missing' and t.sent_at > now() - interval '180 days') or tb.id = any(v_open));
  end if;

  -- 22. Dispatch documentation issue.
  if private.olo_ex_wants(p_codes, 'dispatch_documentation_issue') then
    v_open := private.olo_ex_open_sources(p_company, 'dispatch_documentation_issue');
    return query
    with d as (
      select dp.id, dp.dispatch_number, dp.order_id, dp.total_weight_kg, dp.eway_bill_number, dp.lr_number, dp.transporter_name, dp.delivery_status,
        exists (select 1 from public.dispatch_gate_exits g where g.company_id = dp.company_id and g.dispatch_id = dp.id and g.eway_state = 'missing_acknowledged')
          and nullif(btrim(coalesce(dp.eway_bill_number, '')), '') is null eway_missing,
        dp.actual_dispatched_at < now() - interval '24 hours' and dp.delivery_status not in ('delivered','returned')
          and nullif(btrim(coalesce(dp.transporter_name, '')), '') is not null and dp.transporter_name !~* '(own|self)'
          and nullif(btrim(coalesce(dp.lr_number, '')), '') is null lr_missing
      from public.dispatches dp
      where dp.company_id = p_company and dp.actual_dispatched_at is not null
        and ((dp.actual_dispatched_at > now() - interval '60 days' and dp.delivery_status <> 'returned') or dp.id = any(v_open))
    )
    select 'dispatch_documentation_issue', 'dispatch', d.id, case when d.eway_missing or d.lr_missing then 'open' else 'resolved' end,
      d.order_id, null::uuid, d.id, null::uuid, null::text, d.total_weight_kg, (d.eway_missing::integer + d.lr_missing::integer), 'document(s) missing',
      jsonb_build_object('eway_missing', d.eway_missing, 'lr_missing', d.lr_missing),
      format('Dispatch %s documents incomplete', coalesce(d.dispatch_number, '-')),
      format('Dispatch %s left the gate without %s.', coalesce(d.dispatch_number, '-'),
        concat_ws(' and ', case when d.eway_missing then 'its e-way bill (acknowledged missing at the gate)' end, case when d.lr_missing then format('an LR number from %s', d.transporter_name) end)),
      case when d.eway_missing or d.lr_missing then 'pending' else 'approved' end, null::timestamptz,
      format('Resolved: e-way bill %s, LR %s recorded', coalesce(nullif(btrim(d.eway_bill_number), ''), 'not required'), coalesce(nullif(btrim(d.lr_number), ''), 'not required')),
      jsonb_build_object('eway_bill_number', d.eway_bill_number, 'lr_number', d.lr_number)
    from d where d.eway_missing or d.lr_missing or d.id = any(v_open);
  end if;

  -- 23. Transport delay.
  if private.olo_ex_wants(p_codes, 'transport_delay') then
    v_open := private.olo_ex_open_sources(p_company, 'transport_delay');
    return query
    with d as (
      select dp.id, dp.dispatch_number, dp.order_id, dp.total_weight_kg, dp.delivery_status, dp.delivered_at, private.olo_expected_delivery(p_company, dp.id) expected,
        (select u.kind from public.dispatch_tracking_updates u where u.company_id = dp.company_id and u.dispatch_id = dp.id order by u.recorded_at desc limit 1) last_kind
      from public.dispatches dp
      where dp.company_id = p_company and dp.actual_dispatched_at is not null
        and ((dp.delivery_status in ('dispatched','in_transit','delayed') and dp.actual_dispatched_at > now() - interval '60 days') or dp.id = any(v_open))
    )
    select 'transport_delay', 'dispatch', d.id, case when d.delivery_status in ('delivered','returned') then 'resolved' else 'open' end,
      d.order_id, null::uuid, d.id, null::uuid, null::text, d.total_weight_kg, null::integer, null::text,
      jsonb_build_object('expected', d.expected, 'last_update', d.last_kind, 'delivery_status', d.delivery_status),
      format('Dispatch %s delayed in transit', coalesce(d.dispatch_number, '-')),
      format('Dispatch %s is %s; expected delivery %s%s.', coalesce(d.dispatch_number, '-'), replace(d.delivery_status, '_', ' '),
        coalesce(to_char(d.expected at time zone 'Asia/Kolkata', 'DD Mon HH24:MI'), 'not set'),
        case when d.last_kind in ('delayed','delivery_attempted') then '; last update: ' || replace(d.last_kind, '_', ' ') else '' end),
      'not_required', null::timestamptz,
      case d.delivery_status when 'returned' then 'Resolved: the consignment was returned' else format('Resolved: delivered %s', coalesce(to_char(d.delivered_at at time zone 'Asia/Kolkata', 'DD Mon HH24:MI'), '')) end,
      jsonb_build_object('delivery_status', d.delivery_status, 'delivered_at', d.delivered_at)
    from d where (d.delivery_status in ('dispatched','in_transit','delayed') and (d.delivery_status = 'delayed' or d.expected < now() or d.last_kind in ('delayed','delivery_attempted')))
      or d.id = any(v_open);
  end if;

  -- 24. Transit damage (per dispatch).
  if private.olo_ex_wants(p_codes, 'transit_damage') then
    v_open := private.olo_ex_open_sources(p_company, 'transit_damage');
    return query
    with d as (
      select dp.id, dp.dispatch_number, dp.order_id, dp.delivery_status,
        coalesce((select sum(x.quantity_kg) from public.delivery_dispositions x where x.company_id = dp.company_id and x.dispatch_id = dp.id and x.disposition = 'damaged' and x.reversed_at is null), 0) damaged_kg,
        (select count(*)::integer from public.delivery_dispositions x where x.company_id = dp.company_id and x.dispatch_id = dp.id and x.disposition = 'damaged' and x.reversed_at is null and x.resolution is null) unresolved,
        (select count(*)::integer from public.delivery_dispositions x where x.company_id = dp.company_id and x.dispatch_id = dp.id and x.disposition = 'damaged' and x.reversed_at is null) recorded,
        coalesce((select r.damaged_kg from public.delivery_receipts r where r.company_id = dp.company_id and r.dispatch_id = dp.id and r.status = 'current'), 0) receipt_damage
      from public.dispatches dp
      where dp.company_id = p_company and dp.actual_dispatched_at is not null and (dp.actual_dispatched_at > now() - interval '120 days' or dp.id = any(v_open))
    )
    select 'transit_damage', 'dispatch', d.id,
      case when d.unresolved > 0 or d.receipt_damage > d.damaged_kg + 0.5 or (d.delivery_status = 'damaged' and d.recorded = 0) then 'open' else 'resolved' end,
      d.order_id, null::uuid, d.id, null::uuid, null::text, greatest(d.receipt_damage, d.damaged_kg), d.unresolved, 'bundle(s) unresolved',
      jsonb_build_object('damaged_kg_recorded', d.damaged_kg, 'receipt_damage_kg', d.receipt_damage, 'unresolved_bundles', d.unresolved),
      format('Transit damage on dispatch %s', coalesce(d.dispatch_number, '-')),
      format('Dispatch %s: %s damaged on the delivery receipt, %s recorded on bundles, %s bundle(s) without a resolution.', coalesce(d.dispatch_number, '-'),
        private.olo_fmt_kg(d.receipt_damage), private.olo_fmt_kg(d.damaged_kg), d.unresolved),
      case when d.unresolved > 0 then 'pending' else 'approved' end, null::timestamptz, 'Resolved: every damaged bundle has a resolved disposition',
      jsonb_build_object('damaged_kg', d.damaged_kg, 'receipt_damage_kg', d.receipt_damage)
    from d where d.unresolved > 0 or d.receipt_damage > d.damaged_kg + 0.5 or (d.delivery_status = 'damaged' and d.recorded = 0) or d.id = any(v_open);
  end if;

  -- 26. Customer material rejection: quality complaints, and bundles refused at delivery.
  if private.olo_ex_wants(p_codes, 'customer_material_rejection') then
    v_open := private.olo_ex_open_sources(p_company, 'customer_material_rejection');
    return query
    select 'customer_material_rejection', 'customer_complaint', c.id,
      case when c.status = 'closed' then 'resolved' when c.status in ('rejected','withdrawn') then 'withdrawn' else 'open' end,
      c.order_id, null::uuid, c.dispatch_id,
      (select t.id from public.tasks t where t.company_id = p_company and t.workflow_source_id = c.id and t.workflow_kind like 'complaint_%' and t.status in ('open','in_progress')
        order by t.created_at desc limit 1),
      c.severity, coalesce(c.suspected_kg, (select sum(ci.affected_kg) from public.customer_complaint_items ci where ci.company_id = c.company_id and ci.complaint_id = c.id)),
      null::integer, null::text, jsonb_build_object('complaint_status', c.status, 'category', c.category),
      format('Customer complaint %s: %s', coalesce(c.complaint_number, '-'), replace(c.category, '_', ' ')),
      format('Complaint %s (%s, %s severity) is %s: %s', coalesce(c.complaint_number, '-'), replace(c.category, '_', ' '), c.severity, c.status, left(c.description, 300)),
      case when c.status = 'closed' then 'approved' else 'pending' end, c.due_at,
      case when c.status = 'closed' then format('Resolved: closed by a second person — %s', coalesce(c.closure_note, '')) else format('Withdrawn: complaint %s — %s', c.status, coalesce(c.closure_note, '')) end,
      jsonb_build_object('complaint_status', c.status, 'closed_by', c.closed_by, 'closed_at', c.closed_at)
    from public.customer_complaints c
    where c.company_id = p_company and ((c.status = any(private.olo_open_complaint_statuses()) and c.category in ('quality','dimensional','surface_finish','wrong_material')
        and c.logged_at > now() - interval '365 days') or c.id = any(v_open));

    return query
    with d as (
      select dp.id, dp.dispatch_number, dp.order_id,
        (select count(*)::integer from public.delivery_dispositions x where x.company_id = dp.company_id and x.dispatch_id = dp.id and x.disposition = 'refused' and x.reversed_at is null and x.resolution is null) unresolved,
        coalesce((select sum(x.quantity_kg) from public.delivery_dispositions x where x.company_id = dp.company_id and x.dispatch_id = dp.id and x.disposition = 'refused' and x.reversed_at is null), 0) refused_kg
      from public.dispatches dp
      where dp.company_id = p_company and ((dp.delivery_status = 'delivered' and dp.delivered_at > now() - interval '120 days') or dp.id = any(v_open))
    )
    select 'customer_material_rejection', 'dispatch', d.id, case when d.unresolved > 0 then 'open' else 'resolved' end,
      d.order_id, null::uuid, d.id, null::uuid, null::text, d.refused_kg, d.unresolved, 'bundle(s) refused',
      jsonb_build_object('refused_kg', d.refused_kg, 'unresolved_bundles', d.unresolved),
      format('Bundles refused on dispatch %s', coalesce(d.dispatch_number, '-')),
      format('The customer refused %s bundle(s) (%s) of dispatch %s. Log a complaint or record the resolution of each refused bundle.', d.unresolved, private.olo_fmt_kg(d.refused_kg),
        coalesce(d.dispatch_number, '-')),
      case when d.unresolved > 0 then 'pending' else 'approved' end, null::timestamptz, 'Resolved: every refused bundle has a recorded resolution',
      jsonb_build_object('refused_kg', d.refused_kg)
    from d where d.unresolved > 0 or d.id = any(v_open);
  end if;

  -- 27. Customer cancellation: what of a cancelled order is still open.
  if private.olo_ex_wants(p_codes, 'customer_cancellation') then
    v_open := private.olo_ex_open_sources(p_company, 'customer_cancellation');
    return query
    with o as (
      select od.id, od.order_number, od.customer_id,
        (select count(*)::integer from public.production_jobs pj where pj.company_id = od.company_id and pj.order_id = od.id and pj.status in ('planned','ready','in_progress')) jobs,
        (select count(*)::integer from public.production_plan_slots sl join public.production_jobs pj on pj.id = sl.production_job_id where sl.company_id = od.company_id
          and pj.order_id = od.id and sl.status in ('scheduled','released')) slots,
        (select count(*)::integer from public.packaging_jobs pk where pk.company_id = od.company_id and pk.order_id = od.id and pk.status in ('scheduled','in_progress')) packaging,
        (select count(*)::integer from public.foundry_billets b where b.company_id = od.company_id and b.status = 'allocated'
          and (b.order_id = od.id or b.allocation_requirement_id in (select r.id from public.order_billet_requirements r where r.company_id = od.company_id and r.order_id = od.id))) billets,
        (select count(*)::integer from public.dispatches dp where dp.company_id = od.company_id and dp.order_id = od.id and dp.delivery_status = 'pending') dispatches,
        (select count(*)::integer from public.invoices iv where iv.company_id = od.company_id and iv.order_id = od.id and iv.deleted_at is null and iv.status not in ('draft','cancelled')
          and (private.olo_invoice_collectible(od.company_id, iv.id) ->> 'collectible')::numeric > 1) invoices
      from public.orders od
      where od.company_id = p_company and od.deleted_at is null and od.opening_cutover_id is null
        and ((od.current_stage = 'cancelled' and od.updated_at > now() - interval '180 days') or od.id = any(v_open))
    )
    select 'customer_cancellation', 'order', o.id, case when o.jobs + o.slots + o.packaging + o.billets + o.dispatches + o.invoices > 0 then 'open' else 'resolved' end,
      o.id, null::uuid, null::uuid, null::uuid, null::text, null::numeric, o.jobs + o.slots + o.packaging + o.billets + o.dispatches + o.invoices, 'open item(s)',
      jsonb_build_object('jobs', o.jobs, 'slots', o.slots, 'packaging_jobs', o.packaging, 'allocated_billets', o.billets, 'pending_dispatches', o.dispatches, 'collectible_invoices', o.invoices),
      format('Cancelled order %s still has open work', o.order_number),
      format('Order %s of %s is cancelled; still open: %s job(s), %s slot(s), %s packaging job(s), %s allocated billet(s), %s pending dispatch(es), %s invoice(s) to settle.',
        o.order_number, coalesce(private.ap3_customer_name(o.customer_id), '-'), o.jobs, o.slots, o.packaging, o.billets, o.dispatches, o.invoices),
      case when o.jobs + o.slots + o.packaging + o.billets + o.dispatches + o.invoices > 0 then 'pending' else 'approved' end, null::timestamptz,
      'Resolved: nothing of the cancelled order remains open', jsonb_build_object('checked_at', clock_timestamp())
    from o where o.jobs + o.slots + o.packaging + o.billets + o.dispatches + o.invoices > 0 or o.id = any(v_open);
  end if;

  -- 28. Customer drawing or quantity revision.
  if private.olo_ex_wants(p_codes, 'drawing_quantity_revision') then
    v_open := private.olo_ex_open_sources(p_company, 'drawing_quantity_revision');
    return query
    select 'drawing_quantity_revision', 'order_change', p.id,
      case p.status when 'completed' then 'resolved' when 'abandoned' then 'withdrawn' else 'open' end,
      p.order_id, null::uuid, null::uuid, null::uuid, null::text, null::numeric, null::integer, null::text,
      jsonb_build_object('changes', p.changes, 'status', p.status, 'order_item_id', p.order_item_id),
      format('Order %s change %s', coalesce(o.order_number, '-'), case p.status when 'assessed' then 'awaiting decision' else 'approved, being applied' end),
      format('Change to order %s proposed by %s: %s', coalesce(o.order_number, '-'), coalesce((select u.full_name from public.app_users u where u.id = p.proposed_by), 'staff'), left(p.reason, 300)),
      case p.status when 'assessed' then 'pending' when 'abandoned' then 'not_required' else 'approved' end, null::timestamptz,
      case p.status when 'abandoned' then format('Withdrawn: change abandoned — %s', coalesce(p.decision_note, '')) else format('Resolved: change completed — %s', coalesce(p.decision_note, '')) end,
      jsonb_build_object('status', p.status, 'decided_by', p.decided_by, 'decided_at', p.decided_at)
    from public.order_change_proposals p left join public.orders o on o.id = p.order_id and o.company_id = p.company_id
    where p.company_id = p_company and ((p.status in ('assessed','approved') and p.proposed_at > now() - interval '180 days') or p.id = any(v_open));
  end if;

  -- 30. Order short-closure decision: nothing left to make or ship, dispatched short, no short closure.
  if private.olo_ex_wants(p_codes, 'order_short_closure') then
    v_open := private.olo_ex_open_sources(p_company, 'order_short_closure');
    return query
    with o as (
      select od.id, od.order_number, od.current_stage, od.customer_id,
        coalesce((select sum(oi.quantity_kg) from public.order_items oi where oi.company_id = od.company_id and oi.order_id = od.id), 0) ordered,
        coalesce((select sum(dp.total_weight_kg) from public.dispatches dp where dp.company_id = od.company_id and dp.order_id = od.id and dp.actual_dispatched_at is not null
          and dp.delivery_status <> 'returned'), 0)
          - coalesce((select sum(x.kg) from public.customer_complaint_replacements x join public.dispatches dp on dp.id = x.dispatch_id where x.company_id = od.company_id
            and x.withdrawn_at is null and dp.order_id = od.id and dp.actual_dispatched_at is not null and dp.delivery_status <> 'returned'), 0) dispatched,
        (select max(dp.actual_dispatched_at) from public.dispatches dp where dp.company_id = od.company_id and dp.order_id = od.id) last_dispatch,
        exists (select 1 from public.production_jobs pj where pj.company_id = od.company_id and pj.order_id = od.id and pj.status in ('planned','ready','in_progress')) producing,
        exists (select 1 from public.dispatches dp where dp.company_id = od.company_id and dp.order_id = od.id and dp.delivery_status = 'pending')
          or exists (select 1 from public.prepared_physical_bundles pb where pb.company_id = od.company_id and pb.order_id = od.id and pb.dispatch_id is null)
          or exists (select 1 from public.packaging_jobs pk where pk.company_id = od.company_id and pk.order_id = od.id and pk.status in ('scheduled','in_progress'))
          or exists (select 1 from public.quality_containments qc where qc.company_id = od.company_id and qc.order_id = od.id and qc.status in ('open','partially_resolved'))
          or exists (select 1 from public.tasks t where t.company_id = od.company_id and t.workflow_order_id = od.id and t.status in ('open','in_progress')
            and t.workflow_kind in ('initial_qc','ageing_release','ageing_cycle','ageing_review','final_qc','fg_transfer','fg_receipt','containment')) waiting,
        exists (select 1 from public.tasks t where t.company_id = od.company_id and t.workflow_kind = 'reproduction' and t.workflow_order_id = od.id and t.status in ('open','in_progress')) reproduction,
        (select sc.id from public.order_delivery_short_closures sc where sc.company_id = od.company_id and sc.order_id = od.id order by sc.closed_at desc limit 1) short_id
      from public.orders od
      where od.company_id = p_company and od.deleted_at is null and od.opening_cutover_id is null
        and ((od.current_stage not in ('closed','cancelled') and od.updated_at > now() - interval '365 days'
            and exists (select 1 from public.dispatches dx where dx.company_id = od.company_id and dx.order_id = od.id and dx.actual_dispatched_at is not null
              and dx.actual_dispatched_at < now() - interval '24 hours'))
          or od.id = any(v_open))
    )
    select 'order_short_closure', 'order', o.id,
      case when o.current_stage = 'cancelled' then 'withdrawn' when o.short_id is not null or o.ordered - o.dispatched <= s.reproduction_tolerance_kg then 'resolved'
        when o.producing or o.reproduction then 'resolved' else 'open' end,
      o.id, null::uuid, null::uuid, null::uuid, null::text, greatest(o.ordered - o.dispatched, 0), null::integer, null::text,
      jsonb_build_object('ordered_kg', o.ordered, 'dispatched_kg', o.dispatched, 'last_dispatch', o.last_dispatch),
      format('Order %s dispatched short: decide the balance', o.order_number),
      format('Order %s of %s: %s ordered, %s dispatched; nothing is in production, QC, packing or waiting to leave. Produce the balance or record a short closure with the customer''s agreement.',
        o.order_number, coalesce(private.ap3_customer_name(o.customer_id), '-'), private.olo_fmt_kg(o.ordered), private.olo_fmt_kg(o.dispatched)),
      case when o.short_id is not null then 'approved' else 'pending' end, null::timestamptz,
      case when o.current_stage = 'cancelled' then 'Withdrawn: the order was cancelled'
        when o.short_id is not null then (select format('Resolved: short closure recorded by %s (%s) — %s', coalesce(u.full_name, 'staff'), sc.closed_by_role, sc.reason)
          from public.order_delivery_short_closures sc left join public.app_users u on u.id = sc.closed_by where sc.id = o.short_id)
        when o.producing or o.reproduction then 'Resolved: production of the balance is planned'
        else 'Resolved: the balance was dispatched' end,
      jsonb_build_object('short_closure_id', o.short_id, 'dispatched_kg', o.dispatched, 'ordered_kg', o.ordered)
    from o
    where (o.current_stage not in ('closed','cancelled') and o.last_dispatch is not null and o.last_dispatch < now() - interval '24 hours' and not o.producing and not o.waiting
        and not o.reproduction and o.short_id is null and o.ordered - o.dispatched > s.reproduction_tolerance_kg)
      or o.id = any(v_open);
  end if;
end;
$$;

-- ---------------------------------------------------------------------------------------------------------------
-- Evaluation: open, update and close register records; flag missing sources; escalate.
-- ---------------------------------------------------------------------------------------------------------------
create or replace function private.olo_ex_notify_severity(p text) returns text language sql immutable set search_path = public, private as $$
  select case p when 'critical' then 'critical' when 'low' then 'info' else 'warning' end
$$;
create or replace function private.olo_ex_event(p_company uuid, p_id uuid, p_action text, p_note text, p_facts jsonb, p_actor uuid) returns void
language sql security definer set search_path = public, private as $$
  insert into public.olo_exception_events(company_id, exception_id, action, note, facts, actor_id) values (p_company, p_id, p_action, left(p_note, 1000), coalesce(p_facts, '{}'::jsonb), p_actor)
$$;
create or replace function private.olo_ex_resolve_alerts(p_company uuid, p_id uuid, p_note text) returns void
language sql security definer set search_path = public, private as $$
  update public.notifications set resolved_at = clock_timestamp(), resolution = left(p_note, 300), is_read = true, read_at = coalesce(read_at, now())
  where company_id = p_company and resolved_at is null and (condition_key = 'olo-ex:' || p_id or condition_key like 'olo-ex-esc:' || p_id || ':%' or condition_key = 'olo-ex-missing:' || p_id)
$$;

create or replace function private.olo_evaluate_exceptions(p_company uuid, p_codes text[] default null) returns integer
language plpgsql security definer set search_path = public, private as $$
declare r record; e public.olo_exceptions; t public.olo_exception_types; v_n integer := 0; v_seen text[] := '{}'; v_id uuid; v_cycle integer; v_number text;
  v_sev text; v_due timestamptz; s public.olo_settings := private.olo_settings_for(p_company); v_target integer; v_roles text[]; v_task public.tasks; v_prefix text;
begin
  -- Event-driven runs never wait for another transaction's evaluation (that would make unrelated business changes queue
  -- behind each other until commit): when one is running, this run is skipped and the next event or the hourly job
  -- catches up. olo_evaluate_exceptions_now waits instead (closure and the re-check button need current records).
  if not pg_try_advisory_xact_lock(hashtext('olo_exceptions:' || p_company::text)) then return 0; end if;
  perform private.olo_ex_system(true);
  for r in select * from private.olo_exception_scan(p_company, p_codes) loop
    v_seen := v_seen || (r.r_code || ':' || r.r_source_id::text);
    select * into t from public.olo_exception_types where code = r.r_code;
    select * into e from public.olo_exceptions x where x.company_id = p_company and x.code = r.r_code and x.source_id = r.r_source_id and x.status in ('open','acknowledged') for update;
    v_sev := coalesce(r.r_severity, t.severity);
    if r.r_state = 'open' then
      if e.id is null then
        select coalesce(max(x.cycle), 0) + 1 into v_cycle from public.olo_exceptions x where x.company_id = p_company and x.code = r.r_code and x.source_id = r.r_source_id;
        v_prefix := 'EX-' || to_char(now() at time zone 'Asia/Kolkata', 'YYMM') || '-';
        select v_prefix || lpad((coalesce(max(substring(x.exception_number from 9)::integer), 0) + 1)::text, 4, '0') into v_number
          from public.olo_exceptions x where x.company_id = p_company and x.exception_number like v_prefix || '%';
        v_due := coalesce(r.r_due_at, clock_timestamp() + make_interval(hours => t.due_hours));
        insert into public.olo_exceptions(company_id, exception_number, code, source_type, source_id, cycle, severity, owner_department, order_id, production_job_id, dispatch_id,
          task_id, title, summary, affected_kg, affected_count, affected_unit, affected, action_plan, approval, approval_status, due_at)
        values (p_company, v_number, r.r_code, r.r_source_type, r.r_source_id, v_cycle, v_sev, t.owner_department, r.r_order_id, r.r_job_id, r.r_dispatch_id, r.r_task_id,
          left(r.r_title, 200), left(r.r_summary, 1000), round(r.r_affected_kg, 3), r.r_affected_count, r.r_affected_unit, coalesce(r.r_affected, '{}'::jsonb), t.action_plan, t.approval,
          coalesce(r.r_approval_status, 'not_required'), v_due)
        returning id into v_id;
        perform private.olo_ex_event(p_company, v_id, 'opened', r.r_summary, jsonb_build_object('severity', v_sev, 'affected', r.r_affected, 'cycle', v_cycle), null);
        if r.r_order_id is not null then
          perform private.olo_event(p_company, 'exception.opened', r.r_order_id, r.r_job_id, t.owner_department, format('Exception %s opened: %s', v_number, r.r_title),
            jsonb_build_object('exception_id', v_id, 'code', r.r_code), 'exception-opened:' || v_id);
        end if;
        if t.alert_on_open then
          perform private.ap3_notify_roles(p_company, private.olo_uniq(private.olo_roles(p_company, t.owner_department, 0)
              || coalesce((select array_agg(x) from unnest(t.inform_departments) d cross join lateral unnest(private.olo_roles(p_company, d, 0)) x), '{}')),
            'olo_exception', private.olo_ex_notify_severity(v_sev), format('%s %s: %s', t.title, v_number, left(r.r_title, 120)),
            left(r.r_summary || ' Owner: ' || replace(t.owner_department, '_', ' ') || '. Next: ' || t.action_plan, 1000),
            'olo_exception', v_id, '/orders/exceptions/' || v_id, 'olo-ex:' || v_id, null);
        end if;
        v_n := v_n + 1;
      else
        if (e.severity, e.title, e.summary, e.affected_kg, e.affected_count, e.approval_status, e.task_id, e.order_id)
           is distinct from (v_sev, left(r.r_title, 200), left(r.r_summary, 1000), round(r.r_affected_kg, 3), r.r_affected_count, coalesce(r.r_approval_status, 'not_required'),
             coalesce(r.r_task_id, e.task_id), coalesce(r.r_order_id, e.order_id)) or e.source_missing_at is not null then
          update public.olo_exceptions set severity = v_sev, title = left(r.r_title, 200), summary = left(r.r_summary, 1000), affected_kg = round(r.r_affected_kg, 3),
            affected_count = r.r_affected_count, affected_unit = r.r_affected_unit, affected = coalesce(r.r_affected, '{}'::jsonb), approval_status = coalesce(r.r_approval_status, 'not_required'),
            task_id = coalesce(r.r_task_id, task_id), order_id = coalesce(r.r_order_id, order_id), production_job_id = coalesce(r.r_job_id, production_job_id),
            dispatch_id = coalesce(r.r_dispatch_id, dispatch_id), due_at = case when r.r_task_id is not null and r.r_due_at is not null then r.r_due_at else due_at end,
            source_missing_at = null
          where id = e.id;
          perform private.olo_ex_event(p_company, e.id, case when e.source_missing_at is not null then 'source_returned' else 'updated' end, r.r_summary,
            jsonb_build_object('severity', v_sev, 'affected', r.r_affected, 'approval_status', r.r_approval_status), null);
          if e.source_missing_at is not null then
            update public.notifications set resolved_at = clock_timestamp(), resolution = 'The source shows the condition again' , is_read = true
              where company_id = p_company and condition_key = 'olo-ex-missing:' || e.id and resolved_at is null;
          end if;
        end if;
      end if;
    elsif e.id is not null then
      update public.olo_exceptions set status = case when r.r_state = 'withdrawn' then 'withdrawn' else 'resolved' end, resolved_at = clock_timestamp(),
        resolution = left(coalesce(nullif(btrim(r.r_note), ''), 'Resolved by the records'), 600), resolution_evidence = coalesce(r.r_evidence, '{}'::jsonb),
        approval_status = coalesce(r.r_approval_status, approval_status), source_missing_at = null, order_id = coalesce(r.r_order_id, order_id),
        production_job_id = coalesce(r.r_job_id, production_job_id), dispatch_id = coalesce(r.r_dispatch_id, dispatch_id), task_id = coalesce(r.r_task_id, task_id)
      where id = e.id;
      perform private.olo_ex_event(p_company, e.id, case when r.r_state = 'withdrawn' then 'withdrawn' else 'resolved' end, r.r_note, coalesce(r.r_evidence, '{}'::jsonb), null);
      perform private.olo_ex_resolve_alerts(p_company, e.id, coalesce(r.r_note, 'Resolved'));
      if e.order_id is not null then
        perform private.olo_event(p_company, 'exception.' || case when r.r_state = 'withdrawn' then 'withdrawn' else 'resolved' end, e.order_id, e.production_job_id, e.owner_department,
          format('Exception %s %s: %s', e.exception_number, case when r.r_state = 'withdrawn' then 'withdrawn' else 'resolved' end, left(coalesce(r.r_note, ''), 300)),
          jsonb_build_object('exception_id', e.id, 'code', e.code), 'exception-closed:' || e.id);
      end if;
      v_n := v_n + 1;
    end if;
  end loop;

  -- An open record whose source no longer shows anything (the record left the window or was removed) stays open: it is
  -- flagged once and its owner is told. Only an explicit, reasoned closure ends it.
  for e in select * from public.olo_exceptions x where x.company_id = p_company and x.status in ('open','acknowledged') and x.source_missing_at is null
      and (p_codes is null or x.code = any(p_codes)) and not ((x.code || ':' || x.source_id::text) = any(v_seen)) for update loop
    update public.olo_exceptions set source_missing_at = clock_timestamp() where id = e.id;
    perform private.olo_ex_event(p_company, e.id, 'source_missing', 'The source record no longer shows this exception, but no resolution was recorded.', '{}'::jsonb, null);
    perform private.ap3_notify_roles(p_company, private.olo_uniq(private.olo_roles(p_company, e.owner_department, 0) || private.olo_roles(p_company, e.owner_department, 1)),
      'olo_exception', 'warning', format('Exception %s needs a check: %s', e.exception_number, left(e.title, 120)),
      'Its source record no longer shows the condition, but no resolution was recorded. Check the record; the factory manager, an admin or the owner closes it with a reason if it is truly resolved.',
      'olo_exception', e.id, '/orders/exceptions/' || e.id, 'olo-ex-missing:' || e.id, null);
  end loop;

  -- Escalation. Records carried by a workflow task follow the task; the others escalate here on the same stages.
  for e in select * from public.olo_exceptions x where x.company_id = p_company and x.status in ('open','acknowledged') and (p_codes is null or x.code = any(p_codes)) for update loop
    if e.task_id is not null then
      select * into v_task from public.tasks where id = e.task_id;
      if v_task.id is not null and v_task.workflow_key is not null then
        if coalesce(v_task.workflow_escalation_level, 0) > e.escalation_level then
          update public.olo_exceptions set escalation_level = v_task.workflow_escalation_level, escalated_at = coalesce(v_task.workflow_escalated_at, clock_timestamp()),
            due_at = coalesce(v_task.workflow_due_at, due_at) where id = e.id;
          perform private.olo_ex_event(p_company, e.id, 'escalated', format('Level %s, with its workflow task', v_task.workflow_escalation_level),
            jsonb_build_object('level', v_task.workflow_escalation_level, 'task_id', v_task.id), null);
        end if;
        continue;
      end if;
    end if;
    v_target := case
      when clock_timestamp() > e.due_at + make_interval(hours => s.action_sla_hours) then 3
      when clock_timestamp() > e.due_at then 2
      when e.acknowledged_at is null and clock_timestamp() > e.opened_at + make_interval(hours => s.ack_sla_hours) then 1
      else 0 end;
    continue when v_target <= e.escalation_level;
    v_roles := private.olo_roles(p_company, e.owner_department, v_target);
    update public.olo_exceptions set escalation_level = v_target, escalated_at = clock_timestamp(),
      severity = case when v_target >= 2 and severity in ('low','medium') then 'high' else severity end where id = e.id;
    perform private.olo_ex_event(p_company, e.id, 'escalated', case v_target when 1 then 'Not acknowledged within the agreed time' when 2 then 'Overdue' else 'Overdue beyond the escalation limit' end,
      jsonb_build_object('level', v_target, 'roles', to_jsonb(v_roles)), null);
    perform private.ap3_notify_roles(p_company, v_roles, 'olo_exception_escalation', case when v_target >= 2 then 'critical' else 'warning' end,
      format('Escalated (level %s): %s %s', v_target, e.exception_number, left(e.title, 120)),
      left(format('%s %s Owner department: %s.', case v_target when 1 then 'Not acknowledged within ' || s.ack_sla_hours || ' hours.' when 2 then 'Past its due time.'
        else 'Overdue by more than ' || s.action_sla_hours || ' hours.' end, e.summary, replace(e.owner_department, '_', ' ')), 1000),
      'olo_exception', e.id, '/orders/exceptions/' || e.id, 'olo-ex-esc:' || e.id || ':' || v_target, null);
  end loop;
  perform private.olo_ex_system(false);
  return v_n;
end;
$$;

create or replace function private.olo_evaluate_exceptions_now(p_company uuid, p_codes text[] default null) returns integer
language plpgsql security definer set search_path = public, private as $$
begin
  perform pg_advisory_xact_lock(hashtext('olo_exceptions:' || p_company::text));
  return private.olo_evaluate_exceptions(p_company, p_codes);
end;
$$;

-- ---------------------------------------------------------------------------------------------------------------
-- Directive test 6 (section 14 hard block): a commercially unapproved order cannot start production. The readiness
-- gate already failed for a credit hold, but the database did not refuse the start (the hold blocked draft release and
-- dispatch only), so a job released before the hold could still start. An approved exposure (authorised credit terms,
-- test 7) lets it start without an advance.
-- ---------------------------------------------------------------------------------------------------------------
create or replace function private.olo_p8_guard_commercial_start() returns trigger language plpgsql security definer set search_path = public, private as $$
declare v_number text;
begin
  if new.status = 'in_progress' and old.status is distinct from 'in_progress' and new.order_id is not null
     and exists (select 1 from public.order_credit_holds h where h.company_id = new.company_id and h.order_id = new.order_id and h.status in ('held','rejected')) then
    select order_number into v_number from public.orders where id = new.order_id;
    raise exception 'Production cannot start: order % is on a credit hold. Finance clears it, or an authorised approver approves the exposure, first.', coalesce(v_number, '-')
      using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger a_a_olo_p8_commercial_start before update of status on public.production_jobs for each row execute function private.olo_p8_guard_commercial_start();

-- ---------------------------------------------------------------------------------------------------------------
-- Alert matrix rows no module raised (section 41). Each alert names its record and resolves itself when the next
-- step is on record (resolution runs with the exception evaluation and the hourly job).
-- ---------------------------------------------------------------------------------------------------------------
create or replace function private.olo_p8_roles(p_company uuid, p_departments text[]) returns text[]
language sql stable security definer set search_path = public, private as $$
  select private.olo_uniq(coalesce((select array_agg(x) from unnest(p_departments) d cross join lateral unnest(private.olo_roles(p_company, d, 0)) x), '{}'))
$$;

create or replace function private.olo_p8_alert(p_company uuid, p_departments text[], p_type text, p_severity text, p_title text, p_body text, p_entity_type text, p_entity uuid,
  p_link text, p_condition text) returns integer
language plpgsql security definer set search_path = public, private as $$
begin
  return private.ap3_notify_roles(p_company, private.olo_p8_roles(p_company, p_departments), p_type, p_severity, p_title, p_body, p_entity_type, p_entity, p_link, p_condition, null);
exception when others then
  insert into public.olo_engine_errors(company_id, source, message) values (p_company, left('phase8:alert:' || p_type, 80), left(sqlerrm, 500));
  return 0;
end;
$$;

-- Quotation accepted → finance: monitor the PO and payment.
create or replace function private.olo_p8_after_quote() returns trigger language plpgsql security definer set search_path = public, private as $$
begin
  if new.status = 'customer_approved' and old.status is distinct from 'customer_approved' and new.deleted_at is null then
    perform private.olo_p8_alert(new.company_id, array['finance'], 'olo_quote_accepted', 'info', format('Quotation %s accepted by %s', coalesce(new.quote_number, '-'),
        coalesce(private.ap3_customer_name(new.customer_id), 'the customer')),
      format('The customer accepted quotation %s. Watch for the customer PO and any advance due under the payment terms (%s).', coalesce(new.quote_number, '-'),
        coalesce(nullif(btrim(new.payment_terms), ''), 'as quoted')), 'quote', new.id, '/quotes/' || new.id, 'olo-quote-accepted:' || new.id);
  elsif old.status = 'customer_approved' and new.status <> 'customer_approved' then
    update public.notifications set resolved_at = clock_timestamp(), resolution = 'Quotation ' || replace(new.status, '_', ' '), is_read = true, read_at = coalesce(read_at, now())
      where company_id = new.company_id and condition_key = 'olo-quote-accepted:' || new.id and resolved_at is null;
  end if;
  return null;
end;
$$;
create trigger zzz_olo_p8_quote_accepted after update of status on public.quotes for each row execute function private.olo_p8_after_quote();

-- Finance clearance completed → production planning: plan the order. Raised once per order when it is commercially
-- clear (confirmed without a credit hold, or its hold cleared or approved) and not yet planned.
create or replace function private.olo_p8_finance_clear(p_company uuid, p_order uuid) returns integer
language plpgsql security definer set search_path = public, private as $$
declare o public.orders;
begin
  select * into o from public.orders where id = p_order and company_id = p_company;
  if o.id is null or o.deleted_at is not null or o.opening_cutover_id is not null or o.current_stage in ('closed','cancelled','delivered','dispatched','payment_pending') then return 0; end if;
  if exists (select 1 from public.order_credit_holds h where h.company_id = p_company and h.order_id = p_order and h.status in ('held','rejected')) then return 0; end if;
  if exists (select 1 from public.production_plan_slots sl join public.production_jobs pj on pj.id = sl.production_job_id and pj.company_id = sl.company_id
      where sl.company_id = p_company and pj.order_id = p_order and sl.status in ('scheduled','released')) then return 0; end if;
  return private.olo_p8_alert(p_company, array['production_planning'], 'olo_finance_cleared', 'info', format('Order %s cleared by finance: plan production', o.order_number),
    format('Order %s of %s is commercially clear (no credit hold). Plan its jobs on a press.', o.order_number, coalesce(private.ap3_customer_name(o.customer_id), '-')),
    'order', o.id, '/production/order-book', 'olo-plan:' || o.id);
end;
$$;
create or replace function private.olo_p8_after_order_confirmed() returns trigger language plpgsql security definer set search_path = public, private as $$
begin
  perform private.olo_p8_finance_clear(new.company_id, new.id);
  return null;
exception when others then
  insert into public.olo_engine_errors(company_id, source, message) values (new.company_id, 'phase8:finance_clear', left(sqlerrm, 500));
  return null;
end;
$$;
-- Deferred and named after the credit check (zz_ap3_order_confirmed), so the hold it may raise is already there.
create constraint trigger zzz_olo_p8_order_confirmed after insert on public.orders deferrable initially deferred for each row execute function private.olo_p8_after_order_confirmed();
create or replace function private.olo_p8_after_credit_hold() returns trigger language plpgsql security definer set search_path = public, private as $$
begin
  if new.status in ('approved','cleared') and old.status is distinct from new.status then perform private.olo_p8_finance_clear(new.company_id, new.order_id); end if;
  return null;
exception when others then
  insert into public.olo_engine_errors(company_id, source, message) values (new.company_id, 'phase8:finance_clear', left(sqlerrm, 500));
  return null;
end;
$$;
create trigger zzz_olo_p8_credit_hold after update of status on public.order_credit_holds for each row execute function private.olo_p8_after_credit_hold();

-- Billet receipt available → billet team: inspect and allocate.
create or replace function private.olo_p8_after_billet_receipt() returns trigger language plpgsql security definer set search_path = public, private as $$
begin
  if tg_table_name = 'outsourced_billet_batches' then
    if new.status = 'received' and (tg_op = 'INSERT' or old.status is distinct from 'received') then
      perform private.olo_p8_alert(new.company_id, array['billet_inventory'], 'olo_billet_receipt', 'info', format('Billets received: %s', coalesce(new.batch_number, '-')),
        format('%s billet(s) of %s (%s kg) received from %s. Inspect them and allocate to the queue.', coalesce(new.billet_count, 0), coalesce(new.alloy, '-'), trim_scale(coalesce(new.weight_kg, 0)),
          coalesce((select v.vendor_name from public.vendors v where v.id = new.vendor_id), 'the supplier')),
        'outsourced_billet_batch', new.id, '/foundry/outsourced-billets', 'olo-billets:' || new.id);
    end if;
  elsif new.status = 'ready' and (tg_op = 'INSERT' or old.status is distinct from 'ready') then
    perform private.olo_p8_alert(new.company_id, array['billet_inventory'], 'olo_billet_receipt', 'info', format('Cast billets ready: %s', coalesce(new.batch_number, '-')),
      format('Foundry batch %s: %s billet(s) of %s ready. Inspect them and allocate to the queue.', coalesce(new.batch_number, '-'), coalesce(new.billet_count, 0), coalesce(new.alloy, '-')),
      'foundry_batch', new.id, '/foundry/billets', 'olo-billets:' || new.id);
  end if;
  return null;
exception when others then
  insert into public.olo_engine_errors(company_id, source, message) values (new.company_id, 'phase8:billet_receipt', left(sqlerrm, 500));
  return null;
end;
$$;
create trigger zzz_olo_p8_outsourced_receipt after insert or update of status on public.outsourced_billet_batches for each row execute function private.olo_p8_after_billet_receipt();
create trigger zzz_olo_p8_foundry_ready after insert or update of status on public.foundry_batches for each row execute function private.olo_p8_after_billet_receipt();

-- Custom die received → tool room and QA: inspect and trial. Die trial approved → production planning: release die.
create or replace function private.olo_p8_after_die() returns trigger language plpgsql security definer set search_path = public, private as $$
begin
  if new.die_status = 'received' and (tg_op = 'INSERT' or old.die_status is distinct from 'received') then
    perform private.olo_p8_alert(new.company_id, array['tool_room','quality'], 'olo_die_received', 'warning', format('Die %s received: inspect and trial', new.die_number),
      format('Die %s has been received. Inspect it (dimensions, hardness) and run the first trial before production.', new.die_number),
      'die', new.id, '/dies/' || new.id, 'olo-die-received:' || new.id);
  end if;
  return null;
exception when others then
  insert into public.olo_engine_errors(company_id, source, message) values (new.company_id, 'phase8:die_received', left(sqlerrm, 500));
  return null;
end;
$$;
create trigger zzz_olo_p8_die_received after insert or update of die_status on public.dies for each row execute function private.olo_p8_after_die();
create or replace function private.olo_p8_after_trial() returns trigger language plpgsql security definer set search_path = public, private as $$
declare v_die text;
begin
  if new.trial_result = 'pass' or (new.trial_result = 'conditional' and new.approved_by is not null) then
    if tg_op = 'UPDATE' and (old.trial_result, old.approved_by) is not distinct from (new.trial_result, new.approved_by) then return null; end if;
    select die_number into v_die from public.dies where id = new.die_id;
    perform private.olo_p8_alert(new.company_id, array['production_planning'], 'olo_die_trial_approved', 'info', format('Die %s trial approved: release the die', coalesce(v_die, '-')),
      format('The trial of die %s on %s is %s. Release the die and plan its jobs.', coalesce(v_die, '-'), coalesce(to_char(new.trial_date, 'DD Mon YYYY'), '-'), new.trial_result),
      'die', new.die_id, '/dies/' || new.die_id, 'olo-die-trial-ok:' || new.id);
    update public.notifications set resolved_at = clock_timestamp(), resolution = 'Trial recorded', is_read = true, read_at = coalesce(read_at, now())
      where company_id = new.company_id and condition_key = 'olo-die-received:' || new.die_id and resolved_at is null;
  elsif new.trial_result = 'fail' then
    update public.notifications set resolved_at = clock_timestamp(), resolution = 'Trial recorded', is_read = true, read_at = coalesce(read_at, now())
      where company_id = new.company_id and condition_key = 'olo-die-received:' || new.die_id and resolved_at is null;
  end if;
  return null;
exception when others then
  insert into public.olo_engine_errors(company_id, source, message) values (new.company_id, 'phase8:die_trial', left(sqlerrm, 500));
  return null;
end;
$$;
create trigger zzz_olo_p8_die_trial after insert or update of trial_result, approved_by on public.die_trials for each row execute function private.olo_p8_after_trial();

-- Packaging completed → dispatch, admin, finance, factory manager: prepare the shipment.
create or replace function private.olo_p8_after_packaging() returns trigger language plpgsql security definer set search_path = public, private as $$
declare v_order text;
begin
  if new.status = 'completed' and old.status is distinct from 'completed' then
    select order_number into v_order from public.orders where id = new.order_id;
    perform private.olo_p8_alert(new.company_id, array['dispatch','administration','finance','factory_management'], 'olo_packaging_completed', 'info',
      format('Packed: %s for order %s', coalesce(new.packaging_number, '-'), coalesce(v_order, '-')),
      format('Packaging job %s completed: %s pieces, %s kg for order %s. Prepare the shipment (dispatch), clearance and invoice (finance).', coalesce(new.packaging_number, '-'),
        coalesce(new.pieces, 0), trim_scale(coalesce(new.profile_weight_kg, 0)), coalesce(v_order, '-')),
      'packaging_job', new.id, '/packaging', 'olo-packed:' || new.id);
  end if;
  return null;
exception when others then
  insert into public.olo_engine_errors(company_id, source, message) values (new.company_id, 'phase8:packaging', left(sqlerrm, 500));
  return null;
end;
$$;
create trigger zzz_olo_p8_packaging_completed after update of status on public.packaging_jobs for each row execute function private.olo_p8_after_packaging();

-- Material dispatched → sales, finance and logistics: monitor delivery.
create or replace function private.olo_p8_after_dispatch() returns trigger language plpgsql security definer set search_path = public, private as $$
declare v_order text;
begin
  if new.actual_dispatched_at is not null and old.actual_dispatched_at is null then
    select order_number into v_order from public.orders where id = new.order_id;
    perform private.olo_p8_alert(new.company_id, array['sales','finance','dispatch'], 'olo_material_dispatched', 'info',
      format('Dispatched: %s for order %s', coalesce(new.dispatch_number, '-'), coalesce(v_order, '-')),
      format('Dispatch %s left the gate: %s bundle(s), %s kg, vehicle %s, transporter %s. Monitor the delivery.', coalesce(new.dispatch_number, '-'), coalesce(new.number_of_bundles, 0),
        trim_scale(coalesce(new.total_weight_kg, 0)), coalesce(new.vehicle_number, '-'), coalesce(new.transporter_name, '-')),
      'dispatch', new.id, '/dispatches/deliveries/' || new.id, 'olo-dispatched:' || new.id);
  elsif new.delivery_status in ('delivered','returned') and old.delivery_status is distinct from new.delivery_status then
    update public.notifications set resolved_at = clock_timestamp(), resolution = 'Dispatch ' || new.delivery_status, is_read = true, read_at = coalesce(read_at, now())
      where company_id = new.company_id and condition_key = 'olo-dispatched:' || new.id and resolved_at is null;
  end if;
  return null;
exception when others then
  insert into public.olo_engine_errors(company_id, source, message) values (new.company_id, 'phase8:dispatched', left(sqlerrm, 500));
  return null;
end;
$$;
create trigger zzz_olo_p8_dispatched after update of actual_dispatched_at, delivery_status on public.dispatches for each row execute function private.olo_p8_after_dispatch();

-- Alerts raised by time (follow-up overdue) and alerts whose next step is now on record.
create or replace function private.olo_p8_resolve_matrix_alerts(p_company uuid) returns integer
language plpgsql security definer set search_path = public, private as $$
declare v_n integer := 0; v integer; r record;
begin
  -- Follow-up overdue → sales and the sales supervisor: record the outcome. Quotation follow-up tasks (AP-071) carry no
  -- escalation unless a turnaround target is configured, so an overdue one would otherwise reach nobody.
  for r in select t.id, t.title, t.related_entity_id, t.due_date, t.assigned_to from public.tasks t
      where t.company_id = p_company and t.task_type = 'quote_followup' and t.status in ('open','in_progress') and t.due_date < private.ist_today()
        and t.created_at > now() - interval '60 days' loop
    v_n := v_n + private.olo_p8_alert(p_company, array['sales'], 'olo_followup_overdue', 'warning', left('Follow-up overdue: ' || r.title, 200),
      format('The follow-up was due on %s and is still open (assigned to %s). Call or message the customer and record the outcome on the quotation.',
        to_char(r.due_date, 'DD Mon YYYY'), coalesce((select u.full_name from public.app_users u where u.id = r.assigned_to), 'nobody')),
      'task', r.id, '/quotes/' || r.related_entity_id, 'olo-followup-overdue:' || r.id);
  end loop;
  update public.notifications n set resolved_at = clock_timestamp(), resolution = 'Follow-up recorded', is_read = true, read_at = coalesce(n.read_at, now())
  where n.company_id = p_company and n.resolved_at is null and n.condition_key like 'olo-followup-overdue:%'
    and not exists (select 1 from public.tasks t where t.id = n.related_entity_id and t.status in ('open','in_progress'));
  get diagnostics v = row_count; v_n := v_n + v;
  update public.notifications n set resolved_at = clock_timestamp(), resolution = 'Production is planned', is_read = true, read_at = coalesce(n.read_at, now())
  where n.company_id = p_company and n.resolved_at is null and n.condition_key like 'olo-plan:%'
    and (exists (select 1 from public.production_plan_slots sl join public.production_jobs pj on pj.id = sl.production_job_id where sl.company_id = p_company
           and pj.order_id = n.related_entity_id and sl.status in ('scheduled','released'))
      or exists (select 1 from public.orders o where o.id = n.related_entity_id and o.current_stage in ('closed','cancelled')));
  get diagnostics v = row_count; v_n := v_n + v;
  update public.notifications n set resolved_at = clock_timestamp(), resolution = 'Billets inspected and allocated', is_read = true, read_at = coalesce(n.read_at, now())
  where n.company_id = p_company and n.resolved_at is null and n.condition_key like 'olo-billets:%'
    and not exists (select 1 from public.foundry_billets b where b.company_id = p_company and b.status = 'cast'
      and (b.foundry_batch_id = n.related_entity_id or b.outsourced_batch_id = n.related_entity_id));
  get diagnostics v = row_count; v_n := v_n + v;
  update public.notifications n set resolved_at = clock_timestamp(), resolution = 'The die is released to production', is_read = true, read_at = coalesce(n.read_at, now())
  where n.company_id = p_company and n.resolved_at is null and n.condition_key like 'olo-die-trial-ok:%'
    and exists (select 1 from public.dies d where d.id = n.related_entity_id and d.die_status in ('active','approved'));
  get diagnostics v = row_count; v_n := v_n + v;
  update public.notifications n set resolved_at = clock_timestamp(), resolution = 'Material dispatched', is_read = true, read_at = coalesce(n.read_at, now())
  where n.company_id = p_company and n.resolved_at is null and n.condition_key like 'olo-packed:%'
    and exists (select 1 from public.packaging_jobs pk join public.dispatches d on d.order_id = pk.order_id and d.company_id = pk.company_id
      where pk.id = n.related_entity_id and d.actual_dispatched_at is not null and d.actual_dispatched_at >= pk.updated_at);
  get diagnostics v = row_count; v_n := v_n + v;
  return v_n;
end;
$$;

-- ---------------------------------------------------------------------------------------------------------------
-- Event-driven evaluation (failures logged, never blocking). Each source table evaluates only its own exception codes.
-- ---------------------------------------------------------------------------------------------------------------
create or replace function private.olo_p8_after_change() returns trigger language plpgsql security definer set search_path = public, private as $$
declare c record; v_codes text[] := tg_argv::text[];
begin
  if coalesce(current_setting('olo.p8', true), '') = 'running' then return null; end if;
  perform set_config('olo.p8', 'running', true);
  for c in select id from public.companies order by created_at loop
    begin
      perform private.olo_evaluate_exceptions(c.id, v_codes);
    exception when others then
      insert into public.olo_engine_errors(company_id, source, message) values (c.id, left(tg_table_name || ':phase8', 80), left(sqlerrm, 500));
    end;
  end loop;
  perform set_config('olo.p8', '', true);
  return null;
end;
$$;
-- Workflow tasks: only changes of the five task kinds that carry an exception evaluate.
create or replace function private.olo_p8_after_task_change() returns trigger language plpgsql security definer set search_path = public, private as $$
begin
  if not exists (select 1 from p8_changed x where x.workflow_kind in ('dispatch_clearance','billet_shortage','reproduction','delivery_discrepancy','payment_followup',
      'containment','priority_approval','remelt_approval','remelt_receipt')) then
    return null;
  end if;
  if coalesce(current_setting('olo.p8', true), '') = 'running' then return null; end if;
  perform set_config('olo.p8', 'running', true);
  begin
    perform private.olo_evaluate_exceptions(c.id, array['advance_payment_delay','billet_shortage','partial_qc_acceptance','partial_customer_delivery','overdue_customer_payment',
        'first_qc_failure','final_qc_failure','queue_reprioritization','remelt_approval'])
      from (select distinct x.company_id id from p8_changed x where x.workflow_key is not null) c;
  exception when others then
    insert into public.olo_engine_errors(company_id, source, message) values ((select company_id from p8_changed limit 1), 'tasks:phase8', left(sqlerrm, 500));
  end;
  perform set_config('olo.p8', '', true);
  return null;
end;
$$;
create trigger zzzz_olo_p8_tasks_insert after insert on public.tasks referencing new table as p8_changed for each statement execute function private.olo_p8_after_task_change();
create trigger zzzz_olo_p8_tasks_update after update on public.tasks referencing new table as p8_changed for each statement execute function private.olo_p8_after_task_change();

create trigger zzzz_olo_p8_po_intakes after insert or update on public.po_intakes for each statement execute function private.olo_p8_after_change('po_mismatch');
create trigger zzzz_olo_p8_po_intake_lines after insert or update on public.po_intake_lines for each statement execute function private.olo_p8_after_change('po_mismatch');
create trigger zzzz_olo_p8_credit_holds after insert or update on public.order_credit_holds for each statement execute function private.olo_p8_after_change('credit_hold');
create trigger zzzz_olo_p8_billets after update of status, allocation_requirement_id, production_job_id on public.foundry_billets for each statement execute function private.olo_p8_after_change('incorrect_billet_alloy');
create trigger zzzz_olo_p8_incoming after insert or update on public.incoming_dispositions for each statement execute function private.olo_p8_after_change('billet_qa_rejection');
create trigger zzzz_olo_p8_certificates after insert or update on public.billet_certificates for each statement execute function private.olo_p8_after_change('billet_qa_rejection');
create trigger zzzz_olo_p8_receipt_lines after insert on public.purchase_receipt_lines for each statement execute function private.olo_p8_after_change('external_billet_supplier_delay');
create trigger zzzz_olo_p8_commitments after insert or update on public.supplier_commitments for each statement execute function private.olo_p8_after_change('external_billet_supplier_delay');
create trigger zzzz_olo_p8_priority after insert or update on public.priority_change_requests for each statement execute function private.olo_p8_after_change('queue_reprioritization');
create trigger zzzz_olo_p8_slots after insert or update on public.production_plan_slots for each statement execute function private.olo_p8_after_change('die_not_available', 'production_delay', 'customer_cancellation');
create trigger zzzz_olo_p8_dies after update of die_status on public.dies for each statement execute function private.olo_p8_after_change('die_not_available', 'die_maintenance_required', 'custom_die_trial_failure');
create trigger zzzz_olo_p8_die_bookings after insert or update on public.die_service_bookings for each statement execute function private.olo_p8_after_change('die_maintenance_required');
create trigger zzzz_olo_p8_die_trials after insert or update on public.die_trials for each statement execute function private.olo_p8_after_change('custom_die_trial_failure');
create trigger zzzz_olo_p8_breakdowns after insert or update on public.breakdown_logs for each statement execute function private.olo_p8_after_change('press_breakdown');
create trigger zzzz_olo_p8_holds after insert or update on public.production_job_holds for each statement execute function private.olo_p8_after_change('press_breakdown');
create trigger zzzz_olo_p8_jobs after update of status, die_id, machine_id on public.production_jobs for each statement execute function private.olo_p8_after_change('die_not_available', 'production_delay', 'customer_cancellation', 'order_short_closure');
create trigger zzzz_olo_p8_containments after insert or update on public.quality_containments for each statement execute function private.olo_p8_after_change('first_qc_failure', 'final_qc_failure');
create trigger zzzz_olo_p8_treatment after update of status on public.treatment_batches for each statement execute function private.olo_p8_after_change('ageing_cycle_deviation');
create trigger zzzz_olo_p8_final_qc after insert on public.final_qc_records for each statement execute function private.olo_p8_after_change('final_qc_failure');
create trigger zzzz_olo_p8_dispositions_md after insert or update on public.material_dispositions for each statement execute function private.olo_p8_after_change('final_qc_failure');
create trigger zzzz_olo_p8_inspections after insert or update of status on public.quality_inspections for each statement execute function private.olo_p8_after_change('rework_reinspection');
create trigger zzzz_olo_p8_rework after insert on public.quality_rework_resolutions for each statement execute function private.olo_p8_after_change('rework_reinspection');
create trigger zzzz_olo_p8_remelt after insert or update on public.remelt_approvals for each statement execute function private.olo_p8_after_change('remelt_approval');
create trigger zzzz_olo_p8_packaging_materials after update of current_stock on public.packaging_materials for each statement execute function private.olo_p8_after_change('packaging_shortage');
create trigger zzzz_olo_p8_packaging_job_materials after insert or update on public.packaging_job_materials for each statement execute function private.olo_p8_after_change('packaging_shortage');
create trigger zzzz_olo_p8_count_lines after insert or update on public.cycle_count_lines for each statement execute function private.olo_p8_after_change('inventory_discrepancy');
create trigger zzzz_olo_p8_adjustments after insert or update on public.stock_adjustment_requests for each statement execute function private.olo_p8_after_change('inventory_discrepancy');
create trigger zzzz_olo_p8_fg_bundles after insert or update on public.fg_transfer_bundles for each statement execute function private.olo_p8_after_change('inventory_discrepancy');
create trigger zzzz_olo_p8_gate_exits after insert on public.dispatch_gate_exits for each statement execute function private.olo_p8_after_change('dispatch_documentation_issue');
create trigger zzzz_olo_p8_dispatches after update of delivery_status, eway_bill_number, lr_number, actual_dispatched_at on public.dispatches for each statement
  execute function private.olo_p8_after_change('dispatch_documentation_issue', 'transport_delay', 'transit_damage', 'customer_material_rejection', 'customer_cancellation', 'order_short_closure');
create trigger zzzz_olo_p8_tracking after insert on public.dispatch_tracking_updates for each statement execute function private.olo_p8_after_change('transport_delay');
create trigger zzzz_olo_p8_delivery_receipts after insert or update on public.delivery_receipts for each statement execute function private.olo_p8_after_change('transit_damage');
create trigger zzzz_olo_p8_delivery_dispositions after insert or update on public.delivery_dispositions for each statement execute function private.olo_p8_after_change('transit_damage', 'customer_material_rejection');
create trigger zzzz_olo_p8_complaints after insert or update on public.customer_complaints for each statement execute function private.olo_p8_after_change('customer_material_rejection');
create trigger zzzz_olo_p8_orders after update of current_stage on public.orders for each statement execute function private.olo_p8_after_change('customer_cancellation', 'order_short_closure', 'credit_hold');
create trigger zzzz_olo_p8_packaging_jobs after insert or update of status on public.packaging_jobs for each statement execute function private.olo_p8_after_change('customer_cancellation', 'packaging_shortage');
create trigger zzzz_olo_p8_change_proposals after insert or update on public.order_change_proposals for each statement execute function private.olo_p8_after_change('drawing_quantity_revision');
create trigger zzzz_olo_p8_short_closures after insert on public.order_delivery_short_closures for each statement execute function private.olo_p8_after_change('order_short_closure');
create trigger zzzz_olo_p8_invoices after update of status, amount_paid, credited_amount on public.invoices for each statement execute function private.olo_p8_after_change('customer_cancellation');

-- The hourly job: every code, the matrix alerts and escalation.
alter function private.olo_run_all(uuid, text) rename to olo_run_all_p7;
create or replace function private.olo_run_all(p_company uuid, p_source text) returns jsonb
language plpgsql security definer set search_path = public, private as $$
declare v jsonb := private.olo_run_all_p7(p_company, p_source); v_ex integer; v_alerts integer;
begin
  perform set_config('olo.p8', 'running', true);
  v_ex := private.olo_evaluate_exceptions(p_company, null);
  v_alerts := private.olo_p8_resolve_matrix_alerts(p_company);
  perform set_config('olo.p8', '', true);
  return v || jsonb_build_object('exceptions_changed', v_ex, 'matrix_alerts_resolved', v_alerts);
end;
$$;

-- ---------------------------------------------------------------------------------------------------------------
-- Closure: open exceptions of an order are closure items (carriable past operational closure, never past final).
-- Items already listed by the closure review are not repeated.
-- ---------------------------------------------------------------------------------------------------------------
-- Register items carried past operational closure use the key register:<exception id>.
alter table public.order_closure_carries drop constraint if exists order_closure_carries_item_key_check;
alter table public.order_closure_carries add constraint order_closure_carries_item_key_check check (item_key ~ '^(return|exception|change|complaint|register):[0-9a-f-]{36}$');
alter function private.closure_readiness(uuid, uuid, text) rename to closure_readiness_p7;
create or replace function private.closure_readiness(p_company uuid, p_order uuid, p_kind text) returns jsonb
language plpgsql stable security definer set search_path = public, private as $$
declare v jsonb := private.closure_readiness_p7(p_company, p_order, p_kind); v_final boolean := p_kind = 'final'; v_add jsonb; v_items jsonb;
begin
  if v is null then return v; end if;
  select coalesce(jsonb_agg(jsonb_build_object('key', 'register:' || e.id, 'domain', 'exceptions', 'owner', e.owner_department, 'href', '/orders/exceptions/' || e.id,
      'label', format('Exception %s open: %s', e.exception_number, e.title), 'detail', left(e.summary, 300), 'quantity_kg', e.affected_kg,
      'blocking', case when cc.id is not null then v_final else true end, 'carriable', true, 'carried', cc.id is not null, 'carry_reason', cc.reason) order by e.opened_at), '[]'::jsonb)
    into v_add
  from public.olo_exceptions e
  left join public.order_closure_carries cc on cc.company_id = p_company and cc.order_id = p_order and cc.item_key = 'register:' || e.id and cc.withdrawn_at is null
  where e.company_id = p_company and e.order_id = p_order and e.status in ('open','acknowledged')
    and e.source_type not in ('task','customer_complaint','quality_containment','credit_hold') and e.code not in ('order_short_closure','credit_hold')
    -- Damaged and refused bundles are already closure items of their own (the November closure review lists each
    -- unresolved delivery disposition, carriable with a reason); the register does not list them a second time.
    and e.code not in ('transit_damage','customer_material_rejection');
  v_items := coalesce(v -> 'items', '[]'::jsonb) || v_add;
  return v || jsonb_build_object('items', v_items, 'blocking', (select count(*) from jsonb_array_elements(v_items) x where (x ->> 'blocking')::boolean));
end;
$$;

-- The closure guard reads the register; a closure first brings the order's exceptions up to date (waiting for any
-- evaluation in progress), so a record whose resolution was just recorded never blocks it.
create or replace function private.olo_p8_before_closure() returns trigger language plpgsql security definer set search_path = public, private as $$
begin
  if new.status = 'closed' and (tg_op = 'INSERT' or old.status is distinct from 'closed') then
    perform set_config('olo.p8', 'running', true);
    perform private.olo_evaluate_exceptions_now(new.company_id, null);
    perform set_config('olo.p8', '', true);
  end if;
  return new;
end;
$$;
create trigger a_olo_p8_refresh_exceptions before insert or update of status on public.order_closures for each row execute function private.olo_p8_before_closure();

-- ---------------------------------------------------------------------------------------------------------------
-- Order lifecycle: open exceptions of the order and an exceptions domain.
-- ---------------------------------------------------------------------------------------------------------------
alter function private.olo_order_core(uuid, uuid, boolean, boolean) rename to olo_order_core_p7;
create or replace function private.olo_order_core(p_company uuid, p_order uuid, p_finance boolean, p_with_gates boolean) returns jsonb
language plpgsql stable security definer set search_path = public, private as $$
declare v jsonb := private.olo_order_core_p7(p_company, p_order, p_finance, p_with_gates); v_ex jsonb; v_open integer; v_crit integer;
begin
  if v is null then return v; end if;
  select coalesce(jsonb_agg(jsonb_build_object('id', e.id, 'exception_number', e.exception_number, 'code', e.code, 'type', t.title, 'title', e.title, 'severity', e.severity,
      'status', e.status, 'owner_department', e.owner_department, 'due_at', e.due_at, 'escalation_level', e.escalation_level, 'source_missing', e.source_missing_at is not null)
      order by case e.severity when 'critical' then 0 when 'high' then 1 when 'medium' then 2 else 3 end, e.opened_at), '[]'::jsonb),
    count(*), count(*) filter (where e.severity = 'critical')
    into v_ex, v_open, v_crit
  from public.olo_exceptions e join public.olo_exception_types t on t.code = e.code
  where e.company_id = p_company and e.order_id = p_order and e.status in ('open','acknowledged');
  v := jsonb_set(v, '{domains}', coalesce(v -> 'domains', '[]'::jsonb) || jsonb_build_array(jsonb_build_object('key', 'exceptions', 'label', 'Exceptions',
    'status', case when v_open = 0 then 'none' when v_crit > 0 then 'critical' else 'open' end,
    'detail', case when v_open = 0 then 'No open exception' else format('%s open (%s critical): %s', v_open, v_crit, v_ex -> 0 ->> 'title') end)));
  return v || jsonb_build_object('exceptions', v_ex);
end;
$$;

-- ---------------------------------------------------------------------------------------------------------------
-- Command: catalogue, board, list, get, acknowledge, note, close an unverified record, refresh.
-- ---------------------------------------------------------------------------------------------------------------
create or replace function private.olo_ex_source_link(p_type text, p_id uuid, p_order uuid, p_job uuid, p_dispatch uuid, p_code text) returns text
language sql immutable set search_path = public, private as $$
  select case p_type
    when 'quality_containment' then '/quality/containment/' || p_id
    when 'customer_complaint' then '/quality/complaints/' || p_id
    when 'final_qc_record' then '/quality/final-qc/' || p_job
    when 'quality_inspection' then '/quality/' || p_id
    when 'remelt_approval' then '/foundry/remelt'
    when 'treatment_batch' then '/tasks/specialist/treatment/' || p_id
    when 'credit_hold' then '/orders/credit'
    when 'priority_request' then '/orders/priority-requests'
    when 'die' then '/dies/' || p_id
    when 'die_service_booking' then '/dies'
    when 'production_job' then '/production/' || p_id
    when 'production_hold' then '/production/' || p_job
    when 'breakdown_log' then '/maintenance'
    when 'packaging_material' then '/packaging/materials'
    when 'fg_transfer_bundle' then '/packaging/fg-transfers'
    when 'dispatch' then case when p_code in ('transport_delay','transit_damage','customer_material_rejection') then '/dispatches/deliveries/' || p_id else '/dispatches/' || p_id end
    when 'order' then '/orders/' || p_id || '/lifecycle'
    when 'order_change' then '/tasks/changes'
    when 'task' then case p_code when 'advance_payment_delay' then '/dispatches/clearance/' || p_dispatch when 'overdue_customer_payment' then '/payments/follow-up'
      when 'partial_customer_delivery' then '/dispatches/deliveries/' || p_dispatch else '/tasks/orchestration' end
    when 'purchase_order' then '/purchases'
    when 'receipt_line' then '/purchases'
    when 'billet_certificate' then '/quality/certificates'
    when 'billet_requirement' then '/production/material-plan'
    when 'po_intake' then '/tasks/commercial'
    when 'cycle_count_line' then '/inventory'
    when 'stock_adjustment' then '/inventory'
    else coalesce('/orders/' || p_order || '/lifecycle', '/orders/exceptions') end
$$;

create or replace function private.olo_ex_json(p_company uuid, p_id uuid) returns jsonb
language sql stable security definer set search_path = public, private as $$
  select jsonb_build_object('id', e.id, 'exception_number', e.exception_number, 'code', e.code, 'type', t.title, 'family', t.family, 'seq', t.seq,
    'status', e.status, 'severity', e.severity, 'owner_department', e.owner_department, 'title', e.title, 'summary', e.summary,
    'affected_kg', e.affected_kg, 'affected_count', e.affected_count, 'affected_unit', e.affected_unit, 'affected', e.affected,
    'action_plan', e.action_plan, 'approval', e.approval, 'approval_status', e.approval_status, 'due_at', e.due_at, 'overdue', e.status in ('open','acknowledged') and e.due_at < now(),
    'escalation_level', e.escalation_level, 'escalated_at', e.escalated_at, 'acknowledged_at', e.acknowledged_at,
    'acknowledged_by_name', (select u.full_name from public.app_users u where u.id = e.acknowledged_by), 'source_missing_at', e.source_missing_at,
    'opened_at', e.opened_at, 'resolved_at', e.resolved_at, 'resolution', e.resolution, 'resolved_by_name', (select u.full_name from public.app_users u where u.id = e.resolved_by),
    'source_type', e.source_type, 'source_id', e.source_id, 'cycle', e.cycle, 'task_id', e.task_id,
    'order_id', e.order_id, 'order_number', (select o.order_number from public.orders o where o.id = e.order_id),
    'production_job_id', e.production_job_id, 'job_number', (select pj.job_number from public.production_jobs pj where pj.id = e.production_job_id),
    'dispatch_id', e.dispatch_id, 'dispatch_number', (select d.dispatch_number from public.dispatches d where d.id = e.dispatch_id),
    'source_link', private.olo_ex_source_link(e.source_type, e.source_id, e.order_id, e.production_job_id, e.dispatch_id, e.code))
  from public.olo_exceptions e join public.olo_exception_types t on t.code = e.code where e.id = p_id and e.company_id = p_company
$$;


create or replace function private.olo_ex_can_act(p_company uuid, p_role text, p_department text) returns boolean
language sql stable security definer set search_path = public, private as $$
  select p_role in ('owner','admin','factory_manager') or p_role = any(private.olo_roles(p_company, p_department, 0)) or p_role = any(private.olo_roles(p_company, p_department, 1))
$$;

create or replace function public.exception_register_command(p_command text, p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = public, private as $$
#variable_conflict use_column
declare v_p jsonb := coalesce(p_payload, '{}'::jsonb); a jsonb; v_company uuid; v_actor uuid; v_role text; v_page integer; v_search text; v_dir text; v_sort text; v_view text;
  v_total integer; v_rows jsonb; e public.olo_exceptions; v_note text; v_id uuid; v_code text; v_sev text; v_dept text; v_order uuid;
begin
  if p_command is null or jsonb_typeof(v_p) is distinct from 'object' then raise exception 'Invalid exception request' using errcode = '22023'; end if;
  a := private.olo_actor(private.olo_reader_roles());
  v_company := (a ->> 'company')::uuid; v_actor := (a ->> 'actor')::uuid; v_role := a ->> 'role';

  if p_command = 'catalogue' then
    return jsonb_build_object('types', (select jsonb_agg(to_jsonb(t) order by t.seq) from public.olo_exception_types t));

  elsif p_command = 'board' then
    if v_p - array['department'] <> '{}'::jsonb then raise exception 'Invalid exception request' using errcode = '22023'; end if;
    v_dept := nullif(btrim(coalesce(v_p ->> 'department', '')), '');
    if v_dept is not null and not (v_dept = any(private.olo_departments())) then raise exception 'Invalid department' using errcode = '22023'; end if;
    return jsonb_build_object(
      'counts', (select jsonb_build_object('open', count(*) filter (where e.status in ('open','acknowledged')),
          'critical', count(*) filter (where e.status in ('open','acknowledged') and e.severity = 'critical'),
          'high', count(*) filter (where e.status in ('open','acknowledged') and e.severity = 'high'),
          'medium', count(*) filter (where e.status in ('open','acknowledged') and e.severity = 'medium'),
          'low', count(*) filter (where e.status in ('open','acknowledged') and e.severity = 'low'),
          'overdue', count(*) filter (where e.status in ('open','acknowledged') and e.due_at < now()),
          'escalated', count(*) filter (where e.status in ('open','acknowledged') and e.escalation_level > 0),
          'unacknowledged', count(*) filter (where e.status = 'open'),
          'needs_check', count(*) filter (where e.status in ('open','acknowledged') and e.source_missing_at is not null),
          'resolved_7d', count(*) filter (where e.status in ('resolved','withdrawn') and e.resolved_at > now() - interval '7 days'))
        from public.olo_exceptions e where e.company_id = v_company and (v_dept is null or e.owner_department = v_dept)),
      'groups', jsonb_build_object(
        'critical', private.olo_ex_group(v_company, v_dept, 'critical'), 'high', private.olo_ex_group(v_company, v_dept, 'high'),
        'medium', private.olo_ex_group(v_company, v_dept, 'medium'), 'low', private.olo_ex_group(v_company, v_dept, 'low')),
      'departments', (select coalesce(jsonb_object_agg(x.owner_department, x.n), '{}'::jsonb) from (select e.owner_department, count(*) n from public.olo_exceptions e
          where e.company_id = v_company and e.status in ('open','acknowledged') group by e.owner_department) x),
      'can_refresh', v_role in ('owner','admin','factory_manager','production_manager'));

  elsif p_command = 'list' then
    if v_p - array['view','page','search','sort','direction','code','severity','department','order_id'] <> '{}'::jsonb then raise exception 'Invalid exception request' using errcode = '22023'; end if;
    v_page := private.olo_p7_page(v_p); v_search := private.olo_p7_search(v_p); v_dir := private.olo_p7_dir(v_p);
    v_view := coalesce(v_p ->> 'view', 'open'); v_sort := coalesce(v_p ->> 'sort', 'opened_at');
    v_code := nullif(btrim(coalesce(v_p ->> 'code', '')), ''); v_sev := nullif(btrim(coalesce(v_p ->> 'severity', '')), ''); v_dept := nullif(btrim(coalesce(v_p ->> 'department', '')), '');
    v_order := private.olo_p7_uuid(v_p, 'order_id', 'order', false);
    if v_view not in ('open','overdue','escalated','needs_check','closed','all') then raise exception 'Invalid exception view' using errcode = '22023'; end if;
    if v_sort not in ('opened_at','due_at','severity','exception_number','affected_kg') then raise exception 'Invalid exception sort' using errcode = '22023'; end if;
    if v_code is not null and not exists (select 1 from public.olo_exception_types t where t.code = v_code) then raise exception 'Invalid exception type' using errcode = '22023'; end if;
    if v_sev is not null and v_sev not in ('low','medium','high','critical') then raise exception 'Invalid severity' using errcode = '22023'; end if;
    if v_dept is not null and not (v_dept = any(private.olo_departments())) then raise exception 'Invalid department' using errcode = '22023'; end if;
    with f as (
      select e.* from public.olo_exceptions e left join public.orders o on o.id = e.order_id
      where e.company_id = v_company
        and case v_view when 'open' then e.status in ('open','acknowledged') when 'overdue' then e.status in ('open','acknowledged') and e.due_at < now()
          when 'escalated' then e.status in ('open','acknowledged') and e.escalation_level > 0 when 'needs_check' then e.status in ('open','acknowledged') and e.source_missing_at is not null
          when 'closed' then e.status in ('resolved','withdrawn') else true end
        and (v_code is null or e.code = v_code) and (v_sev is null or e.severity = v_sev) and (v_dept is null or e.owner_department = v_dept) and (v_order is null or e.order_id = v_order)
        and (v_search = '' or lower(e.exception_number) like '%' || v_search || '%' or lower(e.title) like '%' || v_search || '%' or lower(e.summary) like '%' || v_search || '%'
          or lower(coalesce(o.order_number, '')) like '%' || v_search || '%')
    )
    select count(*)::integer, coalesce((select jsonb_agg(private.olo_ex_json(v_company, x.id) order by x.rn) from (
        select f2.id, row_number() over (order by
          case when v_dir = 'asc' then case v_sort when 'opened_at' then extract(epoch from f2.opened_at) when 'due_at' then extract(epoch from f2.due_at)
            when 'severity' then case f2.severity when 'critical' then 4 when 'high' then 3 when 'medium' then 2 else 1 end when 'affected_kg' then coalesce(f2.affected_kg, 0) end end asc nulls last,
          case when v_dir = 'desc' then case v_sort when 'opened_at' then extract(epoch from f2.opened_at) when 'due_at' then extract(epoch from f2.due_at)
            when 'severity' then case f2.severity when 'critical' then 4 when 'high' then 3 when 'medium' then 2 else 1 end when 'affected_kg' then coalesce(f2.affected_kg, 0) end end desc nulls last,
          case when v_sort = 'exception_number' and v_dir = 'asc' then f2.exception_number end asc,
          case when v_sort = 'exception_number' and v_dir = 'desc' then f2.exception_number end desc, f2.opened_at desc, f2.id) rn
        from f f2 order by rn offset (v_page - 1) * 10 limit 10) x), '[]'::jsonb)
      into v_total, v_rows from f;
    return jsonb_build_object('total', v_total, 'page', v_page, 'page_size', 10, 'rows', v_rows);

  elsif p_command = 'get' then
    if v_p - array['id'] <> '{}'::jsonb then raise exception 'Invalid exception request' using errcode = '22023'; end if;
    v_id := private.olo_p7_uuid(v_p, 'id', 'exception');
    select * into e from public.olo_exceptions where id = v_id and company_id = v_company;
    if e.id is null then raise exception 'Exception not found' using errcode = 'P0002'; end if;
    return private.olo_ex_json(v_company, e.id) || jsonb_build_object(
      'catalogue', (select to_jsonb(t) from public.olo_exception_types t where t.code = e.code),
      'events', (select coalesce(jsonb_agg(jsonb_build_object('action', ev.action, 'note', ev.note, 'facts', ev.facts, 'created_at', ev.created_at,
          'actor_name', coalesce(u.full_name, 'Order lifecycle engine')) order by ev.created_at desc, ev.id desc), '[]'::jsonb)
        from public.olo_exception_events ev left join public.app_users u on u.id = ev.actor_id where ev.exception_id = e.id),
      'history', (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'exception_number', x.exception_number, 'cycle', x.cycle, 'status', x.status, 'opened_at', x.opened_at,
          'resolved_at', x.resolved_at) order by x.cycle desc), '[]'::jsonb) from public.olo_exceptions x where x.company_id = v_company and x.code = e.code and x.source_id = e.source_id and x.id <> e.id),
      'can_acknowledge', e.status = 'open' and private.olo_ex_can_act(v_company, v_role, e.owner_department),
      'can_note', e.status in ('open','acknowledged') and private.olo_ex_can_act(v_company, v_role, e.owner_department),
      'can_close_unverified', e.status in ('open','acknowledged') and e.source_missing_at is not null and v_role in ('owner','admin','factory_manager'));

  elsif p_command in ('acknowledge','note','close_unverified') then
    if v_p - array['id','note'] <> '{}'::jsonb then raise exception 'Invalid exception request' using errcode = '22023'; end if;
    v_id := private.olo_p7_uuid(v_p, 'id', 'exception');
    v_note := private.olo_p7_text(v_p, 'note', case p_command when 'close_unverified' then 20 else 5 end, 1000, 'Note', p_command <> 'acknowledge');
    perform pg_advisory_xact_lock(hashtext('olo_exceptions:' || v_company::text));
    select * into e from public.olo_exceptions where id = v_id and company_id = v_company for update;
    if e.id is null then raise exception 'Exception not found' using errcode = 'P0002'; end if;
    if e.status not in ('open','acknowledged') then raise exception 'This exception is already %', e.status using errcode = '23514'; end if;
    perform private.olo_ex_system(true);
    if p_command = 'acknowledge' then
      if not private.olo_ex_can_act(v_company, v_role, e.owner_department) then raise exception 'Only the owning department, its supervisor or factory management acknowledge this exception' using errcode = '42501'; end if;
      if e.status = 'acknowledged' then perform private.olo_ex_system(false); return private.olo_ex_json(v_company, e.id) || jsonb_build_object('replayed', true); end if;
      update public.olo_exceptions set status = 'acknowledged', acknowledged_at = clock_timestamp(), acknowledged_by = v_actor where id = e.id;
      perform private.olo_ex_event(v_company, e.id, 'acknowledged', v_note, '{}'::jsonb, v_actor);
    elsif p_command = 'note' then
      if not private.olo_ex_can_act(v_company, v_role, e.owner_department) then raise exception 'Only the owning department, its supervisor or factory management record actions on this exception' using errcode = '42501'; end if;
      perform private.olo_ex_event(v_company, e.id, 'note', v_note, '{}'::jsonb, v_actor);
    else
      if v_role not in ('owner','admin','factory_manager') then raise exception 'Only the factory manager, an admin or the owner close an exception whose source no longer shows it' using errcode = '42501'; end if;
      if e.source_missing_at is null then raise exception 'The source still shows this exception; it closes when its resolution is recorded there' using errcode = '23514'; end if;
      update public.olo_exceptions set status = 'resolved', resolved_at = clock_timestamp(), resolved_by = v_actor, resolution = left('Closed after a check: ' || v_note, 600),
        approval_status = case when approval_status = 'not_required' then 'not_required' else 'approved' end,
        resolution_evidence = jsonb_build_object('closed_unverified', true, 'source_missing_at', e.source_missing_at) where id = e.id;
      perform private.olo_ex_event(v_company, e.id, 'closed_unverified', v_note, jsonb_build_object('source_missing_at', e.source_missing_at), v_actor);
      perform private.olo_ex_resolve_alerts(v_company, e.id, 'Closed after a check');
    end if;
    perform private.olo_ex_system(false);
    return private.olo_ex_json(v_company, e.id);

  elsif p_command = 'refresh' then
    if v_p <> '{}'::jsonb then raise exception 'Invalid exception request' using errcode = '22023'; end if;
    if v_role not in ('owner','admin','factory_manager','production_manager') then raise exception 'This action is not permitted for your role' using errcode = '42501'; end if;
    perform set_config('olo.p8', 'running', true);
    v_total := private.olo_evaluate_exceptions_now(v_company, null) + private.olo_p8_resolve_matrix_alerts(v_company);
    perform set_config('olo.p8', '', true);
    return jsonb_build_object('changed', v_total);
  end if;
  raise exception 'Unknown exception command' using errcode = '22023';
end;
$$;

create or replace function private.olo_ex_group(p_company uuid, p_department text, p_severity text) returns jsonb
language sql stable security definer set search_path = public, private as $$
  select coalesce(jsonb_agg(private.olo_ex_json(p_company, x.id) order by x.overdue desc, x.due_at, x.opened_at), '[]'::jsonb)
  from (select e.id, e.due_at, e.opened_at, e.due_at < now() overdue from public.olo_exceptions e
        where e.company_id = p_company and e.status in ('open','acknowledged') and e.severity = p_severity and (p_department is null or e.owner_department = p_department)
        order by e.due_at < now() desc, e.due_at, e.opened_at limit 10) x
$$;

-- ---------------------------------------------------------------------------------------------------------------
-- Grants, row level security, live screens
-- ---------------------------------------------------------------------------------------------------------------
revoke all on function private.olo_ex_system(boolean), private.olo_ex_guard(), private.olo_ex_wants(text[], text), private.olo_ex_open_sources(uuid, text), private.olo_ex_today(),
  private.olo_exception_scan(uuid, text[]), private.olo_ex_notify_severity(text), private.olo_ex_event(uuid, uuid, text, text, jsonb, uuid),
  private.olo_ex_resolve_alerts(uuid, uuid, text), private.olo_evaluate_exceptions(uuid, text[]), private.olo_evaluate_exceptions_now(uuid, text[]), private.olo_p8_before_closure(),
  private.olo_p8_roles(uuid, text[]),
  private.olo_p8_alert(uuid, text[], text, text, text, text, text, uuid, text, text), private.olo_p8_after_quote(), private.olo_p8_finance_clear(uuid, uuid),
  private.olo_p8_after_order_confirmed(), private.olo_p8_after_credit_hold(), private.olo_p8_after_billet_receipt(), private.olo_p8_after_die(), private.olo_p8_after_trial(),
  private.olo_p8_after_packaging(), private.olo_p8_after_dispatch(), private.olo_p8_guard_commercial_start(), private.olo_p8_resolve_matrix_alerts(uuid), private.olo_p8_after_change(), private.olo_p8_after_task_change(),
  private.olo_run_all_p7(uuid, text), private.olo_run_all(uuid, text), private.closure_readiness_p7(uuid, uuid, text), private.closure_readiness(uuid, uuid, text),
  private.olo_order_core_p7(uuid, uuid, boolean, boolean), private.olo_order_core(uuid, uuid, boolean, boolean), private.olo_ex_json(uuid, uuid),
  private.olo_ex_source_link(text, uuid, uuid, uuid, uuid, text), private.olo_ex_can_act(uuid, text, text), private.olo_ex_group(uuid, text, text) from public, anon, authenticated;
revoke all on function public.exception_register_command(text, jsonb) from public, anon;
grant execute on function public.exception_register_command(text, jsonb) to authenticated;

alter table public.olo_exception_types enable row level security;
alter table public.olo_exceptions enable row level security;
alter table public.olo_exception_events enable row level security;
revoke all on public.olo_exception_types, public.olo_exceptions, public.olo_exception_events from public, anon, authenticated;
grant select on public.olo_exception_types, public.olo_exceptions, public.olo_exception_events to authenticated;
create policy olo_exception_types_read on public.olo_exception_types for select to authenticated using (private.get_current_user_dealer_id() is null
  and private.get_current_user_role() = any(private.olo_reader_roles()));
create policy olo_exceptions_read on public.olo_exceptions for select to authenticated using (company_id = private.get_current_user_company_id()
  and private.get_current_user_dealer_id() is null and private.get_current_user_role() = any(private.olo_reader_roles()));
create policy olo_exception_events_read on public.olo_exception_events for select to authenticated using (company_id = private.get_current_user_company_id()
  and private.get_current_user_dealer_id() is null and private.get_current_user_role() = any(private.olo_reader_roles()));

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') and not exists (select 1 from pg_publication_rel pr join pg_publication p on p.oid = pr.prpubid
      where p.pubname = 'supabase_realtime' and pr.prrelid = 'public.olo_exceptions'::regclass) then
    alter publication supabase_realtime add table public.olo_exceptions;
  end if;
end;
$$;

-- First evaluation of current records (errors logged, not fatal).
do $$
declare c record;
begin
  perform set_config('olo.p8', 'running', true);
  for c in select id from public.companies order by created_at loop
    begin
      perform private.olo_evaluate_exceptions(c.id, null);
    exception when others then
      insert into public.olo_engine_errors(company_id, source, message) values (c.id, 'phase8:first_run', left(sqlerrm, 500));
    end;
  end loop;
  perform set_config('olo.p8', '', true);
end;
$$;

commit;
