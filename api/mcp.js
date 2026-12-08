import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { json, queryValue, readJsonBody } from "./_shared.js";
import { createAgentVtuMcpServer } from "./_lib/agentvtu-mcp.js";
import { authenticateMcpBearer, getMcpIssuer, handleMcpOAuthRoute } from "./_lib/mcp-oauth.js";
import { getIdentityStore } from "./_lib/identity-store.js";

const MCP_CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept, MCP-Protocol-Version, MCP-Session-Id, Last-Event-Id",
  "Access-Control-Expose-Headers": "WWW-Authenticate, MCP-Protocol-Version, MCP-Session-Id",
};

const TOOL_SCOPES = {
  get_profile: "vtu:read",
  get_identity_status: "vtu:read",
  list_my_agents: "vtu:read",
  get_wallet_balance: "vtu:read",
  get_recent_orders: "vtu:read",
  requery_service_order: "vtu:checkout",
  get_agent_activity: "vtu:read",
  verify_service_recipient: "vtu:checkout",
  prepare_service_checkout: "vtu:checkout",
  complete_service_checkout: "vtu:checkout",
  prepare_agent_ccd_transfer: "vtu:transfer",
  confirm_agent_ccd_transfer: "vtu:transfer",
};

function protectedScopes(payload) {
  const entries = Array.isArray(payload) ? payload : [payload];
  return Array.from(new Set(entries.flatMap((entry) => {
    if (entry?.method !== "tools/call") return [];
    const scope = TOOL_SCOPES[entry.params?.name];
    return scope ? [scope] : [];
  })));
}

export default async function handler(req, res) {
  for (const [name, value] of Object.entries(MCP_CORS_HEADERS)) res.setHeader(name, value);
  const store = getIdentityStore();
  const route = queryValue(req, "route");

  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.end();
    return;
  }

  if (route) {
    if (process.env.NODE_ENV === "production" && !process.env.DATABASE_URL && !["resource-metadata", "authorization-metadata"].includes(route)) {
      return json(res, 503, { error: "AgentVTU OAuth requires its persistent database connection." });
    }
    try {
      const handled = await handleMcpOAuthRoute(req, res, route, store);
      if (handled !== false) return handled;
      res.setHeader("Allow", route === "authorize" ? "GET" : "GET, POST");
      return json(res, 405, { error: "Method not allowed." });
    } catch (error) {
      console.error("AgentVTU OAuth route failed", error);
      return json(res, 500, { error: "AgentVTU authorization could not be completed." });
    }
  }

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST, OPTIONS");
    return json(res, 405, { error: "The MCP endpoint accepts POST requests only." });
  }

  let payload;
  try {
    payload = await readJsonBody(req);
  } catch {
    return json(res, 400, { error: "MCP requests must contain valid JSON." });
  }
  const scopes = protectedScopes(payload);
  if (scopes.length && process.env.NODE_ENV === "production" && !process.env.DATABASE_URL) {
    return json(res, 503, { error: "AgentVTU account tools require the persistent database connection." });
  }
  let auth = null;
  if (req.headers?.authorization) {
    const result = await authenticateMcpBearer(req, { store });
    if (!result.authenticated) {
      res.setHeader("WWW-Authenticate", `Bearer resource_metadata="${getMcpIssuer()}/.well-known/oauth-protected-resource", error="invalid_token", error_description="Sign in to AgentVTU again."`);
      return json(res, 401, { error: "The AgentVTU access token is missing, expired, or invalid." });
    }
    auth = result;
  }
  if (scopes.length && !auth) {
    res.setHeader("WWW-Authenticate", `Bearer resource_metadata="${getMcpIssuer()}/.well-known/oauth-protected-resource", scope="${scopes.join(" ")}", error="invalid_token", error_description="Connect a Concordium wallet to use this AgentVTU tool."`);
    return json(res, 401, { error: "This AgentVTU tool requires an authenticated wallet connection." });
  }
  if (scopes.length && scopes.some((scope) => !auth.scopes.has(scope))) {
    const missing = scopes.filter((scope) => !auth.scopes.has(scope));
    res.setHeader("WWW-Authenticate", `Bearer resource_metadata="${getMcpIssuer()}/.well-known/oauth-protected-resource", scope="${missing.join(" ")}", error="insufficient_scope", error_description="Reconnect AgentVTU and grant the requested permissions."`);
    return json(res, 401, { error: "The AgentVTU connection is missing a required permission." });
  }

  const server = createAgentVtuMcpServer({ auth, store });
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });

  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, payload);
  } finally {
    await server.close();
  }
}
