begin;

create function public.get_factory_die_corrections()
returns table(id uuid, die_number text, profile_id uuid, total_runs integer, correction_count bigint)
language sql stable security invoker set search_path = ''
as $$
  select d.id, d.die_number, d.profile_id, d.total_runs, (
    select count(*) from public.die_corrections c
    where c.company_id = d.company_id and c.die_id = d.id
  )
  from (
    select die.id, die.die_number, die.profile_id, die.total_runs, die.company_id
    from public.dies die
    where die.company_id = (select public.get_current_user_company_id())
      and (select public.get_current_user_role()) in ('owner','admin','production_manager','quality')
      and (select public.get_current_user_dealer_id()) is null
      and die.deleted_at is null and die.total_runs >= 10
    order by die.last_used_date desc nulls last, die.id
    limit 250
  ) d;
$$;
revoke execute on function public.get_factory_die_corrections() from public, anon;
grant execute on function public.get_factory_die_corrections() to authenticated;

commit;
