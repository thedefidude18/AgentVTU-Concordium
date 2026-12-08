import crypto from "node:crypto";
import { HttpError, json, queryValue, readJsonBody, sendHttpError } from "./_shared.js";
import { createAgentVerificationMiddleware } from "./_lib/agent-verification-middleware.js";
import { getIdentityStore } from "./_lib/identity-store.js";
import { lookupTestnetConcordiumBadge } from "./concordium-badge.js";
import { fulfillWithVtpass, getVtpassVariations, prepareVtpassCheckout, requeryVtpassTransaction, verifyVtpassCustomer } from "./_lib/vtpass-client.js";
import {
  buildPaymentRequiredChallenge,
  buildPaymentResponseHeader,
  buildSponsoredX402Transaction,
  ngnToMicroCcd,
  parsePaymentSignatureHeader,
  verifyAndSettleConcordiumPayment,
} from "./_lib/x402-concordium.js";
import { SERVICE_CAPABILITY_MAP, SERVICE_PROVIDERS } from "./_lib/vtu-catalog.js";

export function createVtuPurchaseService({
  store = getIdentityStore(),
  enforceAgentVerification = createAgentVerificationMiddleware({ store }),
  createPaymentChallenge = buildPaymentRequiredChallenge,
  verifyRecipientAgent = lookupTestnetConcordiumBadge,
  settlePayment = verifyAndSettleConcordiumPayment,
  fulfill = fulfillWithVtpass,
  requeryFulfillment = requeryVtpassTransaction,
} = {}) {
  return {
    async listOrders(userId) {
      if (!userId) throw new HttpError(400, "USER_ID_REQUIRED", "A userId query parameter is required.");
      return store.listVtuOrdersByUser(userId);
    },

    async requeryOrder({ userId, ownerAccount, orderId }) {
      const user = ownerAccount ? await store.getUserByAccount(ownerAccount) : await store.getUserById(userId);
      if (!user || user.id !== userId || user.concordium_account !== ownerAccount) {
        throw new HttpError(403, "ORDER_OWNER_MISMATCH", "The signed-in Concordium account does not own this service order.");
      }
      const order = await store.getVtuOrder(orderId);
      if (!order || order.user_id !== user.id) {
        throw new HttpError(404, "ORDER_NOT_FOUND", "That service order does not belong to the signed-in account.");
      }
      if (order.payment_status !== "SETTLED" || !order.tx_hash) {
        throw new HttpError(409, "ORDER_PAYMENT_NOT_SETTLED", "Only an order with a confirmed CCD settlement can be checked with VTpass.");
      }
      if (order.fulfillment_status === "FULFILLED") {
        return {
          order: { id: order.id, payment_status: order.payment_status, fulfillment_status: order.fulfillment_status, tx_hash: order.tx_hash, vtpass_request_id: order.vtpass_request_id },
          settlement: {
            txHash: order.tx_hash,
            ccdExplorerUrl: `https://ccdexplorer.io/testnet/transaction/${order.tx_hash}`,
            ...order.service_details_json?.x402Settlement,
          },
          fulfillment: order.vtpass_response_json || { outcome: "FULFILLED", status: "delivered", requestId: order.vtpass_request_id },
          alreadyFulfilled: true,
        };
      }
      if (!order.vtpass_request_id) {
        throw new HttpError(409, "VTPASS_REQUEST_ID_MISSING", "This settled order has no VTpass request ID to requery. No repeat purchase was sent.");
      }

      const fulfillment = await requeryFulfillment({ requestId: order.vtpass_request_id });
      const completedOrder = await store.updateVtuOrder(order.id, {
        fulfillment_status: fulfillment.outcome,
        vtpass_request_id: fulfillment.requestId || order.vtpass_request_id,
        vtpass_response_json: fulfillment,
      });
      if (fulfillment.outcome !== order.fulfillment_status) {
        await store.recordEvent({
          agentId: order.agent_id,
          userId: user.id,
          eventType: "VTU_ORDER_STATUS_REQUERIED",
          transactionHash: order.tx_hash,
          verificationResult: {
            orderId: order.id,
            serviceId: order.service_id,
            provider: order.provider,
            previousFulfillmentStatus: order.fulfillment_status,
            fulfillmentStatus: fulfillment.outcome,
            vtpassRequestId: fulfillment.requestId || order.vtpass_request_id,
            vtpassCode: fulfillment.code,
          },
        });
      }
      return {
        order: {
          id: completedOrder.id,
          payment_status: completedOrder.payment_status,
          fulfillment_status: completedOrder.fulfillment_status,
          tx_hash: completedOrder.tx_hash,
          vtpass_request_id: completedOrder.vtpass_request_id,
        },
        settlement: {
          txHash: completedOrder.tx_hash,
          ccdExplorerUrl: `https://ccdexplorer.io/testnet/transaction/${completedOrder.tx_hash}`,
          ...completedOrder.service_details_json?.x402Settlement,
        },
        fulfillment,
        alreadyFulfilled: false,
      };
    },

    async prepareSponsoredWalletPayment({ userId, ownerAccount, agentId, orderId }) {
      const user = ownerAccount ? await store.getUserByAccount(ownerAccount) : await store.getUserById(userId);
      if (!user || user.id !== userId || user.concordium_account !== ownerAccount) {
        throw new HttpError(403, "PAYMENT_OWNER_MISMATCH", "The signed-in Concordium account does not own this checkout.");
      }
      const order = await store.getVtuOrder(orderId);
      if (!order || order.user_id !== user.id || order.agent_id !== agentId) {
        throw new HttpError(404, "ORDER_NOT_FOUND", "That checkout order does not belong to this account and agent.");
      }
      if (order.payment_status !== "PAYMENT_REQUIRED" || order.tx_hash) {
        throw new HttpError(409, "ORDER_NOT_PAYABLE", "This order is no longer waiting for payment. Request a fresh quote if needed.");
      }

      const capability = SERVICE_CAPABILITY_MAP[order.service_id];
      if (!capability) throw new HttpError(400, "SERVICE_NOT_CONNECTED", "This service has no live fulfillment integration.");
      const { agent } = await enforceAgentVerification({
        authenticatedUserId: user.id,
        authenticatedOwnerAccount: ownerAccount,
        agentId: order.agent_id,
        capability,
        amountNgn: Number(order.amount_ngn),
      });
      const recipientAgent = order.service_details_json?.recipientAgent;
      if (recipientAgent) {
        if (!agent.permissions_json?.allowedCapabilities?.includes("agent_to_agent")) {
          throw new HttpError(403, "CHAT_A2A_CAPABILITY_REQUIRED", "The sending agent needs agent-to-agent permission for this recipient.");
        }
        const currentRecipient = await verifyRecipientAgent(recipientAgent.badgeAddress);
        if (
          currentRecipient.network !== "testnet"
          || currentRecipient.status !== "Active"
          || currentRecipient.verified !== true
          || currentRecipient.ownerAccount !== recipientAgent.ownerAccount
        ) {
          throw new HttpError(403, "RECIPIENT_AGENT_NOT_ACTIVE", "The recipient agent is no longer verified as active. Prepare a fresh Chat action.");
        }
      }

      const { challenge } = createPaymentChallenge({
        orderId: order.id,
        amountMicroCcd: order.amount_micro_ccd,
        resourceUrl: "/api/vtu-purchase",
        description: `${agent.name}: ${order.provider} ${order.service_id} (₦${order.amount_ngn})`,
        senderAccount: ownerAccount,
      });
      const requirement = challenge.accepts?.[0];
      if (!requirement) throw new HttpError(503, "X402_QUOTE_UNAVAILABLE", "A current x402 payment quote could not be rebuilt. Request a fresh quote.");
      const prepared = await buildSponsoredX402Transaction({
        senderAccount: ownerAccount,
        requirement,
        orderId: order.id,
      });
      return {
        orderId: order.id,
        requirement,
        resource: challenge.resource,
        sponsorAccount: prepared.sponsorAccount,
        payTo: prepared.payTo,
        signableTransaction: prepared.signableTransaction,
      };
    },

    async processPurchase({
      userId,
      ownerAccount,
      agentId,
      serviceId,
      provider,
      recipient,
      amountNgn,
      serviceDetails = {},
      paymentSignatureHeader = null,
    }) {
      const capability = SERVICE_CAPABILITY_MAP[serviceId];
      if (!capability) {
        throw new HttpError(400, "SERVICE_NOT_CONNECTED", "This service is not connected to a real VTpass fulfillment flow yet. No order or payment was created.");
      }
      if (!provider || typeof provider !== "string") {
        throw new HttpError(400, "PROVIDER_REQUIRED", "Select a service provider.");
      }
      if (!SERVICE_PROVIDERS[serviceId]?.includes(provider.trim())) {
        throw new HttpError(400, "INVALID_PROVIDER", "Select a provider supported for this service.");
      }
      if (!recipient || typeof recipient !== "string" || recipient.trim().length < 3 || recipient.trim().length > 100) {
        throw new HttpError(400, "RECIPIENT_REQUIRED", "Enter a valid recipient phone, meter, smartcard, or email.");
      }
      const orderRecipient = serviceId === "internet" && provider === "Smile"
        ? recipient.trim()
        : recipient.trim().replace(/\D/g, "");
      const naira = Number(amountNgn);
      if (!Number.isInteger(naira) || naira < 50 || naira > 50000) {
        throw new HttpError(400, "INVALID_AMOUNT", "Amount must be a whole-naira value between ₦50 and ₦50,000.");
      }

      // 1. Central Agent Verification Middleware (blocks unverified / non-ACTIVE / over-limit agents)
      const { user, agent } = await enforceAgentVerification({
        authenticatedUserId: userId,
        authenticatedOwnerAccount: ownerAccount,
        agentId,
        capability,
        amountNgn: naira,
      });
      if (
        serviceDetails?.recipientAgent
        && !agent.permissions_json?.allowedCapabilities?.includes("agent_to_agent")
      ) {
        throw new HttpError(403, "CHAT_A2A_CAPABILITY_REQUIRED", "The selected sending agent needs the agent_to_agent permission only when the service is for a different registered agent.");
      }

      // 2. If no x402 PAYMENT-SIGNATURE header, return 402 Payment Required challenge
      if (!paymentSignatureHeader) {
        let checkoutServiceDetails = serviceDetails || {};
        const recipientAgent = checkoutServiceDetails.recipientAgent;
        if (recipientAgent) {
          if (
            typeof recipientAgent.badgeAddress !== "string" ||
            recipientAgent.badgeAddress === agent.concordium_registry_token
          ) {
            throw new HttpError(400, "RECIPIENT_AGENT_INVALID", "Choose a different verified agent as the service recipient.");
          }
          const currentRegistry = await verifyRecipientAgent(recipientAgent.badgeAddress);
          if (
            currentRegistry.network !== "testnet" ||
            currentRegistry.status !== "Active" ||
            currentRegistry.verified !== true ||
            currentRegistry.checks?.cardIntegrity !== true ||
            !currentRegistry.ownerAccount
          ) {
            throw new HttpError(403, "RECIPIENT_AGENT_NOT_ACTIVE", "The selected recipient agent is no longer verified as active on Concordium Testnet.");
          }
          if (recipientAgent.ownerAccount && recipientAgent.ownerAccount !== currentRegistry.ownerAccount) {
            throw new HttpError(409, "RECIPIENT_AGENT_OWNER_CHANGED", "The recipient agent's verified owner changed. Prepare a fresh Chat action.");
          }
          checkoutServiceDetails = {
            ...checkoutServiceDetails,
            recipientAgent: {
              id: recipientAgent.id || null,
              name: recipientAgent.name || "Verified Concordium agent",
              badgeAddress: currentRegistry.tokenAddress,
              ownerAccount: currentRegistry.ownerAccount,
              agentCardUrl: recipientAgent.agentCardUrl || currentRegistry.agentUri || null,
              verified: true,
            },
          };
        }
        const preparedServiceDetails = await prepareVtpassCheckout({
          serviceId,
          provider: provider.trim(),
          recipient: orderRecipient,
          amountNgn: naira,
          serviceDetails: checkoutServiceDetails,
        });
        const orderId = `vtu_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
        const amountMicroCcd = ngnToMicroCcd(naira);
        const { challenge, headerValue } = createPaymentChallenge({
          orderId,
          amountMicroCcd,
          resourceUrl: "/api/vtu-purchase",
          description: `${agent.name}: ${provider} ${serviceId} (₦${naira})`,
          senderAccount: user.concordium_account,
        });
        const order = await store.createVtuOrder({
          id: orderId,
          user_id: user.id,
          agent_id: agent.id,
          service_id: serviceId,
          provider: provider.trim(),
          recipient: orderRecipient,
          amount_ngn: naira,
          amount_micro_ccd: amountMicroCcd,
          payment_status: "PAYMENT_REQUIRED",
          fulfillment_status: "PENDING",
          service_details_json: preparedServiceDetails,
        });

        return {
          status: 402,
          headers: {
            "PAYMENT-REQUIRED": headerValue,
            "Access-Control-Expose-Headers": "PAYMENT-REQUIRED, PAYMENT-RESPONSE",
          },
          body: {
            error: "Payment required via Concordium x402.",
            code: "PAYMENT_REQUIRED",
            orderId: order.id,
            amountMicroCcd,
            serviceDetails: preparedServiceDetails,
            x402: challenge,
          },
        };
      }

      // 3. Verify & settle x402 payment on Concordium testnet
      const parsedSig = parsePaymentSignatureHeader(paymentSignatureHeader);
      const x402OrderId = parsedSig?.accepted?.extra?.orderId;
      if (parsedSig?.x402Version !== 2 || typeof x402OrderId !== "string" || !x402OrderId) {
        throw new HttpError(400, "INVALID_X402_V2_PAYLOAD", "The PAYMENT-SIGNATURE header must contain the full x402 v2 payload for this checkout.");
      }
      const order = await store.getVtuOrder(x402OrderId);
      if (!order || order.user_id !== user.id || order.agent_id !== agent.id) {
        throw new HttpError(404, "ORDER_NOT_FOUND", "x402 order not found for this user and agent.");
      }
      if (order.fulfillment_status === "FULFILLED") {
        throw new HttpError(409, "ORDER_ALREADY_FULFILLED", "This x402 order has already been settled and fulfilled.");
      }
      if (order.payment_status === "SETTLED" || order.tx_hash) {
        throw new HttpError(409, "ORDER_ALREADY_SETTLED", "This CCD payment is already settled. Check the existing VTpass request status; AgentVTU will not submit a second purchase.", {
          orderId: order.id,
          fulfillmentStatus: order.fulfillment_status,
          vtpassRequestId: order.vtpass_request_id || null,
          txHash: order.tx_hash || null,
        });
      }

      const settlement = await settlePayment({
        paymentPayload: parsedSig,
        expectedOrderId: order.id,
        expectedSender: user.concordium_account,
        expectedAmountMicroCcd: order.amount_micro_ccd,
      });

      await store.updateVtuOrder(order.id, {
        payment_status: "SETTLED",
        tx_hash: settlement.txHash,
        service_details_json: {
          ...(order.service_details_json || {}),
          x402Settlement: {
            x402Version: 2,
            paymentScheme: "exact",
            settlementMode: settlement.settlementMode,
            sponsorAccount: settlement.sponsorAccount,
            payer: settlement.payer,
          },
        },
      });

      // 4. Fulfill via VTpass sandbox
      let fulfillment;
      try {
        fulfillment = await fulfill({
          serviceId: order.service_id,
          provider: order.provider,
          recipient: order.recipient,
          amountNgn: order.amount_ngn,
          serviceDetails: order.service_details_json || {},
        });
      } catch (error) {
        // Concordium is already settled. Preserve the payment and record the
        // unknown fulfillment state so it is never presented as a successful vend.
        const failedBeforeSubmission = ["VTPASS_PRODUCTION_BLOCKED", "VTPASS_CREDENTIALS_MISSING", "VTPASS_PRODUCT_UNSUPPORTED"].includes(error?.code);
        fulfillment = {
          outcome: failedBeforeSubmission ? "FAILED" : "PENDING",
          status: failedBeforeSubmission ? "VTpass request was not sent" : "fulfillment status unknown",
          mode: "vtpass-sandbox",
          error: {
            code: error?.code || "VTPASS_REQUEST_UNCONFIRMED",
            message: error instanceof Error ? error.message : "VTpass fulfillment could not be confirmed.",
          },
        };
      }

      const normalizedFulfillmentStatus = String(fulfillment.status || "").trim().toLowerCase();
      let outcome = fulfillment.outcome;
      if (!outcome) {
        if (fulfillment.code === "099") outcome = "PENDING";
        else if (fulfillment.code && fulfillment.code !== "000") outcome = "FAILED";
        else if (["delivered", "successful", "success", "completed", "transaction successful"].includes(normalizedFulfillmentStatus)) outcome = "FULFILLED";
        else outcome = "PENDING";
      }
      fulfillment.outcome = outcome;

      const completedOrder = await store.updateVtuOrder(order.id, {
        fulfillment_status: outcome,
        vtpass_request_id: fulfillment.requestId || null,
        vtpass_response_json: fulfillment,
      });

      await store.recordEvent({
        agentId: agent.id,
        userId: user.id,
        eventType: outcome === "FULFILLED"
          ? "VTU_ORDER_FULFILLED"
          : outcome === "FAILED" ? "VTU_ORDER_FULFILLMENT_FAILED" : "VTU_ORDER_FULFILLMENT_PENDING",
        transactionHash: settlement.txHash,
        verificationResult: {
          orderId: order.id,
          serviceId: order.service_id,
          provider: order.provider,
          amountNgn: order.amount_ngn,
          amountMicroCcd: order.amount_micro_ccd,
          vtpassRequestId: fulfillment.requestId,
          recipientAgent: order.service_details_json?.recipientAgent || null,
          x402Version: 2,
          paymentScheme: "exact",
          settlementMode: settlement.settlementMode,
          sponsorAccount: settlement.sponsorAccount,
          payer: settlement.payer,
        },
      });

      if (outcome === "FAILED") {
        const requestRef = fulfillment.requestId ? ` VTpass request ID: ${fulfillment.requestId}.` : "";
        const message = fulfillment.code === "016" && fulfillment.mode === "vtpass-sandbox" && order.service_id === "airtime" && order.provider === "MTN"
          ? `Concordium payment settled, but VTpass Sandbox simulated a failed MTN airtime purchase for this test number. Use 08011111111 to simulate a successful MTN Sandbox vend; this did not deliver airtime.${requestRef}`
          : fulfillment.code === "028"
          ? `Concordium payment settled, but VTpass rejected the service: this product is not whitelisted on your VTpass account (code 028). Enable the product under Whitelist Products in VTpass Sandbox, then requery this request or contact support to reconcile it. AgentVTU will not submit a second purchase for this settled order.${requestRef}`
          : `Concordium payment settled, but VTpass rejected the service${fulfillment.code ? ` (code ${fulfillment.code})` : ""}: ${fulfillment.responseDescription || fulfillment.status || "fulfillment failed"}.${requestRef}`;
        throw new HttpError(502, "VTPASS_FULFILLMENT_REJECTED", message, {
          orderId: order.id,
          fulfillmentStatus: "FAILED",
          vtpassRequestId: fulfillment.requestId || null,
          vtpassTransactionId: fulfillment.transactionId || null,
          vtpassCode: fulfillment.code || null,
          fulfillmentMode: fulfillment.mode || null,
          serviceId: order.service_id,
          provider: order.provider,
          txHash: settlement.txHash,
          ccdExplorerUrl: settlement.ccdExplorerUrl,
          sponsorAccount: settlement.sponsorAccount || null,
          settlementMode: settlement.settlementMode || null,
        });
      }

      const paymentResponseHeader = buildPaymentResponseHeader(settlement);
      return {
        status: outcome === "FULFILLED" ? 200 : 202,
        headers: {
          "PAYMENT-RESPONSE": paymentResponseHeader,
          "X-PAYMENT-RESPONSE": paymentResponseHeader,
          "Access-Control-Expose-Headers": "PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-PAYMENT-RESPONSE",
        },
        body: {
          order: completedOrder,
          settlement,
          fulfillment,
        },
      };
    },
  };
}

export default async function handler(req, res) {
  const service = createVtuPurchaseService();
  try {
    if (req.method === "GET") {
      if (queryValue(req, "action") === "catalog") {
        const serviceId = queryValue(req, "serviceId");
        const provider = queryValue(req, "provider");
        const catalog = await getVtpassVariations({ serviceId, provider });
        return json(res, 200, { serviceId, provider, ...catalog });
      }
      const userId = queryValue(req, "userId");
      const orders = await service.listOrders(userId);
      return json(res, 200, { orders });
    }

    if (req.method === "POST") {
      const body = await readJsonBody(req);
      if (body.action === "prepareSponsoredWalletPayment") {
        const result = await service.prepareSponsoredWalletPayment({
          userId: body.userId,
          ownerAccount: body.ownerAccount,
          agentId: body.agentId,
          orderId: body.orderId,
        });
        return json(res, 200, result);
      }
      if (body.action === "requeryFulfillment") {
        const result = await service.requeryOrder({
          userId: body.userId,
          ownerAccount: body.ownerAccount,
          orderId: body.orderId,
        });
        return json(res, 200, result);
      }
      if (body.action === "verifyCustomer") {
        const capability = SERVICE_CAPABILITY_MAP[body.serviceId];
        if (!capability || !SERVICE_PROVIDERS[body.serviceId]?.includes(body.provider)) {
          throw new HttpError(400, "SERVICE_NOT_CONNECTED", "This service/provider has no AgentVTU fulfillment integration.");
        }
        const supportsVerification = body.serviceId === "electricity"
          || body.serviceId === "cable"
          || (body.serviceId === "internet" && body.provider === "Smile");
        if (!supportsVerification) {
          throw new HttpError(400, "CUSTOMER_VERIFICATION_UNAVAILABLE", "This product does not use a VTpass customer verification step.");
        }
        await enforceAgentVerification({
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
      }
      const paymentSignatureHeader = req.headers["payment-signature"] || req.headers["x-payment"] || null;
      const result = await service.processPurchase({
        userId: body.userId,
        ownerAccount: body.ownerAccount,
        agentId: body.agentId,
        serviceId: body.serviceId,
        provider: body.provider,
        recipient: body.recipient,
        amountNgn: body.amountNgn,
        serviceDetails: body.serviceDetails || {},
        paymentSignatureHeader,
      });
      return json(res, result.status, result.body, result.headers);
    }

    res.setHeader("Allow", "GET, POST");
    return json(res, 405, { error: "Method not allowed." });
  } catch (error) {
    return sendHttpError(res, error);
  }
}
