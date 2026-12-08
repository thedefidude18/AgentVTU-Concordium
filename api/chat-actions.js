import { HttpError, json, readJsonBody, sendHttpError } from "./_shared.js";
import { getChatIdentityStore, getChatSession, getTrustedOrigin } from "./_lib/chat-auth.js";
import { executeChatTool } from "./_lib/chat-tools.js";

const ACTION_TOOL_MAP = Object.freeze({
  balance: "get_wallet_balance",
  orders: "get_recent_orders",
});
const RATE_LIMIT_COUNT = 15;
const RATE_LIMIT_WINDOW_MS = 5 * 60 * 1000;

function validateActionBody(body) {
  if (!body || typeof body !== "object" || Array.isArray(body) || !ACTION_TOOL_MAP[body.action]) {
    throw new HttpError(400, "CHAT_ACTION_INVALID", "Choose a supported response widget.");
  }
  return { name: ACTION_TOOL_MAP[body.action], arguments: {} };
}

export default async function handler(req, res) {
  try {
    const store = getChatIdentityStore();
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      return json(res, 405, { error: "Method not allowed." });
    }
    getTrustedOrigin(req);
    const session = await getChatSession(req, store);
    if (!session) {
      throw new HttpError(401, "CHAT_AUTH_REQUIRED", "Connect and authenticate your Concordium Wallet before refreshing this response widget.");
    }
    const now = Date.now();
    const windowStart = new Date(Math.floor(now / RATE_LIMIT_WINDOW_MS) * RATE_LIMIT_WINDOW_MS).toISOString();
    const requestCount = await store.incrementChatRateLimit(session.accountAddress, windowStart);
    if (requestCount > RATE_LIMIT_COUNT) {
      throw new HttpError(429, "CHAT_RATE_LIMITED", "Chat actions are temporarily rate-limited. Try again in a few minutes.");
    }
    const body = await readJsonBody(req);
    const request = validateActionBody(body);
    const result = await executeChatTool({
      ...request,
      accountAddress: session.accountAddress,
      selectedAgentId: typeof body.selectedAgentId === "string" ? body.selectedAgentId : "",
      store,
    });
    return json(res, 200, { action: body.action, ...result });
  } catch (error) {
    return sendHttpError(res, error);
  }
}
