-- The billet chemistry gate (20261116091000) refuses to allocate an in-house billet whose heat is not released with
-- independently approved passing chemistry. The priority allocator still picked such billets first (in-house before
-- outsourced), so one held heat raised inside the run and aborted allocation for every order. The allocator now skips
-- held in-house billets with the same test the gate uses and moves on to released or outsourced stock.
-- Function body only; signature and grants unchanged.
do $allocator$
declare definition text := pg_get_functiondef('public.allocate_billets_by_priority(uuid)'::regprocedure);
  anchor text := 'and not private.fs_physical_billet_lab_hold(v_company_id,foundry_batch_id,outsourced_batch_id)';
begin
  if (length(definition) - length(replace(definition, anchor, ''))) / length(anchor) <> 1 then
    raise exception 'Review the existing billet allocator';
  end if;
  execute replace(definition, anchor, anchor || '
        and (foundry_billets.source_type<>''in_house'' or foundry_billets.foundry_batch_id is null or exists(select 1 from public.foundry_batches b
          where b.id=foundry_billets.foundry_batch_id and b.company_id=v_company_id and b.status in (''ready'',''issued'')
            and private.fs_batch_chemistry_releasable(b.id,b.company_id)))');
end;
$allocator$;
