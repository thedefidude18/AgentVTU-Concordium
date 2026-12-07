import { REGISTRY_UPDATE } from "./registry-update.js";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

export function validateAnchorRegistryIdentity(state, { tokenAddress, ownerAccount }) {
  assert(
    state?.lookupType === "badge" &&
      state.tokenAddress === tokenAddress &&
      state.network === "testnet" &&
      state.status === "Active" &&
      state.ownerAccount === ownerAccount &&
      state.checks?.ownerMatches === true &&
      state.checks?.testnetContracts === true &&
      /^[1-9]\d*$/.test(String(state.tokenId || "")),
    "The Registry did not confirm an active testnet badge owned by this account.",
  );
  return state;
}

export function validateCardAnchorResult(state, expected) {
  validateAnchorRegistryIdentity(state, expected);
  assert(
    state.verified === true &&
      state.checks?.cardIntegrity === true &&
      state.agentUri === expected.agentUri &&
      state.cardSha256 === expected.metadataHash &&
      state.metadataHashHex === expected.metadataHash,
    "The Registry has not confirmed the final Agent Card URI and hash.",
  );
  return state;
}

export function encodeTokenIdU64(tokenId) {
  const value = BigInt(tokenId);
  assert(value >= 0n && value <= 0xffffffffffffffffn, "The Registry returned an invalid token ID.");
  let encoded = "08";
  for (let index = 0; index < 8; index += 1) {
    encoded += Number((value >> BigInt(index * 8)) & 0xffn).toString(16).padStart(2, "0");
  }
  return encoded;
}

export function validateDynamicSetAgentUriPayload(payload, expected) {
  const tokenId = String(expected.tokenId);
  const metadataBytes = Array.from(
    expected.metadataHash.match(/.{2}/g) || [],
    (byte) => Number.parseInt(byte, 16),
  );
  assert(
    payload?.network === "testnet" &&
      payload.contract_address?.index === REGISTRY_UPDATE.contractIndex &&
      payload.contract_address?.subindex === REGISTRY_UPDATE.contractSubindex &&
      payload.receive_name === "CIS-8004.setAgentURI" &&
      payload.sender === expected.ownerAccount &&
      payload.parameter_json?.token_id === encodeTokenIdU64(tokenId) &&
      payload.parameter_json?.agent_uri?.Some?.[0] === expected.agentUri &&
      JSON.stringify(payload.parameter_json?.metadata_hash?.Some?.[0]) === JSON.stringify(metadataBytes) &&
      /^[0-9a-f]+$/i.test(payload.parameter_hex || "") &&
      Number.isInteger(payload.suggested_energy) &&
      payload.suggested_energy > 0,
    "The Registry returned a setAgentURI payload that does not match this agent, URI, owner, and card hash.",
  );
  return payload;
}
