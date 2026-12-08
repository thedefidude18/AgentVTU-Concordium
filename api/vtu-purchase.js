import crypto from "node:crypto";
import { HttpError, json, queryValue, readJsonBody, sendHttpError } from "./_shared.js";
import { createAgentVerificationMiddleware } from "./_lib/agent-verification-middleware.js";
import { getIdentityStore } from "./_lib/identity-store.js";
import { fulfillWithVtpass } from "./_lib/vtpass-client.js";
import {
  buildPaymentRequiredChallenge,
  buildPaymentResponseHeader,
  ngnToMicroCcd,
  parsePaymentSignatureHeader,
  verifyAndSettleConcordiumPayment,
} from "./_lib/x402-concordium.js";
import { SERVICE_CAPABILITY_MAP, SERVICE_PROVIDERS } from "./_lib/vtu-catalog.js";

export function createVtuPurchaseService({
  store = getIdentityStore(),
  enforceAgentVerification = createAgentVerificationMiddleware({ store }),
  settlePayment = verifyAndSettleConcordiumPayment,
  fulfill = fulfillWithVtpass,
} = {}) {
  return {
    async listOrders(userId) {
      if (!userId) throw new HttpError(400, "USER_ID_REQUIRED", "A userId query parameter is required.");
      return store.listVtuOrdersByUser(userId);
    },

    async processPurchase({
      userId,
      ownerAccount,
      agentId,
      serviceId,
      provider,
      recipient,
      amountNgn,
      paymentSignatureHeader = null,
    }) {
      const capability = SERVICE_CAPABILITY_MAP[serviceId];
      if (!capability) {
        throw new HttpError(400, "INVALID_SERVICE", "Unsupported VTU service.");
      }
      if (!provider || typeof provider !== "string") {
        throw new HttpError(400, "PROVIDER_REQUIRED", "Select a service provider.");
      }
      if (!SERVICE_PROVIDERS[serviceId]?.includes(provider.trim())) {
        throw new HttpError(400, "INVALID_PROVIDER", "Select a provider supported for this service.");
      }
      if (!recipient || typeof recipient !== "string" || recipient.trim().length < 3) {
        throw new HttpError(400, "RECIPIENT_REQUIRED", "Enter a valid recipient phone, meter, smartcard, or email.");
      }
      const naira = Number(amountNgn);
      if (!Number.isFinite(naira) || naira < 50 || naira > 50000) {
        throw new HttpError(400, "INVALID_AMOUNT", "Amount must be between ₦50 and ₦50,000.");
      }

      // 1. Central Agent Verification Middleware (blocks unverified / non-ACTIVE / over-limit agents)
      const { user, agent } = await enforceAgentVerification({
        authenticatedUserId: userId,
        authenticatedOwnerAccount: ownerAccount,
        agentId,
        capability,
        amountNgn: naira,
      });

      // 2. If no x402 PAYMENT-SIGNATURE header, return 402 Payment Required challenge
      if (!paymentSignatureHeader) {
        const orderId = `vtu_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
        const amountMicroCcd = ngnToMicroCcd(naira);
        const { challenge, headerValue } = buildPaymentRequiredChallenge({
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
          recipient: recipient.trim(),
          amount_ngn: naira,
          amount_micro_ccd: amountMicroCcd,
          payment_status: "PAYMENT_REQUIRED",
          fulfillment_status: "PENDING",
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
            x402: challenge,
          },
        };
      }

      // 3. Verify & settle x402 payment on Concordium testnet
      const parsedSig = parsePaymentSignatureHeader(paymentSignatureHeader);
      const order = await store.getVtuOrder(parsedSig.orderId);
      if (!order || order.user_id !== user.id || order.agent_id !== agent.id) {
        throw new HttpError(404, "ORDER_NOT_FOUND", "x402 order not found for this user and agent.");
      }
      if (order.fulfillment_status === "FULFILLED") {
        throw new HttpError(409, "ORDER_ALREADY_FULFILLED", "This x402 order has already been settled and fulfilled.");
      }

      const settlement = await settlePayment({
        paymentSignature: parsedSig,
        expectedOrderId: order.id,
        expectedSender: user.concordium_account,
        expectedAmountMicroCcd: order.amount_micro_ccd,
      });

      await store.updateVtuOrder(order.id, {
        payment_status: "SETTLED",
        tx_hash: settlement.txHash,
      });

      // 4. Fulfill via VTpass sandbox
      const fulfillment = await fulfill({
        serviceId: order.service_id,
        provider: order.provider,
        recipient: order.recipient,
        amountNgn: order.amount_ngn,
      });

      const completedOrder = await store.updateVtuOrder(order.id, {
        fulfillment_status: "FULFILLED",
        vtpass_request_id: fulfillment.requestId,
        vtpass_response_json: fulfillment,
      });

      await store.recordEvent({
        agentId: agent.id,
        userId: user.id,
        eventType: "VTU_ORDER_FULFILLED",
        transactionHash: settlement.txHash,
        verificationResult: {
          orderId: order.id,
          serviceId: order.service_id,
          provider: order.provider,
          amountNgn: order.amount_ngn,
          amountMicroCcd: order.amount_micro_ccd,
          vtpassRequestId: fulfillment.requestId,
        },
      });

      const paymentResponseHeader = buildPaymentResponseHeader(settlement);
      return {
        status: 200,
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
      const userId = queryValue(req, "userId");
      const orders = await service.listOrders(userId);
      return json(res, 200, { orders });
    }

    if (req.method === "POST") {
      const body = await readJsonBody(req);
      const paymentSignatureHeader = req.headers["payment-signature"] || req.headers["x-payment"] || null;
      const result = await service.processPurchase({
        userId: body.userId,
        ownerAccount: body.ownerAccount,
        agentId: body.agentId,
        serviceId: body.serviceId,
        provider: body.provider,
        recipient: body.recipient,
        amountNgn: body.amountNgn,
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
