-- The Machines route, menu and table policy let the production manager, operators and viewers read machines,
-- but the shared list function answered "Permission denied for this database" for the machines list.
-- Only the reader list of that one entry changes. Creating and changing machines stays with the table policies.
begin;
do $migration$
declare
  fn constant regprocedure := (select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'get_operation_database_page');
  body text := replace(pg_get_functiondef(fn), E'\r', '');
  old_text constant text := '"sortFields":["machine_name","machine_code","machine_name","machine_type","status","created_at"],"roles":["owner","admin"]}';
  new_text constant text := '"sortFields":["machine_name","machine_code","machine_name","machine_type","status","created_at"],"roles":["owner","admin","production_manager","production","viewer"]}';
begin
  if (length(body) - length(replace(body, old_text, ''))) / length(old_text) <> 1 then
    raise exception 'Unexpected version of get_operation_database_page';
  end if;
  execute replace(body, old_text, new_text);
end;
$migration$;
commit;
