import assert from "node:assert/strict";
import test from "node:test";
import {
  encodeTokenIdU64,
  validateAnchorRegistryIdentity,
  validateCardAnchorResult,
  validateDynamicSetAgentUriPayload,
} from "./agent-card-anchor.js";

const expected = {
  tokenAddress: "JyP9WyvuUqADHx4rPBHnd",
  tokenId: "1956",
  ownerAccount: "4TB1nn7E2xQ5TiuyXYsFKdTpXjHhWsxhphjW5YR2Lzt77AARZS",
  agentUri: "https://concordiumagentvtu.vercel.app/api/agent-card?agentId=agent_test123456",
  metadataHash: "4168ee6ddc9f07b26e3187d5829022390f53510e47c071f94a581fc2024bc885",
};

const registryState = {
  lookupType: "badge",
  tokenAddress: expected.tokenAddress,
  tokenId: expected.tokenId,
  network: "testnet",
  status: "Active",
  ownerAccount: expected.ownerAccount,
  verified: true,
  agentUri: expected.agentUri,
  cardSha256: expected.metadataHash,
  metadataHashHex: expected.metadataHash,
  checks: { ownerMatches: true, testnetContracts: true, cardIntegrity: true },
};

test("validates the badge owner before building a wallet payload", () => {
  assert.equal(validateAnchorRegistryIdentity(registryState, expected), registryState);
  assert.throws(
    () => validateAnchorRegistryIdentity({ ...registryState, ownerAccount: "other" }, expected),
    /did not confirm an active testnet badge/,
  );
});

test("requires the final URI and hash to be confirmed before activation", () => {
  assert.equal(validateCardAnchorResult(registryState, expected), registryState);
  assert.throws(
    () => validateCardAnchorResult({ ...registryState, cardSha256: "0".repeat(64) }, expected),
    /has not confirmed the final Agent Card/,
  );
});

test("validates setAgentURI builder token, sender, URI, and hash", () => {
  assert.equal(encodeTokenIdU64("1956"), "08a407000000000000");
  const bytes = Array.from(expected.metadataHash.match(/.{2}/g), (byte) => Number.parseInt(byte, 16));
  const payload = {
    network: "testnet",
    contract_address: { index: 12802, subindex: 0 },
    receive_name: "CIS-8004.setAgentURI",
    sender: expected.ownerAccount,
    parameter_json: {
      token_id: "08a407000000000000",
      agent_uri: { Some: [expected.agentUri] },
      metadata_hash: { Some: [bytes] },
    },
    parameter_hex: "08aa",
    suggested_energy: 30000,
  };
  assert.equal(validateDynamicSetAgentUriPayload(payload, expected), payload);
  assert.throws(
    () => validateDynamicSetAgentUriPayload({
      ...payload,
      parameter_json: { ...payload.parameter_json, token_id: "080000000000000000" },
    }, expected),
    /does not match this agent/,
  );
});
