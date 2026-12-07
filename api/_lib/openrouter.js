import { HttpError } from "../_shared.js";

const OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models";
const OPENROUTER_CHAT_URL = "https://openrouter.ai/api/v1/chat/completions";
const MODEL_CACHE_TTL_MS = 5 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 20 * 1000;

let modelCache = null;

function requireApiKey() {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    throw new HttpError(503, "OPENROUTER_NOT_CONFIGURED", "OpenRouter is not configured on the server.");
  }
  return apiKey;
}

function asPrice(value) {
  const price = Number(value);
  return Number.isFinite(price) && price >= 0 ? price : null;
}

export function normalizeOpenRouterModels(payload) {
  if (!Array.isArray(payload?.data)) {
    throw new HttpError(502, "OPENROUTER_MODELS_INVALID", "OpenRouter returned an invalid model list.");
  }
  return payload.data.flatMap((model) => {
    if (
      typeof model?.id !== "string" ||
      !model.id ||
      !Array.isArray(model.supported_parameters) ||
      !model.supported_parameters.includes("tools")
    ) return [];
    const promptPrice = asPrice(model.pricing?.prompt);
    const completionPrice = asPrice(model.pricing?.completion);
    if (promptPrice === null || completionPrice === null) return [];
    return [{
      id: model.id,
      name: typeof model.name === "string" && model.name ? model.name : model.id,
      contextLength: Number.isSafeInteger(model.context_length) ? model.context_length : null,
      promptPrice,
      completionPrice,
      free: promptPrice === 0 && completionPrice === 0,
    }];
  });
}

export function chooseOpenRouterModel(preference, models, configuredModel = "") {
  if (!Array.isArray(models) || models.length === 0) {
    throw new HttpError(503, "OPENROUTER_NO_TOOL_MODELS", "OpenRouter has no available tool-capable models.");
  }
  if (preference === "auto") {
    const configured = models.find((model) => model.id === configuredModel);
    if (configured) return configured.id;
    return [...models].sort((a, b) =>
      Number(b.free) - Number(a.free) ||
      a.promptPrice + a.completionPrice - (b.promptPrice + b.completionPrice) ||
      a.id.localeCompare(b.id)
    )[0].id;
  }
  if (preference === "free") {
    const freeModels = models.filter((model) => model.free);
    if (!freeModels.length) {
      throw new HttpError(503, "OPENROUTER_NO_FREE_TOOL_MODELS", "OpenRouter currently has no free models that support the required agent tools.");
    }
    return [...freeModels].sort((a, b) =>
      (b.contextLength || 0) - (a.contextLength || 0) || a.id.localeCompare(b.id)
    )[0].id;
  }
  if (typeof preference === "string") {
    const selected = models.find((model) => model.id === preference);
    if (selected) return selected.id;
  }
  throw new HttpError(400, "OPENROUTER_MODEL_UNAVAILABLE", "Choose an available tool-capable OpenRouter model.");
}

async function fetchWithTimeout(url, options = {}, fetchImplementation = fetch) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetchImplementation(url, { ...options, signal: controller.signal });
  } catch (error) {
    if (error?.name === "AbortError") {
      throw new HttpError(504, "OPENROUTER_TIMEOUT", "OpenRouter did not respond in time. Try again.");
    }
    throw new HttpError(503, "OPENROUTER_UNAVAILABLE", "OpenRouter is temporarily unavailable.");
  } finally {
    clearTimeout(timeout);
  }
}

export async function getOpenRouterModels({
  apiKey = requireApiKey(),
  fetchImplementation = fetch,
  now = Date.now,
  forceRefresh = false,
} = {}) {
  if (!forceRefresh && modelCache && modelCache.expiresAt > now()) return modelCache.models;
  const response = await fetchWithTimeout(
    OPENROUTER_MODELS_URL,
    {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: "application/json",
      },
    },
    fetchImplementation,
  );
  if (!response.ok) {
    throw new HttpError(503, "OPENROUTER_MODELS_UNAVAILABLE", "OpenRouter could not provide the current tool-capable model list.");
  }
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new HttpError(502, "OPENROUTER_MODELS_INVALID", "OpenRouter returned an invalid model list.");
  }
  const models = normalizeOpenRouterModels(payload);
  modelCache = { models, expiresAt: now() + MODEL_CACHE_TTL_MS };
  return models;
}

export async function createOpenRouterCompletion({
  apiKey = requireApiKey(),
  model,
  messages,
  tools,
  fetchImplementation = fetch,
}) {
  const response = await fetchWithTimeout(
    OPENROUTER_CHAT_URL,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "HTTP-Referer": "https://concordiumagentvtu.vercel.app",
        "X-Title": "AgentVTU",
      },
      body: JSON.stringify({
        model,
        messages,
        tools,
        tool_choice: "auto",
        parallel_tool_calls: false,
        temperature: 0.2,
        max_tokens: 1200,
      }),
    },
    fetchImplementation,
  );
  if (!response.ok) {
    if (response.status === 429) {
      throw new HttpError(503, "OPENROUTER_RATE_LIMITED", "OpenRouter is rate-limiting requests. Try again shortly.");
    }
    throw new HttpError(502, "OPENROUTER_COMPLETION_FAILED", "OpenRouter could not complete this chat request.");
  }
  try {
    const payload = await response.json();
    const choice = payload?.choices?.[0];
    if (!choice?.message || typeof choice.message !== "object") {
      throw new Error("Missing completion message.");
    }
    return choice.message;
  } catch {
    throw new HttpError(502, "OPENROUTER_RESPONSE_INVALID", "OpenRouter returned an invalid chat response.");
  }
}
