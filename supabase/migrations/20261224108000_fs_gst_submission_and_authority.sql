-- FS-24: submit e-invoices and e-way bills without someone pressing a button, and agree each month's GST return.
-- FS-75: the approval matrix now also decides count corrections, expenses above the built-in limit, and discounts
--        that did not come from an approved quotation.
begin;
set local lock_timeout = '10s';

-- ---------------------------------------------------------------------------------------------------------------
-- 1. Automatic submission
-- ---------------------------------------------------------------------------------------------------------------
create table public.gst_automation_settings (
  company_id uuid primary key references public.companies(id), einvoice_auto boolean not null default false, eway_auto boolean not null default false,
  reason text not null check (length(btrim(reason)) between 10 and 500), updated_by uuid not null, updated_at timestamptz not null default clock_timestamp(),
  foreign key (company_id, updated_by) references public.app_users(company_id, id)
);
create table public.gst_submission_queue (
  id uuid primary key default gen_random_uuid(), company_id uuid not null references public.companies(id),
  document_kind text not null check (document_kind in ('einvoice','eway_bill')), invoice_id uuid, dispatch_id uuid,
  status text not null default 'queued' check (status in ('queued','sending','accepted','tested','needs_attention','withdrawn')),
  requested_by uuid not null, requested_at timestamptz not null default clock_timestamp(), attempts integer not null default 0 check (attempts >= 0),
  next_attempt_at timestamptz not null default clock_timestamp(), lease_until timestamptz, last_message text check (length(last_message) <= 1000), finished_at timestamptz,
  check ((document_kind = 'einvoice') = (invoice_id is not null)), check ((document_kind = 'eway_bill') = (dispatch_id is not null)),
  check ((status = 'sending') = (lease_until is not null)), check ((status in ('accepted','tested','withdrawn')) = (finished_at is not null)),
  foreign key (company_id, invoice_id) references public.invoices(company_id, id), foreign key (company_id, dispatch_id) references public.dispatches(company_id, id),
  foreign key (company_id, requested_by) references public.app_users(company_id, id)
);
create unique index gst_submission_invoice_live on public.gst_submission_queue(company_id, invoice_id) where invoice_id is not null and status not in ('withdrawn','tested');
create unique index gst_submission_dispatch_live on public.gst_submission_queue(company_id, dispatch_id) where dispatch_id is not null and status not in ('withdrawn','tested');
create index gst_submission_due on public.gst_submission_queue(next_attempt_at) where status in ('queued','sending');
create index gst_submission_list on public.gst_submission_queue(company_id, requested_at desc);
create index gst_submission_invoice_idx on public.gst_submission_queue(company_id, invoice_id);
create index gst_submission_dispatch_idx on public.gst_submission_queue(company_id, dispatch_id);
alter table public.gst_automation_settings enable row level security;
alter table public.gst_submission_queue enable row level security;
revoke all on public.gst_automation_settings, public.gst_submission_queue from public, anon, authenticated;
create trigger fs79_audit_history after insert or update or delete on public.gst_automation_settings for each row execute function private.audit_row_change('invoices');

create function private.fs_queue_gst(p_company uuid, p_kind text, p_id uuid, p_actor uuid) returns uuid
language plpgsql security definer set search_path = pg_catalog as $$
declare v_id uuid; v_actor uuid;
begin
  -- The person who issued the document; a scheduled or system change is attributed to whoever switched automation on.
  select id into v_actor from public.app_users where company_id = p_company and id = p_actor and dealer_id is null;
  if v_actor is null then select updated_by into v_actor from public.gst_automation_settings where company_id = p_company; end if;
  if v_actor is null then return null; end if;
  insert into public.gst_submission_queue(company_id, document_kind, invoice_id, dispatch_id, requested_by)
  values (p_company, p_kind, case when p_kind = 'einvoice' then p_id end, case when p_kind = 'eway_bill' then p_id end, v_actor)
  on conflict do nothing returning id into v_id;
  return v_id;
end
$$;
revoke all on function private.fs_queue_gst(uuid, text, uuid, uuid) from public, anon, authenticated;

create function private.fs_eway_due(p_company uuid, p_dispatch uuid) returns boolean
language sql stable security definer set search_path = pg_catalog as $$
  select exists (select 1 from public.dispatches d
    join public.invoices i on (i.company_id, i.dispatch_id) = (d.company_id, d.id) and i.deleted_at is null and i.issued_at is not null and i.status not in ('draft','cancelled')
    where d.company_id = p_company and d.id = p_dispatch and d.delivery_status = 'dispatched' and nullif(btrim(coalesce(d.eway_bill_number, '')), '') is null
      and i.grand_total > coalesce((select s.eway_threshold from public.dispatch_autopilot_settings s where s.company_id = p_company), 50000))
$$;
revoke all on function private.fs_eway_due(uuid, uuid) from public, anon, authenticated;

create function private.fs_gst_on_issue() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare s public.gst_automation_settings; v_invoice public.invoices;
begin
  select * into s from public.gst_automation_settings where company_id = new.company_id;
  if s.company_id is null then return null; end if;
  if tg_table_name = 'invoices' then
    select * into v_invoice from public.invoices where id = new.id;
    if v_invoice.issued_at is null or v_invoice.status in ('draft','cancelled') or v_invoice.deleted_at is not null or v_invoice.opening_cutover_id is not null then return null; end if;
    if s.einvoice_auto and nullif(btrim(v_invoice.customer_snapshot ->> 'gst_number'), '') is not null
      and exists (select 1 from public.einvoice_settings e where e.company_id = new.company_id and e.applicable and v_invoice.invoice_date >= e.applicable_from)
      and not exists (select 1 from public.invoice_irns r where r.company_id = new.company_id and r.invoice_id = new.id) then
      perform private.fs_queue_gst(new.company_id, 'einvoice', new.id, auth.uid());
    end if;
    if s.eway_auto and v_invoice.dispatch_id is not null and private.fs_eway_due(new.company_id, v_invoice.dispatch_id) then
      perform private.fs_queue_gst(new.company_id, 'eway_bill', v_invoice.dispatch_id, auth.uid());
    end if;
  elsif s.eway_auto and private.fs_eway_due(new.company_id, new.id) then
    -- The vehicle is loaded and released: the bill has to exist before it passes the gate.
    perform private.fs_queue_gst(new.company_id, 'eway_bill', new.id, auth.uid());
  end if;
  return null;
exception when others then
  -- Issuing an invoice or releasing a vehicle never fails because of the queue; the pending list still shows the document.
  raise warning 'GST submission was not queued for %: %', new.id, sqlerrm;
  return null;
end
$$;
revoke all on function private.fs_gst_on_issue() from public, anon, authenticated;
create constraint trigger zz_fs24_gst_queue after insert or update of status, issued_at on public.invoices deferrable initially deferred for each row execute function private.fs_gst_on_issue();
create constraint trigger zz_fs24_gst_queue after update of delivery_status on public.dispatches deferrable initially deferred for each row
  when (new.delivery_status = 'dispatched' and old.delivery_status is distinct from 'dispatched') execute function private.fs_gst_on_issue();
comment on trigger zz_fs24_gst_queue on public.invoices is 'follow-up: Queues the e-invoice and e-way bill when the owner has switched that on';
comment on trigger zz_fs24_gst_queue on public.dispatches is 'follow-up: Queues the e-way bill when the vehicle is released';

-- The server worker. It acts as the person who issued the document, through the same commands the screens use.
create function public.gst_submission_worker(p_command text, p_payload jsonb default '{}'::jsonb) returns jsonb
language plpgsql security definer set search_path = public, private as $$
declare q public.gst_submission_queue%rowtype; v_rows jsonb := '[]'::jsonb; v_source jsonb; v_previous text; v_state text; v_message text; v_irn jsonb;
begin
  if p_command = 'claim' then
    for q in select * from public.gst_submission_queue where company_id = (p_payload ->> 'company_id')::uuid
        and ((status = 'queued' and next_attempt_at <= clock_timestamp()) or (status = 'sending' and lease_until < clock_timestamp()))
      order by next_attempt_at, id limit least(greatest(coalesce((p_payload ->> 'limit')::integer, 5), 1), 20) for update skip locked loop
      v_previous := current_setting('request.jwt.claim.sub', true);
      begin
        if q.document_kind = 'einvoice' then
          perform set_config('request.jwt.claim.sub', q.requested_by::text, true);
          v_source := public.ap_einvoice('sources', jsonb_build_object('invoice_ids', jsonb_build_array(q.invoice_id))) -> 'invoices' -> 0;
        else v_source := private.ap4_eway_source(q.company_id, q.dispatch_id); end if;
        perform set_config('request.jwt.claim.sub', coalesce(v_previous, ''), true);
      exception when others then
        perform set_config('request.jwt.claim.sub', coalesce(v_previous, ''), true);
        update public.gst_submission_queue set status = 'needs_attention', lease_until = null, attempts = attempts + 1, last_message = left(regexp_replace(sqlerrm, '^(AP|NOV): ', ''), 1000) where id = q.id;
        continue;
      end;
      update public.gst_submission_queue set status = 'sending', lease_until = clock_timestamp() + interval '2 minutes', attempts = attempts + 1 where id = q.id;
      v_rows := v_rows || jsonb_build_array(jsonb_build_object('id', q.id, 'kind', q.document_kind, 'record_id', coalesce(q.invoice_id, q.dispatch_id), 'actor_id', q.requested_by, 'attempts', q.attempts + 1, 'source', v_source,
        'previous', (select w.id from public.eway_provider_receipts w where w.company_id = q.company_id and w.dispatch_id = q.dispatch_id order by w.recorded_at desc, w.id desc limit 1)));
    end loop;
    return v_rows;
  elsif p_command = 'save_irn' then
    select * into q from public.gst_submission_queue where id = (p_payload ->> 'id')::uuid and status = 'sending' and document_kind = 'einvoice';
    if q.id is null then raise exception 'This submission is no longer being sent' using errcode = 'P0002'; end if;
    v_previous := current_setting('request.jwt.claim.sub', true);
    perform set_config('request.jwt.claim.sub', q.requested_by::text, true);
    v_irn := public.ap_einvoice('import_irn', p_payload -> 'receipt');
    perform set_config('request.jwt.claim.sub', coalesce(v_previous, ''), true);
    return v_irn;
  elsif p_command = 'finish' then
    v_state := p_payload ->> 'state'; v_message := left(p_payload ->> 'message', 1000);
    if v_state not in ('accepted','tested','retry','needs_attention') then raise exception 'Unknown result' using errcode = '22023'; end if;
    select * into q from public.gst_submission_queue where id = (p_payload ->> 'id')::uuid for update;
    if q.id is null or q.status <> 'sending' then return jsonb_build_object('ignored', true); end if;
    -- Five tries over about four hours, then a person looks at it.
    if v_state = 'retry' and q.attempts >= 5 then v_state := 'needs_attention'; end if;
    update public.gst_submission_queue set status = case v_state when 'retry' then 'queued' else v_state end, lease_until = null, last_message = v_message,
      next_attempt_at = case when v_state = 'retry' then clock_timestamp() + make_interval(mins => (array[2, 10, 45, 180, 180])[least(q.attempts, 5)]) else next_attempt_at end,
      finished_at = case when v_state in ('accepted','tested') then clock_timestamp() end where id = q.id;
    if v_state = 'needs_attention' then
      perform private.ap3_notify_roles(q.company_id, array['accounts','owner'], 'gst_submission', 'critical',
        case q.document_kind when 'einvoice' then 'E-invoice not accepted' else 'E-way bill not accepted' end, v_message, case q.document_kind when 'einvoice' then 'invoice' else 'dispatch' end,
        coalesce(q.invoice_id, q.dispatch_id), '/invoices/gst-queue', 'gst-submission:' || q.id, null);
    else
      update public.notifications set resolved_at = clock_timestamp() where company_id = q.company_id and condition_key = 'gst-submission:' || q.id and resolved_at is null and v_state in ('accepted','tested');
    end if;
    return jsonb_build_object('status', v_state);
  end if;
  raise exception 'Unknown request' using errcode = '22023';
end
$$;
revoke all on function public.gst_submission_worker(text, jsonb) from public, anon, authenticated;
grant execute on function public.gst_submission_worker(text, jsonb) to service_role;

-- ---------------------------------------------------------------------------------------------------------------
-- 2. Agreeing the month's return with the register
-- ---------------------------------------------------------------------------------------------------------------
create table public.gst_filing_reviews (
  id uuid primary key, company_id uuid not null references public.companies(id), period_month date not null check (extract(day from period_month) = 1), version integer not null check (version > 0),
  acknowledgement text not null check (length(btrim(acknowledgement)) between 5 and 60), filed_on date not null,
  register_figures jsonb not null check (jsonb_typeof(register_figures) = 'object'), filed_figures jsonb not null check (jsonb_typeof(filed_figures) = 'object'),
  explanation text check (explanation is null or length(btrim(explanation)) between 10 and 1000), status text not null default 'prepared' check (status in ('prepared','agreed','returned','replaced')),
  prepared_by uuid not null, prepared_at timestamptz not null default clock_timestamp(), decided_by uuid, decided_at timestamptz, decision_note text check (decision_note is null or length(btrim(decision_note)) between 3 and 500),
  unique (company_id, period_month, version), check ((status in ('agreed','returned')) <= (decided_by is not null)), check (decided_by is distinct from prepared_by),
  foreign key (company_id, prepared_by) references public.app_users(company_id, id), foreign key (company_id, decided_by) references public.app_users(company_id, id)
);
create unique index gst_filing_review_live on public.gst_filing_reviews(company_id, period_month) where status in ('prepared','agreed');
alter table public.gst_filing_reviews enable row level security;
revoke all on public.gst_filing_reviews from public, anon, authenticated;
create trigger fs79_audit_history after insert or update or delete on public.gst_filing_reviews for each row execute function private.audit_row_change('invoices');

-- The same documents the outward register lists, added up the way the return asks for them.
create function private.fs_gst_month(p_company uuid, p_month date) returns jsonb
language sql stable security definer set search_path = pg_catalog as $$
  with inv as (
    select i.id, i.invoice_number, i.subtotal, i.cgst_amount cgst, i.sgst_amount + i.utgst_amount sgst, i.igst_amount igst, i.tax_total, i.grand_total,
      nullif(btrim(i.customer_snapshot ->> 'gst_number'), '') is not null as registered
    from public.invoices i where i.company_id = p_company and i.invoice_date >= p_month and i.invoice_date < p_month + interval '1 month'
      and i.deleted_at is null and i.issued_at is not null and i.status <> 'cancelled' and i.opening_cutover_id is null
  ), cr as (
    select c.subtotal, c.tax_total, c.grand_total from public.credit_notes c
    where c.company_id = p_company and c.credit_date >= p_month and c.credit_date < p_month + interval '1 month' and c.status = 'issued'
  )
  select jsonb_build_object(
    'b2b_count', count(*) filter (where registered), 'b2b_taxable', coalesce(sum(subtotal) filter (where registered), 0), 'b2c_taxable', coalesce(sum(subtotal) filter (where not registered), 0),
    'cgst', coalesce(sum(cgst), 0), 'sgst', coalesce(sum(sgst), 0), 'igst', coalesce(sum(igst), 0),
    'credit_count', (select count(*) from cr), 'credit_taxable', coalesce((select sum(subtotal) from cr), 0), 'credit_tax', coalesce((select sum(tax_total) from cr), 0))
  from inv
$$;
revoke all on function private.fs_gst_month(uuid, date) from public, anon, authenticated;

create function public.gst_compliance_command(p_command text, p_payload jsonb default '{}'::jsonb) returns jsonb
language plpgsql security definer set search_path = public, private as $$
declare c record; s public.gst_automation_settings; q public.gst_submission_queue%rowtype; r public.gst_filing_reviews%rowtype; v_page integer; v_total bigint; v_rows jsonb; v_status text; v_month date; v_register jsonb; v_filed jsonb;
  v_keys constant text[] := array['b2b_count','b2b_taxable','b2c_taxable','cgst','sgst','igst','credit_count','credit_taxable','credit_tax']; k text; v_different boolean; v_id uuid; v_missing jsonb;
begin
  if p_command in ('queue','settings') then select * into c from private.ap_ctx(array['owner','admin','accounts','dispatch_manager','dispatch']);
  else select * into c from private.ap_ctx(array['owner','admin','accounts']); end if;
  select * into s from public.gst_automation_settings where company_id = c.company_id;

  if p_command = 'settings' then
    perform private.ap_keys(p_payload, array[]::text[]);
    return jsonb_build_object('einvoice_auto', coalesce(s.einvoice_auto, false), 'eway_auto', coalesce(s.eway_auto, false), 'reason', s.reason, 'updated_at', s.updated_at, 'can_change', c.role = 'owner',
      'updated_by', (select full_name from public.app_users where id = s.updated_by), 'einvoice_applies', coalesce((select applicable from public.einvoice_settings where company_id = c.company_id), false),
      'eway_threshold', coalesce((select eway_threshold from public.dispatch_autopilot_settings where company_id = c.company_id), 50000));
  elsif p_command = 'save_settings' then
    perform private.ap_keys(p_payload, array['einvoice_auto','eway_auto','reason']);
    if c.role <> 'owner' then raise exception 'AP: Only the owner decides whether documents are submitted automatically.' using errcode = '42501'; end if;
    if jsonb_typeof(p_payload -> 'einvoice_auto') is distinct from 'boolean' or jsonb_typeof(p_payload -> 'eway_auto') is distinct from 'boolean' then raise exception 'AP: Choose on or off for each document.'; end if;
    if (p_payload ->> 'einvoice_auto')::boolean and not exists (select 1 from public.einvoice_settings where company_id = c.company_id and applicable) then
      raise exception 'AP: Accounts must first confirm that e-invoicing applies.'; end if;
    insert into public.gst_automation_settings(company_id, einvoice_auto, eway_auto, reason, updated_by)
      values (c.company_id, (p_payload ->> 'einvoice_auto')::boolean, (p_payload ->> 'eway_auto')::boolean, private.ap_text(p_payload ->> 'reason', 'Reason', 10, 500), c.actor_id)
      on conflict (company_id) do update set einvoice_auto = excluded.einvoice_auto, eway_auto = excluded.eway_auto, reason = excluded.reason, updated_by = excluded.updated_by, updated_at = clock_timestamp();
    return jsonb_build_object('saved', true);

  elsif p_command = 'queue' then
    perform private.ap_keys(p_payload, array['page','status']);
    v_page := private.ap3_page(p_payload); v_status := nullif(p_payload ->> 'status', '');
    if v_status is not null and v_status not in ('queued','sending','accepted','tested','needs_attention','withdrawn') then raise exception 'AP: Invalid filter.'; end if;
    with x as (select g.*, i.invoice_number, d.dispatch_number, u.full_name requester, count(*) over () total from public.gst_submission_queue g
        left join public.invoices i on i.id = g.invoice_id left join public.dispatches d on d.id = g.dispatch_id left join public.app_users u on u.id = g.requested_by
      where g.company_id = c.company_id and (v_status is null or g.status = v_status) and (c.role not in ('dispatch_manager','dispatch') or g.document_kind = 'eway_bill')
      order by (g.status = 'needs_attention') desc, g.requested_at desc, g.id limit 10 offset (v_page - 1) * 10)
    select coalesce(jsonb_agg(jsonb_build_object('id', id, 'kind', document_kind, 'record_id', coalesce(invoice_id, dispatch_id), 'number', coalesce(invoice_number, dispatch_number), 'status', status, 'attempts', attempts,
        'requested_by', requester, 'requested_at', requested_at, 'next_attempt_at', case when status = 'queued' then next_attempt_at end, 'message', last_message, 'finished_at', finished_at)
        order by (status = 'needs_attention') desc, requested_at desc, id), '[]'::jsonb), max(total) into v_rows, v_total from x;
    return jsonb_build_object('rows', v_rows, 'total', coalesce(v_total, 0), 'page', v_page, 'can_act', c.role in ('owner','admin','accounts'),
      'counts', (select coalesce(jsonb_object_agg(status, n), '{}'::jsonb) from (select status, count(*) n from public.gst_submission_queue where company_id = c.company_id and (c.role not in ('dispatch_manager','dispatch') or document_kind = 'eway_bill') group by 1) z));
  elsif p_command in ('retry','withdraw') then
    perform private.ap_keys(p_payload, array['id','reason']);
    select * into q from public.gst_submission_queue where id = private.ap_uuid(p_payload, 'id') and company_id = c.company_id for update;
    if q.id is null then raise exception 'AP: This submission is not available.'; end if;
    if p_command = 'retry' then
      if q.status not in ('needs_attention','queued') then raise exception 'AP: Only a submission that stopped can be sent again.'; end if;
      update public.gst_submission_queue set status = 'queued', attempts = 0, next_attempt_at = clock_timestamp(), requested_by = c.actor_id where id = q.id;
    else
      if q.status not in ('needs_attention','queued') then raise exception 'AP: This submission has already been sent.'; end if;
      update public.gst_submission_queue set status = 'withdrawn', finished_at = clock_timestamp(), last_message = 'Withdrawn: ' || private.ap_text(p_payload ->> 'reason', 'Reason', 5, 300) where id = q.id;
    end if;
    update public.notifications set resolved_at = clock_timestamp() where company_id = c.company_id and condition_key = 'gst-submission:' || q.id and resolved_at is null;
    return jsonb_build_object('id', q.id);
  end if;

  if p_command in ('month','prepare_review') then
    v_month := (p_payload ->> 'month')::date;
    if v_month is null or extract(day from v_month) <> 1 or v_month > date_trunc('month', private.business_today())::date then raise exception 'AP: Choose a month up to the current one.'; end if;
    v_register := private.fs_gst_month(c.company_id, v_month);
  end if;
  if p_command = 'month' then
    perform private.ap_keys(p_payload, array['month']);
    -- Invoices of a registered buyer that the return will miss, because they carry no invoice reference number.
    select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'number', x.invoice_number, 'date', x.invoice_date, 'total', x.grand_total) order by x.invoice_date, x.invoice_number), '[]'::jsonb) into v_missing
      from (select i.id, i.invoice_number, i.invoice_date, i.grand_total from public.invoices i join public.einvoice_settings e on e.company_id = i.company_id and e.applicable and i.invoice_date >= e.applicable_from
        where i.company_id = c.company_id and i.invoice_date >= v_month and i.invoice_date < v_month + interval '1 month' and i.deleted_at is null and i.issued_at is not null and i.status <> 'cancelled'
          and i.opening_cutover_id is null and nullif(btrim(i.customer_snapshot ->> 'gst_number'), '') is not null
          and not exists (select 1 from public.invoice_irns n where n.company_id = i.company_id and n.invoice_id = i.id) order by i.invoice_date, i.invoice_number limit 50) x;
    return jsonb_build_object('month', v_month, 'register', v_register, 'without_irn', v_missing, 'actor_id', c.actor_id,
      'reviews', coalesce((select jsonb_agg(jsonb_build_object('id', w.id, 'version', w.version, 'status', w.status, 'acknowledgement', w.acknowledgement, 'filed_on', w.filed_on, 'register', w.register_figures, 'filed', w.filed_figures,
          'explanation', w.explanation, 'prepared_by', p.full_name, 'mine', w.prepared_by = c.actor_id, 'prepared_at', w.prepared_at, 'decided_by', d.full_name, 'decided_at', w.decided_at, 'note', w.decision_note,
          'register_changed', w.status in ('prepared','agreed') and w.register_figures is distinct from v_register) order by w.version desc)
        from public.gst_filing_reviews w left join public.app_users p on p.id = w.prepared_by left join public.app_users d on d.id = w.decided_by where w.company_id = c.company_id and w.period_month = v_month), '[]'::jsonb));
  elsif p_command = 'prepare_review' then
    perform private.ap_keys(p_payload, array['request_id','month','acknowledgement','filed_on','filed','explanation']);
    v_id := private.ap_uuid(p_payload, 'request_id'); v_filed := p_payload -> 'filed';
    perform pg_advisory_xact_lock(hashtextextended(c.company_id::text || ':gst-review:' || v_month::text, 0));
    if exists (select 1 from public.gst_filing_reviews where id = v_id and company_id = c.company_id) then return jsonb_build_object('id', v_id); end if;
    if jsonb_typeof(v_filed) is distinct from 'object' or not v_filed ?& v_keys or v_filed - v_keys <> '{}'::jsonb then raise exception 'AP: Enter every figure from the filed return.'; end if;
    foreach k in array v_keys loop if jsonb_typeof(v_filed -> k) <> 'number' then raise exception 'AP: Enter every figure from the filed return.'; end if; end loop;
    select bool_or(abs((v_filed ->> x)::numeric - (v_register ->> x)::numeric) > 0.99) into v_different from unnest(v_keys) x;
    if v_different and nullif(btrim(coalesce(p_payload ->> 'explanation', '')), '') is null then raise exception 'AP: The filed figures differ from the register. Explain the difference.'; end if;
    if (p_payload ->> 'filed_on')::date is null or (p_payload ->> 'filed_on')::date > private.business_today() or (p_payload ->> 'filed_on')::date < v_month then raise exception 'AP: Check the filing date.'; end if;
    if exists (select 1 from public.gst_filing_reviews where company_id = c.company_id and period_month = v_month and status = 'agreed') and not (c.role in ('owner','admin')) then
      raise exception 'AP: This month is already agreed. The owner or an administrator can replace it.'; end if;
    update public.gst_filing_reviews set status = 'replaced' where company_id = c.company_id and period_month = v_month and status in ('prepared','agreed');
    insert into public.gst_filing_reviews(id, company_id, period_month, version, acknowledgement, filed_on, register_figures, filed_figures, explanation, prepared_by)
      values (v_id, c.company_id, v_month, coalesce((select max(version) from public.gst_filing_reviews where company_id = c.company_id and period_month = v_month), 0) + 1,
        private.ap_text(p_payload ->> 'acknowledgement', 'Acknowledgement number', 5, 60), (p_payload ->> 'filed_on')::date, v_register, v_filed, private.ap_text(p_payload ->> 'explanation', 'Explanation', 10, 1000, false), c.actor_id);
    return jsonb_build_object('id', v_id, 'different', v_different);
  elsif p_command = 'decide_review' then
    perform private.ap_keys(p_payload, array['id','decision','note']);
    select * into r from public.gst_filing_reviews where id = private.ap_uuid(p_payload, 'id') and company_id = c.company_id for update;
    if r.id is null or r.status <> 'prepared' then raise exception 'AP: This return is not waiting for a decision.'; end if;
    if r.prepared_by = c.actor_id then raise exception 'AP: A second person agrees the return; you prepared it.' using errcode = '42501'; end if;
    if p_payload ->> 'decision' not in ('agreed','returned') then raise exception 'AP: Agree it or return it.'; end if;
    if p_payload ->> 'decision' = 'agreed' and r.register_figures is distinct from private.fs_gst_month(c.company_id, r.period_month) then raise exception 'AP: The register changed after this was prepared. Prepare it again.'; end if;
    update public.gst_filing_reviews set status = p_payload ->> 'decision', decided_by = c.actor_id, decided_at = clock_timestamp(),
      decision_note = private.ap_text(p_payload ->> 'note', 'Note', 3, 500, p_payload ->> 'decision' = 'returned') where id = r.id;
    return jsonb_build_object('id', r.id);
  end if;
  raise exception 'AP: Unknown request.';
end
$$;
revoke all on function public.gst_compliance_command(text, jsonb) from public, anon, authenticated;
grant execute on function public.gst_compliance_command(text, jsonb) to authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- 3. Approval matrix: the remaining paths
-- ---------------------------------------------------------------------------------------------------------------
-- A count correction already has a second person. With a stock rule in force its value also decides who that is, and
-- above the second-approver amount the first approval is kept and nothing is posted until another person agrees.
create function private.fs_count_authority(p_company uuid, p_source_type text, p_source uuid, p_requester uuid, p_quantity numeric, p_rate numeric) returns boolean
language plpgsql security definer set search_path = pg_catalog as $$
declare v_amount numeric; v_version text;
begin
  if coalesce(p_quantity, 0) = 0 or not private.fs_stock_has_authority(p_company) then return true; end if;
  if coalesce(p_rate, 0) <= 0 then raise exception 'AP: This correction has no value to approve. Set the item cost or the billet rate first.' using errcode = '23514'; end if;
  v_amount := round(abs(p_quantity) * p_rate, 2); v_version := md5(p_quantity::text || ':' || p_rate::text);
  return private.authority_enforce(p_company, 'stock_adjustment', p_source_type, p_source, v_version, v_version, v_amount, p_requester);
end
$$;
revoke all on function private.fs_count_authority(uuid, text, uuid, uuid, numeric, numeric) from public, anon, authenticated;

do $counts$
declare v_def text; v_new text;
begin
  v_def := replace(pg_get_functiondef('public.decide_maintenance_spare_count(uuid,text,text)'::regprocedure), E'\r', '');
  v_new := replace(v_def, E'    if request.counted<>balance then\n', E'    if not private.fs_count_authority(company,''maintenance_spare_count'',p_count,request.counted_by,request.counted-balance,part.average_rate) then return p_count; end if;\n    if request.counted<>balance then\n');
  if v_new = v_def then raise exception 'Review the spare count decision before connecting it to approvals'; end if;
  execute v_new;
  v_def := replace(pg_get_functiondef('private.fs_stock_inner_assurance_apply__count_review(uuid,uuid,uuid,jsonb,jsonb)'::regprocedure), E'\r', '');
  v_new := replace(v_def, E'      perform private.fs_stock_posting(''count_adjustment'',''cycle_count'',cl.count_id);\n',
    E'      if not private.fs_count_authority(p_company,''cycle_count_line'',cl.id,(select o.counted_by from public.cycle_count_observations o where o.company_id=p_company and o.line_id=cl.id order by o.counted_at desc,o.id desc limit 1),v_num-sb.total_weight_kg,private.metal_reference_rate(p_company,private.business_today())) then\n'
    || E'        return jsonb_build_object(''label'',''First approval recorded'',''href'',''/tasks/assurance/counts/''||cl.count_id,''message'',''A second person must approve this correction before the bundle changes.'');\n      end if;\n'
    || E'      perform private.fs_stock_posting(''count_adjustment'',''cycle_count'',cl.count_id);\n');
  if v_new = v_def then raise exception 'Review the cycle count decision before connecting it to approvals'; end if;
  execute v_new;
  -- Expenses: a rule may now let another role approve above the built-in limit, not only narrow it.
  v_def := replace(pg_get_functiondef('private.transition_expense_approval(uuid,text,text)'::regprocedure), E'\r', '');
  v_new := replace(v_def, 'v_finance_limit := v_role in (''owner'', ''admin'') or v_expense.total_amount <= private.expense_approval_threshold();',
    'v_finance_limit := v_role in (''owner'', ''admin'') or v_expense.total_amount <= private.expense_approval_threshold()
    or (private.expense_authority_configured(v_company_id)
      and coalesce((private.authority_check(v_company_id, ''expense'', v_expense.total_amount, auth.uid(), v_expense.created_by) ->> ''allowed'')::boolean, false));');
  if v_new = v_def then raise exception 'Review the expense limit before connecting it to approvals'; end if;
  execute v_new;
end
$counts$;

-- A discount is given and approved on the quotation. An order or invoice line may carry it over, never add to it.
create function private.fs_guard_carried_discount() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare v_allowed numeric;
begin
  if coalesce(new.discount, 0) <= 0 or (tg_op = 'UPDATE' and new.discount is not distinct from old.discount and new.quote_item_id is not distinct from old.quote_item_id) then return new; end if;
  select max(discount) into v_allowed from public.quote_items where company_id = new.company_id and id = new.quote_item_id;
  if tg_table_name = 'invoice_items' then
    select greatest(v_allowed, max(discount)) into v_allowed from public.order_items where company_id = new.company_id and id = (to_jsonb(new) ->> 'order_item_id')::uuid;
  end if;
  if new.discount > coalesce(v_allowed, 0) + 0.005 then
    raise exception 'AP: Give this discount on the quotation, where it is approved. The line may carry at most INR %.', to_char(coalesce(v_allowed, 0), 'FM999999999990.00') using errcode = '23514';
  end if;
  return new;
end
$$;
revoke all on function private.fs_guard_carried_discount() from public, anon, authenticated;
create trigger zz_fs75_carried_discount before insert or update on public.order_items for each row execute function private.fs_guard_carried_discount();
create trigger zz_fs75_carried_discount before insert or update on public.invoice_items for each row execute function private.fs_guard_carried_discount();

commit;
