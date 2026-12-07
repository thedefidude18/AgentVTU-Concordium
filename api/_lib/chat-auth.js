import crypto from "node:crypto";
import {
  AccountAddress,
  ConcordiumGRPCWebClient,
  verifyMessageSignature,
} from "@concordium/web-sdk";
import { HttpError } from "../_shared.js";
import { assertValidConcordiumAccount } from "./concordium-identity-service.js";
import { getIdentityStore } from "./identity-store.js";

const TESTNET_GRPC_URL = "https://grpc.testnet.concordium.com";
const TESTNET_GRPC_PORT = 20000;
const AUTH_CHALLENGE_TTL_MS = 5 * 60 * 1000;
const CHAT_SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const CHAT_SESSION_COOKIE = "agentvtu_chat_session";
const PRODUCTION_ORIGIN = "https://concordiumagentvtu.vercel.app";

export function getChatIdentityStore() {
  if (process.env.NODE_ENV === "production" && !process.env.DATABASE_URL) {
    throw new HttpError(503, "CHAT_STORAGE_NOT_CONFIGURED", "Chat authentication requires the server-side DATABASE_URL.");
  }
  return getIdentityStore();
}

function getTrustedOrigin(req) {
  const origin = req.headers?.origin;
  if (typeof origin !== "string") {
    throw new HttpError(403, "CHAT_ORIGIN_REQUIRED", "Open AgentVTU directly to authenticate Chat.");
  }

  let parsed;
  try {
    parsed = new URL(origin);
  } catch {
    throw new HttpError(403, "CHAT_ORIGIN_REJECTED", "Chat authentication origin is invalid.");
  }
  const normalizedOrigin = parsed.origin;
  const allowedOrigins = new Set([PRODUCTION_ORIGIN]);
  const vercelUrl = process.env.VERCEL_URL;
  if (vercelUrl) allowedOrigins.add(`https://${vercelUrl}`);
  const configuredOrigin = process.env.PUBLIC_APP_ORIGIN;
  if (configuredOrigin) {
    try {
      allowedOrigins.add(new URL(configuredOrigin).origin);
    } catch {
      throw new HttpError(500, "CHAT_ORIGIN_MISCONFIGURED", "PUBLIC_APP_ORIGIN must be a valid URL.");
    }
  }
  if (
    process.env.NODE_ENV !== "production" &&
    /^(localhost|127\.0\.0\.1)$/.test(parsed.hostname) &&
    ["http:", "https:"].includes(parsed.protocol)
  ) {
    allowedOrigins.add(normalizedOrigin);
  }
  if (!allowedOrigins.has(normalizedOrigin)) {
    throw new HttpError(403, "CHAT_ORIGIN_REJECTED", "Chat authentication is only available from the AgentVTU app.");
  }
  return normalizedOrigin;
}

function readCookie(req, name) {
  const cookieHeader = req.headers?.cookie;
  if (typeof cookieHeader !== "string") return "";
  const match = cookieHeader.match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  return match ? match[1] : "";
}

export function hashChatSessionToken(token) {
  return crypto.createHash("sha256").update(token, "utf8").digest("hex");
}

export function createChatAuthService({
  store = getChatIdentityStore(),
  grpcClientFactory = () => new ConcordiumGRPCWebClient(TESTNET_GRPC_URL, TESTNET_GRPC_PORT),
  verifySignature = verifyMessageSignature,
  now = () => Date.now(),
  randomBytes = crypto.randomBytes,
} = {}) {
  return {
    async createChallenge({ accountAddress, origin }) {
      const account = assertValidConcordiumAccount(accountAddress);
      const nonce = randomBytes(32).toString("hex");
      const expiresAt = new Date(now() + AUTH_CHALLENGE_TTL_MS).toISOString();
      const message = [
        "AgentVTU Chat wallet sign-in",
        `Origin: ${origin}`,
        `Network: Concordium Testnet`,
        `Account: ${account}`,
        `Nonce: ${nonce}`,
        `Expires: ${expiresAt}`,
      ].join("\n");
      await store.createChatAuthChallenge({ nonce, accountAddress: account, message, expiresAt });
      return { nonce, message, expiresAt };
    },

    async verifyChallenge({ accountAddress, nonce, signature, origin }) {
      const account = assertValidConcordiumAccount(accountAddress);
      if (typeof nonce !== "string" || !/^[a-f0-9]{64}$/.test(nonce)) {
        throw new HttpError(400, "CHAT_CHALLENGE_INVALID", "Request a fresh Chat sign-in challenge.");
      }
      if (typeof origin !== "string") {
        throw new HttpError(403, "CHAT_ORIGIN_REQUIRED", "Open AgentVTU directly to authenticate Chat.");
      }
      if (!signature || typeof signature !== "object" || Array.isArray(signature)) {
        throw new HttpError(400, "CHAT_SIGNATURE_REQUIRED", "A Concordium Wallet signature is required.");
      }
      if (JSON.stringify(signature).length > 16000) {
        throw new HttpError(400, "CHAT_SIGNATURE_INVALID", "The wallet signature is too large.");
      }

      const challenge = await store.consumeChatAuthChallenge({ nonce, accountAddress: account });
      if (!challenge) {
        throw new HttpError(401, "CHAT_CHALLENGE_EXPIRED", "This Chat sign-in challenge has expired or was already used.");
      }
      const challengeOrigin = challenge.message
        .split("\n")
        .find((line) => line.startsWith("Origin: "))
        ?.slice("Origin: ".length);
      if (challengeOrigin !== origin) {
        throw new HttpError(403, "CHAT_ORIGIN_MISMATCH", "Sign in from the same AgentVTU origin that requested this wallet challenge.");
      }
      const grpc = grpcClientFactory();
      let accountInfo;
      try {
        accountInfo = await grpc.getAccountInfo(AccountAddress.fromBase58(account));
      } catch {
        throw new HttpError(401, "CHAT_ACCOUNT_NOT_FOUND", "The Concordium Testnet account could not be verified.");
      }

      let valid = false;
      try {
        valid = await verifySignature(challenge.message, signature, accountInfo);
      } catch {
        valid = false;
      }
      if (!valid) {
        throw new HttpError(401, "CHAT_SIGNATURE_INVALID", "The wallet signature did not authenticate this account.");
      }

      const token = randomBytes(32).toString("hex");
      const expiresAt = new Date(now() + CHAT_SESSION_TTL_MS).toISOString();
      await store.createChatSession({
        tokenHash: hashChatSessionToken(token),
        accountAddress: account,
        expiresAt,
      });
      return { token, accountAddress: account, expiresAt };
    },
  };
}

export async function getChatSession(req, store = getChatIdentityStore()) {
  const token = readCookie(req, CHAT_SESSION_COOKIE);
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
  const session = await store.getChatSessionByTokenHash(hashChatSessionToken(token));
  return session
    ? { accountAddress: session.account_address, expiresAt: session.expires_at, tokenHash: hashChatSessionToken(token) }
    : null;
}

export function getChatSessionCookie(token, maxAgeSeconds, secure = true) {
  const secureAttribute = secure ? "; Secure" : "";
  return `${CHAT_SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSeconds}${secureAttribute}`;
}

export function getClearChatSessionCookie(secure = true) {
  const secureAttribute = secure ? "; Secure" : "";
  return `${CHAT_SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secureAttribute}`;
}

export { CHAT_SESSION_TTL_MS, getTrustedOrigin };
