CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  concordium_identity_status TEXT NOT NULL DEFAULT 'UNVERIFIED'
    CHECK (concordium_identity_status IN ('UNVERIFIED', 'IDENTITY_PENDING', 'VERIFIED')),
  concordium_account TEXT UNIQUE,
  identity_proof_digest TEXT,
  verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS identity_challenges (
  challenge TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  concordium_account TEXT NOT NULL,
  statement_json JSONB NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  purpose TEXT NOT NULL DEFAULT 'general',
  concordium_registry_token TEXT UNIQUE,
  agent_card_url TEXT NOT NULL,
  verification_status TEXT NOT NULL DEFAULT 'REGISTRATION_PENDING'
    CHECK (verification_status IN (
      'UNVERIFIED',
      'IDENTITY_PENDING',
      'REGISTRATION_PENDING',
      'REGISTRY_PENDING',
      'ACTIVE',
      'SUSPENDED',
      'REVOKED'
    )),
  registry_status TEXT NOT NULL DEFAULT 'PENDING',
  owner_verified BOOLEAN NOT NULL DEFAULT FALSE,
  permissions_json JSONB NOT NULL DEFAULT '{"maxAmountNgn": 10000, "allowedCapabilities": ["airtime_recharge", "bill_payments", "gift_cards", "token_swaps", "send_payments", "receive_payments", "agent_to_agent", "sponsored_transactions", "external_commerce"]}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS agent_verification_events (
  id TEXT PRIMARY KEY,
  agent_id TEXT REFERENCES agents(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  transaction_hash TEXT,
  verification_result JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_agents_user_id ON agents(user_id);
CREATE INDEX IF NOT EXISTS idx_verification_events_agent_id ON agent_verification_events(agent_id);
CREATE INDEX IF NOT EXISTS idx_verification_events_user_id ON agent_verification_events(user_id);
