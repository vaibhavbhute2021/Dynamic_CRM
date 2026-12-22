-- script: 006_phase3_orders_inventory.sql
-- Phase 3: Products, Price Books, Quotes, Invoices, Payments, GST,
-- Warehouses, Suppliers, Append-Only Stock Ledger, POs, Receipts, and Reorder Rules.

BEGIN;

CREATE TABLE products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  sku text NOT NULL,
  name text NOT NULL,
  description text,
  kind order_line_kind NOT NULL DEFAULT 'service',
  hsn_sac_code text,
  tax_rate_bps integer NOT NULL DEFAULT 1800 CHECK (tax_rate_bps BETWEEN 0 AND 10000),
  unit_of_measure text NOT NULL DEFAULT 'unit',
  track_inventory boolean NOT NULL DEFAULT false,
  tracking_mode text NOT NULL DEFAULT 'none' CHECK (tracking_mode IN ('none', 'batch', 'serial')),
  default_unit_price_minor bigint NOT NULL DEFAULT 0 CHECK (default_unit_price_minor >= 0),
  currency_code char(3) NOT NULL DEFAULT 'INR',
  avg_cost_minor bigint NOT NULL DEFAULT 0 CHECK (avg_cost_minor >= 0),
  active boolean NOT NULL DEFAULT true,
  custom_attributes jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE UNIQUE INDEX products_sku_uniq ON products (tenant_id, sku) WHERE deleted_at IS NULL;

CREATE TABLE price_books (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  name text NOT NULL,
  currency_code char(3) NOT NULL,
  is_default boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE price_book_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  price_book_id uuid NOT NULL REFERENCES price_books (id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES products (id) ON DELETE CASCADE,
  unit_price_minor bigint NOT NULL CHECK (unit_price_minor >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT price_book_entries_uniq UNIQUE (tenant_id, price_book_id, product_id)
);

CREATE TABLE crm_quotes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  customer_id uuid NOT NULL REFERENCES crm_customers (id) ON DELETE RESTRICT,
  opportunity_id uuid REFERENCES crm_opportunities (id) ON DELETE SET NULL,
  quote_number text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sent', 'accepted', 'rejected', 'expired', 'converted')),
  currency_code char(3) NOT NULL,
  exchange_rate_micros bigint NOT NULL DEFAULT 1000000 CHECK (exchange_rate_micros > 0),
  place_of_supply_state char(2),
  discount_type text NOT NULL DEFAULT 'none' CHECK (discount_type IN ('none', 'percent_bps', 'fixed_minor')),
  discount_value bigint NOT NULL DEFAULT 0 CHECK (discount_value >= 0),
  subtotal_minor bigint NOT NULL DEFAULT 0,
  tax_total_minor bigint NOT NULL DEFAULT 0,
  grand_total_minor bigint NOT NULL DEFAULT 0,
  valid_until date,
  custom_attributes jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT crm_quotes_number_uniq UNIQUE (tenant_id, quote_number)
);

CREATE TABLE crm_quote_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  quote_id uuid NOT NULL REFERENCES crm_quotes (id) ON DELETE CASCADE,
  product_id uuid REFERENCES products (id) ON DELETE SET NULL,
  description text NOT NULL,
  hsn_sac_code text,
  quantity numeric(18, 4) NOT NULL CHECK (quantity > 0),
  unit_price_minor bigint NOT NULL CHECK (unit_price_minor >= 0),
  line_discount_minor bigint NOT NULL DEFAULT 0 CHECK (line_discount_minor >= 0),
  tax_rate_bps integer NOT NULL DEFAULT 0 CHECK (tax_rate_bps BETWEEN 0 AND 10000),
  cgst_minor bigint NOT NULL DEFAULT 0,
  sgst_minor bigint NOT NULL DEFAULT 0,
  igst_minor bigint NOT NULL DEFAULT 0,
  line_total_minor bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE crm_orders
  ADD COLUMN IF NOT EXISTS quote_id uuid REFERENCES crm_quotes (id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS exchange_rate_micros bigint NOT NULL DEFAULT 1000000,
  ADD COLUMN IF NOT EXISTS place_of_supply_state char(2),
  ADD COLUMN IF NOT EXISTS discount_minor bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS subtotal_minor bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS tax_total_minor bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS grand_total_minor bigint NOT NULL DEFAULT 0;

ALTER TABLE crm_order_lines
  ADD COLUMN IF NOT EXISTS product_id uuid REFERENCES products (id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS tax_rate_bps integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS line_discount_minor bigint NOT NULL DEFAULT 0;

CREATE TABLE crm_invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  customer_id uuid NOT NULL REFERENCES crm_customers (id) ON DELETE RESTRICT,
  order_id uuid REFERENCES crm_orders (id) ON DELETE SET NULL,
  invoice_number text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'issued', 'partially_paid', 'paid', 'void')),
  issue_date date NOT NULL DEFAULT CURRENT_DATE,
  due_date date NOT NULL DEFAULT CURRENT_DATE,
  currency_code char(3) NOT NULL,
  exchange_rate_micros bigint NOT NULL DEFAULT 1000000 CHECK (exchange_rate_micros > 0),
  seller_gstin text,
  seller_state_code char(2),
  buyer_gstin text,
  place_of_supply_state char(2),
  subtotal_minor bigint NOT NULL DEFAULT 0,
  discount_total_minor bigint NOT NULL DEFAULT 0,
  cgst_total_minor bigint NOT NULL DEFAULT 0,
  sgst_total_minor bigint NOT NULL DEFAULT 0,
  igst_total_minor bigint NOT NULL DEFAULT 0,
  rounding_minor bigint NOT NULL DEFAULT 0,
  grand_total_minor bigint NOT NULL DEFAULT 0,
  amount_paid_minor bigint NOT NULL DEFAULT 0 CHECK (amount_paid_minor >= 0),
  custom_attributes jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT crm_invoices_num_uniq UNIQUE (tenant_id, invoice_number)
);

CREATE TABLE crm_invoice_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  invoice_id uuid NOT NULL REFERENCES crm_invoices (id) ON DELETE CASCADE,
  product_id uuid REFERENCES products (id) ON DELETE SET NULL,
  description text NOT NULL,
  hsn_sac_code text,
  quantity numeric(18, 4) NOT NULL CHECK (quantity > 0),
  unit_price_minor bigint NOT NULL CHECK (unit_price_minor >= 0),
  taxable_value_minor bigint NOT NULL CHECK (taxable_value_minor >= 0),
  tax_rate_bps integer NOT NULL CHECK (tax_rate_bps BETWEEN 0 AND 10000),
  cgst_minor bigint NOT NULL DEFAULT 0,
  sgst_minor bigint NOT NULL DEFAULT 0,
  igst_minor bigint NOT NULL DEFAULT 0,
  line_total_minor bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE invoice_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  invoice_id uuid NOT NULL REFERENCES crm_invoices (id) ON DELETE RESTRICT,
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  method text NOT NULL CHECK (method IN ('bank_transfer', 'upi', 'cheque', 'cash', 'other')),
  reference text,
  paid_on date NOT NULL DEFAULT CURRENT_DATE,
  recorded_by uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE warehouses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  code text NOT NULL,
  name text NOT NULL,
  state_code char(2),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT warehouses_code_uniq UNIQUE (tenant_id, code)
);

CREATE TABLE warehouse_locations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  warehouse_id uuid NOT NULL REFERENCES warehouses (id) ON DELETE CASCADE,
  code text NOT NULL,
  name text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT warehouse_locations_code_uniq UNIQUE (tenant_id, warehouse_id, code)
);

CREATE TABLE suppliers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  name text NOT NULL,
  email citext,
  phone text,
  gstin text,
  state_code char(2),
  custom_attributes jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE TABLE stock_levels (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  product_id uuid NOT NULL REFERENCES products (id) ON DELETE RESTRICT,
  warehouse_id uuid NOT NULL REFERENCES warehouses (id) ON DELETE RESTRICT,
  location_id uuid NOT NULL REFERENCES warehouse_locations (id) ON DELETE RESTRICT,
  on_hand numeric(18, 4) NOT NULL DEFAULT 0,
  reserved numeric(18, 4) NOT NULL DEFAULT 0 CHECK (reserved >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT stock_levels_uniq UNIQUE (tenant_id, product_id, location_id)
);

CREATE TABLE stock_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  product_id uuid NOT NULL REFERENCES products (id) ON DELETE RESTRICT,
  warehouse_id uuid NOT NULL REFERENCES warehouses (id) ON DELETE RESTRICT,
  location_id uuid NOT NULL REFERENCES warehouse_locations (id) ON DELETE RESTRICT,
  qty_delta numeric(18, 4) NOT NULL CHECK (qty_delta <> 0),
  unit_cost_minor bigint NOT NULL DEFAULT 0 CHECK (unit_cost_minor >= 0),
  reason text NOT NULL CHECK (reason IN ('goods_receipt', 'sales_issue', 'transfer_out', 'transfer_in', 'adjustment', 'stock_count', 'reversal')),
  source_entity text NOT NULL,
  source_id uuid NOT NULL,
  batch_or_serial text,
  actor_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE purchase_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  supplier_id uuid NOT NULL REFERENCES suppliers (id) ON DELETE RESTRICT,
  warehouse_id uuid NOT NULL REFERENCES warehouses (id) ON DELETE RESTRICT,
  po_number text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'ordered', 'partially_received', 'received', 'cancelled')),
  currency_code char(3) NOT NULL DEFAULT 'INR',
  total_minor bigint NOT NULL DEFAULT 0,
  created_by uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT purchase_orders_num_uniq UNIQUE (tenant_id, po_number)
);

CREATE TABLE purchase_order_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  purchase_order_id uuid NOT NULL REFERENCES purchase_orders (id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES products (id) ON DELETE RESTRICT,
  qty_ordered numeric(18, 4) NOT NULL CHECK (qty_ordered > 0),
  qty_received numeric(18, 4) NOT NULL DEFAULT 0 CHECK (qty_received >= 0),
  unit_cost_minor bigint NOT NULL CHECK (unit_cost_minor >= 0)
);

CREATE TABLE goods_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  purchase_order_id uuid NOT NULL REFERENCES purchase_orders (id) ON DELETE RESTRICT,
  receipt_number text NOT NULL,
  received_by uuid REFERENCES users (id) ON DELETE SET NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT goods_receipts_num_uniq UNIQUE (tenant_id, receipt_number)
);

CREATE TABLE goods_receipt_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  goods_receipt_id uuid NOT NULL REFERENCES goods_receipts (id) ON DELETE CASCADE,
  purchase_order_line_id uuid NOT NULL REFERENCES purchase_order_lines (id) ON DELETE RESTRICT,
  location_id uuid NOT NULL REFERENCES warehouse_locations (id) ON DELETE RESTRICT,
  qty_received numeric(18, 4) NOT NULL CHECK (qty_received > 0),
  unit_cost_minor bigint NOT NULL CHECK (unit_cost_minor >= 0)
);

CREATE TABLE stock_reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  order_line_id uuid NOT NULL REFERENCES crm_order_lines (id) ON DELETE RESTRICT,
  product_id uuid NOT NULL REFERENCES products (id) ON DELETE RESTRICT,
  location_id uuid NOT NULL REFERENCES warehouse_locations (id) ON DELETE RESTRICT,
  qty_reserved numeric(18, 4) NOT NULL CHECK (qty_reserved > 0),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'fulfilled', 'released')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE stock_transfers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  product_id uuid NOT NULL REFERENCES products (id) ON DELETE RESTRICT,
  from_location_id uuid NOT NULL REFERENCES warehouse_locations (id) ON DELETE RESTRICT,
  to_location_id uuid NOT NULL REFERENCES warehouse_locations (id) ON DELETE RESTRICT,
  qty numeric(18, 4) NOT NULL CHECK (qty > 0),
  status text NOT NULL DEFAULT 'completed' CHECK (status IN ('draft', 'completed', 'cancelled')),
  actor_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE stock_adjustments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  product_id uuid NOT NULL REFERENCES products (id) ON DELETE RESTRICT,
  location_id uuid NOT NULL REFERENCES warehouse_locations (id) ON DELETE RESTRICT,
  qty_delta numeric(18, 4) NOT NULL CHECK (qty_delta <> 0),
  reason_note text NOT NULL,
  actor_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE stock_counts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  warehouse_id uuid NOT NULL REFERENCES warehouses (id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'posted', 'cancelled')),
  created_by uuid REFERENCES users (id) ON DELETE SET NULL,
  posted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE reorder_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  product_id uuid NOT NULL REFERENCES products (id) ON DELETE CASCADE,
  warehouse_id uuid NOT NULL REFERENCES warehouses (id) ON DELETE CASCADE,
  reorder_point numeric(18, 4) NOT NULL CHECK (reorder_point >= 0),
  reorder_qty numeric(18, 4) NOT NULL CHECK (reorder_qty > 0),
  active boolean NOT NULL DEFAULT true,
  CONSTRAINT reorder_rules_uniq UNIQUE (tenant_id, product_id, warehouse_id)
);

ALTER TABLE alert_incidents
  ADD COLUMN IF NOT EXISTS product_id uuid REFERENCES products (id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS warehouse_id uuid REFERENCES warehouses (id) ON DELETE RESTRICT;

CREATE UNIQUE INDEX alert_incidents_open_low_stock
  ON alert_incidents (tenant_id, product_id, warehouse_id)
  WHERE status <> 'resolved' AND source = 'low_stock';

-- Indexes leading with tenant_id
CREATE INDEX products_tenant_idx ON products (tenant_id) WHERE deleted_at IS NULL;
CREATE INDEX crm_quotes_tenant_cust_idx ON crm_quotes (tenant_id, customer_id) WHERE deleted_at IS NULL;
CREATE INDEX crm_invoices_tenant_cust_idx ON crm_invoices (tenant_id, customer_id);
CREATE INDEX stock_levels_tenant_prod_idx ON stock_levels (tenant_id, product_id);
CREATE INDEX stock_movements_tenant_prod_idx ON stock_movements (tenant_id, product_id, created_at DESC);
CREATE INDEX stock_reservations_tenant_line_idx ON stock_reservations (tenant_id, order_line_id) WHERE status = 'active';
CREATE INDEX purchase_orders_tenant_idx ON purchase_orders (tenant_id, status);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['products', 'price_books', 'price_book_entries', 'crm_quotes', 'crm_invoices', 'warehouses', 'suppliers', 'stock_levels', 'purchase_orders', 'stock_reservations']
  LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION set_updated_at()', t || '_set_updated_at', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY[
    'products', 'price_books', 'price_book_entries', 'crm_quotes', 'crm_quote_lines',
    'crm_invoices', 'crm_invoice_lines', 'invoice_payments', 'warehouses', 'warehouse_locations',
    'suppliers', 'stock_levels', 'stock_movements', 'purchase_orders', 'purchase_order_lines',
    'goods_receipts', 'goods_receipt_lines', 'stock_reservations', 'stock_transfers',
    'stock_adjustments', 'stock_counts', 'reorder_rules'
  ]
  LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION reject_tenant_id_change()', t || '_reject_tenant_change', t);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (current_setting(''app.tenant_id'', true) IS NOT NULL AND tenant_id = current_setting(''app.tenant_id'', true)::uuid) WITH CHECK (current_setting(''app.tenant_id'', true) IS NOT NULL AND tenant_id = current_setting(''app.tenant_id'', true)::uuid)', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE, DELETE ON
  products, price_books, price_book_entries, crm_quotes, crm_quote_lines,
  crm_invoices, crm_invoice_lines, invoice_payments, warehouses, warehouse_locations,
  suppliers, stock_levels, stock_movements, purchase_orders, purchase_order_lines,
  goods_receipts, goods_receipt_lines, stock_reservations, stock_transfers,
  stock_adjustments, stock_counts, reorder_rules
  TO dynamic_crm_runtime;

REVOKE UPDATE, DELETE ON stock_movements FROM dynamic_crm_runtime;

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename IN (
    'products', 'price_books', 'price_book_entries', 'crm_quotes', 'crm_quote_lines',
    'crm_invoices', 'crm_invoice_lines', 'invoice_payments', 'warehouses', 'warehouse_locations',
    'suppliers', 'stock_levels', 'stock_movements', 'purchase_orders', 'purchase_order_lines',
    'goods_receipts', 'goods_receipt_lines', 'stock_reservations', 'stock_transfers',
    'stock_adjustments', 'stock_counts', 'reorder_rules'
  )
  LOOP
    EXECUTE format('ALTER TABLE public.%I OWNER TO dynamic_crm_migrator', r.tablename);
  END LOOP;
END $$;

INSERT INTO schema_migrations (filename) VALUES ('006_phase3_orders_inventory.sql');
COMMIT;
