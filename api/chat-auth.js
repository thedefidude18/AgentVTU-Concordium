import { HttpError, json, readJsonBody, sendHttpError } from "./_shared.js";
import {
  CHAT_SESSION_TTL_MS,
  createChatAuthService,
  getChatSession,
  getChatSessionCookie,
  getClearChatSessionCookie,
  getChatIdentityStore,
  getTrustedOrigin,
} from "./_lib/chat-auth.js";

export default async function handler(req, res) {
  try {
    const store = getChatIdentityStore();
    const auth = createChatAuthService({ store });
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      return json(res, 405, { error: "Method not allowed." });
    }

    const body = await readJsonBody(req);
    if (body.action === "challenge") {
      const challenge = await auth.createChallenge({
        accountAddress: body.accountAddress,
        origin: getTrustedOrigin(req),
      });
      return json(res, 200, challenge);
    }

    if (body.action === "verify") {
      const origin = getTrustedOrigin(req);
      const result = await auth.verifyChallenge({
        accountAddress: body.accountAddress,
        nonce: body.nonce,
        signature: body.signature,
        origin,
      });
      const secure = req.headers.origin?.startsWith("https://") ?? true;
      return json(
        res,
        200,
        { accountAddress: result.accountAddress, expiresAt: result.expiresAt },
        { "Set-Cookie": getChatSessionCookie(result.token, CHAT_SESSION_TTL_MS / 1000, secure) },
      );
    }

    if (body.action === "logout") {
      getTrustedOrigin(req);
      const session = await getChatSession(req, store);
      if (session) await store.revokeChatSession(session.tokenHash);
      const secure = req.headers.origin?.startsWith("https://") ?? true;
      return json(res, 200, { signedOut: true }, { "Set-Cookie": getClearChatSessionCookie(secure) });
    }

    throw new HttpError(400, "CHAT_AUTH_ACTION_INVALID", "Use challenge, verify, or logout.");
  } catch (error) {
    return sendHttpError(res, error);
  }
}
