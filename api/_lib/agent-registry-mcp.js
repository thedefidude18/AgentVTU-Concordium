import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { HttpError } from "../_shared.js";
import {
  CONCORDIUM_ADDRESS_PATTERN,
  lookupTestnetConcordiumBadge,
} from "../concordium-badge.js";

function registerVerificationTool(server, {
  name,
  title,
  description,
  addressArgument,
  expectedLookupType,
  lookup,
}) {
  server.registerTool(
    name,
    {
      title,
      description,
      inputSchema: {
        [addressArgument]: z.string().trim().regex(
          CONCORDIUM_ADDRESS_PATTERN,
          "Enter a valid Base58 Concordium address.",
        ),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: true,
      },
    },
    async (input) => {
      try {
        const address = input[addressArgument];
        const result = await lookup(address);
        if (result.lookupType !== expectedLookupType) {
          throw new HttpError(
            502,
            "REGISTRY_RESPONSE_INVALID",
            "The Concordium registry returned a result for a different address type.",
          );
        }
        return {
          content: [{ type: "text", text: JSON.stringify(result) }],
        };
      } catch (error) {
        const publicError = error instanceof HttpError
          ? { code: error.code, message: error.message }
          : { code: "INTERNAL_ERROR", message: "The registry verification could not be completed." };
        return {
          content: [{ type: "text", text: JSON.stringify({ error: publicError }) }],
          isError: true,
        };
      }
    },
  );
}

export function createAgentRegistryMcpServer(lookup = lookupTestnetConcordiumBadge) {
  const server = new McpServer(
    { name: "agentvtu-registry", version: "1.0.0" },
    {
      instructions: "Read-only Concordium testnet Agent Registry verification. These tools never sign, submit, or modify transactions. A badge verification result reports the official Registry's status and checks; it does not prove wallet control.",
    },
  );

  registerVerificationTool(server, {
    name: "verify_agent_badge",
    title: "Verify Concordium agent badge",
    description: "Check a CIS-2 agent badge against the official Concordium testnet Agent Registry. Returns active status, owner, card-integrity checks, and any Registry issues.",
    addressArgument: "badgeAddress",
    expectedLookupType: "badge",
    lookup,
  });
  registerVerificationTool(server, {
    name: "verify_account_agents",
    title: "Verify agents for Concordium account",
    description: "Check all agent badges associated with a Concordium owner account against the official testnet Registry.",
    addressArgument: "accountAddress",
    expectedLookupType: "account",
    lookup,
  });

  return server;
}
