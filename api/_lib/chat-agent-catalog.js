export const CANONICAL_PLATFORM_AGENT = Object.freeze({
  id: "agent_1956_canonical",
  user_id: "platform_concordium",
  name: "AgentVTU #1956",
  purpose: "platform-verifier",
  concordium_registry_token: "JyP9WyvuUqADHx4rPBHnd",
  agent_card_url: "https://concordiumagentvtu.vercel.app/.well-known/agent-card.json",
  verification_status: "ACTIVE",
  registry_status: "Active",
  owner_verified: true,
  permissions_json: {
    maxAmountNgn: 10000,
    allowedCapabilities: ["airtime_recharge", "sponsored_transactions"],
  },
  concordium_account: "4TB1nn7E2xQ5TiuyXYsFKdTpXjHhWsxhphjW5YR2Lzt77AARZS",
  authorized_ops: 12,
  created_at: "2026-12-01T00:00:00.000Z",
});

export async function ensureChatOwnedAgents(user, accountAddress, store) {
  if (!user) return [];
  const accountAgents = await store.listAgentsByUser(user.id);
  if (
    accountAddress !== CANONICAL_PLATFORM_AGENT.concordium_account ||
    user.concordium_account !== accountAddress ||
    user.concordium_identity_status !== "VERIFIED"
  ) {
    return accountAgents;
  }

  const canonicalAgent = accountAgents.find((agent) => agent.concordium_registry_token === CANONICAL_PLATFORM_AGENT.concordium_registry_token);
  if (canonicalAgent) {
    const currentCapabilities = Array.isArray(canonicalAgent.permissions_json?.allowedCapabilities)
      ? canonicalAgent.permissions_json.allowedCapabilities
      : [];
    if (!currentCapabilities.includes("sponsored_transactions")) {
      const updated = await store.updateAgent(canonicalAgent.id, {
        permissions_json: {
          ...(canonicalAgent.permissions_json || {}),
          allowedCapabilities: [...currentCapabilities, "sponsored_transactions"],
        },
      });
      if (updated) return accountAgents.map((agent) => agent.id === updated.id ? updated : agent);
    }
    return accountAgents;
  }

  const existing = await store.getAgentById(CANONICAL_PLATFORM_AGENT.id);
  if (existing) return existing.user_id === user.id ? [existing, ...accountAgents] : accountAgents;

  const linkedAgent = {
    id: CANONICAL_PLATFORM_AGENT.id,
    user_id: user.id,
    name: CANONICAL_PLATFORM_AGENT.name,
    purpose: CANONICAL_PLATFORM_AGENT.purpose,
    concordium_registry_token: CANONICAL_PLATFORM_AGENT.concordium_registry_token,
    agent_card_url: CANONICAL_PLATFORM_AGENT.agent_card_url,
    verification_status: CANONICAL_PLATFORM_AGENT.verification_status,
    registry_status: CANONICAL_PLATFORM_AGENT.registry_status,
    owner_verified: true,
    permissions_json: CANONICAL_PLATFORM_AGENT.permissions_json,
  };

  try {
    const created = await store.createAgent(linkedAgent);
    return [created, ...accountAgents];
  } catch (error) {
    const raced = await store.getAgentById(CANONICAL_PLATFORM_AGENT.id);
    if (raced?.user_id === user.id) return [raced, ...accountAgents];
    throw error;
  }
}
