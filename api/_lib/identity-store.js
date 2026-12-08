import crypto from "node:crypto";
import { Pool } from "pg";

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS concordium_users (
  id TEXT PRIMARY KEY,
  concordium_identity_status TEXT NOT NULL DEFAULT 'UNVERIFIED',
  concordium_account TEXT UNIQUE,
  identity_proof_digest TEXT,
  verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS concordium_identity_challenges (
  challenge TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES concordium_users(id) ON DELETE CASCADE,
  concordium_account TEXT NOT NULL,
  statement_json JSONB NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS concordium_chat_auth_challenges (
  nonce TEXT PRIMARY KEY,
  account_address TEXT NOT NULL,
  message TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS concordium_chat_sessions (
  token_hash TEXT PRIMARY KEY,
  account_address TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS concordium_mcp_oauth_clients (
  client_id TEXT PRIMARY KEY,
  client_name TEXT NOT NULL,
  redirect_uris_json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS concordium_mcp_oauth_requests (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  client_name TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  scope TEXT NOT NULL,
  resource TEXT NOT NULL,
  state TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  account_address TEXT,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS concordium_mcp_oauth_codes (
  code_hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  account_address TEXT NOT NULL,
  scope TEXT NOT NULL,
  resource TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS concordium_mcp_oauth_tokens (
  access_token_hash TEXT PRIMARY KEY,
  refresh_token_hash TEXT UNIQUE NOT NULL,
  client_id TEXT NOT NULL,
  account_address TEXT NOT NULL,
  scope TEXT NOT NULL,
  resource TEXT NOT NULL,
  access_expires_at TIMESTAMPTZ NOT NULL,
  refresh_expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS concordium_chat_rate_limits (
  account_address TEXT NOT NULL,
  window_start TIMESTAMPTZ NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (account_address, window_start)
);
CREATE TABLE IF NOT EXISTS concordium_chat_conversations (
  id TEXT PRIMARY KEY,
  account_address TEXT NOT NULL,
  title TEXT NOT NULL,
  messages_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS concordium_chat_conversations_owner_updated_idx
  ON concordium_chat_conversations (account_address, updated_at DESC);
CREATE TABLE IF NOT EXISTS concordium_agents (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES concordium_users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  purpose TEXT NOT NULL DEFAULT 'general',
  concordium_registry_token TEXT UNIQUE,
  agent_card_url TEXT NOT NULL,
  verification_status TEXT NOT NULL DEFAULT 'REGISTRATION_PENDING',
  registry_status TEXT NOT NULL DEFAULT 'PENDING',
  owner_verified BOOLEAN NOT NULL DEFAULT FALSE,
  permissions_json JSONB NOT NULL DEFAULT '{"maxAmountNgn": 10000, "allowedCapabilities": ["airtime_recharge", "bill_payments", "gift_cards", "token_swaps", "send_payments", "receive_payments", "agent_to_agent", "sponsored_transactions", "external_commerce"]}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS concordium_verification_events (
  id TEXT PRIMARY KEY,
  agent_id TEXT,
  user_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  transaction_hash TEXT,
  verification_result JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS concordium_vtu_orders (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES concordium_users(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES concordium_agents(id) ON DELETE CASCADE,
  service_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  recipient TEXT NOT NULL,
  amount_ngn INTEGER NOT NULL,
  amount_micro_ccd BIGINT NOT NULL,
  payment_status TEXT NOT NULL DEFAULT 'PAYMENT_REQUIRED',
  fulfillment_status TEXT NOT NULL DEFAULT 'PENDING',
  tx_hash TEXT,
  vtpass_request_id TEXT,
  vtpass_response_json JSONB,
  service_details_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE concordium_vtu_orders ADD COLUMN IF NOT EXISTS service_details_json JSONB NOT NULL DEFAULT '{}'::jsonb;
`;

export function createInMemoryStore() {
  const users = new Map();
  const challenges = new Map();
  const chatAuthChallenges = new Map();
  const chatSessions = new Map();
  const mcpOAuthClients = new Map();
  const mcpOAuthRequests = new Map();
  const mcpOAuthCodes = new Map();
  const mcpOAuthTokens = new Map();
  const chatRateLimits = new Map();
  const chatConversations = new Map();
  const agents = new Map();
  const events = [];
  const orders = new Map();

  return {
    kind: "memory",
    async ensureSchema() {},
    async getUserById(id) {
      return users.get(id) || null;
    },
    async getUserByAccount(account) {
      for (const user of users.values()) {
        if (user.concordium_account === account) return user;
      }
      return null;
    },
    async upsertUser(user) {
      const existing = users.get(user.id);
      const now = new Date().toISOString();
      const record = {
        id: user.id,
        concordium_identity_status: user.concordium_identity_status ?? existing?.concordium_identity_status ?? "UNVERIFIED",
        concordium_account: user.concordium_account !== undefined ? user.concordium_account : (existing?.concordium_account ?? null),
        identity_proof_digest: user.identity_proof_digest !== undefined ? user.identity_proof_digest : (existing?.identity_proof_digest ?? null),
        verified_at: user.verified_at !== undefined ? user.verified_at : (existing?.verified_at ?? null),
        created_at: existing?.created_at ?? now,
        updated_at: now,
      };
      users.set(record.id, record);
      return record;
    },
    async createChallenge({ challenge, userId, concordiumAccount, statement, expiresAt }) {
      const record = {
        challenge,
        user_id: userId,
        concordium_account: concordiumAccount,
        statement_json: statement,
        expires_at: expiresAt,
        consumed_at: null,
        created_at: new Date().toISOString(),
      };
      challenges.set(challenge, record);
      return record;
    },
    async consumeChallenge(challenge) {
      const record = challenges.get(challenge);
      if (!record || record.consumed_at) return null;
      if (new Date(record.expires_at).getTime() <= Date.now()) return null;
      record.consumed_at = new Date().toISOString();
      return record;
    },
    async createChatAuthChallenge({ nonce, accountAddress, message, expiresAt }) {
      const record = {
        nonce,
        account_address: accountAddress,
        message,
        expires_at: expiresAt,
        consumed_at: null,
        created_at: new Date().toISOString(),
      };
      chatAuthChallenges.set(nonce, record);
      return record;
    },
    async consumeChatAuthChallenge({ nonce, accountAddress }) {
      const record = chatAuthChallenges.get(nonce);
      if (
        !record ||
        record.consumed_at ||
        record.account_address !== accountAddress ||
        new Date(record.expires_at).getTime() <= Date.now()
      ) return null;
      record.consumed_at = new Date().toISOString();
      return record;
    },
    async createChatSession({ tokenHash, accountAddress, expiresAt }) {
      const record = {
        token_hash: tokenHash,
        account_address: accountAddress,
        expires_at: expiresAt,
        revoked_at: null,
        created_at: new Date().toISOString(),
      };
      chatSessions.set(tokenHash, record);
      return record;
    },
    async getChatSessionByTokenHash(tokenHash) {
      const record = chatSessions.get(tokenHash);
      if (!record || record.revoked_at || new Date(record.expires_at).getTime() <= Date.now()) return null;
      return record;
    },
    async revokeChatSession(tokenHash) {
      const record = chatSessions.get(tokenHash);
      if (!record || record.revoked_at) return false;
      record.revoked_at = new Date().toISOString();
      return true;
    },
    async createMcpOAuthClient(client) {
      const record = { ...client, created_at: new Date().toISOString() };
      mcpOAuthClients.set(record.client_id, record);
      return record;
    },
    async getMcpOAuthClient(clientId) {
      return mcpOAuthClients.get(clientId) || null;
    },
    async createMcpOAuthRequest(request) {
      const record = { ...request, account_address: null, consumed_at: null, created_at: new Date().toISOString() };
      mcpOAuthRequests.set(record.id, record);
      return record;
    },
    async getMcpOAuthRequest(id) {
      const record = mcpOAuthRequests.get(id);
      if (!record || record.consumed_at || new Date(record.expires_at).getTime() <= Date.now()) return null;
      return record;
    },
    async approveMcpOAuthRequest(id, accountAddress) {
      const record = mcpOAuthRequests.get(id);
      if (!record || record.consumed_at || new Date(record.expires_at).getTime() <= Date.now()) return null;
      record.account_address = accountAddress;
      record.consumed_at = new Date().toISOString();
      return record;
    },
    async createMcpOAuthCode(code) {
      const record = { ...code, consumed_at: null, created_at: new Date().toISOString() };
      mcpOAuthCodes.set(record.code_hash, record);
      return record;
    },
    async consumeMcpOAuthCode({ codeHash, clientId, redirectUri, codeChallenge }) {
      const record = mcpOAuthCodes.get(codeHash);
      if (!record || record.consumed_at || record.client_id !== clientId || record.redirect_uri !== redirectUri || record.code_challenge !== codeChallenge || new Date(record.expires_at).getTime() <= Date.now()) return null;
      record.consumed_at = new Date().toISOString();
      return record;
    },
    async createMcpOAuthToken(token) {
      const record = { ...token, revoked_at: null, created_at: new Date().toISOString() };
      mcpOAuthTokens.set(record.access_token_hash, record);
      return record;
    },
    async getMcpOAuthTokenByAccessHash(hash) {
      const record = mcpOAuthTokens.get(hash);
      if (!record || record.revoked_at || new Date(record.access_expires_at).getTime() <= Date.now()) return null;
      return record;
    },
    async consumeMcpOAuthTokenByRefreshHash(hash, clientId) {
      const record = Array.from(mcpOAuthTokens.values()).find((item) => item.refresh_token_hash === hash && item.client_id === clientId);
      if (!record || record.revoked_at || new Date(record.refresh_expires_at).getTime() <= Date.now()) return null;
      record.revoked_at = new Date().toISOString();
      return record;
    },
    async revokeMcpOAuthTokenByHash(hash) {
      const record = mcpOAuthTokens.get(hash) || Array.from(mcpOAuthTokens.values()).find((item) => item.refresh_token_hash === hash);
      if (!record || record.revoked_at) return false;
      record.revoked_at = new Date().toISOString();
      return true;
    },
    async incrementChatRateLimit(accountAddress, windowStart) {
      const key = `${accountAddress}:${windowStart}`;
      const count = (chatRateLimits.get(key) || 0) + 1;
      chatRateLimits.set(key, count);
      return count;
    },
    async listChatConversations(accountAddress) {
      return Array.from(chatConversations.values())
        .filter((conversation) => conversation.account_address === accountAddress)
        .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)))
        .map((conversation) => ({
          id: conversation.id,
          title: conversation.title,
          created_at: conversation.created_at,
          updated_at: conversation.updated_at,
          message_count: conversation.messages_json.length,
        }));
    },
    async getChatConversation(id, accountAddress) {
      const conversation = chatConversations.get(id);
      return conversation?.account_address === accountAddress ? conversation : null;
    },
    async saveChatConversation({ id, accountAddress, title, messages }) {
      const existing = chatConversations.get(id);
      if (existing && existing.account_address !== accountAddress) return null;
      const now = new Date().toISOString();
      const conversation = {
        id,
        account_address: accountAddress,
        title,
        messages_json: messages,
        created_at: existing?.created_at || now,
        updated_at: now,
      };
      chatConversations.set(id, conversation);
      return conversation;
    },
    async deleteChatConversation(id, accountAddress) {
      const conversation = chatConversations.get(id);
      if (!conversation || conversation.account_address !== accountAddress) return false;
      return chatConversations.delete(id);
    },
    async createAgent(agent) {
      const now = new Date().toISOString();
      const record = {
        id: agent.id,
        user_id: agent.user_id,
        name: agent.name,
        purpose: agent.purpose || "general",
        concordium_registry_token: agent.concordium_registry_token ?? null,
        agent_card_url: agent.agent_card_url,
        verification_status: agent.verification_status || "REGISTRATION_PENDING",
        registry_status: agent.registry_status || "PENDING",
        owner_verified: Boolean(agent.owner_verified),
        permissions_json: agent.permissions_json,
        created_at: now,
        updated_at: now,
      };
      agents.set(record.id, record);
      return record;
    },
    async getAgentById(id) {
      return agents.get(id) || null;
    },
    async listAgentsByUser(userId) {
      return Array.from(agents.values()).filter((a) => a.user_id === userId);
    },
    async listAllAgents() {
      return Array.from(agents.values()).map((agent) => {
        const owner = users.get(agent.user_id);
        const authorizedOps = events.filter(
          (e) => e.agent_id === agent.id && e.event_type === "OPERATION_AUTHORIZED",
        ).length;
        return {
          ...agent,
          concordium_account: owner?.concordium_account || null,
          authorized_ops: authorizedOps,
        };
      });
    },
    async updateAgent(id, patch) {
      const existing = agents.get(id);
      if (!existing) return null;
      const updated = {
        ...existing,
        ...patch,
        updated_at: new Date().toISOString(),
      };
      agents.set(id, updated);
      return updated;
    },
    async recordEvent({ agentId = null, userId, eventType, transactionHash = null, verificationResult = {} }) {
      const event = {
        id: crypto.randomUUID(),
        agent_id: agentId,
        user_id: userId,
        event_type: eventType,
        transaction_hash: transactionHash,
        verification_result: verificationResult,
        created_at: new Date().toISOString(),
      };
      events.unshift(event);
      return event;
    },
    async listEvents({ userId = null, agentId = null } = {}) {
      return events.filter((e) => (!userId || e.user_id === userId) && (!agentId || e.agent_id === agentId));
    },
    async createVtuOrder(order) {
      const now = new Date().toISOString();
      const record = {
        ...order,
        payment_status: order.payment_status || "PAYMENT_REQUIRED",
        fulfillment_status: order.fulfillment_status || "PENDING",
        tx_hash: order.tx_hash ?? null,
        vtpass_request_id: order.vtpass_request_id ?? null,
        vtpass_response_json: order.vtpass_response_json ?? null,
        service_details_json: order.service_details_json ?? {},
        created_at: now,
        updated_at: now,
      };
      orders.set(record.id, record);
      return record;
    },
    async getVtuOrder(id) {
      return orders.get(id) || null;
    },
    async updateVtuOrder(id, patch) {
      const existing = orders.get(id);
      if (!existing) return null;
      const updated = { ...existing, ...patch, updated_at: new Date().toISOString() };
      orders.set(id, updated);
      return updated;
    },
    async listVtuOrdersByUser(userId) {
      return Array.from(orders.values())
        .filter((o) => o.user_id === userId)
        .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    },
  };
}

function createPgStore(connectionString) {
  const useSsl = process.env.DATABASE_SSL !== "false";
  const rejectUnauthorized = process.env.DATABASE_SSL_REJECT_UNAUTHORIZED === "true";
  const pool = new Pool({
    connectionString,
    ssl: useSsl ? { rejectUnauthorized } : false,
    max: 5,
  });

  let schemaReady = false;
  async function ensureSchema() {
    if (schemaReady) return;
    await pool.query(SCHEMA_SQL);
    schemaReady = true;
  }

  return {
    kind: "postgres",
    ensureSchema,
    async getUserById(id) {
      await ensureSchema();
      const { rows } = await pool.query("SELECT * FROM concordium_users WHERE id = $1", [id]);
      return rows[0] || null;
    },
    async getUserByAccount(account) {
      await ensureSchema();
      const { rows } = await pool.query("SELECT * FROM concordium_users WHERE concordium_account = $1", [account]);
      return rows[0] || null;
    },
    async upsertUser(user) {
      await ensureSchema();
      if (user.concordium_account) {
        await pool.query(
          `UPDATE concordium_users SET concordium_account = NULL
           WHERE concordium_account = $1 AND id <> $2 AND concordium_identity_status <> 'VERIFIED'`,
          [user.concordium_account, user.id],
        );
      }
      const { rows } = await pool.query(
        `INSERT INTO concordium_users (id, concordium_identity_status, concordium_account, identity_proof_digest, verified_at)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (id) DO UPDATE SET
           concordium_identity_status = COALESCE($2, concordium_users.concordium_identity_status),
           concordium_account = COALESCE($3, concordium_users.concordium_account),
           identity_proof_digest = COALESCE($4, concordium_users.identity_proof_digest),
           verified_at = COALESCE($5, concordium_users.verified_at),
           updated_at = NOW()
         RETURNING *`,
        [
          user.id,
          user.concordium_identity_status ?? "UNVERIFIED",
          user.concordium_account ?? null,
          user.identity_proof_digest ?? null,
          user.verified_at ?? null,
        ],
      );
      return rows[0];
    },
    async createChallenge({ challenge, userId, concordiumAccount, statement, expiresAt }) {
      await ensureSchema();
      const { rows } = await pool.query(
        `INSERT INTO concordium_identity_challenges (challenge, user_id, concordium_account, statement_json, expires_at)
         VALUES ($1, $2, $3, $4::jsonb, $5)
         RETURNING *`,
        [challenge, userId, concordiumAccount, JSON.stringify(statement), expiresAt],
      );
      return rows[0];
    },
    async consumeChallenge(challenge) {
      await ensureSchema();
      const { rows } = await pool.query(
        `UPDATE concordium_identity_challenges
         SET consumed_at = NOW()
         WHERE challenge = $1 AND consumed_at IS NULL AND expires_at > NOW()
         RETURNING *`,
        [challenge],
      );
      return rows[0] || null;
    },
    async createChatAuthChallenge({ nonce, accountAddress, message, expiresAt }) {
      await ensureSchema();
      const { rows } = await pool.query(
        `INSERT INTO concordium_chat_auth_challenges (nonce, account_address, message, expires_at)
         VALUES ($1, $2, $3, $4)
         RETURNING *`,
        [nonce, accountAddress, message, expiresAt],
      );
      return rows[0];
    },
    async consumeChatAuthChallenge({ nonce, accountAddress }) {
      await ensureSchema();
      const { rows } = await pool.query(
        `UPDATE concordium_chat_auth_challenges
         SET consumed_at = NOW()
         WHERE nonce = $1 AND account_address = $2 AND consumed_at IS NULL AND expires_at > NOW()
         RETURNING *`,
        [nonce, accountAddress],
      );
      return rows[0] || null;
    },
    async createChatSession({ tokenHash, accountAddress, expiresAt }) {
      await ensureSchema();
      const { rows } = await pool.query(
        `INSERT INTO concordium_chat_sessions (token_hash, account_address, expires_at)
         VALUES ($1, $2, $3)
         RETURNING *`,
        [tokenHash, accountAddress, expiresAt],
      );
      return rows[0];
    },
    async getChatSessionByTokenHash(tokenHash) {
      await ensureSchema();
      const { rows } = await pool.query(
        `SELECT * FROM concordium_chat_sessions
         WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > NOW()`,
        [tokenHash],
      );
      return rows[0] || null;
    },
    async revokeChatSession(tokenHash) {
      await ensureSchema();
      const { rowCount } = await pool.query(
        `UPDATE concordium_chat_sessions SET revoked_at = NOW()
         WHERE token_hash = $1 AND revoked_at IS NULL`,
        [tokenHash],
      );
      return rowCount > 0;
    },
    async createMcpOAuthClient(client) {
      await ensureSchema();
      const { rows } = await pool.query(
        `INSERT INTO concordium_mcp_oauth_clients (client_id, client_name, redirect_uris_json)
         VALUES ($1, $2, $3::jsonb) RETURNING *`,
        [client.client_id, client.client_name, JSON.stringify(client.redirect_uris_json)],
      );
      return rows[0];
    },
    async getMcpOAuthClient(clientId) {
      await ensureSchema();
      const { rows } = await pool.query("SELECT * FROM concordium_mcp_oauth_clients WHERE client_id = $1", [clientId]);
      return rows[0] || null;
    },
    async createMcpOAuthRequest(request) {
      await ensureSchema();
      const { rows } = await pool.query(
        `INSERT INTO concordium_mcp_oauth_requests
          (id, client_id, client_name, redirect_uri, scope, resource, state, code_challenge, expires_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
        [request.id, request.client_id, request.client_name, request.redirect_uri, request.scope, request.resource, request.state, request.code_challenge, request.expires_at],
      );
      return rows[0];
    },
    async getMcpOAuthRequest(id) {
      await ensureSchema();
      const { rows } = await pool.query(
        "SELECT * FROM concordium_mcp_oauth_requests WHERE id = $1 AND consumed_at IS NULL AND expires_at > NOW()",
        [id],
      );
      return rows[0] || null;
    },
    async approveMcpOAuthRequest(id, accountAddress) {
      await ensureSchema();
      const { rows } = await pool.query(
        `UPDATE concordium_mcp_oauth_requests SET account_address = $2, consumed_at = NOW()
         WHERE id = $1 AND consumed_at IS NULL AND expires_at > NOW() RETURNING *`,
        [id, accountAddress],
      );
      return rows[0] || null;
    },
    async createMcpOAuthCode(code) {
      await ensureSchema();
      const { rows } = await pool.query(
        `INSERT INTO concordium_mcp_oauth_codes
          (code_hash, client_id, redirect_uri, account_address, scope, resource, code_challenge, expires_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [code.code_hash, code.client_id, code.redirect_uri, code.account_address, code.scope, code.resource, code.code_challenge, code.expires_at],
      );
      return rows[0];
    },
    async consumeMcpOAuthCode({ codeHash, clientId, redirectUri, codeChallenge }) {
      await ensureSchema();
      const { rows } = await pool.query(
        `UPDATE concordium_mcp_oauth_codes SET consumed_at = NOW()
         WHERE code_hash = $1 AND client_id = $2 AND redirect_uri = $3
           AND code_challenge = $4 AND consumed_at IS NULL AND expires_at > NOW() RETURNING *`,
        [codeHash, clientId, redirectUri, codeChallenge],
      );
      return rows[0] || null;
    },
    async createMcpOAuthToken(token) {
      await ensureSchema();
      const { rows } = await pool.query(
        `INSERT INTO concordium_mcp_oauth_tokens
          (access_token_hash, refresh_token_hash, client_id, account_address, scope, resource, access_expires_at, refresh_expires_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [token.access_token_hash, token.refresh_token_hash, token.client_id, token.account_address, token.scope, token.resource, token.access_expires_at, token.refresh_expires_at],
      );
      return rows[0];
    },
    async getMcpOAuthTokenByAccessHash(hash) {
      await ensureSchema();
      const { rows } = await pool.query(
        `SELECT * FROM concordium_mcp_oauth_tokens WHERE access_token_hash = $1
         AND revoked_at IS NULL AND access_expires_at > NOW()`, [hash],
      );
      return rows[0] || null;
    },
    async consumeMcpOAuthTokenByRefreshHash(hash, clientId) {
      await ensureSchema();
      const { rows } = await pool.query(
        `UPDATE concordium_mcp_oauth_tokens SET revoked_at = NOW()
         WHERE refresh_token_hash = $1 AND client_id = $2 AND revoked_at IS NULL AND refresh_expires_at > NOW() RETURNING *`, [hash, clientId],
      );
      return rows[0] || null;
    },
    async revokeMcpOAuthTokenByHash(hash) {
      await ensureSchema();
      const { rowCount } = await pool.query(
        `UPDATE concordium_mcp_oauth_tokens SET revoked_at = NOW()
         WHERE (access_token_hash = $1 OR refresh_token_hash = $1) AND revoked_at IS NULL`, [hash],
      );
      return rowCount > 0;
    },
    async incrementChatRateLimit(accountAddress, windowStart) {
      await ensureSchema();
      const { rows } = await pool.query(
        `INSERT INTO concordium_chat_rate_limits (account_address, window_start, request_count)
         VALUES ($1, $2, 1)
         ON CONFLICT (account_address, window_start)
         DO UPDATE SET request_count = concordium_chat_rate_limits.request_count + 1
         RETURNING request_count`,
        [accountAddress, windowStart],
      );
      return rows[0].request_count;
    },
    async listChatConversations(accountAddress) {
      await ensureSchema();
      const { rows } = await pool.query(
        `SELECT id, title, created_at, updated_at,
           jsonb_array_length(messages_json)::int AS message_count
         FROM concordium_chat_conversations
         WHERE account_address = $1
         ORDER BY updated_at DESC`,
        [accountAddress],
      );
      return rows;
    },
    async getChatConversation(id, accountAddress) {
      await ensureSchema();
      const { rows } = await pool.query(
        `SELECT * FROM concordium_chat_conversations
         WHERE id = $1 AND account_address = $2`,
        [id, accountAddress],
      );
      return rows[0] || null;
    },
    async saveChatConversation({ id, accountAddress, title, messages }) {
      await ensureSchema();
      const { rows } = await pool.query(
        `INSERT INTO concordium_chat_conversations (id, account_address, title, messages_json)
         VALUES ($1, $2, $3, $4::jsonb)
         ON CONFLICT (id) DO UPDATE SET
           title = EXCLUDED.title,
           messages_json = EXCLUDED.messages_json,
           updated_at = NOW()
         WHERE concordium_chat_conversations.account_address = EXCLUDED.account_address
         RETURNING *`,
        [id, accountAddress, title, JSON.stringify(messages)],
      );
      return rows[0] || null;
    },
    async deleteChatConversation(id, accountAddress) {
      await ensureSchema();
      const { rowCount } = await pool.query(
        "DELETE FROM concordium_chat_conversations WHERE id = $1 AND account_address = $2",
        [id, accountAddress],
      );
      return rowCount > 0;
    },
    async createAgent(agent) {
      await ensureSchema();
      const { rows } = await pool.query(
        `INSERT INTO concordium_agents (
           id, user_id, name, purpose, concordium_registry_token,
           agent_card_url, verification_status, registry_status, owner_verified, permissions_json
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)
         RETURNING *`,
        [
          agent.id,
          agent.user_id,
          agent.name,
          agent.purpose || "general",
          agent.concordium_registry_token ?? null,
          agent.agent_card_url,
          agent.verification_status || "REGISTRATION_PENDING",
          agent.registry_status || "PENDING",
          Boolean(agent.owner_verified),
          JSON.stringify(agent.permissions_json),
        ],
      );
      return rows[0];
    },
    async getAgentById(id) {
      await ensureSchema();
      const { rows } = await pool.query("SELECT * FROM concordium_agents WHERE id = $1", [id]);
      return rows[0] || null;
    },
    async listAgentsByUser(userId) {
      await ensureSchema();
      const { rows } = await pool.query("SELECT * FROM concordium_agents WHERE user_id = $1 ORDER BY created_at DESC", [userId]);
      return rows;
    },
    async listAllAgents() {
      await ensureSchema();
      const { rows } = await pool.query(
        `SELECT a.*, u.concordium_account,
           COALESCE((
             SELECT COUNT(*)::int FROM concordium_verification_events e
             WHERE e.agent_id = a.id AND e.event_type = 'OPERATION_AUTHORIZED'
           ), 0) AS authorized_ops
         FROM concordium_agents a
         LEFT JOIN concordium_users u ON u.id = a.user_id
         ORDER BY a.created_at DESC`,
      );
      return rows;
    },
    async updateAgent(id, patch) {
      await ensureSchema();
      const existing = await this.getAgentById(id);
      if (!existing) return null;
      const { rows } = await pool.query(
        `UPDATE concordium_agents SET
           concordium_registry_token = $2,
           agent_card_url = $3,
           verification_status = $4,
           registry_status = $5,
           owner_verified = $6,
           permissions_json = $7::jsonb,
           updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [
          id,
          patch.concordium_registry_token !== undefined ? patch.concordium_registry_token : existing.concordium_registry_token,
          patch.agent_card_url !== undefined ? patch.agent_card_url : existing.agent_card_url,
          patch.verification_status !== undefined ? patch.verification_status : existing.verification_status,
          patch.registry_status !== undefined ? patch.registry_status : existing.registry_status,
          patch.owner_verified !== undefined ? Boolean(patch.owner_verified) : existing.owner_verified,
          JSON.stringify(patch.permissions_json !== undefined ? patch.permissions_json : existing.permissions_json),
        ],
      );
      return rows[0];
    },
    async recordEvent({ agentId = null, userId, eventType, transactionHash = null, verificationResult = {} }) {
      await ensureSchema();
      const id = crypto.randomUUID();
      const { rows } = await pool.query(
        `INSERT INTO concordium_verification_events (id, agent_id, user_id, event_type, transaction_hash, verification_result)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb)
         RETURNING *`,
        [id, agentId, userId, eventType, transactionHash, JSON.stringify(verificationResult)],
      );
      return rows[0];
    },
    async listEvents({ userId = null, agentId = null } = {}) {
      await ensureSchema();
      if (agentId) {
        const { rows } = await pool.query(
          "SELECT * FROM concordium_verification_events WHERE agent_id = $1 ORDER BY created_at DESC LIMIT 50",
          [agentId],
        );
        return rows;
      }
      if (userId) {
        const { rows } = await pool.query(
          "SELECT * FROM concordium_verification_events WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50",
          [userId],
        );
        return rows;
      }
      const { rows } = await pool.query("SELECT * FROM concordium_verification_events ORDER BY created_at DESC LIMIT 50");
      return rows;
    },
    async createVtuOrder(order) {
      await ensureSchema();
      const { rows } = await pool.query(
        `INSERT INTO concordium_vtu_orders (
           id, user_id, agent_id, service_id, provider, recipient,
           amount_ngn, amount_micro_ccd, payment_status, fulfillment_status, service_details_json
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)
         RETURNING *`,
        [
          order.id,
          order.user_id,
          order.agent_id,
          order.service_id,
          order.provider,
          order.recipient,
          order.amount_ngn,
          order.amount_micro_ccd,
          order.payment_status || "PAYMENT_REQUIRED",
          order.fulfillment_status || "PENDING",
          JSON.stringify(order.service_details_json || {}),
        ],
      );
      return rows[0];
    },
    async getVtuOrder(id) {
      await ensureSchema();
      const { rows } = await pool.query("SELECT * FROM concordium_vtu_orders WHERE id = $1", [id]);
      return rows[0] || null;
    },
    async updateVtuOrder(id, patch) {
      await ensureSchema();
      const existing = await this.getVtuOrder(id);
      if (!existing) return null;
      const { rows } = await pool.query(
        `UPDATE concordium_vtu_orders SET
           payment_status = $2,
           fulfillment_status = $3,
           tx_hash = $4,
           vtpass_request_id = $5,
           vtpass_response_json = $6::jsonb,
           service_details_json = $7::jsonb,
           updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [
          id,
          patch.payment_status ?? existing.payment_status,
          patch.fulfillment_status ?? existing.fulfillment_status,
          patch.tx_hash !== undefined ? patch.tx_hash : existing.tx_hash,
          patch.vtpass_request_id !== undefined ? patch.vtpass_request_id : existing.vtpass_request_id,
          JSON.stringify(patch.vtpass_response_json !== undefined ? patch.vtpass_response_json : existing.vtpass_response_json),
          JSON.stringify(patch.service_details_json !== undefined ? patch.service_details_json : existing.service_details_json || {}),
        ],
      );
      return rows[0];
    },
    async listVtuOrdersByUser(userId) {
      await ensureSchema();
      const { rows } = await pool.query(
        "SELECT * FROM concordium_vtu_orders WHERE user_id = $1 ORDER BY created_at DESC LIMIT 25",
        [userId],
      );
      return rows;
    },
  };
}

let defaultStore = null;
export function getIdentityStore() {
  if (!defaultStore) {
    defaultStore = process.env.DATABASE_URL
      ? createPgStore(process.env.DATABASE_URL)
      : createInMemoryStore();
  }
  return defaultStore;
}
