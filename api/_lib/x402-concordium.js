import {
  AccountAddress,
  buildAccountSigner,
  buildBasicAccountSigner,
  CcdAmount,
  ConcordiumGRPCWebClient,
  DataBlob,
  parseWallet,
  Transaction,
  TransactionHash,
  TransactionKindString,
  TransactionSummaryType,
  TransactionExpiry,
} from "@concordium/web-sdk";
import {
  CONCORDIUM_TESTNET_CAIP2,
  getConcordiumGrpcUrl,
  parseGrpcUrl,
  toConcordiumFacilitatorSigner,
} from "@x402/concordium";
import { ExactConcordiumScheme as ExactConcordiumFacilitatorScheme } from "@x402/concordium/exact/facilitator";
import { HttpError } from "../_shared.js";

export const CONCORDIUM_TESTNET_NETWORK = "ccd:4221332d34e1694168c2a0c0b3fd0f27";
export const DEFAULT_TREASURY_ACCOUNT = "4TB1nn7E2xQ5TiuyXYsFKdTpXjHhWsxhphjW5YR2Lzt77AARZS";
const TESTNET_GRPC_URL = "https://grpc.testnet.concordium.com";
const TESTNET_GRPC_PORT = 20000;
const X402_MAX_TIMEOUT_SECONDS = 600;

/**
 * Converts NGN amount to testnet microCCD (100 NGN = 1 CCD = 1_000_000 microCCD).
 */
export function ngnToMicroCcd(amountNgn) {
  const naira = Math.max(50, Number(amountNgn) || 50);
  return Math.round((naira / 100) * 1_000_000);
}

function getTreasuryAccount() {
  const configured = process.env.CONCORDIUM_TREASURY_ACCOUNT?.trim();
  if (!configured && process.env.NODE_ENV === "production") {
    throw new HttpError(503, "TREASURY_ACCOUNT_UNCONFIGURED", "AgentVTU needs a dedicated Concordium Testnet receiving account in CONCORDIUM_TREASURY_ACCOUNT. It must be different from the x402 sponsor account.");
  }
  const account = configured || DEFAULT_TREASURY_ACCOUNT;
  try {
    return AccountAddress.toBase58(AccountAddress.fromBase58(account));
  } catch {
    throw new HttpError(503, "TREASURY_ACCOUNT_INVALID", "The AgentVTU Testnet treasury address is invalid. Configure a valid Concordium account before starting checkout.");
  }
}

function getSponsorCredentialsFromEnv() {
  try {
    if (process.env.CONCORDIUM_SPONSOR_WALLET_JSON) {
      const parsed = parseWallet(JSON.parse(process.env.CONCORDIUM_SPONSOR_WALLET_JSON));
      return {
        sponsorAccount: AccountAddress.toBase58(parsed.accountAddress),
        sponsorSigner: buildAccountSigner(parsed),
      };
    }
    if (process.env.CONCORDIUM_SPONSOR_ACCOUNT && process.env.CONCORDIUM_SPONSOR_PRIVATE_KEY) {
      return {
        sponsorAccount: AccountAddress.toBase58(AccountAddress.fromBase58(process.env.CONCORDIUM_SPONSOR_ACCOUNT.trim())),
        sponsorSigner: buildBasicAccountSigner(process.env.CONCORDIUM_SPONSOR_PRIVATE_KEY.trim()),
      };
    }
  } catch {
    throw new HttpError(503, "X402_SPONSOR_CONFIGURATION_INVALID", "The Concordium x402 sponsor configuration is invalid. Check the Testnet sponsor wallet settings.");
  }
  throw new HttpError(503, "X402_SPONSOR_NOT_CONFIGURED", "Concordium x402 sponsorship is not configured. Set the Testnet sponsor wallet before starting checkout.");
}

function createFacilitator() {
  const credentials = getSponsorCredentialsFromEnv();
  const [host, port] = parseGrpcUrl(getConcordiumGrpcUrl(CONCORDIUM_TESTNET_CAIP2));
  const signer = toConcordiumFacilitatorSigner(
    credentials.sponsorAccount,
    credentials.sponsorSigner,
    { host, port, useTls: true, network: CONCORDIUM_TESTNET_CAIP2 },
  );
  return {
    sponsorAccount: credentials.sponsorAccount,
    scheme: new ExactConcordiumFacilitatorScheme({
      signer,
      requireFinalization: true,
      finalizationTimeoutMs: 60_000,
      maxExpiryOffsetSeconds: X402_MAX_TIMEOUT_SECONDS,
    }),
  };
}

export function buildPaymentRequirements({ orderId, amountMicroCcd, payTo, feePayer }) {
  return {
    scheme: "exact",
    network: CONCORDIUM_TESTNET_NETWORK,
    amount: String(amountMicroCcd),
    asset: "CCD",
    payTo,
    maxTimeoutSeconds: X402_MAX_TIMEOUT_SECONDS,
    extra: {
      feePayer,
      orderId,
    },
  };
}

function getAccountAddress(value) {
  if (typeof value === "string") return value;
  if (value && typeof value.address === "string") return value.address;
  return value?.toString?.() || "";
}

export function buildPaymentRequiredChallenge({ orderId, amountMicroCcd, resourceUrl, description, senderAccount }) {
  const payTo = getTreasuryAccount();
  if (senderAccount && payTo === senderAccount) {
    throw new HttpError(503, "TREASURY_SELF_PAYMENT", "The checkout treasury is the same as your wallet. Configure a separate Concordium treasury account and request a new quote.");
  }
  const { sponsorAccount: feePayer } = getSponsorCredentialsFromEnv();
  if (feePayer === payTo) {
    throw new HttpError(503, "X402_SPONSOR_IS_TREASURY", "The x402 fee sponsor and receiving treasury must be different Concordium accounts. Configure a dedicated treasury account.");
  }
  if (senderAccount && feePayer === senderAccount) {
    throw new HttpError(503, "SPONSOR_SELF_PAYMENT", "The x402 sponsor account cannot also be the sender. Configure a separate Testnet sponsor account.");
  }
  const resource = {
    url: resourceUrl,
    description,
    mimeType: "application/json",
  };
  const requirement = buildPaymentRequirements({ orderId, amountMicroCcd, payTo, feePayer });
  const challenge = {
    x402Version: 2,
    resource,
    accepts: [{
      ...requirement,
      extra: {
        ...requirement.extra,
        sponsored: true,
        concordiumIdentityRequired: true,
        requiredAttestation: "concordium-id-18+",
        requiredRegistry: "cis-8004-active",
      },
    }],
  };
  const headerValue = Buffer.from(JSON.stringify(challenge), "utf8").toString("base64");
  return { challenge, headerValue };
}

function toJsonSafe(value) {
  if (typeof value === "bigint") {
    return value <= BigInt(Number.MAX_SAFE_INTEGER) && value >= BigInt(Number.MIN_SAFE_INTEGER)
      ? Number(value)
      : value.toString();
  }
  if (Array.isArray(value)) return value.map(toJsonSafe);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, toJsonSafe(child)]));
  }
  return value;
}

export async function buildSponsoredX402Transaction({ senderAccount, requirement, orderId }) {
  const payTo = getTreasuryAccount();
  const { sponsorAccount, sponsorSigner } = getSponsorCredentialsFromEnv();
  if (
    !senderAccount
    || requirement?.scheme !== "exact"
    || requirement?.network !== CONCORDIUM_TESTNET_NETWORK
    || requirement?.asset !== "CCD"
    || requirement?.payTo !== payTo
    || requirement?.extra?.feePayer !== sponsorAccount
    || requirement?.extra?.orderId !== orderId
    || !/^\d+$/.test(String(requirement?.amount || ""))
    || !Number.isInteger(requirement?.maxTimeoutSeconds)
    || requirement.maxTimeoutSeconds <= 5
    || requirement.maxTimeoutSeconds > X402_MAX_TIMEOUT_SECONDS
  ) {
    throw new HttpError(400, "X402_REQUIREMENTS_MISMATCH", "The sponsored wallet transaction does not match the current x402 quote.");
  }
  if (senderAccount === payTo || senderAccount === sponsorAccount || sponsorAccount === payTo) {
    throw new HttpError(503, "X402_ACCOUNT_CONFIGURATION_INVALID", "The sender, treasury, and Concordium fee sponsor must be separate accounts.");
  }

  let sender;
  let recipient;
  let sponsor;
  try {
    sender = AccountAddress.fromBase58(senderAccount);
    recipient = AccountAddress.fromBase58(payTo);
    sponsor = AccountAddress.fromBase58(sponsorAccount);
  } catch {
    throw new HttpError(503, "X402_ACCOUNT_CONFIGURATION_INVALID", "A Concordium account in the sponsored checkout is invalid.");
  }

  const client = new ConcordiumGRPCWebClient(TESTNET_GRPC_URL, TESTNET_GRPC_PORT);
  const nonceResult = await client.getNextAccountNonce(sender);
  if (typeof nonceResult?.nonce?.value !== "bigint") {
    throw new HttpError(503, "X402_NONCE_UNAVAILABLE", "Could not prepare a sponsored Concordium transaction. Try requesting a fresh quote.");
  }

  const memo = new DataBlob(new TextEncoder().encode(`x402:${orderId}`).buffer);
  const transaction = Transaction.transfer(
    { amount: CcdAmount.fromMicroCcd(BigInt(requirement.amount)), toAddress: recipient },
    memo,
  )
    .addMetadata({
      sender,
      nonce: nonceResult.nonce,
      expiry: TransactionExpiry.fromEpochSeconds(
        Math.floor(Date.now() / 1000) + Math.min(requirement.maxTimeoutSeconds || X402_MAX_TIMEOUT_SECONDS, X402_MAX_TIMEOUT_SECONDS) - 5,
      ),
    })
    .addSponsor(sponsor)
    .build();

  const sponsored = await Transaction.sponsor(transaction, sponsorSigner);
  return {
    sponsorAccount,
    payTo,
    orderId,
    signableTransaction: toJsonSafe(Transaction.toJSON(sponsored)),
  };
}

export function buildPaymentResponseHeader(settlement) {
  return Buffer.from(JSON.stringify({
    success: true,
    network: CONCORDIUM_TESTNET_NETWORK,
    transaction: settlement.txHash,
    payer: settlement.payer,
    extra: {
      sponsorAccount: settlement.sponsorAccount,
      ccdExplorerUrl: settlement.ccdExplorerUrl,
      settlementMode: settlement.settlementMode,
    },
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

export async function verifyTestnetTransactionOnChain({ txHash, expectedPayTo, expectedSender, expectedAmountMicroCcd, expectedSponsorAccount, expectedMemo }) {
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
  const actualSponsor = getAccountAddress(summary.sponsor?.sponsor);
  if (expectedSponsorAccount && actualSponsor !== expectedSponsorAccount) {
    throw new HttpError(403, "PAYMENT_SPONSOR_MISMATCH", "This Concordium transaction was not sponsored by the quoted fee payer.");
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
  if (expectedMemo && summary.memo?.memo !== expectedMemo) {
    throw new HttpError(402, "PAYMENT_MEMO_MISMATCH", "The Concordium payment is not linked to this checkout order.");
  }
  if (expectedMemo ? paidMicroCcd !== BigInt(expectedAmountMicroCcd) : paidMicroCcd < BigInt(expectedAmountMicroCcd)) {
    throw new HttpError(402, "PAYMENT_AMOUNT_MISMATCH", `Paid ${paidMicroCcd} microCCD, expected ${expectedMemo ? "exactly " : "at least "}${expectedAmountMicroCcd}.`);
  }

  return {
    settled: true,
    txHash: normalizedHash,
    paidMicroCcd: Number(paidMicroCcd),
    ccdExplorerUrl: `https://ccdexplorer.io/testnet/transaction/${normalizedHash}`,
    settlementMode: "concordium-testnet-transfer",
  };
}

export async function verifyAndSettleConcordiumPayment({
  paymentPayload,
  expectedOrderId,
  expectedSender,
  expectedAmountMicroCcd,
}) {
  if (!paymentPayload || paymentPayload.x402Version !== 2 || !paymentPayload.accepted || !paymentPayload.payload) {
    throw new HttpError(400, "INVALID_X402_V2_PAYLOAD", "The PAYMENT-SIGNATURE header is not a complete x402 v2 payment payload.");
  }
  const accepted = paymentPayload.accepted;
  if (accepted.extra?.orderId !== expectedOrderId) {
    throw new HttpError(400, "PAYMENT_ORDER_MISMATCH", "x402 payment requirements do not match this purchase.");
  }

  const payTo = getTreasuryAccount();
  if (expectedSender && payTo === expectedSender) {
    throw new HttpError(403, "TREASURY_SELF_PAYMENT", "This transaction was sent to your own wallet, so it cannot pay for the service. Request a new checkout quote for the AgentVTU treasury.");
  }
  const { sponsorAccount, scheme } = createFacilitator();
  if (sponsorAccount === payTo) {
    throw new HttpError(503, "X402_SPONSOR_IS_TREASURY", "The x402 sponsor and receiving treasury must be different Concordium accounts.");
  }
  if (
    accepted.scheme !== "exact"
    || accepted.network !== CONCORDIUM_TESTNET_NETWORK
    || accepted.amount !== String(expectedAmountMicroCcd)
    || accepted.asset !== "CCD"
    || accepted.payTo !== payTo
    || accepted.extra?.feePayer !== sponsorAccount
  ) {
    throw new HttpError(400, "PAYMENT_REQUIREMENTS_MISMATCH", "The signed x402 payment does not match the current Testnet checkout quote.");
  }
  const requirements = buildPaymentRequirements({
    orderId: expectedOrderId,
    amountMicroCcd: expectedAmountMicroCcd,
    payTo,
    feePayer: sponsorAccount,
  });
  if (typeof paymentPayload.payload.transactionHash === "string") {
    const orderMemo = Buffer.from(`x402:${expectedOrderId}`, "utf8").toString("hex");
    const onChainSettlement = await verifyTestnetTransactionOnChain({
      txHash: paymentPayload.payload.transactionHash,
      expectedPayTo: payTo,
      expectedSender,
      expectedAmountMicroCcd,
      expectedSponsorAccount: sponsorAccount,
      expectedMemo: orderMemo,
    });
    return {
      ...onChainSettlement,
      payer: expectedSender,
      sponsorAccount,
      settlementMode: "x402-v2-wallet-approved-sponsored-transfer",
    };
  }
  const verification = await scheme.verify(paymentPayload, requirements);
  if (!verification.isValid) {
    throw new HttpError(402, "X402_PAYMENT_INVALID", verification.invalidMessage || verification.invalidReason || "The x402 payment payload did not pass Concordium facilitator verification.");
  }
  if (expectedSender && verification.payer !== expectedSender) {
    throw new HttpError(403, "PAYMENT_SENDER_MISMATCH", "The x402 payment signer does not match the verified Concordium account.");
  }

  const settled = await scheme.settle(paymentPayload, requirements);
  if (!settled.success || !settled.transaction) {
    throw new HttpError(502, "X402_SETTLEMENT_FAILED", settled.errorMessage || settled.errorReason || "The Concordium x402 facilitator could not settle this payment.", {
      transaction: settled.transaction || null,
      network: settled.network || CONCORDIUM_TESTNET_NETWORK,
    });
  }
  return {
    settled: true,
    txHash: settled.transaction.toLowerCase(),
    paidMicroCcd: Number(expectedAmountMicroCcd),
    ccdExplorerUrl: `https://ccdexplorer.io/testnet/transaction/${settled.transaction.toLowerCase()}`,
    payer: settled.payer || verification.payer || expectedSender,
    sponsorAccount,
    settlementMode: "x402-v2-sponsored-facilitator",
  };
}
