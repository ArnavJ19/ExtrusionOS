begin;
set local lock_timeout='5s';

-- Reading the billet limits of the presses always failed: the table alias "b" clashed with the variable "b", so PostgreSQL
-- refused the query. The billet limits screen and the press recommendation both read it. Only the alias changes.
do $migration$
declare
  body text:=replace(pg_get_functiondef('public.ap_billet_length(text,jsonb)'::regprocedure),E'\r','');
  edits constant text[][]:=array[
    ['to_jsonb(b) - ''company_id''','to_jsonb(s) - ''company_id'''],
    ['left join public.press_billet_settings b on b.machine_id = m.id and b.company_id = c.company_id','left join public.press_billet_settings s on s.machine_id = m.id and s.company_id = c.company_id']];
  i integer;
begin
  for i in 1..2 loop
    if (length(body)-length(replace(body,edits[i][1],'')))/length(edits[i][1])<>1 then raise exception 'Unexpected version of ap_billet_length (%)',i; end if;
    body:=replace(body,edits[i][1],edits[i][2]);
  end loop;
  execute body;
end;
$migration$;
commit;
