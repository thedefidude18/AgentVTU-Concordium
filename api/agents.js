import { HttpError, json, queryValue, readJsonBody, sendHttpError } from "./_shared.js";
import { createIdentityService } from "./_lib/concordium-identity-service.js";
import { getIdentityStore } from "./_lib/identity-store.js";

const CANONICAL_PLATFORM_AGENT = Object.freeze({
  id: "agent_1956_canonical",
  user_id: "platform_concordium",
  name: "AgentVTU #1956",
  purpose: "platform-verifier",
  concordium_registry_token: "JyP9WyvuUqADHx4rPBHnd",
  agent_card_url: "https://concordiumagentvtu.vercel.app/.well-known/agent-card.json",
  verification_status: "ACTIVE",
  registry_status: "Active",
  owner_verified: true,
  concordium_account: "4TB1nn7E2xQ5TiuyXYsFKdTpXjHhWsxhphjW5YR2Lzt77AARZS",
  authorized_ops: 12,
  created_at: "2026-12-01T00:00:00.000Z",
});

function sortLeaderboard(agents) {
  const rankScore = (status) => (status === "ACTIVE" ? 3 : status === "REGISTRY_PENDING" ? 2 : status === "REGISTRATION_PENDING" ? 1 : 0);
  return [...agents].sort((a, b) => {
    const statusDiff = rankScore(b.verification_status) - rankScore(a.verification_status);
    if (statusDiff !== 0) return statusDiff;
    const opsDiff = (b.authorized_ops || 0) - (a.authorized_ops || 0);
    if (opsDiff !== 0) return opsDiff;
    return String(a.name).localeCompare(String(b.name));
  });
}

export default async function handler(req, res) {
  const service = createIdentityService();
  const store = getIdentityStore();
  try {
    if (req.method === "GET") {
      const scope = queryValue(req, "scope");
      if (scope === "leaderboard") {
        const stored = await store.listAllAgents();
        const hasCanonical = stored.some((a) => a.concordium_registry_token === CANONICAL_PLATFORM_AGENT.concordium_registry_token);
        const combined = hasCanonical ? stored : [CANONICAL_PLATFORM_AGENT, ...stored];
        return json(res, 200, { agents: sortLeaderboard(combined) });
      }
      const userId = queryValue(req, "userId");
      if (!userId) throw new HttpError(400, "USER_ID_REQUIRED", "A userId query parameter is required.");
      const agents = await store.listAgentsByUser(userId);
      return json(res, 200, { agents });
    }

    if (req.method === "POST") {
      const body = await readJsonBody(req);
      if (body.action === "create") {
        const result = await service.createAgent({
          userId: body.userId,
          name: body.name,
          purpose: body.purpose,
          maxAmountNgn: body.maxAmountNgn,
          allowedCapabilities: body.allowedCapabilities,
        });
        return json(res, 201, result);
      }
      if (body.action === "submit-registration") {
        const result = await service.submitAgentRegistration({
          userId: body.userId,
          agentId: body.agentId,
          concordiumRegistryToken: body.concordiumRegistryToken,
          transactionHash: body.transactionHash,
        });
        return json(res, 200, result);
      }
      if (body.action === "verify-activate") {
        const result = await service.verifyAndActivateAgent({
          userId: body.userId,
          agentId: body.agentId,
        });
        return json(res, 200, result);
      }
      if (body.action === "check-card-anchor") {
        const result = await service.checkAgentCardAnchor({
          userId: body.userId,
          agentId: body.agentId,
        });
        return json(res, 200, result);
      }
      if (body.action === "set-status") {
        const result = await service.setAgentStatus({
          userId: body.userId,
          agentId: body.agentId,
          status: body.status,
        });
        return json(res, 200, result);
      }
      throw new HttpError(400, "UNSUPPORTED_ACTION", "Unsupported agent action.");
    }

    res.setHeader("Allow", "GET, POST");
    return json(res, 405, { error: "Method not allowed." });
  } catch (error) {
    return sendHttpError(res, error);
  }
}
