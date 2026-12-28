begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- A configured band enforces maker-checker. Any uncovered amount would fall
-- back to the legacy quotation approval rules during pilot operation.
create function private.pilot_missing_quote_approval_types(p_company uuid)
returns text[]
language sql stable set search_path = pg_catalog
as $$
  select coalesce(array_agg(q.kind order by q.kind), array[]::text[])
  from unnest(array['quote', 'low_margin_quote']) q(kind)
  where not coalesce((
    select range_agg(numrange(a.min_amount, a.max_amount, '[)')) @> numrange(0, null, '[)')
    from public.authority_rules a
    where a.company_id = p_company and a.transaction_type = q.kind and a.retired_at is null
      and cardinality(a.approver_roles) > 0
      and (a.second_approver_from is null or cardinality(a.second_approver_roles) > 0)
  ), false);
$$;
revoke all on function private.pilot_missing_quote_approval_types(uuid)
  from public, anon, authenticated, service_role;

do $migration$
declare
  definition text := replace(pg_get_functiondef('private.p20_gate_states(uuid,jsonb,text,text[])'::regprocedure),chr(13),'');
  anchor constant text := 'else v_detail := format(''%s approved pricing rule(s) in effect, each approved by a second person'', v_n); end if;';
begin
  if length(definition) - length(replace(definition, anchor, '')) <> length(anchor) then
    raise exception 'Review the installed Phase 20 pricing acceptance gate before adding quotation authority coverage';
  end if;
  execute replace(definition, anchor, $coverage$
        elsif cardinality(private.pilot_missing_quote_approval_types(p_company)) > 0 then
          v_measured := 'fail';
          v_detail := format('Publish complete authority bands for %s in Settings > Approval authority.',
            array_to_string(private.pilot_missing_quote_approval_types(p_company), ', '));
        else v_detail := format('%s approved pricing rule(s) in force, with complete quotation authority bands', v_n); end if;
  $coverage$);
end
$migration$;

commit;
