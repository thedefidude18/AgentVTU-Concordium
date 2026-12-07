import { HttpError, json, queryValue, readJsonBody, sendHttpError } from "./_shared.js";
import { createIdentityService } from "./concordium-identity-service.js";
import { getIdentityStore } from "./identity-store.js";

export default async function handler(req, res) {
  const service = createIdentityService();
  const store = getIdentityStore();
  try {
    if (req.method === "GET") {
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
