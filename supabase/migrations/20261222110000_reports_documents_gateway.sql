-- Reports & Documents Centre gateway: document_command() for every change and document_read() for every screen.
-- Both check the signed-in user's role against the document type on the server.
begin;
set local lock_timeout = '10s';

create function private.doc_get(p_company uuid, p_role text, p_id uuid, p_kind text, p_lock boolean) returns public.doc_instances language plpgsql volatile security definer set search_path = pg_catalog as $$
declare v public.doc_instances%rowtype; t public.doc_types%rowtype;
begin
  if p_lock then select * into v from public.doc_instances where id = p_id and company_id = p_company for update; else select * into v from public.doc_instances where id = p_id and company_id = p_company; end if;
  if not found then raise exception 'Document not found' using errcode = '22023'; end if;
  select * into t from public.doc_types where id = v.type_id;
  if not private.doc_allowed(t, p_role, 'view') then raise exception 'Document not found' using errcode = '22023'; end if;
  if not private.doc_allowed(t, p_role, p_kind) then raise exception 'Your role may not do this to %', v.code using errcode = '42501'; end if;
  return v;
end $$;

create function private.doc_content(p_i public.doc_instances, p_money boolean) returns jsonb language plpgsql stable security definer set search_path = pg_catalog as $$
declare v jsonb; s jsonb; v_sop jsonb;
begin
  select spec into s from public.doc_template_versions where id = (p_i).version_id;
  select content into v from public.doc_snapshots where instance_id = (p_i).id;
  if found and (p_i).state not in ('draft','generated','issued','in_progress','returned') or (found and (select route from public.doc_types where id = (p_i).type_id) = 'none') then return private.doc_strip(s, v, p_money); end if;
  select private.doc_sops(t.company_id, t.sop_area) into v_sop from public.doc_types t where t.id = (p_i).type_id;
  if (p_i).mode = 'contingency' and (p_i).anchor_id is null and (p_i).period_from is null then return jsonb_build_object('values', '{}'::jsonb, 'rows', '{}'::jsonb, 'hidden', '[]'::jsonb, 'sop', v_sop); end if;
  return private.doc_values((p_i).company_id, s, (p_i).anchor_type, (p_i).anchor_id, (p_i).period_from, (p_i).period_to, (p_i).shift_name, (p_i).machine_id, p_money) || jsonb_build_object('sop', v_sop);
end $$;

create function private.doc_recount(p_id uuid) returns integer language plpgsql security definer set search_path = pg_catalog as $$
declare i public.doc_instances%rowtype; v_n integer; s jsonb;
begin
  select * into i from public.doc_instances where id = p_id; select spec into s from public.doc_template_versions where id = i.version_id;
  v_n := jsonb_array_length(private.doc_missing(p_id, s, private.doc_content(i, true)));
  update public.doc_instances set missing_count = v_n where id = p_id and missing_count <> v_n;
  return v_n;
end $$;

create function private.doc_set_state(p_i public.doc_instances, p_to text, p_actor uuid, p_name text, p_reason text) returns void language plpgsql security definer set search_path = pg_catalog as $$
begin
  perform private.doc_log(p_i, p_to, p_actor, p_name, p_reason);
  update public.doc_instances set state = p_to, row_version = row_version + 1, resume_state = case when p_to = 'on_hold' then (p_i).state end where id = (p_i).id;
end $$;

-- A finished amendment takes the place of the original; the original stays readable.
create function private.doc_finish(p_id uuid, p_actor uuid, p_name text) returns void language plpgsql security definer set search_path = pg_catalog as $$
declare i public.doc_instances%rowtype; o public.doc_instances%rowtype;
begin
  select * into i from public.doc_instances where id = p_id;
  if i.amends_id is null then return; end if;
  select * into o from public.doc_instances where id = i.amends_id for update;
  if o.state <> 'superseded' then
    perform private.doc_log(o, 'superseded', p_actor, p_name, 'Replaced by revision ' || i.revision);
    update public.doc_instances set state = 'superseded', superseded_by = i.id, row_version = row_version + 1 where id = o.id;
  end if;
end $$;

create function private.doc_save_entries(p_i public.doc_instances, p_entries jsonb, p_source text, p_reason text, p_actor uuid, p_name text) returns integer language plpgsql security definer set search_path = public, private, pg_catalog as $$
declare e jsonb; f record; s jsonb; v_old public.doc_entries%rowtype; v_raw jsonb; v_text text; v_row text; v_n integer := 0; t text; n numeric; d date; ts timestamptz; y boolean; v_old_text text;
begin
  if jsonb_typeof(p_entries) is distinct from 'array' or jsonb_array_length(p_entries) > 3000 then raise exception 'Too many values in one save' using errcode = '22023'; end if;
  select spec into s from public.doc_template_versions where id = (p_i).version_id;
  for e in select value from jsonb_array_elements(p_entries) loop
    select * into f from private.doc_fields(s) x where x.block_key = e ->> 'b' and x.field_key = e ->> 'f';
    if not found then raise exception 'This template has no such field' using errcode = '22023'; end if;
    if f.src is not null then raise exception '"%" comes from its source record. Correct it there.', f.label using errcode = '22023'; end if;
    v_row := coalesce(e ->> 'r', '');
    if (f.kind = 'column') <> (v_row <> '') or length(v_row) > 200 then raise exception 'Check the line for "%"', f.label using errcode = '22023'; end if;
    v_raw := e -> 'v'; v_text := nullif(btrim(coalesce(v_raw #>> '{}', '')), ''); t := null; n := null; d := null; ts := null; y := null;
    if v_text is not null then
      begin
        case f.ftype
          when 'num' then n := v_text::numeric; when 'money' then n := v_text::numeric; when 'int' then n := v_text::numeric;
          when 'date' then d := v_text::date; when 'datetime' then ts := v_text::timestamptz; when 'yn' then y := v_text::boolean;
          when 'time' then t := to_char(v_text::time, 'HH24:MI');
          else t := v_text;
        end case;
      exception when others then raise exception '"%" is not a valid % value', f.label, case f.ftype when 'num' then 'number' when 'int' then 'whole number' when 'money' then 'amount' when 'yn' then 'yes or no' else f.ftype end using errcode = '22023'; end;
      if n is not null and (n = 'NaN'::numeric or abs(n) > 1e12) then raise exception '"%" is out of range', f.label using errcode = '22023'; end if;
      if f.ftype = 'int' and n <> trunc(n) then raise exception '"%" must be a whole number', f.label using errcode = '22023'; end if;
      if f.ftype = 'pick' and not f.opts ? t then raise exception '"%" must be one of the listed choices', f.label using errcode = '22023'; end if;
      if f.ftype = 'check' and t not in ('yes','no','na') then raise exception 'Answer "%" with yes, no or not applicable', f.label using errcode = '22023'; end if;
      if length(coalesce(t, '')) > (case f.ftype when 'note' then 4000 else 500 end) then raise exception '"%" is too long', f.label using errcode = '22023'; end if;
      if d is not null and d not between date '2000-01-01' and date '2100-01-01' then raise exception '"%" is not a sensible date', f.label using errcode = '22023'; end if;
    end if;
    select * into v_old from public.doc_entries where instance_id = (p_i).id and block_key = f.block_key and row_key = v_row and field_key = f.field_key;
    if found then
      if v_text is not null and (v_old.value_text, v_old.value_number, v_old.value_date, v_old.value_at, v_old.value_yes) is not distinct from (t, n, d, ts, y) then continue; end if;
      v_old_text := private.doc_entry_json(v_old) #>> '{}';
      insert into public.doc_entry_changes(company_id, instance_id, block_key, row_key, field_key, old_value, new_value, reason, changed_by, changed_by_name) values ((p_i).company_id, (p_i).id, f.block_key, v_row, f.field_key, v_old_text, coalesce(t, n::text, d::text, ts::text, y::text), p_reason, p_actor, p_name);
      if v_text is null then delete from public.doc_entries where id = v_old.id;
      else update public.doc_entries set value_text = t, value_number = n, value_date = d, value_at = ts, value_yes = y, source = p_source, recorded_by = p_actor, recorded_by_name = p_name, recorded_at = now() where id = v_old.id; end if;
      v_n := v_n + 1;
    elsif v_text is not null then
      insert into public.doc_entries(company_id, instance_id, block_key, row_key, field_key, value_text, value_number, value_date, value_at, value_yes, unit, source, recorded_by, recorded_by_name)
        values ((p_i).company_id, (p_i).id, f.block_key, v_row, f.field_key, t, n, d, ts, y, f.unit, p_source, p_actor, p_name);
      v_n := v_n + 1;
    end if;
  end loop;
  return v_n;
end $$;

create function private.doc_next_run(p_cadence text, p_every integer, p_after date) returns date language sql immutable set search_path = pg_catalog as $$
  select case p_cadence when 'weekly' then date_trunc('week', p_after)::date + 7 when 'monthly' then (date_trunc('month', p_after) + interval '1 month')::date when 'quarterly' then (date_trunc('quarter', p_after) + interval '3 months')::date
    when 'annual' then case when extract(month from p_after) >= 4 then make_date(extract(year from p_after)::integer + 1, 4, 1) else make_date(extract(year from p_after)::integer, 4, 1) end when 'custom' then p_after + p_every else p_after + 1 end
$$;
-- A schedule that runs on day D reports the last complete period before D. The annual period is the financial year.
create function private.doc_run_schedule(p_id uuid, p_actor uuid, p_name text) returns uuid language plpgsql security definer set search_path = public, private, pg_catalog as $$
declare s public.doc_schedules%rowtype; t public.doc_types%rowtype; v public.doc_instances%rowtype; v_from date; v_to date; v_error text; v_day date := private.business_today(); v_due date; v_shift text; v_id uuid;
begin
  select * into s from public.doc_schedules where id = p_id for update skip locked; if not found then return null; end if;
  select * into t from public.doc_types where id = s.type_id; v_due := least(s.next_run_on, v_day);
  v_to := v_due - 1;
  v_from := case s.cadence when 'weekly' then v_due - 7 when 'monthly' then (date_trunc('month', v_to))::date when 'quarterly' then (date_trunc('quarter', v_to))::date
    when 'annual' then case when extract(month from v_to) >= 4 then make_date(extract(year from v_to)::integer, 4, 1) else make_date(extract(year from v_to)::integer - 1, 4, 1) end when 'custom' then v_due - s.every_days else v_to end;
  if s.cadence = 'shift_end' then v_from := v_day; v_to := v_day; v_shift := private.doc_shift_now(now() - interval '1 hour'); end if;
  begin
    if t.anchor not in ('period','shift','none') then raise exception '% is for one record and cannot be scheduled', t.code; end if;
    if not exists (select 1 from public.doc_template_versions x where x.type_id = t.id and x.state = 'approved') then raise exception 'The template of % is not approved yet', t.code; end if;
    v := private.doc_generate(s.company_id, t, null, v_from, v_to, coalesce(v_shift, case when t.anchor = 'shift' then 'All shifts' end), null, 'prefilled', p_actor, p_name, 'schedule:' || s.cadence, null, null);
    -- Only recipients who may open the document are told about it.
    perform private.fsf_notify(s.company_id, (select array_agg(r) from unnest(s.recipient_roles) r where private.doc_allowed(t, r, 'view')), (select array_agg(u.id) from public.app_users u where u.id = any(s.recipient_users) and u.company_id = s.company_id and u.is_active and private.doc_allowed(t, u.role, 'view')),
      'document_ready', 'info', t.title || ' ready', v.instance_number || coalesce(' for ' || v.anchor_label, ''), '/documents/generated/' || v.id, 'document', v.id, 'doc:' || v.id, p_actor);
    v_id := v.id;
  exception when others then get stacked diagnostics v_error = message_text; end;
  update public.doc_schedules set last_run_at = now(), last_error = left(v_error, 300), next_run_on = private.doc_next_run(cadence, every_days, v_day), updated_at = now() where id = s.id;
  if v_error is not null then
    perform private.fsf_notify(s.company_id, array['owner','admin'], null, 'document_schedule_failed', 'warning', 'Scheduled ' || t.title || ' failed', left(v_error, 200), '/documents/schedules', 'doc_schedule', s.id, 'doc-schedule:' || s.id || ':' || v_day, p_actor);
  end if;
  return v_id;
end $$;

create function public.document_command(p_command text, p_payload jsonb) returns jsonb language plpgsql volatile security definer set search_path = public, private, pg_catalog as $$
declare
  a jsonb := private.olo_actor(private.olo_reader_roles()); v_actor uuid := (a ->> 'actor')::uuid; v_company uuid := (a ->> 'company')::uuid; v_role text := a ->> 'role'; v_name text := a ->> 'name';
  p jsonb := coalesce(p_payload, '{}'); i public.doc_instances%rowtype; t public.doc_types%rowtype; v public.doc_template_versions%rowtype; n public.doc_instances%rowtype; g record; j public.doc_print_jobs%rowtype; o public.doc_gate_overrides%rowtype; k public.doc_tolerances%rowtype; s public.doc_standards%rowtype;
  v_id uuid; v_ids uuid[] := '{}'; v_reason text := nullif(btrim(p ->> 'reason'), ''); v_note text := nullif(btrim(p ->> 'note'), ''); v_n integer; v_missing jsonb; v_text text; v_boss boolean; v_admin boolean; v_roles text[]; v_step text;
begin
  v_admin := v_role in ('owner','admin'); v_boss := v_admin or v_role = 'factory_manager';
  if v_role = 'viewer' and p_command not in ('favourite','log') then raise exception 'Your role can only read documents' using errcode = '42501'; end if;
  if length(coalesce(v_reason, '')) > 500 or length(coalesce(v_note, '')) > 500 then raise exception 'Keep the note under 500 characters' using errcode = '22023'; end if;
  if p ? 'id' then v_id := (p ->> 'id')::uuid; end if;

  -- ---- create ----
  if p_command in ('generate','contingency') then
    select * into t from public.doc_types where company_id = v_company and code = p ->> 'code'; if not found or not private.doc_allowed(t, v_role, 'view') then raise exception 'Document type not found' using errcode = '22023'; end if;
    if t.class <> 'analysis' and not private.doc_allowed(t, v_role, 'fill') then raise exception 'Your role may not create %', t.code using errcode = '42501'; end if;
    if p_command = 'contingency' then
      if not private.doc_allowed(t, v_role, 'verify') then raise exception 'Your role may not issue contingency numbers' using errcode = '42501'; end if;
      if coalesce((p ->> 'quantity')::integer, 0) not between 1 and 50 then raise exception 'Issue 1 to 50 numbers at a time' using errcode = '22023'; end if;
      if length(coalesce(btrim(p ->> 'issued_to'), '')) < 2 or v_reason is null then raise exception 'Say who receives the blank forms and why' using errcode = '22023'; end if;
      for v_n in 1 .. (p ->> 'quantity')::integer loop
        n := private.doc_generate(v_company, t, null, null, null, null, null, 'contingency', v_actor, v_name, null, null, null);
        update public.doc_instances set paper_issued_to = left(btrim(p ->> 'issued_to'), 120), paper_reason = v_reason where id = n.id; v_ids := v_ids || n.id;
      end loop;
      return jsonb_build_object('ids', to_jsonb(v_ids), 'numbers', (select jsonb_agg(x.instance_number order by x.instance_number) from public.doc_instances x where x.id = any(v_ids)));
    end if;
    if jsonb_typeof(p -> 'anchor_ids') = 'array' then
      if jsonb_array_length(p -> 'anchor_ids') not between 1 and 50 then raise exception 'Choose 1 to 50 records' using errcode = '22023'; end if;
      select array_agg(distinct x.value::uuid) into v_ids from jsonb_array_elements_text(p -> 'anchor_ids') x;
    else v_ids := array[(p ->> 'anchor_id')::uuid]; end if;
    if not coalesce((p ->> 'again')::boolean, false) and t.anchor <> 'none' then
      select x.id, x.instance_number, x.anchor_label into g from public.doc_instances x where x.type_id = t.id and x.state not in ('cancelled','superseded','rejected') and x.anchor_id is not distinct from v_ids[1] and x.period_from is not distinct from (p ->> 'from')::date and x.period_to is not distinct from (p ->> 'to')::date
        and x.shift_name is not distinct from nullif(btrim(p ->> 'shift'), '') and x.machine_id is not distinct from (p ->> 'machine_id')::uuid and (x.anchor_id is not null or x.period_from is not null) and cardinality(v_ids) = 1 order by x.created_at desc limit 1;
      if found then return jsonb_build_object('duplicate', true, 'id', g.id, 'number', g.instance_number, 'label', g.anchor_label); end if;
    end if;
    select '{}'::uuid[] into v_ids where false; v_n := 0;
    for g in select distinct x::uuid anchor from (select value x from jsonb_array_elements_text(case when jsonb_typeof(p -> 'anchor_ids') = 'array' then p -> 'anchor_ids' else '[]' end) union all select p ->> 'anchor_id' where jsonb_typeof(p -> 'anchor_ids') is distinct from 'array') y loop
      n := private.doc_generate(v_company, t, g.anchor, (p ->> 'from')::date, (p ->> 'to')::date, p ->> 'shift', (p ->> 'machine_id')::uuid, 'prefilled', v_actor, v_name, null, (p ->> 'assigned_to')::uuid, (p ->> 'due_at')::timestamptz);
      v_ids := coalesce(v_ids, '{}') || n.id;
    end loop;
    return jsonb_build_object('id', n.id, 'number', n.instance_number, 'ids', to_jsonb(v_ids));

  -- ---- life of one document ----
  elsif p_command in ('issue','start','save','submit','link','assign','discrepancy','attach','amend','cancel','hold','resume','archive') then
    i := private.doc_get(v_company, v_role, v_id, case when p_command in ('hold','resume','cancel','archive') then 'verify' else 'fill' end, true);
    if p ? 'row_version' and (p ->> 'row_version')::integer <> i.row_version then raise exception 'Someone else changed this document. Reload it and try again.' using errcode = '40001'; end if;
    select * into t from public.doc_types where id = i.type_id;
    if p_command in ('issue','start','save','submit') and t.route = 'none' then raise exception 'This document needs no entries' using errcode = '22023'; end if;
    if p_command = 'issue' then
      if i.state not in ('draft','generated') then raise exception 'Already issued' using errcode = '22023'; end if;
      perform private.doc_set_state(i, 'issued', v_actor, v_name, v_note); update public.doc_instances set issued_at = now() where id = i.id;
    elsif p_command = 'start' then
      if i.state not in ('draft','generated','issued') then raise exception 'Already started' using errcode = '22023'; end if;
      perform private.doc_set_state(i, 'in_progress', v_actor, v_name, v_note); update public.doc_instances set started_at = now(), issued_at = coalesce(issued_at, now()) where id = i.id;
    elsif p_command = 'save' then
      if i.state not in ('draft','generated','issued','in_progress','returned') then raise exception 'This document is locked' using errcode = '42501'; end if;
      v_n := private.doc_save_entries(i, p -> 'entries', case when i.mode = 'contingency' or p ->> 'source' = 'paper' then 'paper' else 'digital' end, v_reason, v_actor, v_name);
      if v_n > 0 and i.state <> 'returned' and i.state <> 'in_progress' then perform private.doc_set_state(i, 'in_progress', v_actor, v_name, null); update public.doc_instances set started_at = coalesce(started_at, now()) where id = i.id;
      elsif v_n > 0 then update public.doc_instances set row_version = row_version + 1 where id = i.id; end if;
      perform private.doc_recount(i.id);
    elsif p_command = 'link' then
      -- A form filled on paper with a contingency number is tied to its record when it is typed in.
      if i.mode <> 'contingency' or i.state not in ('issued','in_progress','returned') then raise exception 'Only a contingency form can be linked' using errcode = '22023'; end if;
      if (p ->> 'paper_started_at') is null or (p ->> 'paper_completed_at') is null or (p ->> 'paper_completed_at')::timestamptz > now() then raise exception 'Enter when the paper form was started and completed' using errcode = '22023'; end if;
      if t.anchor not in ('none','period','shift') then
        if private.doc_anchor_label(v_company, t.anchor, (p ->> 'anchor_id')::uuid) is null then raise exception 'Choose the record this form is for' using errcode = '22023'; end if;
        select x.instance_number into v_text from public.doc_instances x where x.type_id = t.id and x.anchor_id = (p ->> 'anchor_id')::uuid and x.id <> i.id and x.state not in ('cancelled','superseded','rejected') limit 1;
        if v_text is not null and v_reason is null then raise exception '% already covers this record. Give a reason to keep both.', v_text using errcode = '22023'; end if;
      elsif t.anchor <> 'none' and ((p ->> 'from') is null or (p ->> 'to') is null) then raise exception 'Choose the dates' using errcode = '22023'; end if;
      update public.doc_instances set anchor_id = case when t.anchor in ('none','period','shift') then null else (p ->> 'anchor_id')::uuid end, anchor_label = coalesce(private.doc_anchor_label(v_company, t.anchor, (p ->> 'anchor_id')::uuid), to_char((p ->> 'from')::date, 'DD Mon YYYY') || coalesce(', ' || nullif(btrim(p ->> 'shift'), ''), '')),
        period_from = (p ->> 'from')::date, period_to = (p ->> 'to')::date, shift_name = nullif(btrim(p ->> 'shift'), ''), machine_id = (select m.id from public.machines m where m.id = (p ->> 'machine_id')::uuid and m.company_id = v_company),
        paper_started_at = (p ->> 'paper_started_at')::timestamptz, paper_completed_at = (p ->> 'paper_completed_at')::timestamptz, row_version = row_version + 1 where id = i.id;
      if v_text is not null then update public.doc_instances set has_discrepancy = true, discrepancy_note = left('Possible duplicate of ' || v_text || ': ' || v_reason, 500) where id = i.id; end if;
      perform private.doc_recount(i.id);
    elsif p_command = 'submit' then
      if i.state not in ('generated','issued','in_progress','returned') then raise exception 'This document was already submitted' using errcode = '22023'; end if;
      if i.mode = 'contingency' and i.paper_completed_at is null then raise exception 'Link this contingency form to its record first' using errcode = '22023'; end if;
      if i.has_discrepancy and i.discrepancy_note is null then raise exception 'Describe the discrepancy first' using errcode = '22023'; end if;
      select * into v from public.doc_template_versions where id = i.version_id;
      v_missing := private.doc_missing(i.id, v.spec, private.doc_content(i, true));
      if jsonb_array_length(v_missing) > 0 then raise exception '% required items are still missing: %', jsonb_array_length(v_missing), (select string_agg(q.name, ', ' order by q.pos) from (select m.item ->> 'section' || ': ' || (m.item ->> 'label') name, min(m.pos) pos from jsonb_array_elements(v_missing) with ordinality m(item, pos) group by 1 order by 2 limit 6) q) using errcode = '22023'; end if;
      select string_agg(x.item, '; ') into v_text from private.doc_failures(i.id, v.spec, private.doc_content(i, true)) x where x.contradicts;
      if v_text is not null then raise exception 'These readings cannot be marked OK: %', v_text using errcode = '22023'; end if;
      insert into public.doc_snapshots(instance_id, company_id, content) values (i.id, v_company, private.doc_values(v_company, v.spec, i.anchor_type, i.anchor_id, i.period_from, i.period_to, i.shift_name, i.machine_id, true) || jsonb_build_object('sop', (select private.doc_sops(v_company, dt.sop_area) from public.doc_types dt where dt.id = i.type_id))) on conflict (instance_id) do update set content = excluded.content, taken_at = now();
      perform private.doc_log(i, 'submitted', v_actor, v_name, v_note); i.state := 'submitted';
      perform private.doc_set_state(i, 'pending_verification', v_actor, v_name, null);
      update public.doc_instances set submitted_by = v_actor, submitted_at = now(), missing_count = 0, failed = (select coalesce(jsonb_agg(x.item), '[]') from private.doc_failures(i.id, v.spec, private.doc_content(i, true)) x), started_at = coalesce(started_at, now()) where id = i.id;
      perform private.fsf_resolve_notifications(v_company, 'doc-back:' || i.id);
      perform private.fsf_notify(v_company, t.verify_roles, null, 'document_to_verify', 'info', t.title || ' to verify', i.instance_number || coalesce(' for ' || i.anchor_label, ''), '/documents/generated/' || i.id, 'document', i.id, 'doc-verify:' || i.id, v_actor);
    elsif p_command = 'assign' then
      if i.state not in ('draft','generated','issued','in_progress','returned') then raise exception 'This document is locked' using errcode = '42501'; end if;
      select u.role into v_text from public.app_users u where u.id = (p ->> 'user_id')::uuid and u.company_id = v_company and u.is_active and u.dealer_id is null;
      if v_text is null or not private.doc_allowed(t, v_text, 'fill') then raise exception 'That person may not fill in this document' using errcode = '22023'; end if;
      update public.doc_instances set assigned_to = (p ->> 'user_id')::uuid, due_at = coalesce((p ->> 'due_at')::timestamptz, due_at), row_version = row_version + 1 where id = i.id;
      perform private.fsf_notify(v_company, null, array[(p ->> 'user_id')::uuid], 'document_assigned', 'info', t.title || ' to complete', i.instance_number || coalesce(' for ' || i.anchor_label, '') || case when i.missing_count > 0 then '. ' || i.missing_count || ' items missing' else '' end, '/documents/generated/' || i.id, 'document', i.id, 'doc-assign:' || i.id || ':' || (i.row_version + 1), v_actor);
    elsif p_command = 'discrepancy' then
      if i.state in ('cancelled','superseded','archived') then raise exception 'This document is closed' using errcode = '22023'; end if;
      if not coalesce((p ->> 'on')::boolean, true) and not private.doc_allowed(t, v_role, 'verify') then raise exception 'Only a verifier may clear a discrepancy' using errcode = '42501'; end if;
      if v_note is null then raise exception 'Describe the discrepancy or how it was settled' using errcode = '22023'; end if;
      perform private.doc_log(i, i.state, v_actor, v_name, case when coalesce((p ->> 'on')::boolean, true) then 'Discrepancy: ' else 'Discrepancy settled: ' end || v_note);
      update public.doc_instances set has_discrepancy = coalesce((p ->> 'on')::boolean, true), discrepancy_note = v_note, row_version = row_version + 1 where id = i.id;
    elsif p_command = 'attach' then
      if i.state in ('approved','archived','superseded','cancelled','rejected') then raise exception 'This document is closed' using errcode = '42501'; end if;
      if (select count(*) from public.doc_attachments where instance_id = i.id) >= 20 then raise exception 'At most 20 scans for one document' using errcode = '22023'; end if;
      if p ->> 'path' !~ ('^' || v_company || '/' || i.id || '/[0-9a-f-]{36}\.(pdf|jpg|png|webp)$') or not exists (select 1 from storage.objects x where x.bucket_id = 'document-scans' and x.name = p ->> 'path') then raise exception 'The scan was not uploaded' using errcode = '22023'; end if;
      insert into public.doc_attachments(company_id, instance_id, storage_path, file_name, mime_type, size_bytes, uploaded_by, uploaded_by_name) values (v_company, i.id, p ->> 'path', left(coalesce(nullif(btrim(p ->> 'file_name'), ''), 'scan'), 160), p ->> 'mime_type', (p ->> 'size_bytes')::integer, v_actor, v_name);
    elsif p_command = 'amend' then
      if i.state not in ('verified','approved','archived') or (i.state = 'verified' and t.route <> 'verify') then raise exception 'Only a finished document can be amended' using errcode = '22023'; end if;
      if length(coalesce(v_reason, '')) < 10 then raise exception 'Give the reason for the amendment (at least 10 characters)' using errcode = '22023'; end if;
      if exists (select 1 from public.doc_instances x where x.amends_id = i.id and x.state not in ('cancelled','rejected')) then raise exception 'An amendment is already open' using errcode = '22023'; end if;
      insert into public.doc_instances(company_id, type_id, version_id, code, instance_number, revision, mode, state, anchor_type, anchor_id, anchor_label, period_from, period_to, shift_name, machine_id, amends_id, amend_reason, paper_issued_to, paper_reason, paper_started_at, paper_completed_at, created_by, issued_at, started_at)
        select v_company, i.type_id, i.version_id, i.code, i.instance_number, (select max(x.revision) + 1 from public.doc_instances x where x.company_id = v_company and x.instance_number = i.instance_number), i.mode, 'in_progress', i.anchor_type, i.anchor_id, i.anchor_label, i.period_from, i.period_to, i.shift_name, i.machine_id, i.id, v_reason,
          i.paper_issued_to, i.paper_reason, i.paper_started_at, i.paper_completed_at, v_actor, now(), now() returning * into n;
      insert into public.doc_entries(company_id, instance_id, block_key, row_key, field_key, value_text, value_number, value_date, value_at, value_yes, unit, source, recorded_by, recorded_by_name, recorded_at)
        select company_id, n.id, block_key, row_key, field_key, value_text, value_number, value_date, value_at, value_yes, unit, source, recorded_by, recorded_by_name, recorded_at from public.doc_entries where instance_id = i.id;
      insert into public.doc_status_history(company_id, instance_id, from_state, to_state, reason, actor_id, actor_name) values (v_company, n.id, null, 'in_progress', 'Amends revision ' || i.revision || ': ' || v_reason, v_actor, v_name);
      perform private.doc_recount(n.id); return jsonb_build_object('id', n.id, 'number', n.instance_number, 'revision', n.revision);
    elsif p_command = 'cancel' then
      if i.state in ('approved','archived','superseded','cancelled') or (i.state = 'verified' and t.route = 'verify') then raise exception 'A finished document cannot be cancelled. Amend it instead.' using errcode = '22023'; end if;
      if v_reason is null then raise exception 'Give a reason' using errcode = '22023'; end if;
      perform private.doc_set_state(i, 'cancelled', v_actor, v_name, v_reason);
      update public.doc_print_jobs set state = 'cancelled', updated_at = now() where instance_id = i.id and state in ('queued','failed');
    elsif p_command = 'hold' then
      if i.state in ('approved','archived','superseded','cancelled','rejected','on_hold','verified') then raise exception 'This document cannot be put on hold' using errcode = '22023'; end if;
      if v_reason is null then raise exception 'Give a reason' using errcode = '22023'; end if; perform private.doc_set_state(i, 'on_hold', v_actor, v_name, v_reason);
    elsif p_command = 'resume' then
      if i.state <> 'on_hold' then raise exception 'This document is not on hold' using errcode = '22023'; end if; perform private.doc_set_state(i, i.resume_state, v_actor, v_name, v_note);
    elsif p_command = 'archive' then
      if not (i.state = 'approved' or i.state = 'verified' and t.route = 'verify' or t.route = 'none' and i.state in ('generated','issued')) then raise exception 'Only a finished document can be archived' using errcode = '22023'; end if;
      perform private.doc_set_state(i, 'archived', v_actor, v_name, v_note);
    end if;
    select row_version, state into g from public.doc_instances where id = i.id;
    return jsonb_build_object('id', i.id, 'state', g.state, 'row_version', g.row_version);

  elsif p_command in ('verify','approve') then
    i := private.doc_get(v_company, v_role, v_id, p_command, true); select * into t from public.doc_types where id = i.type_id;
    v_step := p ->> 'decision';
    if coalesce(v_step, '') not in ('accepted','returned','rejected') then raise exception 'Choose a decision' using errcode = '22023'; end if;
    if v_step <> 'accepted' and v_note is null then raise exception 'Say why' using errcode = '22023'; end if;
    if p_command = 'verify' and i.state <> 'pending_verification' or p_command = 'approve' and i.state <> 'pending_approval' then raise exception 'This document is not waiting for that' using errcode = '22023'; end if;
    if v_actor = i.submitted_by then raise exception 'Someone other than the person who submitted it must decide' using errcode = '42501'; end if;
    if p_command = 'approve' and v_actor = i.verified_by then raise exception 'Someone other than the verifier must approve' using errcode = '42501'; end if;
    if v_step = 'accepted' and i.has_discrepancy then raise exception 'Settle the open discrepancy first' using errcode = '22023'; end if;
    if p_command = 'approve' and v_step = 'accepted' and not exists (select 1 from public.doc_template_versions x where x.id = i.version_id and x.approved_at is not null) then raise exception 'The template of % is not approved, so the document cannot be approved', i.code using errcode = '22023'; end if;
    insert into public.doc_approvals(company_id, instance_id, step, decision, note, decided_by, decided_by_name, decided_role) values (v_company, i.id, p_command, v_step, v_note, v_actor, v_name, v_role);
    perform private.fsf_resolve_notifications(v_company, 'doc-' || p_command || ':' || i.id);
    if v_step = 'returned' then
      perform private.doc_set_state(i, 'returned', v_actor, v_name, v_note);
      if i.submitted_by is not null then perform private.fsf_notify(v_company, null, array[i.submitted_by], 'document_returned', 'warning', t.title || ' returned for correction', i.instance_number || ': ' || left(v_note, 200), '/documents/generated/' || i.id, 'document', i.id, 'doc-back:' || i.id, v_actor); end if;
    elsif v_step = 'rejected' then perform private.doc_set_state(i, 'rejected', v_actor, v_name, v_note);
    elsif p_command = 'verify' then
      if t.route = 'verify_approve' then
        update public.doc_instances set verified_by = v_actor, verified_at = now() where id = i.id;
        perform private.doc_log(i, 'verified', v_actor, v_name, v_note); i.state := 'verified'; perform private.doc_set_state(i, 'pending_approval', v_actor, v_name, null);
        perform private.fsf_notify(v_company, array['owner'] || t.approve_roles, null, 'document_to_approve', 'info', t.title || ' to approve', i.instance_number || coalesce(' for ' || i.anchor_label, ''), '/documents/generated/' || i.id, 'document', i.id, 'doc-approve:' || i.id, v_actor);
      else update public.doc_instances set verified_by = v_actor, verified_at = now() where id = i.id; perform private.doc_set_state(i, 'verified', v_actor, v_name, v_note); perform private.doc_finish(i.id, v_actor, v_name); end if;
    else update public.doc_instances set approved_by = v_actor, approved_at = now() where id = i.id; perform private.doc_set_state(i, 'approved', v_actor, v_name, v_note); perform private.doc_finish(i.id, v_actor, v_name); end if;
    return jsonb_build_object('id', i.id, 'state', (select state from public.doc_instances where id = i.id));

  -- ---- printing. A browser cannot confirm that paper came out, so only a person can. ----
  elsif p_command = 'print' then
    i := private.doc_get(v_company, v_role, v_id, 'view', true); select * into t from public.doc_types where id = i.type_id;
    if t.class <> 'analysis' and not private.doc_allowed(t, v_role, 'fill') and not private.doc_allowed(t, v_role, 'verify') then raise exception 'Your role may not print %', t.code using errcode = '42501'; end if;
    if i.state in ('cancelled','rejected') then raise exception 'A cancelled document cannot be printed' using errcode = '22023'; end if;
    if not exists (select 1 from public.doc_print_destinations d where d.id = (p ->> 'destination_id')::uuid and d.company_id = v_company and d.active) then raise exception 'Choose a printer' using errcode = '22023'; end if;
    v_n := coalesce((p ->> 'copies')::integer, t.copies);
    if exists (select 1 from public.doc_print_jobs x where x.instance_id = i.id and x.state = 'confirmed') then
      if not private.doc_allowed(t, v_role, 'verify') then raise exception 'This document was already printed. A supervisor must authorise a reprint.' using errcode = '42501'; end if;
      if length(coalesce(v_reason, '')) < 5 then raise exception 'Give the reason for the reprint' using errcode = '22023'; end if;
    end if;
    insert into public.doc_print_jobs(company_id, instance_id, destination_id, copies, copy_labels, is_reprint, reprint_reason, requested_by, requested_by_name)
      select v_company, i.id, (p ->> 'destination_id')::uuid, v_n, (array['Original','Duplicate','Triplicate','Quadruplicate','Extra copy'])[1:v_n], y.again, case when y.again then v_reason end, v_actor, v_name
      from (select exists (select 1 from public.doc_print_jobs x where x.instance_id = i.id and x.state = 'confirmed') again) y returning id into v_id;
    return jsonb_build_object('job_id', v_id);
  elsif p_command = 'print_state' then
    select * into j from public.doc_print_jobs where id = v_id and company_id = v_company for update; if not found then raise exception 'Print job not found' using errcode = '22023'; end if;
    i := private.doc_get(v_company, v_role, j.instance_id, 'view', true);
    v_text := p ->> 'state';
    if v_text = 'opened' and j.state in ('queued','failed','opened') then update public.doc_print_jobs set state = 'opened', opened_at = now(), attempts = attempts + 1, last_error = null, updated_at = now() where id = j.id;
    elsif v_text = 'confirmed' and j.state = 'opened' then
      update public.doc_print_jobs set state = 'confirmed', confirmed_by = v_actor, confirmed_by_name = v_name, confirmed_at = now(), updated_at = now() where id = j.id;
      if i.state = 'generated' and (select route from public.doc_types where id = i.type_id) <> 'none' then perform private.doc_set_state(i, 'issued', v_actor, v_name, 'Printed'); update public.doc_instances set issued_at = now() where id = i.id; end if;
    elsif v_text = 'failed' and j.state in ('queued','opened') then if v_note is null then raise exception 'Say what went wrong' using errcode = '22023'; end if; update public.doc_print_jobs set state = 'failed', last_error = v_note, updated_at = now() where id = j.id;
    elsif v_text = 'queued' and j.state in ('failed','opened') then update public.doc_print_jobs set state = 'queued', updated_at = now() where id = j.id;
    elsif v_text = 'cancelled' and j.state in ('queued','opened','failed') then update public.doc_print_jobs set state = 'cancelled', updated_at = now() where id = j.id;
    else raise exception 'The print job cannot change that way' using errcode = '22023'; end if;
    return jsonb_build_object('id', j.id);

  elsif p_command = 'favourite' then
    select * into t from public.doc_types where company_id = v_company and code = p ->> 'code'; if not found or not private.doc_allowed(t, v_role, 'view') then raise exception 'Document type not found' using errcode = '22023'; end if;
    if coalesce((p ->> 'on')::boolean, true) then insert into public.doc_favourites(user_id, type_id, company_id) values (v_actor, t.id, v_company) on conflict do nothing; else delete from public.doc_favourites where user_id = v_actor and type_id = t.id; end if;
    return '{}'::jsonb;
  elsif p_command = 'log' then
    if p ? 'id' then i := private.doc_get(v_company, v_role, v_id, 'view', false); v_id := i.type_id;
    elsif p ? 'code' then select x.id into v_id from public.doc_types x where x.company_id = v_company and x.code = p ->> 'code' and private.doc_allowed(x, v_role, 'view'); if v_id is null then raise exception 'Document type not found' using errcode = '22023'; end if; end if;
    insert into public.doc_access_log(company_id, type_id, instance_id, action, detail, actor_id, actor_name) values (v_company, v_id, i.id, p ->> 'action', left(p ->> 'detail', 200), v_actor, v_name); return '{}'::jsonb;

  -- ---- control-gate overrides: two people, one use ----
  elsif p_command = 'override_request' then
    select * into g from private.doc_gate_catalog() x where x.key = p ->> 'gate'; if not found then raise exception 'Unknown control gate' using errcode = '22023'; end if;
    v_text := private.doc_anchor_label(v_company, g.anchor, (p ->> 'anchor_id')::uuid); if v_text is null then raise exception 'Record not found' using errcode = '22023'; end if;
    if length(coalesce(v_reason, '')) < 10 then raise exception 'Give the reason (at least 10 characters)' using errcode = '22023'; end if;
    if jsonb_array_length(private.doc_gate_open_items(v_company, g.key, g.anchor, (p ->> 'anchor_id')::uuid)) = 0 then raise exception 'Nothing is blocking this record' using errcode = '22023'; end if;
    if exists (select 1 from public.doc_gate_overrides x where x.company_id = v_company and x.gate_key = g.key and x.anchor_id = (p ->> 'anchor_id')::uuid and x.state in ('requested','approved')) then raise exception 'A request is already open for this record' using errcode = '22023'; end if;
    insert into public.doc_gate_overrides(company_id, gate_key, anchor_type, anchor_id, anchor_label, reason, requested_by, requested_by_name) values (v_company, g.key, g.anchor, (p ->> 'anchor_id')::uuid, v_text, v_reason, v_actor, v_name) returning id into v_id;
    perform private.fsf_notify(v_company, array['owner','factory_manager'], null, 'document_gate_override', 'warning', 'Request to pass a control gate', g.label || ': ' || v_text, '/documents/approvals', 'doc_gate_override', v_id, 'doc-gate:' || v_id, v_actor);
    return jsonb_build_object('id', v_id);
  elsif p_command = 'override_decide' then
    if not v_boss then raise exception 'Only the owner, an administrator or the factory manager may decide this' using errcode = '42501'; end if;
    select * into o from public.doc_gate_overrides where id = v_id and company_id = v_company and state = 'requested' for update; if not found then raise exception 'This request was already decided' using errcode = '22023'; end if;
    if o.requested_by = v_actor then raise exception 'Someone other than the requester must decide' using errcode = '42501'; end if;
    if v_note is null then raise exception 'Give a note for the record' using errcode = '22023'; end if;
    update public.doc_gate_overrides set state = case when (p ->> 'accept')::boolean then 'approved' else 'refused' end, approved_by = v_actor, approved_by_name = v_name, decided_at = now(), decision_note = v_note where id = o.id;
    perform private.fsf_resolve_notifications(v_company, 'doc-gate:' || o.id); return jsonb_build_object('id', o.id);

  -- ---- templates ----
  elsif p_command like 'template_%' then
    if not v_admin then raise exception 'Only the owner or an administrator may change templates' using errcode = '42501'; end if;
    if p_command = 'template_draft' then
      select * into t from public.doc_types where company_id = v_company and code = p ->> 'code'; if not found then raise exception 'Document type not found' using errcode = '22023'; end if;
      if v_note is null then raise exception 'Say what changed' using errcode = '22023'; end if;
      perform private.doc_check_spec(t.anchor, p -> 'spec');
      select * into v from public.doc_template_versions where type_id = t.id and state = 'draft' for update;
      if found then update public.doc_template_versions set spec = p -> 'spec', change_note = v_note, created_by = v_actor where id = v.id; v_id := v.id;
      else
        update public.doc_template_versions set state = 'retired', retired_at = now(), approval_note = 'Replaced by a newer draft' where type_id = t.id and state = 'review';
        insert into public.doc_template_versions(company_id, type_id, revision, spec, change_note, created_by) select v_company, t.id, coalesce(max(x.revision), 0) + 1, p -> 'spec', v_note, v_actor from public.doc_template_versions x where x.type_id = t.id returning id into v_id;
      end if;
      return jsonb_build_object('id', v_id);
    elsif p_command = 'template_bulk_approve' then
      if v_role <> 'owner' then raise exception 'Only the owner may approve templates together' using errcode = '42501'; end if;
      if v_note is null then raise exception 'Record how these templates were reviewed' using errcode = '22023'; end if;
      update public.doc_template_versions x set state = 'retired', retired_at = now() from public.doc_types y where y.id = x.type_id and y.company_id = v_company and y.department = p ->> 'department' and not y.safety_critical and x.state = 'approved'
        and exists (select 1 from public.doc_template_versions z where z.type_id = y.id and z.state = 'review' and z.submitted_by is distinct from v_actor);
      update public.doc_template_versions x set state = 'approved', approved_by = v_actor, approved_at = now(), approval_note = v_note from public.doc_types y where y.id = x.type_id and y.company_id = v_company and y.department = p ->> 'department' and not y.safety_critical and x.state = 'review' and x.submitted_by is distinct from v_actor;
      get diagnostics v_n = row_count; return jsonb_build_object('approved', v_n);
    end if;
    select x.* into v from public.doc_template_versions x where x.id = v_id and x.company_id = v_company for update; if not found then raise exception 'Template not found' using errcode = '22023'; end if;
    select * into t from public.doc_types where id = v.type_id;
    if p_command = 'template_submit' then
      if v.state <> 'draft' then raise exception 'Only a draft can be sent for review' using errcode = '22023'; end if;
      update public.doc_template_versions set state = 'review', submitted_by = v_actor, submitted_at = now() where id = v.id;
    elsif p_command = 'template_approve' then
      if v.state <> 'review' then raise exception 'Only a template under review can be approved' using errcode = '22023'; end if;
      if v.submitted_by = v_actor then raise exception 'Someone other than the person who submitted it must approve' using errcode = '42501'; end if;
      if v_note is null then raise exception 'Record how the template was reviewed' using errcode = '22023'; end if;
      if t.safety_critical and (length(coalesce(btrim(p ->> 'competent_name'), '')) < 3 or length(coalesce(btrim(p ->> 'competent_qualification'), '')) < 3 or (p ->> 'competent_on') is null or (p ->> 'competent_on')::date > private.business_today()) then
        raise exception 'This template is safety-critical. Enter the competent person, their qualification and the review date.' using errcode = '22023'; end if;
      update public.doc_template_versions set state = 'retired', retired_at = now() where type_id = t.id and state = 'approved';
      update public.doc_template_versions set state = 'approved', approved_by = v_actor, approved_at = now(), approval_note = v_note, competent_name = nullif(btrim(p ->> 'competent_name'), ''), competent_qualification = nullif(btrim(p ->> 'competent_qualification'), ''), competent_on = (p ->> 'competent_on')::date where id = v.id;
    elsif p_command = 'template_return' then
      if v.state <> 'review' or v_note is null then raise exception 'Say what must change' using errcode = '22023'; end if;
      update public.doc_template_versions set state = 'draft', approval_note = v_note where id = v.id;
    elsif p_command = 'template_retire' then
      if v.state not in ('approved','draft','review') or v_note is null then raise exception 'Say why it is retired' using errcode = '22023'; end if;
      if v.state <> 'approved' and (select count(*) from public.doc_template_versions x where x.type_id = t.id and x.state <> 'retired') = 1 then raise exception 'A document type keeps at least one template' using errcode = '22023'; end if;
      update public.doc_template_versions set state = 'retired', retired_at = now(), approval_note = concat_ws(' · ', approval_note, v_note) where id = v.id;
    elsif p_command = 'template_copy' then
      -- Rollback and duplicate: an old revision becomes a new draft, so it is reviewed again before use.
      if exists (select 1 from public.doc_template_versions x where x.type_id = t.id and x.state in ('draft','review')) then raise exception 'Finish the open draft first' using errcode = '22023'; end if;
      insert into public.doc_template_versions(company_id, type_id, revision, spec, change_note, created_by) select v_company, t.id, max(x.revision) + 1, v.spec, coalesce(v_note, 'Copy of revision ' || v.revision), v_actor from public.doc_template_versions x where x.type_id = t.id returning id into v_id;
    else raise exception 'Unknown action' using errcode = '22023'; end if;
    return jsonb_build_object('id', v_id);

  -- ---- configuration ----
  elsif p_command in ('type_set','trigger_set','gate_set','destination_save','schedule_save','retry','dismiss') then
    if not v_boss then raise exception 'Only the owner, an administrator or the factory manager may change this' using errcode = '42501'; end if;
    if p_command = 'type_set' then
      update public.doc_types set active = coalesce((p ->> 'active')::boolean, active), copies = coalesce((p ->> 'copies')::integer, copies), updated_at = now() where company_id = v_company and code = p ->> 'code' returning id into v_id;
    elsif p_command = 'trigger_set' then
      select array_agg(x) into v_roles from jsonb_array_elements_text(coalesce(p -> 'notify_roles', '[]')) x where x = any(private.olo_reader_roles());
      update public.doc_trigger_rules set enabled = coalesce((p ->> 'enabled')::boolean, enabled), notify_roles = case when p ? 'notify_roles' then coalesce(v_roles, '{}') else notify_roles end, due_minutes = case when p ? 'due_minutes' then (p ->> 'due_minutes')::integer else due_minutes end, updated_at = now() where id = v_id and company_id = v_company returning id into v_id;
    elsif p_command = 'gate_set' then
      if not v_admin then raise exception 'Only the owner or an administrator may change control gates' using errcode = '42501'; end if;
      select * into g from private.doc_gate_catalog() x where x.key = p ->> 'gate'; if not found then raise exception 'Unknown control gate' using errcode = '22023'; end if;
      select * into t from public.doc_types where company_id = v_company and code = p ->> 'code'; if not found or t.anchor <> g.anchor or t.route = 'none' then raise exception 'That document cannot guard this step' using errcode = '22023'; end if;
      if coalesce((p ->> 'enabled')::boolean, false) and not exists (select 1 from public.doc_template_versions x where x.type_id = t.id and x.state = 'approved') then raise exception 'Approve the template of % first', t.code using errcode = '22023'; end if;
      insert into public.doc_gate_requirements(company_id, gate_key, type_id, enabled) values (v_company, g.key, t.id, (p ->> 'enabled')::boolean) on conflict (company_id, gate_key, type_id) do update set enabled = excluded.enabled, updated_at = now() returning id into v_id;
    elsif p_command = 'destination_save' then
      if v_id is null then insert into public.doc_print_destinations(company_id, name, department, kind, paper, location) values (v_company, btrim(p ->> 'name'), p ->> 'department', p ->> 'kind', p ->> 'paper', nullif(btrim(p ->> 'location'), '')) returning id into v_id;
      else update public.doc_print_destinations set name = coalesce(btrim(p ->> 'name'), name), paper = coalesce(p ->> 'paper', paper), location = coalesce(p ->> 'location', location), active = coalesce((p ->> 'active')::boolean, active), updated_at = now() where id = v_id and company_id = v_company returning id into v_id; end if;
    elsif p_command = 'schedule_save' then
      select array_agg(x) into v_roles from jsonb_array_elements_text(coalesce(p -> 'recipient_roles', '[]')) x where x = any(private.olo_reader_roles());
      if v_id is null then
        select * into t from public.doc_types where company_id = v_company and code = p ->> 'code'; if not found or t.anchor not in ('period','shift','none') then raise exception 'Only a report for a period can be scheduled' using errcode = '22023'; end if;
        insert into public.doc_schedules(company_id, type_id, cadence, every_days, recipient_roles, active, next_run_on, created_by) values (v_company, t.id, p ->> 'cadence', (p ->> 'every_days')::integer, coalesce(v_roles, '{}'), true, coalesce((p ->> 'next_run_on')::date, private.doc_next_run(p ->> 'cadence', (p ->> 'every_days')::integer, private.business_today())), v_actor) returning id into v_id;
      else update public.doc_schedules set active = coalesce((p ->> 'active')::boolean, active), recipient_roles = case when p ? 'recipient_roles' then coalesce(v_roles, '{}') else recipient_roles end, next_run_on = greatest(coalesce((p ->> 'next_run_on')::date, next_run_on), private.business_today()), updated_at = now() where id = v_id and company_id = v_company returning id into v_id; end if;
      if v_id is not null and coalesce((p ->> 'run_now')::boolean, false) then return jsonb_build_object('id', v_id, 'instance_id', private.doc_run_schedule(v_id, v_actor, v_name)); end if;
    else
      select x.id into v_id from public.doc_generation_jobs x where x.id = v_id and x.company_id = v_company and x.state in ('failed','queued');
      if v_id is not null then if p_command = 'retry' then perform private.doc_run_job(v_id); else update public.doc_generation_jobs set state = 'dismissed', updated_at = now() where id = v_id; end if; end if;
    end if;
    if v_id is null then raise exception 'Not found' using errcode = '22023'; end if;
    return jsonb_build_object('id', v_id);

  -- ---- tolerances and standards: proposed, then signed by different people ----
  elsif p_command = 'tolerance_propose' then
    if not (v_boss or v_role in ('quality','production_manager')) then raise exception 'Your role may not propose a tolerance' using errcode = '42501'; end if;
    insert into public.doc_tolerances(company_id, stage, percent, effective_from, basis, proposed_by, proposed_by_name) values (v_company, p ->> 'stage', (p ->> 'percent')::numeric, (p ->> 'effective_from')::date, btrim(p ->> 'basis'), v_actor, v_name) returning id into v_id; return jsonb_build_object('id', v_id);
  elsif p_command = 'tolerance_sign' then
    select * into k from public.doc_tolerances where id = v_id and company_id = v_company and retired_at is null for update; if not found then raise exception 'Tolerance not found' using errcode = '22023'; end if;
    if p ->> 'as' = 'technical' then
      if v_role not in ('quality','factory_manager','production_manager') then raise exception 'The technical signature belongs to quality, production or the factory manager' using errcode = '42501'; end if;
      if k.proposed_by = v_actor then raise exception 'Someone other than the proposer must sign' using errcode = '42501'; end if; if k.technical_at is not null then raise exception 'Already signed' using errcode = '22023'; end if;
      update public.doc_tolerances set technical_by = v_actor, technical_by_name = v_name, technical_at = now() where id = k.id;
    elsif p ->> 'as' = 'management' then
      if not v_admin then raise exception 'The management signature belongs to the owner or an administrator' using errcode = '42501'; end if;
      if k.technical_at is null then raise exception 'The technical signature comes first' using errcode = '22023'; end if; if k.technical_by = v_actor or k.management_at is not null then raise exception 'Two different people must sign, once each' using errcode = '42501'; end if;
      update public.doc_tolerances set management_by = v_actor, management_by_name = v_name, management_at = now() where id = k.id;
    elsif p ->> 'as' = 'retire' then if not v_admin then raise exception 'Only the owner or an administrator may retire a tolerance' using errcode = '42501'; end if; update public.doc_tolerances set retired_at = now() where id = k.id;
    else raise exception 'Unknown signature' using errcode = '22023'; end if;
    return jsonb_build_object('id', k.id);
  elsif p_command = 'standard_set' then
    if not (v_boss or v_role in ('quality','production_manager')) then raise exception 'Your role may not record a standard' using errcode = '42501'; end if;
    if p ->> 'standing' not in ('provisional','proposed','validated') then raise exception 'A standard is approved by a second person after it is recorded' using errcode = '22023'; end if;
    insert into public.doc_standards(company_id, metric, applies_to, standing, value, unit, effective_from, revision, evidence, set_by, set_by_name)
      select v_company, btrim(p ->> 'metric'), btrim(p ->> 'applies_to'), p ->> 'standing', (p ->> 'value')::numeric, btrim(p ->> 'unit'), (p ->> 'effective_from')::date, coalesce(max(x.revision), 0) + 1, btrim(p ->> 'evidence'), v_actor, v_name from public.doc_standards x where x.company_id = v_company and x.metric = btrim(p ->> 'metric') and x.applies_to = btrim(p ->> 'applies_to') returning id into v_id;
    return jsonb_build_object('id', v_id);
  elsif p_command = 'standard_approve' then
    if not v_admin then raise exception 'Only the owner or an administrator may approve a standard' using errcode = '42501'; end if;
    select * into s from public.doc_standards where id = v_id and company_id = v_company and retired_at is null for update; if not found or s.approved_at is not null then raise exception 'Not waiting for approval' using errcode = '22023'; end if;
    if s.set_by = v_actor then raise exception 'Someone other than the person who recorded it must approve' using errcode = '42501'; end if; if s.standing <> 'validated' then raise exception 'Only a validated standard can be approved' using errcode = '22023'; end if;
    update public.doc_standards set retired_at = now() where company_id = v_company and metric = s.metric and applies_to = s.applies_to and standing = 'approved' and retired_at is null;
    update public.doc_standards set standing = 'approved', approved_by = v_actor, approved_by_name = v_name, approved_at = now() where id = s.id; return jsonb_build_object('id', s.id);
  end if;
  raise exception 'Unknown action' using errcode = '22023';
end $$;
revoke all on function public.document_command(text, jsonb) from public, anon; grant execute on function public.document_command(text, jsonb) to authenticated;

-- Records that belong together, so a package or a genealogy view can collect every document along the chain.
create function private.doc_related(p_company uuid, p_anchor text, p_id uuid) returns table(anchor text, id uuid) language sql stable security definer set search_path = pg_catalog as $$
  with jobs as (
    select j.id, j.order_id from public.production_jobs j where j.company_id = p_company and (p_anchor = 'job' and j.id = p_id or p_anchor = 'order' and j.order_id = p_id
      or p_anchor = 'dispatch' and j.order_id = (select d.order_id from public.dispatches d where d.id = p_id and d.company_id = p_company)
      or p_anchor = 'inspection' and j.id = (select q.production_job_id from public.quality_inspections q where q.id = p_id and q.company_id = p_company)
      or p_anchor = 'heat' and j.id in (select i.production_job_id from public.production_billet_issues i join public.foundry_billets b on b.id = i.billet_id where i.company_id = p_company and b.foundry_batch_id = p_id))),
  orders as (select distinct j.order_id id from jobs j where j.order_id is not null and p_anchor <> 'heat')
  select p_anchor, p_id
  union select 'job', j.id from jobs j
  union select 'order', o.id from orders o
  union select 'die_prep', d.id from public.die_preparations d where d.company_id = p_company and d.production_job_id in (select id from jobs)
  union select 'heat', b.foundry_batch_id from public.production_billet_issues i join public.foundry_billets b on b.id = i.billet_id where i.company_id = p_company and i.production_job_id in (select id from jobs) and b.foundry_batch_id is not null
  union select 'ageing', t.batch_id from public.treatment_inputs t where t.company_id = p_company and t.production_job_id in (select id from jobs)
  union select 'inspection', q.id from public.quality_inspections q where q.company_id = p_company and q.production_job_id in (select id from jobs)
  union select 'ncr', n.id from public.quality_ncrs n where n.company_id = p_company and n.production_job_id in (select id from jobs)
  union select 'hold', h.id from public.quality_containments h where h.company_id = p_company and h.production_job_id in (select id from jobs)
  union select 'rework', w.id from public.quality_rework_orders w join public.quality_ncrs n on n.id = w.ncr_id where w.company_id = p_company and n.production_job_id in (select id from jobs)
  union select 'lab', l.id from public.lab_requests l where l.company_id = p_company and l.production_job_id in (select id from jobs)
  union select 'finishing', f.id from public.finishing_jobs f where f.company_id = p_company and f.order_id in (select id from orders)
  union select 'packing', k.id from public.packaging_jobs k where k.company_id = p_company and k.order_id in (select id from orders)
  union select 'bundle', b.id from public.prepared_physical_bundles b where b.company_id = p_company and b.order_id in (select id from orders) and (p_anchor <> 'dispatch' or b.dispatch_id = p_id)
  union select 'dispatch', d.id from public.dispatches d where d.company_id = p_company and d.order_id in (select id from orders) and (p_anchor <> 'dispatch' or d.id = p_id)
$$;

create function private.doc_instance_row(i public.doc_instances) returns jsonb language sql stable security definer set search_path = pg_catalog as $$
  select jsonb_build_object('id', (i).id, 'code', (i).code, 'number', (i).instance_number, 'revision', (i).revision, 'mode', (i).mode, 'state', (i).state, 'anchor_type', (i).anchor_type, 'anchor_id', (i).anchor_id, 'label', (i).anchor_label, 'missing', (i).missing_count, 'failed', (i).failed,
    'discrepancy', (i).has_discrepancy, 'due_at', (i).due_at, 'overdue', coalesce((i).due_at < now() and (i).state in ('draft','generated','issued','in_progress','returned'), false), 'created_at', (i).created_at, 'automatic', (i).trigger_key is not null,
    'title', t.title, 'title_hi', t.title_hi, 'department', t.department, 'class', t.class, 'route', t.route, 'assigned_to', (select u.full_name from public.app_users u where u.id = (i).assigned_to), 'created_by', coalesce((select u.full_name from public.app_users u where u.id = (i).created_by), 'Automatic'),
    'template_approved', (select v.approved_at is not null from public.doc_template_versions v where v.id = (i).version_id)) from public.doc_types t where t.id = (i).type_id
$$;

create function private.doc_type_row(t public.doc_types, p_user uuid, p_role text) returns jsonb language sql stable security definer set search_path = pg_catalog as $$
  select jsonb_build_object('id', (t).id, 'code', (t).code, 'title', (t).title, 'title_hi', (t).title_hi, 'department', (t).department, 'class', (t).class, 'anchor', (t).anchor, 'area', (t).sop_area, 'route', (t).route, 'safety', (t).safety_critical, 'confidential', (t).confidential, 'copies', (t).copies, 'active', (t).active,
    'revision', v.revision, 'template_state', v.state, 'size', v.spec ->> 'size', 'favourite', exists (select 1 from public.doc_favourites f where f.user_id = p_user and f.type_id = (t).id),
    'can_fill', private.doc_allowed(t, p_role, 'fill') and p_role <> 'viewer', 'can_verify', private.doc_allowed(t, p_role, 'verify') and p_role <> 'viewer', 'can_approve', private.doc_allowed(t, p_role, 'approve') and p_role <> 'viewer', 'view_roles', to_jsonb((t).view_roles),
    'triggers', (select coalesce(jsonb_agg(c.label order by c.label), '[]') from public.doc_trigger_rules r join private.doc_trigger_catalog() c on c.key = r.trigger_key where r.type_id = (t).id and r.enabled),
    'last_generated', (select max(i.created_at) from public.doc_instances i where i.type_id = (t).id), 'open', (select count(*) from public.doc_instances i where i.type_id = (t).id and i.state in ('generated','issued','in_progress','returned') and (t).route <> 'none'))
  from (select x.revision, x.state, x.spec from public.doc_template_versions x where x.type_id = (t).id and x.state <> 'retired' order by (x.state = 'approved') desc, x.revision desc limit 1) v
$$;

create function public.document_read(p_view text, p_payload jsonb default '{}') returns jsonb language plpgsql volatile security definer set search_path = public, private, pg_catalog as $$
declare
  a jsonb := private.olo_actor(private.olo_reader_roles()); v_actor uuid := (a ->> 'actor')::uuid; v_company uuid := (a ->> 'company')::uuid; v_role text := a ->> 'role'; p jsonb := coalesce(p_payload, '{}');
  v jsonb; v_n bigint; i public.doc_instances%rowtype; t public.doc_types%rowtype; tv public.doc_template_versions%rowtype; c record; v_content jsonb; v_limit integer; v_offset integer; v_q text; v_sql text; v_money boolean; v_types uuid[]; v_boss boolean; v_admin boolean;
begin
  v_admin := v_role in ('owner','admin'); v_boss := v_admin or v_role = 'factory_manager'; v_money := private.doc_sees_money(v_role);
  v_limit := least(greatest(coalesce((p ->> 'limit')::integer, 10), 1), 100); v_offset := (greatest(coalesce((p ->> 'page')::integer, 1), 1) - 1) * v_limit;
  v_q := nullif(btrim(left(p ->> 'q', 80)), ''); if v_q is not null then v_q := '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%'; end if;
  select coalesce(array_agg(x.id), '{}') into v_types from public.doc_types x where x.company_id = v_company and private.doc_allowed(x, v_role, 'view');

  if p_view = 'overview' then
    return jsonb_build_object(
      'counters', (select jsonb_build_object('generated_today', count(*) filter (where (x.created_at at time zone 'Asia/Kolkata')::date = private.business_today()), 'to_complete', count(*) filter (where x.state in ('generated','issued','in_progress','returned') and y.route <> 'none'), 'to_verify', count(*) filter (where x.state = 'pending_verification'), 'to_approve', count(*) filter (where x.state = 'pending_approval'),
          'overdue', count(*) filter (where x.due_at < now() and x.state in ('generated','issued','in_progress','returned')), 'discrepancies', count(*) filter (where x.has_discrepancy and x.state not in ('cancelled','superseded','archived')), 'missing', count(*) filter (where x.missing_count > 0 and x.state in ('generated','issued','in_progress','returned') and y.route <> 'none'))
        from public.doc_instances x join public.doc_types y on y.id = x.type_id where x.company_id = v_company and x.type_id = any(v_types) and (x.state not in ('approved','archived','superseded','cancelled','verified') or x.created_at > now() - interval '2 days'))
      || jsonb_build_object('active_templates', (select count(*) from public.doc_template_versions x join public.doc_types y on y.id = x.type_id where x.company_id = v_company and x.type_id = any(v_types) and x.state = 'approved' and y.active), 'templates_waiting', (select count(*) from public.doc_template_versions x where x.company_id = v_company and x.type_id = any(v_types) and x.state = 'review'),
          'failed', (select count(*) from public.doc_generation_jobs x where x.company_id = v_company and x.type_id = any(v_types) and x.state = 'failed') + (select count(*) from public.doc_schedules x where x.company_id = v_company and x.type_id = any(v_types) and x.active and x.last_error is not null), 'to_print', (select count(*) from public.doc_print_jobs x join public.doc_instances z on z.id = x.instance_id where x.company_id = v_company and z.type_id = any(v_types) and x.state in ('queued','opened','failed'))),
      'departments', (select coalesce(jsonb_agg(jsonb_build_object('department', d.department, 'types', d.types, 'approved', d.approved, 'open', d.open) order by d.department), '[]') from (select y.department, count(*) types, count(*) filter (where exists (select 1 from public.doc_template_versions x where x.type_id = y.id and x.state = 'approved')) approved,
          sum((select count(*) from public.doc_instances x where x.type_id = y.id and x.state in ('generated','issued','in_progress','returned','pending_verification','pending_approval') and y.route <> 'none')) open from public.doc_types y where y.id = any(v_types) group by y.department) d),
      'attention', (select coalesce(jsonb_agg(private.doc_instance_row(x) order by x.due_at nulls last, x.created_at), '[]') from (select x.* from public.doc_instances x join public.doc_types y on y.id = x.type_id where x.company_id = v_company and x.type_id = any(v_types) and y.route <> 'none'
          and (x.due_at < now() and x.state in ('generated','issued','in_progress','returned') or x.state = 'pending_verification' and private.doc_allowed(y, v_role, 'verify') or x.state = 'pending_approval' and private.doc_allowed(y, v_role, 'approve') or x.assigned_to = v_actor and x.state in ('generated','issued','in_progress','returned')) order by x.due_at nulls last, x.created_at limit 10) x),
      'recent', (select coalesce(jsonb_agg(private.doc_instance_row(x) order by x.created_at desc), '[]') from (select * from public.doc_instances x where x.company_id = v_company and x.type_id = any(v_types) order by x.created_at desc limit 6) x));

  elsif p_view = 'library' then
    with f as (select y.*, (select count(*) from public.doc_access_log l where l.type_id = y.id and l.actor_id = v_actor and l.created_at > now() - interval '90 days') uses, (select max(l.created_at) from public.doc_access_log l where l.type_id = y.id and l.actor_id = v_actor) used_at,
        exists (select 1 from public.doc_template_versions x where x.type_id = y.id and x.state = 'approved') ready from public.doc_types y where y.id = any(v_types) and (v_q is null or y.title ilike v_q or y.code ilike v_q or y.title_hi ilike v_q) and (p ->> 'department' is null or y.department = p ->> 'department') and (p ->> 'class' is null or y.class = any(string_to_array(p ->> 'class', ',')))
        and (p ->> 'code' is null or y.code = p ->> 'code')),
    g as (select * from f where (case p ->> 'show' when 'favourites' then exists (select 1 from public.doc_favourites z where z.user_id = v_actor and z.type_id = f.id) when 'recent' then used_at is not null when 'frequent' then uses > 0 when 'ready' then ready and active when 'waiting' then not ready when 'safety' then safety_critical when 'off' then not active else true end)),
    r as (select g.*, row_number() over (order by case when p ->> 'show' = 'recent' then used_at end desc nulls last, case when p ->> 'show' = 'frequent' then uses end desc nulls last, case when p ->> 'sort' = 'title' then title end, case when p ->> 'sort' = '-title' then title end desc, case when p ->> 'sort' = '-code' then code end desc, code) rn from g)
    select jsonb_build_object('total', (select count(*) from r), 'items', coalesce(jsonb_agg(private.doc_type_row(y, v_actor, v_role) order by r.rn), '[]')) into v from r join public.doc_types y on y.id = r.id where r.rn > v_offset and r.rn <= v_offset + v_limit;
    return v;

  elsif p_view in ('type','template','report') then
    select * into t from public.doc_types where company_id = v_company and code = p ->> 'code'; if not found or not private.doc_allowed(t, v_role, 'view') then raise exception 'Document type not found' using errcode = '22023'; end if;
    v := private.doc_type_row(t, v_actor, v_role) || jsonb_build_object('sops', private.doc_sops(v_company, t.sop_area), 'area_label', (select x.label from private.sop_areas() x where x.code = t.sop_area));
    if p_view = 'template' then
      if not v_admin then raise exception 'Only the owner or an administrator may open the template designer' using errcode = '42501'; end if;
      return jsonb_build_object('type', v, 'versions', (select jsonb_agg(jsonb_build_object('id', x.id, 'revision', x.revision, 'state', x.state, 'spec', x.spec, 'note', x.change_note, 'created_by', (select u.full_name from public.app_users u where u.id = x.created_by), 'created_at', x.created_at, 'submitted_at', x.submitted_at, 'approved_by', (select u.full_name from public.app_users u where u.id = x.approved_by), 'approved_at', x.approved_at, 'approval_note', x.approval_note,
          'competent_name', x.competent_name, 'competent_qualification', x.competent_qualification, 'competent_on', x.competent_on, 'documents', (select count(*) from public.doc_instances d where d.version_id = x.id)) order by x.revision desc) from public.doc_template_versions x where x.type_id = t.id),
        'lists', (select coalesce(jsonb_agg(jsonb_build_object('key', l.key, 'cols', l.cols) order by l.key), '[]') from private.doc_list_catalog() l where l.anchor = t.anchor), 'datasets', (select jsonb_agg(jsonb_build_object('key', d.key, 'title', d.title, 'dims', d.dims, 'cols', d.cols) order by d.title) from private.doc_dataset_catalog() d),
        'calcs', (select k.cols from private.doc_calc_catalog() k where k.anchor = t.anchor));
    end if;
    select * into tv from public.doc_template_versions x where x.type_id = t.id and x.state <> 'retired' order by (x.state = 'approved') desc, x.revision desc limit 1;
    v := jsonb_build_object('type', v, 'spec', tv.spec, 'template', jsonb_build_object('revision', tv.revision, 'state', tv.state, 'approved_at', tv.approved_at, 'competent_name', tv.competent_name),
      'sources', (select coalesce(jsonb_agg(jsonb_build_object('key', d.key, 'title', d.title, 'grain', d.grain, 'source', d.source, 'calculation', d.calculation, 'missing', d.missing, 'excludes', d.excludes, 'basis', d.basis)), '[]') from private.doc_dataset_catalog() d where d.key in (select b.value ->> 'data' from jsonb_array_elements(tv.spec -> 'blocks') b)));
    if p_view = 'report' then
      if t.anchor not in ('period','none') then raise exception 'This document is for one record' using errcode = '22023'; end if;
      if coalesce((p ->> 'to')::date - (p ->> 'from')::date, 0) not between 0 and 1100 then raise exception 'Check the dates' using errcode = '22023'; end if;
      v := v || jsonb_build_object('content', private.doc_values(v_company, tv.spec, t.anchor, null, (p ->> 'from')::date, (p ->> 'to')::date, p ->> 'shift', (p ->> 'machine_id')::uuid, v_money));
    else
      v := v || jsonb_build_object('anchor', (select jsonb_build_object('label', x.label, 'href', x.href) from private.doc_anchor_catalog() x where x.key = t.anchor), 'documents', (select coalesce(jsonb_agg(private.doc_instance_row(x) order by x.created_at desc), '[]') from (select * from public.doc_instances x where x.type_id = t.id order by x.created_at desc limit 10) x),
        'machines', (select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'name', m.machine_name) order by m.machine_name), '[]') from public.machines m where m.company_id = v_company and t.anchor in ('period','shift')),
        'people', (select coalesce(jsonb_agg(jsonb_build_object('id', u.id, 'name', u.full_name) order by u.full_name), '[]') from public.app_users u where u.company_id = v_company and u.is_active and u.dealer_id is null and u.role <> 'viewer' and private.doc_allowed(t, u.role, 'fill')));
    end if;
    return v;

  elsif p_view = 'records' then
    if not exists (select 1 from public.doc_types x where x.id = any(v_types) and x.anchor = p ->> 'anchor') then raise exception 'Unknown record type' using errcode = '22023'; end if;
    select * into c from private.doc_anchor_catalog() x where x.key = p ->> 'anchor'; if not found then raise exception 'Unknown record type' using errcode = '22023'; end if;
    execute format('select coalesce(jsonb_agg(jsonb_build_object(''id'', q.id, ''label'', q.label, ''at'', q.at) order by q.at desc nulls last), ''[]'') from (select t.id, %s label, t.%I at from public.%I t where t.company_id = $1 and ($3::uuid is null or t.id = $3) and ($2::text is null or (%s) ilike $2) order by t.%I desc nulls last limit 20) q', c.name_sql, c.recent_col, c.table_name, c.name_sql, c.recent_col) into v using v_company, v_q, (p ->> 'id')::uuid;
    return jsonb_build_object('label', c.label, 'items', v);

  elsif p_view = 'instances' then
    with f as (select x.*, y.title, y.department dept, y.route from public.doc_instances x join public.doc_types y on y.id = x.type_id where x.company_id = v_company and x.type_id = any(v_types) and (v_q is null or x.instance_number ilike v_q or x.anchor_label ilike v_q or y.title ilike v_q) and (p ->> 'department' is null or y.department = p ->> 'department') and (p ->> 'code' is null or x.code = p ->> 'code')
        and (p ->> 'state' is null or x.state = any(string_to_array(p ->> 'state', ','))) and (p ->> 'anchor_id' is null or x.anchor_id = (p ->> 'anchor_id')::uuid)
        and case p ->> 'show' when 'pending' then x.state in ('draft','generated','issued','in_progress','returned','on_hold') and y.route <> 'none' when 'overdue' then x.due_at < now() and x.state in ('generated','issued','in_progress','returned') when 'missing' then x.missing_count > 0 and y.route <> 'none' and x.state in ('generated','issued','in_progress','returned') when 'mine' then x.assigned_to = v_actor and x.state in ('generated','issued','in_progress','returned')
          when 'verify' then x.state = 'pending_verification' when 'approve' then x.state = 'pending_approval' when 'decide' then x.state = 'pending_verification' and private.doc_allowed(y, v_role, 'verify') or x.state = 'pending_approval' and private.doc_allowed(y, v_role, 'approve') when 'discrepancy' then x.has_discrepancy and x.state not in ('cancelled','superseded','archived')
          when 'archive' then x.state in ('archived','superseded','cancelled','rejected') when 'today' then (x.created_at at time zone 'Asia/Kolkata')::date = private.business_today() when 'contingency' then x.mode = 'contingency' else true end),
    r as (select f.id, row_number() over (order by case when p ->> 'sort' = 'number' then f.instance_number end, case when p ->> 'sort' = '-number' then f.instance_number end desc, case when p ->> 'sort' = 'title' then f.title end, case when p ->> 'sort' = '-title' then f.title end desc, case when p ->> 'sort' = 'due' then f.due_at end nulls last, case when p ->> 'sort' = 'created' then f.created_at end, f.created_at desc, f.instance_number desc) rn from f)
    select jsonb_build_object('total', (select count(*) from r), 'items', coalesce(jsonb_agg(private.doc_instance_row(x) order by r.rn), '[]')) into v from r join public.doc_instances x on x.id = r.id where r.rn > v_offset and r.rn <= v_offset + v_limit;
    return v;

  elsif p_view in ('instance','scan') then
    if p_view = 'scan' then
      select x.id into i.id from public.doc_instances x where x.verify_token = (p ->> 'token')::uuid and x.company_id = v_company and x.type_id = any(v_types); if i.id is null then raise exception 'Document not found' using errcode = '22023'; end if;
      insert into public.doc_access_log(company_id, type_id, instance_id, action, actor_id, actor_name) select v_company, x.type_id, x.id, 'scan', v_actor, a ->> 'name' from public.doc_instances x where x.id = i.id;
      return jsonb_build_object('id', i.id);
    end if;
    i := private.doc_get(v_company, v_role, (p ->> 'id')::uuid, 'view', false); select * into t from public.doc_types where id = i.type_id; select * into tv from public.doc_template_versions where id = i.version_id;
    v_content := private.doc_content(i, v_money);
    return jsonb_build_object('instance', private.doc_instance_row(i) || jsonb_build_object('row_version', i.row_version, 'token', i.verify_token, 'period_from', i.period_from, 'period_to', i.period_to, 'shift', i.shift_name, 'machine_id', i.machine_id, 'discrepancy_note', i.discrepancy_note, 'amend_reason', i.amend_reason, 'amends_id', i.amends_id, 'superseded_by', i.superseded_by, 'paper_issued_to', i.paper_issued_to, 'paper_reason', i.paper_reason, 'paper_started_at', i.paper_started_at, 'paper_completed_at', i.paper_completed_at,
        'issued_at', i.issued_at, 'submitted_at', i.submitted_at, 'verified_at', i.verified_at, 'approved_at', i.approved_at, 'submitted_by', (select u.full_name from public.app_users u where u.id = i.submitted_by), 'verified_by', (select u.full_name from public.app_users u where u.id = i.verified_by), 'approved_by', (select u.full_name from public.app_users u where u.id = i.approved_by), 'is_submitter', i.submitted_by = v_actor, 'is_verifier', i.verified_by = v_actor),
      'type', private.doc_type_row(t, v_actor, v_role), 'spec', tv.spec, 'template', jsonb_build_object('revision', tv.revision, 'approved_at', tv.approved_at, 'competent_name', tv.competent_name), 'content', v_content,
      'missing', case when t.route = 'none' or i.state not in ('draft','generated','issued','in_progress','returned','on_hold') then '[]'::jsonb else private.doc_missing(i.id, tv.spec, v_content) end,
      'entries', (select coalesce(jsonb_agg(jsonb_build_object('b', e.block_key, 'r', e.row_key, 'f', e.field_key, 'v', private.doc_entry_json(e), 'by', e.recorded_by_name, 'at', e.recorded_at, 'source', e.source)), '[]') from public.doc_entries e where e.instance_id = i.id and (v_money or not exists (select 1 from private.doc_fields(tv.spec) x where x.block_key = e.block_key and x.field_key = e.field_key and x.ftype = 'money'))),
      'anchor', (select jsonb_build_object('label', x.label, 'href', replace(x.href, '{id}', coalesce(i.anchor_id::text, ''))) from private.doc_anchor_catalog() x where x.key = i.anchor_type),
      'history', (select coalesce(jsonb_agg(jsonb_build_object('from', h.from_state, 'to', h.to_state, 'by', h.actor_name, 'reason', h.reason, 'at', h.created_at) order by h.seq), '[]') from public.doc_status_history h where h.instance_id = i.id),
      'changes', (select coalesce(jsonb_agg(jsonb_build_object('label', x.label, 'row', h.row_key, 'old', case when x.ftype = 'money' and not v_money then null else h.old_value end, 'new', case when x.ftype = 'money' and not v_money then null else h.new_value end, 'by', h.changed_by_name, 'reason', h.reason, 'at', h.created_at) order by h.created_at desc), '[]') from (select * from public.doc_entry_changes h where h.instance_id = i.id order by h.created_at desc limit 100) h join private.doc_fields(tv.spec) x on x.block_key = h.block_key and x.field_key = h.field_key),
      'attachments', (select coalesce(jsonb_agg(jsonb_build_object('id', h.id, 'path', h.storage_path, 'name', h.file_name, 'mime', h.mime_type, 'by', h.uploaded_by_name, 'at', h.created_at) order by h.created_at), '[]') from public.doc_attachments h where h.instance_id = i.id),
      'prints', (select coalesce(jsonb_agg(jsonb_build_object('id', h.id, 'state', h.state, 'copies', h.copies, 'reprint', h.is_reprint, 'reason', h.reprint_reason, 'by', h.requested_by_name, 'at', h.created_at, 'destination', (select d.name from public.doc_print_destinations d where d.id = h.destination_id)) order by h.created_at desc), '[]') from public.doc_print_jobs h where h.instance_id = i.id),
      'revisions', (select coalesce(jsonb_agg(jsonb_build_object('id', h.id, 'revision', h.revision, 'state', h.state) order by h.revision), '[]') from public.doc_instances h where h.company_id = v_company and h.instance_number = i.instance_number),
      'printers', (select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'name', d.name, 'paper', d.paper) order by (d.department = t.department) desc, d.name), '[]') from public.doc_print_destinations d where d.company_id = v_company and d.active),
      'people', (select coalesce(jsonb_agg(jsonb_build_object('id', u.id, 'name', u.full_name) order by u.full_name), '[]') from public.app_users u where u.company_id = v_company and u.is_active and u.dealer_id is null and u.role <> 'viewer' and private.doc_allowed(t, u.role, 'fill')));

  elsif p_view = 'print_queue' then
    with f as (select x.*, z.instance_number, z.anchor_label, z.code from public.doc_print_jobs x join public.doc_instances z on z.id = x.instance_id where x.company_id = v_company and z.type_id = any(v_types) and (v_q is null or z.instance_number ilike v_q) and x.state = any(string_to_array(coalesce(p ->> 'state', 'queued,opened,failed'), ',')) and (p ->> 'destination' is null or x.destination_id = (p ->> 'destination')::uuid))
    select jsonb_build_object('total', (select count(*) from f), 'items', coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'instance_id', x.instance_id, 'number', x.instance_number, 'label', x.anchor_label, 'code', x.code, 'title', (select y.title from public.doc_types y where y.company_id = v_company and y.code = x.code), 'destination', d.name, 'paper', d.paper, 'copies', x.copies, 'labels', x.copy_labels, 'state', x.state, 'reprint', x.is_reprint, 'reason', x.reprint_reason, 'by', x.requested_by_name, 'at', x.created_at, 'opened_at', x.opened_at, 'confirmed_by', x.confirmed_by_name, 'confirmed_at', x.confirmed_at, 'error', x.last_error, 'attempts', x.attempts) order by x.created_at desc), '[]'),
      'destinations', (select coalesce(jsonb_agg(to_jsonb(d2) - 'company_id' order by d2.name), '[]') from public.doc_print_destinations d2 where d2.company_id = v_company)) into v from (select * from f order by created_at desc offset v_offset limit v_limit) x join public.doc_print_destinations d on d.id = x.destination_id;
    return v;

  elsif p_view = 'templates' then
    with f as (select y.*, x.id vid, x.revision, x.state vstate, x.change_note, x.approved_at, x.submitted_at from public.doc_types y join lateral (select * from public.doc_template_versions z where z.type_id = y.id and z.state <> 'retired' order by (z.state in ('draft','review')) desc, z.revision desc limit 1) x on true where y.id = any(v_types) and (v_q is null or y.title ilike v_q or y.code ilike v_q) and (p ->> 'department' is null or y.department = p ->> 'department') and (p ->> 'state' is null or x.state = p ->> 'state') and (p ->> 'safety' is null or y.safety_critical = (p ->> 'safety')::boolean))
    select jsonb_build_object('total', (select count(*) from f), 'items', coalesce(jsonb_agg(jsonb_build_object('id', x.vid, 'code', x.code, 'title', x.title, 'department', x.department, 'safety', x.safety_critical, 'revision', x.revision, 'state', x.vstate, 'note', x.change_note, 'approved_at', x.approved_at, 'active', x.active) order by x.code), '[]')) into v from (select * from f order by code offset v_offset limit v_limit) x;
    return v || jsonb_build_object('waiting', (select coalesce(jsonb_object_agg(w.department, w.n), '{}') from (select y.department, count(*) n from public.doc_template_versions x join public.doc_types y on y.id = x.type_id where x.company_id = v_company and x.type_id = any(v_types) and x.state = 'review' and not y.safety_critical group by 1) w));

  elsif p_view = 'configuration' then
    -- Quality and production propose and sign tolerances and standards here; the commands decide who may change the rest.
    if not (v_boss or v_role in ('quality','production_manager')) then raise exception 'Your role may not open the document configuration' using errcode = '42501'; end if;
    return jsonb_build_object(
      'triggers', (select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'event', c2.label, 'code', y.code, 'title', y.title, 'enabled', r.enabled, 'ready', exists (select 1 from public.doc_template_versions x where x.type_id = y.id and x.state = 'approved'), 'notify_roles', r.notify_roles, 'due_minutes', r.due_minutes) order by c2.label, y.code), '[]') from public.doc_trigger_rules r join public.doc_types y on y.id = r.type_id join private.doc_trigger_catalog() c2 on c2.key = r.trigger_key where r.company_id = v_company),
      'gates', (select jsonb_agg(jsonb_build_object('key', g.key, 'label', g.label, 'anchor', g.anchor, 'requirements', (select coalesce(jsonb_agg(jsonb_build_object('code', y.code, 'title', y.title, 'enabled', r.enabled, 'ready', exists (select 1 from public.doc_template_versions x where x.type_id = y.id and x.state = 'approved')) order by y.code), '[]') from public.doc_gate_requirements r join public.doc_types y on y.id = r.type_id where r.company_id = v_company and r.gate_key = g.key),
          'choices', (select coalesce(jsonb_agg(jsonb_build_object('code', y.code, 'title', y.title) order by y.code), '[]') from public.doc_types y where y.company_id = v_company and y.anchor = g.anchor and y.route <> 'none'))) from private.doc_gate_catalog() g),
      'failures', (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'event', x.trigger_key, 'code', y.code, 'title', y.title, 'error', x.last_error, 'attempts', x.attempts, 'at', x.updated_at) order by x.updated_at desc), '[]') from (select * from public.doc_generation_jobs x where x.company_id = v_company and x.state = 'failed' order by x.updated_at desc limit 50) x join public.doc_types y on y.id = x.type_id),
      'destinations', (select coalesce(jsonb_agg(to_jsonb(d) - 'company_id' order by d.name), '[]') from public.doc_print_destinations d where d.company_id = v_company),
      'tolerances', (select coalesce(jsonb_agg(to_jsonb(k) - 'company_id' || jsonb_build_object('mine', k.proposed_by = v_actor) order by k.stage, k.created_at desc), '[]') from public.doc_tolerances k where k.company_id = v_company and k.retired_at is null),
      'standards', (select coalesce(jsonb_agg(to_jsonb(k) - 'company_id' || jsonb_build_object('mine', k.set_by = v_actor) order by k.metric, k.applies_to, k.revision desc), '[]') from public.doc_standards k where k.company_id = v_company and k.retired_at is null));
  elsif p_view = 'schedules' then
    return jsonb_build_object('items', (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'code', y.code, 'title', y.title, 'cadence', x.cadence, 'every_days', x.every_days, 'roles', x.recipient_roles, 'active', x.active, 'next_run_on', x.next_run_on, 'last_run_at', x.last_run_at, 'error', x.last_error, 'ready', exists (select 1 from public.doc_template_versions z where z.type_id = y.id and z.state = 'approved')) order by x.active desc, y.code), '[]') from public.doc_schedules x join public.doc_types y on y.id = x.type_id where x.company_id = v_company and x.type_id = any(v_types)),
      'reports', (select coalesce(jsonb_agg(jsonb_build_object('code', y.code, 'title', y.title, 'department', y.department) order by y.code), '[]') from public.doc_types y where y.id = any(v_types) and y.anchor in ('period','none') and y.class in ('analysis','mgmt','register')), 'can_edit', v_boss);
  elsif p_view = 'overrides' then
    return jsonb_build_object('can_decide', v_boss, 'items', (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'gate', c2.label, 'label', x.anchor_label, 'reason', x.reason, 'state', x.state, 'by', x.requested_by_name, 'at', x.created_at, 'decided_by', x.approved_by_name, 'note', x.decision_note, 'mine', x.requested_by = v_actor, 'open', private.doc_gate_open_items(v_company, x.gate_key, x.anchor_type, x.anchor_id)) order by (x.state = 'requested') desc, x.created_at desc), '[]') from (select * from public.doc_gate_overrides x where x.company_id = v_company and (v_boss or x.requested_by = v_actor) order by (x.state = 'requested') desc, x.created_at desc limit 50) x join private.doc_gate_catalog() c2 on c2.key = x.gate_key));
  elsif p_view = 'gate' then
    select * into c from private.doc_gate_catalog() x where x.key = p ->> 'gate'; if not found then raise exception 'Unknown control gate' using errcode = '22023'; end if;
    return jsonb_build_object('label', c.label, 'record', private.doc_anchor_label(v_company, c.anchor, (p ->> 'anchor_id')::uuid), 'open', private.doc_gate_open_items(v_company, c.key, c.anchor, (p ->> 'anchor_id')::uuid));

  elsif p_view = 'audit' then
    if not (v_boss or v_role = 'quality') then raise exception 'Your role may not open the document audit' using errcode = '42501'; end if;
    with f as (select h.created_at at, h.actor_name who, case when h.from_state is null then 'Created' else 'Moved to ' || replace(h.to_state, '_', ' ') end what, h.reason detail, h.instance_id, i2.instance_number number, i2.code, i2.type_id from public.doc_status_history h join public.doc_instances i2 on i2.id = h.instance_id where h.company_id = v_company
      union all select l.created_at, l.actor_name, case l.action when 'scan' then 'Opened by QR code' when 'package' then 'Downloaded a package' when 'blank' then 'Printed a blank template' else 'Downloaded ' || upper(l.action) end, l.detail, l.instance_id, (select i3.instance_number from public.doc_instances i3 where i3.id = l.instance_id), (select y.code from public.doc_types y where y.id = l.type_id), l.type_id from public.doc_access_log l where l.company_id = v_company
      union all select c3.created_at, c3.changed_by_name, 'Changed a value', concat_ws(' ', replace(c3.field_key, '_', ' ') || ': ', '"' || coalesce(c3.old_value, 'empty') || '" to "' || coalesce(c3.new_value, 'empty') || '"', c3.reason), c3.instance_id, i4.instance_number, i4.code, i4.type_id from public.doc_entry_changes c3 join public.doc_instances i4 on i4.id = c3.instance_id where c3.company_id = v_company and (v_money or not exists (select 1 from public.doc_types y2 where y2.id = i4.type_id and y2.confidential))),
    g as (select * from f where (type_id is null or type_id = any(v_types)) and (v_q is null or number ilike v_q or who ilike v_q or code ilike v_q) and (p ->> 'from' is null or (at at time zone 'Asia/Kolkata')::date >= (p ->> 'from')::date) and (p ->> 'to' is null or (at at time zone 'Asia/Kolkata')::date <= (p ->> 'to')::date))
    select jsonb_build_object('total', (select count(*) from g), 'items', coalesce(jsonb_agg(to_jsonb(x) - 'type_id' order by x.at desc), '[]')) into v from (select * from g order by at desc offset v_offset limit v_limit) x;
    return v;

  elsif p_view = 'package' then
    -- Each document is checked on its own: a package never shows a document its reader could not open.
    if p ->> 'anchor' not in ('job','order','heat','inspection','dispatch') then raise exception 'Unknown package' using errcode = '22023'; end if;
    if private.doc_anchor_label(v_company, p ->> 'anchor', (p ->> 'id')::uuid) is null then raise exception 'Record not found' using errcode = '22023'; end if;
    select jsonb_build_object('label', private.doc_anchor_label(v_company, p ->> 'anchor', (p ->> 'id')::uuid), 'items', coalesce(jsonb_agg(private.doc_instance_row(x) order by array_position(string_to_array(p ->> 'codes', ','), x.code), x.created_at) filter (where x.type_id = any(v_types)), '[]'), 'withheld', count(*) filter (where not x.type_id = any(v_types)))
      into v from private.doc_related(v_company, p ->> 'anchor', (p ->> 'id')::uuid) r join public.doc_instances x on x.company_id = v_company and x.anchor_type = r.anchor and x.anchor_id = r.id where x.state not in ('cancelled','superseded','rejected') and (p ->> 'codes' is null or x.code = any(string_to_array(p ->> 'codes', ',')));
    return v;
  elsif p_view = 'genealogy' then
    v_sql := case p ->> 'anchor' when 'job' then 'production_job' when 'heat' then 'foundry_batch' when 'order' then 'order' when 'dispatch' then 'dispatch' end;
    if v_sql is null or private.doc_anchor_label(v_company, p ->> 'anchor', (p ->> 'id')::uuid) is null then raise exception 'Record not found' using errcode = '22023'; end if;
    return jsonb_build_object('label', private.doc_anchor_label(v_company, p ->> 'anchor', (p ->> 'id')::uuid), 'graph', private.trace_graph(v_company, v_sql, (p ->> 'id')::uuid),
      'documents', (select coalesce(jsonb_agg(private.doc_instance_row(x) order by x.created_at), '[]') from private.doc_related(v_company, p ->> 'anchor', (p ->> 'id')::uuid) r join public.doc_instances x on x.company_id = v_company and x.anchor_type = r.anchor and x.anchor_id = r.id where x.type_id = any(v_types) and x.state not in ('cancelled','superseded')));
  end if;
  raise exception 'Unknown view' using errcode = '22023';
end $$;
revoke all on function public.document_read(text, jsonb) from public, anon; grant execute on function public.document_read(text, jsonb) to authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- Scans of completed paper. Private bucket; one folder per document; only people who may fill the document can add.
-- ---------------------------------------------------------------------------------------------------------------
insert into storage.buckets(id, name, public, file_size_limit, allowed_mime_types) values ('document-scans', 'document-scans', false, 10485760, '{application/pdf,image/jpeg,image/png,image/webp}') on conflict (id) do nothing;
create function private.doc_scan_access(p_name text, p_write boolean) returns boolean language plpgsql stable security definer set search_path = pg_catalog as $$
declare i public.doc_instances%rowtype; t public.doc_types%rowtype; v_role text := private.get_current_user_role();
begin
  if p_name !~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f-]{36}\.(pdf|jpg|png|webp)$' or split_part(p_name, '/', 1)::uuid is distinct from private.get_current_user_company_id() or private.get_current_user_dealer_id() is not null then return false; end if;
  select * into i from public.doc_instances where id = split_part(p_name, '/', 2)::uuid and company_id = private.get_current_user_company_id(); if not found then return false; end if;
  select * into t from public.doc_types where id = i.type_id;
  return private.doc_allowed(t, v_role, 'view') and (not p_write or private.doc_allowed(t, v_role, 'fill') and v_role <> 'viewer' and i.state not in ('approved','archived','superseded','cancelled','rejected'));
end $$;
create policy "document scans read" on storage.objects for select to authenticated using (bucket_id = 'document-scans' and private.doc_scan_access(name, false));
create policy "document scans insert" on storage.objects for insert to authenticated with check (bucket_id = 'document-scans' and private.doc_scan_access(name, true));

-- ---------------------------------------------------------------------------------------------------------------
-- Hourly worker: retries failed generation, runs due schedules, reminds about overdue documents.
-- ---------------------------------------------------------------------------------------------------------------
create function private.doc_worker(p_company uuid) returns jsonb language plpgsql security definer set search_path = public, private, pg_catalog as $$
declare r record; v_retried integer := 0; v_scheduled integer := 0; v_overdue integer := 0; v_failed integer; v_day date := private.business_today();
begin
  for r in select id from public.doc_generation_jobs where company_id = p_company and state in ('queued','failed') and attempts < 5 order by created_at limit 100 loop perform private.doc_run_job(r.id); v_retried := v_retried + 1; end loop;
  for r in select id from public.doc_schedules where company_id = p_company and active and next_run_on <= v_day and extract(hour from now() at time zone 'Asia/Kolkata') >= 6 order by next_run_on limit 100 loop perform private.doc_run_schedule(r.id, null, null); v_scheduled := v_scheduled + 1; end loop;
  for r in select x.id, x.instance_number, x.anchor_label, x.assigned_to, y.title, y.verify_roles from public.doc_instances x join public.doc_types y on y.id = x.type_id where x.company_id = p_company and x.due_at < now() and x.state in ('generated','issued','in_progress','returned') and y.route <> 'none'
      and not exists (select 1 from public.notifications n where n.company_id = p_company and n.condition_key like 'doc-late:' || x.id || ':%') limit 100 loop
    perform private.fsf_notify(p_company, r.verify_roles, case when r.assigned_to is not null then array[r.assigned_to] end, 'document_overdue', 'warning', r.title || ' is overdue', r.instance_number || coalesce(' for ' || r.anchor_label, ''), '/documents/generated/' || r.id, 'document', r.id, 'doc-late:' || r.id, null); v_overdue := v_overdue + 1;
  end loop;
  select count(*) into v_failed from public.doc_generation_jobs where company_id = p_company and state = 'failed';
  if v_failed > 0 and not exists (select 1 from public.notifications n where n.company_id = p_company and n.condition_key like 'doc-failed:' || v_day || ':%') then
    perform private.fsf_notify(p_company, array['owner','admin','factory_manager'], null, 'document_generation_failed', 'warning', v_failed || ' documents could not be generated', 'Open the configuration page to see why and try again.', '/documents/configuration', 'doc_generation', null, 'doc-failed:' || v_day, null); end if;
  return jsonb_build_object('examined', v_retried + v_scheduled, 'proposals', 0, 'alerts', v_overdue + v_failed, 'details', jsonb_build_object('retried', v_retried, 'scheduled', v_scheduled, 'overdue', v_overdue, 'failed', v_failed));
end $$;
alter function private.ap_job_registry() rename to ap_job_registry_before_documents;
do $$
declare v_result text := (select pg_get_function_result(p.oid) from pg_proc p where p.oid = 'private.ap_job_registry_before_documents()'::regprocedure);
begin
  execute format($f$create function private.ap_job_registry() returns %s language sql immutable set search_path = pg_catalog as $b$ select * from private.ap_job_registry_before_documents()
    union all values('documents.worker','hourly','Generate and schedule documents','Retries failed documents, runs due report schedules and reminds about overdue forms.') $b$ $f$, v_result);
end $$;
alter function private.ap_job_execute(uuid, text, uuid) rename to ap_job_execute_before_documents;
create function private.ap_job_execute(p_company uuid, p_job text, p_run uuid) returns jsonb language plpgsql security definer set search_path = public, private, pg_catalog as $$
begin
  if p_job = 'documents.worker' then return private.doc_worker(p_company); end if;
  return private.ap_job_execute_before_documents(p_company, p_job, p_run);
end $$;

do $$
declare r record;
begin
  for r in select p.oid::regprocedure f from pg_proc p where p.pronamespace = 'private'::regnamespace and (p.proname like 'doc\_%' or p.proname in ('ap_job_registry','ap_job_execute')) loop execute format('revoke all on function %s from public, anon, authenticated', r.f); end loop;
end $$;
grant execute on function private.doc_visible_types() to authenticated;
grant execute on function private.doc_scan_access(text, boolean) to authenticated;

commit;
