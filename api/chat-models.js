import { json, sendHttpError } from "./_shared.js";
import { chooseOpenRouterModel, getOpenRouterModels } from "./_lib/openrouter.js";

export default async function handler(req, res) {
  try {
    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");
      return json(res, 405, { error: "Method not allowed." });
    }
    const models = await getOpenRouterModels();
    const modelId = chooseOpenRouterModel(models);
    const model = models.find((availableModel) => availableModel.id === modelId);
    return json(res, 200, {
      model: { id: model.id, name: model.name },
    });
  } catch (error) {
    return sendHttpError(res, error);
  }
}
