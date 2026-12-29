begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- The existing operational form sends the measured charge mode and the existing
-- SQL writer owns validation, revision and audit. Keep its grants and guards.
do $migration$
declare definition text := replace(pg_get_functiondef('public.save_foundry_record(text,uuid,uuid,timestamptz,jsonb)'::regprocedure),chr(13),'');
  anchor constant text := $text$    v_fields := array['batch_number','furnace_number','furnace_name','batch_sequence','production_date','scrap_id','external_source_id',$text$;
begin
  if length(definition)-length(replace(definition,anchor,'')) <> length(anchor) then
    raise exception 'Review the installed foundry heat save command before accepting its charge mode';
  end if;
  execute replace(definition,anchor,replace(anchor,'''batch_number''','''batch_number'',''charge_basis'''));
end
$migration$;

commit;
