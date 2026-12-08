import crypto from "node:crypto";
import { json, queryValue, readJsonBody } from "../_shared.js";
import { getChatSession, getTrustedOrigin } from "./chat-auth.js";
import { getIdentityStore } from "./identity-store.js";

const SUPPORTED_SCOPES = new Set(["vtu:read", "vtu:checkout", "vtu:transfer", "offline_access"]);
const AUTH_REQUEST_TTL_MS = 10 * 60 * 1000;
const AUTH_CODE_TTL_MS = 60 * 1000;
const ACCESS_TOKEN_TTL_MS = 60 * 60 * 1000;
const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export function getMcpIssuer() {
  if (process.env.PUBLIC_APP_ORIGIN) return new URL(process.env.PUBLIC_APP_ORIGIN).origin;
  if (process.env.NODE_ENV !== "production") return "http://localhost:5173";
  return "https://concordiumagentvtu.vercel.app";
}

export function hashOAuthSecret(value) {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

function resourceMetadata(issuer) {
  return {
    resource: issuer,
    authorization_servers: [issuer],
    scopes_supported: ["vtu:read", "vtu:checkout", "vtu:transfer"],
  };
}

function authorizationMetadata(issuer) {
  return {
    issuer,
    authorization_response_iss_parameter_supported: true,
    authorization_endpoint: `${issuer}/oauth/authorize`,
    token_endpoint: `${issuer}/oauth/token`,
    registration_endpoint: `${issuer}/oauth/register`,
    revocation_endpoint: `${issuer}/oauth/revoke`,
    token_endpoint_auth_methods_supported: ["none"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    response_types_supported: ["code"],
    code_challenge_methods_supported: ["S256"],
    scopes_supported: Array.from(SUPPORTED_SCOPES),
    client_id_metadata_document_supported: false,
  };
}

function oauthError(res, status, error, description) {
  return json(res, status, { error, error_description: description }, { "Cache-Control": "no-store" });
}

async function readFormOrJsonBody(req) {
  if (req.body && typeof req.body === "object" && !Array.isArray(req.body)) return Promise.resolve(req.body);
  let raw = typeof req.body === "string" ? req.body : "";
  if (!raw) {
    const chunks = [];
    for await (const chunk of req) chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
    raw = Buffer.concat(chunks).toString("utf8");
  }
  try { return JSON.parse(raw); } catch {}
  return Object.fromEntries(new URLSearchParams(raw));
}

function validRedirectUri(value) {
  if (typeof value !== "string" || value.length > 2048) return false;
  try {
    const uri = new URL(value);
    return Boolean(uri.protocol && uri.hostname && !uri.username && !uri.password && !uri.hash);
  } catch {
    return false;
  }
}

function authorizationRedirect(request, { code = "", error = "", errorDescription = "" } = {}) {
  const target = new URL(request.redirect_uri);
  if (code) target.searchParams.set("code", code);
  if (error) target.searchParams.set("error", error);
  if (errorDescription) target.searchParams.set("error_description", errorDescription);
  else if (error === "access_denied") target.searchParams.set("error_description", "The AgentVTU account owner declined access.");
  if (request.state) target.searchParams.set("state", request.state);
  target.searchParams.set("iss", getMcpIssuer());
  return target.toString();
}

async function handleAuthorize(req, res, store) {
  const issuer = getMcpIssuer();
  const responseType = queryValue(req, "response_type");
  const clientId = queryValue(req, "client_id");
  const redirectUri = queryValue(req, "redirect_uri");
  const challenge = queryValue(req, "code_challenge");
  const challengeMethod = queryValue(req, "code_challenge_method");
  const state = queryValue(req, "state");
  const resource = queryValue(req, "resource") || issuer;
  const scopeString = queryValue(req, "scope") || "vtu:read";
  const scopes = Array.from(new Set(scopeString.trim().split(/\s+/).filter(Boolean)));

  if (!clientId || !validRedirectUri(redirectUri)) {
    return oauthError(res, 400, "invalid_request", "A valid authorization-code request is required.");
  }
  const client = await store.getMcpOAuthClient(clientId);
  if (!client) return oauthError(res, 400, "invalid_client", "Register this MCP client before authorizing it.");
  const redirectUris = Array.isArray(client.redirect_uris_json) ? client.redirect_uris_json : [];
  if (!redirectUris.includes(redirectUri)) return oauthError(res, 400, "invalid_request", "The redirect URI is not registered for this client.");

  const failAuthorization = (error, description) => {
    const target = authorizationRedirect({ redirect_uri: redirectUri, state: typeof state === "string" ? state.slice(0, 500) : "" }, { error, errorDescription: description });
    res.statusCode = 302;
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Location", target);
    res.end();
  };

  if (responseType !== "code") return failAuthorization("unsupported_response_type", "AgentVTU supports the authorization code flow.");
  if (!state || typeof state !== "string" || state.length < 16 || state.length > 500) {
    return failAuthorization("invalid_request", "A state value of 16 to 500 characters is required.");
  }
  if (challengeMethod !== "S256" || typeof challenge !== "string" || !/^[A-Za-z0-9_-]{43,128}$/.test(challenge)) {
    return failAuthorization("invalid_request", "PKCE with code_challenge_method=S256 is required.");
  }
  if (scopeString.length > 256 || !scopes.length || scopes.some((scope) => !SUPPORTED_SCOPES.has(scope))) {
    return failAuthorization("invalid_scope", "The requested AgentVTU scope is not supported.");
  }
  if (resource !== issuer) return failAuthorization("invalid_target", "The resource parameter must identify this AgentVTU server.");

  const requestId = crypto.randomBytes(24).toString("base64url");
  await store.createMcpOAuthRequest({
    id: requestId,
    client_id: clientId,
    client_name: client.client_name,
    redirect_uri: redirectUri,
    scope: scopes.join(" "),
    resource,
    state: state.slice(0, 500),
    code_challenge: challenge,
    expires_at: new Date(Date.now() + AUTH_REQUEST_TTL_MS).toISOString(),
  });
  res.statusCode = 302;
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Location", `${issuer}/mcp-authorize?request_id=${encodeURIComponent(requestId)}`);
  res.end();
}

async function handleToken(req, res, store) {
  const body = await readFormOrJsonBody(req);
  const grantType = String(body.grant_type || "");
  const clientId = String(body.client_id || "");
  if (!clientId || body.client_secret) return oauthError(res, 401, "invalid_client", "AgentVTU supports public OAuth clients with PKCE and no client secret.");

  if (grantType === "authorization_code") {
    const code = String(body.code || "");
    const redirectUri = String(body.redirect_uri || "");
    const verifier = String(body.code_verifier || "");
    if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return oauthError(res, 400, "invalid_grant", "A valid PKCE code_verifier is required.");
    const verifierChallenge = crypto.createHash("sha256").update(verifier, "ascii").digest("base64url");
    const codeRecord = await store.consumeMcpOAuthCode({ codeHash: hashOAuthSecret(code), clientId, redirectUri, codeChallenge: verifierChallenge });
    if (!codeRecord) return oauthError(res, 400, "invalid_grant", "The authorization code is invalid, expired, or already used.");
    return issueTokens(res, store, codeRecord);
  }

  if (grantType === "refresh_token") {
    const refreshToken = String(body.refresh_token || "");
    const oldToken = await store.consumeMcpOAuthTokenByRefreshHash(hashOAuthSecret(refreshToken), clientId);
    if (!oldToken) return oauthError(res, 400, "invalid_grant", "The refresh token is invalid, expired, or already rotated.");
    const requestedScopes = String(body.scope || oldToken.scope).trim().split(/\s+/).filter(Boolean);
    const oldScopes = new Set(String(oldToken.scope).split(/\s+/));
    if (requestedScopes.some((scope) => !oldScopes.has(scope))) return oauthError(res, 400, "invalid_scope", "A refresh request cannot add new scopes.");
    return issueTokens(res, store, { ...oldToken, scope: requestedScopes.join(" ") });
  }

  return oauthError(res, 400, "unsupported_grant_type", "Use authorization_code or refresh_token.");
}

async function issueTokens(res, store, context) {
  const accessToken = crypto.randomBytes(32).toString("base64url");
  const refreshToken = crypto.randomBytes(48).toString("base64url");
  const accessExpiresAt = new Date(Date.now() + ACCESS_TOKEN_TTL_MS).toISOString();
  const refreshExpiresAt = new Date(Date.now() + REFRESH_TOKEN_TTL_MS).toISOString();
  await store.createMcpOAuthToken({
    access_token_hash: hashOAuthSecret(accessToken),
    refresh_token_hash: hashOAuthSecret(refreshToken),
    client_id: context.client_id,
    account_address: context.account_address,
    scope: context.scope,
    resource: context.resource,
    access_expires_at: accessExpiresAt,
    refresh_expires_at: refreshExpiresAt,
  });
  const body = {
    access_token: accessToken,
    token_type: "Bearer",
    expires_in: Math.floor(ACCESS_TOKEN_TTL_MS / 1000),
    refresh_token: refreshToken,
    scope: context.scope,
  };
  return json(res, 200, body, { "Cache-Control": "no-store", Pragma: "no-cache" });
}

export async function handleMcpOAuthRoute(req, res, route, store = getIdentityStore()) {
  const issuer = getMcpIssuer();
  if (route === "resource-metadata" && req.method === "GET") return json(res, 200, resourceMetadata(issuer));
  if (route === "authorization-metadata" && req.method === "GET") return json(res, 200, authorizationMetadata(issuer));

  if (route === "register" && req.method === "POST") {
    const body = await readJsonBody(req);
    const redirectUris = body.redirect_uris;
    if (!Array.isArray(redirectUris) || !redirectUris.length || redirectUris.length > 20 || redirectUris.some((uri) => !validRedirectUri(uri))) {
      return oauthError(res, 400, "invalid_redirect_uri", "Register one or more valid absolute redirect_uris.");
    }
    if (body.token_endpoint_auth_method && body.token_endpoint_auth_method !== "none") {
      return oauthError(res, 400, "invalid_client_metadata", "Public clients must use token_endpoint_auth_method=none and PKCE.");
    }
    const clientId = `agentvtu_${crypto.randomBytes(24).toString("base64url")}`;
    const clientName = String(body.client_name || body.client_uri || "MCP client").trim().slice(0, 120) || "MCP client";
    await store.createMcpOAuthClient({ client_id: clientId, client_name: clientName, redirect_uris_json: Array.from(new Set(redirectUris)) });
    return json(res, 201, {
      client_id: clientId,
      client_name: clientName,
      redirect_uris: Array.from(new Set(redirectUris)),
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    }, { "Cache-Control": "no-store" });
  }

  if (route === "authorize" && req.method === "GET") return handleAuthorize(req, res, store);

  if (route === "consent-info" && req.method === "GET") {
    const request = await store.getMcpOAuthRequest(queryValue(req, "id"));
    if (!request) return oauthError(res, 404, "invalid_request", "This authorization request expired or was already used.");
    return json(res, 200, { clientName: request.client_name, scopes: String(request.scope).split(" "), expiresAt: request.expires_at });
  }

  if (route === "consent-approve" && req.method === "POST") {
    getTrustedOrigin(req);
    const session = await getChatSession(req, store);
    if (!session) return oauthError(res, 401, "login_required", "Connect and sign in with Concordium Wallet first.");
    const body = await readJsonBody(req);
    const request = await store.approveMcpOAuthRequest(String(body.requestId || ""), session.accountAddress);
    if (!request) return oauthError(res, 400, "invalid_request", "This authorization request expired or was already used.");
    const code = crypto.randomBytes(32).toString("base64url");
    await store.createMcpOAuthCode({
      code_hash: hashOAuthSecret(code),
      client_id: request.client_id,
      redirect_uri: request.redirect_uri,
      account_address: session.accountAddress,
      scope: request.scope,
      resource: request.resource,
      code_challenge: request.code_challenge,
      expires_at: new Date(Date.now() + AUTH_CODE_TTL_MS).toISOString(),
    });
    return json(res, 200, { redirectUrl: authorizationRedirect(request, { code }) });
  }

  if (route === "consent-decline" && req.method === "POST") {
    getTrustedOrigin(req);
    const body = await readJsonBody(req);
    const request = await store.getMcpOAuthRequest(String(body.requestId || ""));
    if (!request) return oauthError(res, 400, "invalid_request", "This authorization request expired or was already used.");
    return json(res, 200, { redirectUrl: authorizationRedirect(request, { error: "access_denied" }) });
  }

  if (route === "token" && req.method === "POST") return handleToken(req, res, store);

  if (route === "revoke" && req.method === "POST") {
    const body = await readFormOrJsonBody(req);
    const token = String(body.token || "");
    const revoked = await store.revokeMcpOAuthTokenByHash(hashOAuthSecret(token));
    return json(res, 200, { revoked }, { "Cache-Control": "no-store" });
  }

  return false;
}

export async function authenticateMcpBearer(req, { store = getIdentityStore(), resource = getMcpIssuer() } = {}) {
  const authorization = req.headers?.authorization || "";
  const match = /^Bearer\s+([A-Za-z0-9_-]{32,})$/i.exec(authorization);
  if (!match) return { authenticated: false, reason: authorization ? "invalid_token" : "missing_token" };
  const token = await store.getMcpOAuthTokenByAccessHash(hashOAuthSecret(match[1]));
  if (!token || token.resource !== resource) return { authenticated: false, reason: "invalid_token" };
  return { authenticated: true, accountAddress: token.account_address, scopes: new Set(String(token.scope).split(/\s+/)), token };
}

export function mcpAuthChallenge(issuer = getMcpIssuer(), scope = "vtu:read") {
  return `Bearer resource_metadata="${issuer}/.well-known/oauth-protected-resource", scope="${scope}"`;
}

