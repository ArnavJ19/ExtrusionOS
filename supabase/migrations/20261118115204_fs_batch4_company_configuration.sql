-- FS-89: introduce the authenticated configuration command before deploying its callers.
begin;
set local lock_timeout = '5s';

create function public.save_company_configuration(p_section text, p_company jsonb, p_settings jsonb)
returns uuid
language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_company_id uuid := private.get_current_user_company_id();
  v_actor uuid := auth.uid();
  v_company public.companies;
  v_settings public.company_settings;
  v_rules public.company_settings;
  v_company_keys text[];
  v_numbers text[];
  v_booleans text[] := '{}';
  v_required_text text[] := '{}';
  v_optional_text text[] := '{}';
  v_company_changes jsonb;
  v_settings_changes jsonb;
  v_columns text;
  v_created_settings uuid;
begin
  if v_actor is null or v_company_id is null or coalesce(private.get_current_user_role(), '') not in ('owner', 'admin') then
    raise exception 'Only an active owner or admin can save company configuration' using errcode = '42501';
  end if;
  if jsonb_typeof(p_company) is distinct from 'object' or jsonb_typeof(p_settings) is distinct from 'object'
    or octet_length(p_company::text) > 64000 or octet_length(p_settings::text) > 64000 then
    raise exception 'Invalid company configuration payload' using errcode = '22023';
  end if;

  case p_section
    when 'profile' then
      v_company_keys := array['name','legal_name','logo_url','gst_number','gst_state_code','phone','email',
        'website','billing_address','city','state','pincode'];
      v_numbers := array['default_gst_percent','default_margin_percent','default_conversion_charge_per_kg',
        'default_packing_charge','default_transport_charge','default_quote_validity_days','minimum_margin_percent','max_context_records'];
      v_booleans := array['require_approval_below_margin','enable_customer_portal','enable_inventory','enable_quality',
        'enable_payments','ai_enabled','allow_external_ai','redact_sensitive_data'];
      v_required_text := array['quote_prefix','order_prefix','dispatch_prefix','invoice_prefix','ai_provider','ai_model'];
      v_optional_text := array['default_quote_terms','default_payment_terms','default_delivery_terms','default_bank_details',
        'default_terms_and_conditions','bank_details','signature_url'];
    when 'branding' then
      v_company_keys := array['logo_url'];
      v_numbers := '{}';
      v_required_text := array['brand_primary_color','brand_secondary_color','pdf_theme'];
      v_optional_text := array['portal_logo_url','portal_banner_url','custom_domain','default_email_signature','default_whatsapp_signature','footer_text'];
    when 'controls' then
      v_company_keys := '{}';
      v_numbers := array['delivery_completion_tolerance_percent','metal_receipt_max_kg','metal_receipt_weighbridge_threshold_kg'];
    else
      raise exception 'Unknown company configuration section' using errcode = '22023';
  end case;

  if p_company - v_company_keys <> '{}'::jsonb or p_settings - (v_numbers || v_booleans || v_required_text || v_optional_text) <> '{}'::jsonb
    or exists (select 1 from jsonb_each(p_company) where jsonb_typeof(value) not in ('string', 'null'))
    or exists (select 1 from unnest(v_numbers) as fields(key) where jsonb_typeof(p_settings -> key) is distinct from 'number')
    or exists (select 1 from unnest(v_booleans) as fields(key) where jsonb_typeof(p_settings -> key) is distinct from 'boolean')
    or exists (select 1 from unnest(v_required_text) as fields(key) where jsonb_typeof(p_settings -> key) is distinct from 'string')
    or exists (select 1 from jsonb_each(p_settings) where key = any(v_optional_text) and jsonb_typeof(value) not in ('string', 'null')) then
    raise exception 'Invalid fields for this configuration section' using errcode = '22023';
  end if;

  v_rules := jsonb_populate_record(null::public.company_settings, p_settings);
  case p_section
    when 'profile' then
      if length(btrim(coalesce(p_company ->> 'name', ''))) = 0
        or nullif(p_company ->> 'gst_state_code', '') !~ '^(0[1-9]|[12][0-9]|3[0-8])$'
        or (p_company ->> 'gst_number' is not null and not private.ap_gstin_valid(p_company ->> 'gst_number'))
        or (p_company ->> 'email') !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
        or regexp_replace(p_company ->> 'phone', '[^0-9]', '', 'g') !~ '^(0|91)?[6-9][0-9]{9}$' then
        raise exception 'Check the company name, GST and contact values' using errcode = '22023';
      end if;
      if (p_settings ->> 'default_gst_percent')::numeric not between 0 and 100
        or (p_settings ->> 'default_margin_percent')::numeric < 0 or v_rules.default_margin_percent >= 100
        or (p_settings ->> 'minimum_margin_percent')::numeric < 0 or v_rules.minimum_margin_percent >= 100
        or (p_settings ->> 'default_conversion_charge_per_kg')::numeric not between 0 and 1000000
        or (p_settings ->> 'default_packing_charge')::numeric not between 0 and 10000000
        or (p_settings ->> 'default_transport_charge')::numeric not between 0 and 10000000
        or v_rules.default_quote_validity_days not between 1 and 365 or v_rules.max_context_records not between 1 and 50
        or v_rules.ai_provider not in ('local_rules','nvidia','openai','anthropic','azure_openai','other')
        or length(btrim(v_rules.ai_model)) not between 1 and 80
        or exists (select 1 from unnest(array[v_rules.quote_prefix,v_rules.order_prefix,v_rules.dispatch_prefix,v_rules.invoice_prefix])
          as prefixes(value) where length(btrim(value)) not between 1 and 12) then
        raise exception 'Check the quotation, pricing and AI defaults' using errcode = '22023';
      end if;
    when 'branding' then
      if v_rules.brand_primary_color !~ '^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$'
        or v_rules.brand_secondary_color !~ '^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$'
        or v_rules.pdf_theme not in ('industrial_classic','aluminium_modern','minimal_mono','executive_blueprint')
        or v_rules.custom_domain !~ '^([a-zA-Z0-9-]+\.)+[a-zA-Z]{2,}$' then
        raise exception 'Check the branding colors, PDF theme and domain' using errcode = '22023';
      end if;
    when 'controls' then
      if (p_settings ->> 'delivery_completion_tolerance_percent')::numeric not between 0 and 10
        or v_rules.metal_receipt_weighbridge_threshold_kg <= 0
        or v_rules.metal_receipt_weighbridge_threshold_kg > v_rules.metal_receipt_max_kg then
        raise exception 'Check the delivery tolerance and metal receipt limits' using errcode = '22023';
      end if;
  end case;

  select * into strict v_company from public.companies where id = v_company_id for update;
  insert into public.company_settings(company_id) values (v_company_id) on conflict (company_id) do nothing
    returning id into v_created_settings;
  select * into strict v_settings from public.company_settings where company_id = v_company_id for update;
  select coalesce(jsonb_object_agg(key, value), '{}'::jsonb)
    into v_company_changes from jsonb_each(p_company) where value is distinct from (to_jsonb(v_company) -> key);
  select coalesce(jsonb_object_agg(key, value), '{}'::jsonb)
    into v_settings_changes from jsonb_each(p_settings) where (to_jsonb(v_rules) -> key) is distinct from (to_jsonb(v_settings) -> key);

  -- Only fields in the section's checked allowlists can appear as identifiers.
  if v_company_changes <> '{}'::jsonb then
    select string_agg(format('%1$I = incoming.%1$I', key), ', ' order by key)
      into v_columns from jsonb_object_keys(v_company_changes) as fields(key);
    execute format('update public.companies target set %s from jsonb_populate_record(null::public.companies, $1) incoming where target.id = $2', v_columns)
      using v_company_changes, v_company_id;
  end if;
  if v_settings_changes <> '{}'::jsonb then
    select string_agg(format('%1$I = incoming.%1$I', key), ', ' order by key)
      into v_columns from jsonb_object_keys(v_settings_changes) as fields(key);
    execute format('update public.company_settings target set %s from jsonb_populate_record(null::public.company_settings, $1) incoming where target.company_id = $2', v_columns)
      using v_settings_changes, v_company_id;
  end if;
  if v_created_settings is not null or v_company_changes <> '{}'::jsonb or v_settings_changes <> '{}'::jsonb then
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
    values (v_company_id, v_actor, 'company_configuration_saved', 'company', v_company_id,
      jsonb_build_object('section', p_section,
        'company_fields', array(select jsonb_object_keys(v_company_changes)),
        'settings_fields', array(select jsonb_object_keys(v_settings_changes))));
  end if;
  return v_settings.id;
end;
$$;

revoke all on function public.save_company_configuration(text, jsonb, jsonb) from public, anon;
grant execute on function public.save_company_configuration(text, jsonb, jsonb) to authenticated;
commit;
