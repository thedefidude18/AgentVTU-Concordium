import assert from "node:assert/strict";
import test from "node:test";
import { REGISTRY_UPDATE, validateRegistryState, validateSetAgentUriPayload } from "./registry-update.js";

function currentRegistryState(overrides = {}) {
  return {
    network: "testnet",
    token_id: 1956,
    token_address: REGISTRY_UPDATE.tokenAddress,
    agent_uri: REGISTRY_UPDATE.agentUri,
    card_sha256: REGISTRY_UPDATE.metadataHash,
    on_chain: {
      owner_account: REGISTRY_UPDATE.ownerAccount,
      status: "Active",
      agent_uri: REGISTRY_UPDATE.agentUri,
      metadata_hash_hex: "3615ca36c0bc25fcc8f1bbae3d32c64927141a90b95ba3b66d24d9b8eceaf9d5",
    },
    checks: {
      on_chain_agent_found: true,
      status_active: true,
      has_agent_uri: true,
      card_fetched: true,
      hash_matches_on_chain: false,
      badge_present: true,
      badge_embedding: "extension",
      badge_well_formed: true,
      token_address_matches: true,
      owner_matches: true,
      contracts_match: true,
      verify_present: true,
      extension_conformant: true,
      verification_present: true,
      verify_url_matches: true,
    },
    issues: [{ field: "metadata_hash", message: "Card hash has not yet been anchored." }],
    ...overrides,
  };
}

test("allows only the expected active testnet owner/card with a stale hash", () => {
  assert.equal(validateRegistryState(currentRegistryState()), false);
  assert.equal(
    validateRegistryState(
      currentRegistryState({
        on_chain: {
          ...currentRegistryState().on_chain,
          metadata_hash_hex: REGISTRY_UPDATE.metadataHash,
        },
        checks: { ...currentRegistryState().checks, hash_matches_on_chain: true },
        issues: [],
      }),
    ),
    true,
  );
});

test("blocks a different owner or failed non-hash registry check", () => {
  assert.throws(
    () => validateRegistryState(currentRegistryState({
      on_chain: { ...currentRegistryState().on_chain, owner_account: "different-account" },
    })),
    /do not match/,
  );
  assert.throws(
    () => validateRegistryState(currentRegistryState({
      checks: { ...currentRegistryState().checks, token_address_matches: false },
    })),
    /token_address_matches/,
  );
});

test("accepts only the testnet setAgentURI builder payload", () => {
  assert.doesNotThrow(() =>
    validateSetAgentUriPayload({
      network: "testnet",
      contract_address: { index: 12802, subindex: 0 },
      receive_name: "CIS-8004.setAgentURI",
      sender: REGISTRY_UPDATE.ownerAccount,
      parameter_hex: "08a407",
      parameter_json: { token_id: "a407000000000000" },
      suggested_energy: 30000,
    }),
  );
  assert.throws(
    () =>
      validateSetAgentUriPayload({
        network: "testnet",
        contract_address: { index: 12802, subindex: 0 },
        receive_name: "CIS-8004.register",
        sender: REGISTRY_UPDATE.ownerAccount,
        parameter_hex: "0102",
        parameter_json: {},
        suggested_energy: 30000,
      }),
    /unexpected setAgentURI/,
  );
});
