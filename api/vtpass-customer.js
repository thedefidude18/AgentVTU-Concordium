import { HttpError, json, readJsonBody, sendHttpError } from "./_shared.js";
import { createAgentVerificationMiddleware } from "./_lib/agent-verification-middleware.js";
import { getIdentityStore } from "./_lib/identity-store.js";
import { SERVICE_CAPABILITY_MAP, SERVICE_PROVIDERS } from "./_lib/vtu-catalog.js";
import { verifyVtpassCustomer } from "./_lib/vtpass-client.js";

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return json(res, 405, { error: "Method not allowed." });
  }
  try {
    const body = await readJsonBody(req);
    const capability = SERVICE_CAPABILITY_MAP[body.serviceId];
    if (!capability || !SERVICE_PROVIDERS[body.serviceId]?.includes(body.provider)) {
      throw new HttpError(400, "SERVICE_NOT_CONNECTED", "This service/provider has no AgentVTU fulfillment integration.");
    }
    if (![
      body.serviceId === "electricity",
      body.serviceId === "cable",
      body.serviceId === "internet" && body.provider === "Smile",
    ].some(Boolean)) {
      throw new HttpError(400, "CUSTOMER_VERIFICATION_UNAVAILABLE", "This product does not use a VTpass customer verification step.");
    }
    const store = getIdentityStore();
    await createAgentVerificationMiddleware({ store })({
      authenticatedUserId: body.userId,
      authenticatedOwnerAccount: body.ownerAccount,
      agentId: body.agentId,
      capability,
      amountNgn: Number(body.amountNgn || 50),
    });
    const result = await verifyVtpassCustomer({
      serviceId: body.serviceId,
      provider: body.provider,
      recipient: String(body.recipient || "").trim(),
      meterType: body.meterType,
    });
    return json(res, 200, {
      customerName: result.customerName,
      address: result.address,
      meterType: result.meterType,
      minPurchaseAmount: result.minPurchaseAmount,
      canVend: result.canVend,
      accounts: result.accounts,
    });
  } catch (error) {
    return sendHttpError(res, error);
  }
}
