import { HttpError, json, queryValue, sendHttpError } from "./_shared.js";

const REGISTRY_BASE_URL = "https://agent-registry-mcp.concordium.com";
export const CONCORDIUM_ADDRESS_PATTERN = /^[1-9A-HJ-NP-Za-km-z]{16,64}$/;
const REQUIRED_CHECKS = [
  "on_chain_agent_found",
  "status_active",
  "has_agent_uri",
  "card_fetched",
  "hash_matches_on_chain",
  "badge_present",
  "badge_well_formed",
  "token_address_matches",
  "owner_matches",
  "contracts_match",
];

export function parseConcordiumBadgeAddress(value) {
  if (typeof value !== "string") {
    throw new HttpError(400, "REGISTRY_ADDRESS_REQUIRED", "Provide a Concordium CIS-2 badge token or owner account address.");
  }
  const badgeAddress = value.trim();
  if (!CONCORDIUM_ADDRESS_PATTERN.test(badgeAddress)) {
    throw new HttpError(400, "INVALID_BADGE_ADDRESS", "Enter a valid Base58 Concordium badge token address.");
  }
  return badgeAddress;
}

function normalizeSingleBadgeCheck(payload, requestedAddress) {
  if (
    !payload
    || typeof payload !== "object"
    || payload.token_address !== requestedAddress
    || typeof payload.network !== "string"
    || typeof payload.badge_valid !== "boolean"
    || !payload.on_chain
    || typeof payload.on_chain !== "object"
    || !payload.checks
    || typeof payload.checks !== "object"
  ) {
    throw new HttpError(502, "REGISTRY_RESPONSE_INVALID", "The Concordium registry returned an invalid badge verification response.");
  }

  const checks = payload.checks;
  const onChain = payload.on_chain;
  const ownerAccount = typeof onChain.owner_account === "string" ? onChain.owner_account : "";
  const chainMatches = checks.chain_matches === undefined
    ? payload.network === "testnet"
    : checks.chain_matches === true;
  const verified = payload.network === "testnet"
    && payload.badge_valid
    && onChain.status === "Active"
    && Boolean(ownerAccount)
    && chainMatches
    && REQUIRED_CHECKS.every((name) => checks[name] === true);

  return {
    lookupType: "badge",
    tokenAddress: requestedAddress,
    tokenId: payload.token_id == null ? null : String(payload.token_id),
    agentUri: typeof onChain.agent_uri === "string"
      ? onChain.agent_uri
      : typeof payload.agent_uri === "string" ? payload.agent_uri : null,
    cardSha256: typeof payload.card_sha256 === "string" ? payload.card_sha256.toLowerCase() : null,
    metadataHashHex: typeof onChain.metadata_hash_hex === "string"
      ? onChain.metadata_hash_hex.toLowerCase()
      : typeof payload.metadata_hash_hex === "string" ? payload.metadata_hash_hex.toLowerCase() : null,
    network: payload.network,
    queriedNetwork: typeof payload.queried_network === "string" ? payload.queried_network : null,
    status: typeof onChain.status === "string" ? onChain.status : "Unknown",
    ownerAccount,
    verified,
    checks: {
      agentFound: checks.on_chain_agent_found === true,
      active: checks.status_active === true,
      badgePresent: checks.badge_present === true,
      badgeWellFormed: checks.badge_well_formed === true,
      cardIntegrity: checks.card_fetched === true && checks.hash_matches_on_chain === true,
      ownerMatches: checks.owner_matches === true,
      chainMatches,
      testnetContracts: payload.network === "testnet"
        && chainMatches
        && checks.contracts_match === true,
    },
    issues: Array.isArray(payload.issues)
      ? payload.issues.slice(0, 20).flatMap((issue) => {
        if (!issue || typeof issue.message !== "string") return [];
        return [{
          severity: typeof issue.severity === "string" ? issue.severity : "info",
          message: issue.message.slice(0, 500),
        }];
      })
      : [],
  };
}

function normalizeConcordiumAccountCheck(payload, requestedAddress) {
  const isNonNegativeInteger = (value) => Number.isInteger(value) && value >= 0;
  if (
    payload.account !== requestedAddress
    || payload.network !== "testnet"
    || !isNonNegativeInteger(payload.agent_count)
    || !payload.summary
    || !isNonNegativeInteger(payload.summary.valid)
    || !isNonNegativeInteger(payload.summary.invalid)
    || !Array.isArray(payload.agents)
    || payload.agents.length !== payload.agent_count
    || payload.summary.valid + payload.summary.invalid !== payload.agent_count
  ) {
    throw new HttpError(502, "REGISTRY_RESPONSE_INVALID", "The Concordium registry returned an invalid account verification response.");
  }

  const agents = payload.agents.map((agent) => {
    if (!agent || typeof agent !== "object" || typeof agent.token_address !== "string") {
      throw new HttpError(502, "REGISTRY_RESPONSE_INVALID", "The Concordium registry returned an invalid account verification response.");
    }
    return normalizeSingleBadgeCheck(agent, agent.token_address);
  });
  const validAgentCount = agents.filter((agent) => agent.verified).length;
  if (validAgentCount !== payload.summary.valid) {
    throw new HttpError(502, "REGISTRY_RESPONSE_INVALID", "The Concordium registry returned inconsistent account verification results.");
  }

  return {
    lookupType: "account",
    accountAddress: requestedAddress,
    network: payload.network,
    agentCount: payload.agent_count,
    summary: {
      valid: payload.summary.valid,
      invalid: payload.summary.invalid,
    },
    agents,
    verified: payload.agent_count > 0 && payload.agent_count === validAgentCount,
  };
}

export function normalizeConcordiumBadgeCheck(payload, requestedAddress) {
  if (payload && typeof payload === "object" && Array.isArray(payload.agents)) {
    return normalizeConcordiumAccountCheck(payload, requestedAddress);
  }
  return normalizeSingleBadgeCheck(payload, requestedAddress);
}

export async function lookupTestnetConcordiumBadge(
  value,
  fetchImplementation = fetch,
) {
  const badgeAddress = parseConcordiumBadgeAddress(value);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12_000);
  let response;
  try {
    response = await fetchImplementation(
      `${REGISTRY_BASE_URL}/v1/check-badge/${encodeURIComponent(badgeAddress)}?network=testnet`,
      { headers: { Accept: "application/json" }, signal: controller.signal },
    );
  } catch (error) {
    clearTimeout(timeout);
    if (error?.name === "AbortError") {
      throw new HttpError(504, "REGISTRY_TIMEOUT", "The Concordium registry verification timed out. Try again.");
    }
    throw new HttpError(502, "REGISTRY_UNAVAILABLE", "The Concordium Agent Registry is temporarily unavailable.");
  }

  if (!response.ok) {
    clearTimeout(timeout);
    if (response.status === 404) {
      throw new HttpError(404, "BADGE_NOT_FOUND", "That badge could not be found in the Concordium registry.");
    }
    if (response.status === 409) {
      throw new HttpError(409, "BADGE_REVOKED", "That Concordium agent badge has been revoked.");
    }
    if (response.status === 429) {
      throw new HttpError(503, "REGISTRY_RATE_LIMITED", "The Concordium registry is rate-limiting lookups. Try again shortly.");
    }
    if (response.status === 400) {
      throw new HttpError(400, "BADGE_LOOKUP_REJECTED", "The Concordium registry rejected that badge address.");
    }
    throw new HttpError(502, "REGISTRY_LOOKUP_FAILED", "The Concordium registry could not verify that badge.");
  }

  let payload;
  try {
    payload = await response.json();
  } catch (error) {
    if (error?.name === "AbortError") {
      throw new HttpError(504, "REGISTRY_TIMEOUT", "The Concordium registry verification timed out. Try again.");
    }
    throw new HttpError(502, "REGISTRY_RESPONSE_INVALID", "The Concordium registry returned invalid JSON.");
  } finally {
    clearTimeout(timeout);
  }
  return normalizeConcordiumBadgeCheck(payload, badgeAddress);
}

export default async function handler(req, res) {
  try {
    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");
      throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET to verify a Concordium badge.");
    }
    const result = await lookupTestnetConcordiumBadge(queryValue(req, "tokenAddress"));
    return json(res, 200, result);
  } catch (error) {
    return sendHttpError(res, error);
  }
}
