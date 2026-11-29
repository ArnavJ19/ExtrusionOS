begin;

create table public.sales_win_reasons (
  company_id uuid not null references public.companies(id),
  quote_id uuid not null,
  revision_number integer not null,
  reason text not null check (reason in ('price','lead_time','availability','specification','service','repeat_business','other')),
  note text not null check (length(btrim(note)) between 3 and 300),
  recorded_by uuid not null references public.app_users(id),
  recorded_at timestamptz not null default clock_timestamp(),
  primary key(company_id, quote_id, revision_number),
  foreign key(company_id, quote_id) references public.quotes(company_id,id)
);
alter table public.sales_win_reasons enable row level security;
revoke all on public.sales_win_reasons from public, anon, authenticated;

create function public.sales_outcome_summary(p_command text, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = public, private as $$
declare
  c record;
  v_from date;
  v_id uuid;
  v_revision integer;
begin
  select * into c from private.ap_ctx(array['owner','admin','sales_manager','sales']);
  if p_command = 'win.record' then
    perform private.ap_keys(p_payload, array['quote_id','reason','note']);
    v_id := private.ap_uuid(p_payload, 'quote_id');
    select q.revision_number into v_revision from public.quotes q where q.company_id = c.company_id and q.id = v_id
      and q.deleted_at is null and exists (
        select 1 from public.orders o where o.company_id = q.company_id and o.quote_id = q.id
          and o.deleted_at is null and o.current_stage <> 'cancelled'
      ) for update;
    if not found then raise exception 'Record win reasons after confirming an order.'; end if;
    insert into public.sales_win_reasons(company_id, quote_id, revision_number, reason, note, recorded_by)
    values(c.company_id, v_id, v_revision, p_payload ->> 'reason',
      private.ap_text(p_payload ->> 'note', 'Win evidence', 3, 300), c.actor_id)
    on conflict (company_id, quote_id, revision_number) do update set reason = excluded.reason, note = excluded.note,
      recorded_by = excluded.recorded_by, recorded_at = clock_timestamp();
    return jsonb_build_object('recorded', true);
  elsif p_command = 'win.reason' then
    perform private.ap_keys(p_payload, array['quote_id']);
    return (select jsonb_build_object('reason', w.reason, 'note', w.note)
      from public.sales_win_reasons w join public.quotes q on q.company_id = w.company_id and q.id = w.quote_id and q.revision_number = w.revision_number
      where w.company_id = c.company_id and w.quote_id = private.ap_uuid(p_payload, 'quote_id') and q.deleted_at is null);
  elsif p_command = 'month' then
    perform private.ap4_need(c.role, array['owner','admin','sales_manager']);
    perform private.ap_keys(p_payload, array['month']);
    v_from := date_trunc('month', coalesce(nullif(p_payload ->> 'month', '')::date, private.ist_today()))::date;
    return (with records as (
      select q.id, q.total_before_gst value, coalesce(o.assigned_to, q.created_by) salesperson_id,
        w.first_order_on win_date, l.outcome loss, l.reason_code loss_reason, l.product_family,
        (l.recorded_at at time zone 'Asia/Kolkata')::date loss_date, a.reason win_reason
      from public.quotes q
      left join public.opportunities o on o.company_id = q.company_id and o.id = q.opportunity_id
      left join lateral (select min(k.order_date) first_order_on from public.orders k
        where k.company_id = q.company_id and k.quote_id = q.id and k.deleted_at is null and k.current_stage <> 'cancelled') w on true
      left join public.sales_win_reasons a on a.company_id = q.company_id and a.quote_id = q.id and a.revision_number = q.revision_number
      left join public.quote_outcomes l on l.company_id = q.company_id and l.quote_id = q.id and l.status = 'active' and l.quote_revision = q.revision_number
      where q.company_id = c.company_id and q.deleted_at is null and (w.first_order_on is not null or l.id is not null)
    ), report as (
      select case when r.win_date is not null then 'won' else r.loss end outcome,
        case when r.win_date is not null then coalesce(r.win_reason,'unrecorded') else r.loss_reason end reason,
        coalesce(u.full_name, 'Unassigned') salesperson,
        coalesce(r.product_family, p.family, 'Unspecified') product, count(*) quotes, round(coalesce(sum(r.value), 0), 2) value
      from records r
      left join public.app_users u on u.company_id = c.company_id and u.id = r.salesperson_id
      left join lateral (
        select case when count(distinct family) > 1 then 'Mixed profiles' else min(family) end family from (
          select coalesce(nullif(btrim(k.product_family), ''), nullif(btrim(k.application_category), '')) family
          from public.quote_items i join public.aluminium_profiles k on k.company_id = i.company_id and k.id = i.profile_id
          where i.company_id = c.company_id and i.quote_id = r.id
        ) x
      ) p on true
      where coalesce(r.win_date, r.loss_date) >= v_from
        and coalesce(r.win_date, r.loss_date) < (v_from + interval '1 month')::date
      group by 1,2,3,4
    )
    select jsonb_build_object('month', v_from, 'rows', coalesce(jsonb_agg(to_jsonb(x) order by x.outcome, x.reason, x.salesperson, x.product), '[]'))
      from report x);
  end if;
  raise exception 'Unknown quote outcome command.';
end
$$;
revoke all on function public.sales_outcome_summary(text,jsonb) from public, anon, authenticated;
grant execute on function public.sales_outcome_summary(text,jsonb) to authenticated;

commit;
