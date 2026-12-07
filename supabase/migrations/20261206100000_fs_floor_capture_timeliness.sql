begin;
set local lock_timeout = '5s';

create index floor_press_pushes_recording_idx on public.production_push_events(company_id, recorded_at)
where kind = 'push';
create index floor_help_receipts_recording_idx on public.offline_receipts(company_id, received_at)
where rpc = 'ap_floor' and command = 'help_raise' and state = 'applied';
create index floor_help_calls_recording_idx on public.floor_help_calls(company_id, raised_at);

create function public.get_floor_capture_timeliness()
returns jsonb
language sql stable security definer
set search_path = pg_catalog
as $$
  with scope as materialized (
    select private.commercial_actor(array['owner','admin','factory_manager','production_manager']) as company_id,
      statement_timestamp() as as_of, statement_timestamp() - interval '28 days' as since
  ), help_times as (
    select distinct on (o.result ->> 'id') o.result ->> 'id' as call_id, o.queued_at
    from scope s
    join public.offline_receipts o on o.company_id = s.company_id
    where o.rpc = 'ap_floor' and o.command = 'help_raise' and o.state = 'applied'
      and o.received_at between s.since and s.as_of
      and o.result ->> 'already_open' is distinct from 'true'
      and o.result ->> 'id' is not null
    order by o.result ->> 'id', o.received_at, o.request_id
  ), activity as (
    select h.station, 'help_call' as kind, q.queued_at as captured_at, h.raised_at as recorded_at
    from scope s
    join public.floor_help_calls h on h.company_id = s.company_id and h.raised_at between s.since and s.as_of
    left join help_times q on q.call_id = h.id::text
    union all
    select 'press', 'press_tap', p.client_at, p.recorded_at
    from scope s
    join public.production_push_events p on p.company_id = s.company_id and p.recorded_at between s.since and s.as_of
    where p.kind = 'push' and p.source = 'tap'
  ), counts as (
    select station, kind, count(*) as recorded,
      count(*) filter (where isfinite(captured_at) and captured_at <= recorded_at) as timed,
      count(*) filter (where isfinite(captured_at) and captured_at between recorded_at - interval '1 hour' and recorded_at) as within_hour
    from activity
    group by station, kind
  )
  select jsonb_build_object('as_of', s.as_of, 'since', s.since, 'rows', (
    select jsonb_agg(jsonb_build_object(
      'station', w.station, 'kind', w.kind, 'recorded', coalesce(c.recorded,0),
      'timed', coalesce(c.timed,0), 'within_hour', coalesce(c.within_hour,0)
    ) order by w.station,w.kind)
    from (values ('press','press_tap'),('press','help_call'),('saw','help_call'),('ageing','help_call'),
      ('qc_bench','help_call'),('packing','help_call'),('gate','help_call'),('furnace','help_call'),('stores','help_call')
    ) w(station,kind)
    left join counts c using (station,kind)
  ))
  from scope s;
$$;
revoke all on function public.get_floor_capture_timeliness() from public, anon, authenticated;
grant execute on function public.get_floor_capture_timeliness() to authenticated;

commit;
