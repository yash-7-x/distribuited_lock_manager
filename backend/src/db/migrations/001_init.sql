CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS products (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sku TEXT NOT NULL,
  name TEXT NOT NULL,
  stock INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT products_sku_unique UNIQUE (sku),
  CONSTRAINT products_stock_non_negative CHECK (stock >= 0),
  CONSTRAINT products_sku_format CHECK (sku ~ '^[A-Z0-9_-]{2,32}$'),
  CONSTRAINT products_name_present CHECK (char_length(name) BETWEEN 1 AND 120)
);

CREATE TABLE IF NOT EXISTS resource_fencing_tokens (
  resource_id TEXT PRIMARY KEY,
  current_token BIGINT NOT NULL DEFAULT 0,
  highest_accepted_token BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT fencing_current_non_negative CHECK (current_token >= 0),
  CONSTRAINT fencing_accepted_non_negative CHECK (highest_accepted_token >= 0),
  CONSTRAINT fencing_accepted_lte_issued CHECK (highest_accepted_token <= current_token)
);

CREATE TABLE IF NOT EXISTS purchases (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  quantity INTEGER NOT NULL,
  request_id TEXT NOT NULL,
  fencing_token BIGINT,
  mode TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT purchases_quantity_positive CHECK (quantity > 0),
  CONSTRAINT purchases_mode_valid CHECK (mode IN ('unsafe', 'protected')),
  CONSTRAINT purchases_status_valid CHECK (status IN ('SUCCESS', 'FAILED', 'REJECTED_FENCING', 'REJECTED_STOCK')),
  CONSTRAINT purchases_request_mode_unique UNIQUE (request_id, mode)
);

CREATE INDEX IF NOT EXISTS purchases_product_id_idx ON purchases (product_id);
CREATE INDEX IF NOT EXISTS purchases_created_at_idx ON purchases (created_at DESC);
CREATE INDEX IF NOT EXISTS purchases_status_idx ON purchases (status);

CREATE TABLE IF NOT EXISTS operation_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  type TEXT NOT NULL,
  resource_id TEXT,
  worker_id TEXT,
  message TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT operation_events_type_present CHECK (char_length(type) BETWEEN 1 AND 64)
);

CREATE INDEX IF NOT EXISTS operation_events_created_at_idx ON operation_events (created_at DESC);
CREATE INDEX IF NOT EXISTS operation_events_type_idx ON operation_events (type);
CREATE INDEX IF NOT EXISTS operation_events_resource_id_idx ON operation_events (resource_id);

CREATE TABLE IF NOT EXISTS schema_migrations (
  id TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
