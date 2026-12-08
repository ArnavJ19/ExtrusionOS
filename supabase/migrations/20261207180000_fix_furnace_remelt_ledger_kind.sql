-- The weighed scrap ledger (20261125141000) names a furnace issue or return from the 'extrusionos.scrap_posting'
-- context. The foundry charge ledger (20261201200600) replaced the heat and charge-line writers, which now set only
-- 'extrusionos.foundry_scrap_posting' ('remelt:<heat>' or 'remelt_return:<heat>'). Furnace issues were therefore
-- recorded as scrap weight corrections, and the monthly scrap reconciliation showed remelting as other adjustments.
-- The lot trigger now reads the furnace context from either setting. Function body only; trigger and grants unchanged.
-- Movements already posted keep their recorded kind.
do $scrap$
declare definition text := pg_get_functiondef('private.fs_capture_scrap_lot()'::regprocedure);
  anchor text := '  if actual<0 or actual>new.weight_kg or not actual<''Infinity''::numeric then';
begin
  if strpos(definition, anchor) = 0 then raise exception 'Review the existing scrap lot ledger trigger'; end if;
  execute replace(definition, anchor,
    '  if context is null and split_part(coalesce(current_setting(''extrusionos.foundry_scrap_posting'',true),''''),'':'',1) in (''remelt'',''remelt_return'') then
    context:=array[''furnace'',''foundry_batch'',split_part(current_setting(''extrusionos.foundry_scrap_posting'',true),'':'',2)];
  end if;
' || anchor);
end;
$scrap$;
