ALTER TABLE concordium_vtu_orders
  ADD COLUMN IF NOT EXISTS service_details_json JSONB NOT NULL DEFAULT '{}'::jsonb;
