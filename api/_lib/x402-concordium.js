import { ConcordiumGRPCWebClient, TransactionHash } from "@concordium/web-sdk";
import { HttpError } from "../_shared.js";

export const CONCORDIUM_TESTNET_NETWORK = "ccd:4221332d34e1694168c2a0c0b3fd0f27";
export const DEFAULT_TREASURY_ACCOUNT = "4TB1nn7E2xQ5TiuyXYsFKdTpXjHhWsxhphjW5YR2Lzt77AARZS";
const TESTNET_GRPC_URL = "https://grpc.testnet.concordium.com";
const TESTNET_GRPC_PORT = 20000;
const PAYMENT_TTL_MS = 10 * 60 * 1000;

/**
 * Converts NGN amount to testnet microCCD (100 NGN = 1 CCD = 1_000_000 microCCD).
 */
export function ngnToMicroCcd(amountNgn) {
  const naira = Math.max(50, Number(amountNgn) || 50);
  return Math.round((naira / 100) * 1_000_000);
}

export function buildPaymentRequiredChallenge({ orderId, amountMicroCcd, resourceUrl, description }) {
  const payTo = process.env.CONCORDIUM_TREASURY_ACCOUNT || DEFAULT_TREASURY_ACCOUNT;
  const feePayer = process.env.CONCORDIUM_SPONSOR_ACCOUNT || null;
  const challenge = {
    x402Version: 1,
    accepts: [{
      scheme: "exact",
      network: CONCORDIUM_TESTNET_NETWORK,
      asset: "CCD",
      maxAmountRequired: String(amountMicroCcd),
      payTo,
      extra: {
        ...(feePayer ? { feePayer, sponsored: true } : {}),
        concordiumIdentityRequired: true,
        requiredAttestation: "concordium-id-18+",
        requiredRegistry: "cis-8004-active",
      },
      resource: resourceUrl,
      description,
      orderId,
      expiresAt: new Date(Date.now() + PAYMENT_TTL_MS).toISOString(),
    }],
  };
  const headerValue = Buffer.from(JSON.stringify(challenge), "utf8").toString("base64");
  return { challenge, headerValue };
}

export function buildPaymentResponseHeader(settlement) {
  return Buffer.from(JSON.stringify({
    success: true,
    network: CONCORDIUM_TESTNET_NETWORK,
    transaction: settlement.txHash,
    ccdExplorerUrl: settlement.ccdExplorerUrl,
    settlementMode: settlement.settlementMode,
  }), "utf8").toString("base64");
}

export function parsePaymentSignatureHeader(rawHeader) {
  if (!rawHeader || typeof rawHeader !== "string") return null;
  try {
    const decoded = Buffer.from(rawHeader.trim(), "base64").toString("utf8");
    const parsed = JSON.parse(decoded);
    if (!parsed || typeof parsed !== "object") return null;
    return parsed;
  } catch {
    throw new HttpError(400, "INVALID_PAYMENT_SIGNATURE", "Could not decode x402 PAYMENT-SIGNATURE header.");
  }
}

export async function verifyTestnetTransactionOnChain({ txHash, expectedPayTo, expectedSender, expectedAmountMicroCcd }) {
  if (typeof txHash !== "string" || !/^[0-9a-f]{64}$/i.test(txHash.trim())) {
    throw new HttpError(400, "INVALID_TX_HASH", "Provide a valid 64-character hex Concordium transaction hash.");
  }
  const normalizedHash = txHash.trim().toLowerCase();
  const client = new ConcordiumGRPCWebClient(TESTNET_GRPC_URL, TESTNET_GRPC_PORT);

  let status = null;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    status = await client.getBlockItemStatus(TransactionHash.fromHexString(normalizedHash));
    if (status?.status === "finalized" || status?.status === "committed") break;
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }

  if (!status || (status.status !== "finalized" && status.status !== "committed")) {
    throw new HttpError(402, "PAYMENT_NOT_CONFIRMED", "Concordium testnet transaction is not committed yet.");
  }

  const outcomes = status.status === "finalized"
    ? [status.outcome?.summary]
    : Object.values(status.outcomes || {}).map((o) => o?.summary);

  const summary = outcomes.find(Boolean);
  if (!summary || summary.transactionType !== "accountTransaction") {
    throw new HttpError(402, "PAYMENT_TX_INVALID", "Transaction is not a valid Concordium account transfer.");
  }
  if (summary.sender?.address && expectedSender && summary.sender.address !== expectedSender) {
    throw new HttpError(403, "PAYMENT_SENDER_MISMATCH", "Transaction sender does not match the verified agent owner.");
  }
  const transferEvent = summary.events?.find((e) => e.tag === "Transferred");
  if (!transferEvent) {
    throw new HttpError(402, "PAYMENT_REJECTED_ON_CHAIN", "The Concordium transaction did not complete a CCD transfer.");
  }
  if (transferEvent.to?.address && expectedPayTo && transferEvent.to.address !== expectedPayTo) {
    throw new HttpError(403, "PAYMENT_RECIPIENT_MISMATCH", "Transaction recipient does not match AgentVTU treasury.");
  }
  const paidMicroCcd = Number(transferEvent.amount?.microCcdAmount ?? 0);
  if (paidMicroCcd < Number(expectedAmountMicroCcd)) {
    throw new HttpError(402, "PAYMENT_INSUFFICIENT", `Paid ${paidMicroCcd} microCCD, expected at least ${expectedAmountMicroCcd}.`);
  }

  return {
    settled: true,
    txHash: normalizedHash,
    paidMicroCcd,
    ccdExplorerUrl: `https://testnet.ccdexplorer.io/transaction/${normalizedHash}`,
    settlementMode: "concordium-testnet-transfer",
  };
}

export async function verifyAndSettleConcordiumPayment({
  paymentSignature,
  expectedOrderId,
  expectedSender,
  expectedAmountMicroCcd,
  verifyOnChain = verifyTestnetTransactionOnChain,
}) {
  if (!paymentSignature || paymentSignature.orderId !== expectedOrderId) {
    throw new HttpError(400, "PAYMENT_ORDER_MISMATCH", "x402 payment signature orderId does not match this purchase.");
  }

  const payTo = process.env.CONCORDIUM_TREASURY_ACCOUNT || DEFAULT_TREASURY_ACCOUNT;
  return verifyOnChain({
    txHash: paymentSignature.txHash,
    expectedPayTo: payTo,
    expectedSender,
    expectedAmountMicroCcd,
  });
}
