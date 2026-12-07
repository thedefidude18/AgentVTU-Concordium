import test from "node:test";
import assert from "node:assert/strict";
import {
  lookupTestnetConcordiumBadge,
  normalizeConcordiumBadgeCheck,
  parseConcordiumBadgeAddress,
} from "./concordium-badge.js";

const badgeAddress = "Mf22soLh1NuZYFgBK8iSs";
const validPayload = {
  token_id: 484,
  token_address: badgeAddress,
  network: "testnet",
  queried_network: "testnet",
  badge_valid: true,
  on_chain: { owner_account: "4DDvjwdcLmTy1Ar9FCKKPMiABrS261TvyXJGr4n4ypuuogXeFF", status: "Active" },
  checks: {
    on_chain_agent_found: true,
    status_active: true,
    has_agent_uri: true,
    card_fetched: true,
    hash_matches_on_chain: true,
    badge_present: true,
    badge_well_formed: true,
    token_address_matches: true,
    owner_matches: true,
    chain_matches: true,
    contracts_match: true,
  },
  issues: [],
};
const ownerAccount = validPayload.on_chain.owner_account;

test("validates an active testnet badge and its anchored card", () => {
  const result = normalizeConcordiumBadgeCheck(validPayload, badgeAddress);
  assert.equal(result.verified, true);
  assert.equal(result.network, "testnet");
  assert.equal(result.checks.cardIntegrity, true);
});

test("does not accept a valid mainnet badge when queried against testnet", () => {
  const result = normalizeConcordiumBadgeCheck({
    ...validPayload,
    network: "mainnet",
    queried_network: "testnet",
  }, badgeAddress);
  assert.equal(result.verified, false);
  assert.equal(result.network, "mainnet");
  assert.equal(result.checks.testnetContracts, false);
});

test("accepts official testnet results that omit the optional chain_matches check", () => {
  const checks = { ...validPayload.checks };
  delete checks.chain_matches;
  const result = normalizeConcordiumBadgeCheck({
    ...validPayload,
    checks,
  }, badgeAddress);
  assert.equal(result.verified, true);
  assert.equal(result.checks.testnetContracts, true);
});

test("retains on-chain identity checks when the card has not been anchored yet", () => {
  const result = normalizeConcordiumBadgeCheck({
    ...validPayload,
    badge_valid: false,
    checks: {
      on_chain_agent_found: true,
      status_active: true,
      has_agent_uri: true,
      card_fetched: true,
      hash_matches_on_chain: false,
      badge_present: false,
      badge_well_formed: false,
    },
  }, badgeAddress);
  assert.equal(result.verified, false);
  assert.equal(result.checks.agentFound, true);
  assert.equal(result.checks.active, true);
  assert.equal(result.checks.chainMatches, true);
  assert.equal(result.checks.ownerMatches, false);
  assert.equal(result.checks.testnetContracts, false);
});

test("does not accept a badge with an inactive agent or mismatched card", () => {
  const inactive = normalizeConcordiumBadgeCheck({
    ...validPayload,
    on_chain: { ...validPayload.on_chain, status: "Revoked" },
  }, badgeAddress);
  const mismatchedCard = normalizeConcordiumBadgeCheck({
    ...validPayload,
    checks: { ...validPayload.checks, hash_matches_on_chain: false },
  }, badgeAddress);
  assert.equal(inactive.verified, false);
  assert.equal(mismatchedCard.verified, false);
  assert.equal(mismatchedCard.checks.cardIntegrity, false);
  const chainMismatch = normalizeConcordiumBadgeCheck({
    ...validPayload,
    checks: { ...validPayload.checks, chain_matches: false },
  }, badgeAddress);
  assert.equal(chainMismatch.verified, false);
  assert.equal(chainMismatch.checks.testnetContracts, false);
});

test("rejects malformed or unexpected badge addresses and service responses", async () => {
  assert.equal(parseConcordiumBadgeAddress(badgeAddress), badgeAddress);
  assert.equal(parseConcordiumBadgeAddress(ownerAccount), ownerAccount);
  assert.throws(() => parseConcordiumBadgeAddress("https://example.com"), /Base58/);
  assert.throws(() => normalizeConcordiumBadgeCheck(validPayload, "differentBadge"), /invalid badge verification response/i);
});

test("reports that a testnet account has no registered agents", () => {
  const result = normalizeConcordiumBadgeCheck({
    network: "testnet",
    account: ownerAccount,
    agent_count: 0,
    summary: { valid: 0, invalid: 0 },
    agents: [],
  }, ownerAccount);
  assert.deepEqual(result, {
    lookupType: "account",
    accountAddress: ownerAccount,
    network: "testnet",
    agentCount: 0,
    summary: { valid: 0, invalid: 0 },
    agents: [],
    verified: false,
  });
});

test("verifies all badge results returned for a testnet owner account", () => {
  const result = normalizeConcordiumBadgeCheck({
    network: "testnet",
    account: validPayload.on_chain.owner_account,
    agent_count: 1,
    summary: { valid: 1, invalid: 0 },
    agents: [validPayload],
  }, validPayload.on_chain.owner_account);
  assert.equal(result.verified, true);
  assert.equal(result.agents[0].tokenAddress, badgeAddress);
});

test("rejects incomplete account registry results", () => {
  assert.throws(() => normalizeConcordiumBadgeCheck({
    network: "testnet",
    account: ownerAccount,
    agent_count: 1,
    summary: { valid: 0, invalid: 1 },
    agents: [],
  }, ownerAccount), /invalid account verification response/i);
});

test("queries only the official registry's testnet badge endpoint", async () => {
  let requestedUrl = "";
  const result = await lookupTestnetConcordiumBadge(badgeAddress, async (url) => {
    requestedUrl = url;
    return new Response(JSON.stringify(validPayload), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  });
  assert.equal(requestedUrl, `https://agent-registry-mcp.concordium.com/v1/check-badge/${badgeAddress}?network=testnet`);
  assert.equal(result.verified, true);
});

test("queries account verification through the official registry's testnet endpoint", async () => {
  let requestedUrl = "";
  const result = await lookupTestnetConcordiumBadge(ownerAccount, async (url) => {
    requestedUrl = url;
    return new Response(JSON.stringify({
      network: "testnet",
      account: ownerAccount,
      agent_count: 0,
      summary: { valid: 0, invalid: 0 },
      agents: [],
    }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  });
  assert.equal(requestedUrl, `https://agent-registry-mcp.concordium.com/v1/check-badge/${ownerAccount}?network=testnet`);
  assert.equal(result.verified, false);
  assert.equal(result.agentCount, 0);
});
