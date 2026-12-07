import { HttpError, json, queryValue, readJsonBody, sendHttpError } from "./_shared.js";
import { createIdentityService } from "./_lib/concordium-identity-service.js";

export default async function handler(req, res) {
  const service = createIdentityService();
  try {
    if (req.method === "GET") {
      const userId = queryValue(req, "userId");
      const status = await service.getStatus(userId);
      return json(res, 200, status);
    }

    if (req.method === "POST") {
      const body = await readJsonBody(req);
      if (body.action === "challenge") {
        const result = await service.createIdentityChallenge({
          userId: body.userId,
          concordiumAccount: body.concordiumAccount,
        });
        return json(res, 200, result);
      }
      if (body.action === "verify") {
        const result = await service.verifyIdentityPresentation({
          userId: body.userId,
          challenge: body.challenge,
          presentationJson: body.presentationJson,
        });
        return json(res, 200, result);
      }
      throw new HttpError(400, "UNSUPPORTED_ACTION", "Use action 'challenge' or 'verify'.");
    }

    res.setHeader("Allow", "GET, POST");
    return json(res, 405, { error: "Method not allowed." });
  } catch (error) {
    return sendHttpError(res, error);
  }
}
