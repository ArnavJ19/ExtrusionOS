-- AP-050: the Monday "customers at risk" notice summarises many customers, yet it tagged its record link as a customer
-- with no customer identifier. The entity-reference registry (20261117114000) refuses a registered type without an
-- identifier, so the whole weekly health run aborted on Mondays. The notice now carries no record link; its action link
-- (/crm#at-risk) already opens the list. Function body only; signature and grants unchanged.
do $health$
declare definition text := pg_get_functiondef('private.ap8_health_run(uuid,uuid,date)'::regprocedure);
  anchor text := '''Open CRM to see the ten customers most at risk and why. Record each follow-up.'', ''customer'', null, ''/crm#at-risk''';
begin
  if strpos(definition, anchor) = 0 then raise exception 'Review the existing customer health run'; end if;
  execute replace(definition, anchor, '''Open CRM to see the ten customers most at risk and why. Record each follow-up.'', null, null, ''/crm#at-risk''');
end;
$health$;
