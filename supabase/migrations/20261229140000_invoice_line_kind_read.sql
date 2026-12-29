-- An invoice still said "Some invoice source records could not be loaded" instead of listing the packed bundles its lines
-- cover. 20261228131000 opened the two bundle columns, but the panel also filters by line_kind (goods, die charge or
-- freight charge), and a filter needs the read grant too. The row policy still limits invoice lines to owner, admin and
-- accounts. No rate, cost or margin is opened.
begin;
grant select (line_kind) on public.invoice_items to authenticated;
commit;
