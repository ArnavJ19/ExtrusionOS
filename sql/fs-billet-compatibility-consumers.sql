-- Read-only operator audit. Run against the database being prepared for cutover.
begin read only;
select c.oid::regclass compatibility_relation,c.relkind from pg_catalog.pg_class c
where c.oid=to_regclass('public.billet_batches');

select distinct pg_describe_object(d.classid,d.objid,d.objsubid) dependent
from pg_catalog.pg_depend d
where d.refclassid='pg_class'::regclass and d.refobjid=to_regclass('public.billet_batches')
  and not (d.classid='pg_rewrite'::regclass and exists(select 1 from pg_catalog.pg_rewrite r
    where r.oid=d.objid and r.ev_class=d.refobjid))
  and d.deptype in ('n','a')
order by dependent;

-- Parsed dependencies miss references inside PL/pgSQL and dynamic statement strings.
select n.nspname schema_name,p.proname routine,pg_get_function_identity_arguments(p.oid) arguments
from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace
where n.nspname in ('public','private')
  and (p.prosrc ~* 'public[." ]+billet_batches\M'
    or p.prosrc ~* '\m(from|join|into|update|table)\s+"?billet_batches\M')
order by schema_name,routine,arguments;
commit;
