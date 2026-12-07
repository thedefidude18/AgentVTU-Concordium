import { HttpError, queryValue, sendHttpError } from "./_shared.js";
import { createIdentityService } from "./_lib/concordium-identity-service.js";
import { getIdentityStore } from "./_lib/identity-store.js";

export default async function handler(req, res) {
  const store = getIdentityStore();
  const service = createIdentityService({ store });
  try {
    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");
      return json(res, 405, { error: "Method not allowed." });
    }
    const agentId = queryValue(req, "agentId");
    if (!agentId) throw new HttpError(400, "AGENT_ID_REQUIRED", "An agentId query parameter is required.");

    const agentCard = await service.getAgentCard(agentId);
    res.statusCode = 200;
    res.setHeader("Content-Type", "application/agent+json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Agent-Card-SHA256", agentCard.metadataHashHex);
    res.end(agentCard.canonicalJson);
    return res;
  } catch (error) {
    return sendHttpError(res, error);
  }
}
