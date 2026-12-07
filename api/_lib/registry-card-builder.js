import crypto from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { HttpError } from "../_shared.js";

const REGISTRY_MCP_URL = "https://agent-registry-mcp.concordium.com/mcp";
const BADGE_EXTENSION_URI = "https://docs.concordium.com/a2a-extensions/concordium-badge/v1";
const SHA256_PATTERN = /^[0-9a-f]{64}$/i;

async function callOfficialCardBuilder(input) {
  const client = new Client({ name: "agentvtu-card-builder", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(REGISTRY_MCP_URL));
  await client.connect(transport);
  try {
    return await client.callTool({
      name: "build_agent_card",
      arguments: input,
    });
  } finally {
    await client.close();
  }
}

export async function buildOfficialAgentCard(input, callTool = callOfficialCardBuilder) {
  const { expected_token_address: expectedTokenAddress, ...toolInput } = input;
  const result = await callTool(toolInput);
  if (result?.isError) {
    const text = result.content?.find((block) => block.type === "text")?.text;
    throw new HttpError(
      502,
      "REGISTRY_CARD_BUILD_FAILED",
      text || "The official Concordium Registry could not build the Agent Card.",
    );
  }

  const text = result?.content?.find((block) => block.type === "text")?.text;
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new HttpError(502, "REGISTRY_CARD_RESPONSE_INVALID", "The official Concordium Registry returned an invalid card-builder response.");
  }

  if (
    payload?.network !== toolInput.network ||
    payload?.agent_uri !== toolInput.agent_uri ||
    payload?.owner_account !== toolInput.owner_account ||
    (toolInput.token_id == null ? payload?.token_address !== null : !payload?.token_address) ||
    (expectedTokenAddress && payload?.token_address !== expectedTokenAddress) ||
    typeof payload?.agent_card_json !== "string" ||
    !SHA256_PATTERN.test(payload?.metadata_hash_hex || "")
  ) {
    throw new HttpError(502, "REGISTRY_CARD_RESPONSE_INVALID", "The official Concordium Registry returned a card for unexpected inputs.");
  }

  const calculatedHash = crypto.createHash("sha256").update(payload.agent_card_json, "utf8").digest("hex");
  if (calculatedHash !== payload.metadata_hash_hex.toLowerCase()) {
    throw new HttpError(502, "REGISTRY_CARD_HASH_MISMATCH", "The official card-builder hash does not match the card bytes it returned.");
  }

  let card;
  try {
    card = JSON.parse(payload.agent_card_json);
  } catch {
    throw new HttpError(502, "REGISTRY_CARD_RESPONSE_INVALID", "The official Concordium Registry returned invalid Agent Card JSON.");
  }

  if (
    card?.name !== toolInput.name ||
    card?.url !== toolInput.agent_uri ||
    !Array.isArray(card?.capabilities?.extensions) ||
    !card.capabilities.extensions.some((extension) =>
      extension?.uri === BADGE_EXTENSION_URI &&
      extension?.params?.owner?.account?.endsWith(`:${toolInput.owner_account}`) &&
      (toolInput.token_id == null
        ? extension?.params?.tokenAddress === null
        : typeof extension?.params?.tokenAddress === "string")
    )
  ) {
    throw new HttpError(502, "REGISTRY_CARD_RESPONSE_INVALID", "The official Agent Card is missing its expected Concordium badge extension.");
  }
  if (toolInput.token_id != null) {
    const expectedRegistry = "ccd:4221332d34e1694168c2a0c0b3fd0f27:12802.0";
    if (
      !Number.isSafeInteger(toolInput.token_id) ||
      payload.token_address !== card.capabilities.extensions.find((extension) =>
        extension?.uri === BADGE_EXTENSION_URI,
      )?.params?.tokenAddress?.split("/cis-2:")[1] ||
      !card.registrations?.some((registration) =>
        registration.agentId === toolInput.token_id &&
        registration.agentRegistry === expectedRegistry
      )
    ) {
      throw new HttpError(502, "REGISTRY_CARD_RESPONSE_INVALID", "The official Agent Card does not identify the expected testnet Registry token.");
    }
  }

  return {
    card,
    canonicalJson: payload.agent_card_json,
    metadataHashHex: calculatedHash,
    tokenAddress: payload.token_address,
  };
}
