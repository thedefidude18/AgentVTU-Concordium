import assert from "node:assert/strict";
import test from "node:test";
import { runAgentChat } from "./chat.js";
import { executeChatTool } from "./_lib/chat-tools.js";
import { createInMemoryStore } from "./_lib/identity-store.js";

const ownerAccount = "4TB1nn7E2xQ5TiuyXYsFKdTpXjHhWsxhphjW5YR2Lzt77AARZS";
const tokenAddress = "JyP9XUPRhW8LsCF7qRYRT";
const registryCheck = {
  lookupType: "badge",
  network: "testnet",
  tokenAddress,
  status: "Active",
  ownerAccount,
  verified: true,
  checks: { cardIntegrity: true, ownerMatches: true, testnetContracts: true },
};

async function createOwnerStore() {
  const store = createInMemoryStore();
  await store.upsertUser({
    id: "owner-user",
    concordium_identity_status: "VERIFIED",
    concordium_account: ownerAccount,
  });
  const agent = await store.createAgent({
    id: "agent-active",
    user_id: "owner-user",
    name: "Airtime Agent",
    purpose: "airtime",
    concordium_registry_token: tokenAddress,
    agent_card_url: "https://example.test/card",
    verification_status: "ACTIVE",
    registry_status: "Active",
    permissions_json: {
      maxAmountNgn: 5000,
      allowedCapabilities: ["airtime_recharge", "bill_payments", "gift_cards"],
    },
  });
  return { store, agent };
}

test("agent chat uses server-owned tools and returns purchase requests as drafts", async () => {
  const { store, agent } = await createOwnerStore();
  let callCount = 0;
  const requestedModels = [];
  const result = await runAgentChat({
    accountAddress: ownerAccount,
    selectedAgentId: agent.id,
    messages: [{ role: "user", content: "Recharge my MTN number with 1000 naira for 08031234567." }],
    store,
    getModels: async () => [
      { id: "provider/paid-model", name: "Paid Model", free: false, contextLength: 200000, promptPrice: 0.001, completionPrice: 0.001 },
      { id: "provider/tool-model", name: "Best Free Tool Model", free: true, contextLength: 64000, promptPrice: 0, completionPrice: 0 },
    ],
    complete: async ({ messages, tools, model }) => {
      callCount += 1;
      requestedModels.push(model);
      assert.equal(tools.length > 0, true);
      if (callCount === 1) {
        return {
          role: "assistant",
          tool_calls: [{
            id: "call-draft",
            type: "function",
            function: {
              name: "prepare_commerce_action",
              arguments: JSON.stringify({
                serviceId: "airtime",
                provider: "MTN",
                recipient: "08031234567",
                amountNgn: 1000,
              }),
            },
          }],
        };
      }
      assert.equal(messages[messages.length - 1].role, "tool");
      return { role: "assistant", content: "I prepared a draft. Review it in secure checkout." };
    },
    executeTool: async (input) => executeChatTool({
      ...input,
      store,
      lookupRegistry: async () => registryCheck,
    }),
  });

  assert.equal(callCount, 2);
  assert.deepEqual(requestedModels, ["provider/tool-model", "provider/tool-model"]);
  assert.equal(result.drafts.length, 1);
  assert.equal(result.drafts[0].requiresUserApproval, true);
  assert.equal(result.drafts[0].agentId, agent.id);
  assert.match(result.message, /Review it/);
  assert.deepEqual(await store.listVtuOrdersByUser("owner-user"), []);
});

test("commerce drafts enforce account ownership, active agents, and spend limits", async () => {
  const { store, agent } = await createOwnerStore();
  const input = {
    name: "prepare_commerce_action",
    arguments: {
      serviceId: "airtime",
      provider: "MTN",
      recipient: "08031234567",
      amountNgn: 5001,
    },
    accountAddress: ownerAccount,
    selectedAgentId: agent.id,
    store,
    lookupRegistry: async () => registryCheck,
  };
  await assert.rejects(
    executeChatTool(input),
    (error) => error.code === "CHAT_SPENDING_LIMIT_EXCEEDED",
  );
  await assert.rejects(
    executeChatTool({ ...input, accountAddress: "other-account" }),
    (error) => error.code === "CHAT_IDENTITY_REQUIRED",
  );
});

test("rejects malformed or oversized chat message histories before calling OpenRouter", async () => {
  let called = false;
  await assert.rejects(
    runAgentChat({
      accountAddress: ownerAccount,
      messages: [{ role: "system", content: "client instruction" }],
      getModels: async () => { called = true; return []; },
    }),
    (error) => error.code === "CHAT_MESSAGES_INVALID",
  );
  assert.equal(called, false);
});
