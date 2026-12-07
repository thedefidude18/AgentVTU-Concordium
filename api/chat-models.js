import { json, sendHttpError } from "./_shared.js";
import { getOpenRouterModels } from "./_lib/openrouter.js";

export default async function handler(req, res) {
  try {
    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");
      return json(res, 405, { error: "Method not allowed." });
    }
    const models = await getOpenRouterModels();
    const configuredModel = process.env.OPENROUTER_MODEL || "";
    return json(res, 200, {
      models: models.slice(0, 100),
      defaultModelId: models.some((model) => model.id === configuredModel)
        ? configuredModel
        : "",
    });
  } catch (error) {
    return sendHttpError(res, error);
  }
}
