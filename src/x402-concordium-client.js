import { AccountAddress, Transaction } from "@concordium/web-sdk";

const TESTNET_NETWORK = "ccd:4221332d34e1694168c2a0c0b3fd0f27";

export async function submitSponsoredX402Transaction({ provider, sender, signableTransaction }) {
  if (!provider || typeof provider.sendSponsoredTransaction !== "function") {
    throw new Error("Update Concordium Wallet to a version that supports sponsored transactions, then try again.");
  }
  if (!sender || !signableTransaction || typeof signableTransaction !== "object") {
    throw new Error("The sponsored Concordium payment could not be prepared. Request a fresh quote.");
  }
  const parsed = Transaction.signableFromJSON(signableTransaction);
  return provider.sendSponsoredTransaction(AccountAddress.fromBase58(sender), parsed);
}

export function createConcordiumX402PaymentPayload({ requirement, resource, transactionHash }) {
  if (!requirement || requirement.scheme !== "exact" || requirement.network !== TESTNET_NETWORK) {
    throw new Error("This is not a Concordium Testnet exact payment requirement.");
  }
  if (requirement.asset !== "CCD" || !/^\d+$/.test(String(requirement.amount || ""))) {
    throw new Error("The x402 requirement does not contain a valid CCD amount.");
  }
  if (!requirement.payTo || !requirement.extra?.feePayer || !requirement.extra?.orderId) {
    throw new Error("The x402 quote is missing its payment destination, sponsor, or order reference.");
  }
  if (typeof transactionHash !== "string" || !/^[0-9a-f]{64}$/i.test(transactionHash)) {
    throw new Error("Concordium Wallet did not return a valid payment transaction hash.");
  }
  return {
    x402Version: 2,
    resource,
    accepted: requirement,
    payload: { transactionHash: transactionHash.toLowerCase() },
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
