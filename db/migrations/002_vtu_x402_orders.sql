CREATE TABLE IF NOT EXISTS vtu_orders (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  service_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  recipient TEXT NOT NULL,
  amount_ngn INTEGER NOT NULL,
  amount_micro_ccd BIGINT NOT NULL,
  payment_status TEXT NOT NULL DEFAULT 'PAYMENT_REQUIRED'
    CHECK (payment_status IN ('PAYMENT_REQUIRED', 'SETTLED', 'FAILED')),
  fulfillment_status TEXT NOT NULL DEFAULT 'PENDING'
    CHECK (fulfillment_status IN ('PENDING', 'FULFILLED', 'FAILED')),
  tx_hash TEXT,
  vtpass_request_id TEXT,
  vtpass_response_json JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_vtu_orders_user_id ON vtu_orders(user_id);
CREATE INDEX IF NOT EXISTS idx_vtu_orders_agent_id ON vtu_orders(agent_id);
