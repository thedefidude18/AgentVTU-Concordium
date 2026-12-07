import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { HttpError } from "./_shared.js";
import { createAgentRegistryMcpServer } from "./_lib/agent-registry-mcp.js";

async function withClient(server, run) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "agentvtu-mcp-test", version: "1.0.0" });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    return await run(client);
  } finally {
    await client.close();
    await server.close();
  }
}

test("publishes only read-only badge and account verification tools", async () => {
  const server = createAgentRegistryMcpServer(async () => ({}));
  await withClient(server, async (client) => {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((tool) => tool.name), [
      "verify_agent_badge",
      "verify_account_agents",
    ]);
    assert.equal(tools.every((tool) => tool.annotations?.readOnlyHint === true), true);
    assert.equal(tools.every((tool) => tool.annotations?.destructiveHint === false), true);
  });
});

test("returns the normalized Registry badge verification result", async () => {
  const badgeAddress = "JyP9WyvuUqADHx4rPBHnd";
  let queriedAddress = "";
  const server = createAgentRegistryMcpServer(async (address) => {
    queriedAddress = address;
    return {
      lookupType: "badge",
      tokenAddress: address,
      tokenId: "1956",
      network: "testnet",
      status: "Active",
      ownerAccount: "4TB1nn7E2xQ5TiuyXYsFKdTpXjHhWsxhphjW5YR2Lzt77AARZS",
      verified: true,
      checks: { cardIntegrity: true },
      issues: [],
    };
  });

  await withClient(server, async (client) => {
    const result = await client.callTool({
      name: "verify_agent_badge",
      arguments: { badgeAddress },
    });
    assert.equal(result.isError, undefined);
    assert.equal(queriedAddress, badgeAddress);
    assert.equal(JSON.parse(result.content[0].text).verified, true);
  });
});

test("returns account verification results through the account tool", async () => {
  const accountAddress = "4TB1nn7E2xQ5TiuyXYsFKdTpXjHhWsxhphjW5YR2Lzt77AARZS";
  const server = createAgentRegistryMcpServer(async () => ({
    lookupType: "account",
    accountAddress,
    network: "testnet",
    agentCount: 0,
    summary: { valid: 0, invalid: 0 },
    agents: [],
    verified: false,
  }));

  await withClient(server, async (client) => {
    const result = await client.callTool({
      name: "verify_account_agents",
      arguments: { accountAddress },
    });
    assert.equal(JSON.parse(result.content[0].text).lookupType, "account");
  });
});

test("returns explicit errors when the Registry is unavailable", async () => {
  const server = createAgentRegistryMcpServer(async () => {
    throw new HttpError(503, "REGISTRY_RATE_LIMITED", "The Registry is rate-limiting lookups.");
  });

  await withClient(server, async (client) => {
    const result = await client.callTool({
      name: "verify_agent_badge",
      arguments: { badgeAddress: "JyP9WyvuUqADHx4rPBHnd" },
    });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /REGISTRY_RATE_LIMITED/);
  });
});
