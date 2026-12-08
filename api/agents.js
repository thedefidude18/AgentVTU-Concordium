import { HttpError, json, queryValue, readJsonBody, sendHttpError } from "./_shared.js";
import { createIdentityService } from "./_lib/concordium-identity-service.js";
import { CANONICAL_PLATFORM_AGENT, ensureChatOwnedAgents } from "./_lib/chat-agent-catalog.js";
import { getIdentityStore } from "./_lib/identity-store.js";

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
      const ownerAccount = queryValue(req, "ownerAccount");
      if (!ownerAccount && !userId) throw new HttpError(400, "USER_ID_REQUIRED", "A userId or ownerAccount query parameter is required.");
      const user = ownerAccount
        ? await store.getUserByAccount(ownerAccount)
        : await store.getUserById(userId);
      if (!user) return json(res, 200, { userId: null, agents: [] });
      const agents = await ensureChatOwnedAgents(user, ownerAccount || user.concordium_account, store);
      return json(res, 200, { userId: user.id, agents });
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
