import assert from "node:assert/strict";
import test from "node:test";
import { createAgentVerificationMiddleware } from "./_lib/agent-verification-middleware.js";
import { createIdentityService } from "./_lib/concordium-identity-service.js";
import { createInMemoryStore } from "./_lib/identity-store.js";
import { createVtuPurchaseService } from "./vtu-purchase.js";

const OWNER_ACCOUNT = "4TB1nn7E2xQ5TiuyXYsFKdTpXjHhWsxhphjW5YR2Lzt77AARZS";
const BADGE_TOKEN = "JyP9WyvuUqADHx4rPBHnd";
const TX_HASH = "a".repeat(64);
const TEST_SPONSOR = "4z7YhWqTQh5bWc8VgHEGz8sP7F8vFZcx9rS3hN2Q5jTx";

function buildTestPaymentChallenge({ orderId, amountMicroCcd, resourceUrl, description }) {
  const challenge = {
    x402Version: 2,
    resource: { url: resourceUrl, description, mimeType: "application/json" },
    accepts: [{
      scheme: "exact",
      network: "ccd:4221332d34e1694168c2a0c0b3fd0f27",
      amount: String(amountMicroCcd),
      asset: "CCD",
      payTo: "test-treasury",
      maxTimeoutSeconds: 600,
      extra: { feePayer: TEST_SPONSOR, orderId },
    }],
  };
  return { challenge, headerValue: Buffer.from(JSON.stringify(challenge), "utf8").toString("base64") };
}

async function setupVerifiedActiveAgent() {
  const store = createInMemoryStore();
  const lookupRegistry = async (token) => ({
    lookupType: "badge",
    tokenAddress: token,
    tokenId: "1956",
    network: "testnet",
    status: "Active",
    ownerAccount: OWNER_ACCOUNT,
    verified: true,
    checks: { agentFound: true, active: true, chainMatches: true, cardIntegrity: true, ownerMatches: true, testnetContracts: true },
    issues: [],
  });
  const cardBuilder = async (input) => ({
    card: { name: input.name, url: input.agent_uri },
    canonicalJson: JSON.stringify({ name: input.name, url: input.agent_uri }),
    metadataHashHex: "0".repeat(64),
    tokenAddress: input.token_id == null ? null : "ccd:test",
  });
  const identityService = createIdentityService({
    store,
    verifyProof: async ({ expectedChallenge }) => ({
      verified: true,
      proofDigest: `digest_${expectedChallenge.slice(0, 12)}`,
    }),
    lookupRegistry,
    cardBuilder,
  });

  const { challenge } = await identityService.createIdentityChallenge({
    userId: "user-x402",
    concordiumAccount: OWNER_ACCOUNT,
  });
  await identityService.verifyIdentityPresentation({
    userId: "user-x402",
    challenge,
    presentationJson: { presentationContext: challenge },
  });
  const { agent } = await identityService.createAgent({
    userId: "user-x402",
    name: "Airtime & Giftcard Agent",
    purpose: "airtime",
    maxAmountNgn: 15000,
  });
  await identityService.submitAgentRegistration({
    userId: "user-x402",
    agentId: agent.id,
    concordiumRegistryToken: BADGE_TOKEN,
  });
  await identityService.verifyAndActivateAgent({
    userId: "user-x402",
    agentId: agent.id,
  });

  const enforceAgentVerification = createAgentVerificationMiddleware({ store, lookupRegistry });
  const vtuService = createVtuPurchaseService({
    store,
    enforceAgentVerification,
    createPaymentChallenge: buildTestPaymentChallenge,
    settlePayment: async ({ expectedOrderId, expectedAmountMicroCcd }) => ({
      settled: true,
      txHash: TX_HASH,
      paidMicroCcd: expectedAmountMicroCcd,
      ccdExplorerUrl: `https://ccdexplorer.io/testnet/transaction/${TX_HASH}`,
      settlementMode: "concordium-testnet-transfer",
      orderId: expectedOrderId,
    }),
    fulfill: async ({ serviceId, provider, recipient, amountNgn }) => ({
      requestId: "vtpass_req_001",
      mode: "vtpass-sandbox",
      status: "delivered",
      serviceId,
      provider,
      recipient,
      amountNgn,
    }),
  });

  return { store, agent, vtuService };
}

test("x402 purchase returns 402 PAYMENT-REQUIRED challenge then settles and fulfills with VTpass", async () => {
  const { store, agent, vtuService } = await setupVerifiedActiveAgent();

  // Step 1: No PAYMENT-SIGNATURE -> 402 challenge
  const challengeRes = await vtuService.processPurchase({
    userId: "user-x402",
    ownerAccount: OWNER_ACCOUNT,
    agentId: agent.id,
    serviceId: "airtime",
    provider: "MTN",
    recipient: "08031234567",
    amountNgn: 500,
  });

  assert.equal(challengeRes.status, 402);
  assert.ok(challengeRes.headers["PAYMENT-REQUIRED"]);
  assert.equal(challengeRes.body.code, "PAYMENT_REQUIRED");

  const orderId = challengeRes.body.orderId;
  const paymentPayload = {
    x402Version: 2,
    resource: challengeRes.body.x402.resource,
    accepted: challengeRes.body.x402.accepts[0],
    payload: { signedTransaction: { version: 1, header: {}, payload: {}, signatures: {} } },
  };
  const sigHeader = Buffer.from(JSON.stringify(paymentPayload), "utf8").toString("base64");

  // Step 2: Retry with PAYMENT-SIGNATURE -> settles on Concordium & fulfills with VTpass
  const fulfilledRes = await vtuService.processPurchase({
    userId: "user-x402",
    ownerAccount: OWNER_ACCOUNT,
    agentId: agent.id,
    serviceId: "airtime",
    provider: "MTN",
    recipient: "08031234567",
    amountNgn: 500,
    paymentSignatureHeader: sigHeader,
  });

  assert.equal(fulfilledRes.status, 200);
  assert.equal(fulfilledRes.body.order.payment_status, "SETTLED");
  assert.equal(fulfilledRes.body.order.fulfillment_status, "FULFILLED");
  assert.equal(fulfilledRes.body.settlement.txHash, TX_HASH);
  assert.equal(fulfilledRes.body.fulfillment.requestId, "vtpass_req_001");

  const orders = await store.listVtuOrdersByUser("user-x402");
  assert.equal(orders.length, 1);
});

test("x402 purchase blocks unverified user before issuing 402 challenge", async () => {
  const { store, vtuService } = await setupVerifiedActiveAgent();
  await store.upsertUser({ id: "unverified-user", concordium_account: OWNER_ACCOUNT });
  await assert.rejects(
    () => vtuService.processPurchase({
      userId: "unverified-user",
      agentId: "missing",
      serviceId: "airtime",
      provider: "MTN",
      recipient: "08011111111",
      amountNgn: 100,
    }),
    (err) => err.code === "HUMAN_OWNER_NOT_VERIFIED",
  );
});
