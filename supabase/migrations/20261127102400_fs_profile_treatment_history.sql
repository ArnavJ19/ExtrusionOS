begin;
set local lock_timeout = '5s';

create index fs_treatment_input_profile_idx on public.treatment_inputs(company_id,profile_id,batch_id);

create function public.get_profile_treatment_history(p_profile uuid, p_page integer default 1)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare tenant_id uuid := private.get_current_user_company_id(); actor_role text := private.get_current_user_role();
  page_number integer := least(100000,greatest(1,coalesce(p_page,1)));
begin
  if tenant_id is null or not private.specialist_read_allowed(actor_role,'treatment')
    or not exists (
      select 1 from public.app_users
      where id=auth.uid() and company_id=tenant_id and is_active and dealer_id is null
    ) then
    raise exception 'Treatment history is unavailable to this session' using errcode='42501';
  end if;
  if not exists (
    select 1 from public.aluminium_profiles
    where id=p_profile and company_id=tenant_id and deleted_at is null
  ) then
    raise exception 'Profile is unavailable to this session' using errcode='42501';
  end if;
  return (
    with batch_ids as materialized (
      select distinct i.batch_id from public.treatment_inputs i
      where i.company_id=tenant_id and i.profile_id=p_profile
    ), records as (
      select b.id,b.batch_number,b.status,b.created_at,
        r.id recipe_id,r.recipe_code,r.name recipe_name,r.revision
      from batch_ids x
      join public.treatment_batches b on (b.company_id,b.id)=(tenant_id,x.batch_id)
      join public.treatment_recipes r on (r.company_id,r.id)=(b.company_id,b.recipe_id)
      order by b.created_at desc,b.id
      limit 10 offset (page_number-1)*10
    )
    select jsonb_build_object('count',(select count(*) from batch_ids),
      'rows',coalesce(jsonb_agg(to_jsonb(records) order by created_at desc,id),'[]'::jsonb))
    from records
  );
end
$$;

revoke all on function public.get_profile_treatment_history(uuid,integer) from public,anon;
grant execute on function public.get_profile_treatment_history(uuid,integer) to authenticated;

commit;
