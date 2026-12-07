import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import { buildOfficialAgentCard } from "./_lib/registry-card-builder.js";

const input = {
  name: "AgentVTU01",
  description: "Accountable airtime agent operated by AgentVTU; registration pending on Concordium testnet.",
  agent_uri: "https://concordiumagentvtu.vercel.app/api/agent-card?agentId=agent_test123456",
  owner_account: "4TB1nn7E2xQ5TiuyXYsFKdTpXjHhWsxhphjW5YR2Lzt77AARZS",
  token_id: null,
  network: "testnet",
  version: "1.0.0",
  skills: [{ id: "airtime", name: "Airtime", description: "Provides airtime services.", tags: ["airtime"] }],
  provider: { organization: "AgentVTU", url: "https://concordiumagentvtu.vercel.app" },
};

function builderResponse(overrides = {}) {
  const card = {
    name: input.name,
    url: input.agent_uri,
    capabilities: {
      extensions: [{
        uri: "https://docs.concordium.com/a2a-extensions/concordium-badge/v1",
        params: {
          tokenAddress: null,
          owner: { account: `ccd:4221332d34e1694168c2a0c0b3fd0f27:${input.owner_account}` },
        },
      }],
    },
  };
  const canonicalJson = JSON.stringify(card, null, 2);
  return {
    content: [{
      type: "text",
      text: JSON.stringify({
        network: input.network,
        agent_card_json: canonicalJson,
        metadata_hash_hex: crypto.createHash("sha256").update(canonicalJson).digest("hex"),
        token_address: null,
        agent_uri: input.agent_uri,
        owner_account: input.owner_account,
        ...overrides,
      }),
    }],
  };
}

test("accepts official canonical card bytes and their matching hash", async () => {
  const card = await buildOfficialAgentCard(input, async (toolInput) => {
    assert.deepEqual(toolInput, input);
    return builderResponse();
  });
  assert.equal(card.card.name, input.name);
  assert.equal(
    crypto.createHash("sha256").update(card.canonicalJson).digest("hex"),
    card.metadataHashHex,
  );
});

test("rejects a card hash that does not match the returned canonical bytes", async () => {
  await assert.rejects(
    () => buildOfficialAgentCard(input, async () => builderResponse({
      metadata_hash_hex: "0".repeat(64),
    })),
    (error) => error.code === "REGISTRY_CARD_HASH_MISMATCH",
  );
});

test("rejects an official card response for another owner or URL", async () => {
  await assert.rejects(
    () => buildOfficialAgentCard(input, async () => builderResponse({
      owner_account: "another-owner",
    })),
    (error) => error.code === "REGISTRY_CARD_RESPONSE_INVALID",
  );
});

test("requires the registered card token and registration entry to match the Registry badge", async () => {
  const registeredInput = {
    ...input,
    token_id: 1956,
    expected_token_address: "JyP9WyvuUqADHx4rPBHnd",
  };
  const card = {
    name: input.name,
    url: input.agent_uri,
    registrations: [{
      agentId: 1956,
      agentRegistry: "ccd:4221332d34e1694168c2a0c0b3fd0f27:12802.0",
    }],
    capabilities: {
      extensions: [{
        uri: "https://docs.concordium.com/a2a-extensions/concordium-badge/v1",
        params: {
          tokenAddress: "ccd:4221332d34e1694168c2a0c0b3fd0f27/cis-2:JyP9WyvuUqADHx4rPBHnd",
          owner: { account: `ccd:4221332d34e1694168c2a0c0b3fd0f27:${input.owner_account}` },
        },
      }],
    },
  };
  const canonicalJson = JSON.stringify(card, null, 2);
  const response = {
    content: [{
      type: "text",
      text: JSON.stringify({
        network: input.network,
        agent_card_json: canonicalJson,
        metadata_hash_hex: crypto.createHash("sha256").update(canonicalJson).digest("hex"),
        token_address: "JyP9WyvuUqADHx4rPBHnd",
        agent_uri: input.agent_uri,
        owner_account: input.owner_account,
      }),
    }],
  };
  const result = await buildOfficialAgentCard(registeredInput, async (toolInput) => {
    assert.equal("expected_token_address" in toolInput, false);
    return response;
  });
  assert.equal(result.tokenAddress, registeredInput.expected_token_address);
  await assert.rejects(
    () => buildOfficialAgentCard({
      ...registeredInput,
      expected_token_address: "KyP9WyvuUqADHx4rPBHne",
    }, async () => response),
    (error) => error.code === "REGISTRY_CARD_RESPONSE_INVALID",
  );
});
