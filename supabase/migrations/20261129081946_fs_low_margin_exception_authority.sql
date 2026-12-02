begin;
set local lock_timeout = '5s';

create function private.approved_low_margin_authority(p_quote public.quotes, p_require_matrix boolean)
returns boolean language sql stable security definer set search_path = ''
as $$
  select private.exception_restriction(p_quote.company_id,'low_margin_quote',p_quote.id)->>'blocker' is null
    and exists (
      select 1 from public.exception_requests r
      where r.company_id=p_quote.company_id and r.entity_id=p_quote.id and r.exception_type='low_margin_quote'
        and r.status='approved' and r.expires_at > now()
        and r.fingerprint=private.exception_quote_fingerprint(p_quote)
        and (not p_require_matrix or exists (
          select 1 from public.authority_approvals a
          join public.authority_rules band on band.id=a.rule_id and band.company_id=a.company_id and band.retired_at is null
          where a.company_id=r.company_id and a.source_type='quote' and a.source_id=r.entity_id
            and a.transaction_type=r.exception_type and a.source_version=concat('exception:',r.id,':',r.fingerprint) and a.completes
        ))
    );
$$;
revoke all on function private.approved_low_margin_authority(public.quotes,boolean) from public,anon,authenticated;

do $patch$
declare
  exception_command text := pg_get_functiondef('public.exception_command(text,jsonb)'::regprocedure);
  quote_guard text := pg_get_functiondef('private.authority_quote_guard()'::regprocedure);
  quote_transition text := pg_get_functiondef('private.enforce_quote_status_transition()'::regprocedure);
  blocker_check constant text := $blocker$    if v_restriction ->> 'blocker' is not null then raise exception '%', v_restriction ->> 'blocker'; end if;
  end if;
  update public.exception_requests set status = case$blocker$;
  quote_approval constant text := '    v_hold := old; v_hold.updated_at := clock_timestamp();';
  release_role constant text := $role$    if coalesce(v_role, '') not in ('owner', 'admin', 'sales_manager') then$role$;
begin
  if strpos(exception_command,blocker_check)=0 or strpos(quote_guard,quote_approval)=0
    or strpos(quote_transition,release_role)=0 then
    raise exception 'Review the quotation and exception decision paths before applying authority';
  end if;
  execute replace(exception_command,blocker_check,$blocker$
    if v_restriction ->> 'blocker' is not null then raise exception '%', v_restriction ->> 'blocker'; end if;
    if r.exception_type = 'low_margin_quote' and not private.authority_enforce(
      v_company, r.exception_type, 'quote', r.entity_id,
      concat('exception:',r.id,':',r.fingerprint), concat('exception:',r.id,':',r.fingerprint),
      (v_restriction->'detail'->>'grand_total')::numeric, r.requested_by
    ) then
      return jsonb_build_object('id',r.id,'status','pending',
        'message','First approval recorded. A different person must give the second approval.');
    end if;
  end if;
  update public.exception_requests set status = case$blocker$);
  execute replace(quote_guard,quote_approval,$quote$
    if v_type='low_margin_quote'
      and private.exception_quote_fingerprint(old)=private.exception_quote_fingerprint(new)
      and private.approved_low_margin_authority(old,true) then
      return new;
    end if;
    v_hold := old; v_hold.updated_at := clock_timestamp();$quote$);
  execute replace(quote_transition,release_role,$role$
    if coalesce(v_role, '') not in ('owner', 'admin', 'sales_manager')
      and not private.approved_low_margin_authority(new,exists (
        select 1 from public.authority_rules ar where ar.company_id=new.company_id
          and ar.transaction_type='low_margin_quote' and ar.retired_at is null
      )) then$role$);
end
$patch$;

notify pgrst, 'reload schema';
commit;
