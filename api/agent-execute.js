import { HttpError, json, readJsonBody, sendHttpError } from "./_shared.js";
import { createAgentVerificationMiddleware } from "./_lib/agent-verification-middleware.js";
import { PROTECTED_CAPABILITIES } from "./_lib/concordium-identity-service.js";

export default async function handler(req, res) {
  const enforceAgentVerification = createAgentVerificationMiddleware();
  try {
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      return json(res, 405, { error: "Method not allowed." });
    }

    const body = await readJsonBody(req);
    const capability = typeof body.capability === "string" ? body.capability : "";
    if (!PROTECTED_CAPABILITIES.includes(capability)) {
      throw new HttpError(400, "INVALID_CAPABILITY", `Capability must be one of: ${PROTECTED_CAPABILITIES.join(", ")}.`);
    }

    const { user, agent, registryCheck } = await enforceAgentVerification({
      authenticatedUserId: body.userId,
      authenticatedOwnerAccount: body.ownerAccount,
      agentId: body.agentId,
      capability,
      amountNgn: Number(body.amountNgn ?? 0),
    });

    return json(res, 200, {
      authorized: true,
      capability,
      amountNgn: Number(body.amountNgn ?? 0),
      agent: {
        id: agent.id,
        name: agent.name,
        status: agent.verification_status,
        registryToken: agent.concordium_registry_token,
      },
      owner: {
        userId: user.id,
        concordiumAccount: user.concordium_account,
        identityStatus: user.concordium_identity_status,
      },
      registryCheck: {
        verified: registryCheck.verified,
        status: registryCheck.status,
        cardIntegrity: registryCheck.checks.cardIntegrity,
      },
    });
  } catch (error) {
    return sendHttpError(res, error);
  }
}
