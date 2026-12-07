import crypto from "node:crypto";
import { AccountAddress, ConcordiumGRPCWebClient } from "@concordium/web-sdk";
import { lookupTestnetConcordiumBadge } from "../concordium-badge.js";
import { HttpError } from "../_shared.js";
import { getIdentityStore } from "./identity-store.js";
import { SERVICE_CAPABILITY_MAP, SERVICE_PROVIDERS } from "./vtu-catalog.js";

const TESTNET_GRPC_URL = "https://grpc.testnet.concordium.com";
const TESTNET_GRPC_PORT = 20000;

export const CHAT_TOOL_DEFINITIONS = [
  {
    type: "function",
    function: {
      name: "get_identity_status",
      description: "Read the signed-in Concordium owner's AgentVTU identity verification status.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
  },
  {
    type: "function",
    function: {
      name: "list_my_agents",
      description: "List agents owned by the authenticated Concordium wallet account.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
  },
  {
    type: "function",
    function: {
      name: "get_agent_status",
      description: "Get the status of an agent that belongs to the authenticated owner.",
      parameters: {
        type: "object",
        properties: { agentId: { type: "string", minLength: 1, maxLength: 80 } },
        required: ["agentId"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_wallet_balance",
      description: "Read the signed-in owner's Concordium Testnet balance.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
  },
  {
    type: "function",
    function: {
      name: "get_recent_orders",
      description: "Read recent AgentVTU order statuses for the authenticated owner. Recipient details are never returned.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
  },
  {
    type: "function",
    function: {
      name: "verify_registry_badge",
      description: "Check a public CIS-2 badge on the Concordium Testnet Agent Registry.",
      parameters: {
        type: "object",
        properties: { tokenAddress: { type: "string", minLength: 16, maxLength: 64 } },
        required: ["tokenAddress"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "prepare_commerce_action",
      description: "Prepare an airtime, bill, or gift-card checkout draft for the selected active agent. This tool never creates an order, charges funds, or fulfills a purchase. Ask for the exact provider, recipient, and amount in Nigerian naira before preparing a draft.",
      parameters: {
        type: "object",
        properties: {
          serviceId: { type: "string", enum: Object.keys(SERVICE_CAPABILITY_MAP) },
          provider: { type: "string", minLength: 1, maxLength: 40 },
          recipient: { type: "string", minLength: 3, maxLength: 40 },
          amountNgn: { type: "integer", minimum: 50, maximum: 50000 },
        },
        required: ["serviceId", "provider", "recipient", "amountNgn"],
        additionalProperties: false,
      },
    },
  },
];

function requireOwner(user, accountAddress) {
  if (!user || user.concordium_account !== accountAddress) {
    throw new HttpError(403, "CHAT_OWNER_PROFILE_NOT_FOUND", "No AgentVTU owner profile is linked to this signed-in Concordium account.");
  }
}

function exposeAgent(agent) {
  return {
    id: agent.id,
    name: agent.name,
    purpose: agent.purpose,
    verificationStatus: agent.verification_status,
    registryStatus: agent.registry_status,
    hasBadge: Boolean(agent.concordium_registry_token),
    allowedCapabilities: agent.permissions_json?.allowedCapabilities || [],
    maxAmountNgn: Number(agent.permissions_json?.maxAmountNgn || 0),
    agentCardUrl: agent.agent_card_url,
  };
}

export async function executeChatTool({
  name,
  arguments: rawArguments,
  accountAddress,
  selectedAgentId,
  store = getIdentityStore(),
  lookupRegistry = lookupTestnetConcordiumBadge,
  grpcClientFactory = () => new ConcordiumGRPCWebClient(TESTNET_GRPC_URL, TESTNET_GRPC_PORT),
}) {
  if (typeof name !== "string" || typeof accountAddress !== "string") {
    throw new HttpError(400, "CHAT_TOOL_INVALID", "Invalid Chat tool request.");
  }
  const args = rawArguments && typeof rawArguments === "object" && !Array.isArray(rawArguments)
    ? rawArguments
    : {};
  const user = await store.getUserByAccount(accountAddress);

  if (name === "get_identity_status") {
    return {
      accountAddress,
      identityStatus: user?.concordium_identity_status || "UNVERIFIED",
      verifiedAt: user?.verified_at || null,
    };
  }
  if (name === "list_my_agents") {
    if (!user) return { identityStatus: "UNVERIFIED", agents: [] };
    requireOwner(user, accountAddress);
    const agents = await store.listAgentsByUser(user.id);
    return { agents: agents.map(exposeAgent) };
  }
  if (name === "get_agent_status") {
    if (!user) throw new HttpError(403, "CHAT_OWNER_PROFILE_NOT_FOUND", "Complete Concordium ID onboarding to access your agents.");
    requireOwner(user, accountAddress);
    const agent = await store.getAgentById(args.agentId);
    if (!agent || agent.user_id !== user.id) {
      throw new HttpError(404, "CHAT_AGENT_NOT_FOUND", "That agent does not belong to the signed-in owner.");
    }
    return { agent: exposeAgent(agent) };
  }
  if (name === "get_wallet_balance") {
    const grpc = grpcClientFactory();
    const info = await grpc.getAccountInfo(AccountAddress.fromBase58(accountAddress));
    const microCcd = Number(info?.accountAmount?.microCcdAmount ?? 0);
    if (!Number.isFinite(microCcd)) {
      throw new HttpError(502, "CHAT_BALANCE_UNAVAILABLE", "The Testnet balance could not be read.");
    }
    return { network: "testnet", balanceCcd: microCcd / 1_000_000 };
  }
  if (name === "get_recent_orders") {
    if (!user) return { identityStatus: "UNVERIFIED", orders: [] };
    requireOwner(user, accountAddress);
    const orders = await store.listVtuOrdersByUser(user.id);
    return {
      orders: orders.slice(0, 10).map((order) => ({
        id: order.id,
        service: order.service_id,
        provider: order.provider,
        amountNgn: Number(order.amount_ngn),
        paymentStatus: order.payment_status,
        fulfillmentStatus: order.fulfillment_status,
        createdAt: order.created_at,
      })),
    };
  }
  if (name === "verify_registry_badge") {
    if (typeof args.tokenAddress !== "string") {
      throw new HttpError(400, "CHAT_BADGE_ADDRESS_REQUIRED", "Provide a CIS-2 badge token address.");
    }
    const result = await lookupRegistry(args.tokenAddress);
    return {
      network: result.network,
      tokenAddress: result.tokenAddress,
      tokenId: result.tokenId,
      status: result.status,
      ownerAccount: result.ownerAccount,
      verified: result.verified,
      checks: result.checks,
      issues: result.issues,
    };
  }
  if (name === "prepare_commerce_action") {
    if (!user || user.concordium_identity_status !== "VERIFIED") {
      throw new HttpError(403, "CHAT_IDENTITY_REQUIRED", "Complete Concordium ID verification before preparing a protected commerce action.");
    }
    requireOwner(user, accountAddress);
    const agent = await store.getAgentById(selectedAgentId);
    if (!agent || agent.user_id !== user.id) {
      throw new HttpError(404, "CHAT_AGENT_NOT_FOUND", "Choose an agent owned by the signed-in account.");
    }
    if (agent.verification_status !== "ACTIVE" || !agent.concordium_registry_token) {
      throw new HttpError(403, "CHAT_AGENT_NOT_ACTIVE", "Only an active, registered agent can prepare a protected commerce action.");
    }

    const serviceId = args.serviceId;
    const capability = SERVICE_CAPABILITY_MAP[serviceId];
    if (!capability || !SERVICE_PROVIDERS[serviceId]?.includes(args.provider)) {
      throw new HttpError(400, "CHAT_SERVICE_UNAVAILABLE", "Choose a provider supported for that service.");
    }
    if (
      typeof args.recipient !== "string" ||
      args.recipient.trim().length < 3 ||
      args.recipient.trim().length > 40
    ) {
      throw new HttpError(400, "CHAT_RECIPIENT_INVALID", "Provide a valid recipient before preparing a draft.");
    }
    const amountNgn = Number(args.amountNgn);
    if (!Number.isInteger(amountNgn) || amountNgn < 50 || amountNgn > 50000) {
      throw new HttpError(400, "CHAT_AMOUNT_INVALID", "Draft amount must be a whole number from ₦50 to ₦50,000.");
    }
    const permissions = agent.permissions_json || {};
    if (!Array.isArray(permissions.allowedCapabilities) || !permissions.allowedCapabilities.includes(capability)) {
      throw new HttpError(403, "CHAT_CAPABILITY_NOT_ALLOWED", "This agent is not permitted to perform that service.");
    }
    const maxAmountNgn = Number(permissions.maxAmountNgn || 0);
    if (amountNgn > maxAmountNgn) {
      throw new HttpError(403, "CHAT_SPENDING_LIMIT_EXCEEDED", `That amount exceeds the agent's ₦${maxAmountNgn} spending limit.`);
    }

    const registry = await lookupRegistry(agent.concordium_registry_token);
    if (
      registry.network !== "testnet" ||
      registry.status !== "Active" ||
      registry.ownerAccount !== accountAddress ||
      registry.verified !== true ||
      registry.checks?.cardIntegrity !== true
    ) {
      throw new HttpError(403, "CHAT_REGISTRY_VERIFICATION_FAILED", "The Agent Registry must confirm this agent and its card before a protected action can be prepared.");
    }

    return {
      draft: {
        id: crypto.randomUUID(),
        serviceId,
        provider: args.provider,
        recipient: args.recipient.trim(),
        amountNgn,
        agentId: agent.id,
        agentName: agent.name,
        requiresUserApproval: true,
      },
      note: "Draft prepared only. No order was created, and no payment or fulfillment was performed.",
    };
  }

  throw new HttpError(400, "CHAT_TOOL_NOT_FOUND", "That Chat tool is not available.");
}
