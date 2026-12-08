import crypto from "node:crypto";
import { AccountAddress, ConcordiumGRPCWebClient } from "@concordium/web-sdk";
import { lookupTestnetConcordiumBadge } from "../concordium-badge.js";
import { HttpError } from "../_shared.js";
import { ensureChatOwnedAgents } from "./chat-agent-catalog.js";
import { getIdentityStore } from "./identity-store.js";
import { SERVICE_CAPABILITY_MAP, SERVICE_PROVIDERS } from "./vtu-catalog.js";
import { getVtpassVariations, prepareVtpassCheckout, verifyVtpassCustomer } from "./vtpass-client.js";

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
      description: "Get the status of an agent linked to the authenticated Concordium wallet. Use its exact listed name or id.",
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
      name: "get_service_catalog",
      description: "Read current VTpass Sandbox data bundles, cable bouquets, or internet plans with their actual variation codes and prices. Always use these returned options instead of inventing plans or prices.",
      parameters: {
        type: "object",
        properties: {
          serviceId: { type: "string", enum: ["data", "cable", "internet"] },
          provider: { type: "string", minLength: 1, maxLength: 40 },
        },
        required: ["serviceId", "provider"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "verify_service_recipient",
      description: "Verify an electricity meter, cable smartcard, or Smile email directly with VTpass Sandbox before preparing a payment draft. Returns the verified customer or available Smile accounts; do not guess these results.",
      parameters: {
        type: "object",
        properties: {
          serviceId: { type: "string", enum: ["electricity", "cable", "internet"] },
          provider: { type: "string", minLength: 1, maxLength: 40 },
          recipient: { type: "string", minLength: 3, maxLength: 100 },
          meterType: { type: "string", enum: ["prepaid", "postpaid"] },
        },
        required: ["serviceId", "provider", "recipient"],
        additionalProperties: false,
      },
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
      description: "Prepare a real VTpass Sandbox airtime, data, electricity, cable TV, or internet checkout draft using the signed-in user's selected agent. For data, cable, and internet, first call get_service_catalog and ask the user to choose one returned plan; pass its exact variationCode and amountNgn. For electricity include meterType and contactPhone. For cable include contactPhone. For Smile internet include the accountId returned by verification and a contactPhone. Only ACTIVE registered agents with the correct capability are eligible. This never creates an order, charges funds, or fulfills a purchase.",
      parameters: {
        type: "object",
        properties: {
          serviceId: { type: "string", enum: Object.keys(SERVICE_CAPABILITY_MAP) },
          agentId: { type: "string", minLength: 1, maxLength: 120 },
          provider: { type: "string", minLength: 1, maxLength: 40 },
          recipient: { type: "string", minLength: 3, maxLength: 100 },
          amountNgn: { type: "integer", minimum: 50, maximum: 50000 },
          variationCode: { type: "string", minLength: 1, maxLength: 80 },
          meterType: { type: "string", enum: ["prepaid", "postpaid"] },
          contactPhone: { type: "string", minLength: 10, maxLength: 14 },
          accountId: { type: "string", minLength: 3, maxLength: 40 },
        },
        required: ["serviceId", "provider", "recipient", "amountNgn"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "prepare_ccd_transfer",
      description: "Prepare a Concordium Testnet CCD transfer draft to another account or a verified active Agent Registry badge. Provide the exact Base58 account or badge address and amount in CCD. A badge address is resolved to its verified owner account. Never submits a transaction automatically.",
      parameters: {
        type: "object",
        properties: {
          toAddress: { type: "string", minLength: 16, maxLength: 64 },
          amountCcd: { type: "number", minimum: 0.01, maximum: 1000 },
          memo: { type: "string", maxLength: 120 },
        },
        required: ["toAddress", "amountCcd"],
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

function findOwnedAgent(agents, reference) {
  const query = typeof reference === "string" ? reference.trim().toLocaleLowerCase() : "";
  if (!query) return null;
  return agents.find((agent) => agent.id.toLocaleLowerCase() === query)
    || agents.find((agent) => agent.name.trim().toLocaleLowerCase() === query)
    || null;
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
  const getOwnedAgents = async () => {
    return ensureChatOwnedAgents(user, accountAddress, store);
  };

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
    const ownedAgents = await getOwnedAgents();
    return { agents: ownedAgents.map(exposeAgent) };
  }
  if (name === "get_agent_status") {
    if (!user) throw new HttpError(403, "CHAT_OWNER_PROFILE_NOT_FOUND", "Complete Concordium ID onboarding to access your agents.");
    requireOwner(user, accountAddress);
    const ownedAgents = await getOwnedAgents();
    const agent = findOwnedAgent(ownedAgents, args.agentId);
    if (!agent) {
      throw new HttpError(404, "CHAT_AGENT_NOT_FOUND", `That agent isn't linked to this wallet in AgentVTU. Available agents: ${ownedAgents.map((item) => `${item.name} (${item.verification_status})`).join(", ") || "none"}.`);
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
  if (name === "get_service_catalog") {
    if (!SERVICE_PROVIDERS[args.serviceId]?.includes(args.provider)) {
      throw new HttpError(400, "CHAT_SERVICE_UNAVAILABLE", "Choose a connected provider for data, cable TV, or internet.");
    }
    return { serviceId: args.serviceId, provider: args.provider, ...(await getVtpassVariations({ serviceId: args.serviceId, provider: args.provider })) };
  }
  if (name === "verify_service_recipient") {
    const isSupportedVerify = args.serviceId === "electricity"
      || args.serviceId === "cable"
      || (args.serviceId === "internet" && args.provider === "Smile");
    if (!isSupportedVerify || !SERVICE_PROVIDERS[args.serviceId]?.includes(args.provider)) {
      throw new HttpError(400, "CHAT_VERIFICATION_UNAVAILABLE", "That service does not have a VTpass recipient verification step.");
    }
    const verified = await verifyVtpassCustomer({
      serviceId: args.serviceId,
      provider: args.provider,
      recipient: args.recipient,
      meterType: args.meterType,
    });
    return {
      customerName: verified.customerName,
      address: verified.address,
      meterType: verified.meterType,
      minPurchaseAmount: verified.minPurchaseAmount,
      canVend: verified.canVend,
      accounts: verified.accounts,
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
    const ownedAgents = await getOwnedAgents();
    const requestedAgentId = typeof args.agentId === "string" && args.agentId.trim()
      ? args.agentId.trim()
      : selectedAgentId;
    const agent = findOwnedAgent(ownedAgents, requestedAgentId);
    if (!agent) {
      throw new HttpError(404, "CHAT_AGENT_NOT_FOUND", `Choose an agent linked to this wallet in AgentVTU. Available agents: ${ownedAgents.map((item) => `${item.name} (${item.verification_status})`).join(", ") || "none"}.`);
    }
    if (agent.verification_status !== "ACTIVE" || !agent.concordium_registry_token) {
      throw new HttpError(403, "CHAT_AGENT_NOT_ACTIVE", "Only an active, registered agent can prepare a protected commerce action.");
    }

    const serviceId = args.serviceId;
    const capability = SERVICE_CAPABILITY_MAP[serviceId];
    if (!capability || !SERVICE_PROVIDERS[serviceId]?.includes(args.provider)) {
      throw new HttpError(400, "CHAT_SERVICE_UNAVAILABLE", "Choose a provider with a connected VTpass Sandbox flow.");
    }
    if (
      typeof args.recipient !== "string" ||
      args.recipient.trim().length < 3 ||
      args.recipient.trim().length > 100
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

    const serviceDetails = await prepareVtpassCheckout({
      serviceId,
      provider: args.provider,
      recipient: args.recipient.trim(),
      amountNgn,
      serviceDetails: {
        variationCode: args.variationCode,
        meterType: args.meterType,
        contactPhone: args.contactPhone,
        accountId: args.accountId,
        subscriptionType: "change",
      },
    });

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
        serviceDetails,
        agentId: agent.id,
        agentName: agent.name,
        requiresUserApproval: true,
      },
      note: "Draft prepared only. No order was created, and no payment or fulfillment was performed.",
    };
  }

  if (name === "prepare_ccd_transfer") {
    const recipientAddress = String(args.toAddress || "").trim();
    let toAddress = recipientAddress;
    let recipientAgent = null;
    try {
      AccountAddress.fromBase58(toAddress);
    } catch {
      if (!/^[1-9A-HJ-NP-Za-km-z]{16,64}$/.test(recipientAddress)) {
        throw new HttpError(400, "INVALID_RECIPIENT_ADDRESS", "Provide a valid Concordium account address or active Agent Registry badge address.");
      }
      const registry = await lookupRegistry(recipientAddress);
      if (
        registry.network !== "testnet" ||
        registry.status !== "Active" ||
        registry.verified !== true ||
        typeof registry.ownerAccount !== "string"
      ) {
        throw new HttpError(400, "RECIPIENT_AGENT_NOT_ACTIVE", "That Agent Registry badge is not verified as an active Testnet agent.");
      }
      toAddress = registry.ownerAccount;
      try {
        AccountAddress.fromBase58(toAddress);
      } catch {
        throw new HttpError(502, "RECIPIENT_AGENT_OWNER_INVALID", "The Registry returned an invalid owner account for that agent.");
      }
      recipientAgent = {
        badgeAddress: recipientAddress,
        verified: true,
      };
    }
    if (toAddress === accountAddress) {
      throw new HttpError(400, "CCD_SELF_TRANSFER", "Choose a recipient account that is different from your own.");
    }
    const amountText = String(args.amountCcd ?? "");
    const amountParts = amountText.match(/^(0|[1-9]\d*)(?:\.(\d{1,6}))?$/);
    if (!amountParts) {
      throw new HttpError(400, "INVALID_CCD_AMOUNT", "Enter a CCD amount with up to six decimal places.");
    }
    const amountMicroCcd = Number(amountParts[1]) * 1_000_000
      + Number((amountParts[2] || "").padEnd(6, "0"));
    if (!Number.isSafeInteger(amountMicroCcd) || amountMicroCcd < 10_000 || amountMicroCcd > 1_000_000_000) {
      throw new HttpError(400, "INVALID_CCD_AMOUNT", "Amount must be between 0.01 and 1000 CCD.");
    }
    return {
      draft: {
        id: crypto.randomUUID(),
        kind: "ccd_transfer",
        toAddress,
        recipientAgent,
        amountCcd: amountMicroCcd / 1_000_000,
        amountMicroCcd,
        requiresUserApproval: true,
      },
      note: "CCD transfer draft prepared only. Ask the user to review the recipient and amount in the in-chat card, then approve the transfer in Concordium Wallet. No transaction has been submitted.",
    };
  }

  throw new HttpError(400, "CHAT_TOOL_NOT_FOUND", "That Chat tool is not available.");
}
