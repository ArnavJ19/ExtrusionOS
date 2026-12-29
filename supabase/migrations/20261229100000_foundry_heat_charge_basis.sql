-- Every new heat was refused with "Review the foundry record and its editable fields before saving": the heat form sends
-- charge_basis (added by 20261201200600), but save_foundry_record (20261125125000) did not list it as an editable field.
-- Only that list changes. The batch triggers still decide when the basis may change.
begin;
do $migration$
declare
  fn constant regprocedure := 'public.save_foundry_record(text,uuid,uuid,timestamptz,jsonb)'::regprocedure;
  body text := replace(pg_get_functiondef(fn), E'\r', '');
  old_text constant text := '''alloy_composition_source'',''heat_number'',''notes''];';
  new_text constant text := '''alloy_composition_source'',''heat_number'',''notes'',''charge_basis''];';
begin
  if (length(body) - length(replace(body, old_text, ''))) / length(old_text) <> 1 then
    raise exception 'Unexpected version of save_foundry_record';
  end if;
  execute replace(body, old_text, new_text);
end;
$migration$;
commit;
