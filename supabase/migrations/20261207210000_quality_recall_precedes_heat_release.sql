-- One failed heat chemistry result opens two containment records: the heat recall NCR (20261126101000), which releases
-- held bundles one at a time after a passing reinspection, and the quality recall (20261202100200), which blocks every
-- movement of traced material until an approved passing heat retest closes it. Owner decision 2026-12-08: the quality
-- recall wins. Releasing a heat recall hold is now refused, with the reason, while a quality recall over that material
-- or its heat is open; rework and scrap stay available. The recall page reports the open quality recall so the release
-- form is not offered. Function bodies only; signatures and grants unchanged.
do $release$
declare definition text := pg_get_functiondef('public.heat_recall_disposition(uuid,uuid,text,jsonb)'::regprocedure);
  declare_anchor text := '  prior_context text := coalesce(current_setting(''extrusionos.stock_posting'', true), '''');';
  release_anchor text := '  elsif stock.id is not null and r.completed_at is not null and r.good_kg = 0 and current_kg = 0 then';
begin
  if strpos(definition, declare_anchor) = 0
    or (length(definition) - length(replace(definition, release_anchor, ''))) / length(release_anchor) <> 1 then
    raise exception 'Review the existing heat recall disposition command';
  end if;
  definition := replace(definition, declare_anchor, declare_anchor || '
  quality_hold text;');
  -- Checked last in the release branch, after rework reconciliation and the independent reinspection.
  execute replace(definition, release_anchor, '    quality_hold := coalesce(
      (select ''Material is on recall hold: '' || open_recall.reason from public.quality_recalls open_recall
        where (open_recall.company_id, open_recall.source_kind, open_recall.source_id) = (c, ''heat'', n.heat_id)
          and open_recall.closed_at is null
        order by open_recall.opened_at, open_recall.id limit 1),
      private.fs_quality_recall_hold(c,
        case when h.stock_id is not null then ''stock'' when h.finishing_job_id is not null then ''finishing'' else ''job'' end,
        coalesce(h.stock_id, h.finishing_job_id, h.production_job_id)));
    if quality_hold is not null then
      raise exception ''%. Close that quality recall first with an approved passing heat retest; until then held material can only be reworked or scrapped'',
        quality_hold using errcode = ''23514'';
    end if;
' || release_anchor);
end;
$release$;

do $view$
declare definition text := pg_get_functiondef('public.get_heat_recall(uuid,integer)'::regprocedure);
  anchor text := '    ''hold_count'', (select count(*)';
begin
  if (length(definition) - length(replace(definition, anchor, ''))) / length(anchor) <> 1 then
    raise exception 'Review the existing heat recall view';
  end if;
  execute replace(definition, anchor, '    ''quality_recall'', (select jsonb_build_object(''id'', q.id, ''reason'', q.reason, ''opened_at'', q.opened_at)
      from public.quality_recalls q where (q.company_id, q.source_kind, q.source_id) = (c, ''heat'', p_heat) and q.closed_at is null
      order by q.opened_at, q.id limit 1),
' || anchor);
end;
$view$;
