begin;
set local lock_timeout = '5s';

create or replace function private.ap3_bank_import(p_company uuid,p_actor uuid,p_payload jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
  v_rows jsonb;
  v_result jsonb;
  v_repeated integer;
begin
  if jsonb_typeof(p_payload -> 'rows')='array' and jsonb_array_length(p_payload -> 'rows') between 1 and 3000 then
    select jsonb_agg(case when x.value ->> 'reference' ~* '^EOS[0-9a-f]{32}$' then
      x.value || jsonb_build_object('reference',substring(x.value ->> 'narration' from '\m([0-9]{12,22})\M'),
        'narration',x.value ->> 'reference' || ' ' || left(coalesce(x.value ->> 'narration',''),460))
      else x.value end order by x.ordinality)
    into v_rows from jsonb_array_elements(p_payload -> 'rows') with ordinality x;
    p_payload := p_payload || jsonb_build_object('rows',v_rows);
  end if;

  v_result := private.fs_bank_import_base(p_company,p_actor,p_payload);
  if (v_result ->> 'already_imported')::boolean then return v_result; end if;

  -- Count retained lookalikes within this file without changing any transaction identities.
  select coalesce(sum(repeats.occurrences-1),0) into v_repeated
  from (
    select count(*) occurrences
    from public.bank_statement_lines line
    where line.company_id=p_company and line.statement_id=(v_result ->> 'statement_id')::uuid
      and line.reference is null
    group by line.txn_date,line.direction,line.amount,regexp_replace(lower(line.narration),'\s+',' ','g')
    having count(*)>1
  ) repeats;
  return v_result || jsonb_build_object('repeated_in_file',v_repeated);
end $$;
revoke all on function private.ap3_bank_import(uuid,uuid,jsonb) from public,anon,authenticated,service_role;

commit;
