-- Production hotfix: the shared request limiter never worked.
-- 20260715030000 declared a PL/pgSQL variable named current_time. Inside SQL
-- statements PostgreSQL parses that name as the CURRENT_TIME keyword (time with
-- time zone), so every call failed with "reset_at is of type timestamp with time
-- zone but expression is of type time with time zone". The app treats a failing
-- limiter as unavailable and refuses the request, which returned 503 on
-- /api/health, PDF, report, invitation and public status routes and blocked staff
-- sign-in. Same signature, grants and behaviour; only the variable is renamed.
begin;

create or replace function public.consume_api_rate_limit(
  p_identifier text,
  p_limit integer,
  p_window_seconds integer
)
returns jsonb
language plpgsql
security definer
set search_path = public, private, pg_temp
as $$
declare
  current_entry private.api_rate_limits%rowtype;
  v_now timestamptz := clock_timestamp();
begin
  if length(trim(coalesce(p_identifier, ''))) = 0
    or p_limit < 1
    or p_window_seconds < 1
    or p_window_seconds > 86400 then
    raise exception 'Invalid rate limit parameters';
  end if;

  if random() < 0.01 then
    delete from private.api_rate_limits
    where reset_at < v_now - interval '1 day';
  end if;

  insert into private.api_rate_limits (identifier, request_count, reset_at, updated_at)
  values (p_identifier, 0, v_now + make_interval(secs => p_window_seconds), v_now)
  on conflict (identifier) do nothing;

  select * into current_entry
  from private.api_rate_limits
  where identifier = p_identifier
  for update;

  if current_entry.reset_at <= v_now then
    update private.api_rate_limits
    set request_count = 1,
        reset_at = v_now + make_interval(secs => p_window_seconds),
        updated_at = v_now
    where identifier = p_identifier
    returning * into current_entry;
  elsif current_entry.request_count >= p_limit then
    return jsonb_build_object(
      'allowed', false,
      'remaining', 0,
      'resetAt', (extract(epoch from current_entry.reset_at) * 1000)::bigint
    );
  else
    update private.api_rate_limits
    set request_count = request_count + 1,
        updated_at = v_now
    where identifier = p_identifier
    returning * into current_entry;
  end if;

  return jsonb_build_object(
    'allowed', true,
    'remaining', greatest(p_limit - current_entry.request_count, 0),
    'resetAt', (extract(epoch from current_entry.reset_at) * 1000)::bigint
  );
end;
$$;

revoke all on function public.consume_api_rate_limit(text, integer, integer) from public, anon, authenticated;
grant execute on function public.consume_api_rate_limit(text, integer, integer) to service_role;

commit;
