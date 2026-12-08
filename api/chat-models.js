import { json, sendHttpError } from "./_shared.js";
import { chooseOpenAIModel, getOpenAIModels, listOpenAIChatModels } from "./_lib/openai.js";

export default async function handler(req, res) {
  try {
    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");
      return json(res, 405, { error: "Method not allowed." });
    }
    const models = await getOpenAIModels();
    const modelId = chooseOpenAIModel(models);
    const model = models.find((availableModel) => availableModel.id === modelId);
    return json(res, 200, {
      model: { id: model.id, name: model.name },
      models: listOpenAIChatModels(models),
    });
  } catch (error) {
    return sendHttpError(res, error);
  }
}
