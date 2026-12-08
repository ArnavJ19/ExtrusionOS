-- Heat recall (20261126101000) starts from a failed chemistry retest of a heat whose billets were already issued to
-- the press. The chemistry rewrite (20261201200700) refused every sample on an issued heat, so a recall could never be
-- opened. An issued heat now accepts a retest sample only; melt and cast samples still follow the heat's actual stage.
-- A failed retest does not release anything: it only gives quality the failed result that recall containment needs.
-- Function body only; signature and grants unchanged.
do $chemistry$
declare definition text := pg_get_functiondef('private.write_foundry_chemistry(uuid,uuid,text,jsonb,text,text,text)'::regprocedure);
  anchor text := 'if heat.status in (''planned'',''cancelled'',''issued'')';
begin
  if strpos(definition, anchor) = 0 then raise exception 'Review the existing foundry chemistry writer'; end if;
  execute replace(definition, anchor,
    'if heat.status in (''planned'',''cancelled'') or (heat.status=''issued'' and p_stage<>''retest'')');
end;
$chemistry$;
