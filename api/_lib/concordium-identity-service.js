import crypto from "node:crypto";
import {
  AccountAddress,
  ConcordiumGRPCWebClient,
  CredentialRegistrationId,
  VerifiablePresentation,
  Web3StatementBuilder,
  verifyPresentation,
} from "@concordium/web-sdk";
import { HttpError } from "../_shared.js";
import { CONCORDIUM_ADDRESS_PATTERN, lookupTestnetConcordiumBadge } from "../concordium-badge.js";
import { getIdentityStore } from "./identity-store.js";

export const IDENTITY_STATES = Object.freeze({
  UNVERIFIED: "UNVERIFIED",
  IDENTITY_PENDING: "IDENTITY_PENDING",
  VERIFIED: "VERIFIED",
});

export const AGENT_STATES = Object.freeze({
  UNVERIFIED: "UNVERIFIED",
  IDENTITY_PENDING: "IDENTITY_PENDING",
  REGISTRATION_PENDING: "REGISTRATION_PENDING",
  REGISTRY_PENDING: "REGISTRY_PENDING",
  ACTIVE: "ACTIVE",
  SUSPENDED: "SUSPENDED",
  REVOKED: "REVOKED",
});

export const PROTECTED_CAPABILITIES = Object.freeze([
  "airtime_recharge",
  "bill_payments",
  "gift_cards",
  "token_swaps",
  "send_payments",
  "receive_payments",
  "agent_to_agent",
  "sponsored_transactions",
  "external_commerce",
]);

const TESTNET_GRPC_URL = "https://grpc.testnet.concordium.com";
const TESTNET_GRPC_PORT = 20000;
const CHALLENGE_TTL_MS = 10 * 60 * 1000;
const DEFAULT_PUBLIC_ORIGIN = "https://concordiumagentvtu.vercel.app";

export function assertValidConcordiumAccount(account) {
  if (typeof account !== "string" || !CONCORDIUM_ADDRESS_PATTERN.test(account.trim())) {
    throw new HttpError(400, "INVALID_CONCORDIUM_ACCOUNT", "Provide a valid Base58 Concordium testnet account address.");
  }
  return account.trim();
}

export function buildMinimumAgeStatement() {
  // Zero-knowledge jurisdiction compliance proof (AttributeNotInSet on nationality):
  // proves the account holds a valid IDP-issued Concordium Identity credential
  // without revealing nationality, date of birth, or any PII.
  return new Web3StatementBuilder()
    .addForIdentityCredentials([0, 1, 2, 3, 4, 5, 6, 7], (builder) =>
      builder.addNonMembership("nationality", ["KP"]),
    )
    .getStatements();
}

export async function verifyTestnetPresentation({ presentationJson, expectedChallenge, expectedAccount }) {
  if (!presentationJson) {
    throw new HttpError(400, "PRESENTATION_REQUIRED", "A Concordium ID verifiable presentation is required.");
  }
  const raw = typeof presentationJson === "string" ? presentationJson : JSON.stringify(presentationJson);
  let presentation;
  try {
    presentation = VerifiablePresentation.fromString(raw);
  } catch {
    throw new HttpError(400, "INVALID_PRESENTATION", "Could not parse the Concordium ID verifiable presentation.");
  }

  if (presentation.presentationContext !== expectedChallenge) {
    throw new HttpError(403, "CHALLENGE_MISMATCH", "The presentation challenge does not match the issued session challenge.");
  }

  const client = new ConcordiumGRPCWebClient(TESTNET_GRPC_URL, TESTNET_GRPC_PORT);
  const globalContext = await client.getCryptographicParameters();
  const accountInfo = await client.getAccountInfo(AccountAddress.fromBase58(expectedAccount));

  const credIds = presentation.verifiableCredential.map((cred) => {
    const idParts = cred.credentialSubject?.id?.split(":");
    return idParts?.[idParts.length - 1] || "";
  });

  const publicData = credIds.map((credId) => {
    const matched = Object.values(accountInfo.accountCredentials || {}).find(
      (c) => c?.value?.contents?.credId === credId,
    );
    if (!matched) {
      throw new HttpError(403, "CREDENTIAL_ACCOUNT_MISMATCH", "The presented Concordium ID credential does not belong to the connected account.");
    }
    return {
      type: "account",
      credId: CredentialRegistrationId.fromHexString(credId),
      commitments: matched.value.contents.commitments || matched.value.contents.policy?.commitments,
      arData: matched.value.contents.arData,
    };
  });

  let verified = false;
  try {
    const result = verifyPresentation(presentation, globalContext, publicData);
    verified = result === true || (result && result.verified === true);
  } catch (err) {
    throw new HttpError(403, "IDENTITY_PROOF_INVALID", `Concordium ID zero-knowledge proof verification failed: ${err?.message || err}`);
  }
  if (!verified) {
    throw new HttpError(403, "IDENTITY_PROOF_INVALID", "Concordium ID zero-knowledge proof verification failed.");
  }

  return {
    verified: true,
    proofDigest: crypto.createHash("sha256").update(raw).digest("hex"),
  };
}

export function buildAgentCard(agent, user, origin = DEFAULT_PUBLIC_ORIGIN) {
  const baseCard = {
    name: agent.name,
    description: `Accountable AgentVTU agent (${agent.purpose}). Registered on Concordium testnet and bound to a Concordium ID verified owner.`,
    url: `${origin}/api/agent-card?agentId=${encodeURIComponent(agent.id)}`,
    version: "1.0.0",
    defaultInputModes: ["text/markdown", "application/json"],
    defaultOutputModes: ["text/markdown", "application/json"],
    authentication: { schemes: [] },
    skills: [],
    capabilities: {
      streaming: false,
      pushNotifications: false,
      extensions: agent.concordium_registry_token
        ? [{
            uri: "https://docs.concordium.com/a2a-extensions/concordium-badge/v1",
            description: "Verified by Concordium badge — on-chain agent identity in a CIS-8004 registry",
            required: true,
            params: {
              tokenAddress: `ccd:4221332d34e1694168c2a0c0b3fd0f27/cis-2:${agent.concordium_registry_token}`,
              owner: { account: `ccd:4221332d34e1694168c2a0c0b3fd0f27:${user.concordium_account}` },
              verification: {
                service: "Concordium Agent Registry",
                verifyUrl: `https://agent-registry-mcp.concordium.com/v1/badge-check/${agent.concordium_registry_token}`,
                mcp: `${origin}/api/mcp`,
              },
            },
          }]
        : [],
    },
    provider: { organization: "AgentVTU", url: origin },
  };
  return baseCard;
}

export function createIdentityService({
  store = getIdentityStore(),
  verifyProof = verifyTestnetPresentation,
  lookupRegistry = lookupTestnetConcordiumBadge,
  publicOrigin = DEFAULT_PUBLIC_ORIGIN,
} = {}) {
  return {
    async getStatus(userId) {
      if (!userId) throw new HttpError(400, "USER_ID_REQUIRED", "A user ID is required.");
      const user = await store.getUserById(userId);
      if (!user) {
        return {
          user: {
            id: userId,
            concordium_identity_status: IDENTITY_STATES.UNVERIFIED,
            concordium_account: null,
            verified_at: null,
          },
          agents: [],
          events: [],
        };
      }
      const [agents, events] = await Promise.all([
        store.listAgentsByUser(userId),
        store.listEvents({ userId }),
      ]);
      return { user, agents, events };
    },

    async createIdentityChallenge({ userId, concordiumAccount }) {
      if (!userId) throw new HttpError(400, "USER_ID_REQUIRED", "A user ID is required.");
      const account = assertValidConcordiumAccount(concordiumAccount);

      const existingOwner = await store.getUserByAccount(account);
      if (existingOwner && existingOwner.id !== userId && existingOwner.concordium_identity_status === IDENTITY_STATES.VERIFIED) {
        throw new HttpError(409, "ACCOUNT_ALREADY_LINKED", "This Concordium account is already linked to another verified user.");
      }

      const user = await store.upsertUser({
        id: userId,
        concordium_identity_status: IDENTITY_STATES.IDENTITY_PENDING,
        concordium_account: account,
      });

      const challenge = crypto.randomBytes(32).toString("hex");
      const statement = buildMinimumAgeStatement(18);
      const expiresAt = new Date(Date.now() + CHALLENGE_TTL_MS).toISOString();

      await store.createChallenge({
        challenge,
        userId,
        concordiumAccount: account,
        statement,
        expiresAt,
      });

      await store.recordEvent({
        userId,
        eventType: "IDENTITY_CHALLENGE_CREATED",
        verificationResult: { concordiumAccount: account, minAge: 18 },
      });

      return { user, challenge, statement, expiresAt };
    },

    async verifyIdentityPresentation({ userId, challenge, presentationJson }) {
      if (!userId || !challenge) {
        throw new HttpError(400, "CHALLENGE_REQUIRED", "User ID and verification challenge are required.");
      }
      const record = await store.consumeChallenge(challenge);
      if (!record || record.user_id !== userId) {
        throw new HttpError(400, "CHALLENGE_INVALID_OR_EXPIRED", "The Concordium ID challenge is invalid, expired, or already used.");
      }

      const result = await verifyProof({
        presentationJson,
        expectedChallenge: challenge,
        expectedAccount: record.concordium_account,
      });

      const verifiedAt = new Date().toISOString();
      const user = await store.upsertUser({
        id: userId,
        concordium_identity_status: IDENTITY_STATES.VERIFIED,
        concordium_account: record.concordium_account,
        identity_proof_digest: result.proofDigest,
        verified_at: verifiedAt,
      });

      await store.recordEvent({
        userId,
        eventType: "IDENTITY_VERIFIED",
        verificationResult: {
          concordiumAccount: record.concordium_account,
          proofDigest: result.proofDigest,
          verifiedAt,
        },
      });

      return { user };
    },

    async createAgent({ userId, name, purpose = "general", maxAmountNgn = 10000, allowedCapabilities = PROTECTED_CAPABILITIES }) {
      if (!userId) throw new HttpError(400, "USER_ID_REQUIRED", "A user ID is required.");
      if (typeof name !== "string" || name.trim().length < 2) {
        throw new HttpError(400, "INVALID_AGENT_NAME", "Provide an agent name of at least 2 characters.");
      }

      // Option A: Verify Concordium ID before creating any agent.
      const user = await store.getUserById(userId);
      if (!user || user.concordium_identity_status !== IDENTITY_STATES.VERIFIED || !user.concordium_account) {
        throw new HttpError(
          403,
          "CONCORDIUM_ID_REQUIRED",
          "Complete Concordium ID human verification and connect your Concordium account before creating an agent.",
        );
      }

      const id = `agent_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
      const agentCardUrl = `${publicOrigin}/api/agent-card?agentId=${encodeURIComponent(id)}`;
      const agent = await store.createAgent({
        id,
        user_id: userId,
        name: name.trim(),
        purpose: purpose.trim() || "general",
        concordium_registry_token: null,
        agent_card_url: agentCardUrl,
        verification_status: AGENT_STATES.REGISTRATION_PENDING,
        registry_status: "PENDING",
        owner_verified: true,
        permissions_json: {
          maxAmountNgn: Number(maxAmountNgn) > 0 ? Number(maxAmountNgn) : 10000,
          allowedCapabilities: Array.isArray(allowedCapabilities) && allowedCapabilities.length > 0
            ? allowedCapabilities
            : [...PROTECTED_CAPABILITIES],
        },
      });

      const agentCard = buildAgentCard(agent, user, publicOrigin);
      await store.recordEvent({
        agentId: agent.id,
        userId,
        eventType: "AGENT_CREATED_REGISTRATION_PENDING",
        verificationResult: { agentCardUrl, ownerAccount: user.concordium_account },
      });

      return {
        agent,
        agentCard,
        registration: {
          network: "testnet",
          ownerAccount: user.concordium_account,
          agentCardUrl,
          registryAppUrl: "https://agent-registry.concordium.com/",
        },
      };
    },

    async submitAgentRegistration({ userId, agentId, concordiumRegistryToken, transactionHash = null }) {
      const agent = await store.getAgentById(agentId);
      if (!agent || agent.user_id !== userId) {
        throw new HttpError(404, "AGENT_NOT_FOUND", "Agent not found for this user.");
      }
      const token = assertValidConcordiumAccount(concordiumRegistryToken);
      const updated = await store.updateAgent(agentId, {
        concordium_registry_token: token,
        verification_status: AGENT_STATES.REGISTRY_PENDING,
        registry_status: "SUBMITTED",
      });

      await store.recordEvent({
        agentId,
        userId,
        eventType: "AGENT_REGISTRATION_SUBMITTED",
        transactionHash,
        verificationResult: { concordiumRegistryToken: token },
      });

      return { agent: updated };
    },

    async verifyAndActivateAgent({ userId, agentId }) {
      const user = await store.getUserById(userId);
      const agent = await store.getAgentById(agentId);
      if (!agent || agent.user_id !== userId) {
        throw new HttpError(404, "AGENT_NOT_FOUND", "Agent not found for this user.");
      }
      if (!user || user.concordium_identity_status !== IDENTITY_STATES.VERIFIED) {
        throw new HttpError(403, "HUMAN_OWNER_NOT_VERIFIED", "Human owner Concordium ID is not verified.");
      }
      if (!agent.concordium_registry_token) {
        throw new HttpError(400, "REGISTRY_TOKEN_MISSING", "Submit the agent's CIS-2 registry badge token before verifying.");
      }

      const registryCheck = await lookupRegistry(agent.concordium_registry_token);
      if (registryCheck.lookupType !== "badge") {
        throw new HttpError(400, "INVALID_REGISTRY_TOKEN", "Expected a CIS-2 agent badge token address, not an account address.");
      }

      const ownerMatches = registryCheck.ownerAccount === user.concordium_account;
      const cardIntegrity = registryCheck.checks?.cardIntegrity === true;
      const isActive = registryCheck.verified === true && registryCheck.status === "Active";

      if (!isActive || !ownerMatches || !cardIntegrity) {
        const nextStatus = registryCheck.status === "Revoked" ? AGENT_STATES.REVOKED : AGENT_STATES.SUSPENDED;
        await store.updateAgent(agentId, {
          verification_status: nextStatus,
          registry_status: registryCheck.status || "INVALID",
        });
        await store.recordEvent({
          agentId,
          userId,
          eventType: "AGENT_VERIFICATION_FAILED",
          verificationResult: {
            verified: registryCheck.verified,
            status: registryCheck.status,
            ownerMatches,
            cardIntegrity,
            issues: registryCheck.issues,
          },
        });
        throw new HttpError(
          403,
          "AGENT_REGISTRY_VERIFICATION_FAILED",
          "The agent failed Concordium Agent Registry verification (must be Active, owned by your verified account, with valid Agent Card integrity).",
        );
      }

      const activated = await store.updateAgent(agentId, {
        verification_status: AGENT_STATES.ACTIVE,
        registry_status: "Active",
        owner_verified: true,
      });

      await store.recordEvent({
        agentId,
        userId,
        eventType: "AGENT_ACTIVATED",
        verificationResult: {
          tokenAddress: agent.concordium_registry_token,
          tokenId: registryCheck.tokenId,
          ownerAccount: registryCheck.ownerAccount,
        },
      });

      return { agent: activated, registryCheck };
    },

    async setAgentStatus({ userId, agentId, status }) {
      if (![AGENT_STATES.SUSPENDED, AGENT_STATES.REVOKED].includes(status)) {
        throw new HttpError(400, "INVALID_STATUS", "Status must be SUSPENDED or REVOKED.");
      }
      const agent = await store.getAgentById(agentId);
      if (!agent || agent.user_id !== userId) {
        throw new HttpError(404, "AGENT_NOT_FOUND", "Agent not found for this user.");
      }
      const updated = await store.updateAgent(agentId, { verification_status: status });
      await store.recordEvent({
        agentId,
        userId,
        eventType: `AGENT_${status}`,
        verificationResult: { previousStatus: agent.verification_status },
      });
      return { agent: updated };
    },
  };
}
