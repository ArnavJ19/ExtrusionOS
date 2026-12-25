-- Dealer inventory system (14): the paper engine. A paper is a fixed copy of one record at one moment.
--   * trade_forms lists every form: where its content comes from, who may see it, whether a second person approves it and which event makes it.
--   * The database builds the content itself. A browser names the form and the record, never the content.
--   * Papers made by an event are made once. If making one fails, the sale or receipt still stands and the hourly check makes the paper later.
--   * A later change of an address, a price or a weight does not reach a paper already issued: it is revised or cancelled instead.
begin;
set local lock_timeout = '5s';

create table private.trade_forms (
  form text primary key, no integer not null unique, tag text not null check (tag ~ '^[A-Z]{2,4}$'), title text not null, area text not null, source text not null, types text[] not null default '{}', caps text[] not null, approval boolean not null default false, auto_on text, keep_cost boolean not null default false, definition jsonb
);
-- Requests that become a record only after approval: a cutting job, a credit limit, a purchase order change.
create table public.trade_form_settings (
  unit_id uuid not null, company_id uuid not null, form text not null check (form ~ '^[a-z0-9_]{3,50}$'), tag text check (tag ~ '^[A-Z0-9]{2,6}$'), approval boolean, automatic boolean, footer text check (length(footer) <= 1000), updated_by uuid not null, updated_at timestamptz not null default clock_timestamp(), primary key (unit_id, form), foreign key (company_id, unit_id) references public.trade_units(company_id, id)
);
create table public.trade_cash_counts (
  id uuid primary key default gen_random_uuid(), company_id uuid not null, unit_id uuid not null, site_id uuid not null, day date not null, denominations jsonb not null, total numeric(16,2) not null check (total >= 0), note text check (length(note) <= 300), counted_by uuid not null references public.app_users(id), counted_at timestamptz not null default clock_timestamp(), foreign key (company_id, unit_id) references public.trade_units(company_id, id), foreign key (company_id, site_id) references public.trade_sites(company_id, id)
);
alter table public.trade_form_settings enable row level security; revoke all on public.trade_form_settings from public, anon, authenticated, service_role; alter table public.trade_cash_counts enable row level security; revoke all on public.trade_cash_counts from public, anon, authenticated, service_role;
create trigger a_trade_immutable before update or delete on public.trade_cash_counts for each row execute function private.fs_guard_append_only();
create trigger zz_trade_history after insert or update or delete on public.trade_form_settings for each row execute function private.audit_row_change('trade');

insert into private.trade_forms(no, form, tag, title, area, source, types, caps, approval, auto_on, keep_cost) select split_part(x, '|', 1)::integer, split_part(x, '|', 2), split_part(x, '|', 3), split_part(x, '|', 4), split_part(x, '|', 5), split_part(x, '|', 6), case when split_part(x, '|', 7) = '' then '{}' else string_to_array(split_part(x, '|', 7), ',') end, string_to_array(split_part(x, '|', 8), ','), split_part(x, '|', 9) like '%a%', nullif(split_part(x, '|', 10), ''), split_part(x, '|', 9) like '%c%' from unnest(string_to_array($f$
177|customer_enquiry|CEF|Customer enquiry form|sales|doc|enquiry|quote||enquiry:received
178|quotation|QTF|Quotation|sales|doc|quotation|quote,finance_view||quotation:approved
179|proforma_invoice|PIF|Proforma invoice|sales|doc|proforma|quote,finance_view||proforma:approved
180|sales_order|SOF|Sales order|sales|doc|order|order,sell,finance_view||order:confirmed
181|tax_invoice|INF|GST tax invoice|sales|doc|invoice|sell,finance_view||invoice:posted
182|cash_memo|CMF|Retail cash memo|sales|doc|invoice|sell,finance_view||
183|delivery_challan|DCF|Delivery challan|sales|doc|challan|view||challan:dispatched
184|sales_return_note|SRF|Sales return note|sales|doc|customer_return|view||customer_return:inspected
185|credit_note|CNF|Credit note|sales|doc|credit_note|sell,finance_view||credit_note:posted
186|debit_note|DNF|Debit note to a supplier|sales|doc|supplier_return|procure,finance_view,cost|c|supplier_return:posted
187|order_cancellation|OCF|Order cancellation form|sales|doc|order|order,sell,finance_view||order:cancelled
188|discount_approval|DAF|Discount approval form|sales|approval|discount|price_approve,sell,finance_view||
189|special_price_approval|SPF|Special price approval form|sales|approval|price|price_approve,sell,finance_view||
190|order_confirmation|OAF|Customer order confirmation|sales|doc|order|order,sell,finance_view||
191|reservation_slip|RSF|Material reservation slip|sales|doc|order|view||
192|material_requirement|MRF|Customer material requirement sheet|sales|doc|enquiry,quotation,order|quote,order||
193|purchase_requisition|PRF|Purchase requisition|purchase|doc|requisition|procure,procure_approve,cost||requisition:approved
194|request_for_quotation|RFQ|Request for quotation|purchase|doc|requisition|procure,procure_approve||
195|quotation_comparison|QCS|Supplier quotation comparison sheet|purchase|doc|requisition|cost|c|
196|purchase_order|POF|Purchase order|purchase|doc|purchase_order|procure,procure_approve,cost||purchase_order:approved
197|purchase_order_amendment|POA|Purchase order amendment|purchase|request|purchase_order|procure,procure_approve|a|
198|goods_receipt_note|GRF|Goods receipt note|purchase|doc|receipt|view||receipt:posted
199|inward_verification|IVF|Material inward verification sheet|purchase|doc|receipt|view||
200|purchase_return_note|PTF|Purchase return note|purchase|doc|supplier_return|view||supplier_return:posted
201|material_rejection|MJF|Supplier material rejection note|purchase|doc|receipt,supplier_return|view||
202|invoice_verification|PIV|Purchase invoice verification sheet|purchase|entry|bill|finance_view,cost||
203|shortage_claim|SCF|Material shortage claim form|purchase|doc|dispute|view||
204|supplier_payment_request|SPR|Supplier payment request|purchase|supplier||finance,finance_view|a|
205|landed_cost_sheet|LCS|Landed cost calculation sheet|purchase|landed||cost|c|
206|inward_slip|MIS|Material inward slip|warehouse|doc|receipt|view||
207|outward_slip|MOS|Material outward slip|warehouse|doc|challan,issue,transfer,supplier_return|view||
208|stock_transfer_note|STF|Stock transfer note|warehouse|doc|transfer|view||transfer:in_transit
209|adjustment_voucher|SAV|Stock adjustment voucher|warehouse|doc|adjustment|view||adjustment:posted
210|counting_sheet|PCS|Physical stock counting sheet|warehouse|doc|count|count,count_approve||
211|reconciliation_sheet|SRS|Stock reconciliation sheet|warehouse|doc|count|count,count_approve,audit||count:posted
212|picking_slip|PKS|Material picking slip|warehouse|doc|order|view||
213|packing_slip|PSF|Material packing slip|warehouse|doc|challan,invoice|view||
214|bundle_label|BLB|Bundle identification label|warehouse|label|lot|labels||
215|piece_label|PLB|Individual piece QR label|warehouse|label|lot|labels||
216|rack_label|RLB|Rack identification label|warehouse|label|location|labels||
217|splitting_record|BSR|Bundle splitting record|warehouse|lot|split|view||
218|consolidation_record|BCR|Bundle consolidation record|warehouse|lot|merge|view||
219|damage_note|MDN|Material damage note|warehouse|move|damage|view||
220|scrap_generation|SGN|Scrap generation note|warehouse|move|scrap|view||
221|scrap_disposal|SDN|Scrap disposal note|warehouse|doc|issue|view||
222|cutting_request|CRF|Material cutting request|warehouse|request|lot|cut,order|a|
223|cutting_record|CTF|Material cutting record|warehouse|doc|cut|view||cut:posted
224|offcut_label|OLB|Offcut identification label|warehouse|label|lot|labels||
225|weight_sheet|WVS|Material weight verification sheet|warehouse|weight||view||
226|writeoff_approval|WAF|Stock write-off approval form|warehouse|doc|adjustment|adjust,adjust_approve||
227|reservation_release|RRN|Material reservation release note|warehouse|reservation||view||
228|sample_issue|SIN|Material sample issue note|warehouse|doc|issue|view||
229|opening_stock|OSD|Opening stock declaration sheet|warehouse|doc|receipt|receive,receipt_approve||
230|location_slip|LTS|Warehouse location transfer slip|warehouse|move|relocation|view||
231|payment_receipt|PRC|Payment receipt|finance|payment|receipt|payment,finance_view||payment:receipt
232|receipt_voucher|RVF|Receipt voucher|finance|payment|receipt|finance_view||
233|payment_voucher|PVF|Payment voucher|finance|entry|payment|finance_view||entry:payment
234|journal_voucher|JVF|Journal voucher|finance|voucher|journal,opening|finance_view||voucher:journal
235|contra_voucher|CVF|Contra voucher|finance|voucher|contra|finance_view||voucher:contra
236|petty_cash_voucher|PCF|Petty cash voucher|finance|voucher|petty_cash|close_day,finance_view||voucher:petty_cash
237|expense_reimbursement|ERF|Expense reimbursement form|finance|voucher|reimbursement,expense|finance_view||voucher:reimbursement
238|cash_closing_sheet|DCS|Daily cash closing sheet|finance|day||close_day,finance_view||day:closed
239|denomination_sheet|CDS|Cash denomination counting sheet|finance|cash||close_day,finance_view||
240|bank_deposit_slip|BDS|Bank deposit slip|finance|voucher|deposit|finance_view||voucher:deposit
241|customer_confirmation|CBC|Customer balance confirmation letter|finance|customer||finance_view||
242|supplier_confirmation|SBC|Supplier balance confirmation letter|finance|supplier||finance_view||
243|payment_reminder|CPR|Customer payment reminder statement|finance|customer||finance_view,payment||
244|customer_statement|CSA|Customer statement of account|finance|customer||finance_view,payment||
245|credit_approval|CLA|Credit limit approval form|finance|approval|credit|credit_approve,finance_view||
246|credit_revision|CLR|Credit limit revision form|finance|request|customer|finance,credit_approve|a|
247|bad_debt_writeoff|BDW|Bad debt write-off form|finance|voucher|write_off|finance_view||voucher:write_off
248|advance_acknowledgement|APA|Advance payment acknowledgement|finance|payment|receipt|payment,finance_view||
249|refund_voucher|CRV|Customer refund voucher|finance|payment|refund|finance_view||payment:refund
250|allocation_sheet|PAS|Payment allocation sheet|finance|customer||finance_view,payment||
251|cash_handover|CHS|Cash handover sheet|finance|voucher|handover|close_day,finance_view||voucher:handover
252|dispatch_order|DOF|Dispatch order|dispatch|doc|order,invoice|view||
253|loading_sheet|LSF|Loading sheet|dispatch|doc|challan,invoice,transfer|view||
254|packing_list|PLF|Packing list|dispatch|doc|challan,invoice|view||challan:dispatched
255|gate_pass|GPF|Gate pass|dispatch|doc|challan,transfer,issue,supplier_return|view||
256|loading_verification|VLV|Vehicle loading verification sheet|dispatch|doc|challan,transfer|view||
257|transporter_handover|THS|Transporter handover sheet|dispatch|doc|challan,transfer|view||
258|proof_of_delivery|POD|Proof of delivery|dispatch|doc|challan|view||challan:delivered
259|collection_acknowledgement|MCA|Customer material collection acknowledgement|dispatch|doc|challan,invoice|view||
260|eway_bill_record|EWB|E-way bill record|dispatch|doc|challan,transfer,receipt|view||
261|transport_damage_claim|TDC|Transport damage claim form|dispatch|complaint|damage|customer,return,finance_view||
262|delivery_discrepancy|DDF|Delivery discrepancy form|dispatch|complaint|quantity,weight,delivery,quality|customer,return,finance_view||
263|freight_voucher|FEV|Freight expense voucher|dispatch|voucher|freight|finance_view||voucher:freight
264|customer_registration|CMR|Customer master registration form|master|customer||customer,finance_view||
265|supplier_registration|SMR|Supplier master registration form|master|supplier||supplier,procure,finance_view||
266|section_master|SMS|Section master sheet|master|list||view||
267|category_master|PCM|Product category master|master|list||view||
268|length_master|SLM|Standard length master|master|list||view||
269|weight_master|SWM|Section weight master|master|list||view||
270|alloy_master|ATM|Alloy and temper master|master|list||view||
271|finish_master|FCM|Finish and colour master|master|list||view||
272|retail_price_list|RPL|Retail price list|master|list||price,sell||
273|wholesale_price_list|WPL|Wholesale price list|master|list||price,sell||
274|customer_price_list|CPL|Customer-specific price list|master|list||price,sell||
275|supplier_price_list|SPL|Supplier price list|master|list||cost|c|
276|warehouse_master|WHM|Warehouse master|master|list||view||
277|rack_master|RBM|Rack and bin location master|master|list||view||
278|hsn_master|HGM|HSN and GST master|master|list||view||
279|employee_master|EMF|Employee master|master|list||audit||
280|transporter_master|TMF|Transporter master|master|list||view||
281|unit_master|UCM|Unit of measurement conversion master|master|units||view||
282|stock_level_master|SLV|Minimum and maximum stock level master|master|list||view||
283|product_catalogue|PCT|Product catalogue|master|list||view||
284|drawing_register|SDR|Section technical drawing register|master|list||view||
285|gst_certificate|GRC|GST registration certificate|statutory|record|gst_registration|finance_view,audit||
286|pan_documents|PBR|PAN and business registration documents|statutory|record|pan_registration|finance_view,audit||
287|udyam_certificate|URC|Udyam registration certificate|statutory|record|udyam|finance_view,audit||
288|gst_returns|GRR|GST return records|statutory|record|gst_return|finance_view,audit||
289|income_tax_returns|ITR|Income tax return records|statutory|record|income_tax_return|finance_view,audit||
290|annual_accounts|AFS|Annual financial statements|statutory|record|annual_accounts|finance_view,audit||
291|tax_audit|TAR|Tax audit records|statutory|record|tax_audit|finance_view,audit||
292|e_invoice_records|EIR|E-invoice records|statutory|record|e_invoice|finance_view,audit||
293|eway_bill_records|EWR|E-way bill records|statutory|record|eway_bill|finance_view,audit||
294|shop_registration|SER|Shop and establishment registration|statutory|record|shop_establishment|finance_view,audit||
295|trade_licence|TLR|Trade licence|statutory|record|trade_licence|finance_view,audit||
296|premises_documents|WLO|Warehouse lease or ownership documents|statutory|record|premises|finance_view,audit||
297|stock_insurance|IID|Inventory insurance documents|statutory|record|stock_insurance|finance_view,audit||
298|property_insurance|FPI|Fire and property insurance documents|statutory|record|property_insurance|finance_view,audit||
299|scale_certificates|WSV|Weighing scale verification certificates|statutory|record|scale_verification|finance_view,audit||
300|party_gst_records|PGR|Supplier and customer GST registration records|statutory|record|party_gst|finance_view,audit||$f$, E'\n')) x where btrim(x) <> '';
update private.trade_forms f set definition = v.d::jsonb from (values
  ('section_master', '{"dataset":"products","dims":["section","sku","description","category","alloy","temper","finish","kg_per_m","lengths","hsn_code","drawing_revision"],"filters":[{"f":"kind","v":"profile"}]}'), ('category_master', '{"dataset":"products","dims":["category"],"metrics":["products","on_hand"]}'), ('length_master', '{"dataset":"products","dims":["section","sku","lengths","pieces_per_bundle"],"filters":[{"f":"kind","v":"profile"}]}'),
  ('weight_master', '{"dataset":"products","dims":["section","sku","description","kg_per_m","weight_tolerance_pct"],"filters":[{"f":"kind","v":"profile"}]}'), ('alloy_master', '{"dataset":"products","dims":["alloy","temper"],"metrics":["products","on_hand"]}'), ('finish_master', '{"dataset":"products","dims":["finish","colour"],"metrics":["products","on_hand"]}'),
  ('retail_price_list', '{"dataset":"prices","dims":["section","sku","product","category","finish","basis","rate","includes_gst","min_kg","valid_from","valid_to"],"filters":[{"f":"state","v":"current"},{"f":"price_class","op":"in","v":["all","retail"]},{"f":"customer_id","op":"empty"}]}'), ('wholesale_price_list', '{"dataset":"prices","dims":["section","sku","product","category","finish","basis","rate","includes_gst","price_class","min_kg","valid_from","valid_to"],"filters":[{"f":"state","v":"current"},{"f":"price_class","op":"in","v":["wholesale","dealer","project"]},{"f":"customer_id","op":"empty"}]}'), ('customer_price_list', '{"dataset":"prices","dims":["customer","section","sku","product","category","basis","rate","includes_gst","valid_from","valid_to"],"filters":[{"f":"state","v":"current"},{"f":"customer_id","op":"filled"}]}'),
  ('supplier_price_list', '{"dataset":"purchases","dims":["supplier","section","sku"],"metrics":["lowest_rate","highest_rate","rate_per_kg","last_day"]}'), ('warehouse_master', '{"dataset":"locations","dims":["site"],"metrics":["places","bundles","kg","capacity_bundles","capacity_kg"]}'), ('rack_master', '{"dataset":"locations","dims":["site","rack","location","kind","purpose","status"],"metrics":["capacity_bundles","capacity_kg"]}'), ('hsn_master', '{"dataset":"products","dims":["hsn_code","gst_percent"],"metrics":["products"]}'),
  ('employee_master', '{"dataset":"staff","dims":["person","role","site","email","is_active","assigned_at"]}'), ('transporter_master', '{"dataset":"transporters","dims":["name","phone","gstin","vehicles","is_active"]}'), ('stock_level_master', '{"dataset":"products","dims":["section","sku","product","uom","min_stock","safety_stock","reorder_level","max_stock","lead_time_days"]}'), ('product_catalogue', '{"dataset":"products","dims":["category","section","sku","description","finish","colour","alloy","temper","kg_per_m","lengths"],"filters":[{"f":"is_active","v":"true"}]}'), ('drawing_register', '{"dataset":"products","dims":["section","sku","description","drawing_revision","drawing_status","has_drawing"],"filters":[{"f":"kind","v":"profile"}]}')) v(k, d) where f.form = v.k;

-- ------------------------------------------------------------------ the content of a paper
create function private.trade_system_ctx(p_unit uuid, p_actor uuid default null) returns private.trade_ctx language plpgsql stable security definer set search_path = public, private as $$
declare c private.trade_ctx; u public.trade_units;
begin
  select * into u from public.trade_units where id = p_unit; c.company_id := u.company_id; c.actor_id := coalesce(p_actor, u.created_by); c.actor_name := coalesce((select full_name from public.app_users where id = c.actor_id), 'System'); c.app_role := 'system'; c.super := true; c.hq := true; c.unit_id := u.id; c.factory := false; return c;
end $$;
create function private.trade_paper_content(c private.trade_ctx, p_form private.trade_forms, p_id uuid, p jsonb) returns jsonb language plpgsql security definer set search_path = public, private as $$
declare z private.trade_ctx := private.trade_system_ctx(c.unit_id, c.actor_id); d public.trade_docs; r jsonb; v_sites uuid[] := private.trade_sites_visible(c); v_type text; v_site uuid; v_party text; v_ref text; v_status text; v_cost text[] := array['cost_total', 'cost_complete', 'cost_amount']; l public.trade_lots; m public.trade_movements;
begin
  if p_form.source = 'doc' then
    select * into d from public.trade_docs where unit_id = c.unit_id and id = p_id; if not found or not (d.site_id = any(v_sites) or d.to_site_id = any(v_sites)) then raise exception 'This document is not available to you' using errcode = '42501'; end if; v_type := d.doc_type; v_site := d.site_id; v_party := d.party_name; v_ref := d.doc_no; v_status := d.status;
    r := private.trade_doc_json(z, d) || jsonb_build_object('unit', (select jsonb_build_object('id', id, 'name', name, 'code', code) from public.trade_units where id = c.unit_id));
    if not p_form.keep_cost then r := (r - v_cost) #- '{data,quotes}' #- '{data,loss_value}'; r := jsonb_set(r, '{lines}', (select coalesce(jsonb_agg(x - v_cost), '[]'::jsonb) from jsonb_array_elements(r -> 'lines') x)); if d.doc_type in ('receipt', 'supplier_return') then r := r - 'grand_total'; r := jsonb_set(r, '{lines}', (select coalesce(jsonb_agg(x - array['rate', 'taxable', 'line_total', 'gross_amount', 'tax']), '[]'::jsonb) from jsonb_array_elements(r -> 'lines') x)); end if; end if;
    -- An enquiry is printed with the customer's own words. A bill or a challan names the bundles that its pieces came from.
    r := r - array['sop_checks', 'evidence'] - case when d.doc_type = 'enquiry' then '{}'::text[] else array['messages'] end;
    if d.doc_type in ('invoice', 'challan') then r := jsonb_set(r, '{lines}', (select coalesce(jsonb_agg(x || case when x ->> 'lot_code' is null then jsonb_build_object('lot_code', (select string_agg(b.lot_code || case when g.lots > 1 then ' (' || trim_scale(g.q) || ')' else '' end, ', ' order by b.lot_code) from (select y.lot_id, -sum(y.qty_delta) q, count(*) over () lots from public.trade_movements y where y.unit_id = c.unit_id and y.line_id::text in (x ->> 'id', x ->> 'parent_line_id') group by y.lot_id having sum(y.qty_delta) < 0) g join public.trade_lots b on b.id = g.lot_id)) else '{}'::jsonb end order by n), '[]'::jsonb) from jsonb_array_elements(r -> 'lines') with ordinality z(x, n))); end if;
    if p_form.form = 'debit_note' then
      if d.status <> 'posted' then raise exception 'A debit note is made when the material has left' using errcode = '23514'; end if;
      r := jsonb_set(r, '{lines}', (select coalesce(jsonb_agg(x || jsonb_build_object('gst_percent', q.gst_percent, 'gst', round((x ->> 'cost_amount')::numeric * q.gst_percent / 100, 2)) order by (x ->> 'line_no')::integer), '[]'::jsonb) from jsonb_array_elements(r -> 'lines') x left join public.trade_products q on q.id = (x ->> 'product_id')::uuid));
    elsif p_form.form = 'material_rejection' and d.doc_type = 'receipt' and not exists (select 1 from public.trade_doc_lines y where y.doc_id = d.id and (y.disposition in ('reject', 'supplier_return', 'damaged', 'quarantine') or jsonb_array_length(coalesce(nullif(y.data -> 'discrepancies', 'null'::jsonb), '[]'::jsonb)) > 0)) then raise exception 'Nothing was rejected on this receipt' using errcode = '23514'; end if;
  elsif p_form.source = 'payment' then select kind, site_id into v_type, v_site from public.trade_payments where unit_id = c.unit_id and id = p_id; r := private.trade_read_money(z, v_sites, 'payment.paper', jsonb_build_object('id', p_id)); v_party := r #>> '{party,name}'; v_ref := r ->> 'number'; if p_form.form = 'advance_acknowledgement' and r -> 'invoice' <> 'null'::jsonb then raise exception 'This payment belongs to a bill; it is not an advance' using errcode = '23514'; end if;
  elsif p_form.source = 'voucher' then select to_jsonb(f) || jsonb_build_object('legs', v.legs, 'data', v.data), v.kind, v.site_id, v.party, v.voucher_no, v.status into r, v_type, v_site, v_party, v_ref, v_status from public.trade_vouchers v join private.trade_f_vouchers f on f.voucher_id = v.id where v.unit_id = c.unit_id and v.id = p_id;
  elsif p_form.source = 'entry' then select to_jsonb(f) || jsonb_build_object('amount', e.amount, 'legs', e.legs, 'receipt_value', (select cost_total from public.trade_docs where id = e.receipt_id), 'supplier_address', (select concat_ws(', ', address, city) from public.trade_vendors where id = e.vendor_id)), e.kind, e.site_id, f.supplier, e.entry_no into r, v_type, v_site, v_party, v_ref from public.trade_supplier_entries e join private.trade_f_payables f on f.entry_id = e.id where e.unit_id = c.unit_id and e.id = p_id;
  elsif p_form.source = 'approval' then select to_jsonb(f) || jsonb_build_object('detail', a.detail - array['cost', 'cost_rate', 'min_rate'], 'decision', a.decision), a.kind, a.site_id, f.party, f.document, a.status into r, v_type, v_site, v_party, v_ref, v_status from public.trade_approvals a join private.trade_f_approvals f on f.approval_id = a.id where a.unit_id = c.unit_id and a.id = p_id;
  elsif p_form.source = 'customer' then r := private.trade_read_money(z, v_sites, 'customer.statement', jsonb_strip_nulls(jsonb_build_object('id', p_id, 'from', p ->> 'from', 'to', p ->> 'to'))) || jsonb_build_object('customer', (select to_jsonb(k) - array['company_id', 'unit_id', 'created_by'] from public.trade_customers k where k.id = p_id), 'terms', (select to_jsonb(t) - array['company_id', 'unit_id', 'id'] from public.trade_customer_terms t where t.unit_id = c.unit_id and t.customer_id = p_id), 'allocations', (select coalesce(jsonb_agg(to_jsonb(f) order by f.day, f.recorded_at), '[]'::jsonb) from private.trade_f_payments f where f.unit_id = c.unit_id and f.customer_id = p_id)); v_party := r #>> '{party,name}';
  elsif p_form.source = 'supplier' then r := private.trade_read_money(z, v_sites, 'supplier.ledger', jsonb_strip_nulls(jsonb_build_object('id', p_id, 'from', p ->> 'from', 'to', p ->> 'to'))) || jsonb_build_object('supplier', (select to_jsonb(k) - array['company_id', 'unit_id', 'created_by'] from public.trade_vendors k where k.id = p_id), 'open_bills', (select coalesce(jsonb_agg(to_jsonb(f) order by f.day), '[]'::jsonb) from private.trade_f_payables f where f.unit_id = c.unit_id and f.vendor_id = p_id and f.due > 0)); v_party := r #>> '{party,name}';
    if p_form.form = 'supplier_payment_request' then r := r || jsonb_build_object('requested_amount', private.trade_num(p, 'amount', 'Amount', 0.01, 1000000000), 'reason', private.trade_txt(p, 'reason', 'Reason', 3, 300)); if (r ->> 'requested_amount')::numeric > (r ->> 'closing')::numeric then raise exception 'Only % is owed to this supplier', r ->> 'closing' using errcode = '23514'; end if; end if;
  elsif p_form.source = 'day' then select to_jsonb(f) || jsonb_build_object('snapshot', x.snapshot, 'count', (select jsonb_build_object('denominations', y.denominations, 'total', y.total) from public.trade_cash_counts y where y.site_id = x.site_id and y.day = x.business_date order by y.counted_at desc limit 1)), x.site_id, f.site, x.status into r, v_site, v_ref, v_status from public.trade_day_closes x join private.trade_f_days f on f.close_id = x.id where x.unit_id = c.unit_id and x.id = p_id;
  elsif p_form.source = 'cash' then select to_jsonb(y) - array['company_id', 'unit_id'] || jsonb_build_object('site', s.name, 'counted_by_name', u.full_name), y.site_id, s.name into r, v_site, v_ref from public.trade_cash_counts y join public.trade_sites s on s.id = y.site_id join public.app_users u on u.id = y.counted_by where y.unit_id = c.unit_id and y.id = p_id;
  elsif p_form.source = 'weight' then select to_jsonb(f), f.site_id, f.number into r, v_site, v_ref from private.trade_f_weights f where f.unit_id = c.unit_id and f.check_id = p_id;
  elsif p_form.source = 'complaint' then select to_jsonb(f), f.category, f.site_id, f.customer, f.number, f.status into r, v_type, v_site, v_party, v_ref, v_status from private.trade_f_complaints f where f.unit_id = c.unit_id and f.complaint_id = p_id;
  elsif p_form.source = 'reservation' then select to_jsonb(f), f.site_id, f.customer, f.document, f.status into r, v_site, v_party, v_ref, v_status from private.trade_f_reserved f where f.unit_id = c.unit_id and f.reservation_id = p_id; if v_status <> 'released' then raise exception 'This reservation is still held' using errcode = '23514'; end if;
  elsif p_form.source = 'move' then select * into m from public.trade_movements where unit_id = c.unit_id and id = p_id; v_type := case when m.to_status = 'scrap' then 'scrap' when m.movement_type = 'damage' and m.to_status <> 'damaged' then 'split' else m.movement_type end; select to_jsonb(f), f.site_id, f.bundle into r, v_site, v_ref from private.trade_f_moves f where f.unit_id = c.unit_id and f.move_id = p_id;
  elsif p_form.source = 'lot' then select * into l from public.trade_lots where unit_id = c.unit_id and id = p_id; v_site := l.site_id; v_ref := l.lot_code; v_type := p_form.types[1];
    select jsonb_build_object('bundle', l.lot_code, 'qty', l.qty, 'kg', l.kg, 'length_mm', l.length_mm, 'product', (select to_jsonb(f) - array['company_id', 'unit_id'] from private.trade_f_product f where f.product_id = l.product_id), 'links', jsonb_agg(jsonb_build_object('from', a.lot_code, 'to', b.lot_code, 'qty', k.qty, 'kg', k.kg, 'at', k.created_at) order by k.created_at)) into r from public.trade_lot_links k join public.trade_lots a on a.id = k.from_lot_id join public.trade_lots b on b.id = k.to_lot_id where k.relation = v_type and (k.from_lot_id = l.id or k.to_lot_id = l.id); if r -> 'links' = 'null'::jsonb then raise exception 'This bundle has no such record' using errcode = '23514'; end if;
  elsif p_form.source = 'landed' then select * into d from public.trade_docs where unit_id = c.unit_id and id = p_id and doc_type = 'receipt'; v_site := d.site_id; v_ref := d.doc_no; v_party := d.party_name; select jsonb_build_object('receipt', d.doc_no, 'day', d.doc_date, 'supplier', f.supplier, 'lines', jsonb_agg(jsonb_build_object('sku', f.sku, 'length_mm', f.length_mm, 'qty', f.qty, 'kg', f.kg, 'rate', f.rate, 'amount', f.amount, 'landed', f.landed, 'landed_amount', f.landed_amount, 'basis_qty', f.basis_qty) order by f.sku), 'costs', (select coalesce(jsonb_agg(distinct jsonb_build_object('voucher', w.voucher_no, 'kind', q.cost_kind, 'party', w.party, 'amount', w.amount - w.gst)), '[]'::jsonb) from public.trade_landed_costs q join public.trade_vouchers w on w.id = q.voucher_id where q.receipt_id = d.id and not q.reversed)) into r from private.trade_f_purchases f where f.doc_id = d.id group by f.supplier;
  elsif p_form.source = 'record' then select to_jsonb(f), f.kind, f.title, f.number into r, v_type, v_party, v_ref from private.trade_f_records f where f.unit_id = c.unit_id and f.record_id = p_id;
  elsif p_form.source = 'list' then r := private.trade_query(c, p_form.definition || '{"limit": 5000}'::jsonb || case when p_form.definition ->> 'dataset' in ('purchases') then '{}'::jsonb else '{}'::jsonb end); v_party := null;
  elsif p_form.source = 'units' then r := jsonb_build_object('rows', jsonb_build_array(jsonb_build_object('from', '1 m', 'to', '3.28084 ft'), jsonb_build_object('from', '1 ft', 'to', '304.8 mm'), jsonb_build_object('from', '1 in', 'to', '25.4 mm'), jsonb_build_object('from', '1 tonne', 'to', '1000 kg'), jsonb_build_object('from', 'Weight of a piece', 'to', 'kg per metre x length in metres')));
  elsif p_form.source = 'request' then
    if p_form.form = 'cutting_request' then select * into l from public.trade_lots where unit_id = c.unit_id and id = p_id and qty > 0 and status = 'available'; if not found or not l.site_id = any(v_sites) then raise exception 'That bundle is not available to you' using errcode = '42501'; end if; v_site := l.site_id; v_ref := l.lot_code; v_type := 'lot';
      if jsonb_typeof(p -> 'cuts') is distinct from 'array' or jsonb_array_length(p -> 'cuts') not between 1 and 30 then raise exception 'Enter the lengths to cut' using errcode = '22023'; end if; if (select sum(private.trade_num(x, 'length_mm', 'Cut length', 10, 20000) * private.trade_num(x, 'qty', 'Pieces per stock length', 1, 500)) from jsonb_array_elements(p -> 'cuts') x) > l.length_mm then raise exception 'These cuts are longer than the piece of % mm', trim_scale(l.length_mm) using errcode = '23514'; end if;
      r := jsonb_build_object('bundle', l.lot_code, 'sku', (select sku from public.trade_products where id = l.product_id), 'length_mm', l.length_mm, 'available', l.qty - private.trade_open_reserved(l.id), 'stock_pieces', private.trade_num(p, 'stock_pieces', 'Number of stock pieces', 1, 10000), 'cuts', p -> 'cuts', 'reason', private.trade_txt(p, 'reason', 'Reason', 3, 300), 'location', (select code from public.trade_locations where id = l.location_id)); if (r ->> 'stock_pieces')::numeric > (r ->> 'available')::numeric then raise exception 'Bundle % has only % free', l.lot_code, trim_scale((r ->> 'available')::numeric) using errcode = '23514'; end if;
    elsif p_form.form = 'credit_revision' then v_party := (select coalesce(nullif(company_name, ''), customer_name) from public.trade_customers where unit_id = c.unit_id and id = p_id and deleted_at is null); if v_party is null then raise exception 'Choose an active customer' using errcode = '42501'; end if; v_type := 'customer';
      r := jsonb_build_object('customer', v_party, 'old_limit', (select credit_limit from public.trade_customer_terms where unit_id = c.unit_id and customer_id = p_id), 'old_days', (select credit_days from public.trade_customer_terms where unit_id = c.unit_id and customer_id = p_id), 'new_limit', private.trade_num(p, 'credit_limit', 'Credit limit', 0, 1000000000), 'new_days', private.trade_num(p, 'credit_days', 'Credit days', 0, 365), 'outstanding', private.trade_outstanding(c.unit_id, p_id), 'reason', private.trade_txt(p, 'reason', 'Reason', 5, 300), 'history', (select jsonb_build_object('sales_year', f.sales_year, 'days_delayed', f.days_delayed, 'overdue', f.overdue, 'bills', f.bills) from private.trade_f_customers f where f.customer_id = p_id));
    else select * into d from public.trade_docs where unit_id = c.unit_id and id = p_id and doc_type = 'purchase_order' and site_id = any(v_sites); if not found then raise exception 'This document is not available to you' using errcode = '42501'; end if; if d.status not in ('approved', 'sent', 'partly_received') then raise exception '% can no longer be changed', d.doc_no using errcode = '23514'; end if; v_site := d.site_id; v_ref := d.doc_no; v_party := d.party_name; v_type := 'purchase_order';
      r := jsonb_build_object('order', d.doc_no, 'supplier', d.party_name, 'old_due', d.due_at::date, 'new_due', private.trade_date(p, 'due_on', 'New date', false), 'reason', private.trade_txt(p, 'reason', 'Reason', 5, 300), 'lines', (select coalesce(jsonb_agg(jsonb_build_object('line_id', y.id, 'line_no', y.line_no, 'sku', (select sku from public.trade_products where id = y.product_id), 'length_mm', y.length_mm, 'received', y.qty_received, 'old_qty', y.qty, 'new_qty', private.trade_num(x, 'qty', 'Quantity', 0.001, 1000000)) order by y.line_no), '[]'::jsonb) from jsonb_array_elements(coalesce(p -> 'lines', '[]'::jsonb)) x join public.trade_doc_lines y on y.doc_id = d.id and y.id::text = x ->> 'line_id'));
      if r ->> 'new_due' is null and r -> 'lines' = '[]'::jsonb then raise exception 'Enter what changes' using errcode = '22023'; end if; if exists (select 1 from jsonb_array_elements(r -> 'lines') x where (x ->> 'new_qty')::numeric < (x ->> 'received')::numeric) then raise exception 'More than that has already been received' using errcode = '23514'; end if; end if;
  else raise exception 'Labels are printed from the bundle or the rack' using errcode = '23514'; end if;
  if r is null then raise exception 'That record is not available to you' using errcode = '42501'; end if;
  if v_site is not null and not v_site = any(v_sites) then raise exception 'That record is not available to you' using errcode = '42501'; end if;
  if cardinality(p_form.types) > 0 and v_type is not null and not v_type = any(p_form.types) then raise exception '% cannot be made from this record', p_form.title using errcode = '23514'; end if;
  if (p_form.form = 'sample_issue' and d.source_kind is distinct from 'sample') or (p_form.form = 'scrap_disposal' and d.source_kind not like 'scrap%') or (p_form.form = 'opening_stock' and d.source_kind is distinct from 'opening') or (p_form.form = 'order_cancellation' and d.status <> 'cancelled') or (p_form.form = 'eway_bill_record' and nullif(d.data ->> 'eway_bill', '') is null) then raise exception '% cannot be made from this record', p_form.title using errcode = '23514'; end if;
  return jsonb_build_object('record', r, 'entity', private.trade_entity_json(c.unit_id), 'unit_name', (select name from public.trade_units where id = c.unit_id), 'type', v_type, 'site_id', v_site, 'site', (select name from public.trade_sites where id = v_site), 'party', v_party, 'reference', v_ref, 'record_status', v_status, 'footer', (select footer from public.trade_form_settings where unit_id = c.unit_id and form = p_form.form));
end $$;

create function private.trade_paper_make(c private.trade_ctx, p_form text, p_id uuid, p jsonb, p_auto boolean, p_previous uuid default null) returns public.trade_papers language plpgsql security definer set search_path = public, private as $$
declare f private.trade_forms; s public.trade_form_settings; o public.trade_papers; w public.trade_papers; v jsonb; v_ask boolean;
begin
  select * into f from private.trade_forms where form = p_form; if not found then raise exception 'Choose a form from the list' using errcode = '22023'; end if; select * into s from public.trade_form_settings where unit_id = c.unit_id and form = p_form;
  v := private.trade_paper_content(c, f, p_id, p); v_ask := f.approval or coalesce(s.approval, false); if p_previous is not null then select * into o from public.trade_papers where id = p_previous; end if;
  insert into public.trade_papers(company_id, unit_id, site_id, form, paper_no, revision, status, source, source_id, party, subject, snapshot, sha256, automatic, previous_id, reason, created_by)
  values (c.company_id, c.unit_id, (v ->> 'site_id')::uuid, f.form, coalesce(o.paper_no, private.trade_next_no(c.unit_id, lower(coalesce(s.tag, f.tag)), private.business_today())), coalesce(o.revision, 0) + 1, case when v_ask and not p_auto then 'approval' else 'issued' end, f.source, p_id, left(v ->> 'party', 200), left(concat_ws(' · ', v ->> 'reference', p ->> 'subject'), 200), v, encode(sha256(convert_to(v::text, 'UTF8')), 'hex'), p_auto, o.id, private.trade_txt(p, 'revision_reason', 'Reason for the revision', 5, 300, o.id is not null), c.actor_id)
  on conflict do nothing returning * into w;
  return w;
end $$;

create function private.trade_cmd_paper(c private.trade_ctx, p_command text, p jsonb) returns jsonb language plpgsql security definer set search_path = public, private as $$
declare f private.trade_forms; w public.trade_papers; o public.trade_papers; s public.trade_sites; v_id uuid; v_yes boolean; x jsonb; v_sum numeric;
begin
  if p_command = 'paper.issue' then
    select * into f from private.trade_forms where form = private.trade_txt(p, 'form', 'Form', 3, 50); if not found then raise exception 'Choose a form from the list' using errcode = '22023'; end if; if not exists (select 1 from unnest(f.caps) y where private.trade_can(c, y)) then raise exception 'Your role at this dealer does not allow this form' using errcode = '42501'; end if;
    w := private.trade_paper_make(c, f.form, private.trade_uid(p, 'source_id', 'the record', f.source not in ('list', 'units')), p, false); if w.id is null then raise exception 'The paper could not be numbered. Try again.' using errcode = '40001'; end if;
    if w.status = 'approval' then perform private.trade_alert(c, 'paper_approval', w.site_id, null, w.paper_no || ' needs approval: ' || f.title, w.subject, 'paper:' || w.id); end if; return jsonb_build_object('id', w.id, 'paper_no', w.paper_no, 'status', w.status, 'message', w.paper_no || case when w.status = 'approval' then ' is waiting for another person''s approval' else ' issued' end);
  elsif p_command = 'paper.settings' then
    perform private.trade_need(c, '*'); select * into f from private.trade_forms where form = private.trade_txt(p, 'form', 'Form', 3, 50); if not found then raise exception 'Choose a form from the list' using errcode = '22023'; end if; if (p ->> 'approval')::boolean = false and f.approval then raise exception '% always needs a second person', f.title using errcode = '23514'; end if;
    insert into public.trade_form_settings(unit_id, company_id, form, tag, approval, automatic, footer, updated_by) values (c.unit_id, c.company_id, f.form, upper(private.trade_txt(p, 'tag', 'Letters in the number', 2, 6, false)), (p ->> 'approval')::boolean, (p ->> 'automatic')::boolean, private.trade_txt(p, 'footer', 'Text at the end', 2, 1000, false), c.actor_id) on conflict (unit_id, form) do update set tag = excluded.tag, approval = excluded.approval, automatic = excluded.automatic, footer = excluded.footer, updated_by = excluded.updated_by, updated_at = clock_timestamp(); return jsonb_build_object('id', c.unit_id, 'message', f.title || ': settings saved');
  elsif p_command = 'cash.count' then
    s := private.trade_site_row(c, private.trade_uid(p, 'site_id', 'a site')); perform private.trade_need(c, 'close_day', s.id); x := p -> 'denominations'; if jsonb_typeof(x) is distinct from 'object' or exists (select 1 from jsonb_each_text(x) y where y.key !~ '^(2000|500|200|100|50|20|10|5|2|1)$' or y.value !~ '^[0-9]{1,6}$') then raise exception 'Enter the number of notes and coins' using errcode = '22023'; end if; select coalesce(sum(y.key::integer * y.value::integer), 0) into v_sum from jsonb_each_text(x) y;
    insert into public.trade_cash_counts(company_id, unit_id, site_id, day, denominations, total, note, counted_by) values (c.company_id, c.unit_id, s.id, private.business_today(), x, v_sum, private.trade_txt(p, 'note', 'Note', 2, 300, false), c.actor_id) returning id into v_id; return jsonb_build_object('id', v_id, 'total', v_sum, 'message', 'Cash counted: ' || v_sum);
  end if;
  select * into w from public.trade_papers where unit_id = c.unit_id and id = private.trade_uid(p, 'id', 'a paper') for update; if not found or not (w.site_id is null or w.site_id = any(private.trade_sites_visible(c))) then raise exception 'That paper is not available to you' using errcode = '42501'; end if; select * into f from private.trade_forms where form = w.form;
  if p_command = 'paper.decide' then
    perform private.trade_need(c, case w.form when 'purchase_order_amendment' then 'procure_approve' when 'cutting_request' then 'adjust_approve' else 'credit_approve' end, w.site_id); if w.status <> 'approval' then raise exception '% does not wait for a decision', w.paper_no using errcode = '23514'; end if; if w.created_by = c.actor_id then raise exception 'You asked for this approval; another person must decide it' using errcode = '42501'; end if; v_yes := (p ->> 'approve')::boolean; if v_yes is null then raise exception 'Approve or reject' using errcode = '22023'; end if;
    if v_yes then
      -- What was approved is the fixed copy. If the record moved on since, the approval no longer fits it.
      if w.form = 'credit_revision' then if (select credit_limit from public.trade_customer_terms where unit_id = c.unit_id and customer_id = w.source_id) is distinct from (w.snapshot #>> '{record,old_limit}')::numeric then raise exception 'The limit was changed in the meantime. Ask for a new revision.' using errcode = '23514'; end if; perform private.trade_cmd_party(c, 'customer.terms', jsonb_build_object('customer_id', w.source_id, 'credit_limit', w.snapshot #> '{record,new_limit}', 'credit_days', w.snapshot #> '{record,new_days}'));
      elsif w.form = 'purchase_order_amendment' then if (select status from public.trade_docs where id = w.source_id for update) not in ('approved', 'sent', 'partly_received') then raise exception 'The order can no longer be changed' using errcode = '23514'; end if;
        for x in select value from jsonb_array_elements(w.snapshot #> '{record,lines}') loop update public.trade_doc_lines set qty = (x ->> 'new_qty')::numeric, kg = case when kg is not null and qty > 0 then round(kg * (x ->> 'new_qty')::numeric / qty, 3) end, billed_kg = case when billed_kg is not null and qty > 0 then round(billed_kg * (x ->> 'new_qty')::numeric / qty, 3) end, gross_amount = case when qty > 0 then round(gross_amount * (x ->> 'new_qty')::numeric / qty, 2) else 0 end, taxable = case when qty > 0 then round(taxable * (x ->> 'new_qty')::numeric / qty, 2) else 0 end, tax = case when qty > 0 then round(tax * (x ->> 'new_qty')::numeric / qty, 2) else 0 end, line_total = case when qty > 0 then round(line_total * (x ->> 'new_qty')::numeric / qty, 2) else 0 end where id = (x ->> 'line_id')::uuid and qty = (x ->> 'old_qty')::numeric and qty_received <= (x ->> 'new_qty')::numeric; if not found then raise exception 'The order changed in the meantime. Ask for a new amendment.' using errcode = '23514'; end if; end loop;
        update public.trade_docs d set due_at = coalesce((w.snapshot #>> '{record,new_due}')::timestamptz, d.due_at), subtotal = y.g, taxable = y.t, igst = case when d.igst > 0 or d.cgst = 0 then y.x else 0 end, cgst = case when d.cgst > 0 then round(y.x / 2, 2) else 0 end, sgst = case when d.cgst > 0 then y.x - round(y.x / 2, 2) else 0 end, grand_total = y.t + y.x, data = d.data || jsonb_build_object('amended_by', w.paper_no) from (select coalesce(sum(gross_amount), 0) g, coalesce(sum(taxable), 0) t, coalesce(sum(tax), 0) x from public.trade_doc_lines where doc_id = w.source_id) y where d.id = w.source_id; end if;
      update public.trade_papers set status = 'approved', decided_by = c.actor_id, decided_at = clock_timestamp() where id = w.id; update public.trade_papers set status = 'issued' where id = w.id;
    else update public.trade_papers set status = 'cancelled', decided_by = c.actor_id, decided_at = clock_timestamp(), cancelled_at = clock_timestamp(), reason = private.trade_txt(p, 'note', 'Reason', 3, 300) where id = w.id; end if; perform private.trade_alert_clear(c.unit_id, 'paper:' || w.id); return jsonb_build_object('id', w.id, 'message', w.paper_no || case when v_yes then ' approved' else ' rejected' end);
  end if;
  if not exists (select 1 from unnest(f.caps) y where private.trade_can(c, y)) then raise exception 'Your role at this dealer does not allow this form' using errcode = '42501'; end if;
  if p_command = 'paper.revise' then
    if w.status <> 'issued' or f.source = 'request' then raise exception '% cannot be revised', w.paper_no using errcode = '23514'; end if; o := private.trade_paper_make(c, w.form, w.source_id, p, false, w.id); update public.trade_papers set status = 'superseded' where id = w.id; return jsonb_build_object('id', o.id, 'message', o.paper_no || ' revision ' || o.revision || ' issued');
  elsif p_command = 'paper.cancel' then
    if w.status not in ('issued', 'approval', 'approved', 'draft') then raise exception '% is already closed', w.paper_no using errcode = '23514'; end if; if f.source = 'request' and w.status = 'issued' then raise exception '% was carried out; it cannot be cancelled', w.paper_no using errcode = '23514'; end if; perform private.trade_txt(p, 'reason', 'Reason', 5, 300); update public.trade_papers set status = 'cancelled', cancelled_at = clock_timestamp(), reason = p ->> 'reason' where id = w.id; perform private.trade_alert_clear(c.unit_id, 'paper:' || w.id); return jsonb_build_object('id', w.id, 'message', w.paper_no || ' cancelled. The record itself is unchanged.');
  elsif p_command = 'paper.archive' then
    if w.status not in ('issued', 'superseded', 'cancelled') then raise exception '% cannot be archived yet', w.paper_no using errcode = '23514'; end if; update public.trade_papers set status = 'archived' where id = w.id; return jsonb_build_object('id', w.id, 'message', w.paper_no || ' archived');
  end if;
  raise exception 'Unknown command' using errcode = '22023';
end $$;

-- ------------------------------------------------------------------ papers made by an event
create function private.trade_paper_auto(p_unit uuid, p_event text, p_id uuid, p_actor uuid) returns integer language plpgsql security definer set search_path = public, private as $$
declare f record; n integer := 0; w public.trade_papers;
begin
  for f in select x.form, x.title from private.trade_forms x left join public.trade_form_settings s on s.unit_id = p_unit and s.form = x.form where x.auto_on = p_event and coalesce(s.automatic, true) and not exists (select 1 from public.trade_papers y where y.unit_id = p_unit and y.form = x.form and y.source_id = p_id) loop
    begin w := private.trade_paper_make(private.trade_system_ctx(p_unit, p_actor), f.form, p_id, '{}'::jsonb, true); if w.id is not null then n := n + 1; end if;
    exception when others then perform private.trade_alert(private.trade_system_ctx(p_unit, p_actor), 'paper_failed', null, null, f.title || ' could not be made', left(sqlerrm, 300), 'paperfail:' || f.form || ':' || p_id); end; end loop;
  return n;
end $$;
create function private.trade_paper_event() returns trigger language plpgsql security definer set search_path = public, private as $$
begin
  if tg_table_name = 'trade_docs' then if tg_op = 'UPDATE' and new.status = old.status and new.posted_at is not distinct from old.posted_at then return null; end if; perform private.trade_paper_auto(new.unit_id, new.doc_type || ':' || (select status from public.trade_docs where id = new.id), new.id, coalesce(new.posted_by, new.approved_by, new.created_by));
  elsif tg_table_name = 'trade_payments' then if new.receipt_no is not null then perform private.trade_paper_auto(new.unit_id, 'payment:' || new.kind, new.id, new.recorded_by); end if;
  elsif tg_table_name = 'trade_supplier_entries' then perform private.trade_paper_auto(new.unit_id, 'entry:' || new.kind, new.id, new.recorded_by);
  elsif tg_table_name = 'trade_day_closes' then perform private.trade_paper_auto(new.unit_id, 'day:closed', new.id, new.closed_by);
  elsif new.status = 'posted' then perform private.trade_paper_auto(new.unit_id, 'voucher:' || new.kind, new.id, new.created_by); end if;
  return null;
end $$;
-- Deferred: the copy is taken when the whole step is finished, so it holds every line and the final totals.
create constraint trigger zzzz_trade_paper after insert or update on public.trade_docs deferrable initially deferred for each row execute function private.trade_paper_event();
create constraint trigger zzzz_trade_paper after insert on public.trade_payments deferrable initially deferred for each row execute function private.trade_paper_event();
create constraint trigger zzzz_trade_paper after insert on public.trade_supplier_entries deferrable initially deferred for each row execute function private.trade_paper_event();
create constraint trigger zzzz_trade_paper after insert on public.trade_day_closes deferrable initially deferred for each row execute function private.trade_paper_event();
create constraint trigger zzzz_trade_paper after insert or update of status on public.trade_vouchers deferrable initially deferred for each row execute function private.trade_paper_event();

-- ------------------------------------------------------------------ reads
create function private.trade_read_papers(c private.trade_ctx, p_view text, p jsonb) returns jsonb language plpgsql stable security definer set search_path = public, private as $$
declare v_sites uuid[] := private.trade_sites_visible(c); w public.trade_papers; f private.trade_forms; r jsonb; v_n bigint; v_page integer := greatest(coalesce((p ->> 'page')::integer, 1), 1); v_q text := lower(coalesce(btrim(p ->> 'q'), '')); v_form text := nullif(p ->> 'form', ''); v_status text := nullif(p ->> 'status', ''); v_source uuid := private.trade_uid(p, 'source_id', 'a record', false); v_from date := private.trade_date(p, 'from', 'From', false); v_to date := private.trade_date(p, 'to', 'To', false);
begin
  if p_view = 'forms' then return (select jsonb_agg(to_jsonb(x) - 'definition' || jsonb_build_object('allowed', exists (select 1 from unnest(x.caps) y where private.trade_can(c, y)), 'settings', (select to_jsonb(s) - array['unit_id', 'company_id', 'updated_by'] from public.trade_form_settings s where s.unit_id = c.unit_id and s.form = x.form), 'issued', (select count(*) from public.trade_papers y where y.unit_id = c.unit_id and y.form = x.form and exists (select 1 from unnest(x.caps) q where private.trade_can(c, q)))) order by x.no) from private.trade_forms x); end if;
  if p_view = 'paper.get' then
    select * into w from public.trade_papers where unit_id = c.unit_id and id = private.trade_uid(p, 'id', 'a paper'); select * into f from private.trade_forms where form = w.form;
    if w.id is null or not (w.site_id is null or w.site_id = any(v_sites)) or not exists (select 1 from unnest(f.caps) y where private.trade_can(c, y)) then raise exception 'That paper is not available to you' using errcode = '42501'; end if;
    return to_jsonb(w) - array['company_id'] || jsonb_build_object('title', f.title, 'no', f.no, 'area', f.area, 'intact', encode(sha256(convert_to(w.snapshot::text, 'UTF8')), 'hex') = w.sha256, 'created_by_name', (select full_name from public.app_users where id = w.created_by), 'decided_by_name', (select full_name from public.app_users where id = w.decided_by), 'can_decide', w.status = 'approval' and w.created_by <> c.actor_id and private.trade_can(c, case w.form when 'purchase_order_amendment' then 'procure_approve' when 'cutting_request' then 'adjust_approve' else 'credit_approve' end, w.site_id), 'can_revise', w.status = 'issued' and f.source <> 'request',
      'versions', (select jsonb_agg(jsonb_build_object('id', y.id, 'revision', y.revision, 'status', y.status, 'at', y.created_at, 'reason', y.reason) order by y.revision) from public.trade_papers y where y.unit_id = w.unit_id and y.paper_no = w.paper_no and y.form = w.form), 'related', (select coalesce(jsonb_agg(jsonb_build_object('id', y.id, 'paper_no', y.paper_no, 'title', z.title) order by y.created_at), '[]'::jsonb) from public.trade_papers y join private.trade_forms z on z.form = y.form where y.unit_id = w.unit_id and y.source_id = w.source_id and y.id <> w.id and y.paper_no <> w.paper_no and exists (select 1 from unnest(z.caps) q where private.trade_can(c, q))));
  end if;
  with a as (select y.*, z.title, z.no, z.area from public.trade_papers y join private.trade_forms z on z.form = y.form where y.unit_id = c.unit_id and (y.site_id is null or y.site_id = any(v_sites)) and exists (select 1 from unnest(z.caps) q where private.trade_can(c, q)) and (v_form is null or y.form = v_form) and (v_status is null or y.status = v_status) and (v_source is null or y.source_id = v_source) and (p ->> 'area' is null or z.area = p ->> 'area') and (v_from is null or y.created_at >= v_from::timestamp at time zone 'Asia/Kolkata') and (v_to is null or y.created_at < (v_to + 1)::timestamp at time zone 'Asia/Kolkata') and (v_q = '' or strpos(lower(concat_ws(' ', y.paper_no, y.party, y.subject, z.title)), v_q) > 0))
  select (select count(*) from a), (select coalesce(jsonb_agg(z order by z ->> 'at' desc), '[]'::jsonb) from (select jsonb_build_object('id', a.id, 'paper_no', a.paper_no, 'revision', a.revision, 'status', a.status, 'form', a.form, 'title', a.title, 'area', a.area, 'party', a.party, 'subject', a.subject, 'automatic', a.automatic, 'at', a.created_at, 'by', u.full_name, 'bytes', pg_column_size(a.snapshot)) z from a left join public.app_users u on u.id = a.created_by order by a.created_at desc limit 25 offset (v_page - 1) * 25) k) into v_n, r;
  return jsonb_build_object('rows', r, 'total', v_n, 'page', v_page, 'size', 25);
end $$;
insert into public.trade_alert_rules(company_id, unit_id, event_key, label, roles, priority, escalate_roles) select u.company_id, u.id, a.* from public.trade_units u cross join (values ('paper_approval', 'Form waiting for approval', array['finance_manager', 'procurement_manager'], 'normal', array['director']), ('paper_failed', 'Document could not be made', array['unit_admin'], 'normal', '{}'::text[])) a on conflict (unit_id, event_key) do nothing;
create or replace function private.trade_more_alerts() returns table (event_key text, label text, roles text[], priority text, escalate_roles text[]) language sql immutable set search_path = pg_catalog as $$
  select * from (values ('voucher_approval', 'Voucher waiting for approval', array['finance_manager'], 'high', array['director']), ('weight_difference', 'Weight differs from the books', array['inventory_manager', 'warehouse_manager'], 'normal', array['director']), ('paper_approval', 'Form waiting for approval', array['finance_manager', 'procurement_manager'], 'normal', array['director']), ('paper_failed', 'Document could not be made', array['unit_admin'], 'normal', '{}'::text[])) v(k, l, r, p, e) $$;
do $$ declare x text[]; v_def text; v_hits integer; f record; r record; begin
  foreach x slice 1 in array array[
    ['public.trade_command', E'    when split_part(p_command, ''.'', 1) = ''dealer'' then', E'    when split_part(p_command, ''.'', 1) in (''paper'', ''cash'') then private.trade_cmd_paper(c, p_command, p)\n    when split_part(p_command, ''.'', 1) = ''dealer'' then'],
    ['public.trade_read', E'  case p_view\n  when ''context'' then', E'  if p_view in (''forms'', ''papers'', ''paper.get'') then return private.trade_read_papers(c, p_view, p); end if;\n  case p_view\n  when ''context'' then'],
    ['private.trade_cmd_dealer', 'foreach t in array array[''trade_report_runs'',', 'foreach t in array array[''trade_form_settings'', ''trade_report_runs'',']] loop
    select replace(pg_get_functiondef(p.oid), chr(13), '') into strict v_def from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname || '.' || p.proname = x[1]; v_hits := (length(v_def) - length(replace(v_def, x[2], ''))) / length(x[2]);
    if v_hits <> 1 then raise exception 'The function % is not the expected one (%)', x[1], v_hits; end if; execute replace(v_def, x[2], x[3]); end loop;
  for f in select p.oid::regprocedure sig from pg_proc p where p.pronamespace = 'private'::regnamespace and p.proname like 'trade\_%' loop execute format('revoke all on function %s from public, anon, authenticated, service_role', f.sig); end loop; revoke all on private.trade_forms from public, anon, authenticated, service_role;
  for r in select * from private.p16_unindexed_business_fks() where table_name in ('trade_cash_counts', 'trade_form_settings', 'trade_papers') order by 1, 2 loop execute format('create index if not exists %I on public.%I (%s)', left(r.table_name, 44) || '_p16fk_' || left(md5(r.constraint_name), 8), r.table_name, (select string_agg(quote_ident(col), ', ') from unnest(r.columns) col)); end loop; end $$;
commit;
