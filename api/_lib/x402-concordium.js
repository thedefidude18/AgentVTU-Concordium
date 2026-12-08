import {
  AccountAddress,
  ConcordiumGRPCWebClient,
  TransactionHash,
  TransactionKindString,
  TransactionSummaryType,
} from "@concordium/web-sdk";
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

function getTreasuryAccount() {
  const configured = process.env.CONCORDIUM_TREASURY_ACCOUNT?.trim()
    || process.env.CONCORDIUM_SPONSOR_ACCOUNT?.trim();
  if (!configured && process.env.NODE_ENV === "production") {
    throw new HttpError(503, "TREASURY_ACCOUNT_UNCONFIGURED", "AgentVTU has no Testnet treasury account configured. Checkout is temporarily unavailable.");
  }
  const account = configured || DEFAULT_TREASURY_ACCOUNT;
  try {
    return AccountAddress.toBase58(AccountAddress.fromBase58(account));
  } catch {
    throw new HttpError(503, "TREASURY_ACCOUNT_INVALID", "The AgentVTU Testnet treasury address is invalid. Configure a valid Concordium account before starting checkout.");
  }
}

function getAccountAddress(value) {
  if (typeof value === "string") return value;
  if (value && typeof value.address === "string") return value.address;
  return value?.toString?.() || "";
}

export function buildPaymentRequiredChallenge({ orderId, amountMicroCcd, resourceUrl, description, senderAccount }) {
  const configuredPayTo = process.env.CONCORDIUM_TREASURY_ACCOUNT?.trim()
    || process.env.CONCORDIUM_SPONSOR_ACCOUNT?.trim();
  const payTo = getTreasuryAccount();
  if (configuredPayTo && senderAccount && configuredPayTo === senderAccount) {
    throw new HttpError(503, "TREASURY_SELF_PAYMENT", "The checkout treasury is the same as your wallet. Configure a separate Concordium treasury account and request a new quote.");
  }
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
  if (!summary || summary.type !== TransactionSummaryType.AccountTransaction) {
    throw new HttpError(402, "PAYMENT_TX_INVALID", "Transaction is not a valid Concordium account transfer.");
  }
  if (summary.transactionType === TransactionKindString.Failed) {
    throw new HttpError(402, "PAYMENT_REJECTED_ON_CHAIN", "Concordium rejected this payment transaction.");
  }
  if (![TransactionKindString.Transfer, TransactionKindString.TransferWithMemo].includes(summary.transactionType)) {
    throw new HttpError(402, "PAYMENT_TX_INVALID", "This Concordium transaction is not a CCD account transfer.");
  }
  const actualSender = getAccountAddress(summary.sender);
  if (expectedSender && actualSender !== expectedSender) {
    throw new HttpError(403, "PAYMENT_SENDER_MISMATCH", "Transaction sender does not match the verified agent owner.");
  }
  const transfer = summary.transfer;
  const actualRecipient = getAccountAddress(transfer?.to);
  if (!transfer || !actualRecipient) {
    throw new HttpError(402, "PAYMENT_REJECTED_ON_CHAIN", "The Concordium transaction did not complete a CCD transfer.");
  }
  if (expectedPayTo && actualRecipient !== expectedPayTo) {
    throw new HttpError(403, "PAYMENT_RECIPIENT_MISMATCH", "Transaction recipient does not match AgentVTU treasury.");
  }
  let paidMicroCcd;
  try {
    paidMicroCcd = BigInt(transfer.amount?.microCcdAmount ?? transfer.amount);
  } catch {
    throw new HttpError(402, "PAYMENT_REJECTED_ON_CHAIN", "The Concordium transfer amount could not be read.");
  }
  if (paidMicroCcd < BigInt(expectedAmountMicroCcd)) {
    throw new HttpError(402, "PAYMENT_INSUFFICIENT", `Paid ${paidMicroCcd} microCCD, expected at least ${expectedAmountMicroCcd}.`);
  }

  return {
    settled: true,
    txHash: normalizedHash,
    paidMicroCcd: Number(paidMicroCcd),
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

  const payTo = getTreasuryAccount();
  if (expectedSender && payTo === expectedSender) {
    throw new HttpError(403, "TREASURY_SELF_PAYMENT", "This transaction was sent to your own wallet, so it cannot pay for the service. Request a new checkout quote for the AgentVTU treasury.");
  }
  return verifyOnChain({
    txHash: paymentSignature.txHash,
    expectedPayTo: payTo,
    expectedSender,
    expectedAmountMicroCcd,
  });
}
