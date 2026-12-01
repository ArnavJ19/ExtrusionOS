begin;

create function public.fs_outward_gst_register(p_from date, p_to date, p_view text)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog as $$
declare
  actor record;
  records jsonb;
begin
  select * into actor from private.ap_ctx(array['owner','admin','accounts']);
  if p_from is null or p_to is null or p_to < p_from or (p_to - p_from) > 366
    or coalesce(p_view,'') not in ('documents','hsn') then raise exception 'AP: Choose a valid period of up to one year.'; end if;
  with invoices as materialized (
    select i.id,i.invoice_number,i.invoice_date,i.customer_snapshot,i.place_of_supply_state_code,
      i.subtotal,i.tax_total,i.grand_total,i.cgst_amount,i.sgst_amount,i.utgst_amount,i.igst_amount
    from public.invoices i where i.company_id = actor.company_id and i.invoice_date between p_from and p_to
      and i.deleted_at is null and i.issued_at is not null and i.status <> 'cancelled'
  ), credits as materialized (
    select c.credit_note_number,c.credit_date,c.subtotal,c.tax_total,c.grand_total,c.item_snapshot,
      i.customer_snapshot,i.place_of_supply_state_code,i.invoice_number
    from public.credit_notes c join public.invoices i on (i.company_id,i.id) = (c.company_id,c.invoice_id)
    where c.company_id = actor.company_id and c.credit_date between p_from and p_to and c.status = 'issued'
  ), documents as (
    select 'Invoice' document_type,i.invoice_number document_number,i.invoice_date document_date,null::text original_invoice,
      i.customer_snapshot ->> 'gst_number' customer_gstin,i.place_of_supply_state_code place_of_supply,
      i.subtotal taxable,i.cgst_amount cgst,i.sgst_amount sgst,i.utgst_amount utgst,i.igst_amount igst,i.tax_total tax,i.grand_total total
    from invoices i
    union all
    select 'Credit note',c.credit_note_number,c.credit_date,c.invoice_number,c.customer_snapshot ->> 'gst_number',c.place_of_supply_state_code,
      -c.subtotal,null,null,null,null,-c.tax_total,-c.grand_total from credits c
  ), detail as (
    select case when nullif(btrim(i.customer_snapshot ->> 'gst_number'),'') is null then 'B2C' else 'B2B' end supply,
      x.hsn_code,x.gst_percent tax_rate,case when x.line_kind in ('die_charge','freight_charge') or x.hsn_code like '99%' then 'OTH' else 'KGS' end unit,
      x.quantity,x.line_total taxable
    from invoices i join public.invoice_items x on (x.company_id,x.invoice_id) = (actor.company_id,i.id)
    union all
    select case when nullif(btrim(c.customer_snapshot ->> 'gst_number'),'') is null then 'B2C' else 'B2B' end,
      x.hsn_code,x.gst_percent,case when x.line_kind in ('die_charge','freight_charge') or x.hsn_code like '99%' then 'OTH' else 'KGS' end,
      -x.quantity,-x.line_total
    from credits c cross join lateral jsonb_to_recordset(c.item_snapshot) x(hsn_code text,gst_percent numeric,line_kind text,quantity numeric,line_total numeric)
  ), hsn as (
    select supply,coalesce(nullif(hsn_code,''),'REVIEW MISSING HSN') hsn,tax_rate,unit,sum(quantity) quantity,
      round(sum(taxable),2) taxable,round(sum(taxable * tax_rate / 100),2) tax
    from detail group by supply,hsn_code,tax_rate,unit
  )
  select coalesce(case p_view when 'documents' then (select jsonb_agg(to_jsonb(d) order by d.document_date,d.document_number) from documents d)
    else (select jsonb_agg(to_jsonb(h) order by h.supply,h.hsn,h.tax_rate,h.unit) from hsn h) end,'[]'::jsonb) into records;
  return records;
end;
$$;
revoke all on function public.fs_outward_gst_register(date,date,text) from public,anon;
grant execute on function public.fs_outward_gst_register(date,date,text) to authenticated;

commit;
