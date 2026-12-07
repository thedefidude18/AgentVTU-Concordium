import assert from "node:assert/strict";
import test from "node:test";
import { createAgentVerificationMiddleware } from "./_lib/agent-verification-middleware.js";
import {
  AGENT_STATES,
  IDENTITY_STATES,
  createIdentityService,
} from "./_lib/concordium-identity-service.js";
import { createInMemoryStore } from "./_lib/identity-store.js";

const OWNER_ACCOUNT = "4TB1nn7E2xQ5TiuyXYsFKdTpXjHhWsxhphjW5YR2Lzt77AARZS";
const OTHER_ACCOUNT = "3f2E5t8mP2kL9vN4xR7wQ1yB6cH8jD3sF5gA2nM9pK4vT7xZ1";
const BADGE_1 = "JyP9WyvuUqADHx4rPBHnd";
const BADGE_2 = "KyP9WyvuUqADHx4rPBHne";

function createTestHarness({ registryResult, cardBuilder } = {}) {
  const store = createInMemoryStore();
  const lookupRegistry = registryResult || (async (token) => ({
    lookupType: "badge",
    tokenAddress: token,
    tokenId: "1956",
    network: "testnet",
    status: "Active",
    ownerAccount: OWNER_ACCOUNT,
    verified: true,
    checks: { agentFound: true, active: true, chainMatches: true, cardIntegrity: true, ownerMatches: true, testnetContracts: true },
    issues: [],
  }));
  const defaultCardBuilder = async (input) => ({
    card: { name: input.name, url: input.agent_uri },
    canonicalJson: JSON.stringify({ name: input.name, url: input.agent_uri }),
    metadataHashHex: "0".repeat(64),
    tokenAddress: input.expected_token_address || null,
  });
  const service = createIdentityService({
    store,
    verifyProof: async ({ expectedChallenge }) => ({
      verified: true,
      proofDigest: `digest_${expectedChallenge.slice(0, 12)}`,
    }),
    lookupRegistry,
    cardBuilder: cardBuilder || defaultCardBuilder,
  });
  const enforce = createAgentVerificationMiddleware({ store, lookupRegistry });
  return { store, service, enforce };
}

test("Option A: blocks agent creation until Concordium ID is verified", async () => {
  const { service } = createTestHarness();
  await assert.rejects(
    () => service.createAgent({ userId: "user-1", name: "Shopping Agent" }),
    (err) => err.code === "CONCORDIUM_ID_REQUIRED",
  );
});

test("allows one verified human to create multiple individually registered agents", async () => {
  const { service, store } = createTestHarness();
  const { challenge } = await service.createIdentityChallenge({
    userId: "user-1",
    concordiumAccount: OWNER_ACCOUNT,
  });
  const { user } = await service.verifyIdentityPresentation({
    userId: "user-1",
    challenge,
    presentationJson: { presentationContext: challenge },
  });
  assert.equal(user.concordium_identity_status, IDENTITY_STATES.VERIFIED);

  const shopping = await service.createAgent({ userId: "user-1", name: "Shopping Agent", purpose: "shopping" });
  const airtime = await service.createAgent({ userId: "user-1", name: "Airtime Agent", purpose: "airtime" });
  const giftCard = await service.createAgent({ userId: "user-1", name: "Gift Card Agent", purpose: "gift-cards" });

  assert.notEqual(shopping.agent.id, airtime.agent.id);
  assert.notEqual(airtime.agent.id, giftCard.agent.id);
  assert.equal(shopping.agent.verification_status, AGENT_STATES.REGISTRATION_PENDING);
  assert.match(shopping.agentCard.description, /registration pending/);
  assert.deepEqual(shopping.agentCard.capabilities.extensions, []);
  assert.match(shopping.agent.agent_card_url, new RegExp(shopping.agent.id));

  // Submitting registration moves to REGISTRY_PENDING, not ACTIVE
  const submitted = await service.submitAgentRegistration({
    userId: "user-1",
    agentId: shopping.agent.id,
    concordiumRegistryToken: BADGE_1,
    transactionHash: "0xabc123",
  });
  assert.equal(submitted.agent.verification_status, AGENT_STATES.REGISTRY_PENDING);

  // Verify & activate transitions to ACTIVE only after registry confirmation
  const activated = await service.verifyAndActivateAgent({
    userId: "user-1",
    agentId: shopping.agent.id,
  });
  assert.equal(activated.agent.verification_status, AGENT_STATES.ACTIVE);

  const events = await store.listEvents({ userId: "user-1" });
  assert.equal(events.some((e) => e.event_type === "IDENTITY_VERIFIED"), true);
  assert.equal(events.some((e) => e.event_type === "AGENT_ACTIVATED"), true);
});

test("does not link a badge when the Registry reports a different owner", async () => {
  const { service, store } = createTestHarness({
    registryResult: async (token) => ({
      lookupType: "badge",
      tokenAddress: token,
      tokenId: "1956",
      network: "testnet",
      status: "Active",
      ownerAccount: OTHER_ACCOUNT,
      verified: false,
      checks: { agentFound: true, active: true, chainMatches: true, cardIntegrity: false, ownerMatches: false, testnetContracts: false },
      issues: [],
    }),
  });
  const { challenge } = await service.createIdentityChallenge({
    userId: "user-3",
    concordiumAccount: OWNER_ACCOUNT,
  });
  await service.verifyIdentityPresentation({
    userId: "user-3",
    challenge,
    presentationJson: { presentationContext: challenge },
  });
  const { agent } = await service.createAgent({ userId: "user-3", name: "Airtime Agent" });

  await assert.rejects(
    () => service.submitAgentRegistration({
      userId: "user-3",
      agentId: agent.id,
      concordiumRegistryToken: BADGE_1,
    }),
    (error) => error.code === "REGISTRY_BADGE_OWNER_UNCONFIRMED",
  );
  assert.equal((await store.getAgentById(agent.id)).concordium_registry_token, null);
});

test("keeps a linked agent pending when its card hash has not yet been anchored", async () => {
  const { service, store } = createTestHarness({
    registryResult: async (token) => ({
      lookupType: "badge",
      tokenAddress: token,
      tokenId: "1956",
      network: "testnet",
      status: "Active",
      ownerAccount: OWNER_ACCOUNT,
      verified: false,
      checks: { agentFound: true, active: true, chainMatches: true, cardIntegrity: false, ownerMatches: true, testnetContracts: false },
      issues: [],
    }),
  });
  const { challenge } = await service.createIdentityChallenge({
    userId: "user-4",
    concordiumAccount: OWNER_ACCOUNT,
  });
  await service.verifyIdentityPresentation({
    userId: "user-4",
    challenge,
    presentationJson: { presentationContext: challenge },
  });
  const { agent } = await service.createAgent({ userId: "user-4", name: "Airtime Agent" });
  await service.submitAgentRegistration({
    userId: "user-4",
    agentId: agent.id,
    concordiumRegistryToken: BADGE_1,
  });

  await assert.rejects(
    () => service.verifyAndActivateAgent({ userId: "user-4", agentId: agent.id }),
    (error) => error.code === "AGENT_REGISTRY_VERIFICATION_FAILED",
  );
  assert.equal((await store.getAgentById(agent.id)).verification_status, AGENT_STATES.REGISTRY_PENDING);
});

test("builds the token-linked card when Registry reports hash-related checks as pending", async () => {
  let builderInput;
  const { service } = createTestHarness({
    registryResult: async (token) => ({
      lookupType: "badge",
      tokenAddress: token,
      tokenId: "1982",
      network: "testnet",
      status: "Active",
      ownerAccount: OWNER_ACCOUNT,
      verified: false,
      checks: {
        agentFound: true,
        active: true,
        chainMatches: true,
        cardIntegrity: false,
        ownerMatches: false,
        testnetContracts: false,
      },
      issues: [{ message: "The current card is not anchored yet." }],
    }),
    cardBuilder: async (input) => {
      builderInput = input;
      return {
        card: { name: input.name, url: input.agent_uri },
        canonicalJson: JSON.stringify({ name: input.name, url: input.agent_uri }),
        metadataHashHex: "0".repeat(64),
        tokenAddress: input.expected_token_address,
      };
    },
  });
  const { challenge } = await service.createIdentityChallenge({
    userId: "user-5",
    concordiumAccount: OWNER_ACCOUNT,
  });
  await service.verifyIdentityPresentation({
    userId: "user-5",
    challenge,
    presentationJson: { presentationContext: challenge },
  });
  const { agent } = await service.createAgent({ userId: "user-5", name: "Airtime Agent" });
  await service.submitAgentRegistration({
    userId: "user-5",
    agentId: agent.id,
    concordiumRegistryToken: BADGE_1,
  });
  const finalCard = await service.getAgentCard(agent.id);

  assert.equal(builderInput.token_id, 1982);
  assert.equal(builderInput.expected_token_address, BADGE_1);
  assert.equal(finalCard.tokenAddress, BADGE_1);
});

test("middleware blocks pending/suspended/mismatched/over-limit agents and allows verified active agents", async () => {
  let cardIntegrityOk = true;
  let ownerOnChain = OWNER_ACCOUNT;
  const { service, enforce } = createTestHarness({
    registryResult: async (token) => ({
      lookupType: "badge",
      tokenAddress: token,
      tokenId: "1956",
      network: "testnet",
      status: "Active",
      ownerAccount: ownerOnChain,
      verified: cardIntegrityOk,
      checks: {
        agentFound: true,
        active: true,
        chainMatches: true,
        cardIntegrity: cardIntegrityOk,
        ownerMatches: ownerOnChain === OWNER_ACCOUNT,
        testnetContracts: true,
      },
      issues: [],
    }),
  });

  const { challenge } = await service.createIdentityChallenge({
    userId: "user-2",
    concordiumAccount: OWNER_ACCOUNT,
  });
  await service.verifyIdentityPresentation({
    userId: "user-2",
    challenge,
    presentationJson: { presentationContext: challenge },
  });

  const { agent } = await service.createAgent({
    userId: "user-2",
    name: "Airtime Agent",
    maxAmountNgn: 5000,
    allowedCapabilities: ["airtime_recharge"],
  });

  // Blocked while REGISTRATION_PENDING
  await assert.rejects(
    () => enforce({ authenticatedUserId: "user-2", agentId: agent.id, capability: "airtime_recharge", amountNgn: 500 }),
    (err) => err.code === "AGENT_NOT_ACTIVE",
  );

  await service.submitAgentRegistration({
    userId: "user-2",
    agentId: agent.id,
    concordiumRegistryToken: BADGE_2,
  });
  await service.verifyAndActivateAgent({ userId: "user-2", agentId: agent.id });

  // Allowed when ACTIVE and within permissions
  const authorized = await enforce({
    authenticatedUserId: "user-2",
    authenticatedOwnerAccount: OWNER_ACCOUNT,
    agentId: agent.id,
    capability: "airtime_recharge",
    amountNgn: 1000,
  });
  assert.equal(authorized.agent.verification_status, AGENT_STATES.ACTIVE);

  // Blocked when spending limit exceeded
  await assert.rejects(
    () => enforce({ authenticatedUserId: "user-2", agentId: agent.id, capability: "airtime_recharge", amountNgn: 9000 }),
    (err) => err.code === "SPENDING_LIMIT_EXCEEDED",
  );

  // Blocked when capability not permitted
  await assert.rejects(
    () => enforce({ authenticatedUserId: "user-2", agentId: agent.id, capability: "gift_cards", amountNgn: 500 }),
    (err) => err.code === "CAPABILITY_NOT_PERMITTED",
  );

  // Blocked when on-chain owner mismatches
  ownerOnChain = OTHER_ACCOUNT;
  await assert.rejects(
    () => enforce({ authenticatedUserId: "user-2", agentId: agent.id, capability: "airtime_recharge", amountNgn: 500 }),
    (err) => err.code === "AGENT_OWNER_MISMATCH",
  );
  ownerOnChain = OWNER_ACCOUNT;

  // Blocked when Agent Card integrity fails
  cardIntegrityOk = false;
  await assert.rejects(
    () => enforce({ authenticatedUserId: "user-2", agentId: agent.id, capability: "airtime_recharge", amountNgn: 500 }),
    (err) => err.code === "AGENT_REGISTRY_NOT_ACTIVE",
  );
});
