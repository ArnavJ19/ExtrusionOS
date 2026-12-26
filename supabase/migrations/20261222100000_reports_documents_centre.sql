-- Reports & Documents Centre: controlled templates, numbered instances, typed values, approvals, event triggers,
-- control gates, print queue, schedules, tolerances and performance standards.
-- Additive only. No existing table, policy or function is changed; the source-table triggers do nothing until a template
-- is approved and its rule or gate is switched on by the owner.
begin;
set local lock_timeout = '10s';

-- ---------------------------------------------------------------------------------------------------------------
-- Configuration
-- ---------------------------------------------------------------------------------------------------------------
create table public.doc_types (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  code text not null check (code ~ '^[A-Z]{2,3}-[0-9]{2}$'),
  title text not null check (length(title) between 3 and 160),
  title_hi text check (title_hi is null or length(title_hi) <= 200),
  department text not null check (department ~ '^[A-Z]{2,3}$'),
  class text not null check (class in ('form','card','register','inspect','move','approve','tag','mgmt','sop','analysis')),
  anchor text not null,
  sop_area text not null,
  route text not null check (route in ('none','verify','verify_approve')),
  safety_critical boolean not null default false,
  confidential boolean not null default false,
  view_roles text[] not null, fill_roles text[] not null, verify_roles text[] not null, approve_roles text[] not null,
  copies integer not null default 1 check (copies between 1 and 5),
  active boolean not null default true,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique (company_id, code)
);
create table public.doc_template_versions (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  type_id uuid not null references public.doc_types(id) on delete cascade,
  revision integer not null check (revision > 0),
  state text not null default 'draft' check (state in ('draft','review','approved','retired')),
  spec jsonb not null check (jsonb_typeof(spec) = 'object' and jsonb_typeof(spec -> 'blocks') = 'array' and pg_column_size(spec) < 200000),
  change_note text not null check (length(btrim(change_note)) between 3 and 500),
  created_by uuid references public.app_users(id) on delete set null, created_at timestamptz not null default now(),
  submitted_by uuid references public.app_users(id) on delete set null, submitted_at timestamptz,
  approved_by uuid references public.app_users(id) on delete set null, approved_at timestamptz, approval_note text,
  competent_name text, competent_qualification text, competent_on date,
  retired_at timestamptz, updated_at timestamptz not null default now(),
  unique (type_id, revision),
  check ((state = 'approved') <= (approved_at is not null))
);
create unique index doc_template_versions_one_approved on public.doc_template_versions(type_id) where state = 'approved';
create unique index doc_template_versions_one_open on public.doc_template_versions(type_id) where state in ('draft','review');
create table public.doc_number_counters (
  company_id uuid not null references public.companies(id) on delete cascade,
  code text not null, year integer not null, last_number bigint not null default 0,
  primary key (company_id, code, year)
);

-- ---------------------------------------------------------------------------------------------------------------
-- Transactions
-- ---------------------------------------------------------------------------------------------------------------
create table public.doc_instances (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  type_id uuid not null references public.doc_types(id),
  version_id uuid not null references public.doc_template_versions(id),
  code text not null,
  instance_number text not null,
  revision integer not null default 1 check (revision > 0),
  mode text not null check (mode in ('prefilled','contingency')),
  state text not null check (state in ('draft','generated','issued','in_progress','submitted','pending_verification','verified','pending_approval','approved','returned','rejected','on_hold','cancelled','superseded','archived')),
  resume_state text,
  anchor_type text not null, anchor_id uuid, anchor_label text,
  period_from date, period_to date, shift_name text check (shift_name is null or length(shift_name) <= 40),
  machine_id uuid references public.machines(id) on delete set null,
  verify_token uuid not null unique default gen_random_uuid(),
  trigger_key text,
  missing_count integer not null default 0,
  -- What the record itself says went wrong, taken when it was submitted. A finished document with a failed check never opens a gate.
  failed jsonb not null default '[]' check (jsonb_typeof(failed) = 'array'),
  has_discrepancy boolean not null default false, discrepancy_note text,
  assigned_to uuid references public.app_users(id) on delete set null, due_at timestamptz,
  amends_id uuid references public.doc_instances(id), amend_reason text,
  superseded_by uuid references public.doc_instances(id),
  paper_issued_to text, paper_reason text, paper_started_at timestamptz, paper_completed_at timestamptz,
  created_by uuid references public.app_users(id) on delete set null, created_at timestamptz not null default now(),
  issued_at timestamptz, started_at timestamptz,
  submitted_by uuid references public.app_users(id) on delete set null, submitted_at timestamptz,
  verified_by uuid references public.app_users(id) on delete set null, verified_at timestamptz,
  approved_by uuid references public.app_users(id) on delete set null, approved_at timestamptz,
  row_version integer not null default 1, updated_at timestamptz not null default now(),
  unique (company_id, instance_number, revision),
  check (period_from is null or period_to is null or period_to >= period_from),
  check (paper_started_at is null or paper_completed_at is null or paper_completed_at >= paper_started_at),
  check ((amends_id is null) = (amend_reason is null))
);
create index doc_instances_state on public.doc_instances(company_id, state, created_at desc);
create index doc_instances_type on public.doc_instances(type_id, created_at desc);
create index doc_instances_anchor on public.doc_instances(company_id, anchor_type, anchor_id);
create index doc_instances_due on public.doc_instances(company_id, due_at) where due_at is not null;

-- The values shown when a document was submitted, kept so a finished document never changes with its source records.
-- Not readable through the API: amounts are removed per reader by document_read().
create table public.doc_snapshots (
  instance_id uuid primary key references public.doc_instances(id) on delete cascade,
  company_id uuid not null references public.companies(id) on delete cascade,
  content jsonb not null, taken_at timestamptz not null default now()
);
create table public.doc_entries (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  instance_id uuid not null references public.doc_instances(id) on delete cascade,
  block_key text not null, row_key text not null default '', field_key text not null,
  value_text text check (value_text is null or length(value_text) <= 4000), value_number numeric, value_date date, value_at timestamptz, value_yes boolean,
  unit text,
  source text not null check (source in ('digital','paper')),
  recorded_by uuid references public.app_users(id) on delete set null, recorded_by_name text not null,
  recorded_at timestamptz not null default now(),
  unique (instance_id, block_key, row_key, field_key),
  check (num_nonnulls(value_text, value_number, value_date, value_at, value_yes) = 1)
);
create table public.doc_entry_changes (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  instance_id uuid not null references public.doc_instances(id) on delete cascade,
  block_key text not null, row_key text not null, field_key text not null,
  old_value text, new_value text, reason text,
  changed_by uuid references public.app_users(id) on delete set null, changed_by_name text not null, created_at timestamptz not null default now()
);
create table public.doc_status_history (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  instance_id uuid not null references public.doc_instances(id) on delete cascade,
  from_state text, to_state text not null, reason text,
  actor_id uuid references public.app_users(id) on delete set null, actor_name text not null, created_at timestamptz not null default now(),
  seq bigint generated always as identity
);
create table public.doc_approvals (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  instance_id uuid not null references public.doc_instances(id) on delete cascade,
  step text not null check (step in ('verify','approve')),
  decision text not null check (decision in ('accepted','returned','rejected')),
  note text, decided_by uuid references public.app_users(id) on delete set null, decided_by_name text not null, decided_role text not null, created_at timestamptz not null default now()
);
create table public.doc_attachments (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  instance_id uuid not null references public.doc_instances(id) on delete cascade,
  storage_path text not null unique check (length(storage_path) <= 300), file_name text not null check (length(file_name) between 1 and 160),
  mime_type text not null check (mime_type in ('application/pdf','image/jpeg','image/png','image/webp')),
  size_bytes integer not null check (size_bytes between 1 and 10485760),
  uploaded_by uuid references public.app_users(id) on delete set null, uploaded_by_name text not null, created_at timestamptz not null default now()
);
create table public.doc_access_log (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  type_id uuid references public.doc_types(id) on delete cascade, instance_id uuid references public.doc_instances(id) on delete cascade,
  action text not null check (action in ('blank','pdf','xlsx','csv','package','scan')), detail text,
  actor_id uuid references public.app_users(id) on delete set null, actor_name text not null, created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------------------------------------------
-- Triggers, gates, print, schedules, standards
-- ---------------------------------------------------------------------------------------------------------------
create table public.doc_trigger_rules (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  trigger_key text not null, type_id uuid not null references public.doc_types(id) on delete cascade,
  enabled boolean not null default true, notify_roles text[] not null default '{}', due_minutes integer check (due_minutes is null or due_minutes between 5 and 43200),
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique (company_id, trigger_key, type_id)
);
create table public.doc_generation_jobs (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  trigger_key text not null, type_id uuid not null references public.doc_types(id) on delete cascade,
  anchor_id uuid, period_from date, period_to date, shift_name text, machine_id uuid, due_at timestamptz,
  dedupe_key text not null, state text not null default 'queued' check (state in ('queued','done','failed','dismissed')),
  attempts integer not null default 0, last_error text, instance_id uuid references public.doc_instances(id) on delete set null,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique (company_id, dedupe_key)
);
create index doc_generation_jobs_open on public.doc_generation_jobs(company_id, state) where state in ('queued','failed');
create table public.doc_gate_requirements (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  gate_key text not null, type_id uuid not null references public.doc_types(id) on delete cascade,
  enabled boolean not null default false,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique (company_id, gate_key, type_id)
);
create table public.doc_gate_overrides (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  gate_key text not null, anchor_type text not null, anchor_id uuid not null, anchor_label text not null,
  reason text not null check (length(btrim(reason)) between 10 and 500),
  state text not null default 'requested' check (state in ('requested','approved','refused','used')),
  requested_by uuid references public.app_users(id) on delete set null, requested_by_name text not null, created_at timestamptz not null default now(),
  approved_by uuid references public.app_users(id) on delete set null, approved_by_name text, decided_at timestamptz, decision_note text, used_at timestamptz
);
create unique index doc_gate_overrides_open on public.doc_gate_overrides(company_id, gate_key, anchor_id) where state in ('requested','approved');
create table public.doc_print_destinations (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  name text not null check (length(btrim(name)) between 2 and 80), department text not null, kind text not null check (kind in ('office','label')),
  paper text not null check (length(paper) <= 40), location text check (location is null or length(location) <= 120), active boolean not null default true,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(), unique (company_id, name)
);
create table public.doc_print_jobs (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  instance_id uuid not null references public.doc_instances(id) on delete cascade,
  destination_id uuid not null references public.doc_print_destinations(id),
  copies integer not null check (copies between 1 and 5), copy_labels text[] not null default '{}',
  state text not null default 'queued' check (state in ('queued','opened','confirmed','failed','cancelled')),
  is_reprint boolean not null default false, reprint_reason text,
  requested_by uuid references public.app_users(id) on delete set null, requested_by_name text not null, created_at timestamptz not null default now(),
  opened_at timestamptz, confirmed_by uuid references public.app_users(id) on delete set null, confirmed_by_name text, confirmed_at timestamptz,
  attempts integer not null default 0, last_error text, updated_at timestamptz not null default now(),
  check (not is_reprint or length(btrim(reprint_reason)) >= 5)
);
create table public.doc_schedules (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  type_id uuid not null references public.doc_types(id) on delete cascade,
  cadence text not null check (cadence in ('shift_end','daily','weekly','monthly','quarterly','annual','custom')),
  every_days integer check ((cadence = 'custom') = (every_days is not null) and (every_days is null or every_days between 2 and 366)),
  recipient_roles text[] not null default '{}', recipient_users uuid[] not null default '{}',
  active boolean not null default false, next_run_on date not null, last_run_at timestamptz, last_error text,
  created_by uuid references public.app_users(id) on delete set null, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique (company_id, type_id, cadence)
);
create table public.doc_favourites (
  user_id uuid not null references public.app_users(id) on delete cascade, type_id uuid not null references public.doc_types(id) on delete cascade,
  company_id uuid not null references public.companies(id) on delete cascade, created_at timestamptz not null default now(), primary key (user_id, type_id)
);
create table public.doc_tolerances (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  stage text not null check (stage in ('foundry','billet','extrusion','ageing','secondary','packing','fg','dispatch')),
  percent numeric not null check (percent >= 0 and percent <= 20), effective_from date not null,
  basis text not null check (length(btrim(basis)) between 10 and 500),
  proposed_by uuid references public.app_users(id) on delete set null, proposed_by_name text not null, created_at timestamptz not null default now(),
  technical_by uuid references public.app_users(id) on delete set null, technical_by_name text, technical_at timestamptz,
  management_by uuid references public.app_users(id) on delete set null, management_by_name text, management_at timestamptz,
  retired_at timestamptz
);
create table public.doc_standards (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  metric text not null check (length(btrim(metric)) between 3 and 120), applies_to text not null check (length(btrim(applies_to)) between 2 and 120),
  standing text not null check (standing in ('provisional','proposed','validated','approved')),
  value numeric not null, unit text not null check (length(unit) between 1 and 30), effective_from date not null, revision integer not null default 1,
  evidence text not null check (length(btrim(evidence)) between 10 and 500),
  set_by uuid references public.app_users(id) on delete set null, set_by_name text not null, created_at timestamptz not null default now(),
  approved_by uuid references public.app_users(id) on delete set null, approved_by_name text, approved_at timestamptz, retired_at timestamptz,
  unique (company_id, metric, applies_to, revision), check ((standing = 'approved') = (approved_at is not null))
);

-- Foreign-key indexes.
create index on public.doc_template_versions(company_id); create index on public.doc_instances(version_id); create index on public.doc_instances(machine_id);
create index on public.doc_instances(amends_id); create index on public.doc_instances(superseded_by); create index on public.doc_instances(assigned_to);
create index on public.doc_instances(created_by); create index on public.doc_instances(submitted_by); create index on public.doc_instances(verified_by); create index on public.doc_instances(approved_by);
create index on public.doc_snapshots(company_id); create index on public.doc_entries(company_id); create index on public.doc_entries(recorded_by);
create index on public.doc_entry_changes(company_id); create index on public.doc_entry_changes(instance_id, created_at); create index on public.doc_entry_changes(changed_by);
create index on public.doc_status_history(company_id, created_at desc); create index on public.doc_status_history(instance_id, created_at); create index on public.doc_status_history(actor_id);
create index on public.doc_approvals(company_id); create index on public.doc_approvals(instance_id); create index on public.doc_approvals(decided_by);
create index on public.doc_attachments(company_id); create index on public.doc_attachments(instance_id); create index on public.doc_attachments(uploaded_by);
create index on public.doc_access_log(company_id, created_at desc); create index on public.doc_access_log(type_id, created_at desc); create index on public.doc_access_log(instance_id); create index on public.doc_access_log(actor_id, created_at desc);
create index on public.doc_trigger_rules(type_id); create index on public.doc_generation_jobs(type_id); create index on public.doc_generation_jobs(instance_id);
create index on public.doc_gate_requirements(type_id); create index on public.doc_gate_overrides(requested_by); create index on public.doc_gate_overrides(approved_by);
create index on public.doc_print_jobs(company_id, state, created_at desc); create index on public.doc_print_jobs(instance_id); create index on public.doc_print_jobs(destination_id); create index on public.doc_print_jobs(requested_by); create index on public.doc_print_jobs(confirmed_by);
create index on public.doc_schedules(type_id); create index on public.doc_schedules(created_by); create index on public.doc_favourites(type_id); create index on public.doc_favourites(company_id);
create index on public.doc_template_versions(created_by); create index on public.doc_template_versions(submitted_by); create index on public.doc_template_versions(approved_by);
create index on public.doc_tolerances(company_id, stage); create index on public.doc_tolerances(proposed_by); create index on public.doc_tolerances(technical_by); create index on public.doc_tolerances(management_by);
create index on public.doc_standards(set_by); create index on public.doc_standards(approved_by);

-- ---------------------------------------------------------------------------------------------------------------
-- Access. Reads pass row-level security; every write goes through document_command().
-- ---------------------------------------------------------------------------------------------------------------
create function private.doc_allowed(p_type public.doc_types, p_role text, p_kind text) returns boolean language sql immutable set search_path = pg_catalog as $$
  select p_role in ('owner','admin') or p_role = any(case p_kind when 'view' then (p_type).view_roles when 'fill' then (p_type).fill_roles when 'verify' then (p_type).verify_roles else (p_type).approve_roles end)
$$;
create function private.doc_visible_types() returns setof uuid language sql stable security definer set search_path = pg_catalog as $$
  select t.id from public.doc_types t where t.company_id = private.get_current_user_company_id() and private.get_current_user_dealer_id() is null
    and (private.get_current_user_role() in ('owner','admin') or private.get_current_user_role() = any(t.view_roles))
$$;
do $$
declare t text;
begin
  foreach t in array array['doc_types','doc_template_versions','doc_number_counters','doc_instances','doc_snapshots','doc_entries','doc_entry_changes','doc_status_history','doc_approvals','doc_attachments','doc_access_log',
    'doc_trigger_rules','doc_generation_jobs','doc_gate_requirements','doc_gate_overrides','doc_print_destinations','doc_print_jobs','doc_schedules','doc_favourites','doc_tolerances','doc_standards'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
  end loop;
  foreach t in array array['doc_types','doc_template_versions','doc_instances','doc_entries','doc_entry_changes','doc_status_history','doc_approvals','doc_attachments','doc_print_jobs','doc_favourites'] loop
    execute format('grant select on public.%I to authenticated', t);
  end loop;
end $$;
create policy doc_types_read on public.doc_types for select to authenticated using (id in (select private.doc_visible_types()));
create policy doc_template_versions_read on public.doc_template_versions for select to authenticated using (type_id in (select private.doc_visible_types()));
create policy doc_instances_read on public.doc_instances for select to authenticated using (type_id in (select private.doc_visible_types()));
create policy doc_entries_read on public.doc_entries for select to authenticated using (company_id = (select private.get_current_user_company_id()) and exists (select 1 from public.doc_instances i where i.id = instance_id));
create policy doc_entry_changes_read on public.doc_entry_changes for select to authenticated using (company_id = (select private.get_current_user_company_id()) and exists (select 1 from public.doc_instances i where i.id = instance_id));
create policy doc_status_history_read on public.doc_status_history for select to authenticated using (company_id = (select private.get_current_user_company_id()) and exists (select 1 from public.doc_instances i where i.id = instance_id));
create policy doc_approvals_read on public.doc_approvals for select to authenticated using (company_id = (select private.get_current_user_company_id()) and exists (select 1 from public.doc_instances i where i.id = instance_id));
create policy doc_attachments_read on public.doc_attachments for select to authenticated using (company_id = (select private.get_current_user_company_id()) and exists (select 1 from public.doc_instances i where i.id = instance_id));
create policy doc_print_jobs_read on public.doc_print_jobs for select to authenticated using (company_id = (select private.get_current_user_company_id()) and exists (select 1 from public.doc_instances i where i.id = instance_id));
create policy doc_favourites_read on public.doc_favourites for select to authenticated using (user_id = (select auth.uid()) and company_id = (select private.get_current_user_company_id()));

create function private.doc_append_only() returns trigger language plpgsql set search_path = pg_catalog as $$
begin
  if tg_op = 'DELETE' and not exists (select 1 from public.companies c where c.id = old.company_id) then return old; end if;
  raise exception 'Document history cannot be changed' using errcode = '42501';
end $$;
create trigger doc_status_history_keep before update or delete on public.doc_status_history for each row execute function private.doc_append_only();
create trigger doc_approvals_keep before update or delete on public.doc_approvals for each row execute function private.doc_append_only();
create trigger doc_entry_changes_keep before update or delete on public.doc_entry_changes for each row execute function private.doc_append_only();
create trigger doc_access_log_keep before update or delete on public.doc_access_log for each row execute function private.doc_append_only();

-- A template cannot change once it leaves draft: issued documents stay tied to the exact wording they were printed with.
create function private.doc_version_guard() returns trigger language plpgsql set search_path = pg_catalog as $$
begin
  if new.type_id is distinct from old.type_id or new.revision is distinct from old.revision or (old.state <> 'draft' and new.spec is distinct from old.spec) then
    raise exception 'A template under review, approved or retired cannot be edited. Create a new revision.' using errcode = '42501';
  end if;
  if old.state in ('approved','retired') and not (old.state = 'approved' and new.state = 'retired') and new.state is distinct from old.state then
    raise exception 'A retired template cannot be used again. Create a new revision from it.' using errcode = '42501';
  end if;
  new.updated_at := now(); return new;
end $$;
create trigger doc_version_guard before update on public.doc_template_versions for each row execute function private.doc_version_guard();

-- Verified, approved and closed documents are locked. The values, too.
create function private.doc_instance_guard() returns trigger language plpgsql set search_path = pg_catalog as $$
begin
  if new.instance_number is distinct from old.instance_number or new.version_id is distinct from old.version_id or new.type_id is distinct from old.type_id or new.verify_token is distinct from old.verify_token then
    raise exception 'The number and template of an issued document cannot change' using errcode = '42501';
  end if;
  if old.state in ('approved','archived','superseded','cancelled','rejected') and new.state = old.state
    and (to_jsonb(new) - array['superseded_by','updated_at','row_version','has_discrepancy','discrepancy_note']) is distinct from (to_jsonb(old) - array['superseded_by','updated_at','row_version','has_discrepancy','discrepancy_note']) then
    raise exception 'This document is closed. Amend it instead.' using errcode = '42501';
  end if;
  new.updated_at := now(); return new;
end $$;
create trigger doc_instance_guard before update on public.doc_instances for each row execute function private.doc_instance_guard();
create function private.doc_entry_guard() returns trigger language plpgsql security definer set search_path = pg_catalog as $$
declare v_state text;
begin
  select state into v_state from public.doc_instances where id = coalesce(new.instance_id, old.instance_id);
  if v_state is null then return coalesce(new, old); end if;
  if v_state not in ('draft','generated','issued','in_progress','returned') then
    raise exception 'A submitted document is locked. Ask for it to be returned, or amend it.' using errcode = '42501';
  end if;
  return coalesce(new, old);
end $$;
create trigger doc_entry_guard before insert or update or delete on public.doc_entries for each row execute function private.doc_entry_guard();

do $$
declare t text;
begin
  foreach t in array array['doc_types','doc_template_versions','doc_trigger_rules','doc_gate_requirements','doc_gate_overrides','doc_schedules','doc_tolerances','doc_standards','doc_print_destinations'] loop
    execute format('create trigger %I after insert or update on public.%I for each row execute function private.audit_row_change(%L)', t || '_audit', t, 'documents');
  end loop;
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Reading a document's source data. Only catalogued sources run; amounts are removed for roles that may not see them.
-- ---------------------------------------------------------------------------------------------------------------
create function private.doc_sees_money(p_role text) returns boolean language sql immutable set search_path = pg_catalog as $$ select p_role in ('owner','admin','accounts','sales_manager') $$;

create function private.doc_fields(p_spec jsonb) returns table(block_key text, block_title text, kind text, field_key text, label text, ftype text, unit text, opts jsonb, required boolean, src text, is_user boolean, ord bigint)
language sql immutable set search_path = pg_catalog as $$
  select b.v ->> 'k', b.v ->> 'title', 'field', f.v ->> 'k', f.v ->> 'label', f.v ->> 'type', f.v ->> 'unit', f.v -> 'opts', coalesce((f.v ->> 'req')::boolean, false), f.v ->> 'src', coalesce((f.v ->> 'user')::boolean, false), b.n * 1000 + f.n
    from jsonb_array_elements(p_spec -> 'blocks') with ordinality b(v, n), jsonb_array_elements(coalesce(b.v -> 'fields', '[]')) with ordinality f(v, n) where b.v ->> 't' = 'fields'
  union all select b.v ->> 'k', b.v ->> 'title', 'column', f.v ->> 'k', f.v ->> 'label', f.v ->> 'type', f.v ->> 'unit', f.v -> 'opts', coalesce((f.v ->> 'req')::boolean, false), null, false, b.n * 1000 + f.n
    from jsonb_array_elements(p_spec -> 'blocks') with ordinality b(v, n), jsonb_array_elements(coalesce(b.v -> 'extra', '[]')) with ordinality f(v, n) where b.v ->> 't' = 'table'
  union all select b.v ->> 'k', b.v ->> 'title', 'check', f.v ->> 'k', f.v ->> 'label', 'check', null, null, true, null, false, b.n * 1000 + f.n
    from jsonb_array_elements(p_spec -> 'blocks') with ordinality b(v, n), jsonb_array_elements(coalesce(b.v -> 'items', '[]')) with ordinality f(v, n) where b.v ->> 't' = 'check'
$$;

create function private.doc_rows(p_company uuid, p_sql text, p_anchor uuid, p_from date, p_to date, p_dim text, p_machine uuid, p_dataset boolean) returns jsonb
language plpgsql stable security definer set search_path = public, private, pg_catalog as $$
declare v jsonb;
begin
  -- p_sql comes only from the reviewed catalogue functions, never from a caller.
  if p_dataset then execute format('select coalesce(jsonb_agg(to_jsonb(q)), ''[]'') from (select * from (%s) s limit 2000) q', p_sql) into v using p_company, p_from, p_to, p_dim, p_machine;
  else execute format('select coalesce(jsonb_agg(to_jsonb(q)), ''[]'') from (select * from (%s) s limit 1000) q', p_sql) into v using p_company, p_anchor; end if;
  return v;
end $$;

create function private.doc_anchor_label(p_company uuid, p_anchor text, p_id uuid) returns text language plpgsql stable security definer set search_path = public, private, pg_catalog as $$
declare c record; v text;
begin
  if p_id is null then return null; end if;
  select * into c from private.doc_anchor_catalog() a where a.key = p_anchor;
  if not found then return null; end if;
  execute format('select %s from public.%I t where t.id = $1 and t.company_id = $2', c.name_sql, c.table_name) into v using p_id, p_company;
  return left(v, 200);
end $$;

-- {values: {"job.job_number": …}, rows: {block: [...]}, hidden: [bindings withheld from this reader]}
create function private.doc_values(p_company uuid, p_spec jsonb, p_anchor text, p_id uuid, p_from date, p_to date, p_shift text, p_machine uuid, p_money boolean) returns jsonb
language plpgsql stable security definer set search_path = public, private, pg_catalog as $$
declare c record; f record; b jsonb; p jsonb; v_ctx jsonb := '{}'; v_row jsonb; v_id uuid; v_values jsonb := '{}'; v_rows jsonb := '{}'; v_hidden jsonb := '[]'; v_value jsonb; v_sql text; v_list jsonb; v_cols text[]; v_name text; v_drop text[];
begin
  if p_anchor not in ('none','period','shift') and p_id is not null then
    select * into c from private.doc_anchor_catalog() a where a.key = p_anchor;
    if not found then raise exception 'Unknown record type %', p_anchor using errcode = '22023'; end if;
    execute format('select to_jsonb(t) from public.%I t where t.id = $1 and t.company_id = $2', c.table_name) into v_row using p_id, p_company;
    if v_row is null then raise exception 'The source record was not found' using errcode = '22023'; end if;
    v_ctx := jsonb_build_object(p_anchor, v_row);
    for p in select value from jsonb_array_elements(c.parents) loop
      v_id := (v_ctx #>> string_to_array(p ->> 2, '.'))::uuid;
      if v_id is not null then
        execute format('select to_jsonb(t) from public.%I t where t.id = $1 and t.company_id = $2', p ->> 1) into v_row using v_id, p_company;
        if v_row is not null then v_ctx := v_ctx || jsonb_build_object(p ->> 0, v_row); end if;
      end if;
    end loop;
    if exists (select 1 from private.doc_fields(p_spec) x where x.src like 'calc.%') then
      select k.sql into v_sql from private.doc_calc_catalog() k where k.anchor = p_anchor;
      if v_sql is not null then v_ctx := v_ctx || jsonb_build_object('calc', coalesce(private.doc_rows(p_company, v_sql, p_id, null, null, null, null, false) -> 0, '{}')); end if;
    end if;
  end if;
  v_ctx := v_ctx || jsonb_build_object('period', jsonb_build_object('from', p_from, 'to', p_to, 'shift', p_shift, 'machine', (select m.machine_name from public.machines m where m.id = p_machine and m.company_id = p_company)));
  for f in select distinct x.src, x.is_user from private.doc_fields(p_spec) x where x.src is not null loop
    if not p_money and private.doc_is_money(split_part(f.src, '.', 2)) then v_hidden := v_hidden || to_jsonb(f.src); continue; end if;
    v_value := v_ctx #> string_to_array(f.src, '.');
    if f.is_user then
      select u.full_name into v_name from public.app_users u where u.id = nullif(v_ctx #>> string_to_array(f.src, '.'), '')::uuid and u.company_id = p_company;
      v_values := v_values || jsonb_build_object('@' || f.src, v_name);
    else v_values := v_values || jsonb_build_object(f.src, v_value); end if;
  end loop;
  for b in select value from jsonb_array_elements(p_spec -> 'blocks') where value ->> 't' = 'table' and (value ? 'list' or value ? 'data') loop
    if b ? 'list' then
      if p_id is null then continue; end if;
      select l.sql into v_sql from private.doc_list_catalog() l where l.anchor = p_anchor and l.key = b ->> 'list';
      v_list := private.doc_rows(p_company, v_sql, p_id, null, null, null, null, false);
    else
      select d.sql into v_sql from private.doc_dataset_catalog() d where d.key = b ->> 'data';
      v_list := private.doc_rows(p_company, v_sql, null, coalesce(p_from, private.business_today()), coalesce(p_to, private.business_today()), b ->> 'dim', p_machine, true);
    end if;
    select array_agg(x.value ->> 'c') into v_cols from jsonb_array_elements(b -> 'cols') x where p_money or not private.doc_is_money(x.value ->> 'c');
    select coalesce(jsonb_agg((select coalesce(jsonb_object_agg(e.key, e.value), '{}') from jsonb_each(r.value) e where e.key = any(coalesce(v_cols, '{}')) or e.key = '_id')
      || jsonb_build_object('_key', coalesce(r.value ->> '_id', r.value ->> 'label', r.n::text)) order by r.n), '[]') into v_list from jsonb_array_elements(v_list) with ordinality r(value, n);
    v_rows := v_rows || jsonb_build_object(b ->> 'k', v_list);
  end loop;
  return jsonb_build_object('values', v_values, 'rows', v_rows, 'hidden', v_hidden);
end $$;

-- The procedures filed under a document's SOP area. Only a released version counts as approved.
create function private.doc_sops(p_company uuid, p_area text) returns jsonb language sql stable security definer set search_path = pg_catalog as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'title', o.title, 'version', (select max(v.version_no) from public.procedure_versions v where v.procedure_id = o.id and v.status = 'released' and coalesce(v.effective_from <= private.business_today(), true))) order by o.title), '[]')
    from public.operating_procedures o where o.company_id = p_company and o.department_area = p_area and o.is_active
$$;
create function private.doc_strip(p_spec jsonb, p_content jsonb, p_money boolean) returns jsonb language plpgsql stable set search_path = pg_catalog as $$
declare v_values jsonb; v_rows jsonb; v_hidden jsonb;
begin
  if p_money then return p_content; end if;
  select coalesce(jsonb_object_agg(e.key, e.value) filter (where not private.doc_is_money(split_part(e.key, '.', 2))), '{}'), coalesce(jsonb_agg(e.key) filter (where private.doc_is_money(split_part(e.key, '.', 2))), '[]')
    into v_values, v_hidden from jsonb_each(p_content -> 'values') e;
  select coalesce(jsonb_object_agg(t.key, (select coalesce(jsonb_agg((select jsonb_object_agg(c.key, c.value) from jsonb_each(r.value) c where not private.doc_is_money(c.key)) order by r.n), '[]') from jsonb_array_elements(t.value) with ordinality r(value, n))), '{}')
    into v_rows from jsonb_each(p_content -> 'rows') t;
  return p_content || jsonb_build_object('values', v_values, 'rows', v_rows, 'hidden', v_hidden);
end $$;

create function private.doc_entry_json(e public.doc_entries) returns jsonb language sql immutable set search_path = pg_catalog as $$
  select coalesce(to_jsonb(e.value_text), to_jsonb(e.value_number), to_jsonb(e.value_date), to_jsonb(e.value_at), to_jsonb(e.value_yes))
$$;

-- Every required value that is still empty: whose it is, and whether it is typed here or missing in the source record.
create function private.doc_missing(p_instance uuid, p_spec jsonb, p_content jsonb) returns jsonb language sql stable security definer set search_path = pg_catalog as $$
  with f as (select * from private.doc_fields(p_spec) where required),
  e as (select block_key, row_key, field_key from public.doc_entries where instance_id = p_instance),
  tables as (select b.v ->> 'k' k, b.v ->> 'title' title, (b.v ? 'list' or b.v ? 'data') sourced, b.n from jsonb_array_elements(p_spec -> 'blocks') with ordinality b(v, n) where b.v ->> 't' = 'table' and jsonb_array_length(coalesce(b.v -> 'extra', '[]')) > 0),
  wanted as (select t.k, r.value ->> '_key' row_key, coalesce(r.value ->> 'label', 'line ' || r.n) row_label from tables t, jsonb_array_elements(coalesce(p_content -> 'rows' -> t.k, '[]')) with ordinality r(value, n) where t.sourced
    union select e.block_key, e.row_key, 'line ' || substr(e.row_key, 2) from e join tables t on t.k = e.block_key where not t.sourced),
  gaps as (
    select f.ord, f.block_key, f.block_title, f.field_key, f.label, 'source' kind, null::text row_label from f where f.src is not null
        and not coalesce(p_content -> 'hidden', '[]') ? f.src and coalesce(p_content -> 'values' ->> (case when f.is_user then '@' else '' end || f.src), '') = ''
    union all select f.ord, f.block_key, f.block_title, f.field_key, f.label, 'record', null from f where f.src is null and f.kind in ('field','check')
        and not exists (select 1 from e where e.block_key = f.block_key and e.row_key = '' and e.field_key = f.field_key)
    union all select f.ord, f.block_key, f.block_title, f.field_key, f.label, 'record', w.row_label from f join wanted w on w.k = f.block_key where f.kind = 'column'
        and not exists (select 1 from e where e.block_key = f.block_key and e.row_key = w.row_key and e.field_key = f.field_key)
    union all select t.n * 1000, t.k, t.title, '', case when t.sourced then 'At least one line from the ERP records' else 'At least one line' end, case when t.sourced then 'source' else 'record' end, null from tables t where exists (select 1 from f where f.block_key = t.k) and not exists (select 1 from wanted w where w.k = t.k))
  select coalesce(jsonb_agg(jsonb_build_object('block', block_key, 'section', block_title, 'field', field_key, 'label', label, 'kind', kind, 'row', row_label) order by ord), '[]') from (select * from gaps order by ord limit 400) g
$$;

-- ---------------------------------------------------------------------------------------------------------------
-- Template validation: approved bindings only. There is no way to put SQL or code in a template.
-- ---------------------------------------------------------------------------------------------------------------
-- Results that say no: a check answered No, a result such as Not OK, an acceptance refused, a reading outside its limits.
-- `contradicts` marks a line that calls a reading outside its limits OK.
create function private.doc_failures(p_instance uuid, p_spec jsonb, p_content jsonb) returns table(item text, contradicts boolean) language sql stable security definer set search_path = pg_catalog as $$
  with f as (select * from private.doc_fields(p_spec) where src is null), e as (select * from public.doc_entries where instance_id = p_instance),
  lines as (select b.v ->> 'k' k, r.value ->> '_key' row_key, coalesce(r.value ->> 'characteristic', r.value ->> 'label', 'Line ' || r.n) name, (r.value ->> 'lower_limit')::numeric lo, (r.value ->> 'upper_limit')::numeric hi
    from jsonb_array_elements(p_spec -> 'blocks') b(v), jsonb_array_elements(coalesce(p_content -> 'rows' -> (b.v ->> 'k'), '[]')) with ordinality r(value, n) where b.v ->> 't' = 'table')
  select l.name || ' ' || f.label || ': ' || trim_scale(e.value_number) || ' is outside ' || coalesce(trim_scale(l.lo)::text, 'no lower limit') || ' to ' || coalesce(trim_scale(l.hi)::text, 'no upper limit'),
      exists (select 1 from e o join f x on x.block_key = o.block_key and x.field_key = o.field_key and x.ftype = 'pick' where o.block_key = l.k and o.row_key = l.row_key and o.value_text ~* '^(ok|pass|accept)')
    from lines l join e on e.block_key = l.k and e.row_key = l.row_key and e.value_number is not null join f on f.block_key = e.block_key and f.field_key = e.field_key and f.ftype in ('num','int')
    where e.value_number < l.lo or e.value_number > l.hi
  union all select coalesce(l.name || ' ', '') || f.label || ': ' || coalesce(case when f.kind = 'check' then 'No' end, e.value_text, 'No'), false
    from e join f on f.block_key = e.block_key and f.field_key = e.field_key left join lines l on l.k = e.block_key and l.row_key = e.row_key
    where (f.kind = 'check' and e.value_text = 'no') or (f.ftype = 'pick' and (e.value_text ~* '^(not ok|reject|fail|non-conformance)' or (e.value_text ~* '^hold$' and f.label ~* 'release')))
      or (f.ftype = 'yn' and e.value_yes = false and f.label ~* '(accepted|meets|passed)')
$$;
create function private.doc_check_spec(p_anchor text, p_spec jsonb) returns void language plpgsql stable security definer set search_path = public, private, pg_catalog as $$
declare b jsonb; f jsonb; v_keys text[] := '{}'; v_field_keys text[]; v_root text; v_col text; v_table text; v_cols jsonb; c record; v_type text;
begin
  if jsonb_typeof(p_spec) is distinct from 'object' or (select count(*) from jsonb_object_keys(p_spec) k where k not in ('v','size','blocks','signers')) > 0 then raise exception 'The template has an unknown part' using errcode = '22023'; end if;
  if coalesce(p_spec ->> 'size', '') not in ('A4','A4L','A4D','A5','A5L','A3','A3L','L100x150','L100x75','L85x54') then raise exception 'Unknown paper size' using errcode = '22023'; end if;
  if jsonb_typeof(p_spec -> 'blocks') is distinct from 'array' or jsonb_array_length(p_spec -> 'blocks') not between 1 and 40 then raise exception 'A template needs 1 to 40 sections' using errcode = '22023'; end if;
  if jsonb_typeof(p_spec -> 'signers') is distinct from 'array' or jsonb_array_length(p_spec -> 'signers') > 6 then raise exception 'At most 6 signatures' using errcode = '22023'; end if;
  if exists (select 1 from jsonb_array_elements(p_spec -> 'signers') s where jsonb_typeof(s) <> 'string' or length(s #>> '{}') > 60) then raise exception 'A signature name is too long' using errcode = '22023'; end if;
  select * into c from private.doc_anchor_catalog() a where a.key = p_anchor;
  for b in select value from jsonb_array_elements(p_spec -> 'blocks') loop
    if coalesce(b ->> 'k', '') !~ '^[a-z0-9_]{1,60}$' or b ->> 'k' = any(v_keys) then raise exception 'Each section needs its own name' using errcode = '22023'; end if;
    v_keys := v_keys || (b ->> 'k'); v_field_keys := '{}';
    if b ->> 't' = 'note' then
      if length(coalesce(b ->> 'text', '')) not between 1 and 1000 then raise exception 'A printed note must be 1 to 1000 characters' using errcode = '22023'; end if; continue;
    end if;
    if length(coalesce(b ->> 'title', '')) not between 1 and 120 then raise exception 'A section title is missing' using errcode = '22023'; end if;
    if b ->> 't' = 'check' then
      if jsonb_array_length(coalesce(b -> 'items', '[]')) not between 1 and 60 then raise exception 'Checklist "%" needs 1 to 60 items', b ->> 'title' using errcode = '22023'; end if;
    elsif b ->> 't' = 'fields' then
      if jsonb_array_length(coalesce(b -> 'fields', '[]')) not between 1 and 60 then raise exception 'Section "%" needs 1 to 60 fields', b ->> 'title' using errcode = '22023'; end if;
    elsif b ->> 't' = 'table' then
      if coalesce((b ->> 'blank')::integer, 0) not between 0 and 60 then raise exception 'Table "%" has too many blank lines', b ->> 'title' using errcode = '22023'; end if;
      if b ? 'list' then select l.cols into v_cols from private.doc_list_catalog() l where l.anchor = p_anchor and l.key = b ->> 'list'; if not found then raise exception 'Table "%" uses a source that is not approved', b ->> 'title' using errcode = '22023'; end if;
      elsif b ? 'data' then
        select d.cols into v_cols from private.doc_dataset_catalog() d where d.key = b ->> 'data' and (not b ? 'dim' or b ->> 'dim' = any(d.dims)); if not found then raise exception 'Table "%" uses a source that is not approved', b ->> 'title' using errcode = '22023'; end if;
      else v_cols := '{}'; end if;
      if exists (select 1 from jsonb_array_elements(coalesce(b -> 'cols', '[]')) x where not v_cols ? (x.value ->> 'c')) then raise exception 'Table "%" shows a column that is not approved', b ->> 'title' using errcode = '22023'; end if;
      if jsonb_array_length(coalesce(b -> 'cols', '[]')) + jsonb_array_length(coalesce(b -> 'extra', '[]')) not between 1 and 16 then raise exception 'Table "%" needs 1 to 16 columns', b ->> 'title' using errcode = '22023'; end if;
    else raise exception 'Unknown section type' using errcode = '22023'; end if;
    for f in select value from jsonb_array_elements(coalesce(b -> 'fields', b -> 'extra', b -> 'items', '[]')) loop
      if coalesce(f ->> 'k', '') !~ '^[a-z0-9_]{1,60}$' or f ->> 'k' = any(v_field_keys) then raise exception 'Section "%" repeats a field name', b ->> 'title' using errcode = '22023'; end if;
      v_field_keys := v_field_keys || (f ->> 'k');
      if length(coalesce(f ->> 'label', '')) not between 1 and 160 then raise exception 'A field in "%" has no label', b ->> 'title' using errcode = '22023'; end if;
      if b ->> 't' = 'check' then continue; end if;
      if coalesce(f ->> 'type', '') not in ('text','note','num','int','money','date','time','datetime','yn','pick') then raise exception 'Field "%" has an unknown type', f ->> 'label' using errcode = '22023'; end if;
      if f ->> 'type' = 'pick' and jsonb_array_length(coalesce(f -> 'opts', '[]')) not between 2 and 20 then raise exception 'Field "%" needs 2 to 20 choices', f ->> 'label' using errcode = '22023'; end if;
      if f ? 'src' then
        if b ->> 't' <> 'fields' then raise exception 'Only a field can show a source value' using errcode = '22023'; end if;
        v_root := split_part(f ->> 'src', '.', 1); v_col := split_part(f ->> 'src', '.', 2); v_table := null;
        if v_root = 'period' then if v_col not in ('from','to','machine','shift') then raise exception 'Field "%" uses a source that is not approved', f ->> 'label' using errcode = '22023'; end if; continue; end if;
        if v_root = 'calc' then if not exists (select 1 from private.doc_calc_catalog() k where k.anchor = p_anchor and k.cols ? v_col) then raise exception 'Field "%" uses a source that is not approved', f ->> 'label' using errcode = '22023'; end if; continue; end if;
        if v_root = p_anchor then v_table := c.table_name; else select p.value ->> 1 into v_table from jsonb_array_elements(coalesce(c.parents, '[]')) p where p.value ->> 0 = v_root; end if;
        select a.atttypid::regtype::text into v_type from pg_attribute a where v_table is not null and a.attrelid = to_regclass('public.' || quote_ident(v_table)) and a.attname = v_col and a.attnum > 0 and not a.attisdropped;
        if v_type is null or v_type in ('jsonb','json','bytea') or (v_type = 'uuid') <> coalesce((f ->> 'user')::boolean, false) or v_col ~ '(password|secret|token|hash|bank|aadhaar|pan_number|account_number|ifsc)' then
          raise exception 'Field "%" uses a source that is not approved', f ->> 'label' using errcode = '22023';
        end if;
        v_type := null;
      end if;
    end loop;
  end loop;
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Instances
-- ---------------------------------------------------------------------------------------------------------------
create function private.doc_next_number(p_company uuid, p_code text) returns text language plpgsql security definer set search_path = pg_catalog as $$
declare v_year integer := extract(year from private.business_today()); v_n bigint;
begin
  insert into public.doc_number_counters(company_id, code, year, last_number) values (p_company, p_code, v_year, 1)
    on conflict (company_id, code, year) do update set last_number = public.doc_number_counters.last_number + 1 returning last_number into v_n;
  return p_code || '-' || v_year || '-' || lpad(v_n::text, 6, '0');
end $$;
create function private.doc_log(p_i public.doc_instances, p_to text, p_actor uuid, p_name text, p_reason text) returns void language sql security definer set search_path = pg_catalog as $$
  insert into public.doc_status_history(company_id, instance_id, from_state, to_state, reason, actor_id, actor_name) values ((p_i).company_id, (p_i).id, (p_i).state, p_to, p_reason, p_actor, coalesce(p_name, 'Automatic'))
$$;

create function private.doc_generate(p_company uuid, p_type public.doc_types, p_anchor uuid, p_from date, p_to date, p_shift text, p_machine uuid, p_mode text, p_actor uuid, p_name text, p_trigger text, p_assigned uuid, p_due timestamptz)
returns public.doc_instances language plpgsql security definer set search_path = public, private, pg_catalog as $$
declare v public.doc_instances%rowtype; t public.doc_template_versions%rowtype; v_label text; v_content jsonb; v_state text := 'generated';
begin
  if not p_type.active then raise exception '% is switched off', p_type.code using errcode = '22023'; end if;
  select * into t from public.doc_template_versions x where x.type_id = p_type.id and x.state in ('approved','review','draft') order by (x.state = 'approved') desc, x.revision desc limit 1;
  if not found then raise exception '% has no template', p_type.code using errcode = '22023'; end if;
  if p_type.safety_critical and t.state <> 'approved' then raise exception '% is safety-critical. A competent person must review and approve the template before it can be used.', p_type.code using errcode = '22023'; end if;
  if p_mode = 'contingency' then
    if p_type.route = 'none' then raise exception 'Tags and analytical reports need no contingency numbers' using errcode = '22023'; end if;
    v_state := 'issued';
  elsif p_type.anchor in ('period','shift') then
    if p_from is null or p_to is null then raise exception 'Choose the dates' using errcode = '22023'; end if;
    if p_to < p_from or p_to - p_from > 1100 then raise exception 'Check the dates' using errcode = '22023'; end if;
    if p_type.anchor = 'shift' and nullif(btrim(p_shift), '') is null then raise exception 'Choose the shift' using errcode = '22023'; end if;
    v_label := case when p_from = p_to then to_char(p_from, 'DD Mon YYYY') else to_char(p_from, 'DD Mon YYYY') || ' to ' || to_char(p_to, 'DD Mon YYYY') end
      || coalesce(', ' || nullif(btrim(p_shift), ''), '') || coalesce(', ' || (select m.machine_name from public.machines m where m.id = p_machine and m.company_id = p_company), '');
  elsif p_type.anchor <> 'none' then
    if p_anchor is null then raise exception 'Choose the record this document is for' using errcode = '22023'; end if;
    v_label := private.doc_anchor_label(p_company, p_type.anchor, p_anchor);
    if v_label is null and not exists (select 1 from private.doc_anchor_catalog() a where a.key = p_type.anchor) then raise exception 'Unknown record type' using errcode = '22023'; end if;
  end if;
  if p_machine is not null and not exists (select 1 from public.machines m where m.id = p_machine and m.company_id = p_company) then raise exception 'Machine not found' using errcode = '22023'; end if;
  if p_assigned is not null and not exists (select 1 from public.app_users u where u.id = p_assigned and u.company_id = p_company and u.is_active and u.dealer_id is null and private.doc_allowed(p_type, u.role, 'fill')) then
    raise exception 'That person may not fill in this document' using errcode = '22023'; end if;
  insert into public.doc_instances(company_id, type_id, version_id, code, instance_number, mode, state, anchor_type, anchor_id, anchor_label, period_from, period_to, shift_name, machine_id, trigger_key, assigned_to, due_at, created_by, issued_at)
    values (p_company, p_type.id, t.id, p_type.code, private.doc_next_number(p_company, p_type.code), p_mode, v_state, p_type.anchor, case when p_type.anchor in ('none','period','shift') then null else p_anchor end, v_label,
      p_from, p_to, nullif(btrim(p_shift), ''), p_machine, p_trigger, p_assigned, p_due, p_actor, case when v_state = 'issued' then now() end) returning * into v;
  if p_mode <> 'contingency' then
    v_content := private.doc_values(p_company, t.spec, p_type.anchor, v.anchor_id, p_from, p_to, v.shift_name, p_machine, true) || jsonb_build_object('sop', private.doc_sops(p_company, p_type.sop_area));
    update public.doc_instances set missing_count = jsonb_array_length(private.doc_missing(v.id, t.spec, v_content)) where id = v.id returning * into v;
    -- A tag or an analytical report is complete when generated: keep the figures it was printed with.
    if p_type.route = 'none' then insert into public.doc_snapshots(instance_id, company_id, content) values (v.id, p_company, v_content); end if;
  end if;
  insert into public.doc_status_history(company_id, instance_id, from_state, to_state, reason, actor_id, actor_name) values (p_company, v.id, null, v_state, p_trigger, p_actor, coalesce(p_name, 'Automatic'));
  return v;
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Automatic generation. A document can never block or roll back the shop-floor transaction that caused it.
-- ---------------------------------------------------------------------------------------------------------------
create function private.doc_run_job(p_job uuid) returns void language plpgsql security definer set search_path = public, private, pg_catalog as $$
declare j public.doc_generation_jobs%rowtype; t public.doc_types%rowtype; r public.doc_trigger_rules%rowtype; v public.doc_instances%rowtype; v_error text;
begin
  select * into j from public.doc_generation_jobs where id = p_job and state in ('queued','failed') for update skip locked; if not found then return; end if;
  select * into t from public.doc_types where id = j.type_id;
  begin
    v := private.doc_generate(j.company_id, t, j.anchor_id, j.period_from, j.period_to, j.shift_name, j.machine_id, 'prefilled', auth.uid(), null, j.trigger_key, null, j.due_at);
    update public.doc_generation_jobs set state = 'done', attempts = attempts + 1, instance_id = v.id, last_error = null, updated_at = now() where id = j.id;
    select * into r from public.doc_trigger_rules where company_id = j.company_id and trigger_key = j.trigger_key and type_id = j.type_id;
    if cardinality(coalesce(r.notify_roles, '{}')) > 0 then
      perform private.fsf_notify(j.company_id, r.notify_roles, null, 'document_ready', 'info', t.title || ' ready', v.instance_number || coalesce(' for ' || v.anchor_label, ''), '/documents/generated/' || v.id, 'document', v.id, 'doc:' || v.id, auth.uid());
    end if;
  exception when others then
    get stacked diagnostics v_error = message_text;
    update public.doc_generation_jobs set state = 'failed', attempts = attempts + 1, last_error = left(v_error, 500), updated_at = now() where id = j.id;
  end;
end $$;

create function private.doc_fire(p_company uuid, p_key text, p_anchor uuid, p_from date, p_to date, p_shift text, p_machine uuid, p_scope text) returns integer language plpgsql security definer set search_path = public, private, pg_catalog as $$
declare r record; v_job uuid; v_n integer := 0;
begin
  for r in select x.type_id, x.due_minutes from public.doc_trigger_rules x join public.doc_types t on t.id = x.type_id and t.active
      where x.company_id = p_company and x.trigger_key = p_key and x.enabled and exists (select 1 from public.doc_template_versions v where v.type_id = t.id and v.state = 'approved') loop
    insert into public.doc_generation_jobs(company_id, trigger_key, type_id, anchor_id, period_from, period_to, shift_name, machine_id, due_at, dedupe_key)
      values (p_company, p_key, r.type_id, p_anchor, p_from, p_to, p_shift, p_machine, now() + make_interval(mins => r.due_minutes), p_key || ':' || r.type_id || ':' || p_scope)
      on conflict (company_id, dedupe_key) do nothing returning id into v_job;
    if v_job is not null then perform private.doc_run_job(v_job); v_n := v_n + 1; end if;
    v_job := null;
  end loop;
  return v_n;
end $$;

-- when_col null: the row was created. '*': the column was filled in. Otherwise: the column reached one of these values.
create function private.doc_trigger_catalog() returns table(key text, label text, anchor text, table_name text, id_col text, when_col text, vals text[]) language sql immutable set search_path = pg_catalog as $$
  values ('scrap_request','Scrap requirement raised','scrap_request','foundry_scrap_requests','id',null::text,null::text[]),
  ('scrap_receipt','Scrap vehicle received','scrap_receipt','foundry_scrap_receipts','id',null,null),
  ('scrap_accepted','Scrap accepted','scrap_receipt','foundry_scrap_receipts','id','status','{completed}'),
  ('heat_created','Melt batch created','heat','foundry_batches','id',null,null),
  ('heat_cast','Casting completed','heat','foundry_batches','id','status','{cast}'),
  ('heat_ready','Billet batch released','heat','foundry_batches','id','status','{ready}'),
  ('billet_allocated','Billets allocated to a job','job','foundry_billets','production_job_id','status','{allocated}'),
  ('billet_issued','Billets issued to a press','job','production_billet_issues','production_job_id',null,null),
  ('die_required','Die required','die_prep','die_preparations','id',null,null),
  ('die_issued','Die issued','die_prep','die_preparations','id','status','{issued}'),
  ('die_returned','Die returned','die_prep','die_preparations','id','status','{returned}'),
  ('die_trial','Die trial recorded','die_trial','die_trials','id',null,null),
  ('job_ready','Production order released','job','production_jobs','id','status','{ready}'),
  ('job_started','Extrusion run started','job','production_jobs','id','status','{in_progress}'),
  ('job_completed','Extrusion run completed','job','production_jobs','id','status','{completed}'),
  ('ageing_created','Ageing batch loaded','ageing','treatment_batches','id',null,null),
  ('ageing_ended','Ageing completed','ageing','treatment_batches','id','status','{ended}'),
  ('ncr_opened','Quality failure recorded','ncr','quality_ncrs','id','status','{open}'),
  ('hold_opened','Material placed on hold','hold','quality_containments','id',null,null),
  ('inspection_rejected','Material rejected','inspection','quality_inspections','id','status','{rejected}'),
  ('inspection_approved','Material approved','inspection','quality_inspections','id','status','{approved}'),
  ('secondary_created','Secondary operation scheduled','finishing','finishing_jobs','id','status','{planned,in_process}'),
  ('packing_created','Packaging started','packing','packaging_jobs','id',null,null),
  ('bundle_created','Bundle created','bundle','prepared_physical_bundles','id',null,null),
  ('dispatch_created','Dispatch raised','dispatch','dispatches','id',null,null),
  ('loading_done','Loading completed','dispatch','loading_sessions','dispatch_id','status','{completed}'),
  ('gate_exit','Vehicle left the gate','dispatch','gate_visits','dispatch_id','exited_at','{*}'),
  ('breakdown_open','Machine breakdown','breakdown','breakdown_logs','id',null,null),
  ('breakdown_resolved','Breakdown resolved','breakdown','breakdown_logs','id','status','{resolved}'),
  ('work_order_created','Maintenance work order raised','work_order','maintenance_work_orders','id',null,null),
  ('pm_due','Preventive maintenance due','pm','pm_work_orders','id',null,null),
  ('grn_created','Goods received','grn','purchase_receipts','id',null,null),
  ('order_confirmed','Sales order confirmed','order','orders','id',null,null),
  ('complaint_opened','Customer complaint registered','complaint','customer_complaints','id',null,null),
  ('incident_reported','Safety incident reported','incident','safety_incidents','id',null,null),
  ('shift_start','Press operator signed in','shift','press_crew_sessions','machine_id',null,null),
  ('job_running','Extrusion run started (shift log)','shift','production_jobs','machine_id','status','{in_progress}'),
  ('shift_closed','Shift handed over','shift','shift_handovers','id',null,null)
$$;

create function private.doc_shift_now(p_at timestamptz) returns text language sql immutable set search_path = pg_catalog as $$
  select case when extract(hour from p_at at time zone 'Asia/Kolkata') between 6 and 13 then 'Shift A (06:00-14:00)' when extract(hour from p_at at time zone 'Asia/Kolkata') between 14 and 21 then 'Shift B (14:00-22:00)' else 'Shift C (22:00-06:00)' end
$$;

create function private.doc_source_event() returns trigger language plpgsql security definer set search_path = public, private, pg_catalog as $$
declare c record; n jsonb := to_jsonb(new); o jsonb; v_hit boolean; v_id uuid; v_day date; v_shift text; v_machine uuid; v_company uuid := (to_jsonb(new) ->> 'company_id')::uuid;
begin
  if not exists (select 1 from public.doc_trigger_rules r join public.doc_template_versions v on v.type_id = r.type_id and v.state = 'approved' where r.company_id = v_company and r.enabled) then return null; end if;
  if tg_op = 'UPDATE' then o := to_jsonb(old); end if;
  for c in select * from private.doc_trigger_catalog() t where t.table_name = tg_table_name loop
    begin
      v_hit := case when c.when_col is null then tg_op = 'INSERT' when c.vals = '{*}' then n ->> c.when_col is not null and o ->> c.when_col is null
        else n ->> c.when_col = any(c.vals) and (o is null or not coalesce(o ->> c.when_col = any(c.vals), false)) end;
      v_id := (n ->> c.id_col)::uuid;
      if not coalesce(v_hit, false) or v_id is null then continue; end if;
      if c.anchor = 'shift' then
        if c.key = 'shift_start' and n ->> 'crew_role' <> 'operator' then continue; end if;
        if c.key = 'shift_closed' then v_day := ((n ->> 'period_start')::timestamptz at time zone 'Asia/Kolkata')::date; v_shift := n ->> 'shift_label'; v_machine := null;
        else v_day := private.business_today(); v_shift := private.doc_shift_now(now()); v_machine := v_id; end if;
        perform private.doc_fire(v_company, c.key, null, v_day, v_day, v_shift, v_machine, coalesce(v_machine, v_id)::text || ':' || v_day || ':' || coalesce(v_shift, ''));
      else perform private.doc_fire(v_company, c.key, v_id, null, null, null, null, v_id::text); end if;
    exception when others then
      raise warning 'Document trigger % failed: %', c.key, sqlerrm;
    end;
  end loop;
  return null;
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Control gates. Printing a document never satisfies one: it must be verified (or approved, where approval is required),
-- on an approved template, for this exact record.
-- ---------------------------------------------------------------------------------------------------------------
create function private.doc_gate_catalog() returns table(key text, label text, anchor text, table_name text, id_col text, when_col text, vals text[]) language sql immutable set search_path = pg_catalog as $$
  values ('job_start','Start an extrusion run','job','production_jobs','id','status','{in_progress}'::text[]),
  ('job_complete','Complete an extrusion run','job','production_jobs','id','status','{completed}'),
  ('heat_cast','Cast a melt batch','heat','foundry_batches','id','status','{cast}'),
  ('heat_release','Release billets','heat','foundry_batches','id','status','{ready}'),
  ('billet_issue','Issue a billet to a job','job','production_billet_issues','production_job_id',null,null),
  ('die_issue','Issue a die','die_prep','die_preparations','id','status','{issued}'),
  ('ageing_start','Start an ageing cycle','ageing','treatment_batches','id','status','{running}'),
  ('ageing_release','Release an ageing batch','ageing','treatment_batches','id','status','{released,partially_released}'),
  ('packing_finish','Finish a packing job','packing','packaging_jobs','id','status','{completed}'),
  ('dispatch_leave','Send a dispatch','dispatch','dispatches','id','delivery_status','{dispatched}'),
  ('machine_restart','Return a machine to work after a breakdown','breakdown','breakdown_logs','id','status','{resolved}'),
  ('ncr_close','Close a non-conformance','ncr','quality_ncrs','id','status','{closed}')
$$;
create function private.doc_gate_open_items(p_company uuid, p_gate text, p_anchor text, p_id uuid) returns jsonb language sql stable security definer set search_path = pg_catalog as $$
  select coalesce(jsonb_agg(jsonb_build_object('code', t.code, 'title', t.title, 'state', coalesce((select i.state || case when jsonb_array_length(i.failed) > 0 then ', but a check failed' else '' end from public.doc_instances i where i.type_id = t.id and i.anchor_type = p_anchor and i.anchor_id = p_id and i.state not in ('cancelled','superseded') order by i.created_at desc limit 1), 'not generated')) order by t.code), '[]')
    from public.doc_gate_requirements g join public.doc_types t on t.id = g.type_id and t.active
    where g.company_id = p_company and g.gate_key = p_gate and g.enabled
      and not exists (select 1 from public.doc_instances i join public.doc_template_versions v on v.id = i.version_id and v.approved_at is not null where i.type_id = t.id and i.anchor_type = p_anchor and i.anchor_id = p_id
        and (i.state in ('approved','archived') or (t.route = 'verify' and i.state = 'verified')) and not i.has_discrepancy and i.failed = '[]')
$$;
create function private.doc_gate_event() returns trigger language plpgsql security definer set search_path = public, private, pg_catalog as $$
declare c record; n jsonb := to_jsonb(new); o jsonb; v_open jsonb; v_override uuid; v_company uuid := (to_jsonb(new) ->> 'company_id')::uuid; v_id uuid;
begin
  if not exists (select 1 from public.doc_gate_requirements g where g.company_id = v_company and g.enabled) then return new; end if;
  if tg_op = 'UPDATE' then o := to_jsonb(old); end if;
  for c in select * from private.doc_gate_catalog() g where g.table_name = tg_table_name loop
    if not coalesce(case when c.when_col is null then tg_op = 'INSERT' else n ->> c.when_col = any(c.vals) and (o is null or not coalesce(o ->> c.when_col = any(c.vals), false)) end, false) then continue; end if;
    v_id := (n ->> c.id_col)::uuid;
    v_open := private.doc_gate_open_items(v_company, c.key, c.anchor, v_id);
    if jsonb_array_length(v_open) = 0 then continue; end if;
    update public.doc_gate_overrides set state = 'used', used_at = now() where company_id = v_company and gate_key = c.key and anchor_id = v_id and state = 'approved' returning id into v_override;
    if v_override is null then
      raise exception '% is blocked. Still needed: %', c.label, (select string_agg((x ->> 'code') || ' ' || (x ->> 'title') || ' (' || replace(x ->> 'state', '_', ' ') || ')', ', ') from jsonb_array_elements(v_open) x) using errcode = '23514', hint = 'document_gate:' || c.key;
    end if;
  end loop;
  return new;
end $$;
do $$
declare t text;
begin
  for t in select distinct table_name from private.doc_trigger_catalog() loop execute format('create trigger zz_doc_source_event after insert or update on public.%I for each row execute function private.doc_source_event()', t); end loop;
  for t in select distinct table_name from private.doc_gate_catalog() loop execute format('create trigger zz_doc_gate before insert or update on public.%I for each row execute function private.doc_gate_event()', t); end loop;
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Reconciliation. In minus every recorded out. A missing weight is "Not weighed", never zero; a difference is judged only
-- against a tolerance both a technical and a management approver have signed.
-- ---------------------------------------------------------------------------------------------------------------
create function private.doc_reconcile(p_company uuid, p_from date, p_to date, p_stage text) returns table(label text, on_date date, input_kg numeric, good_kg numeric, scrap_kg numeric, other_kg numeric, difference_kg numeric, difference_percent numeric, allowed_percent numeric, result text)
language sql stable security definer set search_path = pg_catalog as $$
  with x as (
    select b.batch_number l, b.production_date d, c.charged_kg i, c.measured_good_weight_kg g, c.measured_reject_kg s, case when c.id is not null then coalesce(c.dross_kg, 0) + coalesce(c.melt_loss_kg, 0) end r
      from public.foundry_batches b left join public.foundry_cast_results c on c.foundry_batch_id = b.id where p_stage = 'foundry' and b.company_id = p_company and b.production_date between p_from and p_to and b.status in ('cast','homogenizing','ready','issued')
    union all
    select b.batch_number, b.production_date, c.measured_good_weight_kg, k.held, k.scrap, k.issued from public.foundry_batches b left join public.foundry_cast_results c on c.foundry_batch_id = b.id
      left join lateral (select sum(coalesce(f.measured_weight_kg, f.weight_kg)) filter (where f.status in ('cast','allocated')) held, sum(coalesce(f.measured_weight_kg, f.weight_kg)) filter (where f.status = 'scrap') scrap, sum(coalesce(f.measured_weight_kg, f.weight_kg)) filter (where f.status in ('issued','consumed')) issued
        from public.foundry_billets f where f.foundry_batch_id = b.id) k on true where p_stage = 'billet' and b.company_id = p_company and b.production_date between p_from and p_to and b.status in ('cast','homogenizing','ready','issued')
    union all
    select j.job_number, (j.completed_at at time zone 'Asia/Kolkata')::date, (select sum(coalesce(f.measured_weight_kg, f.weight_kg)) from public.production_billet_issues i join public.foundry_billets f on f.id = i.billet_id where i.company_id = p_company and i.production_job_id = j.id),
      j.actual_quantity_kg, (select sum(l.weight_kg) from public.production_scrap_lines l where l.company_id = p_company and l.production_job_id = j.id), 0
      from public.production_jobs j where p_stage = 'extrusion' and j.company_id = p_company and j.status = 'completed' and (j.completed_at at time zone 'Asia/Kolkata')::date between p_from and p_to
    union all
    select t.batch_number, (t.ended_at at time zone 'Asia/Kolkata')::date, k.i, k.g, k.s, k.r from public.treatment_batches t join lateral (select sum(quantity_kg) i, sum(accepted_kg) g, sum(rejected_kg) s, sum(coalesce(retreat_kg, 0)) r from public.treatment_inputs where batch_id = t.id) k on true
      where p_stage = 'ageing' and t.company_id = p_company and t.status in ('released','partially_released','rejected','retreatment') and (t.ended_at at time zone 'Asia/Kolkata')::date between p_from and p_to
    union all
    select o.order_number || ' ' || replace(f.finishing_type, '_', ' '), f.received_date, f.input_weight_kg, f.output_weight_kg, f.rejection_weight_kg, 0 from public.finishing_jobs f join public.orders o on o.id = f.order_id
      where p_stage = 'secondary' and f.company_id = p_company and f.status in ('received','completed') and coalesce(f.received_date, f.planned_date) between p_from and p_to
    union all
    select o.order_number, max((j.completed_at at time zone 'Asia/Kolkata')::date), sum(j.actual_quantity_kg), (select sum(b.gross_weight_kg - coalesce(b.tare_weight_kg, 0)) from public.prepared_physical_bundles b where b.company_id = p_company and b.order_id = o.id), 0, 0
      from public.orders o join public.production_jobs j on j.order_id = o.id and j.status = 'completed' where p_stage = 'packing' and o.company_id = p_company and o.current_stage in ('packing','dispatched','delivered','payment_pending','closed') and (j.completed_at at time zone 'Asia/Kolkata')::date between p_from and p_to group by o.id, o.order_number
    union all
    select o.order_number, max((b.recorded_at at time zone 'Asia/Kolkata')::date), sum(b.gross_weight_kg - coalesce(b.tare_weight_kg, 0)), sum(b.gross_weight_kg - coalesce(b.tare_weight_kg, 0)) filter (where b.dispatch_id is null), 0, coalesce(sum(b.gross_weight_kg - coalesce(b.tare_weight_kg, 0)) filter (where b.dispatch_id is not null), 0)
      from public.prepared_physical_bundles b join public.orders o on o.id = b.order_id where p_stage = 'fg' and b.company_id = p_company and (b.recorded_at at time zone 'Asia/Kolkata')::date between p_from and p_to group by o.id, o.order_number
    union all
    select d.dispatch_number, d.dispatch_date, d.total_weight_kg, (select sum(r.received_kg) from public.delivery_receipts r where r.dispatch_id = d.id and r.superseded_at is null), 0, coalesce((select sum(r.damaged_kg) from public.delivery_receipts r where r.dispatch_id = d.id and r.superseded_at is null), 0)
      from public.dispatches d where p_stage = 'dispatch' and d.company_id = p_company and d.delivery_status in ('delivered','damaged') and d.dispatch_date between p_from and p_to),
  y as (select x.*, case when x.i is not null and x.g is not null then round(x.i - x.g - coalesce(x.s, 0) - coalesce(x.r, 0), 3) end diff,
      (select t.percent from public.doc_tolerances t where t.company_id = p_company and t.stage = p_stage and t.technical_at is not null and t.management_at is not null and t.retired_at is null and t.effective_from <= coalesce(x.d, p_to) order by t.effective_from desc, t.created_at desc limit 1) tol from x)
  select y.l, y.d, round(y.i, 3), round(y.g, 3), round(y.s, 3), round(y.r, 3), y.diff, round(100 * y.diff / nullif(y.i, 0), 2), y.tol,
    case when y.diff is null then 'Not weighed' when y.diff = 0 then 'Balanced' when y.tol is null then 'Difference. No approved tolerance' when abs(y.diff) <= y.tol * y.i / 100 then 'Within approved tolerance' else 'Unexplained difference' end
  from y order by y.d, y.l
$$;

create function private.doc_plant_summary(p_company uuid, p_from date, p_to date) returns table(label text, area text, quantity numeric, unit text, records bigint) language sql stable security definer set search_path = pg_catalog as $$
  with j as (select * from public.production_jobs where company_id = p_company and status = 'completed' and (completed_at at time zone 'Asia/Kolkata')::date between p_from and p_to),
  b as (select j.id, j.actual_quantity_kg out_kg, (select sum(coalesce(f.measured_weight_kg, f.weight_kg)) from public.production_billet_issues i join public.foundry_billets f on f.id = i.billet_id where i.company_id = p_company and i.production_job_id = j.id) in_kg from j),
  h as (select c.* from public.foundry_batches x join public.foundry_cast_results c on c.foundry_batch_id = x.id where x.company_id = p_company and x.production_date between p_from and p_to and x.status <> 'cancelled'),
  q as (select * from public.quality_inspections where company_id = p_company and status <> 'reversed' and (inspection_date at time zone 'Asia/Kolkata')::date between p_from and p_to),
  d as (select * from public.dispatches where company_id = p_company and dispatch_date between p_from and p_to and delivery_status not in ('pending','returned')),
  k as (select * from public.breakdown_logs where company_id = p_company and breakdown_date between p_from and p_to),
  s as (select * from public.safety_incidents where company_id = p_company and (occurred_at at time zone 'Asia/Kolkata')::date between p_from and p_to)
  select 'Good billets cast', 'Foundry', sum(measured_good_weight_kg), 'kg', count(*) from h
  union all select 'Foundry metal recovery', 'Foundry', round(100 * sum(measured_good_weight_kg) / nullif(sum(charged_kg) filter (where measured_good_weight_kg is not null), 0), 2), '%', count(*) from h
  union all select 'Extruded output', 'Extrusion', sum(actual_quantity_kg), 'kg', count(*) from j
  union all select 'Extrusion recovery', 'Extrusion', round(100 * sum(out_kg) filter (where in_kg is not null) / nullif(sum(in_kg), 0), 2), '%', count(*) filter (where in_kg is not null) from b
  union all select 'Press stoppage', 'Extrusion', (select round(sum(extract(epoch from z.ends_at - z.starts_at)) / 60) from public.press_stops z where z.company_id = p_company and z.ends_at is not null and (z.starts_at at time zone 'Asia/Kolkata')::date between p_from and p_to), 'min', (select count(*) from public.press_stops z where z.company_id = p_company and (z.starts_at at time zone 'Asia/Kolkata')::date between p_from and p_to)
  union all select 'Inspections accepted', 'Quality', round(100.0 * count(*) filter (where status = 'approved') / nullif(count(*) filter (where status in ('approved','rejected','rework')), 0), 1), '%', count(*) from q
  union all select 'Dispatched', 'Dispatch', sum(total_weight_kg), 'kg', count(*) from d
  union all select 'Breakdowns still open', 'Maintenance', count(*) filter (where status in ('open','in_progress')), 'open', count(*) from k
  union all select 'Safety incidents', 'Safety', count(*), 'reported', count(*) from s
  union all select 'Lost-time incidents', 'Safety', count(*) filter (where lost_time), 'reported', count(*) from s
$$;


commit;
