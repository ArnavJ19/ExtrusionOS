-- Dealer inventory system (1 of 7): dealers, roles, products, locations, documents, lots and ledger guards.
--
-- Shape of the module
--   * Every dealer (public.dealers) gets one unit in trade_units: its own complete inventory system with its own sites,
--     customers, suppliers, products, prices, staff, numbers and records. No dealer can see another dealer or Omalco's
--     own customers and suppliers. Omalco's owner and admins add, open, close and delete dealers.
--   * A dealer's people sign in with the existing dealer logins. A dealer_admin runs the dealer; dealer_staff hold the
--     roles the dealer gives them. Omalco staff can also be given a role at a dealer.
--   * Whether a dealer is a separate business from Omalco (the normal case) decides whether an Omalco tax invoice or a
--     challan must cover a supply. It is recorded for each dealer.
--   * Sections come from the shared profile master, so weights are kept once. A trade product is the dealer's commercial
--     variant of a section (finish, colour, alloy, temper, maker) or a traded accessory.
--   * There is still ONE stock ledger. Every dealer bundle owns an account of kind 'trade_stock' in stock_ledger_accounts
--     and every change posts append-only rows to stock_movements. trade_movements is the business header of a posting
--     (type, document, reason, approval, reversal); trade_lots holds a projection that must equal the ledger at commit.
--   * Dealer bundles are not profile_stock_batches, so Omalco order allocation, counter sales and dispatch can never
--     consume them, and a dealer can never sell Omalco stock.
--   * Every table is closed to every client role. public.trade_command / public.trade_read are the only paths.
begin;
set local lock_timeout = '5s';

-- ------------------------------------------------------------------ organisation
create table public.trade_legal_entities (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  legal_name text not null check (length(btrim(legal_name)) between 2 and 160),
  gst_registered boolean not null default true,
  gstin text check (gstin is null or gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'),
  state_code text not null check (state_code ~ '^[0-9]{2}$'),
  address text not null check (length(btrim(address)) between 5 and 500),
  phone text check (length(phone) <= 40),
  email text check (length(email) <= 160),
  bank_details text check (length(bank_details) <= 600),
  terms text check (length(terms) <= 3000),
  created_by uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  unique (company_id, id),
  check (not gst_registered or (gstin is not null and left(gstin, 2) = state_code)),
  foreign key (company_id, created_by) references public.app_users(company_id, id)
);

create table public.trade_units (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  code text not null check (code ~ '^[A-Z]{2,6}$'),
  name text not null check (length(btrim(name)) between 2 and 80),
  dealer_id uuid not null unique,
  legal_entity_id uuid,
  -- Relation of the dealer to Omalco: a separate business, or the same legal entity.
  entity_relation text check (entity_relation in ('same_entity', 'separate_entity')),
  valuation_method text not null default 'weighted_average' check (valuation_method in ('weighted_average', 'fifo')),
  settings jsonb not null default '{}'::jsonb check (jsonb_typeof(settings) = 'object'),
  is_active boolean not null default true,
  closed_at timestamptz, closed_by uuid, close_reason text check (length(close_reason) <= 300), closed_logins uuid[] not null default '{}',
  created_by uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  unique (company_id, id), unique (company_id, code), check (is_active = (closed_at is null)),
  foreign key (company_id, dealer_id) references public.dealers(company_id, id),
  foreign key (company_id, legal_entity_id) references public.trade_legal_entities(company_id, id),
  foreign key (company_id, created_by) references public.app_users(company_id, id)
);

create table public.trade_sites (
  id uuid primary key,                               -- the branch itself
  company_id uuid not null,
  unit_id uuid not null,
  code text not null check (code ~ '^[A-Z0-9]{2,8}$'),
  name text not null check (length(btrim(name)) between 2 and 80),
  kind text not null check (kind in ('store', 'warehouse', 'counter')),
  can_sell boolean not null default false,
  can_return_to_factory boolean not null default false,
  is_active boolean not null default true,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  unique (company_id, id), unique (company_id, unit_id, code),
  foreign key (company_id, id) references public.branches(company_id, id),
  foreign key (company_id, unit_id) references public.trade_units(company_id, id)
);

create table public.trade_staff (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null,
  unit_id uuid not null,
  user_id uuid not null,
  site_id uuid,                                      -- null = every site of the unit
  role text not null check (role in ('director', 'unit_admin', 'inventory_manager', 'warehouse_manager', 'store_supervisor', 'storekeeper',
    'sales_manager', 'sales_executive', 'counter_sales', 'procurement_manager', 'procurement_executive', 'finance_manager',
    'accounts_executive', 'dispatch_executive', 'quality_inspector', 'auditor')),
  is_active boolean not null default true,
  assigned_by uuid not null,
  assigned_at timestamptz not null default clock_timestamp(),
  removed_by uuid, removed_at timestamptz,
  foreign key (company_id, unit_id) references public.trade_units(company_id, id),
  foreign key (company_id, user_id) references public.app_users(company_id, id),
  foreign key (company_id, site_id) references public.trade_sites(company_id, id)
);
create unique index trade_staff_once on public.trade_staff(unit_id, user_id, role, coalesce(site_id, '00000000-0000-0000-0000-000000000000'::uuid)) where is_active;
create index trade_staff_user on public.trade_staff(company_id, user_id) where is_active;

-- ------------------------------------------------------------------ the dealer's own customers and suppliers
-- Kept apart from Omalco's customers and vendors, so neither side sees the other's trade.
create table public.trade_customers (
  id uuid primary key default gen_random_uuid(), company_id uuid not null, unit_id uuid not null, customer_name text not null check (length(btrim(customer_name)) between 2 and 160), company_name text, customer_type text not null default 'other' check (customer_type in ('fabricator', 'dealer', 'architect', 'industrial', 'solar', 'government', 'export', 'contractor', 'other')),
  phone text, whatsapp_number text, email text, gst_number text, gst_registration text not null default 'unregistered', billing_address text, shipping_address text, city text, state text, pincode text, contact_person text, is_active boolean not null default true, deleted_at timestamptz, created_by uuid not null, created_at timestamptz not null default clock_timestamp(), updated_at timestamptz not null default clock_timestamp(),
  unique (company_id, id), foreign key (company_id, unit_id) references public.trade_units(company_id, id)
);
create index trade_customers_unit on public.trade_customers(company_id, unit_id, customer_name);
create table public.trade_vendors (
  id uuid primary key default gen_random_uuid(), company_id uuid not null, unit_id uuid not null, vendor_name text not null check (length(btrim(vendor_name)) between 2 and 160), vendor_type text not null default 'supplier', is_omalco boolean not null default false, contact_person text, phone text, email text, gst_number text, address text, city text, state text, pincode text,
  is_active boolean not null default true, created_by uuid not null, created_at timestamptz not null default clock_timestamp(), updated_at timestamptz not null default clock_timestamp(), unique (company_id, id), foreign key (company_id, unit_id) references public.trade_units(company_id, id)
);
create index trade_vendors_unit on public.trade_vendors(company_id, unit_id, vendor_name); create unique index trade_vendors_omalco on public.trade_vendors(unit_id) where is_omalco;

-- ------------------------------------------------------------------ products
create table public.trade_products (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null,
  unit_id uuid not null,
  kind text not null check (kind in ('profile', 'accessory')),
  profile_id uuid,                                   -- the shared section master; never copied
  sku text not null check (length(btrim(sku)) between 1 and 60),
  name text not null check (length(btrim(name)) between 2 and 160),
  category text check (length(category) <= 80),
  series text check (length(series) <= 80),
  description text check (length(description) <= 600),
  finish text check (length(finish) <= 60),
  colour text check (length(colour) <= 60),
  alloy text check (length(alloy) <= 30),
  temper text check (length(temper) <= 20),
  manufacturer text check (length(manufacturer) <= 80),
  coating_spec text check (length(coating_spec) <= 200),
  uom text not null default 'kg' check (uom in ('kg', 'piece', 'set', 'box', 'metre', 'roll', 'packet')),
  pack_size numeric(12,3) check (pack_size > 0),
  pieces_per_bundle integer check (pieces_per_bundle > 0),
  kg_per_m numeric(12,6) check (kg_per_m > 0),       -- the unit's approved figure; null = the section master's
  standard_lengths_mm integer[] not null default '{}',
  hsn_code text check (hsn_code ~ '^([0-9]{4}|[0-9]{6}|[0-9]{8})$'),
  gst_percent numeric(5,2) check (gst_percent between 0 and 100),
  weight_tolerance_pct numeric(5,2) check (weight_tolerance_pct between 0 and 50),
  min_stock numeric(14,3) check (min_stock >= 0),
  safety_stock numeric(14,3) check (safety_stock >= 0),
  reorder_level numeric(14,3) check (reorder_level >= 0),
  max_stock numeric(14,3) check (max_stock >= 0),
  lead_time_days integer check (lead_time_days between 0 and 365),
  source text not null default 'vendor' check (source in ('omalco', 'vendor')),
  preferred_vendor_id uuid,
  purchase_rate numeric(14,4) check (purchase_rate >= 0),
  die_reference text check (length(die_reference) <= 80),
  legacy_id text,
  is_active boolean not null default true,
  created_by uuid not null, created_at timestamptz not null default clock_timestamp(),
  updated_by uuid, updated_at timestamptz not null default clock_timestamp(),
  unique (company_id, id), unique (unit_id, sku),
  check ((kind = 'profile') = (profile_id is not null)),
  check (kind <> 'profile' or uom = 'kg'),
  check (kind <> 'accessory' or uom <> 'kg' or kg_per_m is null),
  foreign key (company_id, unit_id) references public.trade_units(company_id, id),
  foreign key (profile_id) references public.aluminium_profiles(id),
  foreign key (preferred_vendor_id) references public.trade_vendors(id)
);
create unique index trade_products_variant on public.trade_products(unit_id, profile_id, lower(coalesce(finish, '')), lower(coalesce(colour, '')),
  lower(coalesce(alloy, '')), lower(coalesce(temper, '')), lower(coalesce(manufacturer, ''))) where kind = 'profile';
create index trade_products_profile on public.trade_products(company_id, profile_id);
create index trade_products_name on public.trade_products using gin (name gin_trgm_ops);

create table public.trade_product_aliases (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null, unit_id uuid not null, product_id uuid not null,
  alias text not null check (length(btrim(alias)) between 1 and 60),
  alias_norm text not null check (length(alias_norm) between 1 and 60),
  created_by uuid not null, created_at timestamptz not null default clock_timestamp(),
  unique (product_id, alias_norm),
  foreign key (company_id, product_id) references public.trade_products(company_id, id)
);
create index trade_alias_lookup on public.trade_product_aliases(unit_id, alias_norm);

-- ------------------------------------------------------------------ locations: warehouse > zone > rack > shelf > bin
create table public.trade_locations (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null, site_id uuid not null,
  parent_id uuid,
  kind text not null check (kind in ('zone', 'rack', 'shelf', 'bin', 'area')),
  purpose text not null default 'storage' check (purpose in ('storage', 'receiving', 'staging', 'quarantine', 'damaged', 'scrap', 'remnant')),
  code text not null check (code ~ '^[A-Z0-9][A-Z0-9-]{0,29}$'),
  name text check (length(name) <= 80),
  stores_stock boolean not null default true,
  capacity_bundles integer check (capacity_bundles > 0),
  capacity_kg numeric(12,2) check (capacity_kg > 0),
  only_product_id uuid, max_length_mm integer check (max_length_mm > 0), only_finish text check (length(only_finish) <= 60),
  status text not null default 'active' check (status in ('active', 'hold', 'disabled')),
  created_at timestamptz not null default clock_timestamp(), updated_at timestamptz not null default clock_timestamp(),
  unique (company_id, id), unique (site_id, code),
  foreign key (company_id, site_id) references public.trade_sites(company_id, id),
  foreign key (company_id, parent_id) references public.trade_locations(company_id, id),
  foreign key (company_id, only_product_id) references public.trade_products(company_id, id)
);

-- Every printed QR. A token identifies a record; it carries no stock figures. Replaced labels stay resolvable as retired.
create table public.trade_qr_tokens (
  token text primary key check (token ~ '^[A-Za-z0-9_-]{16,80}$'),
  company_id uuid not null, unit_id uuid not null,
  kind text not null check (kind in ('lot', 'location', 'document')),
  ref_id uuid not null,
  status text not null default 'active' check (status in ('active', 'retired')),
  legacy boolean not null default false,
  created_at timestamptz not null default clock_timestamp(), retired_at timestamptz, retired_reason text
);
create index trade_qr_ref on public.trade_qr_tokens(company_id, kind, ref_id);

-- ------------------------------------------------------------------ documents (one table, table-driven state machine)
create table public.trade_counters (
  unit_id uuid not null references public.trade_units(id), doc_type text not null, fy integer not null,
  last_value bigint not null default 0 check (last_value >= 0), primary key (unit_id, doc_type, fy)
);

create table public.trade_docs (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null, unit_id uuid not null,
  doc_type text not null check (doc_type in ('enquiry', 'quotation', 'proforma', 'order', 'invoice', 'credit_note', 'challan', 'receipt', 'transfer',
    'replenishment', 'requisition', 'purchase_order', 'issue', 'adjustment', 'count', 'cut', 'customer_return', 'supplier_return', 'dispute')),
  doc_no text not null,
  site_id uuid not null, to_site_id uuid,
  customer_id uuid references public.trade_customers(id), vendor_id uuid references public.trade_vendors(id),
  party_name text check (length(party_name) <= 200), party_phone text check (length(party_phone) <= 40),
  parent_id uuid, status text not null, doc_date date not null, due_at timestamptz, valid_until date,
  source_kind text, source_id uuid, source_ref text check (length(source_ref) <= 160),
  tax_treatment text check (tax_treatment in ('cgst_sgst', 'cgst_utgst', 'igst', 'none')), place_of_supply text,
  subtotal numeric(16,2) not null default 0, discount_total numeric(16,2) not null default 0, charges_total numeric(16,2) not null default 0,
  taxable numeric(16,2) not null default 0, cgst numeric(16,2) not null default 0, sgst numeric(16,2) not null default 0, igst numeric(16,2) not null default 0,
  round_off numeric(6,2) not null default 0, grand_total numeric(16,2) not null default 0,
  paid_total numeric(16,2) not null default 0, credited_total numeric(16,2) not null default 0,
  cost_total numeric(16,2), cost_complete boolean,
  data jsonb not null default '{}'::jsonb check (jsonb_typeof(data) = 'object'),
  note text check (length(note) <= 1000),
  created_by uuid not null, created_at timestamptz not null default clock_timestamp(), updated_at timestamptz not null default clock_timestamp(),
  approved_by uuid, approved_at timestamptz, posted_by uuid, posted_at timestamptz, closed_at timestamptz,
  legacy_ref text,
  unique (company_id, id), unique (unit_id, doc_type, doc_no),
  check (paid_total >= 0 and credited_total >= 0 and grand_total >= 0),
  check (to_site_id is null or to_site_id <> site_id),
  check (doc_type <> 'invoice' or paid_total <= grand_total),
  foreign key (company_id, unit_id) references public.trade_units(company_id, id),
  foreign key (company_id, site_id) references public.trade_sites(company_id, id),
  foreign key (company_id, to_site_id) references public.trade_sites(company_id, id),
  foreign key (company_id, parent_id) references public.trade_docs(company_id, id),
  foreign key (company_id, created_by) references public.app_users(company_id, id)
);
create index trade_docs_list on public.trade_docs(unit_id, doc_type, status, doc_date desc, id);
create index trade_docs_site on public.trade_docs(company_id, site_id, doc_date);
create index trade_docs_customer on public.trade_docs(company_id, customer_id, doc_type) where customer_id is not null;
create index trade_docs_vendor on public.trade_docs(company_id, vendor_id, doc_type) where vendor_id is not null;
create index trade_docs_parent on public.trade_docs(company_id, parent_id) where parent_id is not null;
create unique index trade_docs_legacy on public.trade_docs(unit_id, doc_type, legacy_ref) where legacy_ref is not null;
-- One supplier invoice cannot be received twice.
create unique index trade_docs_supplier_invoice on public.trade_docs(unit_id, vendor_id, lower(btrim(source_ref)))
  where doc_type = 'receipt' and source_kind = 'purchase' and status not in ('cancelled', 'rejected') and source_ref is not null;
-- One Omalco transfer or dispatch has at most one live receipt.
create unique index trade_docs_omalco_receipt on public.trade_docs(unit_id, source_kind, source_id)
  where doc_type = 'receipt' and source_kind in ('omalco_transfer', 'omalco_dispatch') and status not in ('cancelled', 'rejected');

-- ------------------------------------------------------------------ lots (one bundle, remnant, box or batch)
create table public.trade_lots (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null, unit_id uuid not null, site_id uuid not null,
  product_id uuid not null,
  lot_code text not null check (length(lot_code) between 3 and 60),
  parent_lot_id uuid, root_lot_id uuid not null,
  origin text not null check (origin in ('opening', 'purchase', 'omalco', 'manual', 'split', 'merge', 'remnant', 'cut_piece', 'customer_return', 'count_found', 'damage', 'scrap')),
  receipt_line_id uuid, omalco_batch_id uuid references public.profile_stock_batches(id), vendor_id uuid references public.trade_vendors(id),
  batch_no text check (length(batch_no) <= 80),
  length_mm numeric(9,1) check (length_mm > 0),
  qty_original numeric(14,3) not null check (qty_original > 0),
  qty numeric(14,3) not null default 0 check (qty >= 0),
  kg numeric(14,3) not null default 0 check (kg >= 0),
  kg_original numeric(14,3) not null default 0 check (kg_original >= 0),
  weight_basis text not null check (weight_basis in ('measured', 'theoretical', 'none')),
  gross_kg numeric(14,3) check (gross_kg >= 0), packaging_kg numeric(14,3) check (packaging_kg >= 0),
  condition text not null default 'good' check (condition in ('good', 'scratched', 'bent', 'damaged', 'mixed', 'unverified')),
  status text not null check (status in ('available', 'hold', 'quarantined', 'damaged', 'scrap', 'in_transit', 'depleted')),
  location_id uuid, transit_doc_id uuid,
  received_on date not null, last_verified_at timestamptz,
  legacy_id text,
  created_by uuid not null, created_at timestamptz not null default clock_timestamp(), updated_at timestamptz not null default clock_timestamp(),
  unique (company_id, id), unique (unit_id, lot_code),
  check ((qty = 0) = (status = 'depleted')),
  check (qty > 0 or kg = 0),
  check ((status = 'in_transit') = (transit_doc_id is not null)),
  check (status not in ('in_transit') or location_id is null),
  foreign key (company_id, unit_id) references public.trade_units(company_id, id),
  foreign key (company_id, site_id) references public.trade_sites(company_id, id),
  foreign key (company_id, product_id) references public.trade_products(company_id, id),
  foreign key (company_id, parent_lot_id) references public.trade_lots(company_id, id),
  foreign key (company_id, root_lot_id) references public.trade_lots(company_id, id) deferrable initially deferred,
  foreign key (company_id, location_id) references public.trade_locations(company_id, id),
  foreign key (company_id, transit_doc_id) references public.trade_docs(company_id, id)
);
create index trade_lots_stock on public.trade_lots(unit_id, product_id, site_id, length_mm) where qty > 0;
create index trade_lots_location on public.trade_lots(company_id, location_id) where qty > 0;
create index trade_lots_root on public.trade_lots(company_id, root_lot_id);
create unique index trade_lots_legacy on public.trade_lots(unit_id, legacy_id) where legacy_id is not null;
create unique index trade_lots_omalco on public.trade_lots(company_id, omalco_batch_id) where omalco_batch_id is not null and parent_lot_id is null;

create table public.trade_lot_links (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null, from_lot_id uuid not null, to_lot_id uuid not null,
  relation text not null check (relation in ('split', 'merge', 'cut', 'remnant', 'damage', 'scrap', 'return')),
  qty numeric(14,3) not null, kg numeric(14,3) not null, created_at timestamptz not null default clock_timestamp(),
  check (from_lot_id <> to_lot_id),
  foreign key (company_id, from_lot_id) references public.trade_lots(company_id, id),
  foreign key (company_id, to_lot_id) references public.trade_lots(company_id, id)
);
create index trade_lot_links_from on public.trade_lot_links(company_id, from_lot_id);
create index trade_lot_links_to on public.trade_lot_links(company_id, to_lot_id);

create table public.trade_doc_lines (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null, doc_id uuid not null, line_no integer not null check (line_no > 0),
  product_id uuid, lot_id uuid, parent_line_id uuid,
  description text check (length(description) <= 600),
  length_mm numeric(9,1) check (length_mm > 0),
  qty numeric(14,3) check (qty >= 0), uom text check (length(uom) <= 20),
  kg numeric(14,3) check (kg >= 0), billed_kg numeric(14,3) check (billed_kg >= 0),
  weight_basis text check (weight_basis in ('measured', 'theoretical', 'bundle', 'none')),
  rate numeric(14,4) check (rate >= 0), rate_basis text check (rate_basis in ('kg', 'piece', 'metre', 'foot', 'bundle', 'unit')),
  rate_source text check (length(rate_source) <= 60), price_rule_id uuid,
  discount_pct numeric(6,3) not null default 0 check (discount_pct between 0 and 100),
  hsn_code text, gst_percent numeric(5,2) check (gst_percent between 0 and 100),
  gross_amount numeric(16,2) not null default 0, discount_amount numeric(16,2) not null default 0, taxable numeric(16,2) not null default 0,
  tax numeric(16,2) not null default 0, line_total numeric(16,2) not null default 0, cost_amount numeric(16,2),
  qty_reserved numeric(14,3) not null default 0, qty_picked numeric(14,3) not null default 0, qty_invoiced numeric(14,3) not null default 0,
  qty_dispatched numeric(14,3) not null default 0, qty_returned numeric(14,3) not null default 0, qty_received numeric(14,3) not null default 0,
  location_id uuid, condition text, disposition text check (disposition in ('accept', 'quarantine', 'reject', 'resaleable', 'rework', 'damaged', 'scrap', 'supplier_return')),
  status text not null default 'open' check (length(status) <= 40),
  data jsonb not null default '{}'::jsonb check (jsonb_typeof(data) = 'object'),
  created_at timestamptz not null default clock_timestamp(), updated_at timestamptz not null default clock_timestamp(),
  unique (company_id, id), unique (doc_id, line_no),
  check (qty_reserved >= 0 and qty_picked >= 0 and qty_invoiced >= 0 and qty_dispatched >= 0 and qty_returned >= 0 and qty_received >= 0),
  foreign key (company_id, doc_id) references public.trade_docs(company_id, id),
  foreign key (company_id, product_id) references public.trade_products(company_id, id),
  foreign key (company_id, lot_id) references public.trade_lots(company_id, id),
  foreign key (company_id, parent_line_id) references public.trade_doc_lines(company_id, id),
  foreign key (company_id, location_id) references public.trade_locations(company_id, id)
);
create index trade_doc_lines_product on public.trade_doc_lines(company_id, product_id);
create index trade_doc_lines_lot on public.trade_doc_lines(company_id, lot_id) where lot_id is not null;
create index trade_doc_lines_parent on public.trade_doc_lines(company_id, parent_line_id) where parent_line_id is not null;

create table public.trade_reservations (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null, unit_id uuid not null, lot_id uuid not null, line_id uuid not null,
  qty numeric(14,3) not null check (qty > 0),
  status text not null default 'active' check (status in ('active', 'picked', 'staged', 'consumed', 'released')),
  expires_at timestamptz, picked_by uuid, picked_at timestamptz, release_reason text,
  created_by uuid, created_at timestamptz not null default clock_timestamp(), updated_at timestamptz not null default clock_timestamp(),
  foreign key (company_id, lot_id) references public.trade_lots(company_id, id),
  foreign key (company_id, line_id) references public.trade_doc_lines(company_id, id)
);
create index trade_reservations_lot on public.trade_reservations(company_id, lot_id) where status in ('active', 'picked', 'staged');
create index trade_reservations_line on public.trade_reservations(company_id, line_id);

-- ------------------------------------------------------------------ movements (business header of each ledger posting)
create table public.trade_movements (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null, unit_id uuid not null, site_id uuid not null,
  movement_no bigint generated always as identity,
  movement_type text not null check (movement_type in ('opening_stock', 'purchase_receipt', 'manufacturing_receipt', 'manual_receipt', 'warehouse_transfer',
    'inter_unit_transfer', 'sales_issue', 'internal_issue', 'customer_return', 'supplier_return', 'reservation', 'reservation_release', 'stock_adjustment',
    'damage', 'scrap', 'quality_hold', 'quality_release', 'bundle_split', 'bundle_merge', 'cutting', 'remnant', 'relocation', 'reversal')),
  lot_id uuid not null, product_id uuid not null, batch_no text,
  from_site_id uuid, to_site_id uuid, from_location_id uuid, to_location_id uuid,
  qty_before numeric(14,3) not null, qty_delta numeric(14,3) not null, qty_after numeric(14,3) not null,
  kg_before numeric(14,3) not null, kg_delta numeric(14,3) not null, kg_after numeric(14,3) not null,
  held_qty numeric(14,3),                            -- quantity of a reservation or release (does not change the balance)
  length_mm numeric(9,1), from_status text, to_status text not null,
  doc_id uuid, line_id uuid, reason text not null check (length(btrim(reason)) between 2 and 500),
  approval_id uuid, attachment_ref text, reverses_id uuid,
  actor_id uuid not null, actor_name text not null,
  business_date date not null, posted_at timestamptz not null default clock_timestamp(),
  unique (company_id, id), unique (reverses_id),
  check (qty_after = qty_before + qty_delta and kg_after = kg_before + kg_delta),
  foreign key (company_id, lot_id) references public.trade_lots(company_id, id),
  foreign key (company_id, doc_id) references public.trade_docs(company_id, id),
  foreign key (company_id, line_id) references public.trade_doc_lines(company_id, id),
  foreign key (company_id, reverses_id) references public.trade_movements(company_id, id)
);
create index trade_movements_lot on public.trade_movements(company_id, lot_id, posted_at);
create index trade_movements_day on public.trade_movements(unit_id, site_id, business_date, movement_type);
create index trade_movements_doc on public.trade_movements(company_id, doc_id) where doc_id is not null;
create index trade_movements_product on public.trade_movements(company_id, product_id, business_date);

-- Cost layers: the accounting valuation. Picking (open bundle, then oldest) is physical and does not decide cost.
create table public.trade_cost_layers (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null, unit_id uuid not null, product_id uuid not null,
  seq bigint generated always as identity,
  qty_in numeric(14,3) not null check (qty_in > 0), qty_left numeric(14,3) not null check (qty_left >= 0),
  value_left numeric(16,4) check (value_left >= 0),  -- null = cost was not recorded; never read as zero
  doc_id uuid, created_at timestamptz not null default clock_timestamp(),
  check (qty_left <= qty_in),
  foreign key (company_id, product_id) references public.trade_products(company_id, id)
);
create index trade_cost_layers_open on public.trade_cost_layers(unit_id, product_id, seq) where qty_left > 0;

-- ------------------------------------------------------------------ approvals, requests, business days
create table public.trade_approvals (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null, unit_id uuid not null, site_id uuid,
  kind text not null check (kind in ('discount', 'price', 'credit', 'receipt', 'transfer', 'adjustment', 'count', 'requisition', 'purchase_order',
    'quotation', 'customer_return', 'supplier_return', 'reservation_move', 'replenishment', 'reopen_day', 'reversal', 'write_off')),
  doc_id uuid, line_id uuid, subject text not null check (length(subject) between 3 and 200),
  fingerprint text, amount numeric(16,2), detail jsonb not null default '{}'::jsonb,
  reason text not null check (length(btrim(reason)) between 3 and 500),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'cancelled', 'used', 'expired')),
  requested_by uuid not null, requested_at timestamptz not null default clock_timestamp(),
  decided_by uuid, decided_at timestamptz, decision_note text check (length(decision_note) <= 500), decision jsonb,
  expires_at timestamptz,
  unique (company_id, id),
  check (decided_by is null or decided_by <> requested_by),   -- maker-checker, for every role including the owner
  check ((status in ('pending', 'cancelled')) or decided_by is not null or status = 'expired'),
  foreign key (company_id, doc_id) references public.trade_docs(company_id, id)
);
create index trade_approvals_queue on public.trade_approvals(unit_id, status, requested_at);
create index trade_approvals_doc on public.trade_approvals(company_id, doc_id);

create table public.trade_requests (
  company_id uuid not null, request_id uuid not null, actor_id uuid not null, command text not null, payload_hash text not null,
  result jsonb not null, created_at timestamptz not null default clock_timestamp(), primary key (company_id, request_id)
);

create table public.trade_day_closes (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null, unit_id uuid not null, site_id uuid not null, business_date date not null,
  status text not null default 'closed' check (status in ('closed', 'reopened')),
  snapshot jsonb not null, cash_expected numeric(16,2) not null, cash_counted numeric(16,2) not null check (cash_counted >= 0),
  variance_reason text, closed_by uuid not null, closed_at timestamptz not null default clock_timestamp(),
  reopened_by uuid, reopened_at timestamptz, reopen_approval_id uuid, reopen_reason text,
  foreign key (company_id, site_id) references public.trade_sites(company_id, id)
);
create unique index trade_day_close_once on public.trade_day_closes(site_id, business_date) where status = 'closed';

-- ------------------------------------------------------------------ helpers
create function private.trade_txt(p jsonb, k text, label text, mn integer default 1, mx integer default 300, req boolean default true) returns text
language plpgsql immutable set search_path = pg_catalog as $$
declare v text := nullif(btrim(coalesce(p ->> k, '')), '');
begin
  if v is null then
    if req then raise exception '% is required.', label using errcode = '22023'; end if;
    return null;
  end if;
  if length(v) not between mn and mx then raise exception '% must be % to % characters.', label, mn, mx using errcode = '22023'; end if;
  return v;
end $$;

create function private.trade_num(p jsonb, k text, label text, mn numeric, mx numeric, req boolean default true) returns numeric
language plpgsql immutable set search_path = pg_catalog as $$
declare t text := nullif(btrim(coalesce(p ->> k, '')), ''); v numeric;
begin
  if t is null then
    if req then raise exception '% is required.', label using errcode = '22023'; end if;
    return null;
  end if;
  if t !~ '^-?[0-9]{1,12}(\.[0-9]{1,8})?$' then raise exception '% must be a number.', label using errcode = '22023'; end if;
  v := t::numeric;
  if v < mn or v > mx then raise exception '% must be between % and %.', label, mn, mx using errcode = '22023'; end if;
  return v;
end $$;

create function private.trade_uid(p jsonb, k text, label text, req boolean default true) returns uuid
language plpgsql immutable set search_path = pg_catalog as $$
declare v text := nullif(btrim(coalesce(p ->> k, '')), '');
begin
  if v is null then
    if req then raise exception 'Choose %.', label using errcode = '22023'; end if;
    return null;
  end if;
  if v !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then raise exception 'Choose a valid %.', label using errcode = '22023'; end if;
  return v::uuid;
end $$;

create function private.trade_date(p jsonb, k text, label text, req boolean default true) returns date
language plpgsql stable set search_path = pg_catalog as $$
declare v text := nullif(btrim(coalesce(p ->> k, '')), '');
begin
  if v is null then
    if req then raise exception '% is required.', label using errcode = '22023'; end if;
    return null;
  end if;
  begin
    if v !~ '^\d{4}-\d{2}-\d{2}$' then raise exception 'bad'; end if;
    return v::date;
  exception when others then raise exception '% must be a real date.', label using errcode = '22023'; end;
end $$;

-- Section codes as staff and customers type them: "OM-2816", "OU 2816" and "2816" are one section.
create function private.trade_norm(p text) returns text language sql immutable set search_path = pg_catalog as $$
  select regexp_replace(regexp_replace(upper(coalesce(p, '')), '[^A-Z0-9]', '', 'g'), '^(OMALCO|OM|OU)(?=[0-9])', '') $$;

create function private.trade_fy(p date) returns integer language sql immutable set search_path = pg_catalog as $$
  select extract(year from (p - interval '3 months'))::integer $$;

create function private.trade_kg(p_kg_per_m numeric, p_length_mm numeric, p_pieces numeric) returns numeric
language sql immutable set search_path = pg_catalog as $$ select round(p_kg_per_m * p_length_mm / 1000 * p_pieces, 3) $$;

-- ------------------------------------------------------------------ who may do what
create function private.trade_role_caps(p_role text) returns text[] language sql immutable set search_path = pg_catalog as $$
  select case p_role
    when 'unit_admin' then array['*']
    when 'director' then array['view','cost','finance_view','audit','export','price_approve','credit_approve','adjust_approve','count_approve','procure_approve',
      'transfer_approve','receipt_approve','return_inspect','reopen_day','reverse']
    when 'inventory_manager' then array['view','receive','receipt_approve','move','transfer','transfer_approve','adjust','adjust_approve','count','count_approve','issue',
      'cut','pick','dispatch','return','return_inspect','damage','replenish','reverse','labels','master','export','close_day']
    when 'warehouse_manager' then array['view','receive','receipt_approve','move','transfer','transfer_approve','adjust','count','count_approve','issue','cut','pick',
      'dispatch','return','return_inspect','damage','replenish','reverse','labels','close_day','order','sell','quote','customer','payment']
    when 'store_supervisor' then array['view','receive','receipt_approve','move','transfer','adjust','count','issue','cut','pick','dispatch','return','damage','replenish','labels','close_day']
    when 'storekeeper' then array['view','receive','move','adjust','count','pick','cut','damage','labels']
    when 'sales_manager' then array['view','quote','order','sell','customer','price','price_approve','payment','return','ai','ai_send','finance_view','cost','reverse','export','close_day','pick']
    when 'sales_executive' then array['view','quote','order','sell','customer','ai','payment']
    when 'counter_sales' then array['view','sell','quote','order','customer','payment','return','pick','labels']
    when 'procurement_manager' then array['view','procure','procure_approve','replenish','supplier','cost','export']
    when 'procurement_executive' then array['view','procure','replenish','supplier']
    when 'finance_manager' then array['view','finance','finance_view','credit_approve','payment','refund','cost','export','audit','reopen_day','reverse']
    when 'accounts_executive' then array['view','finance','finance_view','payment']
    when 'dispatch_executive' then array['view','dispatch','pick']
    when 'quality_inspector' then array['view','receive','return_inspect','damage']
    when 'auditor' then array['view','cost','finance_view','audit','export']
    else '{}'::text[] end $$;

create type private.trade_ctx as (company_id uuid, actor_id uuid, actor_name text, app_role text, super boolean, unit_id uuid, factory boolean, hq boolean);

-- Who is signed in: Omalco staff, or the staff of an active dealer. Everyone else is refused.
create function private.trade_who() returns table (company_id uuid, actor_id uuid, role text, full_name text, dealer_id uuid)
language plpgsql stable security definer set search_path = public, private as $$
begin
  return query select u.company_id, u.id, u.role, coalesce(nullif(btrim(u.full_name), ''), u.username, u.email, 'Employee'), u.dealer_id from public.app_users u
    where u.id = auth.uid() and u.is_active and u.company_id is not null
      and case when u.role in ('dealer_admin', 'dealer_staff') then exists (select 1 from public.dealers d where d.id = u.dealer_id and d.company_id = u.company_id and d.is_active) else u.dealer_id is null end;
  if not found then raise exception 'Not permitted' using errcode = '42501'; end if;
end $$;

-- A dealer's people reach only their own dealer. The dealer's administrator and Omalco's owner and admins act in all of it;
-- everyone else through an active role there. c.super = full control of this dealer, c.hq = Omalco's owner or admin.
create function private.trade_context(p_unit uuid default null) returns private.trade_ctx
language plpgsql stable security definer set search_path = public, private as $$
declare a record; c private.trade_ctx; n integer;
begin
  select * into a from private.trade_who();
  c.company_id := a.company_id; c.actor_id := a.actor_id; c.actor_name := a.full_name; c.app_role := a.role; c.hq := a.role in ('owner', 'admin'); c.super := c.hq or a.role = 'dealer_admin';
  if a.dealer_id is not null then
    select id into c.unit_id from public.trade_units u where u.company_id = a.company_id and u.dealer_id = a.dealer_id and u.is_active;
    if not found then raise exception 'The inventory system of this dealer is not open' using errcode = '42501'; end if;
    if p_unit is not null and p_unit <> c.unit_id then raise exception 'That record belongs to another dealer' using errcode = '42501'; end if;
  elsif p_unit is not null then
    select id into c.unit_id from public.trade_units u where u.company_id = a.company_id and u.id = p_unit and (u.is_active or c.hq);
    if not found then raise exception 'Choose a dealer of this company' using errcode = '42501'; end if;
  else
    select count(*), (array_agg(id order by created_at))[1] into n, c.unit_id from public.trade_units u where u.company_id = a.company_id and u.is_active
      and (c.hq or exists (select 1 from public.trade_staff s where s.unit_id = u.id and s.user_id = a.actor_id and s.is_active));
    if n > 1 then raise exception 'Choose the dealer' using errcode = '22023', hint = 'dealer'; end if;
    if n = 0 and c.hq then raise exception 'Add a dealer first' using errcode = 'P0002'; end if;
  end if;
  if not c.super and not exists (select 1 from public.trade_staff s where s.unit_id = c.unit_id and s.user_id = c.actor_id and s.is_active) then
    raise exception 'You have no role at this dealer yet' using errcode = '42501';
  end if;
  return c;
end $$;

-- Omalco staff who answer a dispute or fill a replenishment request without holding a role at the dealer. They get nothing else.
create function private.trade_factory_context(p_unit uuid default null) returns private.trade_ctx
language plpgsql stable security definer set search_path = public, private as $$
declare a record; c private.trade_ctx;
begin
  select * into a from private.ap_ctx(array['owner', 'admin', 'factory_manager', 'production_manager', 'inventory_manager', 'dispatch_manager', 'sales_manager', 'quality']);
  c.company_id := a.company_id; c.actor_id := a.actor_id; c.actor_name := a.full_name; c.app_role := a.role; c.hq := a.role in ('owner', 'admin'); c.super := c.hq; c.factory := true;
  select id into c.unit_id from public.trade_units u where u.company_id = a.company_id and u.is_active and (p_unit is null or u.id = p_unit) order by u.created_at limit 1;
  if c.unit_id is null then raise exception 'No dealer is set up' using errcode = 'P0002'; end if;
  return c;
end $$;

create function private.trade_can(c private.trade_ctx, p_cap text, p_site uuid default null) returns boolean
language sql stable security definer set search_path = public, private as $$
  select c.super or (coalesce(c.factory, false) and p_cap = 'factory') or exists (select 1 from public.trade_staff s where s.unit_id = c.unit_id and s.user_id = c.actor_id and s.is_active
    and (p_site is null or s.site_id is null or s.site_id = p_site)
    and (private.trade_role_caps(s.role) && array[p_cap, '*'])) $$;

create function private.trade_need(c private.trade_ctx, p_cap text, p_site uuid default null) returns void
language plpgsql stable security definer set search_path = public, private as $$
begin
  if not private.trade_can(c, p_cap, p_site) then
    raise exception 'Your role at this dealer does not allow this%', case when p_site is null then '' else ' at this site' end using errcode = '42501';
  end if;
end $$;

create function private.trade_sites_visible(c private.trade_ctx) returns uuid[]
language sql stable security definer set search_path = public, private as $$
  select coalesce(array_agg(t.id), '{}') from public.trade_sites t where t.company_id = c.company_id and t.unit_id = c.unit_id
    and (c.super or coalesce(c.factory, false) or exists (select 1 from public.trade_staff s where s.unit_id = c.unit_id and s.user_id = c.actor_id and s.is_active and (s.site_id is null or s.site_id = t.id))) $$;

create function private.trade_setting(p_unit uuid, p_key text) returns jsonb
language sql stable security definer set search_path = public, private as $$ select settings -> p_key from public.trade_units where id = p_unit $$;

create function private.trade_site_row(c private.trade_ctx, p_site uuid) returns public.trade_sites
language plpgsql stable security definer set search_path = public, private as $$
declare s public.trade_sites;
begin
  select * into s from public.trade_sites where company_id = c.company_id and unit_id = c.unit_id and id = p_site and is_active;
  if not found then raise exception 'Choose an active site of this dealer' using errcode = '42501'; end if;
  return s;
end $$;

create function private.trade_product_row(c private.trade_ctx, p_id uuid, p_active boolean default true) returns public.trade_products
language plpgsql stable security definer set search_path = public, private as $$
declare v public.trade_products;
begin
  select * into v from public.trade_products where company_id = c.company_id and unit_id = c.unit_id and id = p_id;
  if not found then raise exception 'Choose a product of this dealer' using errcode = '42501'; end if;
  if p_active and not v.is_active then raise exception 'Product % is inactive', v.sku using errcode = '23514'; end if;
  return v;
end $$;

create function private.trade_kg_per_m(v public.trade_products) returns numeric
language sql stable security definer set search_path = public, private as $$
  select case when v.kind = 'profile' then coalesce(v.kg_per_m, (select section_weight_kg_per_m from public.aluminium_profiles where id = v.profile_id)) end $$;

create function private.trade_next_no(p_unit uuid, p_type text, p_day date) returns text
language plpgsql security definer set search_path = public, private as $$
declare v_fy integer := private.trade_fy(p_day); v_n bigint; v_code text; v_tag text;
begin
  insert into public.trade_counters(unit_id, doc_type, fy, last_value) values (p_unit, p_type, v_fy, 1)
    on conflict (unit_id, doc_type, fy) do update set last_value = trade_counters.last_value + 1 returning last_value into v_n;
  select code into v_code from public.trade_units where id = p_unit;
  v_tag := case p_type when 'enquiry' then 'ENQ' when 'quotation' then 'QTN' when 'proforma' then 'PI' when 'order' then 'SO' when 'invoice' then 'I' when 'credit_note' then 'C'
    when 'challan' then 'DC' when 'receipt' then 'GRN' when 'transfer' then 'TRF' when 'replenishment' then 'REQ' when 'requisition' then 'PR' when 'purchase_order' then 'PO'
    when 'issue' then 'ISS' when 'adjustment' then 'ADJ' when 'count' then 'SC' when 'cut' then 'CUT' when 'customer_return' then 'RTN' when 'supplier_return' then 'SRN'
    when 'dispute' then 'DSP' when 'lot' then 'B' else upper(p_type) end;
  -- Tax documents stay within the 16-character GST limit: OUI/26/0000123.
  if p_type in ('invoice', 'credit_note') then return v_code || v_tag || '/' || right(v_fy::text, 2) || '/' || lpad(v_n::text, 6, '0'); end if;
  return v_code || '-' || v_tag || '-' || v_fy || '-' || lpad(v_n::text, 6, '0');
end $$;

create function private.trade_doc_new(c private.trade_ctx, p_type text, p_site uuid, p_status text, p_fields jsonb default '{}'::jsonb) returns public.trade_docs
language plpgsql security definer set search_path = public, private as $$
declare d public.trade_docs; v_day date := private.business_today();
begin
  insert into public.trade_docs(company_id, unit_id, doc_type, doc_no, site_id, to_site_id, customer_id, vendor_id, party_name, party_phone, parent_id, status, doc_date, due_at, valid_until,
    source_kind, source_id, source_ref, data, note, created_by)
  values (c.company_id, c.unit_id, p_type, private.trade_next_no(c.unit_id, p_type, v_day), p_site, (p_fields ->> 'to_site_id')::uuid, (p_fields ->> 'customer_id')::uuid,
    (p_fields ->> 'vendor_id')::uuid, p_fields ->> 'party_name', p_fields ->> 'party_phone', (p_fields ->> 'parent_id')::uuid, p_status, v_day, (p_fields ->> 'due_at')::timestamptz,
    (p_fields ->> 'valid_until')::date, p_fields ->> 'source_kind', (p_fields ->> 'source_id')::uuid, p_fields ->> 'source_ref', coalesce(p_fields -> 'data', '{}'::jsonb), p_fields ->> 'note', c.actor_id)
  returning * into d;
  return d;
end $$;

create function private.trade_doc_row(c private.trade_ctx, p_id uuid, p_type text[], p_lock boolean default true) returns public.trade_docs
language plpgsql security definer set search_path = public, private as $$
declare d public.trade_docs;
begin
  if p_lock then select * into d from public.trade_docs where company_id = c.company_id and unit_id = c.unit_id and id = p_id for update;
  else select * into d from public.trade_docs where company_id = c.company_id and unit_id = c.unit_id and id = p_id; end if;
  if not found or not (d.doc_type = any(p_type)) or not (d.site_id = any(private.trade_sites_visible(c)) or d.to_site_id = any(private.trade_sites_visible(c))) then
    raise exception 'This document is not available to you' using errcode = '42501';
  end if;
  return d;
end $$;

-- ------------------------------------------------------------------ state machine
create function private.trade_transitions() returns table (doc_type text, from_status text, to_status text)
language sql immutable set search_path = pg_catalog as $$
  select t.k, split_part(x, '>', 1), split_part(x, '>', 2) from (values
    ('enquiry', 'received>reading received>clarification received>ready received>approval received>stock_exception received>cancelled reading>received reading>clarification reading>ready reading>approval reading>stock_exception reading>cancelled clarification>reading clarification>received clarification>ready clarification>approval clarification>stock_exception clarification>cancelled approval>ready approval>clarification approval>stock_exception approval>cancelled stock_exception>ready stock_exception>approval stock_exception>clarification stock_exception>cancelled ready>quoted ready>approval ready>clarification ready>stock_exception ready>reading ready>cancelled quoted>converted quoted>reading quoted>lost quoted>cancelled'),
    ('quotation', 'draft>approval draft>approved draft>cancelled approval>approved approval>draft approval>rejected approval>cancelled approved>sent approved>accepted approved>cancelled approved>expired sent>accepted sent>rejected sent>expired sent>cancelled accepted>converted'),
    ('proforma', 'draft>approval draft>approved draft>cancelled approval>approved approval>draft approval>rejected approval>cancelled approved>sent approved>accepted approved>cancelled approved>expired sent>accepted sent>rejected sent>expired sent>cancelled accepted>converted'),
    ('order', 'confirmed>partly_fulfilled confirmed>fulfilled confirmed>cancelled partly_fulfilled>fulfilled partly_fulfilled>cancelled fulfilled>partly_fulfilled partly_fulfilled>confirmed fulfilled>confirmed'),
    ('invoice', 'posted>cancelled'),
    ('credit_note', ''),
    ('challan', 'ready>dispatched ready>cancelled dispatched>delivered'),
    ('receipt', 'expected>verifying expected>cancelled verifying>approval verifying>posted verifying>cancelled approval>posted approval>verifying approval>rejected'),
    ('transfer', 'draft>approval draft>approved draft>cancelled approval>approved approval>draft approval>cancelled approved>in_transit approved>cancelled in_transit>received in_transit>exception exception>received'),
    ('replenishment', 'requested>approved requested>rejected requested>cancelled approved>in_progress approved>cancelled in_progress>partly_received in_progress>received partly_received>received in_progress>cancelled'),
    ('requisition', 'requested>approved requested>rejected requested>cancelled approved>ordered approved>cancelled'),
    ('purchase_order', 'draft>approval draft>cancelled approval>approved approval>draft approval>cancelled approved>sent approved>cancelled sent>partly_received sent>received sent>cancelled partly_received>received partly_received>closed'),
    ('issue', 'posted>reversed'),
    ('adjustment', 'requested>posted requested>rejected requested>cancelled'),
    ('count', 'counting>recount counting>review counting>posted counting>cancelled recount>review recount>cancelled review>posted review>recount review>cancelled'),
    ('cut', 'posted>reversed'),
    ('customer_return', 'received>inspected received>cancelled inspected>closed'),
    ('supplier_return', 'requested>approved requested>rejected requested>cancelled approved>posted posted>closed'),
    ('dispute', 'open>acknowledged acknowledged>responded responded>resolved responded>reopened reopened>responded resolved>closed')
  ) t(k, v) cross join lateral regexp_split_to_table(t.v, ' ') x where x <> '' $$;

create function private.trade_guard_doc() returns trigger language plpgsql set search_path = public, private as $$
begin
  if tg_op = 'DELETE' then raise exception 'Trade documents are never deleted; cancel or reverse them' using errcode = '23514'; end if;
  if row(new.company_id, new.unit_id, new.doc_type, new.doc_no, new.site_id, new.created_by, new.created_at)
    is distinct from row(old.company_id, old.unit_id, old.doc_type, old.doc_no, old.site_id, old.created_by, old.created_at) then
    raise exception 'The identity of % cannot change', old.doc_no using errcode = '23514';
  end if;
  if new.status is distinct from old.status and not exists (select 1 from private.trade_transitions() t
    where t.doc_type = new.doc_type and t.from_status = old.status and t.to_status = new.status) then
    raise exception '% cannot go from % to %', old.doc_no, replace(old.status, '_', ' '), replace(new.status, '_', ' ') using errcode = '23514';
  end if;
  -- Posted commercial and stock documents keep their terms for good.
  if old.posted_at is not null and row(new.customer_id, new.vendor_id, new.party_name, new.doc_date, new.tax_treatment, new.place_of_supply, new.subtotal, new.discount_total,
      new.charges_total, new.taxable, new.cgst, new.sgst, new.igst, new.round_off, new.grand_total, new.posted_at, new.posted_by, new.cost_total)
    is distinct from row(old.customer_id, old.vendor_id, old.party_name, old.doc_date, old.tax_treatment, old.place_of_supply, old.subtotal, old.discount_total,
      old.charges_total, old.taxable, old.cgst, old.sgst, old.igst, old.round_off, old.grand_total, old.posted_at, old.posted_by, old.cost_total) then
    raise exception '% is posted; its terms cannot be edited. Use a reversal or credit note.', old.doc_no using errcode = '23514';
  end if;
  new.updated_at := clock_timestamp();
  return new;
end $$;
create trigger a_trade_guard_doc before update or delete on public.trade_docs for each row execute function private.trade_guard_doc();

create function private.trade_guard_line() returns trigger language plpgsql set search_path = public, private as $$
declare d public.trade_docs;
begin
  select * into d from public.trade_docs where id = coalesce(new.doc_id, old.doc_id);
  if tg_op = 'DELETE' then
    if d.posted_at is not null or d.status not in ('draft', 'received', 'reading', 'clarification', 'expected', 'verifying') then
      raise exception 'Lines of % cannot be removed any more', d.doc_no using errcode = '23514';
    end if;
    return old;
  end if;
  if tg_op = 'UPDATE' then
    if new.doc_id is distinct from old.doc_id then raise exception 'A line cannot move to another document' using errcode = '23514'; end if;
    if d.posted_at is not null and row(new.product_id, new.lot_id, new.length_mm, new.qty, new.kg, new.billed_kg, new.rate, new.rate_basis, new.discount_pct, new.gst_percent, new.taxable, new.tax, new.line_total, new.cost_amount)
      is distinct from row(old.product_id, old.lot_id, old.length_mm, old.qty, old.kg, old.billed_kg, old.rate, old.rate_basis, old.discount_pct, old.gst_percent, old.taxable, old.tax, old.line_total, old.cost_amount) then
      raise exception '% is posted; its lines cannot be edited', d.doc_no using errcode = '23514';
    end if;
  end if;
  new.updated_at := clock_timestamp();
  return new;
end $$;
create trigger a_trade_guard_line before update or delete on public.trade_doc_lines for each row execute function private.trade_guard_line();

-- ------------------------------------------------------------------ stock guards
create function private.trade_open_reserved(p_lot uuid) returns numeric language sql stable security definer set search_path = public, private as $$
  select coalesce(sum(r.qty), 0) from public.trade_reservations r where r.lot_id = p_lot
    and (r.status in ('picked', 'staged') or (r.status = 'active' and (r.expires_at is null or r.expires_at > now()))) $$;

-- Balances change only inside private.trade_post; anything else is refused even for the table owner.
create function private.trade_guard_lot() returns trigger language plpgsql set search_path = public, private as $$
begin
  if tg_op = 'DELETE' then raise exception 'Stock lots are never deleted' using errcode = '23514'; end if;
  if current_setting('extrusionos.trade_posting', true) is distinct from 'on' then
    if tg_op = 'INSERT' then raise exception 'Stock lots are created by a stock posting only' using errcode = '23514'; end if;
    if row(new.qty, new.kg, new.status, new.site_id, new.location_id, new.product_id, new.length_mm, new.transit_doc_id, new.root_lot_id, new.lot_code)
      is distinct from row(old.qty, old.kg, old.status, old.site_id, old.location_id, old.product_id, old.length_mm, old.transit_doc_id, old.root_lot_id, old.lot_code) then
      raise exception 'Stock balances change through stock postings only' using errcode = '23514';
    end if;
  end if;
  new.updated_at := clock_timestamp();
  return new;
end $$;
create trigger a_trade_guard_lot before insert or update or delete on public.trade_lots for each row execute function private.trade_guard_lot();

create function private.trade_check_lot() returns trigger language plpgsql security definer set search_path = public, private as $$
declare l public.trade_lots; a public.stock_ledger_accounts; b private.fs_stock_amount; v_unit text; v_reserved numeric;
begin
  select * into l from public.trade_lots where id = new.id;
  select * into a from public.stock_ledger_accounts where company_id = l.company_id and material_kind = 'trade_stock' and material_id = l.id;
  if not found then raise exception 'Lot % has no ledger account', l.lot_code using errcode = '23514'; end if;
  b := private.fs_stock_custody_balance(a, null);
  select kind into v_unit from public.trade_products where id = l.product_id;
  if (v_unit = 'profile' and (b.kg is distinct from l.kg or b.pieces is distinct from trunc(l.qty)::bigint)) or (v_unit <> 'profile' and b.kg is distinct from l.qty) then
    raise exception 'Lot % differs from its ledger (% / % against % / %)', l.lot_code, l.qty, l.kg, b.pieces, b.kg using errcode = '23514';
  end if;
  v_reserved := private.trade_open_reserved(l.id);
  if v_reserved > l.qty then raise exception 'Lot % has % reserved but only % in stock', l.lot_code, v_reserved, l.qty using errcode = '23514'; end if;
  return null;
end $$;
create constraint trigger zz_trade_lot_ledger after insert or update of qty, kg on public.trade_lots deferrable initially deferred
  for each row execute function private.trade_check_lot();

create function private.trade_guard_reservation() returns trigger language plpgsql security definer set search_path = public, private as $$
declare l public.trade_lots;
begin
  if tg_op = 'DELETE' then raise exception 'Reservations are released, never deleted' using errcode = '23514'; end if;
  select * into l from public.trade_lots where id = new.lot_id for update;
  if new.status in ('active', 'picked', 'staged') and (tg_op = 'INSERT' or new.qty > old.qty or old.status in ('consumed', 'released')) then
    if l.status <> 'available' then raise exception 'Lot % is % and cannot be reserved', l.lot_code, replace(l.status, '_', ' ') using errcode = '23514'; end if;
    if private.trade_open_reserved(l.id) - (case when tg_op = 'UPDATE' and old.status in ('active', 'picked', 'staged') then old.qty else 0 end) + new.qty > l.qty then
      raise exception 'Only % of lot % is free', l.qty - private.trade_open_reserved(l.id), l.lot_code using errcode = '23514';
    end if;
  end if;
  new.updated_at := clock_timestamp();
  return new;
end $$;
create trigger a_trade_guard_reservation before insert or update or delete on public.trade_reservations for each row execute function private.trade_guard_reservation();

create trigger trade_movements_immutable before update or delete on public.trade_movements for each row execute function private.fs_guard_append_only();
create trigger trade_lot_links_immutable before update or delete on public.trade_lot_links for each row execute function private.fs_guard_append_only();
create trigger trade_requests_immutable before update or delete on public.trade_requests for each row execute function private.fs_guard_append_only();

create function private.trade_guard_approval() returns trigger language plpgsql set search_path = public, private as $$
begin
  if tg_op = 'DELETE' then raise exception 'Approvals are never deleted' using errcode = '23514'; end if;
  if row(new.kind, new.doc_id, new.line_id, new.fingerprint, new.amount, new.detail, new.reason, new.requested_by, new.requested_at, new.subject)
    is distinct from row(old.kind, old.doc_id, old.line_id, old.fingerprint, old.amount, old.detail, old.reason, old.requested_by, old.requested_at, old.subject)
    or (old.status <> new.status and not (old.status = 'pending' or (old.status = 'approved' and new.status in ('used', 'expired'))))
    or (old.decided_by is not null and new.decided_by is distinct from old.decided_by) then
    raise exception 'A recorded approval cannot be rewritten' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger a_trade_guard_approval before update or delete on public.trade_approvals for each row execute function private.trade_guard_approval();

-- Trade stock joins the ledger reconciliation the rest of the plant already uses.
do $$
declare v_def text := pg_get_viewdef('private.fs_stock_sources'::regclass, true);
begin
  execute 'create or replace view private.fs_stock_sources as ' || rtrim(btrim(v_def), ';') || '
union all
 select l.company_id, l.id, ''trade_stock''::text as kind, l.lot_code as label, case when p.kind = ''profile'' then ''kg''::text else p.uom end as unit,
    case when p.kind = ''profile'' then l.kg else l.qty end as quantity, case when p.kind = ''profile'' then l.qty::integer else 0 end as pieces,
    jsonb_build_object(''site_id'', l.site_id, ''location'', (select t.code from public.trade_locations t where t.id = l.location_id), ''owner_type'', ''company'') as placement, l.id as document_id
   from public.trade_lots l join public.trade_products p on p.id = l.product_id';
end $$;

-- Ledger events, notifications and record links may name a dealer document as their source.
insert into public.entity_types(type_key, table_name, display_label, page_url_pattern) values ('trade_doc', 'trade_docs', 'Dealer document', '/ims/documents/{id}');

-- ------------------------------------------------------------------ history and access
do $$
declare t text;
begin
  foreach t in array array['trade_legal_entities','trade_units','trade_customers','trade_vendors','trade_sites','trade_staff','trade_products','trade_product_aliases','trade_locations','trade_docs','trade_doc_lines',
    'trade_lots','trade_reservations','trade_approvals','trade_day_closes'] loop
    execute format('create trigger zz_trade_history after insert or update or delete on public.%I for each row execute function private.audit_row_change(''trade'')', t);
  end loop;
  foreach t in array array['trade_legal_entities','trade_units','trade_customers','trade_vendors','trade_sites','trade_staff','trade_products','trade_product_aliases','trade_locations','trade_qr_tokens','trade_counters',
    'trade_docs','trade_doc_lines','trade_lots','trade_lot_links','trade_reservations','trade_movements','trade_cost_layers','trade_approvals','trade_requests','trade_day_closes'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', t);
  end loop;
end $$;

-- A dealer's site cannot also be an Omalco retail counter: its stock would then exist in two places.
create function private.trade_guard_retail_site() returns trigger language plpgsql security definer set search_path = public, private as $$
begin
  if tg_table_name = 'inventory_retail_sites' and exists (select 1 from public.trade_sites s where s.id = (to_jsonb(new) ->> 'branch_id')::uuid) then
    raise exception 'This site belongs to a dealer; its stock is kept there' using errcode = '23514';
  elsif tg_table_name = 'trade_sites' and exists (select 1 from public.inventory_retail_sites r where r.branch_id = (to_jsonb(new) ->> 'id')::uuid) then
    raise exception 'Remove the Omalco retail counter designation of this site first' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger a_trade_guard_retail before insert on public.inventory_retail_sites for each row execute function private.trade_guard_retail_site();
create trigger a_trade_guard_retail before insert on public.trade_sites for each row execute function private.trade_guard_retail_site();

do $$
declare f record;
begin
  for f in select p.oid::regprocedure sig from pg_proc p where p.pronamespace = 'private'::regnamespace and p.proname like 'trade\_%' loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', f.sig);
  end loop;
end $$;
commit;
