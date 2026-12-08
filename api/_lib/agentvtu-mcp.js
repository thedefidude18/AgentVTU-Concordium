import crypto from "node:crypto";
import { AccountAddress, ConcordiumGRPCWebClient } from "@concordium/web-sdk";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { HttpError } from "../_shared.js";
import { CONCORDIUM_ADDRESS_PATTERN, lookupTestnetConcordiumBadge } from "../concordium-badge.js";
import { executeChatTool } from "./chat-tools.js";
import { getIdentityStore } from "./identity-store.js";
import { createVtuPurchaseService } from "../vtu-purchase.js";
import { getVtpassVariations } from "./vtpass-client.js";
import { SERVICE_PROVIDERS } from "./vtu-catalog.js";
import { verifyTestnetTransactionOnChain } from "./x402-concordium.js";

const TESTNET_GRPC_URL = "https://grpc.testnet.concordium.com";
const TESTNET_GRPC_PORT = 20000;

const PUBLIC_SECURITY = { securitySchemes: [{ type: "noauth" }] };
const READ_SECURITY = { securitySchemes: [{ type: "oauth2", scopes: ["vtu:read"] }] };
const CHECKOUT_SECURITY = { securitySchemes: [{ type: "oauth2", scopes: ["vtu:checkout"] }] };
const TRANSFER_SECURITY = { securitySchemes: [{ type: "oauth2", scopes: ["vtu:transfer"] }] };

const EMPTY = z.object({});
const SERVICE_ID = z.enum(["airtime", "data", "electricity", "cable", "internet"]);

function ok(data) {
  return { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data };
}

function failed(error) {
  const body = error instanceof HttpError
    ? { code: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) }
    : { code: "INTERNAL_ERROR", message: "AgentVTU could not complete this operation." };
  return { content: [{ type: "text", text: JSON.stringify({ error: body }) }], isError: true };
}

function register(server, name, config, callback) {
  server.registerTool(name, config, async (args) => {
    try { return await callback(args || {}); } catch (error) { return failed(error); }
  });
}

function requireAuth(auth, scope) {
  if (!auth?.authenticated) throw new HttpError(401, "MCP_AUTH_REQUIRED", "Connect an AgentVTU account before using this tool.");
  if (!auth.scopes.has(scope)) throw new HttpError(403, "MCP_SCOPE_REQUIRED", `This tool requires the ${scope} permission.`);
}

function tidyAgent(agent) {
  return {
    id: agent.id,
    name: agent.name,
    purpose: agent.purpose,
    status: agent.verification_status,
    registryStatus: agent.registry_status,
    badgeAddress: agent.concordium_registry_token || null,
    agentCardUrl: agent.agent_card_url || null,
    permissions: agent.permissions_json || {},
  };
}

export function createAgentVtuMcpServer({
  auth = null,
  store = getIdentityStore(),
  lookupRegistry = lookupTestnetConcordiumBadge,
  grpcClientFactory = () => new ConcordiumGRPCWebClient(TESTNET_GRPC_URL, TESTNET_GRPC_PORT),
  verifyTransfer = verifyTestnetTransactionOnChain,
  purchaseService = createVtuPurchaseService({ store }),
} = {}) {
  const server = new McpServer(
    { name: "agentvtu", version: "1.0.0" },
    { instructions: "AgentVTU tools support live VTpass Sandbox services and Concordium Testnet accounts. Never invent provider plans, customer verification, payment, or fulfillment results. Checkout tools only create an unpaid quote; the user must review it and approve the CCD transfer in Concordium Wallet. A transaction hash must be confirmed on-chain before VTpass fulfillment is requested. Direct agent-to-agent CCD transfers are prepared for the user's wallet and are never signed by this server. Bookings and gift cards are not connected." },
  );

  register(server, "get_service_catalog", {
    title: "Get AgentVTU service catalog",
    description: "List real VTpass Sandbox services and providers. For data, cable TV, or internet, pass serviceId and provider to load the live VTpass plan names, variation codes, and prices. Bookings and gift cards are unavailable.",
    inputSchema: {
      serviceId: SERVICE_ID.optional(),
      provider: z.string().trim().min(1).max(40).optional(),
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    _meta: PUBLIC_SECURITY,
  }, async ({ serviceId, provider }) => {
    if (serviceId && !SERVICE_PROVIDERS[serviceId]) throw new HttpError(400, "SERVICE_UNAVAILABLE", "This AgentVTU service is not connected.");
    if (provider && (!serviceId || !SERVICE_PROVIDERS[serviceId]?.includes(provider))) throw new HttpError(400, "PROVIDER_UNAVAILABLE", "That provider is not available for the selected service.");
    if (serviceId && provider && ["data", "cable", "internet"].includes(serviceId)) {
      const live = await getVtpassVariations({ serviceId, provider });
      return ok({ serviceId, provider, mode: "vtpass-sandbox", ...live });
    }
    const services = serviceId
      ? [{ serviceId, providers: SERVICE_PROVIDERS[serviceId] }]
      : Object.entries(SERVICE_PROVIDERS).map(([id, providers]) => ({ serviceId: id, providers }));
    return ok({ mode: "vtpass-sandbox", services, unavailable: ["bookings", "giftcard"], note: "Services listed here are supported by the currently configured VTpass Sandbox integration. Dynamic plans are returned only from VTpass." });
  });

  register(server, "verify_agent_badge", {
    title: "Verify Concordium agent badge",
    description: "Check a CIS-2 badge against the official Concordium Testnet Agent Registry, including active status, owner, and Agent Card integrity.",
    inputSchema: { badgeAddress: z.string().trim().regex(CONCORDIUM_ADDRESS_PATTERN) },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    _meta: PUBLIC_SECURITY,
  }, async ({ badgeAddress }) => {
    const result = await lookupRegistry(badgeAddress);
    if (result.lookupType !== "badge") throw new HttpError(502, "REGISTRY_RESPONSE_INVALID", "The Concordium Registry returned an account result for a badge lookup.");
    return ok(result);
  });

  register(server, "verify_account_agents", {
    title: "Verify agents for Concordium account",
    description: "Check the badges associated with a Concordium owner account against the official Testnet Agent Registry.",
    inputSchema: { accountAddress: z.string().trim().regex(CONCORDIUM_ADDRESS_PATTERN) },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    _meta: PUBLIC_SECURITY,
  }, async ({ accountAddress }) => {
    const result = await lookupRegistry(accountAddress);
    if (result.lookupType !== "account") throw new HttpError(502, "REGISTRY_RESPONSE_INVALID", "The Concordium Registry returned a badge result for an account lookup.");
    return ok(result);
  });

  register(server, "search_registered_agents", {
    title: "Find AgentVTU agents",
    description: "Search the public AgentVTU agent directory for active agents and their public Registry badge addresses. Verify a chosen badge live before an A2A transfer or service action. Owner wallet addresses are never included in directory results.",
    inputSchema: { query: z.string().trim().max(80).optional() },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    _meta: PUBLIC_SECURITY,
  }, async ({ query }) => {
    if (process.env.NODE_ENV === "production" && !process.env.DATABASE_URL) throw new HttpError(503, "AGENT_DIRECTORY_UNAVAILABLE", "The persistent AgentVTU directory database is not configured.");
    const normalizedQuery = String(query || "").trim().toLowerCase();
    const agents = await store.listAllAgents();
    return ok({
      agents: agents
        .filter((agent) => agent.verification_status === "ACTIVE" && agent.concordium_registry_token)
        .filter((agent) => !normalizedQuery || `${agent.name} ${agent.purpose} ${agent.id}`.toLowerCase().includes(normalizedQuery))
        .slice(0, 50)
        .map((agent) => ({ id: agent.id, name: agent.name, purpose: agent.purpose, badgeAddress: agent.concordium_registry_token, agentCardUrl: agent.agent_card_url || null })),
      note: "Directory entries are candidates. Use verify_agent_badge to confirm the badge status and owner live before acting.",
    });
  });

  register(server, "get_profile", {
    title: "Get connected AgentVTU profile",
    description: "Return the stable identity represented by this authenticated AgentVTU connection.",
    inputSchema: EMPTY,
    outputSchema: z.object({ id: z.string().min(1), nickname: z.string() }).strict(),
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    _meta: { ...READ_SECURITY, "openai/profile": true },
  }, async () => {
    requireAuth(auth, "vtu:read");
    const user = await store.getUserByAccount(auth.accountAddress);
    const profileId = `ccd_${crypto.createHash("sha256").update(auth.accountAddress).digest("hex").slice(0, 32)}`;
    const profile = { id: profileId, nickname: `Concordium Testnet · ${auth.accountAddress.slice(0, 8)}…${auth.accountAddress.slice(-6)}` };
    return ok(profile);
  });

  register(server, "get_identity_status", {
    title: "Get Concordium ID status",
    description: "Read the connected wallet's AgentVTU identity verification status.",
    inputSchema: EMPTY,
    annotations: { readOnlyHint: true, destructiveHint: false },
    _meta: READ_SECURITY,
  }, async () => {
    requireAuth(auth, "vtu:read");
    const user = await store.getUserByAccount(auth.accountAddress);
    return ok({ network: "testnet", accountAddress: auth.accountAddress, identityStatus: user?.concordium_identity_status || "UNVERIFIED", verifiedAt: user?.verified_at || null });
  });

  register(server, "list_my_agents", {
    title: "List my AgentVTU agents",
    description: "List the signed-in owner's persisted AgentVTU agents, including status, Registry badge, and configured permissions.",
    inputSchema: EMPTY,
    annotations: { readOnlyHint: true, destructiveHint: false },
    _meta: READ_SECURITY,
  }, async () => {
    requireAuth(auth, "vtu:read");
    const user = await store.getUserByAccount(auth.accountAddress);
    if (!user) return ok({ identityStatus: "UNVERIFIED", agents: [] });
    const result = await executeChatTool({ name: "list_my_agents", accountAddress: auth.accountAddress, store });
    return ok({ agents: result.agents || [] });
  });

  register(server, "get_wallet_balance", {
    title: "Get live CCD balance",
    description: "Read the connected Concordium Testnet account's live CCD balance from the chain.",
    inputSchema: EMPTY,
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    _meta: READ_SECURITY,
  }, async () => {
    requireAuth(auth, "vtu:read");
    let account;
    try { account = AccountAddress.fromBase58(auth.accountAddress); } catch { throw new HttpError(401, "MCP_ACCOUNT_INVALID", "The connected Concordium account could not be parsed."); }
    const info = await grpcClientFactory().getAccountInfo(account);
    const microCcd = Number(info?.accountAmount?.microCcdAmount ?? 0);
    if (!Number.isFinite(microCcd)) throw new HttpError(502, "BALANCE_UNAVAILABLE", "The live Concordium Testnet balance could not be read.");
    return ok({ network: "testnet", accountAddress: auth.accountAddress, balanceCcd: microCcd / 1_000_000, checkedAt: new Date().toISOString() });
  });

  register(server, "get_recent_orders", {
    title: "Get recent service orders",
    description: "Read recent service order statuses, CCD settlement links, and VTpass references. Recipient identifiers are not returned.",
    inputSchema: EMPTY,
    annotations: { readOnlyHint: true, destructiveHint: false },
    _meta: READ_SECURITY,
  }, async () => {
    requireAuth(auth, "vtu:read");
    const user = await store.getUserByAccount(auth.accountAddress);
    if (!user) return ok({ orders: [] });
    const orders = await store.listVtuOrdersByUser(user.id);
    return ok({ orders: orders.slice(0, 20).map((order) => ({
      id: order.id,
      serviceId: order.service_id,
      provider: order.provider,
      amountNgn: Number(order.amount_ngn),
      amountMicroCcd: Number(order.amount_micro_ccd),
      paymentStatus: order.payment_status,
      fulfillmentStatus: order.fulfillment_status,
      transactionHash: order.tx_hash || null,
      explorerUrl: order.tx_hash ? `https://ccdexplorer.io/testnet/transaction/${order.tx_hash}` : null,
      vtpassRequestId: order.vtpass_request_id || null,
      createdAt: order.created_at,
    })) });
  });

  register(server, "requery_service_order", {
    title: "Check VTpass order status",
    description: "Requery the existing VTpass request ID for one of the connected owner's already-settled service orders. This is a status lookup only; it never submits another purchase.",
    inputSchema: { orderId: z.string().trim().min(5).max(80) },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    _meta: CHECKOUT_SECURITY,
  }, async ({ orderId }) => {
    requireAuth(auth, "vtu:checkout");
    const user = await store.getUserByAccount(auth.accountAddress);
    if (!user) throw new HttpError(404, "ORDER_NOT_FOUND", "No AgentVTU owner profile is linked to this wallet.");
    const result = await purchaseService.requeryOrder({ userId: user.id, ownerAccount: auth.accountAddress, orderId });
    return ok({
      orderId: result.order.id,
      paymentStatus: result.order.payment_status,
      fulfillmentStatus: result.order.fulfillment_status,
      vtpassRequestId: result.fulfillment.requestId || result.order.vtpass_request_id || null,
      vtpassCode: result.fulfillment.code || null,
      vtpassStatus: result.fulfillment.status || null,
      vtpassTransactionId: result.fulfillment.transactionId || null,
      transactionHash: result.settlement.txHash,
      explorerUrl: result.settlement.ccdExplorerUrl,
      checkedAt: result.fulfillment.checkedAt || null,
      alreadyFulfilled: result.alreadyFulfilled === true,
    });
  });

  register(server, "verify_service_recipient", {
    title: "Verify a service recipient",
    description: "Verify an electricity meter, cable TV smartcard, or Smile email with VTpass Sandbox before preparing a checkout. Returns customer details, so requires the user's authorization.",
    inputSchema: {
      serviceId: z.enum(["electricity", "cable", "internet"]),
      provider: z.string().trim().min(1).max(40),
      recipient: z.string().trim().min(3).max(100),
      meterType: z.enum(["prepaid", "postpaid"]).optional(),
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    _meta: CHECKOUT_SECURITY,
  }, async (args) => {
    requireAuth(auth, "vtu:checkout");
    const result = await executeChatTool({ name: "verify_service_recipient", arguments: args, accountAddress: auth.accountAddress, store });
    return ok(result);
  });

  register(server, "prepare_service_checkout", {
    title: "Prepare a VTU checkout quote",
    description: "Create a real unpaid VTpass Sandbox checkout quote for airtime, data, electricity, cable TV, or internet. agentId is the active sending agent; the recipient phone/account is normally a customer. Omit recipientAgentId for ordinary purchases, even when selecting a specific sending agent. Set it only when the user explicitly requests service for a different registered agent and confirms that agent and the exact phone/account number to be served. For data, cable, and internet, use the exact current get_service_catalog variationCode, variationName, and amountNgn; refresh the catalog for an earlier-turn selection and never parse the charge from the plan name. Uses live VTpass verification/catalog and creates a pending order plus x402 v2 CCD payment requirements; it does not send payment or call VTpass fulfillment. The client must show the exact quote and obtain user approval, then use the Concordium exact client signer to create a partially signed sponsored V1 transaction for the x402 PAYMENT-SIGNATURE payload.",
    inputSchema: {
      serviceId: SERVICE_ID,
      provider: z.string().trim().min(1).max(40),
      recipient: z.string().trim().min(3).max(100),
      amountNgn: z.number().int().min(50).max(50000),
      agentId: z.string().trim().min(1).max(120).describe("The active AgentVTU agent sending the purchase. The phone/account recipient is normally a customer."),
      recipientConfirmed: z.literal(true),
      recipientAgentId: z.string().trim().min(1).max(120).optional().describe("Only set when the user explicitly requests service for a different registered AgentVTU agent. Omit for ordinary purchases."),
      variationCode: z.string().trim().min(1).max(80).optional(),
      variationName: z.string().trim().min(1).max(160).optional(),
      meterType: z.enum(["prepaid", "postpaid"]).optional(),
      contactPhone: z.string().trim().min(10).max(14).optional(),
      accountId: z.string().trim().min(1).max(40).optional(),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    _meta: CHECKOUT_SECURITY,
  }, async (args) => {
    requireAuth(auth, "vtu:checkout");
    const user = await store.getUserByAccount(auth.accountAddress);
    if (!user) throw new HttpError(403, "OWNER_PROFILE_REQUIRED", "Complete AgentVTU Concordium ID setup before creating a checkout.");
    const prepared = await executeChatTool({
      name: "prepare_commerce_action",
      arguments: args,
      accountAddress: auth.accountAddress,
      selectedAgentId: args.agentId,
      store,
      lookupRegistry,
    });
    const draft = prepared.draft;
    const quote = await purchaseService.processPurchase({
      userId: user.id,
      ownerAccount: auth.accountAddress,
      agentId: draft.agentId,
      serviceId: draft.serviceId,
      provider: draft.provider,
      recipient: draft.recipient,
      amountNgn: draft.amountNgn,
      serviceDetails: draft.serviceDetails,
    });
    if (quote.status !== 402) throw new HttpError(502, "QUOTE_UNEXPECTED", "AgentVTU did not return a payment quote.");
    return ok({
      orderId: quote.body.orderId,
      paymentStatus: "PAYMENT_REQUIRED",
      fulfillmentStatus: "PENDING",
      service: { serviceId: draft.serviceId, provider: draft.provider, recipient: draft.recipient, amountNgn: draft.amountNgn },
      senderAgent: { id: draft.agentId, name: draft.agentName },
      recipientAgent: draft.recipientAgent || null,
      serviceDetails: quote.body.serviceDetails,
      payment: {
        network: "Concordium Testnet",
        asset: "CCD",
        amountMicroCcd: quote.body.amountMicroCcd,
        amountCcd: quote.body.amountMicroCcd / 1_000_000,
        payTo: quote.body.x402.accepts?.[0]?.payTo,
        feePayer: quote.body.x402.accepts?.[0]?.extra?.feePayer,
        maxTimeoutSeconds: quote.body.x402.accepts?.[0]?.maxTimeoutSeconds,
        x402: quote.body.x402,
      },
      nextStep: "Show the exact CCD and NGN quote and obtain the user's approval. The x402 v2 client must create a signed transaction payload locally with the user's authorized Concordium signer; pass that full PaymentPayload with this orderId to complete_service_checkout. Never ask for or send the user's private key to this MCP server.",
    });
  });

  register(server, "complete_service_checkout", {
    title: "Confirm payment and fulfill checkout",
    description: "Verify and settle an x402 v2 Concordium Testnet exact payment for this owner's pending order. Provide the complete signed x402 PaymentPayload produced by a client-side Concordium signer. The server verifies the sender and quote, adds the facilitator's sponsor signature, submits the transaction, waits for finality, and only then requests VTpass Sandbox fulfillment. This tool never receives a private key.",
    inputSchema: {
      orderId: z.string().trim().min(5).max(80),
      paymentPayload: z.object({
        x402Version: z.literal(2),
        resource: z.record(z.string(), z.unknown()).optional(),
        accepted: z.record(z.string(), z.unknown()),
        payload: z.record(z.string(), z.unknown()),
      }).passthrough().describe("The complete x402 v2 PaymentPayload JSON, including accepted requirements and the sender-signed Concordium sponsored transaction."),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    _meta: CHECKOUT_SECURITY,
  }, async ({ orderId, paymentPayload }) => {
    requireAuth(auth, "vtu:checkout");
    const user = await store.getUserByAccount(auth.accountAddress);
    if (!user) throw new HttpError(403, "OWNER_PROFILE_REQUIRED", "The AgentVTU owner profile could not be found.");
    const order = await store.getVtuOrder(orderId);
    if (!order || order.user_id !== user.id) throw new HttpError(404, "ORDER_NOT_FOUND", "That checkout does not belong to the connected AgentVTU account.");
    if (order.payment_status === "SETTLED") {
      const previous = order.vtpass_response_json || {};
      const x402Settlement = order.service_details_json?.x402Settlement || {};
      return ok({
        orderId: order.id,
        paymentStatus: order.payment_status,
        fulfillmentStatus: order.fulfillment_status,
        transactionHash: order.tx_hash,
        explorerUrl: `https://ccdexplorer.io/testnet/transaction/${order.tx_hash}`,
        sponsorAccount: x402Settlement.sponsorAccount || null,
        settlementMode: x402Settlement.settlementMode || null,
        x402Version: x402Settlement.x402Version || 2,
        paymentScheme: x402Settlement.paymentScheme || "exact",
        vtpassRequestId: order.vtpass_request_id || null,
        vtpassStatus: previous.status || null,
        alreadySettled: true,
        fulfillmentRetrySent: false,
        nextStep: order.fulfillment_status === "FULFILLED"
          ? "This order is already fulfilled. No duplicate VTpass request was sent."
          : "This order is already paid. No duplicate VTpass request was sent; check the VTpass API Transactions page using the request ID before taking further action.",
      });
    }
    if (!paymentPayload || paymentPayload.x402Version !== 2 || !paymentPayload.accepted || !paymentPayload.payload) {
      throw new HttpError(400, "INVALID_X402_V2_PAYLOAD", "Provide the full x402 v2 PaymentPayload signed by the user's Concordium account.");
    }
    const signature = Buffer.from(JSON.stringify(paymentPayload), "utf8").toString("base64");
    const result = await purchaseService.processPurchase({
      userId: user.id,
      ownerAccount: auth.accountAddress,
      agentId: order.agent_id,
      serviceId: order.service_id,
      provider: order.provider,
      recipient: order.recipient,
      amountNgn: Number(order.amount_ngn),
      serviceDetails: order.service_details_json || {},
      paymentSignatureHeader: signature,
    });
    return ok({
      orderId: result.body.order.id,
      paymentStatus: result.body.order.payment_status,
      fulfillmentStatus: result.body.order.fulfillment_status,
      transactionHash: result.body.settlement.txHash,
      explorerUrl: result.body.settlement.ccdExplorerUrl,
      sponsorAccount: result.body.settlement.sponsorAccount,
      settlementMode: result.body.settlement.settlementMode,
      x402Version: 2,
      paymentScheme: "exact",
      vtpassRequestId: result.body.fulfillment.requestId || null,
      vtpassStatus: result.body.fulfillment.status,
      vtpassMode: result.body.fulfillment.mode,
    });
  });

  register(server, "prepare_agent_ccd_transfer", {
    title: "Prepare agent-to-agent CCD transfer",
    description: "Build a Concordium Testnet CCD transfer draft to a different active Registry agent. Checks the sender agent's permissions and recipient badge ownership. Returns exact recipient account and amount for the user to inspect and sign in Concordium Wallet; never sends it.",
    inputSchema: {
      senderAgentId: z.string().trim().min(1).max(120),
      recipientBadgeAddress: z.string().trim().regex(CONCORDIUM_ADDRESS_PATTERN),
      amountCcd: z.string().trim().regex(/^(0|[1-9]\d*)(?:\.\d{1,6})?$/),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    _meta: TRANSFER_SECURITY,
  }, async ({ senderAgentId, recipientBadgeAddress, amountCcd }) => {
    requireAuth(auth, "vtu:transfer");
    const user = await store.getUserByAccount(auth.accountAddress);
    if (!user) throw new HttpError(403, "OWNER_PROFILE_REQUIRED", "Complete AgentVTU Concordium ID setup before preparing an agent-to-agent transfer.");
    const result = await executeChatTool({
      name: "prepare_ccd_transfer",
      arguments: { toAddress: recipientBadgeAddress, senderAgentId, amountCcd },
      accountAddress: auth.accountAddress,
      selectedAgentId: senderAgentId,
      store,
      lookupRegistry,
    });
    return ok({ ...result.draft, note: result.note });
  });

  register(server, "confirm_agent_ccd_transfer", {
    title: "Verify and record agent transfer",
    description: "Verify an already-signed CCD transfer on Concordium Testnet to the selected active Agent Registry agent, then write the verified transfer and explorer URL into the persistent AgentVTU activity history. Pass the exact sender, recipient, and amount returned by prepare_agent_ccd_transfer. Does not initiate or sign the transfer.",
    inputSchema: {
      senderAgentId: z.string().trim().min(1).max(120),
      recipientBadgeAddress: z.string().trim().regex(CONCORDIUM_ADDRESS_PATTERN),
      amountCcd: z.string().trim().regex(/^(0|[1-9]\d*)(?:\.\d{1,6})?$/),
      transactionHash: z.string().trim().regex(/^[0-9a-f]{64}$/i),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    _meta: TRANSFER_SECURITY,
  }, async ({ senderAgentId, recipientBadgeAddress, amountCcd, transactionHash }) => {
    requireAuth(auth, "vtu:transfer");
    const user = await store.getUserByAccount(auth.accountAddress);
    if (!user || user.concordium_identity_status !== "VERIFIED") throw new HttpError(403, "OWNER_IDENTITY_REQUIRED", "Complete Concordium ID verification before recording an agent-to-agent transfer.");
    const draftResult = await executeChatTool({
      name: "prepare_ccd_transfer",
      arguments: { toAddress: recipientBadgeAddress, senderAgentId, amountCcd },
      accountAddress: auth.accountAddress,
      selectedAgentId: senderAgentId,
      store,
      lookupRegistry,
    });
    const draft = draftResult.draft;
    const amountMicroCcd = draft.amountMicroCcd;
    const verified = await verifyTransfer({
      txHash: transactionHash,
      expectedPayTo: draft.toAddress,
      expectedSender: auth.accountAddress,
      expectedAmountMicroCcd: amountMicroCcd,
    });
    if (verified.paidMicroCcd !== amountMicroCcd) throw new HttpError(403, "TRANSFER_AMOUNT_MISMATCH", "The on-chain transfer amount does not exactly match the approved AgentVTU draft.");
    const existing = (await store.listEvents({ userId: user.id })).find((event) => event.transaction_hash === verified.txHash && event.event_type === "A2A_CCD_TRANSFER_CONFIRMED");
    if (!existing) {
      await store.recordEvent({
        agentId: senderAgentId,
        userId: user.id,
        eventType: "A2A_CCD_TRANSFER_CONFIRMED",
        transactionHash: verified.txHash,
        verificationResult: {
          senderAgentId,
          senderAgentName: draft.agentName,
          recipientAgentId: draft.recipientAgent?.id || null,
          recipientAgentName: draft.recipientAgent?.name || "Verified Concordium agent",
          recipientBadgeAddress: draft.recipientAgent?.badgeAddress || recipientBadgeAddress,
          recipientOwnerAccount: draft.toAddress,
          amountMicroCcd,
          network: "testnet",
          onChainVerified: true,
        },
      });
    }
    return ok({
      recorded: true,
      duplicate: Boolean(existing),
      senderAgent: { id: senderAgentId, name: draft.agentName },
      recipientAgent: { id: draft.recipientAgent?.id || null, name: draft.recipientAgent?.name || "Verified Concordium agent", badgeAddress: draft.recipientAgent?.badgeAddress || recipientBadgeAddress, ownerAccount: draft.toAddress },
      amountCcd: draft.amountCcd,
      transactionHash: verified.txHash,
      explorerUrl: verified.ccdExplorerUrl,
      network: "testnet",
    });
  });

  register(server, "get_agent_activity", {
    title: "Get verified agent activity",
    description: "Read persistent AgentVTU owner activity, including on-chain confirmed A2A transfers with Concordium Explorer links.",
    inputSchema: { agentId: z.string().trim().min(1).max(120).optional() },
    annotations: { readOnlyHint: true, destructiveHint: false },
    _meta: READ_SECURITY,
  }, async ({ agentId }) => {
    requireAuth(auth, "vtu:read");
    const user = await store.getUserByAccount(auth.accountAddress);
    if (!user) return ok({ events: [] });
    if (agentId) {
      const agent = await store.getAgentById(agentId);
      if (!agent || agent.user_id !== user.id) throw new HttpError(404, "AGENT_NOT_FOUND", "That agent does not belong to the connected account.");
    }
    const events = await store.listEvents({ userId: user.id, ...(agentId ? { agentId } : {}) });
    return ok({ events: events.slice(0, 50).map((event) => ({
      id: event.id,
      agentId: event.agent_id,
      type: event.event_type,
      result: event.verification_result,
      transactionHash: event.transaction_hash || null,
      explorerUrl: event.transaction_hash ? `https://ccdexplorer.io/testnet/transaction/${event.transaction_hash}` : null,
      createdAt: event.created_at,
    })) });
  });

  return server;
}
