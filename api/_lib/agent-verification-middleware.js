import { HttpError } from "../_shared.js";
import { lookupTestnetConcordiumBadge } from "../concordium-badge.js";
import { AGENT_STATES, IDENTITY_STATES } from "./concordium-identity-service.js";
import { getIdentityStore } from "./identity-store.js";

/**
 * Central Agent Verification Middleware.
 * Enforces:
 *   1. human_owner_verified === true
 *   2. agent_registry_status === ACTIVE
 *   3. agent_card_integrity_verified === true
 *   4. agent_owner === authenticated_owner
 *   5. capability & spending permissions
 */
export function createAgentVerificationMiddleware({
  store = getIdentityStore(),
  lookupRegistry = lookupTestnetConcordiumBadge,
} = {}) {
  return async function enforceAgentVerification({
    authenticatedUserId,
    authenticatedOwnerAccount,
    agentId,
    capability,
    amountNgn = 0,
  }) {
    const block = async (code, message, status = 403, details = {}) => {
      if (authenticatedUserId) {
        await store.recordEvent({
          agentId: agentId || null,
          userId: authenticatedUserId,
          eventType: "OPERATION_BLOCKED",
          verificationResult: { code, capability, amountNgn, ...details },
        });
      }
      throw new HttpError(status, code, message);
    };

    if (!authenticatedUserId || !agentId) {
      await block("AUTH_AND_AGENT_REQUIRED", "Authenticated owner and agentId are required.", 401);
    }

    const user = await store.getUserById(authenticatedUserId);
    if (!user || user.concordium_identity_status !== IDENTITY_STATES.VERIFIED || !user.concordium_account) {
      await block("HUMAN_OWNER_NOT_VERIFIED", "Human owner must complete Concordium ID verification first.");
    }

    const agent = await store.getAgentById(agentId);
    if (!agent || agent.user_id !== user.id) {
      await block("AGENT_NOT_FOUND", "Agent not found for the authenticated owner.", 404);
    }

    if (authenticatedOwnerAccount && user.concordium_account !== authenticatedOwnerAccount) {
      await block("AGENT_OWNER_MISMATCH", "Authenticated Concordium account does not match the agent's verified owner.");
    }

    if (agent.verification_status !== AGENT_STATES.ACTIVE || !agent.concordium_registry_token) {
      await block(
        "AGENT_NOT_ACTIVE",
        `Agent status is ${agent.verification_status}; only ACTIVE agents can execute operations.`,
        403,
        { verificationStatus: agent.verification_status },
      );
    }

    // Independently verify on-chain registry status, owner, and Agent Card integrity.
    const registryCheck = await lookupRegistry(agent.concordium_registry_token);
    if (registryCheck.lookupType !== "badge" || registryCheck.status !== "Active" || registryCheck.verified !== true) {
      await block("AGENT_REGISTRY_NOT_ACTIVE", "Concordium Agent Registry does not report this agent as Active.");
    }
    if (registryCheck.checks?.cardIntegrity !== true) {
      await block("AGENT_CARD_INTEGRITY_FAILED", "Agent Card integrity check failed on Concordium Agent Registry.");
    }
    if (registryCheck.ownerAccount !== user.concordium_account) {
      await block("AGENT_OWNER_MISMATCH", "On-chain badge owner does not match the verified human owner.");
    }

    // Check spending & capability permissions.
    const permissions = agent.permissions_json || {};
    const allowed = Array.isArray(permissions.allowedCapabilities) ? permissions.allowedCapabilities : [];
    if (capability && !allowed.includes(capability)) {
      await block("CAPABILITY_NOT_PERMITTED", `Agent is not permitted to execute "${capability}".`);
    }
    const maxAmountNgn = Number(permissions.maxAmountNgn ?? 0);
    if (Number(amountNgn) > maxAmountNgn) {
      await block("SPENDING_LIMIT_EXCEEDED", `Requested amount (${amountNgn}) exceeds agent limit (${maxAmountNgn}).`);
    }

    await store.recordEvent({
      agentId: agent.id,
      userId: user.id,
      eventType: "OPERATION_AUTHORIZED",
      verificationResult: {
        capability,
        amountNgn,
        tokenAddress: agent.concordium_registry_token,
      },
    });

    return { user, agent, registryCheck };
  };
}
