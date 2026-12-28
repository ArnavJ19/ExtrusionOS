-- Corrections to a hand-entered outsourced billet batch go through the audited foundry save command, like scrap and
-- external metal. 20261125125000 closed the table to direct writes but left this record out of the command, so its
-- edit form could not save. A batch released from an incoming receipt stays fixed, and committed billets stay frozen:
-- those row guards are unchanged. New batches still come only from an incoming receipt.
begin;
set local lock_timeout = '5s';

do $command$
declare
  v_def text := replace(pg_get_functiondef('public.save_foundry_record(text,uuid,uuid,timestamptz,jsonb)'::regprocedure), E'\r', '');
  v_change text[];
begin
  foreach v_change slice 1 in array array[
    array['  else raise exception ''Unsupported foundry record'' using errcode=''22023'';',
      E'  when ''outsourced_billet'' then\n'
      '    if p_id is null then raise exception ''Record purchased billets through their incoming receipt'' using errcode=''22023''; end if;\n'
      '    v_table := ''public.outsourced_billet_batches''::regclass;\n'
      '    v_fields := array[''vendor_id'',''received_date'',''alloy'',''temper'',''billet_count'',''billet_diameter_inch'',''billet_diameter_mm'',\n'
      '      ''billet_length_mm'',''weight_kg'',''weighbridge_reference'',''unit'',''price_per_kg'',''base_amount'',''tax_amount'',''freight_amount'',\n'
      '      ''discount_amount'',''total_price'',''invoice_number'',''invoice_date'',''due_date'',''payment_method'',''status'',''notes''];\n'
      '    if p_record ? ''billet_count'' and coalesce((p_record->>''billet_count'')::integer,0) not between 1 and 100000 then\n'
      '      raise exception ''Enter a positive billet count'' using errcode=''22023'';\n'
      '    end if;\n'
      '  else raise exception ''Unsupported foundry record'' using errcode=''22023'';'],
    array['''freight_amount'',''discount_amount'',''total_amount'',''billet_length_mm''',
      '''freight_amount'',''discount_amount'',''total_amount'',''price_per_kg'',''total_price'',''billet_length_mm'''],
    array['when ''external_source'' then ''foundry_external_source'' else ''foundry_scrap'' end',
      'when ''external_source'' then ''foundry_external_source'' when ''outsourced_billet'' then ''outsourced_billet_batch'' else ''foundry_scrap'' end']
  ] loop
    if length(v_def) - length(replace(v_def, v_change[1], '')) <> length(v_change[1]) then
      raise exception 'Review the installed foundry save command before adding outsourced billets';
    end if;
    v_def := replace(v_def, v_change[1], v_change[2]);
  end loop;
  execute v_def;
end
$command$;

commit;
