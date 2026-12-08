import {
  AccountAddress,
  buildAccountSigner,
  CcdAmount,
  ConcordiumGRPCWebClient,
  parseWallet,
  TransactionExpiry,
  Transaction,
} from "@concordium/web-sdk";

const TESTNET_NETWORK = "ccd:4221332d34e1694168c2a0c0b3fd0f27";
const TESTNET_GRPC_URL = "https://grpc.testnet.concordium.com";
const TESTNET_GRPC_PORT = 20000;

// The imported signing key intentionally lives only in this page's JS memory.
// It is never stored in browser storage and is never sent to AgentVTU's API.
let importedSigner = null;

export function getImportedSignerAddress() {
  return importedSigner?.address || "";
}

export function clearImportedSigner() {
  importedSigner = null;
}

export async function importConcordiumSignerFile(file, expectedAccount) {
  if (!file || typeof file.text !== "function") {
    throw new Error("Choose a Concordium account export JSON file.");
  }
  let parsed;
  try {
    parsed = parseWallet(JSON.parse(await file.text()));
  } catch {
    throw new Error("That file is not a readable Concordium account export JSON.");
  }
  const address = AccountAddress.toBase58(parsed.accountAddress);
  if (!expectedAccount || address !== expectedAccount) {
    throw new Error("The imported signer account does not match the connected Concordium account.");
  }
  importedSigner = {
    address,
    signer: buildAccountSigner(parsed),
  };
  return address;
}

export async function createConcordiumX402PaymentPayload({ requirement, resource, expectedSender }) {
  if (!requirement || requirement.scheme !== "exact" || requirement.network !== TESTNET_NETWORK) {
    throw new Error("This is not a Concordium Testnet exact payment requirement.");
  }
  if (requirement.asset !== "CCD" || !/^\d+$/.test(String(requirement.amount || ""))) {
    throw new Error("The x402 requirement does not contain a valid CCD amount.");
  }
  if (!requirement.payTo || !requirement.extra?.feePayer) {
    throw new Error("The x402 quote is missing its payment destination or sponsor.");
  }
  if (!Number.isInteger(requirement.maxTimeoutSeconds) || requirement.maxTimeoutSeconds <= 5 || requirement.maxTimeoutSeconds > 600) {
    throw new Error("The x402 quote has an invalid transaction expiry window.");
  }
  if (!importedSigner || importedSigner.address !== expectedSender) {
    throw new Error("Import the Concordium account signer that matches your connected wallet before approving this payment.");
  }
  if (
    requirement.payTo === importedSigner.address
    || requirement.extra.feePayer === importedSigner.address
    || requirement.payTo === requirement.extra.feePayer
  ) {
    throw new Error("The payer, payee, and sponsor must be separate Concordium accounts for this sponsored payment.");
  }

  const sender = AccountAddress.fromBase58(importedSigner.address);
  const sponsor = AccountAddress.fromBase58(requirement.extra.feePayer);
  const recipient = AccountAddress.fromBase58(requirement.payTo);
  const grpc = new ConcordiumGRPCWebClient(TESTNET_GRPC_URL, TESTNET_GRPC_PORT);
  const nonceResult = await grpc.getNextAccountNonce(sender);
  if (!nonceResult || !Number.isInteger(nonceResult.nonce)) {
    throw new Error("Could not read the account's next Concordium transaction nonce.");
  }

  const metadata = {
    sender,
    nonce: nonceResult.nonce,
    expiry: TransactionExpiry.fromEpochSeconds(
      Math.floor(Date.now() / 1000) + requirement.maxTimeoutSeconds - 5,
    ),
  };
  const unsigned = Transaction.transfer({
    amount: CcdAmount.fromMicroCcd(BigInt(requirement.amount)),
    toAddress: recipient,
  })
    .addMetadata(metadata)
    .addSponsor(sponsor)
    .build();
  const signed = await Transaction.sign(unsigned, importedSigner.signer);

  return {
    x402Version: 2,
    resource,
    accepted: requirement,
    payload: {
      signedTransaction: toJsonSafe(Transaction.toJSON(signed)),
    },
  };
}

export function encodeX402PaymentPayload(payload) {
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return window.btoa(binary);
}

function toJsonSafe(value) {
  if (typeof value === "bigint") {
    return value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER)
      ? value.toString()
      : Number(value);
  }
  if (Array.isArray(value)) return value.map(toJsonSafe);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, toJsonSafe(child)]));
  }
  return value;
}

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", clearImportedSigner, { once: true });
}
