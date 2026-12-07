import { HttpError, json, queryValue, sendHttpError } from "./_shared.js";
import { buildAgentCard } from "./_lib/concordium-identity-service.js";
import { getIdentityStore } from "./_lib/identity-store.js";

export default async function handler(req, res) {
  const store = getIdentityStore();
  try {
    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");
      return json(res, 405, { error: "Method not allowed." });
    }
    const agentId = queryValue(req, "agentId");
    if (!agentId) throw new HttpError(400, "AGENT_ID_REQUIRED", "An agentId query parameter is required.");

    const agent = await store.getAgentById(agentId);
    if (!agent) throw new HttpError(404, "AGENT_NOT_FOUND", "Agent not found.");

    const user = await store.getUserById(agent.user_id);
    if (!user) throw new HttpError(404, "OWNER_NOT_FOUND", "Agent owner not found.");

    return json(res, 200, buildAgentCard(agent, user));
  } catch (error) {
    return sendHttpError(res, error);
  }
}
